import type { Schema } from "@iris/contratos";
import type { SeccionVerificacion } from "@iris/ui";
import type { EstadoLectura } from "@/lib/lectura";
import { conectorArgos, type Conector } from "./presentacion";

/*
 * «Argos listo · N de 5» (fase 3 del rediseño, informe §B.1): conectar → activar → primera
 * sincronización → empresas → técnicos vinculados. Cada paso sale de la API: los conectores
 * (`GET /integraciones/conectores`), el estado de Argos (`GET /integraciones/argosisp/estado`, con
 * la primera sincronización) y las fichas de técnicos (`GET /tecnicos`, con su vínculo). Lo que no se
 * pudo leer queda «No se pudo leer» y entonces no hay total.
 */

export const RUTA_ESTADO_ARGOS = "/administracion/integraciones/argos";
export const RUTA_TECNICOS = "/tecnicos";

export type EstadoArgos = Schema<"EstadoConexionArgos">;
export type Tecnico = Schema<"Tecnico">;

/** Las fichas activas y cuántas tienen su usuario de Argos vinculado. */
export type ConteoTecnicos = { total: number; vinculados: number; primeroSinVincular: Pick<Tecnico, "id" | "nombre"> | null };

/** Cuenta los técnicos activos y los vinculados con Argos. */
export function contarTecnicos(fichas: readonly Pick<Tecnico, "id" | "nombre" | "activo" | "argos">[]): ConteoTecnicos {
    const activos = fichas.filter((t) => t.activo);
    const sin = activos.filter((t) => !t.argos);
    const primero = sin[0];
    return { total: activos.length, vinculados: activos.length - sin.length, primeroSinVincular: primero ? { id: primero.id, nombre: primero.nombre } : null };
}

/** Una página de `GET /tecnicos`. */
export type PaginaTecnicos = { data?: readonly Pick<Tecnico, "id" | "nombre" | "activo" | "argos">[] | null; nextCursor?: string | null };

/**
 * Cuenta los técnicos leyendo como mucho `paginas` páginas. Si después todavía queda `nextCursor`, no
 * cuenta a medias: falla, y el paso queda «No se pudo leer» (la API no tiene un conteo de técnicos).
 */
export async function contarTecnicosPaginando(leerPagina: (cursor: string | undefined) => Promise<PaginaTecnicos>, paginas = 10): Promise<ConteoTecnicos> {
    const fichas: Pick<Tecnico, "id" | "nombre" | "activo" | "argos">[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < paginas; i++) {
        const r = await leerPagina(cursor);
        fichas.push(...(r.data ?? []));
        if (!r.nextCursor) return contarTecnicos(fichas);
        cursor = r.nextCursor;
    }
    throw new Error("Demasiados técnicos para contarlos aquí");
}

/** Dónde se completa cada paso de esta misma pantalla. */
export type AccionesSecuenciaArgos = {
    /** Lleva a «Conectar con Argos» (también sirve para volver a autorizar y traer las empresas). */
    irAConectar?: () => void;
    /** Lleva a la fila del conector (activar). */
    irAConector?: () => void;
};

/** Una lectura que puede no hacerse por permisos (`null`). */
type Leida<T> = EstadoLectura<T> | null;

const NO_LEIDO = (id: string, titulo: string, que: string): SeccionVerificacion => ({ id, titulo, estado: "no_leido", detalle: `No se pudo leer ${que}.` });

function listaEmpresas(nombres: readonly string[]): string {
    const [a, b] = nombres;
    if (nombres.length === 0 || a === undefined) return "";
    if (nombres.length === 1) return a;
    if (nombres.length === 2) return `${a} y ${b ?? ""}`;
    return `${a} y ${nombres.length - 1} más`;
}

/**
 * Los 5 pasos de Argos, en orden. `conectores` es la lista de conectores; `estado`, el de Argos
 * (`null` sin permiso); `tecnicos`, el conteo de fichas (`null` sin `agenda.ver`).
 */
export function seccionesArgos(
    conectores: readonly Conector[],
    estado: Leida<EstadoArgos>,
    tecnicos: Leida<ConteoTecnicos>,
    acciones: AccionesSecuenciaArgos = {},
): SeccionVerificacion[] {
    const c = conectorArgos(conectores);
    const conectar = acciones.irAConectar ? { alAbrir: acciones.irAConectar } : {};
    const aConector = acciones.irAConector ? { alAbrir: acciones.irAConector } : {};
    const secciones: SeccionVerificacion[] = [];

    // 1. Conectar.
    secciones.push(
        c
            ? { id: "conectar", titulo: "Conectar con Argos", estado: "listo", detalle: c.panelUrl ?? c.apiUrl }
            : { id: "conectar", titulo: "Conectar con Argos", estado: "falta", detalle: "Aprobar la conexión en el panel de Argos.", ...conectar },
    );

    // 2. Activar.
    secciones.push(
        c?.estado === "activo"
            ? { id: "activar", titulo: "Conector activo", estado: "listo", detalle: c.versionRemota ? `Argos ${c.versionRemota}` : "Iris usa los datos de Argos" }
            : {
                  id: "activar",
                  titulo: "Conector activo",
                  estado: "falta",
                  detalle: c ? "Está apagado: Iris trabaja con sus datos hasta que lo actives." : "Después de conectar.",
                  ...(c ? aConector : {}),
              },
    );

    // 3. Primera sincronización.
    const titSinc = "Primera sincronización";
    if (estado === null) secciones.push({ id: "sincronizacion", titulo: titSinc, estado: "sin_comprobar", detalle: "Necesitas el permiso de ver integraciones." });
    else if (estado.estado === "error") secciones.push(NO_LEIDO("sincronizacion", titSinc, "el estado de Argos"));
    else if (estado.estado === "cargando") secciones.push({ id: "sincronizacion", titulo: titSinc, estado: "sin_comprobar", detalle: "Leyendo…" });
    else {
        const s = estado.datos.sincronizacion;
        const conLink = c?.estado === "activo" ? { href: RUTA_ESTADO_ARGOS } : {};
        if (s?.estado === "completa")
            secciones.push({ id: "sincronizacion", titulo: titSinc, estado: "listo", detalle: "Clientes, servicios y catálogos traídos de Argos", href: RUTA_ESTADO_ARGOS });
        else if (s?.estado === "en_curso")
            secciones.push({ id: "sincronizacion", titulo: titSinc, estado: "falta", detalle: "En curso: Iris está trayendo los datos.", href: RUTA_ESTADO_ARGOS });
        else if (s?.estado === "con_errores")
            secciones.push({ id: "sincronizacion", titulo: titSinc, estado: "falta", detalle: "Terminó con errores: revísala y reanúdala.", href: RUTA_ESTADO_ARGOS });
        else
            secciones.push({
                id: "sincronizacion",
                titulo: titSinc,
                estado: "falta",
                detalle: c?.estado === "activo" ? "Todavía no empieza." : "Empieza sola al activar el conector.",
                ...conLink,
            });
    }

    // 4. Empresas del alcance: con nombre si se leyó el estado de Argos; si no, cuántas trae el conector.
    const titEmp = "Empresas de Argos";
    const nombres = estado?.estado === "listo" ? (estado.datos.empresas ?? []).map((e) => e.nombre) : null;
    const cuantas = nombres?.length ?? c?.empresas?.length ?? 0;
    if (estado?.estado === "error" && !c?.empresas?.length) secciones.push(NO_LEIDO("empresas", titEmp, "el estado de Argos"));
    else if (cuantas > 0) {
        const lista = nombres ? listaEmpresas(nombres) : cuantas === 1 ? "1 empresa" : `${cuantas} empresas`;
        const global = (estado?.estado === "listo" ? estado.datos.alcanceGlobal : c?.alcanceGlobal) === true;
        secciones.push({ id: "empresas", titulo: titEmp, estado: "listo", detalle: global ? `${lista} · también las que se creen después` : lista });
    } else
        secciones.push({
            id: "empresas",
            titulo: titEmp,
            estado: "falta",
            detalle: c ? "Argos no informó qué empresas cubre la conexión: vuelve a autorizarla." : "Después de conectar.",
            ...(c ? conectar : {}),
        });

    // 5. Técnicos vinculados (para el inventario y las órdenes en Argos).
    const titTec = "Técnicos vinculados";
    if (tecnicos === null) secciones.push({ id: "tecnicos", titulo: titTec, estado: "sin_comprobar", detalle: "Necesitas el permiso de ver la agenda." });
    else if (tecnicos.estado === "error") secciones.push(NO_LEIDO("tecnicos", titTec, "los técnicos"));
    else if (tecnicos.estado === "cargando") secciones.push({ id: "tecnicos", titulo: titTec, estado: "sin_comprobar", detalle: "Leyendo…" });
    else {
        const t = tecnicos.datos;
        if (t.total === 0) secciones.push({ id: "tecnicos", titulo: titTec, estado: "recomendado", detalle: "Todavía no hay técnicos en Iris.", href: RUTA_TECNICOS });
        else if (t.primeroSinVincular)
            secciones.push({
                id: "tecnicos",
                titulo: titTec,
                estado: "falta",
                detalle: `${t.vinculados} de ${t.total} vinculados · falta ${t.primeroSinVincular.nombre}${t.total - t.vinculados > 1 ? ` y ${t.total - t.vinculados - 1} más` : ""}`,
                href: `${RUTA_TECNICOS}/${t.primeroSinVincular.id}`,
            });
        else
            secciones.push({
                id: "tecnicos",
                titulo: titTec,
                estado: "listo",
                detalle: t.total === 1 ? "1 técnico vinculado" : `Los ${t.total} técnicos vinculados`,
                href: RUTA_TECNICOS,
            });
    }
    return secciones;
}
