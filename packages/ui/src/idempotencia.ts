/**
 * `Idempotency-Key` nueva (regla 6 de la API): un UUID del navegador. La usan los modales que
 * cambian algo (`AccionMotivoModal`) para que un doble clic o un reintento sin respuesta no repitan
 * la acción. Es la misma forma que `nuevaClaveIdempotencia` de `apps/web/lib/api/cliente.ts`.
 */
export function claveIdempotencia(): string {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
    return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
}
