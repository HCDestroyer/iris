import type { Schema } from "@iris/contratos";
import type { Route } from "@playwright/test";

/*
 * Clientes de otros servidores Argos en la API falsa (contrato con Argos 0.20.0 §16), con los tipos de
 * `packages/contratos`. Trae a propósito lo que confunde clientes: el número 877 existe en Servidor Sur, en
 * Servidor Este y en este Argos, y son tres personas distintas; en Servidor Sur, además, está en dos
 * empresas. Las reglas son las del servidor: un servidor que falla no hace fallar la búsqueda, el teléfono
 * viene recortado y la dirección solo sale al leer la ficha.
 */

type Permiso = Schema<"Permiso">;
type Problema = Schema<"Problema">;
type Ficha = Schema<"FichaDirectorio">;
type Servidor = Schema<"ServidorDirectorio">;
type Ref = { servidorUid: string; empresaId: number; clienteId: number };

export const SUR: Servidor = { id: 2, servidorUid: "0193f5a2-7c41-7b9e-9d3a-5e2f1c8b4a17", nombre: "Servidor Sur", nivelMaximo: "servicios", estado: "ok" };
export const ESTE: Servidor = { id: 3, servidorUid: "0193f5a3-4e08-7f61-a2c9-3d6b8e1f0a95", nombre: "Servidor Este", nivelMaximo: "basica", estado: "ok" };
/** Aquí Ana solo ve la fila: ni la ficha ni crear tickets. */
export const NORTE: Servidor = { id: 4, servidorUid: "0193f5a4-9b12-7d04-8e6f-1a2b3c4d5e6f", nombre: "Servidor Norte", nivelMaximo: "resultado", estado: "ok" };

const LEIDO = "2026-12-26T15:00:00Z";
const servicio = (id: number, codigo: string, plan: string, estado: Schema<"ServicioDirectorio">["estado"], direccion: string): Schema<"ServicioDirectorio"> => ({ id, codigo, plan, estado, direccion, tipo: "internet", desde: "2025-03-01" });

function ficha(s: Servidor, datos: Partial<Ficha> & Pick<Ficha, "clienteId" | "codigo" | "nombre" | "empresa">): Ficha {
    return {
        servidorUid: s.servidorUid,
        servidorNombre: s.nombre,
        nivel: "servicios",
        tipo: "persona",
        estadoGeneral: "activo",
        serviciosTotal: datos.servicios?.length ?? 1,
        zona: null,
        municipio: null,
        telefono: null,
        movil: null,
        correo: null,
        direccion: null,
        referencia: null,
        servicios: null,
        leidoEn: LEIDO,
        ...datos,
    };
}

/** El de las maquetas: Juan Pérez López, 877 en Servidor Sur. */
export const JUAN_SUR = ficha(SUR, {
    clienteId: 877,
    codigo: "CL-0877",
    nombre: "Juan Pérez López",
    empresa: { id: 1, nombre: "Fibra Sur" },
    estadoGeneral: "suspendido",
    municipio: "Escuintla",
    movil: "5512 3321",
    correo: "juan.perez@correo.gt",
    direccion: "3a avenida 8-15, zona 2, Escuintla",
    referencia: "Portón verde",
    servicios: [servicio(8771, "SV-877-A", "Fibra 50 Mb/s", "suspendido", "3a avenida 8-15, zona 2"), servicio(8772, "SV-877-B", "Fibra 20 Mb/s", "activo", "Bodega, km 60")],
});
const FICHAS: Ficha[] = [
    JUAN_SUR,
    // El mismo 877 de Servidor Sur en otra empresa de ese servidor.
    ficha(SUR, { clienteId: 877, codigo: "CL-0877", nombre: "Juan Pérez López", empresa: { id: 2, nombre: "Cable Costa" }, municipio: "Escuintla", movil: "5512 3321", direccion: "Local 4, mercado de la Costa", servicios: [servicio(8779, "SV-877-C", "TV Básica", "activo", "Local 4")] }),
    // El 877 de Servidor Este es otra persona, y allá solo se lee el nivel básico.
    ficha(ESTE, { clienteId: 877, codigo: "C-000877", nombre: "Juana Pérez Cuc", empresa: { id: 1, nombre: "Red Oriente" }, nivel: "basica", zona: "Centro", telefono: "7942 1100", direccion: "Barrio El Centro, Zacapa" }),
    ficha(ESTE, { clienteId: 1530, codigo: "C-001530", nombre: "Juan Pérez Tzoc", empresa: { id: 1, nombre: "Red Oriente" }, nivel: "basica", zona: "Centro", telefono: "7942 2200" }),
    ficha(NORTE, { clienteId: 44, codigo: "N-0044", nombre: "Marta Juárez Pérez", empresa: { id: 1, nombre: "Norte Digital" }, municipio: "Cobán", telefono: "7951 4400" }),
];

/** El 877 de ESTE Argos: otra persona más. Solo existe con la opción `directorio`. */
export const JUAN_PROPIO: Schema<"ClienteResumen"> = {
    id: 877,
    empresaId: 10,
    codigo: "CL-1042",
    nombre: "Juan Pérez García",
    telefono: "5555 0142",
    direccion: "4a calle 3-21, zona 1",
    lat: null,
    lon: null,
    zonaId: 1,
    estado: "activo",
    tipo: "persona",
    tipoDocumentoFiscal: "cf",
    nitCui: "",
    nitCuiMostrar: "CF",
    movil: "",
    correo: "",
    telefonos: [{ tipo: "telefono", original: "5555 0142", e164: "+50255550142", mostrar: "+502 5555 0142" }],
    zonaNombre: "Zona norte",
    sincronizadoEn: "2026-10-27T20:15:00Z",
};

const clave = (r: Ref) => `${r.servidorUid}:${r.empresaId}:${r.clienteId}`;
const refDe = (f: Ficha): Ref => ({ servidorUid: f.servidorUid, empresaId: f.empresa.id, clienteId: f.clienteId });

/** La copia que guarda un ticket: sin dirección ni referencia (no hay dónde guardarlas). */
export function copiaExterna(f: Ficha, servicioId?: number, leidoEn: string = new Date().toISOString()): Schema<"ClienteExterno"> {
    const s = f.servicios?.find((x) => x.id === servicioId);
    return {
        servidorUid: f.servidorUid,
        servidorNombre: f.servidorNombre,
        empresaId: f.empresa.id,
        empresaNombre: f.empresa.nombre,
        clienteId: f.clienteId,
        codigo: f.codigo,
        nombre: f.nombre,
        tipo: f.tipo,
        zona: f.zona,
        municipio: f.municipio,
        telefono: f.movil ?? f.telefono,
        correo: f.correo,
        ...(s ? { servicio: { id: s.id, codigo: s.codigo, plan: s.plan, estado: s.estado } } : {}),
        soloAtencion: true,
        leidoEn,
        anonimizado: false,
    };
}

/** Motivos con los que la instalación no tiene el directorio (`GET /yo` sin `directorio`). */
export const SIN_DIRECTORIO: ReadonlySet<string> = new Set(["sin_conector", "contrato", "capacidad_apagada"]);

export type OpcionesDirectorio = {
    /** Por qué no se puede usar (`GET /directorio/servidores`). */
    motivo?: NonNullable<Schema<"DisponibilidadDirectorio">["motivo"]>;
    detalle?: string;
    /** Servidores (por id) que no responden hasta `api.directorio.revivir`. */
    caidos?: number[];
};

export type ApiDirectorio = {
    /** Cuerpos de `POST /directorio/buscar`. */
    busquedas: Schema<"EntradaBuscarDirectorio">[];
    lecturas: Schema<"EntradaLeerDirectorio">[];
    /** Refrescos pedidos, por ticket. */
    refrescos: number[];
    revivir: (servidorId: number) => void;
    /** Ese servidor contesta `ok`, pero con una fila que Iris no entiende (`completa: false`); con `false`, ya no. */
    estropear: (servidorId: number, si?: boolean) => void;
    /** Retiene la respuesta de las búsquedas con ese texto (o de «leer», con `"leer"`); devuelve cómo soltarla. */
    retener: (que: string) => () => void;
    /** Las próximas `n` peticiones a esa ruta (`buscar`, `leer`) responden 429 con `Retry-After`. */
    limitar: (ruta: "buscar" | "leer", segundos: number, n?: number) => void;
    /** Qué contesta el próximo refresco del ticket (por omisión, según la antigüedad de la copia). */
    alRefrescar: (r: { resultado: Schema<"RefrescoClienteExterno">["resultado"]; detalle?: string }) => void;
    copiaDe: (e: Schema<"EntradaClienteExterno">) => Schema<"ClienteExterno"> | undefined;
    manejar: (p: { route: Route; metodo: string; ruta: string; cuerpo: unknown; puede: (p: Permiso) => boolean; visibles: Schema<"Ticket">[] }) => Promise<boolean>;
};

const P = (codigo: string, status: number, title: string, detail: string): Problema => ({ type: `urn:iris:problema:${codigo}`, title, status, detail });
const json = (route: Route, cuerpo: unknown) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(cuerpo) });
const problema = (route: Route, p: Problema, cabeceras: Record<string, string> = {}) => route.fulfill({ status: p.status, headers: { "Content-Type": "application/problem+json", ...cabeceras }, body: JSON.stringify(p) });

const normal = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export function apiDirectorio(opciones: OpcionesDirectorio | undefined): ApiDirectorio {
    const caidos = new Set(opciones?.caidos ?? []);
    const estropeados = new Set<number>();
    const retenidas = new Map<string, Promise<void>>();
    const limites: Record<"buscar" | "leer", { segundos: number; n: number }> = { buscar: { segundos: 0, n: 0 }, leer: { segundos: 0, n: 0 } };
    const refrescosPedidos: { resultado: Schema<"RefrescoClienteExterno">["resultado"]; detalle?: string }[] = [];
    const busquedas: Schema<"EntradaBuscarDirectorio">[] = [];
    const lecturas: Schema<"EntradaLeerDirectorio">[] = [];
    const refrescos: number[] = [];
    const buscarFicha = (r: Ref) => FICHAS.find((f) => clave(refDe(f)) === clave(r));

    function buscar(e: Schema<"EntradaBuscarDirectorio">): Schema<"ResultadoDirectorio"> {
        const q = normal(e.q.trim());
        const digitos = q.replace(/\D/g, "");
        const pedidos = [SUR, ESTE, NORTE].filter((s) => !e.servidores || e.servidores.includes(s.id));
        const servidores: Schema<"ServidorConsultado">[] = [];
        const data: Schema<"ClienteDirectorio">[] = [];
        for (const s of pedidos) {
            if (caidos.has(s.id)) {
                servidores.push({ id: s.id, servidorUid: s.servidorUid, nombre: s.nombre, estado: "sin_respuesta", motivo: "timeout", resultados: null, truncado: false });
                continue;
            }
            const filas = FICHAS.filter((f) => f.servidorUid === s.servidorUid).filter((f) => normal(f.nombre).includes(q) || normal(f.codigo) === q || (digitos.length >= 8 && [f.movil, f.telefono].some((t) => t?.replace(/\D/g, "") === digitos)));
            servidores.push({ id: s.id, servidorUid: s.servidorUid, nombre: s.nombre, estado: "ok", motivo: null, resultados: filas.length, truncado: false });
            for (const f of filas) {
                // Como Argos: las filas del mismo cliente en dos empresas llevan el mismo grupo.
                const mismaFicha = filas.some((x) => x.clienteId === f.clienteId && x.empresa.id !== f.empresa.id);
                data.push({
                    servidorId: s.id,
                    servidorUid: s.servidorUid,
                    servidorNombre: s.nombre,
                    empresa: f.empresa,
                    clienteId: f.clienteId,
                    codigo: f.codigo,
                    nombre: f.nombre,
                    tipo: f.tipo,
                    estadoGeneral: f.estadoGeneral,
                    serviciosTotal: f.serviciosTotal,
                    serviciosTotalCliente: FICHAS.filter((x) => x.servidorUid === f.servidorUid && x.clienteId === f.clienteId).reduce((n, x) => n + x.serviciosTotal, 0),
                    zona: f.zona,
                    municipio: f.municipio,
                    telefonoFinal: (f.movil ?? f.telefono)?.slice(-4) ?? null,
                    coincidencia: "nombre",
                    grupo: mismaFicha ? 1 : null,
                    grupoTipo: mismaFicha ? "misma_ficha" : null,
                });
            }
        }
        return { data, servidores, completa: servidores.every((s) => s.estado === "ok" && !estropeados.has(s.id)) };
    }

    function limitada(ruta: "buscar" | "leer", route: Route): Promise<void> | null {
        const l = limites[ruta];
        if (l.n <= 0) return null;
        l.n -= 1;
        return problema(route, P("limite_busquedas", 429, "Demasiados intentos", "Hiciste demasiadas búsquedas en otros servidores; espera un momento"), { "Retry-After": String(l.segundos) });
    }

    return {
        busquedas,
        lecturas,
        refrescos,
        revivir: (id) => caidos.delete(id),
        estropear: (id, si = true) => {
            if (si) estropeados.add(id);
            else estropeados.delete(id);
        },
        retener: (que) => {
            let soltar: () => void = () => undefined;
            retenidas.set(
                que,
                new Promise((listo) => {
                    soltar = () => listo();
                }),
            );
            return () => soltar();
        },
        limitar: (ruta, segundos, n = 1) => {
            limites[ruta] = { segundos, n };
        },
        alRefrescar: (r) => refrescosPedidos.push(r),
        copiaDe: (e) => {
            const f = buscarFicha(e);
            return f ? copiaExterna(f, e.servicioId) : undefined;
        },
        async manejar({ route, metodo, ruta, cuerpo, puede, visibles }) {
            const refresco = /^\/api\/v1\/tickets\/(\d+)\/refrescar-cliente-externo$/.exec(ruta);
            if (refresco && metodo === "POST") {
                const t = visibles.find((x) => x.id === Number(refresco[1]));
                if (!t?.clienteExterno) {
                    await problema(route, P("ticket_sin_cliente_externo", 422, "Datos inválidos", "El ticket no es de un cliente de otro servidor Argos"));
                    return true;
                }
                refrescos.push(t.id);
                const x = t.clienteExterno;
                const reciente = Date.now() - Date.parse(x.leidoEn) <= 15 * 60_000;
                // El mismo orden que la API: sin el permiso, la copia vencida se devuelve como está.
                const r = x.anonimizado
                    ? { resultado: "anonimizado" as const }
                    : reciente
                      ? { resultado: "vigente" as const }
                      : !puede("clientes.directorio")
                        ? { resultado: "sin_permiso" as const }
                        : (refrescosPedidos.shift() ?? { resultado: "actualizado" as const });
                if (r.resultado === "actualizado") {
                    const f = buscarFicha(x);
                    if (f) t.clienteExterno = copiaExterna(f, x.servicio?.id);
                } else if (r.resultado === "anonimizado" && !x.anonimizado) {
                    t.clienteExterno = { ...x, codigo: null, nombre: null, tipo: null, zona: null, municipio: null, telefono: null, correo: null, ...(x.servicio ? { servicio: { id: x.servicio.id, codigo: null, plan: null, estado: null } } : {}), anonimizado: true };
                    t.contacto = { nombre: null, telefono: null, correo: null, verificado: true };
                    t.version += 1;
                }
                await json(route, { resultado: r.resultado, detalle: ("detalle" in r ? r.detalle : undefined) ?? null, ticket: t } satisfies Schema<"RefrescoClienteExterno">);
                return true;
            }
            if (!ruta.startsWith("/api/v1/directorio/")) return false;
            if (!puede("clientes.directorio")) {
                await problema(route, P("prohibido", 403, "Sin permiso", "Falta el permiso clientes.directorio"));
                return true;
            }
            if (ruta === "/api/v1/directorio/servidores") {
                const disponible = !opciones?.motivo;
                await json(route, { disponible, motivo: opciones?.motivo ?? null, detalle: opciones?.detalle ?? null, servidores: disponible ? [SUR, ESTE, NORTE] : [] } satisfies Schema<"DisponibilidadDirectorio">);
                return true;
            }
            if (ruta === "/api/v1/directorio/buscar") {
                const e = cuerpo as Schema<"EntradaBuscarDirectorio">;
                busquedas.push(e);
                const respuesta = buscar(e);
                await retenidas.get(e.q);
                await (limitada("buscar", route) ?? json(route, respuesta));
                return true;
            }
            if (ruta === "/api/v1/directorio/clientes/leer") {
                const e = cuerpo as Schema<"EntradaLeerDirectorio">;
                lecturas.push(e);
                await retenidas.get("leer");
                const f = buscarFicha(e);
                if (e.servidorUid === NORTE.servidorUid) {
                    await problema(route, P("directorio_nivel_no_permitido", 403, "Sin permiso en ese servidor", "Tu alcance en Argos no permite leer la ficha en ese servidor"));
                    return true;
                }
                await (limitada("leer", route) ?? (f ? json(route, e.nivel === "basica" ? { ...f, nivel: "basica", servicios: null } : f) : problema(route, P("cliente_externo_no_encontrado", 404, "El cliente ya no existe", "Ese cliente ya no existe en su servidor"))));
                return true;
            }
            return false;
        },
    };
}
