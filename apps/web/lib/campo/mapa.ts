import type { OrdenVista } from "@iris/sync";
import { fechaHoraCorta, horaCorta, hoyEnGuatemala, llego, textoDistancia, textoViaje, type ParadaMapa, type PuntoMapa, type RutaMapa } from "@iris/sync/campo";

/*
 * Textos y reglas de «Mi ruta de hoy» en el mapa de la app de campo (`mapa-ruta.tsx`), sin DOM ni
 * React. La ruta en sí la arma `rutaMapa` de `@iris/sync/campo`.
 */

type Ruta = RutaMapa<OrdenVista>;
type Parada = ParadaMapa<OrdenVista>;

/**
 * Sin recorrido porque una parada pasó a otro técnico: los tramos y la hora de terminar se calcularon
 * pasando por ella, así que no se muestran kilómetros, minutos ni «termina».
 */
export function sinTramos(r: Ruta): Ruta {
    const quitar = (p: Parada): Parada => ({ ...p, distanciaM: null, viajeSeg: null, llegadaEstimada: null });
    return { ...r, faltanM: null, terminaEn: null, paradas: r.paradas.map(quitar), siguiente: r.siguiente && quitar(r.siguiente) };
}

/**
 * Aire alrededor de la ruta al encuadrarla, además de lo que tapan los avisos y la hoja. En una
 * pantalla baja o con letra grande se reduce, para que siempre quede sitio donde dibujar.
 */
export function rellenoEncuadre(alto: number, arriba: number, abajo: number): { top: number; bottom: number } {
    const libre = Math.max(0, alto - arriba - abajo);
    const aire = Math.min(88, Math.max(0, libre - 40));
    return { top: arriba + Math.round((aire * 32) / 88), bottom: abajo + Math.round((aire * 56) / 88) };
}

/** «2 de 7 hechas · faltan 17,8 km», solo con lo que se sabe. */
export function resumenRuta(r: Ruta): string {
    if (r.total === 0) {
        return "Sin paradas";
    }
    if (r.faltan === 0) {
        return `${r.total} ${r.total === 1 ? "parada hecha" : "paradas hechas"}`;
    }
    const avance = `${r.total - r.faltan} de ${r.total} ${r.total === 1 ? "hecha" : "hechas"}`;
    return r.faltanM !== null ? `${avance} · faltan ${textoDistancia(r.faltanM)}` : avance;
}

/** «termina 14:25», mientras quede algo de la ruta publicada. */
export function textoTermina(r: Ruta): string | null {
    const hora = r.conRuta && r.faltan > 0 ? horaCorta(r.terminaEn) : undefined;
    return hora ? `termina ${hora}` : null;
}

/** «ruta guardada a las 07:40»; de otro día, con su fecha. */
export function textoGuardada(ms: number | null, conRuta: boolean, ahora = Date.now()): string {
    const que = conRuta ? "ruta guardada" : "órdenes guardadas";
    if (ms === null) {
        return que;
    }
    const iso = new Date(ms).toISOString();
    return hoyEnGuatemala(ms) === hoyEnGuatemala(ahora) ? `${que} a las ${horaCorta(iso)}` : `${que} el ${fechaHoraCorta(iso)}`;
}

export type AvisoMapa = { clave: "sin_senal" | "otro_dia" | "cambio" | "sin_trazo" | "recta" | "sin_ruta" | "sin_ubicacion" | "teselas" | "no_esta"; tono: "warning" | "neutral"; texto: string };

/** Lo que el técnico debe saber de este mapa, corto y en este orden. */
export function avisosMapa({
    ruta,
    enLinea,
    guardadaEn,
    fecha,
    faltanTeselas,
    trazoRetirado = false,
    faltaLaPedida = false,
    ahora = Date.now(),
}: {
    ruta: Ruta;
    enLinea: boolean;
    guardadaEn: number | null;
    /** Día del paquete del teléfono. */
    fecha: string | null;
    /** La parada que se pidió ver ya no es suya (o cambió de día): la tarjeta muestra la siguiente. */
    faltaLaPedida?: boolean;
    faltanTeselas: boolean;
    /** Una parada pasó a otro técnico: la ruta llega sin su recorrido. */
    trazoRetirado?: boolean;
    ahora?: number;
}): AvisoMapa[] {
    const avisos: AvisoMapa[] = [];
    if (!enLinea) {
        avisos.push({ clave: "sin_senal", tono: "warning", texto: `Sin señal · ${textoGuardada(guardadaEn, ruta.conRuta, ahora)}` });
    }
    if (fecha !== null && faltaLaPedida) {
        avisos.push({ clave: "no_esta", tono: "warning", texto: "Esa orden ya no está en tu ruta" });
    }
    if (fecha !== null && fecha !== hoyEnGuatemala(ahora)) {
        avisos.push({ clave: "otro_dia", tono: "warning", texto: "Son las órdenes de otro día · conéctate para bajar las de hoy" });
    }
    if (ruta.total > 0) {
        if (!ruta.conRuta) {
            avisos.push({ clave: "sin_ruta", tono: "neutral", texto: "Aún no hay ruta · paradas por hora de cita" });
        } else if (ruta.desactualizada) {
            avisos.push({ clave: "cambio", tono: "warning", texto: "Tu ruta cambió · despacho publicará otra" });
        }
        if (ruta.conRuta && trazoRetirado) {
            avisos.push({ clave: "sin_trazo", tono: "neutral", texto: "Sin recorrido · una parada pasó a otro técnico" });
        } else if (ruta.conRuta && ruta.aproximada) {
            avisos.push({ clave: "recta", tono: "neutral", texto: "Recorrido en línea recta · tiempos aproximados" });
        }
        const sinPunto = ruta.paradas.filter((p) => p.punto === null).length;
        if (sinPunto > 0) {
            avisos.push({ clave: "sin_ubicacion", tono: "neutral", texto: `${sinPunto} ${sinPunto === 1 ? "parada" : "paradas"} sin ubicación · en la lista` });
        }
    }
    if (faltanTeselas) {
        avisos.push({ clave: "teselas", tono: "neutral", texto: "Faltan partes del mapa · tus paradas sí salen" });
    }
    return avisos;
}

/** «Siguiente · parada 3», «Parada 5», «Hecha · parada 1». */
export function textoEstadoParada(p: Parada): string {
    switch (p.estado) {
        case "hecha":
            return `${p.orden.estado === "fallida" ? "No realizada" : "Hecha"} · parada ${p.numero}`;
        case "siguiente":
            return `${llego(p.orden) ? "Estás aquí" : "Siguiente"} · parada ${p.numero}`;
        case "pendiente":
            return `Parada ${p.numero}`;
    }
}

/** Manejo hasta la parada: «4 min» y «2,6 km · llegada estimada 09:51». `null` si la ruta no lo trae o ya llegó. */
export function manejoParada(p: Parada): { tiempo: string | null; detalle: string } | null {
    if (p.estado === "hecha" || llego(p.orden)) {
        return null;
    }
    const llegada = horaCorta(p.llegadaEstimada);
    const detalle = [p.distanciaM !== null ? textoDistancia(p.distanciaM) : null, llegada ? `llegada estimada ${llegada}` : null].filter(Boolean).join(" · ");
    const tiempo = p.viajeSeg !== null ? textoViaje(p.viajeSeg) : null;
    return tiempo === null && detalle === "" ? null : { tiempo, detalle };
}

/** ¿El punto está cerca de lo que se encuadra (unos 30 km)? Si no, abriría el mapa a todo el país. */
export function cercaDe(caja: [PuntoMapa, PuntoMapa] | null, p: PuntoMapa, margen = 0.3): boolean {
    return caja === null || (p[0] >= caja[0][0] - margen && p[0] <= caja[1][0] + margen && p[1] >= caja[0][1] - margen && p[1] <= caja[1][1] + margen);
}
