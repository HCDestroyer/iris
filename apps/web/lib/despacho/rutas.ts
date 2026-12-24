import type { Schema } from "@iris/contratos";
import { textoDistancia, textoViaje } from "@iris/sync/campo";
import type { Tono } from "@iris/ui";
import { ArrowDownRight, ArrowUpRight, CircleCheck, Route as IconoRuta, Send, TriangleAlert, type LucideIcon } from "lucide-react";
import { ErrorApi, mensajeDeError } from "../api/errores";
import type { CitaAgenda } from "./calendario";
import { horaDe } from "./fechas";

/*
 * Ruta del día de un técnico (API de rutas de I2): la propuesta (`RutaDetalle.paradas`, con la
 * llegada estimada) frente a la real (`llegadaReal`, `desvioSeg` y el recorrido GPS en `real`).
 * Nada se inventa: sin hora estimada no hay desvío, una parada oculta solo muestra su posición y
 * sin `geometria` no hay trazo.
 */

export type Ruta = Schema<"Ruta">;
export type RutaDetalle = Schema<"RutaDetalle">;
export type ParadaRuta = Schema<"ParadaRuta">;

/** Borrador y publicada del día (a lo sumo una de cada una; las reemplazadas no se piden). */
export function rutasDelDia(rutas: readonly Ruta[]): { borrador: Ruta | null; publicada: Ruta | null } {
    return {
        borrador: rutas.find((r) => r.estado === "borrador") ?? null,
        publicada: rutas.find((r) => r.estado === "publicada") ?? null,
    };
}

/** Desvío de una parada visitada: hasta 5 min de diferencia es «a tiempo». */
export const TOLERANCIA_DESVIO_SEG = 300;

export function presentacionDesvio(desvioSeg: number | null): { tono: Tono; icono: LucideIcon; texto: string } | null {
    if (desvioSeg === null) return null;
    const min = Math.round(Math.abs(desvioSeg) / 60);
    if (Math.abs(desvioSeg) <= TOLERANCIA_DESVIO_SEG) return { tono: "success", icono: CircleCheck, texto: "A tiempo" };
    if (desvioSeg > 0) return { tono: "warning", icono: ArrowDownRight, texto: `${min} min tarde` };
    return { tono: "info", icono: ArrowUpRight, texto: `${min} min antes` };
}

/** ¿Se puede cambiar de lugar? Solo en un borrador, sin paradas ocultas, y nunca las fijas (ya en curso o hechas). */
export function sePuedeReordenar(ruta: Pick<RutaDetalle, "estado" | "paradas">): boolean {
    const paradas = ruta.paradas ?? [];
    return ruta.estado === "borrador" && !paradas.some((p) => p.oculta) && paradas.filter((p) => !p.fija).length > 1;
}

/**
 * `ordenIds` para `POST /rutas/proponer` tras mover la parada `indice` un lugar (`delta` −1 o +1).
 * Las fijas no se mueven ni se saltan; `null` si el movimiento no es posible.
 */
export function ordenTrasMover(paradas: readonly ParadaRuta[], indice: number, delta: -1 | 1): number[] | null {
    const destino = indice + delta;
    const a = paradas[indice];
    const b = paradas[destino];
    if (!a || !b || a.fija || b.fija || a.oculta || b.oculta) return null;
    const copia = [...paradas];
    copia[indice] = b;
    copia[destino] = a;
    return copia.map((p) => p.ordenId);
}

/** Con paradas fuera del alcance la API rechaza rehacerla (`fuera_de_alcance`): no se ofrece. */
export function sePuedeProponer(ruta: Pick<RutaDetalle, "estado" | "paradas">): boolean {
    return ruta.estado !== "reemplazada" && !(ruta.paradas ?? []).some((p) => p.oculta);
}

/** Coordenadas de un GeoJSON LineString ([lon, lat]); `null` si no viene o no tiene esa forma. */
export function coordenadasDeGeometria(geometria: unknown): [number, number][] | null {
    if (typeof geometria !== "object" || geometria === null) return null;
    const g = geometria as { type?: unknown; coordinates?: unknown };
    if (g.type !== "LineString" || !Array.isArray(g.coordinates)) return null;
    const puntos: [number, number][] = [];
    for (const c of g.coordinates) {
        if (!Array.isArray(c) || typeof c[0] !== "number" || typeof c[1] !== "number" || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) return null;
        puntos.push([c[0], c[1]]);
    }
    return puntos.length >= 2 ? puntos : null;
}

/** Recorrido GPS real como línea ([lon, lat]); `null` si no está disponible (nunca «no se movió»). */
export function coordenadasReales(real: RutaDetalle["real"]): [number, number][] | null {
    if (!real.disponible) return null;
    const puntos = (real.puntos ?? []).map((p): [number, number] => [p.lon, p.lat]);
    return puntos.length >= 2 ? puntos : null;
}

export const MOTIVOS_SIN_RECORRIDO: Record<NonNullable<RutaDetalle["real"]["motivo"]>, string> = {
    sin_permiso: "No tienes permiso para ver ubicaciones (campo.ver_posiciones): el recorrido real no se muestra.",
    sin_posiciones: "La app de campo no envió ubicación ese día: no hay recorrido real que mostrar.",
};

export const MOTIVOS_MOTOR: Record<NonNullable<Ruta["motivoMotor"]>, string> = {
    sin_osrm: "no hay servicio de rutas configurado",
    osrm_no_disponible: "el servicio de rutas no respondió",
    datos_cambiaron: "las órdenes cambiaron mientras se calculaba",
};

/** Llegadas reales del técnico en el día desde la agenda (`enSitioEn`), en orden. */
export function llegadasDeCitas(citas: readonly CitaAgenda[], tecnicoId: number): (CitaAgenda & { enSitioEn: string })[] {
    return citas
        .filter((c): c is CitaAgenda & { enSitioEn: string } => c.tecnicoId === tecnicoId && typeof c.enSitioEn === "string")
        .sort((a, b) => a.enSitioEn.localeCompare(b.enSitioEn));
}

// --- La ruta de cada técnico (Mapa) ----------------------------------------------------------------

/** La que se trabaja de cada técnico: su borrador y, sin él, la publicada; por nombre. */
export function rutaPorTecnico(rutas: readonly Ruta[]): Ruta[] {
    const porTecnico = new Map<number, Ruta[]>();
    for (const r of rutas) if (r.estado !== "reemplazada") porTecnico.set(r.tecnicoId, [...(porTecnico.get(r.tecnicoId) ?? []), r]);
    return [...porTecnico.values()]
        .flatMap((suyas) => {
            const { borrador, publicada } = rutasDelDia(suyas);
            return borrador ?? publicada ?? [];
        })
        .sort((a, b) => a.tecnicoNombre.localeCompare(b.tecnicoNombre, "es"));
}

/**
 * La lista con lo que devolvió una acción (proponer, publicar): entra al momento, sin esperar otra
 * lectura. Una publicada quita la publicada anterior del mismo técnico; una versión más vieja que la
 * que ya está no la pisa.
 */
export function conRuta(rutas: readonly Ruta[], r: Ruta): Ruta[] {
    const actual = rutas.find((x) => x.id === r.id);
    if (actual && actual.version > r.version) return [...rutas];
    const resto = rutas.filter((x) => x.id !== r.id && !(x.tecnicoId === r.tecnicoId && x.fecha === r.fecha && x.estado === r.estado));
    return [...resto, r];
}

/** Cambia las rutas de un técnico por las que se acaban de leer (las que ya no están, salen). */
export function conRutasDe(rutas: readonly Ruta[], tecnicoId: number, suyas: readonly Ruta[]): Ruta[] {
    return [...rutas.filter((r) => r.tecnicoId !== tecnicoId), ...suyas];
}

const OCULTA = { posicionOculta: true, salidaLat: null, salidaLon: null, terminaEn: null, distanciaM: 0, viajeSeg: 0, distanciaOriginalM: null, viajeOriginalSeg: null, excedeTurno: false, fueraDeVentana: 0 } as const;

/** La ruta en la lista para quien acaba de perder las ubicaciones, igual que la daría la API. */
export function rutaSinUbicacion<R extends Ruta>(r: R): R {
    return r.origenSalida === "posicion" ? { ...r, ...OCULTA } : r;
}

/**
 * El detalle para quien acaba de perder el permiso de ver ubicaciones, sin esperar a la API: sin el
 * recorrido GPS y, si sale de donde está el técnico, sin nada que diga dónde es.
 */
export function detalleSinUbicacion(d: RutaDetalle): RutaDetalle {
    const real: RutaDetalle["real"] = { ...d.real, disponible: false, motivo: "sin_permiso", puntos: [], totalPuntos: 0, distanciaM: 0, primeraEn: null, ultimaEn: null, ordenVisitado: [] };
    if (d.origenSalida !== "posicion") return { ...d, real };
    const paradas = (d.paradas ?? []).map((p) => ({ ...p, llegadaEstimada: null, salidaEstimada: null, desvioSeg: null, viajeSeg: 0, distanciaM: 0, esperaSeg: 0, retrasoSeg: 0, fueraDeVentana: false }));
    return { ...rutaSinUbicacion(d), real, geometria: null, paradas };
}

/** Estado de la ruta = ícono + texto + color. «Desactualizada» manda: es lo que pide actuar. */
export function presentacionRuta(r: Pick<Ruta, "estado" | "desactualizada">): { tono: Tono; icono: LucideIcon; texto: string } {
    if (r.desactualizada) return { tono: "warning", icono: TriangleAlert, texto: "Desactualizada" };
    if (r.estado === "publicada") return { tono: "success", icono: Send, texto: "Publicada" };
    return { tono: "neutral", icono: IconoRuta, texto: r.estado === "borrador" ? "Propuesta" : "Reemplazada" };
}

export const textoParadas = (n: number) => `${n} ${n === 1 ? "parada" : "paradas"}`;

const SALIDAS: Record<Ruta["origenSalida"], string> = {
    base: "de la bodega",
    posicion: "de donde está",
    ultima_parada: "de la última parada hecha",
    primera_parada: "en la primera parada",
};

/** «Sale 08:00 de la bodega · termina 14:25»; `corto`, «08:00–14:25» (de dónde lo dice «Sale de», salvo si lo decidió Iris). Con la posición oculta, ni la hora de llegada ni la salida son datos. */
export function textoSalida(r: Pick<Ruta, "saleEn" | "terminaEn" | "origenSalida" | "posicionOculta" | "salida">, corto = false): string {
    if (corto && !r.posicionOculta && r.terminaEn && (r.origenSalida === "base" || r.origenSalida === "posicion")) return `${horaDe(r.saleEn)}–${horaDe(r.terminaEn)}${r.salida === "auto" ? ` · ${SALIDAS[r.origenSalida]}` : ""}`;
    const sale = r.origenSalida === "primera_parada" ? `Empieza ${horaDe(r.saleEn)} ${SALIDAS[r.origenSalida]}` : `Sale ${horaDe(r.saleEn)} ${SALIDAS[r.origenSalida]}`;
    return r.posicionOculta || !r.terminaEn ? sale : `${sale} · termina ${horaDe(r.terminaEn)}`;
}

/** `posicionOculta`: los 0 y null de la ruta no son datos; se dice en vez de enseñarlos. */
export const TEXTO_POSICION_OCULTA =
    "Sale de donde está el técnico y no puedes ver ubicaciones: no se muestran las horas, los kilómetros, el trazo ni el ahorro, y tampoco se puede decir si llega a tiempo o si termina dentro del turno.";

// --- Ahorro ---------------------------------------------------------------------------------------

export type AhorroRuta = { tipo: "ahorra" | "mas" | "igual"; titulo: string; detalle: string };

/** Lo que no se ve al redondear (50 m, medio minuto) no es una diferencia. */
const MINIMO_M = 50;
const MINIMO_SEG = 30;

/**
 * Lo que se maneja con esta ruta frente a visitar las paradas en el orden de sus citas. «Ahorra» solo
 * si de verdad se maneja menos; si es más, se dice llanamente. `null`: no hay con qué comparar (ruta
 * sin medir, una sola parada, o la salida está oculta y los números no son datos).
 */
export function ahorroDeRuta(
    r: Pick<Ruta, "distanciaM" | "viajeSeg" | "distanciaOriginalM" | "viajeOriginalSeg" | "posicionOculta" | "modo" | "totalParadas">,
): AhorroRuta | null {
    if (r.posicionOculta || r.distanciaOriginalM === null || r.viajeOriginalSeg === null || r.totalParadas < 2) return null;
    const metros = r.distanciaOriginalM - r.distanciaM;
    const seg = r.viajeOriginalSeg - r.viajeSeg;
    const m = Math.abs(metros) < MINIMO_M ? 0 : metros;
    const s = Math.abs(seg) < MINIMO_SEG ? 0 : seg;
    const detalle = `${textoDistancia(r.distanciaM)} en lugar de ${textoDistancia(r.distanciaOriginalM)} por orden de cita`;
    const partes = (signo: 1 | -1) => [m * signo > 0 ? textoDistancia(Math.abs(m)) : null, s * signo > 0 ? textoViaje(Math.abs(s)) : null].filter(Boolean).join(" y ");
    if (m === 0 && s === 0) return { tipo: "igual", titulo: "Se maneja lo mismo que en el orden de las citas", detalle: textoDistancia(r.distanciaM) };
    if (m >= 0 && s >= 0) return { tipo: "ahorra", titulo: `Ahorra ${partes(1)}${s > 0 ? " de manejo" : ""}`, detalle };
    if (m <= 0 && s <= 0) {
        const motivo = r.modo === "manual" ? "con el orden que se puso a mano" : "para llegar a tiempo";
        return { tipo: "mas", titulo: `Maneja ${partes(-1)} más ${motivo}`, detalle };
    }
    // Una cosa por la otra: se dicen las dos.
    return { tipo: "igual", titulo: `${m > 0 ? `${textoDistancia(m)} menos` : `${textoDistancia(-m)} más`}, pero ${s > 0 ? `${textoViaje(s)} menos` : `${textoViaje(-s)} más`} de manejo`, detalle };
}

// --- Errores de proponer y publicar ------------------------------------------------------------------

export type ErrorRuta = {
    tono: "warning" | "error";
    titulo: string;
    detalle: string;
    /**
     * Qué ofrece el aviso: recargar la ruta, volver a pedir lo mismo, dejar que Iris decida de dónde
     * sale (`auto`, que siempre se puede) o, además, poner el punto de partida.
     */
    accion: "recargar" | "repetir" | "decidir" | "decidir_o_poner_base" | null;
};

const unir = (error: unknown) => {
    const m = mensajeDeError(error);
    return [m.titulo, m.detalle].filter(Boolean).join(". ");
};

/** Rechazos que solo dependen de dónde se pidió salir: con `auto` la ruta sí se puede armar. */
export function esRechazoDeSalida(error: unknown, salida: Ruta["salida"] | undefined): boolean {
    if (!(error instanceof ErrorApi) || !salida || salida === "auto") return false;
    return error.codigo === "sin_base" || error.codigo === "sin_posicion" || (error.codigo === "prohibido" && salida === "posicion");
}

/** El error de `POST /rutas/proponer` o `/publicar` en palabras de despacho. */
export function errorDeRuta(error: unknown, salida?: Ruta["salida"]): ErrorRuta {
    if (error instanceof ErrorApi) {
        if (error.codigo === "sin_base") {
            return { tono: "warning", titulo: "Falta su punto de partida", detalle: "La ficha del técnico no dice de qué bodega sale. Ponlo en el mapa o deja que Iris decida.", accion: "decidir_o_poner_base" };
        }
        if (error.codigo === "sin_posicion") {
            return { tono: "warning", titulo: "No se sabe dónde está", detalle: "No hay una ubicación suya de las últimas 2 horas. Pídele que abra la app o deja que Iris decida de dónde sale.", accion: "decidir" };
        }
        // Solo `prohibido` con esa salida habla de ubicaciones; otro 403 (`fuera_de_alcance`…) dice lo suyo.
        if (error.codigo === "prohibido" && salida === "posicion") {
            return { tono: "warning", titulo: "No puedes ver dónde está", detalle: "Para salir de donde está el técnico hace falta el permiso «campo.ver_posiciones». Deja que Iris decida de dónde sale.", accion: "decidir" };
        }
        if (error.codigo === "ordenes_cambiaron") {
            return { tono: "warning", titulo: "Las órdenes cambiaron mientras se calculaba", detalle: "No se guardó nada. Vuelve a proponerla con las órdenes de ahora.", accion: "repetir" };
        }
        if (error.codigo === "ruta_desactualizada") {
            return { tono: "warning", titulo: "La ruta quedó desactualizada", detalle: error.detalle ?? "Una orden cambió: vuelve a proponerla antes de publicar.", accion: "recargar" };
        }
        // Los 409 `idempotencia_*` no son de otra persona: su texto lo pone `mensajeDeError`.
        if (error.codigo === "conflicto_version") {
            return { tono: "warning", titulo: "La ruta cambió mientras la veías", detalle: "Otra persona la volvió a proponer o la publicó. Recarga y vuelve a intentarlo.", accion: "recargar" };
        }
        if (error.estado === 409 && error.codigo !== "idempotencia_en_proceso") return { tono: "warning", titulo: "No se pudo completar la acción sobre la ruta", detalle: unir(error), accion: "recargar" };
    }
    return { tono: "error", titulo: "No se pudo completar la acción sobre la ruta", detalle: unir(error), accion: null };
}

// --- Armar las rutas de hoy --------------------------------------------------------------------------

/** Estados de una cita que todavía hay que visitar o que está en curso. */
const POR_VISITAR: readonly CitaAgenda["estado"][] = ["programada", "en_camino", "en_sitio", "pausada"];

/** Por qué «Armar las rutas de hoy» no toca la de un técnico. */
export type MotivoOmitida = "orden_manual" | "publicada_al_dia" | "sin_pendientes";

export const MOTIVOS_OMITIDA: Record<MotivoOmitida, string> = {
    orden_manual: "Tiene un orden puesto a mano: se deja igual",
    publicada_al_dia: "Ya tiene su ruta publicada y al día",
    sin_pendientes: "Ya terminó sus órdenes de hoy",
};

/** Técnicos con órdenes hoy (sin las canceladas), por nombre: los que recorre «Armar las rutas de hoy». */
export function tecnicosConOrdenes(citas: readonly CitaAgenda[], nombre: (usuarioId: number) => string): { tecnicoId: number; nombre: string; pendientes: number; total: number }[] {
    const salida = new Map<number, { tecnicoId: number; nombre: string; pendientes: number; total: number }>();
    for (const c of citas) {
        if (c.estado === "cancelada") continue;
        const t = salida.get(c.tecnicoId) ?? { tecnicoId: c.tecnicoId, nombre: nombre(c.tecnicoId), pendientes: 0, total: 0 };
        t.total++;
        if (POR_VISITAR.includes(c.estado)) t.pendientes++;
        salida.set(c.tecnicoId, t);
    }
    return [...salida.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
}

/**
 * Qué hacer con un técnico al armar todas: nunca se pisa un orden puesto a mano ni se rehace una
 * publicada que sigue al día. `version` = la del borrador que se rehace (si cambió, la API da 409).
 */
export function decisionArmar(rutas: readonly Ruta[], pendientes: number): { proponer: true; version: number | null; salida: Ruta["salida"] } | { proponer: false; motivo: MotivoOmitida } {
    const { borrador, publicada } = rutasDelDia(rutas);
    if (borrador?.modo === "manual") return { proponer: false, motivo: "orden_manual" };
    if (pendientes === 0) return { proponer: false, motivo: "sin_pendientes" };
    if (!borrador && publicada && !publicada.desactualizada) return { proponer: false, motivo: "publicada_al_dia" };
    return { proponer: true, version: borrador?.version ?? null, salida: (borrador ?? publicada)?.salida ?? "auto" };
}

/** Cuerpo de `POST /rutas/proponer`: solo lo que hace falta (`auto` es lo que la API hace por omisión). */
export function entradaProponer(e: { tecnicoId: number; fecha: string; version?: number | null | undefined; ordenIds?: readonly number[] | undefined; salida?: Ruta["salida"] | undefined }): Schema<"EntradaProponerRuta"> {
    return {
        tecnicoId: e.tecnicoId,
        fecha: e.fecha,
        ...(e.version ? { version: e.version } : {}),
        ...(e.ordenIds ? { ordenIds: [...e.ordenIds] } : {}),
        ...(e.salida && e.salida !== "auto" ? { salida: e.salida } : {}),
    };
}
