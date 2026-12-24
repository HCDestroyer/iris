import type * as MapLibreGL from "maplibre-gl";
import type { Map as MapaLibre } from "maplibre-gl";

/*
 * Lo común de los mapas del panel (despacho y comercial): MapLibre GL con teselas raster de
 * OpenStreetMap, sin estilo remoto ni fuentes (los marcadores son HTML de React).
 */

export const TESELAS_OSM = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
/** Créditos obligatorios de OpenStreetMap, con su enlace (HTML para `attribution` de MapLibre). */
export const CREDITOS_OSM = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">Colaboradores de OpenStreetMap</a>';
export const URL_WORKER = new URL("maplibre-gl/dist/maplibre-gl-worker.mjs", import.meta.url).href;
export const CENTRO_GUATEMALA: [number, number] = [-90.5133, 14.6349];

/** Borde claro del trazo de una ruta: las teselas son claras en los dos temas (en oscuro se atenúan). */
export const BORDE_TRAZO = "#ffffff";

/** Un token de color de Iris (`packages/ui/src/estilos/iris-tokens.css`). */
export type TokenIris = `--iris-${string}`;

/**
 * Gris de reserva, solo si la hoja de estilos todavía no cargó (en el servidor o en una prueba sin
 * CSS): así una capa nunca queda con un color inválido. Con los estilos cargados, manda el token.
 */
export const COLOR_RESERVA = "#64748b";

/**
 * Color de un token `--iris-*` para MapLibre, que recibe los colores en JS y no lee variables CSS:
 * se leen con `getComputedStyle` del documento (cambian con el tema, así que se vuelven a leer al
 * cambiarlo). `leer` existe para las pruebas.
 */
export function token(nombre: TokenIris, leer: (nombre: string) => string = leerDelDocumento): string {
    return leer(nombre).trim() || COLOR_RESERVA;
}

function leerDelDocumento(nombre: string): string {
    if (typeof document === "undefined") return "";
    return getComputedStyle(document.documentElement).getPropertyValue(nombre);
}

/** Pintura de las teselas: atenuadas en modo oscuro. */
export function pinturaTeselas(oscuro: boolean): Record<string, number> {
    return oscuro ? { "raster-brightness-max": 0.62, "raster-saturation": -0.55, "raster-contrast": 0.1 } : {};
}

/** Aplica la pintura del tema a la capa `osm` sin recrear el mapa. */
export function aplicarTemaTeselas(m: MapaLibre, oscuro: boolean): void {
    const paint = pinturaTeselas(oscuro);
    for (const p of ["raster-brightness-max", "raster-saturation", "raster-contrast"] as const) {
        m.setPaintProperty("osm", p, paint[p] ?? (p === "raster-brightness-max" ? 1 : 0));
    }
}

/** Encuadra los puntos; `margen` deja lugar a lo que va encima del mapa. */
export function encuadrar(m: MapaLibre, ml: typeof MapLibreGL, puntos: [number, number][], margen: { derecha?: number; abajo?: number } = {}) {
    if (puntos.length === 0) return;
    if (puntos.length === 1 && puntos[0]) {
        m.jumpTo({ center: puntos[0], zoom: 14 });
        return;
    }
    const caja = new ml.LngLatBounds(puntos[0], puntos[0]);
    for (const p of puntos) caja.extend(p);
    m.fitBounds(caja, { padding: { top: 48, bottom: margen.abajo ?? 48, left: 48, right: margen.derecha ?? 48 }, maxZoom: 15, duration: 0 });
}

export const FONDO_TONO = {
    neutral: "bg-muted-foreground",
    info: "bg-info",
    success: "bg-success",
    warning: "bg-warning",
    error: "bg-error",
} as const;

export const TEXTO_TONO = {
    neutral: "text-muted-foreground",
    info: "text-info",
    success: "text-success",
    warning: "text-warning",
    error: "text-error",
} as const;
