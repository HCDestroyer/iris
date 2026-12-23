// «Mi ruta de hoy» en el mapa: lo que no depende de la librería nativa (el fondo de calles, el
// recorrido como GeoJSON, los márgenes de la cámara y los textos). La vista nativa está en
// `src/componentes/mapa.tsx` y la pantalla en `src/pantallas/MiRuta.tsx`.
import type { StyleSpecification } from "@maplibre/maplibre-react-native";
import type { Conexion } from "@iris/sync";
import { fechaHoraCorta, horaCorta, hoyEnGuatemala, type PuntoMapa, type RutaMapa } from "@iris/sync/campo";
import { VERSION_APP } from "../api/version";
import { coloresMapa } from "../tema/tokens";

export const CENTRO_GUATEMALA: PuntoMapa = [-90.5133, 14.6349];

/** Acercamiento al mirar una parada o la propia ubicación. */
export const ZOOM_CERCA = 15;

/**
 * Identificación ante el servidor de calles: la política de OpenStreetMap pide un User-Agent propio
 * de la app. Lleva el nombre, la versión y el paquete; nunca a la persona ni a la empresa.
 */
export const AGENTE_MAPA = { patron: "^https://tile\\.openstreetmap\\.org/", valor: `IrisCampo/${VERSION_APP} (gt.horus.iris.campo)` } as const;

/** Tope de lo que el mapa guarda en el teléfono: solo las calles ya vistas, nunca se precargan. */
export const TOPE_CACHE_MAPA = 50 * 1024 * 1024;

export const ATRIBUCION = { texto: "© OpenStreetMap", url: "https://www.openstreetmap.org/copyright" } as const;

/**
 * Calles de OpenStreetMap (raster), sin estilo remoto ni letras: lo único que se pide a la red son
 * las imágenes de lo que se está viendo. En oscuro se atenúan igual que en el panel.
 */
export function estiloCalles(oscuro: boolean): StyleSpecification {
    return {
        version: 8,
        sources: {
            osm: { type: "raster", tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"], tileSize: 256, maxzoom: 19, attribution: ATRIBUCION.texto },
        },
        layers: [
            { id: "fondo", type: "background", paint: { "background-color": coloresMapa(oscuro).fondo } },
            {
                id: "osm",
                type: "raster",
                source: "osm",
                ...(oscuro ? { paint: { "raster-brightness-max": 0.62, "raster-saturation": -0.55, "raster-contrast": 0.1 } } : {}),
            },
        ],
    };
}

/** El recorrido como línea; `null` si no hay (una línea de un punto no es válida). */
export function linea(puntos: readonly PuntoMapa[]): GeoJSON.Feature<GeoJSON.LineString> | null {
    return puntos.length > 1 ? { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: puntos.map(([lon, lat]) => [lon, lat]) } } : null;
}

export type Caja = [PuntoMapa, PuntoMapa];

/** Qué mirar: una zona, o un punto si todo está en el mismo sitio. */
export type Encuadre = { bounds: [number, number, number, number] } | { center: PuntoMapa; zoom: number };

/** Unos 100 m: por debajo, encuadrar la caja acercaría el mapa más de lo útil. */
const LADO_MINIMO = 0.001;

export function encuadre(caja: Caja | null): Encuadre {
    if (!caja) {
        return { center: CENTRO_GUATEMALA, zoom: 11 };
    }
    const [[oeste, sur], [este, norte]] = caja;
    if (este - oeste < LADO_MINIMO && norte - sur < LADO_MINIMO) {
        return { center: [(oeste + este) / 2, (sur + norte) / 2], zoom: ZOOM_CERCA };
    }
    return { bounds: [oeste, sur, este, norte] };
}

/** «2 de 7 hechas»: las que faltan son las del teléfono; el total, las de la ruta. */
export function hechasDe(r: Pick<RutaMapa<unknown>, "total" | "faltan">): number {
    return Math.max(0, r.total - r.faltan);
}

/** Desde cuándo es lo que se ve: «a las 07:40» si es de hoy, «el 22 dic, 07:40» si no. */
export function desdeCuando(ms: number | null, ahora: number): string | null {
    if (ms === null) {
        return null;
    }
    const iso = new Date(ms).toISOString();
    const hora = horaCorta(iso);
    return hoyEnGuatemala(ms) === hoyEnGuatemala(ahora) ? (hora ? `a las ${hora}` : null) : `el ${fechaHoraCorta(iso) ?? ""}`;
}

export type AvisoMapa = "sin_senal" | "otro_dia" | "desactualizada" | "aproximada" | "sin_ruta" | "sin_puntos";

/** Lo que el técnico tiene que saber de lo que está viendo, en sus palabras. */
export function avisosMapa(
    r: Pick<RutaMapa<unknown>, "conRuta" | "desactualizada" | "aproximada" | "paradas">,
    estado: { conexion: Conexion; fecha: string | null; ultimaSincronizacion: number | null },
    ahora: number,
): { tipo: AvisoMapa; texto: string }[] {
    const avisos: { tipo: AvisoMapa; texto: string }[] = [];
    const cuando = desdeCuando(estado.ultimaSincronizacion, ahora);
    const guardada = `${r.conRuta ? "ruta guardada" : "órdenes guardadas"}${cuando ? ` ${cuando}` : " en el teléfono"}`;
    if (estado.conexion === "sin_conexion") {
        avisos.push({ tipo: "sin_senal", texto: `Sin señal · ${guardada}` });
    } else if (estado.conexion === "sin_sesion" || estado.conexion === "sin_empresa") {
        avisos.push({ tipo: "sin_senal", texto: `Sin actualizar · ${guardada}` });
    }
    if (estado.fecha !== null && estado.fecha !== hoyEnGuatemala(ahora)) {
        avisos.push({ tipo: "otro_dia", texto: "Estas paradas son de otro día: falta bajar las de hoy" });
    }
    if (!r.conRuta) {
        avisos.push({ tipo: "sin_ruta", texto: "Despacho no ha publicado tu ruta: van por hora de cita, sin recorrido" });
    } else if (r.desactualizada) {
        avisos.push({ tipo: "desactualizada", texto: "Tu ruta cambió: despacho publicará otra, esta es la anterior" });
    }
    if (r.conRuta && r.aproximada) {
        avisos.push({ tipo: "aproximada", texto: "Recorrido en línea recta: tiempos y kilómetros aproximados" });
    }
    if (r.paradas.length > 0 && r.paradas.every((p) => p.punto === null)) {
        avisos.push({ tipo: "sin_puntos", texto: "Tus órdenes no tienen ubicación: míralas en la lista" });
    }
    return avisos;
}
