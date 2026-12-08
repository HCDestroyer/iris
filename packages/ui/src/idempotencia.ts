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

/** Estado HTTP del error, si lo trae (`estado` del `ErrorApi` del panel, o `status`); 0 sin respuesta. */
function estadoHttp(error: unknown): number {
    if (typeof error !== "object" || error === null) return 0;
    const e = error as { estado?: unknown; status?: unknown };
    const valor = typeof e.estado === "number" ? e.estado : typeof e.status === "number" ? e.status : 0;
    return Number.isFinite(valor) ? valor : 0;
}

/** Código del `problem+json` (`codigo` del `ErrorApi` del panel), si lo trae. */
function codigoProblema(error: unknown): string | undefined {
    if (typeof error !== "object" || error === null) return undefined;
    const codigo = (error as { codigo?: unknown }).codigo;
    return typeof codigo === "string" ? codigo : undefined;
}

/**
 * Regla única de Iris (kit y panel) para la `Idempotency-Key` del reintento tras un error. Solo una
 * respuesta de error **definitiva** (un 4xx) estrena clave: la API guardó ese error con la anterior
 * y repetirla lo devolvería otra vez. Se conserva la misma:
 * - sin respuesta (red, tiempo agotado, estado 0): el primer intento pudo llegar;
 * - con 408 o 429: la petición no se procesó y hay que repetirla tal cual;
 * - con 5xx: la API libera la clave (`nucleo/idempotencia.go`), y si el 5xx vino de un proxy con la
 *   acción ya hecha, la misma clave devuelve su respuesta en lugar de repetirla;
 * - con 409 `idempotencia_en_proceso`: el primer intento sigue corriendo; una clave nueva lo
 *   duplicaría;
 * - con 409 `idempotencia_no_repetible`: la acción ya se hizo con esta clave (su respuesta llevaba un
 *   secreto y no se guardó). Una clave nueva la ejecutaría otra vez (un segundo token, p. ej.); con
 *   la misma, un nuevo envío vuelve a recibir este 409 y la pantalla dice que recargue;
 * - con 409 `idempotencia_resultado_incierto`: la acción pudo hacerse (tuvo efectos, o llamó a otro
 *   sistema, y luego falló con un 5xx). Repetirla con otra clave podría hacerla dos veces.
 */
export function claveTrasErrorPorOmision(error: unknown, clave: string, crear: () => string = claveIdempotencia): string {
    const estado = estadoHttp(error);
    const codigo = codigoProblema(error);
    const definitivo = estado >= 400 && estado < 500 && estado !== 408 && estado !== 429 && !CODIGOS_CONSERVAN_CLAVE.has(codigo ?? "");
    return definitivo ? crear() : clave;
}

/** 4xx que no son el resultado de un intento nuevo: con ellos la clave se conserva. */
const CODIGOS_CONSERVAN_CLAVE = new Set(["idempotencia_en_proceso", "idempotencia_no_repetible", "idempotencia_resultado_incierto"]);

/** Texto para el 409 `idempotencia_no_repetible`: la acción ya se hizo, no se repite sola. */
export const TEXTO_YA_HECHA = { titulo: "Esta acción ya se hizo", detalle: "Recarga para ver el resultado." } as const;

/** ¿El error es el 409 `idempotencia_no_repetible` (la acción ya se hizo con esta clave)? */
export function esAccionYaHecha(error: unknown): boolean {
    return estadoHttp(error) === 409 && codigoProblema(error) === "idempotencia_no_repetible";
}

/** Texto para el 409 `idempotencia_resultado_incierto`: no se sabe si se hizo; no se repite sola. */
export const TEXTO_INCIERTO = { titulo: "Puede que ya se haya hecho", detalle: "Recarga para comprobarlo antes de repetirla." } as const;

/** ¿El error es el 409 `idempotencia_resultado_incierto` (la acción pudo hacerse y falló después)? */
export function esResultadoIncierto(error: unknown): boolean {
    return estadoHttp(error) === 409 && codigoProblema(error) === "idempotencia_resultado_incierto";
}
