// Aviso en vivo de la app de campo (`GET /campo/eventos`): el flujo solo dice «hay cambios», la app
// despierta el motor, que pide `/campo/cambios`; reconexión, esperas, segundo plano y el aviso
// «Datos del cliente actualizados» de la orden, sin tocar la cola local.
import { describe, expect, it } from "vitest";
import type { FetchFlujo, RespuestaFlujo } from "./chat/flujo-fetch";
import type { ClienteCampo, OrdenCampo } from "./contrato";
import { ErrorTransporte } from "./errores";
import { ordenDePrueba } from "./pruebas/fabricas";
import { montar } from "./pruebas/montaje";
import { vaciarPromesas } from "./pruebas/reloj-manual";
import { crearVivoCampoFetch, datosDelClienteCambiaron, RUTA_EVENTOS_CAMPO, TiempoRealCampo, type AbrirVivoCampo, type OyentesVivo } from "./vivo";

const codificar = (t: string) => new TextEncoder().encode(t);

function cliente(parcial: Partial<ClienteCampo> = {}): ClienteCampo {
    return {
        id: 101,
        codigo: "C-101",
        nombre: "Rosa Ajú",
        telefono: "2233-4455",
        direccion: "Zona 3",
        lat: 14.6,
        lon: -90.5,
        estado: "activo",
        sincronizadoEn: "2026-10-28T15:00:00Z",
        telefonos: [{ tipo: "telefono", original: "2233-4455", e164: "+50222334455", mostrar: "+502 2233 4455" }],
        ...parcial,
    };
}

/** Temporizador manual (reconexión). */
function temporizador() {
    let ahora = 0;
    const pendientes = new Map<number, { vence: number; fn: () => void }>();
    let siguiente = 0;
    return {
        ahora: () => ahora,
        programar: (fn: () => void, ms: number) => {
            siguiente += 1;
            pendientes.set(siguiente, { vence: ahora + ms, fn });
            return siguiente;
        },
        cancelar: (id: unknown) => {
            pendientes.delete(id as number);
        },
        avanzar: (ms: number) => {
            ahora += ms;
            for (const [id, t] of [...pendientes]) {
                if (t.vence <= ahora) {
                    pendientes.delete(id);
                    t.fn();
                }
            }
        },
        esperas: () => [...pendientes.values()].map((t) => t.vence - ahora),
    };
}

/** Flujos falsos: el servidor abre, avisa o cierra cada uno. */
function servidorFalso() {
    const flujos: { oyentes: OyentesVivo; cerrado: boolean }[] = [];
    const abrir: AbrirVivoCampo = (oyentes) => {
        const f = { oyentes, cerrado: false };
        flujos.push(f);
        return {
            cerrar: () => {
                f.cerrado = true;
            },
        };
    };
    const ultimo = () => {
        const f = flujos[flujos.length - 1];
        if (!f) {
            throw new Error("sin flujos");
        }
        return f;
    };
    return { abrir, flujos, ultimo, abiertos: () => flujos.filter((f) => !f.cerrado).length };
}

describe("TiempoRealCampo", () => {
    it("abre al frente, avisa al abrir y con cada `cambios`, y reconecta a los 3 s", () => {
        const s = servidorFalso();
        const t = temporizador();
        let avisos = 0;
        const estados: string[] = [];
        const vivo = new TiempoRealCampo({ abrir: s.abrir, alAviso: () => (avisos += 1), alCambiarEstado: (e) => estados.push(e), ...t });
        vivo.alFrente();
        vivo.alFrente();
        expect(s.flujos).toHaveLength(1);
        s.ultimo().oyentes.alAbrir();
        expect(avisos).toBe(1);
        s.ultimo().oyentes.alAviso();
        s.ultimo().oyentes.alAviso();
        expect(avisos).toBe(3);
        // El servidor cierra a los 30 min: reconecta a los 3 s.
        t.avanzar(30 * 60_000);
        s.ultimo().oyentes.alCerrar();
        expect(vivo.estado).toBe("esperando");
        expect(t.esperas()).toEqual([3_000]);
        t.avanzar(3_000);
        expect(s.flujos).toHaveLength(2);
        expect(estados).toEqual(["conectando", "en_vivo", "esperando", "conectando"]);
    });

    it("flujos cortos seguidos esperan el doble cada vez (con tope); uno largo vuelve a 3 s", () => {
        const s = servidorFalso();
        const t = temporizador();
        const vivo = new TiempoRealCampo({ abrir: s.abrir, alAviso: () => undefined, esperaMaxMs: 20_000, ...t });
        vivo.alFrente();
        const esperas: number[] = [];
        for (let i = 0; i < 5; i += 1) {
            s.ultimo().oyentes.alCerrar(new ErrorTransporte("red", "sin señal"));
            const espera = t.esperas()[0] ?? 0;
            esperas.push(espera);
            t.avanzar(espera);
        }
        expect(esperas).toEqual([6_000, 12_000, 20_000, 20_000, 20_000]);
        s.ultimo().oyentes.alAbrir();
        t.avanzar(10_000);
        s.ultimo().oyentes.alCerrar();
        expect(t.esperas()).toEqual([3_000]);
    });

    it("429 o 503 esperan su Retry-After; 401 y 403 lo detienen", () => {
        const s = servidorFalso();
        const t = temporizador();
        const vivo = new TiempoRealCampo({ abrir: s.abrir, alAviso: () => undefined, ...t });
        vivo.alFrente();
        s.ultimo().oyentes.alCerrar(new ErrorTransporte("http", "demasiados", 429, null, new Headers({ "Retry-After": "30" })));
        expect(t.esperas()).toEqual([30_000]);
        t.avanzar(30_000);
        s.ultimo().oyentes.alCerrar(new ErrorTransporte("http", "agotados", 503));
        expect(t.esperas()).toEqual([300_000]);
        t.avanzar(300_000);
        s.ultimo().oyentes.alCerrar(new ErrorTransporte("http", "sin sesión", 401));
        expect(vivo.estado).toBe("detenido");
        expect(t.esperas()).toEqual([]);
        vivo.alFrente();
        expect(s.flujos).toHaveLength(3);
    });

    it("en segundo plano cierra y no reconecta; al volver al frente abre otro", () => {
        const s = servidorFalso();
        const t = temporizador();
        let avisos = 0;
        const vivo = new TiempoRealCampo({ abrir: s.abrir, alAviso: () => (avisos += 1), ...t });
        vivo.alFrente();
        const primero = s.ultimo();
        primero.oyentes.alAbrir();
        vivo.aSegundoPlano();
        expect(primero.cerrado).toBe(true);
        // Un aviso tardío del flujo cerrado no cuenta.
        primero.oyentes.alAviso();
        primero.oyentes.alCerrar();
        expect(avisos).toBe(1);
        expect(t.esperas()).toEqual([]);
        expect(vivo.estado).toBe("apagado");
        vivo.alFrente();
        expect(s.abiertos()).toBe(1);
        vivo.detener();
        expect(s.abiertos()).toBe(0);
        vivo.alFrente();
        expect(s.flujos).toHaveLength(2);
    });
});

describe("crearVivoCampoFetch", () => {
    it("lee `cambios` de GET /campo/eventos con las cabeceras de la app e ignora lo demás", async () => {
        let controlador!: ReadableStreamDefaultController<Uint8Array>;
        const pedidos: { url: string; cabeceras: Record<string, string> }[] = [];
        const fetch: FetchFlujo = async (url, init) => {
            pedidos.push({ url, cabeceras: init.headers });
            const body = new ReadableStream<Uint8Array>({
                start(c) {
                    controlador = c;
                },
            });
            return { ok: true, status: 200, headers: new Headers(), body, json: async () => ({}) } as RespuestaFlujo;
        };
        const abrir = crearVivoCampoFetch({ baseUrl: "https://iris.ejemplo.gt", fetch, cabeceras: () => ({ "X-Iris-Empresa": "3" }) });
        let abierto = 0;
        let avisos = 0;
        let cerrado: ErrorTransporte | undefined | null = null;
        abrir({ alAbrir: () => (abierto += 1), alAviso: () => (avisos += 1), alCerrar: (e) => (cerrado = e) });
        await vaciarPromesas();
        expect(pedidos[0]).toMatchObject({ url: `https://iris.ejemplo.gt${RUTA_EVENTOS_CAMPO}`, cabeceras: { "X-Iris-Empresa": "3", Accept: "text/event-stream" } });
        expect(abierto).toBe(1);
        controlador.enqueue(codificar("retry: 3000\n\nid: 7\nevent: cambios\ndata: {}\n\n: latido\n\nevent: otro\ndata: {}\n\nid: 9\nevent: camb"));
        await vaciarPromesas();
        expect(avisos).toBe(1);
        controlador.enqueue(codificar("ios\ndata: {}\n\n"));
        await vaciarPromesas();
        expect(avisos).toBe(2);
        controlador.close();
        await vaciarPromesas();
        expect(cerrado).toBeUndefined();
    });

    it("un 403 cierra con el error (el motor lo descubre en su pasada)", async () => {
        const fetch: FetchFlujo = async () =>
            ({ ok: false, status: 403, headers: new Headers(), body: null, json: async () => ({ type: "urn:iris:problema:prohibido", title: "Prohibido", status: 403 }) }) as RespuestaFlujo;
        let error: ErrorTransporte | undefined;
        crearVivoCampoFetch({ baseUrl: "", fetch })({ alAbrir: () => undefined, alAviso: () => undefined, alCerrar: (e) => (error = e) });
        await vaciarPromesas();
        expect(error?.status).toBe(403);
    });
});

describe("datosDelClienteCambiaron", () => {
    it("cuenta lo que el técnico ve de Argos y nada más", () => {
        const base = ordenDePrueba(1, { cliente: cliente() });
        expect(datosDelClienteCambiaron(base, { ...base, version: 9, notas: [] })).toBe(false);
        expect(datosDelClienteCambiaron(base, { ...base, cliente: cliente({ sincronizadoEn: "2026-10-29T00:00:00Z" }) })).toBe(false);
        expect(datosDelClienteCambiaron(base, { ...base, cliente: cliente({ nombre: "Rosa Ajú de León" }) })).toBe(true);
        expect(
            datosDelClienteCambiaron(base, {
                ...base,
                cliente: cliente({ telefonos: [{ tipo: "movil", original: "5512 3344", e164: "+50255123344", mostrar: "+502 5512 3344" }] }),
            }),
        ).toBe(true);
        expect(datosDelClienteCambiaron(base, { ...base, clienteId: 999 })).toBe(true);
        expect(datosDelClienteCambiaron(base, { ...base, direccion: "Otra dirección" })).toBe(true);
        const sinCliente: OrdenCampo = { ...base };
        delete sinCliente.cliente;
        expect(datosDelClienteCambiaron(base, sinCliente)).toBe(true);
    });
});

describe("motor y aviso en vivo", () => {
    it("un aviso del servidor corre la pasada ya y la orden muestra «Datos del cliente actualizados» sin perder la cola", async () => {
        const { motor, transporte, reloj } = await montar();
        // El técnico la tiene abierta; despacho no hizo nada, pero en Argos cambió el nombre.
        const cambiada = ordenDePrueba(1, { cliente: cliente({ nombre: "Rosa Ajú de León" }) });
        let pedidas = 0;
        transporte.cambios = (cursor) => {
            pedidas += 1;
            return pedidas === 1 ? { cambios: [], cursor, hayMas: false } : { cambios: [{ tipo: "actualizada", ordenId: 1, orden: cambiada }], cursor: "c2", hayMas: false };
        };
        transporte.sinRed = true;
        motor.iniciar();
        await vaciarPromesas();
        transporte.sinRed = false;
        // Pasada sin cambios (tras la espera), luego el bucle duerme el intervalo.
        await reloj.avanzar(60_000);
        expect(pedidas).toBe(1);
        expect(motor.obtenerOrden(1)?.datosClienteActualizados).toBe(false);
        // El flujo avisa: la pasada corre sin esperar el minuto.
        motor.avisoDelServidor();
        await vaciarPromesas();
        expect(pedidas).toBe(2);
        const orden = motor.obtenerOrden(1);
        expect(orden?.cliente?.nombre).toBe("Rosa Ajú de León");
        expect(orden?.datosClienteActualizados).toBe(true);
        expect(motor.obtenerOrden(2)?.datosClienteActualizados).toBe(false);
        motor.descartarDatosCliente(1);
        expect(motor.obtenerOrden(1)?.datosClienteActualizados).toBe(false);
        motor.detener();
    });

    it("un cambio sin datos de Argos distintos no muestra el aviso, y lo que está en la cola sigue encima", async () => {
        const { motor, transporte } = await montar();
        await motor.registrar("nota.agregar", 1, { texto: "Portón verde" });
        // El servidor no contestó esa operación: sigue en la cola, y la pasada pide los cambios.
        transporte.lote = () => ({ resultados: [] });
        transporte.cambios = () => ({
            cambios: [
                { tipo: "actualizada", ordenId: 1, orden: ordenDePrueba(1, { version: 2 }) },
                { tipo: "actualizada", ordenId: 2, orden: ordenDePrueba(2, { version: 2, cliente: cliente({ id: 102, nombre: "Luis" }) }) },
            ],
            cursor: "c2",
            hayMas: false,
        });
        await motor.sincronizar().catch(() => undefined);
        const uno = motor.obtenerOrden(1);
        expect(uno?.version).toBe(2);
        expect(uno?.datosClienteActualizados).toBe(false);
        expect(uno?.pendientes).toBe(1);
        expect((uno?.notas ?? []).map((n) => n.texto)).toContain("Portón verde");
        expect(motor.obtenerOrden(2)?.datosClienteActualizados).toBe(true);
    });

    it("una orden que volvió tras estar reasignada no muestra el aviso (el recorte no es un cambio de Argos)", async () => {
        const { motor, transporte } = await montar();
        const conServicio = ordenDePrueba(1, {
            version: 2,
            servicio: { id: 201, codigo: "S-201", plan: "Fibra 50", estado: "activo", ip: "100.64.1.9", router: "Nodo Norte", direccion: "Lote 9", lat: 14.6, lon: -90.5, sincronizadoEn: "2026-10-28T15:00:00Z" },
        });
        transporte.cambios = () => ({ cambios: [{ tipo: "actualizada", ordenId: 1, orden: conServicio }], cursor: "c1b", hayMas: false });
        await motor.sincronizar();
        motor.descartarDatosCliente(1);
        await motor.registrar("nota.agregar", 1, { texto: "pendiente" });
        transporte.lote = () => ({ resultados: [] });
        // Se la quitan con algo en la cola: se conserva reasignada, sin la red ni la ubicación.
        transporte.cambios = () => ({ cambios: [{ tipo: "reasignada", ordenId: 1 }], cursor: "c2", hayMas: false });
        await motor.sincronizar().catch(() => undefined);
        expect(motor.obtenerOrden(1)?.reasignada).toBe(true);
        // Se la devuelven tal como estaba en el servidor.
        transporte.cambios = () => ({ cambios: [{ tipo: "nueva", ordenId: 1, orden: { ...conServicio, version: 3 } }], cursor: "c3", hayMas: false });
        await motor.sincronizar().catch(() => undefined);
        expect(motor.obtenerOrden(1)?.reasignada).toBe(false);
        expect(motor.obtenerOrden(1)?.datosClienteActualizados).toBe(false);
    });
});
