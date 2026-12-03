import { ErrorApi, mensajeDeError } from "@/lib/api/errores";
import type { PlantillaDisponible } from "./tipos";

/*
 * Plantillas de WhatsApp en la bandeja (contratos/plantillas-whatsapp.md §2.1): agrupar los idiomas
 * de una misma plantilla, buscar, ordenar (sugeridas arriba, no disponibles al final con su motivo),
 * los datos que se escriben y la causa de un rechazo en llano. Funciones puras (con prueba).
 */

/** Una plantilla de la lista con sus idiomas (una fila por nombre, nunca una por idioma). */
export type GrupoPlantilla = {
    clave: string;
    /** La que se muestra: la disponible en español si hay, si no la primera disponible. */
    principal: PlantillaDisponible;
    variantes: PlantillaDisponible[];
};

const NOMBRES_IDIOMA: Record<string, string> = { es: "Español", en: "Inglés", pt: "Portugués", fr: "Francés" };

/** «es_MX» → «Español (MX)». */
export function nombreIdioma(idioma: string): string {
    const [base = "", region] = idioma.split("_");
    const nombre = NOMBRES_IDIOMA[base] ?? idioma;
    return region && NOMBRES_IDIOMA[base] ? `${nombre} (${region})` : nombre;
}

function preferida(vs: PlantillaDisponible[]): PlantillaDisponible {
    const disponibles = vs.filter((p) => p.disponible);
    const base = disponibles.length > 0 ? disponibles : vs;
    return base.find((p) => p.idioma === "es") ?? base.find((p) => p.idioma.startsWith("es")) ?? (base[0] as PlantillaDisponible);
}

/** Agrupa por nombre en Meta, en el orden del servidor (sugeridas, disponibles, no disponibles). */
export function agruparPlantillas(lista: readonly PlantillaDisponible[]): GrupoPlantilla[] {
    const porNombre = new Map<string, PlantillaDisponible[]>();
    for (const p of lista) {
        const vs = porNombre.get(p.nombre);
        if (vs) vs.push(p);
        else porNombre.set(p.nombre, [p]);
    }
    const grupos = [...porNombre.entries()].map(([nombre, variantes]) => ({ clave: nombre, principal: preferida(variantes), variantes }));
    const rango = (g: GrupoPlantilla) => (g.principal.disponible ? (g.principal.sugerida ? 0 : 1) : 2);
    // Estable: dentro de cada rango, el orden del servidor (por nombre para personas).
    return grupos.map((g, i) => ({ g, i })).sort((a, b) => rango(a.g) - rango(b.g) || a.i - b.i).map((x) => x.g);
}

const sinAcentos = (s: string) =>
    s
        .normalize("NFD")
        .replace(/\p{Diacritic}/gu, "")
        .toLowerCase();

/** Busca en el nombre para personas, el nombre en Meta y el texto. */
export function filtrarPlantillas(grupos: readonly GrupoPlantilla[], busqueda: string): GrupoPlantilla[] {
    const q = sinAcentos(busqueda.trim());
    if (!q) return [...grupos];
    return grupos.filter((g) => g.variantes.some((p) => [p.etiqueta, p.nombre, p.vistaPrevia].some((t) => sinAcentos(t).includes(q))));
}

/** Los datos que escribe quien envía (los automáticos los pone Iris). */
export const variablesAEscribir = (p: PlantillaDisponible | undefined) => (p?.variables ?? []).filter((v) => !v.automatica);

/** Datos obligatorios vacíos (el servidor los rechaza con 422; el panel lo dice antes). */
export function datosFaltantes(p: PlantillaDisponible | undefined, valores: Readonly<Record<string, string>>): string[] {
    return variablesAEscribir(p)
        .filter((v) => v.obligatoria && !(valores[v.nombre] ?? "").trim())
        .map((v) => v.nombre);
}

/** Lo que se pinta en la vista previa: lo escrito y lo que pone Iris. */
export function valoresVista(p: PlantillaDisponible | undefined, valores: Readonly<Record<string, string>>): Record<string, string> {
    const out: Record<string, string> = { ...valores };
    for (const v of p?.variables ?? []) {
        if (v.automatica && v.valor) out[v.nombre] = v.valor;
    }
    return out;
}

/** El hueco de un dato sin escribir en la vista previa: su etiqueta, no la clave técnica. */
export function huecos(p: PlantillaDisponible | undefined): Record<string, string> {
    return Object.fromEntries((p?.variables ?? []).map((v) => [v.nombre, `[${v.etiqueta}]`]));
}

/** El cuerpo de la petición: plantillaId (de la cuenta) o código (mapa propio del número). */
export function cuerpoPlantilla(p: PlantillaDisponible, valores: Readonly<Record<string, string>>) {
    const variables = Object.fromEntries(variablesAEscribir(p).map((v) => [v.nombre, (valores[v.nombre] ?? "").trim()]).filter(([, x]) => x !== ""));
    return p.plantillaId !== null ? { plantillaId: p.plantillaId, variables } : { codigo: p.codigo, variables };
}

/** Errores por dato (`plantilla.variables.2` → `2`) para ponerlos junto a su campo. */
export function erroresPorDato(error: unknown): Record<string, string> {
    if (!(error instanceof ErrorApi)) return {};
    const out: Record<string, string> = {};
    for (const e of error.errores) {
        const m = /(?:^|\.)variables\.(.+)$/.exec(e.field ?? "");
        if (m?.[1] && e.message) out[m[1]] = e.message;
    }
    return out;
}

const TITULOS_ERROR: Record<string, string> = {
    fuera_de_ventana: "Pasaron más de 24 horas: solo se puede mandar una plantilla",
    plantilla_no_aprobada: "Esta plantilla ya no está en el número",
    plantilla_no_disponible: "No se puede usar esta plantilla",
    marketing_no_permitido: "Tu empresa no tiene activado el marketing",
    cliente_sin_confirmar: "Falta confirmar el cliente",
    baja: "Este número se dio de baja de WhatsApp",
    sin_permiso: "No hay permiso de contacto por WhatsApp",
    validacion: "Revisa los datos de la plantilla",
    variable_invalida: "Revisa los datos de la plantilla",
    variable_desconocida: "La plantilla cambió: vuelve a elegirla",
    uso_no_permitido: "Tu empresa no puede mandar plantillas por este número",
};

const DETALLES: Record<string, string> = {
    baja: "No se le pueden mandar plantillas: comunícate por otro medio.",
    sin_permiso: "No hay permiso de contacto vigente para este número. Pide al cliente que te escriba primero.",
};

/** La causa de un rechazo al enviar una plantilla, en llano: nunca solo «Datos inválidos». */
export function explicarErrorPlantilla(error: unknown): { titulo: string; detalle: string | undefined } {
    const base = mensajeDeError(error);
    if (!(error instanceof ErrorApi)) return base;
    const titulo = TITULOS_ERROR[error.codigo] ?? base.titulo;
    // El detalle del servidor ya trae la causa («Escribe «Dato 2»», «Pausada por calidad…»); los
    // errores por campo se suman si no los repite.
    const detalle = DETALLES[error.codigo] ?? base.detalle ?? (error.estado === 0 || error.estado >= 500 ? "Vuelve a intentarlo: se envía una sola vez." : undefined);
    return { titulo, detalle };
}
