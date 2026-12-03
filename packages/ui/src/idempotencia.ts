/**
 * `Idempotency-Key` nueva (regla 6 de la API): un UUID v4 del navegador. La usan los modales que
 * cambian algo (`AccionMotivoModal`) para que un doble clic o un reintento sin respuesta no repitan
 * la acción. Siempre con el generador criptográfico: `crypto.randomUUID` y, donde no existe (fuera
 * de un contexto seguro), `crypto.getRandomValues`. Nunca `Math.random`.
 */
export function claveIdempotencia(): string {
    if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
    return uuidDesdeBytes(crypto.getRandomValues(new Uint8Array(16)));
}

/** UUID v4 (RFC 9562) desde 16 bytes al azar. */
export function uuidDesdeBytes(bytes: Uint8Array): string {
    const b = Uint8Array.from(bytes.slice(0, 16));
    b[6] = ((b[6] ?? 0) & 0x0f) | 0x40;
    b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
    const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
