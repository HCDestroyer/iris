import { describe, expect, it } from "vitest";
import { leerRetryAfter } from "./errores";

describe("leerRetryAfter", () => {
    it("acepta segundos y fecha HTTP", () => {
        expect(leerRetryAfter(new Headers({ "Retry-After": "120" }))).toBe(120);
        const ahora = Date.parse("2026-10-28T10:00:00Z");
        expect(leerRetryAfter(new Headers({ "Retry-After": "Wed, 28 Oct 2026 10:05:00 GMT" }), ahora)).toBe(300);
        expect(leerRetryAfter(new Headers())).toBeUndefined();
        expect(leerRetryAfter(new Headers({ "Retry-After": "pronto" }))).toBeUndefined();
    });
});

describe("mensajeDeError con errors[]", () => {
    it("agrega los mensajes de errors[] al detalle", async () => {
        const { ErrorApi, mensajeDeError } = await import("./errores");
        const e = new ErrorApi({ estado: 422, codigo: "validacion", titulo: "Datos inválidos", detalle: "Revisa los campos", errores: [{ field: "body.version", message: "La versión es vieja" }] });
        expect(mensajeDeError(e)).toEqual({ titulo: "Datos inválidos", detalle: "Revisa los campos. La versión es vieja" });
        expect(mensajeDeError(new ErrorApi({ estado: 500, codigo: "x", titulo: "Error" }))).toEqual({ titulo: "Error", detalle: undefined });
    });
});

describe("describirErrorConfirmacion (modales del kit)", () => {
    it("solo el detail y los errors[]: nunca el title del servidor", async () => {
        const { ErrorApi, describirErrorConfirmacion } = await import("./errores");
        const e = new ErrorApi({ estado: 409, codigo: "version", titulo: "Conflicto interno XYZ", detalle: "El token cambió mientras tanto.", errores: [{ field: "body.version", message: "La versión es vieja" }] });
        const r = describirErrorConfirmacion(e);
        expect(r).toEqual({ titulo: "No se pudo completar", detalle: "El token cambió mientras tanto.", errores: [{ field: "body.version", message: "La versión es vieja" }] });
        expect(JSON.stringify(r)).not.toContain("Conflicto interno XYZ");
        // Sin detail ni errors[]: el genérico (no el title).
        expect(describirErrorConfirmacion(new ErrorApi({ estado: 500, codigo: "x", titulo: "panic: nil pointer" }))).toEqual({ titulo: "No se pudo completar. Intenta otra vez." });
    });

    it("sin respuesta o con un error de JS: textos propios, nunca el mensaje crudo", async () => {
        const { describirErrorConfirmacion, errorSinConexion } = await import("./errores");
        expect(describirErrorConfirmacion(errorSinConexion(new TypeError("Failed to fetch")))).toEqual({ titulo: "Sin conexión con Iris. Revisa tu conexión e intenta otra vez." });
        expect(describirErrorConfirmacion(new TypeError("Cannot read properties of undefined (reading 'id')"))).toEqual({ titulo: "No se pudo completar. Intenta otra vez." });
    });
});

describe("409 idempotencia_no_repetible: la acción ya se hizo", () => {
    it("lo dice y pide recargar, en los avisos y en los modales (sin el title crudo del servidor)", async () => {
        const { ErrorApi, mensajeDeError, describirErrorConfirmacion } = await import("./errores");
        const error = new ErrorApi({ estado: 409, codigo: "idempotencia_no_repetible", titulo: "Conflicto", detalle: "La operación ya se hizo con esta clave…" });
        expect(mensajeDeError(error)).toEqual({ titulo: "Esta acción ya se hizo", detalle: "Recarga para ver el resultado." });
        expect(describirErrorConfirmacion(error)).toEqual({ titulo: "Esta acción ya se hizo", detalle: "Recarga para ver el resultado." });
    });
});

describe("409 idempotencia_resultado_incierto: pudo hacerse", () => {
    it("pide recargar para comprobar antes de repetir, en los avisos y en los modales", async () => {
        const { ErrorApi, mensajeDeError, describirErrorConfirmacion } = await import("./errores");
        const error = new ErrorApi({ estado: 409, codigo: "idempotencia_resultado_incierto", titulo: "Conflicto", detalle: "…" });
        const esperado = { titulo: "Puede que ya se haya hecho", detalle: "Recarga para comprobarlo antes de repetirla." };
        expect(mensajeDeError(error)).toEqual(esperado);
        expect(describirErrorConfirmacion(error)).toEqual(esperado);
    });
});
