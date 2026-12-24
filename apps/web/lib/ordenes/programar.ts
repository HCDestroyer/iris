import type { Schema } from "@iris/contratos";
import type { Tono } from "@iris/ui";
import { CalendarClock, UserRoundX, type LucideIcon } from "lucide-react";
import { z } from "zod";
import type { CitaAgenda } from "@/lib/despacho/calendario";
import { diaDesdeIso, esDia, etiquetaDia, horaDe, isoDesdeDia, minutosDeTexto, minutosEnDia, textoMinutos, type Dia } from "@/lib/despacho/fechas";
import type { Permiso } from "@/lib/menu";
import type { EstadoOrden, Orden, TipoOrden } from "./presentacion";

/*
 * «Programar visita» (docs/ui/programar-visita.md): un solo acto para decir quién va y cuándo. El
 * panel llama a `programar` (pendiente) o `reprogramar` (con cita), o a `asignar` solo con la casilla
 * «Dejar para el técnico, sin fecha todavía». Nunca manda `cuadrillaId`: la API pone la del técnico.
 */

export type Asignable = Schema<"Asignable">;
export type RespuestaAsignables = Schema<"RespuestaAsignables">;

// --- Situación: lo que le falta a una pendiente ----------------------------------------------------

export type Situacion = NonNullable<Orden["situacion"]>;

/** Mismo criterio que `GET /ordenes?situacion=` (README de campo). Siempre ícono + texto + color. */
export const SITUACIONES: Record<Situacion, { tono: Tono; icono: LucideIcon; texto: string }> = {
    sin_tecnico: { tono: "warning", icono: UserRoundX, texto: "Sin técnico" },
    asignada_sin_fecha: { tono: "info", icono: CalendarClock, texto: "Asignada sin fecha" },
};

export const ORDEN_SITUACIONES: readonly Situacion[] = ["sin_tecnico", "asignada_sin_fecha"];

/** «3 sin técnico», «12 o más asignadas sin fecha». */
export function textoContadorSituacion(s: Situacion, n: number, cortada: boolean): string {
    const cuantas = cortada ? `${n} o más` : String(n);
    return `${cuantas} ${s === "sin_tecnico" ? "sin técnico" : n === 1 && !cortada ? "asignada sin fecha" : "asignadas sin fecha"}`;
}

// --- Qué se puede hacer ----------------------------------------------------------------------------

export type ModoProgramar = "programar" | "reprogramar";
export type AccionProgramar = ModoProgramar | "asignar";

export const PERMISO_PROGRAMAR: Record<AccionProgramar, Permiso> = {
    programar: "ordenes.programar",
    reprogramar: "ordenes.reprogramar",
    asignar: "ordenes.asignar",
};

const REPROGRAMABLES: readonly EstadoOrden[] = ["programada", "en_camino", "pausada", "fallida"];

/** Pendiente → programar; con cita (o fallida) → reprogramar; en sitio o final → nada. */
export function modoProgramar(estado: EstadoOrden): ModoProgramar | null {
    if (estado === "pendiente") return "programar";
    return REPROGRAMABLES.includes(estado) ? "reprogramar" : null;
}

type Puede = (p: readonly Permiso[]) => boolean;

/** ¿Puede abrir «Programar visita» para una orden en este estado? (con hora o, en una pendiente, solo asignando). */
export function puedeProgramarVisita(estado: EstadoOrden, puede: Puede): boolean {
    const modo = modoProgramar(estado);
    if (modo === null) return false;
    return puede([PERMISO_PROGRAMAR[modo]]) || (modo === "programar" && puede([PERMISO_PROGRAMAR.asignar]));
}

/** Texto de la acción visible: «Reprogramar» si ya tiene cita (o falló); si no, «Programar visita». */
export function textoAccionProgramar(estado: EstadoOrden): string {
    return modoProgramar(estado) === "reprogramar" ? "Reprogramar" : "Programar visita";
}

/** «Quitar técnico»: con técnico, en un estado que `asignar` acepta. */
export function puedeQuitarTecnico(o: Pick<Orden, "estado" | "tecnicoId">, puede: Puede): boolean {
    return o.tecnicoId !== null && (o.estado === "pendiente" || o.estado === "programada" || o.estado === "en_camino") && puede([PERMISO_PROGRAMAR.asignar]);
}

// --- Lo que el panel necesita de la orden ----------------------------------------------------------

export type Programable = {
    id: number;
    numero: string;
    tipo: TipoOrden;
    estado: EstadoOrden;
    version: number;
    /**
     * Empresa de la orden (`null` sin conector): la lista de respaldo de técnicos se filtra por ella.
     * Ausente en una cita de la Agenda (`GET /agenda` ya es de la empresa activa): la empresa activa.
     */
    empresaId?: number | null;
    tecnicoId: number | null;
    zonaId: number | null;
    direccion: string;
    inicio: string | null;
    fin: string | null;
    ventanaInicio: string | null;
    ventanaFin: string | null;
};

export function programableDeOrden(o: Orden & { cita?: { ventanaInicio?: string | null; ventanaFin?: string | null } | null }): Programable {
    return {
        id: o.id,
        numero: o.numero,
        tipo: o.tipo,
        estado: o.estado,
        version: o.version,
        empresaId: o.empresaId,
        tecnicoId: o.tecnicoId,
        zonaId: o.zonaId,
        direccion: o.direccion,
        inicio: o.programadaInicio,
        fin: o.programadaFin,
        ventanaInicio: o.cita?.ventanaInicio ?? null,
        ventanaFin: o.cita?.ventanaFin ?? null,
    };
}

export function programableDeCita(c: CitaAgenda): Programable {
    return {
        id: c.ordenId,
        numero: c.numero,
        tipo: c.tipo,
        estado: c.estado,
        version: c.ordenVersion,
        tecnicoId: c.tecnicoId,
        zonaId: c.zonaId,
        direccion: c.direccion,
        inicio: c.inicio,
        fin: c.fin,
        ventanaInicio: c.ventanaInicio,
        ventanaFin: c.ventanaFin,
    };
}

/** Duración que se conserva al reprogramar (minutos); `null` sin cita: la API usa la del tipo. */
export function duracionCita(p: Pick<Programable, "inicio" | "fin">): number | null {
    if (!p.inicio || !p.fin) return null;
    const min = Math.round((Date.parse(p.fin) - Date.parse(p.inicio)) / 60_000);
    return min > 0 ? min : null;
}

// --- Técnicos y franjas ----------------------------------------------------------------------------

export const MOTIVOS_NO_DISPONIBLE: Record<NonNullable<Asignable["motivo"]>, string> = {
    sin_turno: "No tiene turno ese día",
    ausente: "Está ausente ese día",
    capacidad_completa: "Ya completó su capacidad del día",
    sin_espacio: "No le queda un hueco del largo de esta orden",
};

/** «libre 3 h», «libre 2 h 30 min», «libre 45 min». */
export function textoLibre(minutos: number): string {
    const h = Math.floor(minutos / 60);
    const m = minutos % 60;
    if (h === 0) return `libre ${m} min`;
    return m === 0 ? `libre ${h} h` : `libre ${h} h ${m} min`;
}

export type OpcionTecnico = { usuarioId: number; nombre: string; disponible: boolean; texto: string };

/** Los disponibles primero (con lo libre que les queda); los no disponibles al final, con su motivo. */
export function opcionesTecnicos(lista: readonly Asignable[]): OpcionTecnico[] {
    const opcion = (a: Asignable): OpcionTecnico => ({
        usuarioId: a.usuarioId,
        nombre: a.nombre,
        disponible: a.disponible,
        texto: a.disponible ? `${a.nombre} · ${textoLibre(a.minutosLibres)}` : `${a.nombre} · ${a.motivo ? MOTIVOS_NO_DISPONIBLE[a.motivo] : "No disponible"}`,
    });
    return [...lista.filter((a) => a.disponible).map(opcion), ...lista.filter((a) => !a.disponible).map(opcion)];
}

/** Paso entre franjas ofrecidas y cuántas como mucho (el resto, con «Otra hora»). */
const PASO_FRANJA = 30;
const MAX_FRANJAS = 12;

/**
 * Horas de inicio que caben en los huecos libres del técnico ese día (`HH:MM` de Guatemala), cada
 * 30 min desde el inicio de cada hueco redondeado al cuarto de hora, con la duración de la visita.
 */
export function franjasLibres(libres: readonly { inicio: string; fin: string }[], dia: Dia, duracionMin: number): string[] {
    const dur = duracionMin > 0 ? duracionMin : 60;
    const salida: string[] = [];
    for (const f of [...libres].sort((a, b) => a.inicio.localeCompare(b.inicio))) {
        const a = Math.ceil(minutosEnDia(f.inicio, dia) / 15) * 15;
        const b = minutosEnDia(f.fin, dia);
        for (let m = Math.max(0, a); m + dur <= Math.min(b, 1440) && salida.length < MAX_FRANJAS; m += PASO_FRANJA) {
            const texto = textoMinutos(m);
            if (!salida.includes(texto)) salida.push(texto);
        }
    }
    return salida;
}

const lista = (textos: string[]) => (textos.length <= 1 ? (textos[0] ?? "") : `${textos.slice(0, -1).join(", ")} y ${textos.at(-1)}`);

/**
 * Advertencia antes de guardar con «Otra hora»: si el técnico está disponible ese día pero la visita
 * (con su duración) no cabe en un tramo libre, dice cuáles tiene. No bloquea: la API decide.
 */
export function advertenciaHora(a: Asignable | undefined, dia: Dia, hora: string, duracionMin: number): string | null {
    const m = minutosDeTexto(hora);
    if (!a || !a.disponible || m === undefined) return null;
    const dur = duracionMin > 0 ? duracionMin : 60;
    const ini = Date.parse(isoDesdeDia(dia, m));
    const fin = ini + dur * 60_000;
    const libres = a.libres ?? [];
    if (libres.some((f) => Date.parse(f.inicio) <= ini && fin <= Date.parse(f.fin))) return null;
    if (libres.length === 0) return `${a.nombre} no tiene tiempo libre ese día.`;
    return `Esa hora no está libre para ${a.nombre} (${dur} min). Libre: ${lista(libres.map((f) => `${horaDe(f.inicio)}–${horaDe(f.fin)}`))}.`;
}

// --- Formulario ------------------------------------------------------------------------------------

export type ValoresProgramar = {
    /** Solo si el panel se abrió sin orden (Mes, Mapa, un hueco del calendario). */
    ordenId: string;
    fecha: string;
    tecnicoId: string;
    hora: string;
    ventanaDesde: string;
    ventanaHasta: string;
    motivo: string;
    /** «Dejar para el técnico, sin fecha todavía»: solo asigna. */
    sinFecha: boolean;
};

export type DatosProgramar =
    | { accion: "asignar"; ordenId: number; tecnicoId: number }
    | { accion: ModoProgramar; ordenId: number; tecnicoId: number; inicio: string; fin?: string; ventanaInicio?: string; ventanaFin?: string; motivo?: string };

const motivoValido = z.string().trim().min(1, { message: "Escribe el motivo", abort: true }).min(3, "El motivo necesita al menos 3 caracteres").max(500, "Admite hasta 500 caracteres");

/**
 * Validación del panel (espejo de la API): orden (si se elige ahí), técnico, día y hora, ventana
 * opcional que contiene la hora, y motivo al reprogramar. `modo` sale de la orden; `duracion` es la
 * de la cita que se conserva al reprogramar.
 */
export function esquemaProgramar({ modo, duracion }: { modo: ModoProgramar; duracion: number | null }) {
    return z
        .object({
            ordenId: z.string(),
            fecha: z.string().trim(),
            tecnicoId: z.string().trim(),
            hora: z.string().trim(),
            ventanaDesde: z.string().trim(),
            ventanaHasta: z.string().trim(),
            motivo: z.string(),
            sinFecha: z.boolean(),
        })
        .superRefine((d, ctx) => {
            if (!/^\d{1,15}$/.test(d.ordenId)) ctx.addIssue({ code: "custom", path: ["ordenId"], message: "Elige la orden" });
            if (!/^\d{1,15}$/.test(d.tecnicoId)) ctx.addIssue({ code: "custom", path: ["tecnicoId"], message: "Elige el técnico" });
            if (d.sinFecha) return;
            if (!esDia(d.fecha)) ctx.addIssue({ code: "custom", path: ["fecha"], message: "Elige el día" });
            const hora = minutosDeTexto(d.hora);
            if (hora === undefined) ctx.addIssue({ code: "custom", path: ["hora"], message: "Elige la hora" });
            const desde = minutosDeTexto(d.ventanaDesde);
            const hasta = minutosDeTexto(d.ventanaHasta);
            if ((d.ventanaDesde === "") !== (d.ventanaHasta === "")) {
                ctx.addIssue({ code: "custom", path: [d.ventanaDesde === "" ? "ventanaDesde" : "ventanaHasta"], message: "La ventana lleva las dos horas" });
            } else if (desde !== undefined && hasta !== undefined) {
                if (hasta <= desde) ctx.addIssue({ code: "custom", path: ["ventanaHasta"], message: "El fin de la ventana debe ser posterior a su inicio" });
                else if (hora !== undefined && (hora < desde || hora > hasta)) {
                    ctx.addIssue({ code: "custom", path: ["hora"], message: "La hora de la visita debe caer dentro de la ventana con el cliente" });
                }
            }
            if (modo === "reprogramar") {
                const r = motivoValido.safeParse(d.motivo);
                if (!r.success) ctx.addIssue({ code: "custom", path: ["motivo"], message: r.error.issues[0]?.message ?? "Escribe el motivo" });
            }
        })
        .transform((d): DatosProgramar => {
            const ordenId = Number(d.ordenId);
            const tecnicoId = Number(d.tecnicoId);
            if (d.sinFecha) return { accion: "asignar", ordenId, tecnicoId };
            const inicio = isoDesdeDia(d.fecha, minutosDeTexto(d.hora) ?? 0);
            const fin = duracion === null ? undefined : isoDesdeDia(d.fecha, (minutosDeTexto(d.hora) ?? 0) + duracion);
            const desde = minutosDeTexto(d.ventanaDesde);
            const hasta = minutosDeTexto(d.ventanaHasta);
            const motivo = d.motivo.trim();
            return {
                accion: modo,
                ordenId,
                tecnicoId,
                inicio,
                ...(fin !== undefined ? { fin } : {}),
                ...(desde !== undefined && hasta !== undefined ? { ventanaInicio: isoDesdeDia(d.fecha, desde), ventanaFin: isoDesdeDia(d.fecha, hasta) } : {}),
                ...(modo === "reprogramar" && motivo !== "" ? { motivo } : {}),
            };
        });
}

/** Lo que el panel trae puesto: el destino de un arrastre, el día del Mes, el técnico del Mapa. */
export type DestinoProgramar = { tecnicoId?: number | null; dia?: Dia | null; minutos?: number | null; sinFecha?: boolean };

/** Valores iniciales: lo que trae el destino y, si no, la cita actual (o hoy). */
export function valoresProgramar(p: Programable | null, destino: DestinoProgramar | undefined, hoy: Dia, soloAsignar = false): ValoresProgramar {
    const dia = destino?.dia ?? (p?.inicio ? (diaDesdeIso(p.inicio) ?? hoy) : hoy);
    const hora = destino?.minutos !== undefined && destino.minutos !== null ? textoMinutos(destino.minutos) : p?.inicio && !destino?.dia ? horaDe(p.inicio) : "";
    const tecnico = destino?.tecnicoId ?? p?.tecnicoId ?? null;
    const conVentana = p?.ventanaInicio && p.ventanaFin && !destino?.dia;
    return {
        ordenId: p ? String(p.id) : "",
        fecha: dia,
        tecnicoId: tecnico === null ? "" : String(tecnico),
        hora,
        ventanaDesde: conVentana ? horaDe(p.ventanaInicio) : "",
        ventanaHasta: conVentana ? horaDe(p.ventanaFin) : "",
        motivo: "",
        sinFecha: soloAsignar || (destino?.sinFecha === true && p?.estado === "pendiente"),
    };
}

/** Cuerpo de `POST /ordenes/{id}/programar|reprogramar` (sin `cuadrillaId`: la pone la API). */
export function entradaProgramar(d: Extract<DatosProgramar, { inicio: string }>, version: number): Schema<"EntradaProgramarOrden"> {
    return {
        version,
        tecnicoId: d.tecnicoId,
        inicio: d.inicio,
        ...(d.fin !== undefined ? { fin: d.fin } : {}),
        ...(d.ventanaInicio !== undefined && d.ventanaFin !== undefined ? { ventanaInicio: d.ventanaInicio, ventanaFin: d.ventanaFin } : {}),
        ...(d.motivo !== undefined ? { motivo: d.motivo } : {}),
    };
}

/** Cuerpo de `POST /ordenes/{id}/asignar` (sin técnico = quitarlo; nunca `cuadrillaId`). */
export function entradaAsignar(version: number, tecnicoId?: number): Schema<"EntradaAsignarOrden"> {
    return { version, ...(tecnicoId !== undefined ? { tecnicoId } : {}) };
}

/**
 * El aviso, igual en todas partes: «Orden OT-000012 programada: Ana López, lun 28/10 10:00»,
 * «… reprogramada: …», «… asignada: Ana López, sin fecha» u «Orden OT-000012 sin técnico».
 */
export function avisoProgramar(accion: AccionProgramar | "quitar", o: Pick<Orden, "numero" | "programadaInicio">, nombre: string | undefined): string {
    const n = `Orden ${o.numero}`;
    if (accion === "quitar") return `${n} sin técnico`;
    const quien = nombre ?? "el técnico";
    if (accion === "asignar") return `${n} asignada: ${quien}, sin fecha`;
    const dia = o.programadaInicio ? diaDesdeIso(o.programadaInicio) : undefined;
    const cuando = dia && o.programadaInicio ? `${etiquetaDia(dia)} ${horaDe(o.programadaInicio)}` : "sin hora";
    return `${n} ${accion === "programar" ? "programada" : "reprogramada"}: ${quien}, ${cuando}`;
}

/** Técnicos de respaldo (sin la lista del día) que operan en la empresa de la orden; sin empresa, todos. */
export function tecnicosDeEmpresa<T extends { empresas?: number[] | null }>(tecnicos: readonly T[], empresaId: number | null): T[] {
    return empresaId === null ? [...tecnicos] : tecnicos.filter((u) => (u.empresas ?? []).includes(empresaId));
}
