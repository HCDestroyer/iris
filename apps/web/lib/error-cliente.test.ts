import { describe, expect, it } from "vitest";
import { detalleDeError, esErrorDeCarga, puedeRecargar, VENTANA_RECARGA_MS } from "./error-cliente";

function almacen(): Pick<Storage, "getItem" | "setItem"> {
    const datos = new Map<string, string>();
    return { getItem: (k) => datos.get(k) ?? null, setItem: (k, v) => void datos.set(k, v) };
}

describe("error de cliente", () => {
    it("reconoce los errores de carga de una versión nueva", () => {
        const chunk = new Error("Loading chunk 4521 failed.");
        chunk.name = "ChunkLoadError";
        expect(esErrorDeCarga(chunk)).toBe(true);
        expect(esErrorDeCarga(new TypeError("Failed to fetch dynamically imported module: https://iris.test/_next/static/x.js"))).toBe(true);
        expect(esErrorDeCarga(new Error("Importing a module script failed."))).toBe(true);
    });

    it("no confunde un fallo del código con uno de carga", () => {
        expect(esErrorDeCarga(new TypeError("Cannot read properties of null (reading 'map')"))).toBe(false);
        expect(esErrorDeCarga("Loading chunk 1 failed")).toBe(false);
        expect(esErrorDeCarga(null)).toBe(false);
    });

    it("recarga una sola vez por minuto: si el error sigue, se muestra", () => {
        const a = almacen();
        expect(puedeRecargar(a, 1_000_000)).toBe(true);
        expect(puedeRecargar(a, 1_000_000 + 5_000)).toBe(false);
        expect(puedeRecargar(a, 1_000_000 + VENTANA_RECARGA_MS + 1)).toBe(true);
    });

    it("sin almacenamiento (privado, bloqueado) no recarga: evita el bucle", () => {
        expect(puedeRecargar(null, 1)).toBe(false);
        const roto = {
            getItem: () => {
                throw new Error("bloqueado");
            },
            setItem: () => undefined,
        };
        expect(puedeRecargar(roto, 1)).toBe(false);
    });

    it("el detalle lleva el nombre, el mensaje y la referencia", () => {
        const e = Object.assign(new TypeError("x is null"), { digest: "123" });
        expect(detalleDeError(e)).toBe("TypeError: x is null\nReferencia: 123");
    });
});
