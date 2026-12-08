import type { TonoBarra } from "@iris/ui";
import type { ComponenteSalud, EstadoComponente, GrupoSalud, Salud } from "@/lib/sistema/salud";

/*
 * «Servidor» en Inicio: CPU, memoria y disco del servidor (los componentes `cpu`, `memoria` y
 * `disco` de `GET /sistema/salud`) y el estado de cada grupo. Nunca se inventa un número: sin la
 * métrica (o con el componente sin datos) el recurso queda sin porcentaje y sin barra.
 */

export type ClaveRecurso = "cpu" | "memoria" | "disco";

export type Recurso = {
    clave: ClaveRecurso;
    nombre: string;
    estado: EstadoComponente;
    /** 0 a 100, o null si el servidor no lo pudo medir. */
    porcentaje: number | null;
    /** La frase del servidor («Usa 9,8 GB de 31 GB (31,4 %)»). */
    detalle: string;
};

const CLAVES: readonly ClaveRecurso[] = ["cpu", "memoria", "disco"];

function componentes(salud: Salud): ComponenteSalud[] {
    return (salud.grupos ?? []).flatMap((g) => g.componentes ?? []);
}

/** El porcentaje de uso de un componente: la carga por núcleo de la CPU o `porcentaje` de los demás. */
export function porcentajeDe(c: ComponenteSalud): number | null {
    if (c.estado === "desconocido") return null;
    const crudo = c.clave === "cpu" ? c.metricas?.["por_nucleo"] : c.metricas?.["porcentaje"];
    if (typeof crudo !== "number" || !Number.isFinite(crudo)) return null;
    const pc = c.clave === "cpu" ? crudo * 100 : crudo;
    return Math.min(100, Math.max(0, pc));
}

/** CPU, memoria y disco, en ese orden y solo los que el servidor informó. */
export function recursosServidor(salud: Salud): Recurso[] {
    const todos = componentes(salud);
    const salida: Recurso[] = [];
    for (const clave of CLAVES) {
        const c = todos.find((x) => x.clave === clave);
        if (c) salida.push({ clave, nombre: c.nombre, estado: c.estado, porcentaje: porcentajeDe(c), detalle: c.detalle });
    }
    return salida;
}

/** El color de la barra según el estado (verde no: el uso normal va en el índigo del sistema). */
export function tonoBarra(estado: EstadoComponente): TonoBarra {
    return estado === "caido" ? "error" : estado === "degradado" ? "aviso" : "normal";
}

/** El estado de cada grupo que no es el de los recursos (que ya se ven aparte), en su orden. */
export function gruposAparte(salud: Salud): GrupoSalud[] {
    return (salud.grupos ?? []).filter((g) => g.clave !== "host");
}

/** Lo que no está bien fuera de los tres recursos (que ya muestran su propio estado). */
export function problemasAparte(salud: Salud): ComponenteSalud[] {
    const propios = new Set<string>(CLAVES);
    return componentes(salud)
        .filter((c) => (c.estado === "degradado" || c.estado === "caido") && !propios.has(c.clave))
        .sort((a, b) => (a.estado === b.estado ? 0 : a.estado === "caido" ? -1 : 1));
}
