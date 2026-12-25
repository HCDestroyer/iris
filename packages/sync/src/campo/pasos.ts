// La orden paso a paso (fase 4): resumen → llegada · checklist · materiales y equipos · fotos →
// «Firma del cliente y cierre». Qué falta en cada paso según lo que ve el teléfono (la API decide al
// final con `cierre_incompleto` / `faltan_adjuntos`). Compartido con la app nativa.
import { valorDe, type OrdenVista, type TipoOrden } from "../index";

/**
 * Pasos de la orden, en orden; `cierre` es el paso final y único (firma del cliente + cierre).
 * `claves` («Claves de los equipos», contrato con Argos 0.16.0 §14) solo aparece en una instalación o
 * una visita con Argos en 0.16.0 (`pasosDe`).
 */
export const PASOS_ORDEN = ["llegada", "checklist", "materiales", "fotos", "claves", "tv", "cierre"] as const;
export type PasoOrden = (typeof PASOS_ORDEN)[number];

/** Los pasos de una orden sin el de las claves ni el de la TV. */
export const PASOS_BASE: readonly PasoOrden[] = PASOS_ORDEN.filter((p) => p !== "claves" && p !== "tv");

export const TITULOS_PASO: Record<PasoOrden, string> = {
    llegada: "Llegada",
    checklist: "Checklist",
    materiales: "Materiales y equipos",
    fotos: "Fotos",
    claves: "Claves de los equipos",
    tv: "TV del cliente",
    cierre: "Firma del cliente y cierre",
};

/** ¿La orden lleva el paso «Claves de los equipos»? (instalación o visita con Argos en 0.16.0). */
export function aplicaClaves(orden: Pick<OrdenVista, "clavesEquipo">): boolean {
    return orden.clavesEquipo?.disponible === true;
}

/**
 * La orden sin el paso de las claves: para un cliente que aún no lo tiene (la app nativa de la fase 2),
 * así no le pide claves que no puede anotar. El servidor igual exige las claves si la empresa lo pide.
 */
export function sinPasoClaves<T extends Partial<Pick<OrdenVista, "clavesEquipo">>>(orden: T): T {
    if (!orden.clavesEquipo) {
        return orden;
    }
    const copia = { ...orden };
    delete copia.clavesEquipo;
    return copia;
}

/**
 * ¿La orden lleva el paso «TV del cliente»? (una instalación con TV y Argos con el paso Nodo, contrato
 * 0.17.0 §12.2). Es opcional: el usuario y la contraseña de TV se pueden dejar vacíos.
 */
export function aplicaTV(orden: Partial<Pick<OrdenVista, "tv">>): boolean {
    return orden.tv?.disponible === true;
}

/** Los pasos de esta orden, en orden. */
export function pasosDe(orden: Pick<OrdenVista, "clavesEquipo"> & Partial<Pick<OrdenVista, "tv">>): readonly PasoOrden[] {
    return PASOS_ORDEN.filter((p) => (p !== "claves" || aplicaClaves(orden)) && (p !== "tv" || aplicaTV(orden)));
}

/**
 * Lo que falta en «Claves de los equipos»: al menos una clave anotada o, si la empresa no lo exige,
 * saltar el paso con motivo.
 */
export function faltanClaves(orden: Pick<OrdenVista, "clavesEquipo">): string[] {
    const c = orden.clavesEquipo;
    if (!c?.disponible) {
        return [];
    }
    if ((c.equipos ?? []).some((k) => k.estado !== "descartada")) {
        return [];
    }
    if (c.exigidas) {
        return ["Anota la clave de al menos un equipo del cliente."];
    }
    return c.omision ? [] : ["Anota las claves de los equipos o salta el paso con su motivo."];
}

/**
 * Lo que falta del cambio de tipo de servicio (contrato con Argos 0.15.1 §13.4): elegir el router si el
 * cambio agrega internet o IPTV. Solo con la orden abierta.
 */
export function faltanCambioTipo(orden: Partial<Pick<OrdenVista, "cambioTipo" | "estado">>): string[] {
    const c = orden.cambioTipo;
    // Sin elegir, va el router actual del servicio (§13.4); solo falta si no hay ninguno.
    if (!c || orden.estado === "cerrada" || !c.requiereRouter || c.routerId != null || c.routerActualId != null) {
        return [];
    }
    return ["Elige el router del cambio de tipo (agrega internet o IPTV)."];
}

export interface EstadoPaso {
    paso: PasoOrden;
    titulo: string;
    /** Sin nada obligatorio pendiente (en `cierre`: la orden ya está cerrada). */
    completo: boolean;
    /** El paso no tiene nada obligatorio para esta orden. */
    opcional: boolean;
    /** Lo que falta, en palabras del técnico. */
    faltan: string[];
}

const INSTALAN: ReadonlySet<TipoOrden> = new Set<TipoOrden>(["instalacion", "cambio_equipo"]);
const RETIRAN: ReadonlySet<TipoOrden> = new Set<TipoOrden>(["retiro", "cambio_equipo"]);

type OrdenPasos = Pick<OrdenVista, "estado" | "tipo" | "enSitioEn" | "pausadaDesde" | "checklist" | "formularios" | "equipos" | "materiales" | "adjuntos" | "firma" | "requiereFirma"> &
    Partial<Pick<OrdenVista, "clavesEquipo" | "tv" | "cambioTipo">>;

/** ¿Ya llegó al sitio? (en sitio, pausada en sitio o terminada después de llegar). */
export function llego(orden: Pick<OrdenVista, "estado" | "enSitioEn" | "pausadaDesde">): boolean {
    return orden.estado === "en_sitio" || orden.estado === "cerrada" || (orden.estado === "pausada" && orden.pausadaDesde === "en_sitio") || Boolean(orden.enSitioEn);
}

function faltanChecklist(orden: OrdenPasos): string[] {
    const formularios = new Map((orden.formularios ?? []).map((f) => [f.id, f.nombre]));
    const faltan: string[] = [];
    for (const item of orden.checklist ?? []) {
        const v = valorDe(item);
        if (item.obligatorio && (v === null || v === "")) {
            const nombre = item.formularioId ? formularios.get(item.formularioId) : undefined;
            faltan.push(nombre ? `Falta «${item.etiqueta}» (${nombre}).` : `Falta «${item.etiqueta}» del checklist.`);
        }
    }
    return faltan;
}

function faltanEquipos(orden: OrdenPasos): string[] {
    const equipos = orden.equipos ?? [];
    const faltan: string[] = [];
    if (INSTALAN.has(orden.tipo) && !equipos.some((e) => e.accion === "instalar")) {
        faltan.push("Registra el equipo instalado.");
    }
    if (RETIRAN.has(orden.tipo) && !equipos.some((e) => e.accion === "retirar")) {
        faltan.push("Registra el equipo retirado.");
    }
    return faltan;
}

/** Estado de cada paso, en orden. */
export function estadoPasos(orden: OrdenPasos): EstadoPaso[] {
    const llegada = llego(orden);
    const checklist = faltanChecklist(orden);
    const equipos = faltanEquipos(orden);
    const obligatorios = (orden.checklist ?? []).some((i) => i.obligatorio);
    const conEquipos = INSTALAN.has(orden.tipo) || RETIRAN.has(orden.tipo);
    // Las claves solo se piden con la orden abierta (cerrada, ya no se anotan desde el teléfono).
    const claves = orden.estado === "cerrada" ? [] : faltanClaves(orden);
    const antes = [...(llegada ? [] : ["Marca tu llegada al sitio."]), ...checklist, ...equipos, ...claves, ...faltanCambioTipo(orden)];
    return [
        { paso: "llegada", titulo: TITULOS_PASO.llegada, completo: llegada, opcional: false, faltan: llegada ? [] : ["Marca tu llegada al sitio."] },
        { paso: "checklist", titulo: TITULOS_PASO.checklist, completo: checklist.length === 0, opcional: !obligatorios, faltan: checklist },
        { paso: "materiales", titulo: TITULOS_PASO.materiales, completo: equipos.length === 0, opcional: !conEquipos, faltan: equipos },
        // Las fotos obligatorias son ítems del checklist; aquí van las fotos sueltas (opcionales).
        { paso: "fotos", titulo: TITULOS_PASO.fotos, completo: true, opcional: true, faltan: [] },
        ...(aplicaClaves(orden)
            ? [{ paso: "claves" as const, titulo: TITULOS_PASO.claves, completo: claves.length === 0, opcional: !orden.clavesEquipo?.exigidas, faltan: claves }]
            : []),
        // TV del cliente (0.17.0): siempre opcional (vacíos, Argos genera el usuario y la contraseña).
        ...(aplicaTV(orden) ? [{ paso: "tv" as const, titulo: TITULOS_PASO.tv, completo: true, opcional: true, faltan: [] }] : []),
        { paso: "cierre", titulo: TITULOS_PASO.cierre, completo: orden.estado === "cerrada", opcional: false, faltan: antes },
    ];
}

/**
 * Lo que falta antes de abrir «Firma del cliente y cierre»: llegar, el checklist obligatorio y los
 * equipos del tipo. La firma no cuenta: se toma en ese mismo paso.
 */
export function faltantesAntesDeFirmar(orden: OrdenPasos): string[] {
    return estadoPasos(orden).find((p) => p.paso === "cierre")?.faltan ?? [];
}

/** Pasos de trabajo listos (los previos a la firma: 4, o 5 con las claves), para la barra de progreso. */
export function progresoPasos(orden: OrdenPasos): { listos: number; total: number } {
    const previos = estadoPasos(orden).filter((p) => p.paso !== "cierre");
    return { listos: previos.filter((p) => p.completo).length, total: previos.length };
}

/** Primer paso con algo pendiente (o la firma y el cierre si ya está todo). */
export function siguientePaso(orden: OrdenPasos): PasoOrden {
    return estadoPasos(orden).find((p) => p.paso !== "fotos" && !p.completo)?.paso ?? "cierre";
}
