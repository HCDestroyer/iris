// «Mi ruta de hoy» en el mapa: lo que no depende de la librería nativa (el fondo de calles, el
// recorrido como GeoJSON, los márgenes de la cámara y los textos). La vista nativa está en
// `src/componentes/mapa.tsx` y la pantalla en `src/pantallas/MiRuta.tsx`.
import type { StyleSpecification } from "@maplibre/maplibre-react-native";
import type { Conexion, RutaCampo } from "@iris/sync";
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

export interface Conteo {
    total: number;
    hechas: number;
    /** Hechas que ya salieron del teléfono (la ruta las trae, sus órdenes no). */
    fuera: number;
    /** Metros de todas las paradas; `null` si alguna no los trae. */
    metros: number | null;
}

/** «2 de 7 hechas», con las que terminó y ya salieron del teléfono (la ruta las trae, sus órdenes no). */
export function contar(r: Pick<RutaMapa<{ id: number }>, "paradas" | "total" | "faltan">, ruta: Pick<RutaCampo, "paradas"> | null): Conteo {
    const enTelefono = new Set(r.paradas.map((p) => p.orden.id));
    const fuera = r.total - r.paradas.length;
    const deFuera = (ruta?.paradas ?? []).filter((p) => !enTelefono.has(p.ordenId));
    const metros = [...r.paradas, ...deFuera].map((p) => p.distanciaM ?? null);
    return {
        total: r.total,
        hechas: Math.max(0, r.total - r.faltan),
        fuera,
        metros: deFuera.length === fuera && metros.every((m) => m !== null) ? metros.reduce<number>((n, m) => n + (m ?? 0), 0) : null,
    };
}

export type Margenes = { top: number; right: number; bottom: number; left: number };

/** Alto aproximado de lo que tapa el mapa: el encabezado, cada aviso y la tarjeta de abajo. */
const TAPA = { encabezado: 100, aviso: 44, tarjeta: 290, lados: 40 } as const;
/** Parte del alto que puede tapar cada lado: en un teléfono bajo o con avisos queda dónde encuadrar. */
const PARTE_MAXIMA = { arriba: 0.25, abajo: 0.4 } as const;

/** Lo que el encuadre deja libre para que ninguna parada quede debajo de algo (px enteros: lo pide lo nativo). */
export function margenesMapa(alto: number, seguro: { top: number; bottom: number }, avisos: number): Margenes {
    return {
        top: Math.round(Math.min(seguro.top + TAPA.encabezado + TAPA.aviso * avisos, alto * PARTE_MAXIMA.arriba)),
        right: TAPA.lados,
        bottom: Math.round(Math.min(seguro.bottom + TAPA.tarjeta, alto * PARTE_MAXIMA.abajo)),
        left: TAPA.lados,
    };
}

/** ¿Es el mismo recorrido? El motor rehace la lista en cada sincronización aunque no cambie. */
export function mismoTrazo(a: readonly PuntoMapa[], b: readonly PuntoMapa[]): boolean {
    return a === b || (a.length === b.length && a.every(([lon, lat], i) => lon === b[i]?.[0] && lat === b[i]?.[1]));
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

export type AvisoMapa = "sin_senal" | "otro_dia" | "desactualizada" | "aproximada" | "sin_recorrido" | "sin_ruta" | "sin_puntos";

/** Lo que el técnico tiene que saber de lo que está viendo, en sus palabras. */
export function avisosMapa(
    r: Pick<RutaMapa<unknown>, "conRuta" | "desactualizada" | "aproximada" | "paradas" | "trazoHecho" | "trazoPorHacer">,
    estado: { conexion: Conexion; fecha: string | null; ultimaSincronizacion: number | null; ruta: Pick<RutaCampo, "trazoRetirado"> | null },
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
        avisos.push({ tipo: "sin_ruta", texto: "Despacho no ha publicado tu ruta: van por hora de cita" });
    } else if (r.desactualizada) {
        avisos.push({ tipo: "desactualizada", texto: "Tu ruta cambió: despacho publicará otra" });
    }
    if (estado.ruta?.trazoRetirado) {
        avisos.push({ tipo: "sin_recorrido", texto: "Una parada pasó a otro técnico: ves las tuyas sin el recorrido" });
    } else if (r.conRuta && r.trazoHecho.length + r.trazoPorHacer.length < 2) {
        avisos.push({ tipo: "sin_recorrido", texto: "Esta ruta no trae el recorrido: solo las paradas" });
    }
    if (r.conRuta && r.aproximada) {
        avisos.push({ tipo: "aproximada", texto: "En línea recta: tiempos y km aproximados" });
    }
    if (r.paradas.length > 0 && r.paradas.every((p) => p.punto === null)) {
        avisos.push({ tipo: "sin_puntos", texto: "Tus órdenes no tienen ubicación: míralas en la lista" });
    }
    return avisos;
}
