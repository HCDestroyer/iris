import type { Schema } from "@iris/contratos";
import { describe, expect, it } from "vitest";
import { claveTrasError, crearClienteIris, leerCookie, resolver } from "./cliente";
import { ErrorApi } from "./errores";

type Llamada = { metodo: string; url: string; cabeceras: Headers; credenciales: RequestCredentials };

function falso(respuesta: () => Response) {
    const llamadas: Llamada[] = [];
    const fetchFalso: typeof fetch = async (entrada) => {
        const peticion = entrada as Request;
        llamadas.push({
            metodo: peticion.method,
            url: peticion.url,
            cabeceras: peticion.headers,
            credenciales: peticion.credentials,
        });
        return respuesta();
    };
    return { llamadas, fetchFalso };
}

const problema = (p: Schema<"Problema">, cabeceras: Record<string, string> = {}) =>
    new Response(JSON.stringify(p), {
        status: p.status,
        headers: { "Content-Type": "application/problem+json", ...cabeceras },
    });

const yo: Schema<"Yo"> = {
    actor: "usuario",
    permisos: ["usuarios.ver"],
    empresas: [],
    modoEmpresa: "sin_conector",
    todasLasEmpresas: false,
    hayDatosSinEmpresa: false,
    mfaPorConfigurar: false,
    usuario: {
        id: 1,
        nombre: "Ana",
        correo: "ana@iris.test",
        tipo: "persona",
        activo: true,
        mfaActivo: false,
        roles: [{ rol: "admin" }],
        empresas: [],
        version: 1,
        creadoEn: "2026-10-01T00:00:00Z",
        actualizadoEn: "2026-10-01T00:00:00Z",
    },
};

describe("leerCookie", () => {
    it("lee el valor (decodificado) entre varias cookies", () => {
        expect(leerCookie("iris_csrf", "a=1; iris_csrf=abc%3D%3D; b=2")).toBe("abc==");
        expect(leerCookie("iris_csrf", "a=1")).toBeUndefined();
        expect(leerCookie("iris_csrf", "")).toBeUndefined();
    });
});

describe("cliente: CSRF y cookies", () => {
    it("añade X-CSRF-Token desde iris_csrf en métodos que cambian estado", async () => {
        const { llamadas, fetchFalso } = falso(() => new Response(null, { status: 204 }));
        const api = crearClienteIris({ baseUrl: "http://panel.test", fetch: fetchFalso, leerCookies: () => "iris_csrf=tok123" });
        await api.DELETE("/api/v1/sesion");
        await api.POST("/api/v1/sesion/mfa", { body: { codigo: "123456" } });
        expect(llamadas.map((l) => l.metodo)).toEqual(["DELETE", "POST"]);
        for (const l of llamadas) {
            expect(l.cabeceras.get("X-CSRF-Token")).toBe("tok123");
            expect(l.credenciales).toBe("include");
        }
    });

    it("no manda X-CSRF-Token en GET", async () => {
        const { llamadas, fetchFalso } = falso(() => Response.json(yo));
        const api = crearClienteIris({ baseUrl: "http://panel.test", fetch: fetchFalso, leerCookies: () => "iris_csrf=tok123" });
        const datos = await resolver(api.GET("/api/v1/yo"));
        expect(datos.usuario.nombre).toBe("Ana");
        expect(llamadas[0]?.cabeceras.has("X-CSRF-Token")).toBe(false);
        expect(llamadas[0]?.url).toBe("http://panel.test/api/v1/yo");
    });

    it("sin cookie iris_csrf no inventa la cabecera", async () => {
        const { llamadas, fetchFalso } = falso(() => new Response(null, { status: 204 }));
        const api = crearClienteIris({ baseUrl: "http://panel.test", fetch: fetchFalso, leerCookies: () => "" });
        await api.DELETE("/api/v1/sesion");
        expect(llamadas[0]?.cabeceras.has("X-CSRF-Token")).toBe(false);
    });
});

describe("resolver: errores problem+json", () => {
    it("429 demasiados_intentos con Retry-After", async () => {
        const { fetchFalso } = falso(() =>
            problema(
                {
                    type: "urn:iris:problema:demasiados_intentos",
                    title: "Demasiados intentos",
                    status: 429,
                    detail: "Espera antes de volver a intentar",
                },
                { "Retry-After": "540" },
            ),
        );
        const api = crearClienteIris({ baseUrl: "http://panel.test", fetch: fetchFalso });
        const error = await resolver(api.POST("/api/v1/sesion", { body: { correo: "a@b.c", contrasena: "x" } })).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ErrorApi);
        const e = error as ErrorApi;
        expect(e.estado).toBe(429);
        expect(e.codigo).toBe("demasiados_intentos");
        expect(e.reintentarEn).toBe(540);
    });

    it("401 mfa_bloqueado y 422 con errores por campo", async () => {
        let respuesta = problema({ type: "urn:iris:problema:mfa_bloqueado", title: "Demasiados códigos inválidos", status: 401 });
        const { fetchFalso } = falso(() => respuesta);
        const api = crearClienteIris({ baseUrl: "http://panel.test", fetch: fetchFalso });
        const e1 = (await resolver(api.POST("/api/v1/sesion/mfa", { body: { codigo: "000000" } })).catch((e: unknown) => e)) as ErrorApi;
        expect(e1.codigo).toBe("mfa_bloqueado");
        expect(e1.estado).toBe(401);

        respuesta = problema({
            type: "urn:iris:problema:validacion",
            title: "Datos inválidos",
            status: 422,
            errors: [{ field: "body.correo", message: "correo inválido" }],
        });
        const e2 = (await resolver(api.POST("/api/v1/sesion", { body: { correo: "x", contrasena: "y" } })).catch((e: unknown) => e)) as ErrorApi;
        expect(e2.estado).toBe(422);
        expect(e2.errorDeCampo("correo")).toBe("correo inválido");
        expect(e2.errorDeCampo("contrasena")).toBeUndefined();
    });

    it("una respuesta que no es problem+json conserva el estado HTTP", async () => {
        const { fetchFalso } = falso(() => new Response("<html>bad gateway</html>", { status: 502, headers: { "Content-Type": "text/html" } }));
        const api = crearClienteIris({ baseUrl: "http://panel.test", fetch: fetchFalso });
        const e = (await resolver(api.GET("/api/v1/yo")).catch((x: unknown) => x)) as ErrorApi;
        expect(e.estado).toBe(502);
        expect(e.codigo).toBe("http_502");
    });

    it("un fallo de red es sin_conexion", async () => {
        const api = crearClienteIris({
            baseUrl: "http://panel.test",
            fetch: async () => {
                throw new TypeError("fetch failed");
            },
        });
        const e = (await resolver(api.GET("/api/v1/yo")).catch((x: unknown) => x)) as ErrorApi;
        expect(e).toBeInstanceOf(ErrorApi);
        expect(e.codigo).toBe("sin_conexion");
        expect(e.estado).toBe(0);
    });
});

describe("cliente: empresa activa", () => {
    it("manda X-Iris-Empresa en toda petición si hay empresa elegida", async () => {
        const { llamadas, fetchFalso } = falso(() => Response.json(yo));
        const api = crearClienteIris({ baseUrl: "http://panel.test", fetch: fetchFalso, leerCookies: () => "iris_csrf=t", leerEmpresa: () => 20 });
        await api.GET("/api/v1/yo");
        await api.DELETE("/api/v1/sesion");
        expect(llamadas.map((l) => l.cabeceras.get("X-Iris-Empresa"))).toEqual(["20", "20"]);
    });

    it("sin empresa elegida no manda la cabecera", async () => {
        const { llamadas, fetchFalso } = falso(() => Response.json(yo));
        const api = crearClienteIris({ baseUrl: "http://panel.test", fetch: fetchFalso, leerEmpresa: () => undefined });
        await api.GET("/api/v1/yo");
        expect(llamadas[0]?.cabeceras.has("X-Iris-Empresa")).toBe(false);
    });

    it("avisa de los 422/403 de empresa y no de otros errores", async () => {
        const vistos: string[] = [];
        let respuesta = () => problema({ type: "urn:iris:problema:empresa_requerida", title: "Elige una empresa", status: 422 });
        const { fetchFalso } = falso(() => respuesta());
        const api = crearClienteIris({ baseUrl: "http://panel.test", fetch: fetchFalso, leerEmpresa: () => undefined, alProblemaEmpresa: (p) => vistos.push(p) });
        const e = (await resolver(api.GET("/api/v1/tickets")).catch((x: unknown) => x)) as ErrorApi;
        expect(e.codigo).toBe("empresa_requerida");
        respuesta = () => problema({ type: "urn:iris:problema:empresa_no_permitida", title: "Empresa no permitida", status: 403 });
        await resolver(api.GET("/api/v1/yo")).catch(() => undefined);
        // Contrato 0.18.0: escribir en una empresa que Argos retiró.
        respuesta = () => problema({ type: "urn:iris:problema:empresa_retirada", title: "Regla de negocio", status: 422 });
        await resolver(api.POST("/api/v1/tickets", { body: {} as never })).catch(() => undefined);
        // Un número de otra empresa retirada (seguimiento de la #430): no es la empresa activa, no se olvida.
        respuesta = () => problema({ type: "urn:iris:problema:canal_empresa_retirada", title: "Regla de negocio", status: 422 });
        const canal = (await resolver(api.POST("/api/v1/tickets", { body: {} as never })).catch((x: unknown) => x)) as ErrorApi;
        expect(canal.codigo).toBe("canal_empresa_retirada");
        respuesta = () => problema({ type: "urn:iris:problema:prohibido", title: "Sin permiso", status: 403 });
        await resolver(api.GET("/api/v1/yo")).catch(() => undefined);
        expect(vistos).toEqual(["empresa_requerida", "empresa_no_permitida", "empresa_retirada"]);
    });

    it("avisa del 403 cambio_contrasena_requerido (contraseña temporal), no de otros 403", async () => {
        let cambios = 0;
        const empresa: string[] = [];
        let respuesta = () => problema({ type: "urn:iris:problema:cambio_contrasena_requerido", title: "Cambio de contraseña requerido", status: 403 });
        const { fetchFalso } = falso(() => respuesta());
        const api = crearClienteIris({
            baseUrl: "http://panel.test",
            fetch: fetchFalso,
            leerEmpresa: () => undefined,
            alProblemaEmpresa: (p) => empresa.push(p),
            alCambioRequerido: () => cambios++,
        });
        const e = (await resolver(api.GET("/api/v1/tickets")).catch((x: unknown) => x)) as ErrorApi;
        expect(e.codigo).toBe("cambio_contrasena_requerido");
        expect(cambios).toBe(1);
        respuesta = () => problema({ type: "urn:iris:problema:prohibido", title: "Sin permiso", status: 403 });
        await resolver(api.GET("/api/v1/tickets")).catch(() => undefined);
        // Mismo código con otro estado: no es el corte por contraseña temporal.
        respuesta = () => problema({ type: "urn:iris:problema:cambio_contrasena_requerido", title: "x", status: 422 });
        await resolver(api.GET("/api/v1/tickets")).catch(() => undefined);
        expect(cambios).toBe(1);
        expect(empresa).toEqual([]);
    });

    it("avisa del 403 mfa_requerido (administrador sin MFA con el ajuste encendido), no de otros", async () => {
        let mfa = 0;
        let cambios = 0;
        let respuesta = () => problema({ type: "urn:iris:problema:mfa_requerido", title: "Verificación en dos pasos requerida", status: 403 });
        const { fetchFalso } = falso(() => respuesta());
        const api = crearClienteIris({
            baseUrl: "http://panel.test",
            fetch: fetchFalso,
            leerEmpresa: () => undefined,
            alCambioRequerido: () => cambios++,
            alMfaRequerido: () => mfa++,
        });
        const e = (await resolver(api.GET("/api/v1/usuarios")).catch((x: unknown) => x)) as ErrorApi;
        expect(e.codigo).toBe("mfa_requerido");
        expect(mfa).toBe(1);
        respuesta = () => problema({ type: "urn:iris:problema:mfa_requerido", title: "x", status: 422 });
        await resolver(api.GET("/api/v1/usuarios")).catch(() => undefined);
        respuesta = () => problema({ type: "urn:iris:problema:prohibido", title: "Sin permiso", status: 403 });
        await resolver(api.GET("/api/v1/usuarios")).catch(() => undefined);
        expect(mfa).toBe(1);
        expect(cambios).toBe(0);
    });

    it("los arreglos de la query van separados por coma", async () => {
        const { llamadas, fetchFalso } = falso(() => Response.json({ data: [], nextCursor: null }));
        const api = crearClienteIris({ baseUrl: "http://panel.test", fetch: fetchFalso, leerEmpresa: () => undefined });
        await api.GET("/api/v1/tickets", { params: { query: { estado: ["nuevo", "abierto"], prioridad: ["alta"] } } });
        const url = new URL(llamadas[0]?.url ?? "");
        expect(url.searchParams.getAll("estado")).toEqual(["nuevo,abierto"]);
        expect(url.searchParams.get("prioridad")).toBe("alta");
    });
});

describe("cliente: re-autenticación (sesión desde Argos)", () => {
    const problemaReaut = () =>
        new Response(JSON.stringify({ type: "urn:iris:problema:reautenticacion_requerida", title: "Re-autenticación requerida", status: 403 }), {
            status: 403,
            headers: { "Content-Type": "application/problem+json" },
        });

    it("con 403 reautenticacion_requerida pide la contraseña y repite la acción con el mismo cuerpo y la clave derivada", async () => {
        const cuerpos: string[] = [];
        const claves: (string | null)[] = [];
        let n = 0;
        const fetchFalso: typeof fetch = async (entrada) => {
            const p = entrada as Request;
            cuerpos.push(await p.text());
            claves.push(p.headers.get("Idempotency-Key"));
            n += 1;
            return n === 1 ? problemaReaut() : new Response(null, { status: 204 });
        };
        let pedidas = 0;
        const api = crearClienteIris({
            baseUrl: "http://panel.test",
            fetch: fetchFalso,
            leerCookies: () => "iris_csrf=tok",
            reautenticar: async () => {
                pedidas += 1;
                return true;
            },
        });
        const r = await api.POST("/api/v1/usuarios/{id}/vinculos-sso/{vinculoId}/borrar", {
            params: { path: { id: 3, vinculoId: 9 } },
            body: { motivo: "ya no uso Argos" },
            headers: { "Idempotency-Key": "k1" },
        });
        expect(r.response.status).toBe(204);
        expect(pedidas).toBe(1);
        expect(cuerpos).toEqual(['{"motivo":"ya no uso Argos"}', '{"motivo":"ya no uso Argos"}']);
        expect(claves).toEqual(["k1", "k1:reaut"]);
    });

    it("si se cancela, la acción recibe el 403; el propio reautenticar nunca se repite", async () => {
        const { llamadas, fetchFalso } = falso(problemaReaut);
        const api = crearClienteIris({ baseUrl: "http://panel.test", fetch: fetchFalso, leerCookies: () => "", reautenticar: async () => false });
        const r = await api.POST("/api/v1/usuarios/{id}/vinculos-sso/{vinculoId}/borrar", { params: { path: { id: 3, vinculoId: 9 } }, body: {} });
        expect(r.response.status).toBe(403);
        expect(llamadas).toHaveLength(1);

        let pedidas = 0;
        const otro = crearClienteIris({
            baseUrl: "http://panel.test",
            fetch: fetchFalso,
            leerCookies: () => "",
            reautenticar: async () => {
                pedidas += 1;
                return true;
            },
        });
        await otro.POST("/api/v1/sesion/reautenticar", { body: { contrasena: "x" } });
        expect(pedidas).toBe(0);
    });

    it.each([
        ["la API guarda el 403", true],
        ["la API no guarda el 403", false],
    ])("si la respuesta de la repetición se pierde, «Reintentar» con la misma clave no ejecuta la acción otra vez (%s)", async (_caso, guardar403) => {
        // API falsa con idempotencia como nucleo/idempotencia.go: guarda toda respuesta < 500 por clave.
        const guardadas = new Map<string, { status: number; cuerpo: string }>();
        let reautenticada = false;
        let ejecuciones = 0;
        let perderSiguiente = false;
        const fetchFalso: typeof fetch = async (entrada) => {
            const p = entrada as Request;
            const clave = p.headers.get("Idempotency-Key") ?? "";
            let r = guardadas.get(clave);
            if (!r) {
                if (!reautenticada) {
                    r = { status: 403, cuerpo: JSON.stringify({ type: "urn:iris:problema:reautenticacion_requerida", title: "Re-autenticación requerida", status: 403 }) };
                    if (guardar403) guardadas.set(clave, r);
                } else {
                    ejecuciones += 1;
                    r = { status: 201, cuerpo: JSON.stringify({ id: ejecuciones }) };
                    guardadas.set(clave, r);
                }
            }
            if (perderSiguiente && r.status === 201) {
                perderSiguiente = false;
                throw new TypeError("La conexión se cortó");
            }
            return new Response(r.cuerpo, { status: r.status, headers: { "Content-Type": r.status === 403 ? "application/problem+json" : "application/json" } });
        };
        const api = crearClienteIris({
            baseUrl: "http://panel.test",
            fetch: fetchFalso,
            leerCookies: () => "iris_csrf=tok",
            reautenticar: async () => {
                reautenticada = true;
                return true;
            },
        });
        const pedir = (clave: string) =>
            resolver(
                api.POST("/api/v1/usuarios/{id}/vinculos-sso", {
                    params: { path: { id: 3 }, header: { "Idempotency-Key": clave } },
                    body: { conector_id: 1, id_externo: "argos-9" },
                }),
            );
        // 1.ª vez: 403 → re-autentica → la repetición (K1:reaut) corre, pero su respuesta se pierde.
        perderSiguiente = true;
        const error = await pedir("K1").catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ErrorApi);
        expect((error as ErrorApi).estado).toBe(0);
        // «Reintentar» con la misma clave (claveTrasError la conserva sin respuesta): va a K1:reaut.
        const otra = await pedir(claveTrasError(error, "K1"));
        expect(otra).toEqual({ id: 1 });
        expect(ejecuciones).toBe(1);
    });
});

describe("clave de idempotencia tras un error (`claveTrasError`, la regla del kit)", () => {
    const error = (estado: number, codigo = "x") => new ErrorApi({ estado, codigo, titulo: "x" });

    it.each([400, 409, 422])("%i (4xx definitivo): clave nueva", (estado) => {
        const nueva = claveTrasError(error(estado), "K1");
        expect(nueva).not.toBe("K1");
        expect(nueva.length).toBeGreaterThan(8);
    });

    it.each([408, 429, 500, 503])("%i: conserva la clave para que el reintento sea idempotente", (estado) => {
        expect(claveTrasError(error(estado), "K1")).toBe("K1");
    });

    it("sin red (estado 0, o un TypeError de fetch): conserva la clave", () => {
        expect(claveTrasError(error(0, "sin_conexion"), "K1")).toBe("K1");
        expect(claveTrasError(new TypeError("Failed to fetch"), "K1")).toBe("K1");
    });

    it("503 `argos_no_disponible` (la operación pudo llegar a Argos): conserva la clave", () => {
        expect(claveTrasError(error(503, "argos_no_disponible"), "K1")).toBe("K1");
    });

    it("409 `idempotencia_en_proceso` (el primer intento sigue corriendo): conserva la clave", () => {
        expect(claveTrasError(error(409, "idempotencia_en_proceso"), "K1")).toBe("K1");
    });

    it("409 `idempotencia_no_repetible` (la acción ya se hizo): conserva la clave, así un nuevo envío no la repite", () => {
        expect(claveTrasError(error(409, "idempotencia_no_repetible"), "K1")).toBe("K1");
    });

    it("409 `idempotencia_resultado_incierto` (pudo hacerse): conserva la clave", () => {
        expect(claveTrasError(error(409, "idempotencia_resultado_incierto"), "K1")).toBe("K1");
    });
});
