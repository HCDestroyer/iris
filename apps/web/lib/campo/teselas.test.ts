import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TESELAS_OSM } from "@/componentes/mapa/base";
import { duenoDelMapa, esTesela, LIMITE_TAREA_MS, olvidarTeselas, prepararTeselas, quienPidio, teselaDe, teselaALaVista } from "./teselas";

describe("teselas guardadas en el teléfono", () => {
    it("reconoce las del mapa y nada más de ese sitio ni de otro", () => {
        expect(esTesela(new URL(TESELAS_OSM.replace("{z}/{x}/{y}", "12/1018/1889")))).toBe(true);
        expect(esTesela(new URL("https://tile.openstreetmap.org/copyright"))).toBe(false);
        expect(esTesela(new URL("https://iris.test/12/1/1.png"))).toBe(false);
    });

    it("la petición dice de quién es sin cambiar lo que sale por la red", () => {
        const url = TESELAS_OSM.replace("{z}/{x}/{y}", "12/1018/1889");
        const pedida = new URL(teselaDe(url, 51));
        expect(quienPidio(pedida.href)).toBe("51");
        expect(esTesela(pedida)).toBe(true);
        pedida.hash = "";
        expect(pedida.href).toBe(url);
        expect(quienPidio(url)).toBeNull();
        expect(teselaDe("https://iris.test/a.png", 51)).toBe("https://iris.test/a.png");
    });

    it("solo falta en el mapa la que se está viendo", () => {
        const vista = { oeste: -90.56, sur: 14.58, este: -90.48, norte: 14.65 };
        expect(teselaALaVista({ z: 13, x: 2036, y: 3759 }, 12.1, vista)).toBe(true);
        expect(teselaALaVista({ z: 12, x: 1018, y: 1879 }, 12.1, vista)).toBe(false); // de pasada, otro acercamiento
        expect(teselaALaVista({ z: 13, x: 2050, y: 3759 }, 12.1, vista)).toBe(false); // fuera de lo que se ve
    });

    // El borrado de verdad (caché, anotaciones y marca) se prueba en el navegador: e2e/campo-mapa.spec.ts.
    it("sin caché en el navegador (modo privado) no falla", async () => {
        await expect(prepararTeselas(51)).resolves.toBeUndefined();
        await expect(olvidarTeselas()).resolves.toBeUndefined();
    });
});

/** Lo justo de Cache Storage, con una puerta para que `open` tarde. */
function cachesFalsas() {
    const todas = new Map<string, Map<string, Response>>();
    const falsas = {
        puerta: null as Promise<void> | null,
        todas,
        has: async (n: string) => todas.has(n),
        delete: async (n: string) => todas.delete(n),
        match: async (url: string, o: { cacheName: string }) => todas.get(o.cacheName)?.get(url)?.clone(),
        open: async (n: string) => {
            await falsas.puerta;
            return {
                put: async (url: string, r: Response) => {
                    todas.set(n, (todas.get(n) ?? new Map<string, Response>()).set(url, r));
                },
            };
        },
    };
    return falsas;
}

type Apertura = { result: { close: () => void; transaction: () => never }; onupgradeneeded?: () => void; onerror?: () => void; onsuccess?: () => void };

describe("el almacenamiento que no contesta no traba la app ni toca lo del siguiente técnico", () => {
    const cache = cachesFalsas();
    const aperturas: Apertura[] = [];
    const close = vi.fn();
    const transaction = vi.fn(() => {
        throw new Error("base dañada");
    });
    /** `colgada`: no contesta; `vacia`: la base no existe; `danada`: abre, pero su tabla no sirve. */
    let base: "colgada" | "vacia" | "danada" = "vacia";

    beforeEach(() => {
        vi.useFakeTimers();
        cache.todas.clear();
        cache.puerta = null;
        aperturas.length = 0;
        close.mockClear();
        transaction.mockClear();
        base = "vacia";
        vi.stubGlobal("caches", cache);
        vi.stubGlobal("indexedDB", {
            open: () => {
                const a: Apertura = { result: { close, transaction } };
                aperturas.push(a);
                if (base !== "colgada") {
                    const modo = base;
                    queueMicrotask(() => {
                        if (modo === "danada") {
                            a.onsuccess?.();
                        } else {
                            a.onupgradeneeded?.();
                            a.onerror?.();
                        }
                    });
                }
                return a;
            },
        });
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it("con la base colgada, olvidar termina en el límite y lo demás ya se borró", async () => {
        await prepararTeselas(51);
        cache.todas.set("campo-mapa", new Map());
        base = "colgada";
        let termino = false;
        const olvido = olvidarTeselas().then(() => (termino = true));
        await vi.advanceTimersByTimeAsync(LIMITE_TAREA_MS - 100);
        expect(termino).toBe(false);
        expect([...cache.todas.keys()]).toEqual([]);
        await vi.advanceTimersByTimeAsync(100);
        await olvido;
        expect(termino).toBe(true);
    });

    it("una tarea vencida que contesta tarde no borra lo del que entró después", async () => {
        base = "colgada";
        const olvido = olvidarTeselas();
        await vi.advanceTimersByTimeAsync(LIMITE_TAREA_MS);
        await olvido;
        base = "vacia";
        await prepararTeselas(52);
        expect(await duenoDelMapa()).toBe("52");
        aperturas[0]?.onsuccess?.();
        await vi.advanceTimersByTimeAsync(10);
        expect(close).toHaveBeenCalledTimes(1);
        expect(transaction).not.toHaveBeenCalled();
        expect(await duenoDelMapa()).toBe("52");
    });

    it("ni marca como suyo lo del siguiente", async () => {
        let abrirPuerta = () => {};
        cache.puerta = new Promise((resolver) => (abrirPuerta = resolver));
        const primero = prepararTeselas(51);
        await vi.advanceTimersByTimeAsync(LIMITE_TAREA_MS);
        await primero;
        cache.puerta = null;
        await prepararTeselas(52);
        abrirPuerta();
        await vi.advanceTimersByTimeAsync(10);
        expect(await duenoDelMapa()).toBe("52");
    });

    it("si no se pudo borrar lo del anterior, el que entra no queda como dueño; en la siguiente apertura, sí", async () => {
        await prepararTeselas(51);
        base = "danada";
        await prepararTeselas(52);
        expect(close).toHaveBeenCalled();
        expect(await duenoDelMapa()).toBeNull();
        base = "vacia";
        await prepararTeselas(52);
        expect(await duenoDelMapa()).toBe("52");
    });
});
