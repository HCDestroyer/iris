import { formatearFecha } from "@/lib/fechas";
import { duracionCorta } from "@/lib/voz/presentacion";
import type { Llamada } from "@/lib/voz/tipos";
import type { FiltroLlamadas } from "./api";

/* Historial de llamadas de la centralita (pantalla `/administracion/integraciones/centralita/llamadas`): textos y filtros. */

export type FiltrosHistorial = {
    buscar: string;
    direccion: "todas" | "entrante" | "saliente";
    estado: "todos" | "terminada" | "perdida" | "en_curso";
    extension: string;
    rango: { inicio: string; fin: string } | null;
};

export const FILTROS_HISTORIAL_INICIALES: FiltrosHistorial = { buscar: "", direccion: "todas", estado: "todos", extension: "", rango: null };

export const DIRECCIONES_HISTORIAL = [
    { valor: "todas", texto: "Todas" },
    { valor: "entrante", texto: "Entrantes" },
    { valor: "saliente", texto: "Salientes" },
] as const;

export const ESTADOS_HISTORIAL = [
    { valor: "todos", texto: "Todas" },
    { valor: "terminada", texto: "Contestadas" },
    { valor: "perdida", texto: "Perdidas" },
    { valor: "en_curso", texto: "En curso" },
] as const;

/** Lo mismo que valida el servidor: un número se busca con 3 dígitos o más; con letras es un nombre. */
export function errorBusqueda(buscar: string): string | null {
    const t = buscar.trim();
    if (t === "" || /[^\d+\-() \s]/u.test(t)) return null;
    return t.replace(/\D/g, "").length < 3 ? "Escribe al menos 3 dígitos del número, o parte del nombre." : null;
}

export function hayFiltrosHistorial(f: FiltrosHistorial): boolean {
    return f.buscar.trim() !== "" || f.direccion !== "todas" || f.estado !== "todos" || f.extension !== "" || f.rango !== null;
}

/** Un rango a medio escribir («01/12/0002») no se manda: el servidor lo rechazaría. */
export function rangoValido(r: FiltrosHistorial["rango"]): r is NonNullable<FiltrosHistorial["rango"]> {
    return r !== null && /^\d{4}-\d{2}-\d{2}$/.test(r.inicio) && /^\d{4}-\d{2}-\d{2}$/.test(r.fin) && r.inicio >= "2000-01-01" && r.fin >= r.inicio;
}

/** La consulta al servidor: solo lo que la persona eligió. */
export function consultaHistorial(f: FiltrosHistorial): FiltroLlamadas {
    const buscar = f.buscar.trim();
    return {
        todas: true,
        ...(f.direccion !== "todas" ? { direccion: f.direccion } : {}),
        ...(f.estado !== "todos" ? { estado: f.estado } : {}),
        ...(f.extension ? { extension: f.extension } : {}),
        ...(buscar && !errorBusqueda(buscar) ? { buscar } : {}),
        ...(rangoValido(f.rango) ? { desde: f.rango.inicio, hasta: f.rango.fin } : {}),
    };
}

export type ResultadoHistorial = {
    clave: "contestada" | "perdida" | "en_curso" | "sonando" | "marcando" | "rechazada" | "fallida" | "fuera_de_horario";
    tono: "success" | "warning" | "error" | "info" | "neutral";
    texto: string;
    detalle?: string;
};

const MOTIVOS_FIN: Readonly<Record<string, string>> = {
    nadie_contesto: "Nadie contestó",
    cliente_colgo: "Quien llamaba colgó",
    agente_colgo: "Colgó quien contestó",
    rechazada_agente: "La rechazaron",
};

/** Cómo terminó (o cómo va) una llamada, en llano. Nunca se muestra el código crudo del motivo. */
export function resultadoLlamada(l: Pick<Llamada, "estado" | "motivoFin">): ResultadoHistorial {
    const detalle = l.motivoFin ? MOTIVOS_FIN[l.motivoFin] : undefined;
    const con = (r: ResultadoHistorial): ResultadoHistorial => (detalle ? { ...r, detalle } : r);
    switch (l.estado) {
        case "terminada":
            return con({ clave: "contestada", tono: "success", texto: "Contestada" });
        case "perdida":
            return con({ clave: "perdida", tono: "warning", texto: "Perdida" });
        case "rechazada":
            return con({ clave: "rechazada", tono: "neutral", texto: "Rechazada" });
        case "fallida":
            return con({ clave: "fallida", tono: "error", texto: "Fallida" });
        case "fuera_de_horario":
            return con({ clave: "fuera_de_horario", tono: "neutral", texto: "Fuera de horario" });
        case "sonando":
            return { clave: "sonando", tono: "info", texto: "Sonando" };
        case "marcando":
        case "conectando":
            return { clave: "marcando", tono: "info", texto: "Marcando" };
        case "en_curso":
            return { clave: "en_curso", tono: "info", texto: "En llamada" };
    }
}

/** Quién llamó: el cliente si se conoce; si no, el número tal cual (o «Número oculto»). */
export function quienLlamo(l: Pick<Llamada, "titulo" | "numero" | "contacto">): { nombre: string; conocido: boolean } {
    if (l.numero === "") return { nombre: "Número oculto", conocido: false };
    const conocido = l.contacto.tipo === "cliente" && l.titulo.trim() !== "" && l.titulo !== l.numero;
    return { nombre: conocido ? l.titulo : numeroLegible(l.numero), conocido };
}

/** «+50255123480» → «+502 5512 3480» (números de Guatemala); otro formato se deja como viene. */
export function numeroLegible(numero: string): string {
    const m = /^\+502(\d{4})(\d{4})$/.exec(numero);
    return m ? `+502 ${m[1]} ${m[2]}` : numero;
}

/** Quién de la empresa: «Ana (201)», «Ana (201) y Luis (202)» (a quiénes les sonó, si nadie contestó). */
export function personasDeLlamada(l: Pick<Llamada, "usuario" | "centralita">): string {
    const ext = l.centralita?.extension;
    if (l.usuario) return `${l.usuario.nombre}${ext ? ` (${ext})` : ""}`;
    const nombres = (l.centralita?.receptores ?? []).map((r) => `${r.nombre} (${r.extension})`);
    if (nombres.length <= 1) return nombres[0] ?? (ext ? `Ext. ${ext}` : "");
    return `${nombres.slice(0, -1).join(", ")} y ${nombres[nombres.length - 1]}`;
}

/** Duración de la parte hablada; sin duración (perdida, sonando) no se inventa una. */
export function duracionLlamada(l: Pick<Llamada, "duracionSeg" | "estado">): string | undefined {
    if (l.duracionSeg == null || l.estado !== "terminada") return undefined;
    return duracionCorta(l.duracionSeg);
}

/** `dd/mm/aaaa HH:mm` en Guatemala. */
export const cuandoLlamada = (l: Pick<Llamada, "sonoEn">): string => formatearFecha(l.sonoEn) ?? "";
