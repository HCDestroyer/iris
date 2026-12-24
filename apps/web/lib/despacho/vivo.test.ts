import { describe, expect, it, vi } from "vitest";
import type { ErrorTransporte } from "@iris/sync";
import { DURACION_MOVIMIENTO_MS, mover, type Punto } from "./movimiento";
import { abrirVivoDespacho, crearRelectura } from "./vivo";

const flujo = (trozos: string[], cerrar = true) =>
    new ReadableStream<Uint8Array>({
        start(c) {
            for (const t of trozos) c.enqueue(new TextEncoder().encode(t));
            if (cerrar) c.close();
        },
    });

function abrir(respuesta: () => Promise<Response>, sinLatidoMs?: number) {
    const avisos: string[] = [];
    const fetch = vi.fn<typeof globalThis.fetch>(respuesta);
    const cierre = new Promise<ErrorTransporte | undefined>((resolver) => {
        abrirVivoDespacho({ alAviso: (q) => avisos.push(q), fetch, leerEmpresa: () => 7, ...(sinLatidoMs ? { sinLatidoMs } : {}) })({ alAbrir: () => avisos.push("abre"), alAviso: () => undefined, alCerrar: resolver });
    });
    return { avisos, fetch, cierre };
}

describe("abrirVivoDespacho", () => {
    it("entrega posiciones y rutas aunque el evento llegue partido, y manda la empresa activa", async () => {
        const { avisos, fetch, cierre } = abrir(async () => new Response(flujo(["retry: 3000\n\nevent: posi", "ciones\ndata: {}\n\n: latido\n\nevent: otro\ndata: {}\n\nevent: rutas\ndata: {}\n\n"])));
        expect(await cierre).toBeUndefined();
        expect(avisos).toEqual(["abre", "posiciones", "rutas"]);
        expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("X-Iris-Empresa")).toBe("7");
    });
    it("un 403 llega con su estado y un 503 con su Retry-After", async () => {
        expect((await abrir(async () => new Response("{}", { status: 403 })).cierre)?.status).toBe(403);
        const e = await abrir(async () => new Response("{}", { status: 503, headers: { "Retry-After": "30" } })).cierre;
        expect(e?.cabeceras?.get("Retry-After")).toBe("30");
    });
    it("sin latido el flujo se da por muerto; sin red es un error de red", async () => {
        expect(await abrir(async () => new Response(flujo([], false)), 20).cierre).toBeUndefined();
        expect((await abrir(() => Promise.reject(new TypeError("sin red"))).cierre)?.tipo).toBe("red");
    });
    it("cerrar no avisa y aborta la petición", async () => {
        const alCerrar = vi.fn();
        let senal: AbortSignal | null | undefined;
        const f = abrirVivoDespacho({ alAviso: () => undefined, leerEmpresa: () => undefined, fetch: async (_, init) => ((senal = init?.signal), new Response(flujo([], false))) })({ alAbrir: () => undefined, alAviso: () => undefined, alCerrar });
        await Promise.resolve();
        f.cerrar();
        expect(senal?.aborted).toBe(true);
        await new Promise((r) => setTimeout(r, 5));
        expect(alCerrar).not.toHaveBeenCalled();
    });
});

describe("crearRelectura", () => {
    it("un aviso durante la lectura pide otra al terminar, y solo una", async () => {
        const pendientes: (() => void)[] = [];
        const leer = vi.fn(() => new Promise<void>((r) => pendientes.push(r)));
        const releer = crearRelectura(leer);
        const fin = releer();
        void releer();
        void releer();
        expect(leer).toHaveBeenCalledTimes(1);
        pendientes.shift()?.();
        await vi.waitFor(() => expect(leer).toHaveBeenCalledTimes(2));
        pendientes.shift()?.();
        await fin;
        expect(leer).toHaveBeenCalledTimes(2);
    });
});

describe("mover el marcador", () => {
    const [a, b]: [Punto, Punto] = [[-90.51, 14.6], [-90.512, 14.601]];
    function reloj(menosMovimiento = false) {
        let ms = 0;
        const cola: ((t: number) => void)[] = [];
        return {
            avanzar: (n: number) => { ms += n; for (const f of cola.splice(0)) f(ms); },
            pedidos: () => cola.length,
            c: { pedir: (f: (t: number) => void) => cola.push(f), cancelar: () => { cola.length = 0; }, ahora: () => ms, menosMovimiento: () => menosMovimiento },
        };
    }
    it("pasa por puntos intermedios y termina justo en el destino", () => {
        const r = reloj();
        const puntos: Punto[] = [];
        mover(a, b, (p) => puntos.push(p), r.c);
        r.avanzar(DURACION_MOVIMIENTO_MS / 2);
        expect(puntos[0]?.[0]).toBeLessThan(a[0]);
        expect(puntos[0]?.[0]).toBeGreaterThan(b[0]);
        r.avanzar(DURACION_MOVIMIENTO_MS);
        expect(puntos.at(-1)).toEqual(b);
        expect(r.pedidos()).toBe(0);
    });
    it("con menos movimiento, o si el salto es de otra parte de la ciudad, va directo", () => {
        const poner = vi.fn();
        const r = reloj(true);
        mover(a, b, poner, r.c);
        expect(poner.mock.calls).toEqual([[b]]);
        const lejos = reloj();
        mover(a, [-90.6, 14.7], poner, lejos.c);
        expect(lejos.pedidos()).toBe(0);
    });
    it("se puede cancelar a medio camino", () => {
        const r = reloj();
        const poner = vi.fn();
        mover(a, b, poner, r.c)();
        r.avanzar(DURACION_MOVIMIENTO_MS);
        expect(poner).not.toHaveBeenCalled();
    });
});
