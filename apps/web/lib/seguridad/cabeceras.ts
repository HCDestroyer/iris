// Cabeceras de seguridad que dependen de cada petición o del entorno en tiempo de ejecución (las
// fijas van en next.config.ts). Sin React ni Next: corre en el middleware y se prueba con Vitest.

import { GRUPO_REPORTE_CSP, RUTA_REPORTE_CSP } from "./reporte-csp";

/** Teselas raster de OpenStreetMap (MapLibre las pide desde su hilo de trabajo y como imágenes). */
const TESELAS = "https://tile.openstreetmap.org";
/**
 * SDK de Facebook de «Conectar con QR» (lib/meta/sdk.ts): el script lo inserta un script con nonce
 * (`strict-dynamic` lo deja pasar); sus llamadas, sus iframes y sus imágenes van a estos orígenes.
 */
const FACEBOOK_SDK = "https://connect.facebook.net";
const FACEBOOK = "https://*.facebook.com";
const FACEBOOK_CDN = "https://*.fbcdn.net";

/** Nonce de un solo uso para los scripts de una respuesta (128 bits en base64). */
export function nuevoNonce(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return btoa(String.fromCharCode(...bytes));
}

/**
 * Origen público del panel (`IRIS_BASE_URL`, el mismo que usa la API para sus enlaces). Solo
 * http(s); cualquier otra cosa, o una URL mal escrita, cuenta como no configurada.
 */
export function origenPublico(valor: string | undefined = process.env.IRIS_BASE_URL): URL | null {
    if (!valor) return null;
    try {
        const url = new URL(valor);
        return url.protocol === "https:" || url.protocol === "http:" ? new URL(url.origin) : null;
    } catch {
        return null;
    }
}

export interface OpcionesPolitica {
    nonce: string;
    /** `next dev` necesita `eval` (recarga en caliente) y su WebSocket. */
    desarrollo?: boolean;
    /** Origen público: su WebSocket (el teléfono, `/api/v1/telefono/ws`) se nombra explícito. */
    publico?: URL | null;
}

/**
 * Content-Security-Policy de las páginas. Los scripts solo con el nonce de esta respuesta (y lo que
 * ellos carguen, `strict-dynamic`): un HTML inyectado no ejecuta nada. Lo demás, lo que de verdad
 * usa Iris:
 * - `connect-src`: la API y sus flujos SSE van por el proxy del mismo origen (`/api`); el teléfono
 *   abre un WebSocket al mismo origen (navegadores viejos no cuentan `ws:`/`wss:` en `'self'`, por
 *   eso se nombra); las teselas de OpenStreetMap; el SDK de Meta. OSRM y el Servidor de IA los llama
 *   la API, nunca el navegador. WebRTC (el audio del teléfono y el relevo TURN) no pasa por CSP.
 * - `worker-src blob:`: el hilo de trabajo de MapLibre en /campo se crea desde un blob (sin señal).
 * - `img-src` y `media-src` con `blob:` y `data:`: vistas previas de fotos, adjuntos y notas de voz.
 * - `style-src 'unsafe-inline'`: React Aria, MapLibre y el tema escriben estilos en línea; un estilo
 *   no ejecuta código.
 * - `report-uri` (Firefox y Safari) y `report-to` (Chromium, con `Reporting-Endpoints`): cada
 *   violación llega a `/csp-reporte`, que la registra en el log sin datos sensibles.
 *
 * Probada en Chromium, Firefox (panel) y WebKit/Mobile Safari (/campo): e2e/csp-navegadores.spec.ts.
 */
export function politicaContenido({ nonce, desarrollo = false, publico = null }: OpcionesPolitica): string {
    const socket = publico ? `${publico.protocol === "https:" ? "wss:" : "ws:"}//${publico.host}` : null;
    const directivas: Record<string, string[]> = {
        "default-src": ["'self'"],
        "script-src": ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'", ...(desarrollo ? ["'unsafe-eval'"] : [])],
        "style-src": ["'self'", "'unsafe-inline'"],
        "img-src": ["'self'", "blob:", "data:", TESELAS, FACEBOOK, FACEBOOK_CDN],
        "font-src": ["'self'", "data:"],
        "connect-src": ["'self'", ...(socket ? [socket] : []), TESELAS, FACEBOOK_SDK, FACEBOOK, ...(desarrollo ? ["ws:"] : [])],
        "media-src": ["'self'", "blob:", "data:"],
        "worker-src": ["'self'", "blob:"],
        "frame-src": [FACEBOOK],
        "manifest-src": ["'self'"],
        "object-src": ["'none'"],
        "base-uri": ["'self'"],
        "form-action": ["'self'"],
        "frame-ancestors": ["'none'"],
        "report-uri": [RUTA_REPORTE_CSP],
        "report-to": [GRUPO_REPORTE_CSP],
    };
    return Object.entries(directivas)
        .map(([nombre, valores]) => `${nombre} ${valores.join(" ")}`)
        .join("; ");
}

/**
 * HSTS solo si el panel se publica por https (`IRIS_BASE_URL`): un laboratorio por http no la
 * necesita. Sin `includeSubDomains`: Iris suele vivir en un subdominio del ISP, y los demás
 * subdominios (equipos, otros paneles por http) no son suyos. `IRIS_HSTS=false` la apaga (p. ej. un
 * laboratorio con certificado propio, que con HSTS ya no deja aceptar la advertencia).
 */
export function cabeceraHsts(publico: URL | null, apagada: string | undefined = process.env.IRIS_HSTS): string | null {
    return publico?.protocol === "https:" && apagada !== "false" ? "max-age=31536000" : null;
}

/**
 * `Reporting-Endpoints` del grupo de `report-to`. Con el origen público, la URL absoluta; sin él
 * (laboratorio por IP), relativa a la página, que el navegador resuelve contra su propio origen.
 */
export function cabeceraReportes(publico: URL | null): string {
    const url = publico ? new URL(RUTA_REPORTE_CSP, publico).href : RUTA_REPORTE_CSP;
    return `${GRUPO_REPORTE_CSP}="${url}"`;
}
