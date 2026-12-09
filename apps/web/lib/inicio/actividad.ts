import type { Schema } from "@iris/contratos";

export type Actividad = Schema<"ActividadReciente">;

/** Lo que dice cada verbo de una acción («ordenes.cerrar» → «cerró»), en pasado y en español. */
const VERBOS: Record<string, string> = {
    crear: "creó",
    editar: "editó",
    actualizar: "actualizó",
    cerrar: "cerró",
    reabrir: "reabrió",
    escalar: "escaló",
    asignar: "asignó",
    reasignar: "reasignó",
    programar: "programó",
    reprogramar: "reprogramó",
    resolver: "resolvió",
    responder: "respondió",
    anular: "anuló",
    cancelar: "canceló",
    fusionar: "fusionó",
    ganar: "ganó",
    perder: "perdió",
    activar: "activó",
    desactivar: "desactivó",
    quitar: "quitó",
    tomar: "tomó",
    pausar: "pausó",
    reanudar: "reanudó",
    publicar: "publicó",
    aprobar: "aprobó",
    rechazar: "rechazó",
    registrar: "registró",
    enviar: "envió",
    firmar: "firmó",
    configurar: "configuró",
};

/** El objeto de cada módulo, con su artículo («tickets» → «un ticket»). */
const OBJETOS: Record<string, string> = {
    tickets: "un ticket",
    ordenes: "una orden",
    visitas: "una visita",
    rutas: "una ruta",
    prospectos: "un prospecto",
    cotizaciones: "una cotización",
    contratos: "un contrato",
    usuarios: "un usuario",
    roles: "un rol",
    tokens: "un token",
    cuadrillas: "una cuadrilla",
    zonas: "una zona",
    tecnicos: "un técnico",
    plantillas: "una plantilla",
    conversaciones: "una conversación",
    centralita: "la centralita",
    extensiones: "una extensión",
};

export type FilaActividad = {
    id: number;
    /** «Ana creó un ticket»: quién y qué, en una línea. */
    texto: string;
    /** Adónde lleva la fila (la ficha del ticket o de la orden); null si no hay ficha. */
    href: string | null;
    falla: boolean;
    creadoEn: string;
};

function nombreActor(a: Actividad): string {
    if (a.actorNombre) return a.actorNombre;
    switch (a.actorTipo) {
        case "sistema":
            return "El sistema";
        case "integracion":
            return "Una integración";
        case "token":
            return "Un token";
        case "anonimo":
            return "Alguien sin sesión";
        default:
            return "Alguien";
    }
}

/** Lo que se hizo, en español. Una acción que no conocemos se muestra con su nombre, nunca se inventa. */
export function describirAccion(accion: string): string {
    const [modulo = "", ...resto] = accion.split(".");
    const verbo = VERBOS[resto.join(".")];
    const objeto = OBJETOS[modulo];
    if (verbo && objeto) return `${verbo} ${objeto}`;
    return `hizo «${accion}»`;
}

function enlaceDe(a: Actividad): string | null {
    if (!a.entidadId || !/^\d+$/.test(a.entidadId)) return null;
    if (a.entidad === "ticket") return `/tickets/${a.entidadId}`;
    if (a.entidad === "orden") return `/ordenes/${a.entidadId}`;
    return null;
}

export function filaDeActividad(a: Actividad): FilaActividad {
    const falla = a.resultado === "error";
    return {
        id: a.id,
        // Si falló lo dice la etiqueta «Falló» de la fila: el texto no lo repite.
        texto: `${nombreActor(a)} ${describirAccion(a.accion)}`,
        href: enlaceDe(a),
        falla,
        creadoEn: a.creadoEn,
    };
}
