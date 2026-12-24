// «Mi ruta de hoy»: lo que el mapa del técnico dibuja a partir de lo guardado en el teléfono (la
// ruta publicada con su trazo y las órdenes), así funciona sin señal. Sin DOM ni React: lo usan la
// PWA (MapLibre GL) y la app nativa.
import type { RutaCampo } from "../contrato";
import type { OrdenVista } from "../motor";
import { resumenHoy } from "./inicio";

/** [lon, lat], como GeoJSON y MapLibre. */
export type PuntoMapa = [number, number];

export interface ParadaMapa<O> {
    orden: O;
    /** Número en el mapa y en la lista: el de la ruta publicada o, sin ruta, el orden de las citas. */
    numero: number;
    /** `null`: la orden no tiene ubicación; sale en la lista, no en el mapa. */
    punto: PuntoMapa | null;
    estado: "hecha" | "siguiente" | "pendiente";
    llegadaEstimada: string | null;
    viajeSeg: number | null;
    distanciaM: number | null;
}

export interface RutaMapa<O> {
    paradas: ParadaMapa<O>[];
    siguiente: ParadaMapa<O> | null;
    /** Paradas que siguen siendo suyas (con las terminadas que ya no están en el teléfono) y cuántas faltan. */
    total: number;
    faltan: number;
    /** El recorrido, partido en lo ya hecho y lo que falta. Vacíos sin ruta publicada. */
    trazoHecho: PuntoMapa[];
    trazoPorHacer: PuntoMapa[];
    salida: PuntoMapa | null;
    /** Metros de manejo que faltan; `null` si no hay ruta o alguna parada no los trae. */
    faltanM: number | null;
    terminaEn: string | null;
    conRuta: boolean;
    desactualizada: boolean;
    /** Tiempos y trazo en línea recta. */
    aproximada: boolean;
}

type OrdenRuta = Pick<OrdenVista, "id" | "estado" | "reasignada" | "lat" | "lon" | "finalizadaEn" | "cliente">;

/**
 * Dónde es la orden: su ubicación o, si no la trae completa, la del cliente (nunca la latitud de una
 * y la longitud de la otra). La usan el mapa y «Cómo llegar», para que lleven al mismo lugar.
 */
export function ubicacionOrden(o: Pick<OrdenRuta, "lat" | "lon" | "cliente">): { lat: number; lon: number } | null {
    for (const p of [o, o.cliente]) {
        if (p && p.lat !== null && p.lon !== null) {
            return { lat: p.lat, lon: p.lon };
        }
    }
    return null;
}

/**
 * «Cómo llegar» en «Hoy», en la orden y en la notificación abre primero el mapa de Iris con esa parada
 * (de ahí se sale a la app de mapas). Solo si la orden tiene punto en él y le falta hacerse; si no, a
 * la app de mapas directo (con la dirección).
 */
export function saleEnMapa(o: Pick<OrdenRuta, "estado" | "reasignada" | "lat" | "lon" | "cliente">): boolean {
    return !o.reasignada && o.estado !== "cancelada" && o.estado !== "cerrada" && o.estado !== "fallida" && ubicacionOrden(o) !== null;
}

/**
 * La parada que se pidió ver ya no es suya. Una de la ruta que no está en el teléfono no cuenta: la API
 * solo deja ahí las suyas, así que esa ya la terminó.
 */
export function yaNoEsSuya(id: number | null, paradas: readonly { orden: { id: number } }[], ruta: Pick<RutaCampo, "ordenIds"> | null): boolean {
    return id !== null && !paradas.some((p) => p.orden.id === id) && !(ruta?.ordenIds ?? []).includes(id);
}

function puntoDe(o: Pick<OrdenRuta, "lat" | "lon" | "cliente">): PuntoMapa | null {
    const u = ubicacionOrden(o);
    return u ? [u.lon, u.lat] : null;
}

/** Índice del vértice del trazo más cercano al punto (a esta escala basta con corregir la longitud). */
function masCercano(trazo: readonly PuntoMapa[], p: PuntoMapa): number {
    const k = Math.cos((p[1] * Math.PI) / 180);
    let mejor = 0;
    let menor = Infinity;
    trazo.forEach(([lon, lat], i) => {
        const d = ((lon - p[0]) * k) ** 2 + (lat - p[1]) ** 2;
        if (d < menor) {
            menor = d;
            mejor = i;
        }
    });
    return mejor;
}

/** Metros entre dos puntos (a esta escala basta con corregir la longitud). */
function metros(a: PuntoMapa, b: PuntoMapa): number {
    const k = Math.cos((a[1] * Math.PI) / 180);
    return Math.hypot((a[0] - b[0]) * k, a[1] - b[1]) * 111_195;
}

/** Desde el vértice más cercano a la parada, retrocede lo que mide su tramo: ahí empezó. */
function inicioDelTramo(trazo: readonly PuntoMapa[], punto: PuntoMapa, distanciaM: number): number {
    let i = masCercano(trazo, punto);
    for (let resta = distanciaM; i > 0; i -= 1) {
        const [a, b] = [trazo[i - 1], trazo[i]];
        resta -= a && b ? metros(a, b) : 0;
        if (resta < 0) {
            break;
        }
    }
    return i;
}

/**
 * Hasta qué vértice va lo ya hecho: la parada terminada justo antes de la primera pendiente. Si esa ya
 * no está en el teléfono (se bajó el paquete después de cerrarla), donde empieza el tramo de la
 * pendiente. Sin nada terminado antes, 0. Sin nada pendiente, todo; pero si las últimas paradas se
 * movieron o cancelaron, solo hasta la última terminada (si su ubicación sigue en el teléfono).
 */
function corteTrazo<O extends OrdenRuta>(trazo: readonly PuntoMapa[], enRuta: ReadonlyMap<number, { posicion: number }>, paradas: readonly ParadaMapa<O>[], totalParadas: number): number {
    const suyas = paradas.filter((p) => enRuta.has(p.orden.id));
    const primera = suyas.filter((p) => p.estado !== "hecha").sort((a, b) => a.numero - b.numero)[0];
    if (!primera) {
        const [ultima] = [...enRuta].sort(([, a], [, b]) => b.posicion - a.posicion);
        const punto = ultima && ultima[1].posicion < totalParadas ? suyas.find((p) => p.orden.id === ultima[0])?.punto : null;
        return punto && trazo.length > 0 ? masCercano(trazo, punto) : Math.max(0, trazo.length - 1);
    }
    // La API solo manda las vivas (están en el teléfono) y las terminadas: una que falta aquí, terminó.
    const pendientes = new Set(suyas.filter((p) => p.estado !== "hecha").map((p) => p.orden.id));
    const [anterior] = [...enRuta].filter(([id, p]) => p.posicion < primera.numero && !pendientes.has(id)).sort(([, a], [, b]) => b.posicion - a.posicion);
    if (!anterior || trazo.length === 0) {
        return 0;
    }
    const hecha = suyas.find((p) => p.orden.id === anterior[0])?.punto;
    if (hecha) {
        return masCercano(trazo, hecha);
    }
    return primera.punto && primera.distanciaM !== null ? inicioDelTramo(trazo, primera.punto, primera.distanciaM) : 0;
}

/** Número de la orden en la ruta publicada (el mismo en la lista y en el mapa); `null` si no está. */
export function numeroEnRuta(ruta: Pick<RutaCampo, "paradas" | "ordenIds"> | null, ordenId: number): number | null {
    const posicion = ruta?.paradas?.find((p) => p.ordenId === ordenId)?.posicion;
    return posicion ?? ((ruta?.ordenIds?.indexOf(ordenId) ?? -1) + 1 || null);
}

function leerTrazo(ruta: RutaCampo | null): PuntoMapa[] {
    return (ruta?.trazo ?? []).flatMap((c): PuntoMapa[] => {
        const [lon, lat] = c ?? [];
        return typeof lon === "number" && typeof lat === "number" ? [[lon, lat]] : [];
    });
}

/**
 * La ruta de hoy para el mapa. `ordenes` ya viene en orden de ruta o de cita. Una reasignada no
 * sale (ya no es del técnico); una cancelada, tampoco.
 */
export function rutaMapa<O extends OrdenRuta>(estado: { ordenes: readonly O[]; ruta: RutaCampo | null }): RutaMapa<O> {
    const { ruta } = estado;
    const conRuta = (ruta?.ordenIds?.length ?? 0) > 0;
    const suyas = estado.ordenes.filter((o) => !o.reasignada && o.estado !== "cancelada");
    const { siguiente, activas } = resumenHoy(suyas);
    const enRuta = new Map((ruta?.paradas ?? []).map((p) => [p.ordenId, p]));
    // Las que no están en la ruta (entraron después de publicarla) se numeran al final.
    let ultimo = Math.max(ruta?.totalParadas ?? 0, ruta?.ordenIds?.length ?? 0, ...[...enRuta.values()].map((p) => p.posicion));
    const paradas = suyas.map((orden, i): ParadaMapa<O> => {
        const p = enRuta.get(orden.id);
        const hecha = orden.estado === "cerrada" || orden.estado === "fallida";
        return {
            orden,
            numero: numeroEnRuta(ruta, orden.id) ?? (conRuta ? (ultimo += 1) : i + 1),
            punto: puntoDe(orden),
            estado: hecha ? "hecha" : orden.id === siguiente?.id ? "siguiente" : "pendiente",
            llegadaEstimada: p?.llegadaEstimada ?? null,
            viajeSeg: p?.viajeSeg ?? null,
            distanciaM: p?.distanciaM ?? null,
        };
    });
    const pendientes = paradas.filter((p) => p.estado !== "hecha");
    const trazo = leerTrazo(ruta);
    const corte = corteTrazo(trazo, enRuta, paradas, ruta?.totalParadas ?? 0);
    const total = new Set([...(ruta?.ordenIds ?? []), ...suyas.map((o) => o.id)]).size;
    return {
        paradas,
        siguiente: paradas.find((p) => p.estado === "siguiente") ?? null,
        total,
        faltan: activas,
        trazoHecho: corte > 0 ? trazo.slice(0, corte + 1) : [],
        // Lo que sobra de paradas movidas o canceladas no se dibuja: ya no le toca.
        trazoPorHacer: corte < trazo.length - 1 && pendientes.some((p) => enRuta.has(p.orden.id)) ? trazo.slice(corte) : [],
        salida: ruta?.salidaLat != null && ruta.salidaLon != null ? [ruta.salidaLon, ruta.salidaLat] : null,
        // Sin ruta, o con una parada que no trae su tramo, no se inventa un total.
        faltanM: conRuta && pendientes.length > 0 && pendientes.every((p) => p.distanciaM !== null) ? pendientes.reduce((n, p) => n + (p.distanciaM ?? 0), 0) : null,
        terminaEn: ruta?.terminaEn ?? null,
        conRuta,
        desactualizada: ruta?.desactualizada ?? false,
        aproximada: ruta?.degradada ?? false,
    };
}

/** «2,6 km» o «450 m». */
export function textoDistancia(metros: number): string {
    return metros < 1000 ? `${Math.round(metros / 10) * 10} m` : `${(metros / 1000).toFixed(1).replace(".", ",")} km`;
}

/** «4 min», «1 h 05 min». */
export function textoViaje(segundos: number): string {
    const min = Math.max(1, Math.round(segundos / 60));
    return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")} min`;
}

/** Lo que hay que encuadrar: paradas, salida, recorrido y dónde está el técnico. `null` sin nada. */
export function cajaRuta(r: Pick<RutaMapa<unknown>, "paradas" | "salida" | "trazoPorHacer">, yo: PuntoMapa | null = null): [PuntoMapa, PuntoMapa] | null {
    const puntos = [...r.paradas.flatMap((p) => (p.punto ? [p.punto] : [])), ...(r.salida ? [r.salida] : []), ...r.trazoPorHacer, ...(yo ? [yo] : [])];
    const primero = puntos[0];
    if (!primero) {
        return null;
    }
    return puntos.reduce<[PuntoMapa, PuntoMapa]>(
        ([a, b], [lon, lat]) => [
            [Math.min(a[0], lon), Math.min(a[1], lat)],
            [Math.max(b[0], lon), Math.max(b[1], lat)],
        ],
        [primero, primero],
    );
}
