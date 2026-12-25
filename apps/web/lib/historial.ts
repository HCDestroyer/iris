/*
 * ¿Hay una pantalla de Iris detrás de esta en el historial? `history.length` no lo dice: cuenta lo
 * de otras páginas (un enlace directo desde el correo o WhatsApp) y lo que quedó por delante. Cada
 * entrada nueva que abre Iris (el router de Next, `navegar` de la app de campo o cualquier
 * `pushState`) lleva una marca en su `history.state`; la primera entrada del documento no la lleva,
 * y cuenta solo si el documento se abrió desde otra pantalla de Iris (`referrer` del mismo origen).
 * «Volver» mira eso: si hay Iris detrás regresa (`history.back()`); si no, va a la pantalla de origen.
 */

/** Marca de las entradas del historial que abrió Iris: detrás hay otra pantalla suya. */
export const DESDE_IRIS = "campoDesdeIris";

type Estado = Record<string, unknown>;

function conMarca(estado: unknown): Estado {
    return { ...(estado !== null && typeof estado === "object" ? (estado as Estado) : {}), [DESDE_IRIS]: true };
}

function marcado(estado: unknown): boolean {
    return estado !== null && typeof estado === "object" && Boolean((estado as Estado)[DESDE_IRIS]);
}

/** Pantallas de entrada (login, autologin, contraseña, encuesta): volver a ellas no sirve. */
const ENTRADAS = ["/entrar", "/sso/", "/soporte/entrar", "/cambiar-contrasena", "/encuesta"];

function esEntrada(url: URL): boolean {
    if (ENTRADAS.some((ruta) => url.pathname.startsWith(ruta))) return true;
    return url.pathname === "/campo" && url.searchParams.has("entrar");
}

/**
 * La entrada sin marca es la primera del documento: hay Iris detrás si se llegó con una carga
 * completa desde otra pantalla suya (un enlace `<a>` normal, como los del manual): el `referrer` es
 * del mismo origen y el historial tiene algo detrás (una pestaña nueva abierta con Ctrl+clic trae
 * `referrer` pero `history.length` 1: `back()` no haría nada). Las pantallas de entrada no cuentan.
 */
function llegoDesdeIris(documento: Pick<Document, "referrer">, origen: string, largo: number): boolean {
    if (!documento.referrer || largo <= 1) return false;
    try {
        const previa = new URL(documento.referrer);
        return previa.origin === origen && !esEntrada(previa);
    } catch {
        return false;
    }
}

/** Detrás de la entrada actual hay otra pantalla de Iris (se llegó navegando dentro de Iris). */
export function hayPantallaDetras(
    historial: Pick<History, "state"> & Partial<Pick<History, "length">> = window.history,
    documento: Pick<Document, "referrer"> = document,
    origen: string = window.location.origin,
): boolean {
    const largo = historial.length ?? window.history.length;
    return marcado(historial.state) || llegoDesdeIris(documento, origen, largo);
}

/** Historiales ya envueltos (uno por documento). */
const instalados = new WeakSet<History>();

/**
 * Marca cada entrada nueva del historial (`pushState`) y conserva la marca cuando se reemplaza la
 * actual (`replaceState`: el router de Next la reescribe sin ella al refrescar). Se instala una vez
 * por documento (el layout raíz); devuelve con qué deshacerlo (pruebas).
 */
export function instalarRastroHistorial(historial: History = window.history): () => void {
    const h = historial;
    if (instalados.has(h)) return () => undefined;
    const push = h.pushState;
    const replace = h.replaceState;
    h.pushState = function pushState(data: unknown, unused: string, url?: string | URL | null) {
        push.call(h, conMarca(data), unused, url);
    };
    h.replaceState = function replaceState(data: unknown, unused: string, url?: string | URL | null) {
        replace.call(h, marcado(h.state) ? conMarca(data) : data, unused, url);
    };
    instalados.add(h);
    return () => {
        h.pushState = push;
        h.replaceState = replace;
        instalados.delete(h);
    };
}

/**
 * «Volver» de una pantalla: regresa (`atras`, el `history.back()` o `router.back()`) si detrás hay
 * otra pantalla de Iris; si se entró por un enlace directo, va a su pantalla de origen (`irAlOrigen`)
 * en lugar de salir de Iris o no hacer nada.
 */
export function volverOIr(
    atras: () => void,
    irAlOrigen: () => void,
    historial: Pick<History, "state"> & Partial<Pick<History, "length">> = window.history,
    documento: Pick<Document, "referrer"> = document,
): void {
    if (hayPantallaDetras(historial, documento)) atras();
    else irAlOrigen();
}
