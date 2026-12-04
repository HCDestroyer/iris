import { afterEach, describe, expect, it, vi } from "vitest";
import { BYTES_OBJETIVO, codificadorConAlternativas, codificarConTope, conPlazo, dimensionesObjetivo, type ViaJpeg } from "./imagen";

describe("compresión de fotos", () => {
    it("reduce el lado mayor a 1600 px conservando la proporción y no agranda", () => {
        expect(dimensionesObjetivo(4000, 3000)).toEqual({ ancho: 1600, alto: 1200 });
        expect(dimensionesObjetivo(3000, 4000)).toEqual({ ancho: 1200, alto: 1600 });
        expect(dimensionesObjetivo(800, 600)).toEqual({ ancho: 800, alto: 600 });
        expect(dimensionesObjetivo(4000, 3000, 1280)).toEqual({ ancho: 1280, alto: 960 });
    });

    it("baja la calidad hasta quedar en ~300 KB", async () => {
        const pedidos: [number, number][] = [];
        // Tamaño simulado: proporcional al área y a la calidad.
        const codificar = (lado: number, calidad: number) => {
            pedidos.push([lado, calidad]);
            return Promise.resolve(new Blob([new Uint8Array(Math.round((lado * lado * calidad) / 4))]));
        };
        const blob = await codificarConTope(codificar, 1600);
        expect(blob.size).toBeLessThanOrEqual(BYTES_OBJETIVO);
        expect(pedidos[0]).toEqual([1600, 0.82]);
        expect(pedidos.every(([l]) => l === 1600)).toBe(true);
    });

    it("si ninguna calidad alcanza, achica el lado y devuelve lo más chico", async () => {
        const codificar = (lado: number) => Promise.resolve(new Blob([new Uint8Array(lado * 1000)]));
        const blob = await codificarConTope(codificar, 1600, 10);
        expect(blob.size).toBe(Math.round(1600 * 0.64) * 1000);
    });
});

describe("vías para codificar el JPEG", () => {
    const jpeg = (n = 10) => new Blob([new Uint8Array(n)], { type: "image/jpeg" });
    const via = (nombre: ViaJpeg["nombre"], codificar: () => Promise<Blob>) => {
        const v = {
            nombre,
            llamadas: 0,
            codificar: () => {
                v.llamadas += 1;
                return codificar();
            },
        };
        return v;
    };
    const colgada = () => new Promise<Blob>(() => undefined);

    afterEach(() => {
        vi.useRealTimers();
    });

    it("usa la primera vía si responde a tiempo con un JPEG", async () => {
        const offscreen = via("offscreen", () => Promise.resolve(jpeg()));
        const toBlob = via("toBlob", () => Promise.resolve(jpeg()));
        const codificar = codificadorConAlternativas([offscreen, toBlob], 1_000);
        expect((await codificar(10, 10, 0.82)).type).toBe("image/jpeg");
        await codificar(10, 10, 0.72);
        expect([offscreen.llamadas, toBlob.llamadas]).toEqual([2, 0]);
    });

    it("si una vía se cuelga, al vencer el plazo pasa a la siguiente y no la vuelve a esperar", async () => {
        vi.useFakeTimers();
        const descartadas: string[] = [];
        const offscreen = via("offscreen", colgada);
        const toBlob = via("toBlob", colgada);
        const toDataURL = via("toDataURL", () => Promise.resolve(jpeg(7)));
        const codificar = codificadorConAlternativas([offscreen, toBlob, toDataURL], 4_000, (v) => descartadas.push(v));
        const primera = codificar(10, 10, 0.82);
        await vi.advanceTimersByTimeAsync(3_999);
        expect(descartadas).toEqual([]);
        await vi.advanceTimersByTimeAsync(1);
        expect(descartadas).toEqual(["offscreen"]);
        await vi.advanceTimersByTimeAsync(4_000);
        expect((await primera).size).toBe(7);
        expect(descartadas).toEqual(["offscreen", "toBlob"]);
        // La segunda calidad va directo a la vía que respondió: sin volver a esperar el plazo.
        expect((await codificar(10, 10, 0.72)).size).toBe(7);
        expect([offscreen.llamadas, toBlob.llamadas, toDataURL.llamadas]).toEqual([1, 1, 2]);
    });

    it("descarta la vía que falla o que entrega otro formato (PNG en lugar de JPEG)", async () => {
        const png = via("offscreen", () => Promise.resolve(new Blob([new Uint8Array(5)], { type: "image/png" })));
        const nula = via("toBlob", () => Promise.reject(new Error("No se pudo comprimir la foto")));
        const buena = via("toDataURL", () => Promise.resolve(jpeg()));
        const codificar = codificadorConAlternativas([png, nula, buena], 1_000);
        expect((await codificar(10, 10, 0.82)).type).toBe("image/jpeg");
        expect([png.llamadas, nula.llamadas, buena.llamadas]).toEqual([1, 1, 1]);
    });

    it("si ninguna vía sirve, falla con el último error (nunca se queda esperando)", async () => {
        vi.useFakeTimers();
        const codificar = codificadorConAlternativas([via("offscreen", colgada), via("toBlob", () => Promise.reject(new Error("sin memoria")))], 4_000);
        const resultado = codificar(10, 10, 0.82).catch((e: unknown) => e);
        await vi.advanceTimersByTimeAsync(4_000);
        expect(await resultado).toEqual(new Error("sin memoria"));
    });

    it("conPlazo deja pasar el resultado y el error de una promesa a tiempo", async () => {
        await expect(conPlazo(Promise.resolve(1), 10)).resolves.toBe(1);
        await expect(conPlazo(Promise.reject(new Error("x")), 10)).rejects.toThrow("x");
    });
});
