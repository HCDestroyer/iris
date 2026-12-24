import type { components } from "@iris/contratos";
import type { Tono } from "@iris/ui";

/**
 * Presentación de la pantalla de estado de la conexión con Argos (contrato 0.8.0 §2.5 d). Solo lo
 * que Iris sabe; nunca un total calculado sobre datos que no se leyeron (las listas por cursor no
 * dicen cuántas filas hay: «1 200 leídos hasta ahora», no «1 200 de 3 000»).
 */
export type EstadoConexionArgos = components["schemas"]["EstadoConexionArgos"];
export type SincronizacionArgos = components["schemas"]["Sincronizacion"];
export type EtapaSincronizacion = components["schemas"]["EtapaSincronizacion"];
export type Recurso = EtapaSincronizacion["recurso"];

export const NOMBRE_RECURSO: Record<Recurso, string> = {
    empresas: "Empresas",
    zonas: "Zonas",
    planes: "Planes",
    routers: "Routers",
    cuentas_bancarias: "Cuentas bancarias",
    bancos: "Bancos",
    clientes: "Clientes",
    servicios: "Servicios",
};

const UNIDAD: Record<Recurso, [string, string]> = {
    empresas: ["empresa", "empresas"],
    zonas: ["zona", "zonas"],
    planes: ["plan", "planes"],
    routers: ["router", "routers"],
    cuentas_bancarias: ["cuenta", "cuentas"],
    bancos: ["banco", "bancos"],
    clientes: ["cliente", "clientes"],
    servicios: ["servicio", "servicios"],
};

const numero = new Intl.NumberFormat("es-GT");

export function cantidad(n: number, recurso: Recurso): string {
    const [uno, varios] = UNIDAD[recurso];
    return `${numero.format(n)} ${n === 1 ? uno : varios}`;
}

export const TONO_ESTADO: Record<EtapaSincronizacion["estado"], Tono> = {
    pendiente: "neutral",
    en_curso: "info",
    completa: "success",
    con_errores: "warning",
};

export const TEXTO_ESTADO: Record<EtapaSincronizacion["estado"], string> = {
    pendiente: "Pendiente",
    en_curso: "En curso",
    completa: "Completa",
    con_errores: "Con errores",
};

/** La línea de detalle de una etapa: lo leído (nunca «x de y» sin total), lo omitido y por qué espera. */
export function detalleEtapa(e: EtapaSincronizacion, anterior: EtapaSincronizacion | undefined): string {
    if (e.estado === "pendiente") {
        if (e.recurso === "servicios" && anterior && anterior.estado !== "completa" && anterior.estado !== "con_errores") return "Espera a los clientes";
        return "Todavía no empieza";
    }
    const total = e.total ?? null;
    let texto: string;
    if (e.estado === "en_curso") {
        texto = total !== null ? `${numero.format(e.procesados)} de ${cantidad(total, e.recurso)}` : `${cantidad(e.procesados, e.recurso)} leídos hasta ahora`;
    } else if (e.estado === "con_errores" && e.procesados === 0) {
        texto = "No se cargó";
    } else {
        texto = cantidad(e.procesados, e.recurso);
    }
    if (e.omitidos > 0) {
        texto += ` · ${numero.format(e.omitidos)} sin guardar (eliminados en Argos o sin cliente en Iris)`;
    }
    return texto;
}

export const TONO_SINCRONIZACION: Record<SincronizacionArgos["estado"], Tono> = { en_curso: "info", completa: "success", con_errores: "warning" };
export const TEXTO_SINCRONIZACION: Record<SincronizacionArgos["estado"], string> = { en_curso: "En curso", completa: "Completa", con_errores: "Con errores" };

export function textoInforme(s: SincronizacionArgos, fecha: (iso: string) => string): string {
    switch (s.informeEstado) {
        case "informado":
            return s.informadoEn ? `Avance informado a Argos el ${fecha(s.informadoEn)}.` : "Avance informado a Argos.";
        case "pendiente":
            // excluirRetirados va con el informe: los dos solo con Argos ≥ 0.8.0.
            return s.excluirRetirados ?"El avance se informa a Argos en un momento." : "Argos no recibe el avance con su versión.";
        case "descartado":
            return "Argos ya tenía un informe más nuevo; este se descartó.";
        case "no_soportado":
            return "Este Argos no recibe el avance (anterior a 0.8.0).";
        case "error":
            return "No se pudo informar el avance a Argos; se reintenta solo.";
    }
}

/** El botón: «Reanudar» con una en curso o con errores, «Sincronizar de nuevo» si ya terminó, «Sincronizar» sin ninguna. */
export function textoBotonSincronizar(s: SincronizacionArgos | undefined): string {
    if (!s) return "Sincronizar";
    return s.estado === "completa" ? "Sincronizar de nuevo" : "Reanudar";
}

/** El error más reciente de una etapa en curso que sigue sola tras un corte. */
export function corteEnCurso(s: SincronizacionArgos): EtapaSincronizacion | undefined {
    if (s.estado !== "en_curso") return undefined;
    return s.etapas?.find((e) => e.estado === "en_curso" && e.error);
}

/** Cuántas cosas hay por revisar en «Qué falló» (solo con lo leído). */
export function porRevisar(f: EstadoConexionArgos["fallos"]): number {
    const pendientes = (f.pendientes ?? []).reduce((n, p) => n + p.cuantos, 0);
    return f.webhooksConError + f.webhooksRechazados + pendientes;
}

/** Huella SHA-256 en pares separados por «:» (como la muestran los navegadores). */
export function huellaLegible(hex: string): string {
    return (hex.match(/.{1,2}/g) ?? []).join(":").toUpperCase();
}

/** Resultado de «Releer empresas» (contrato 0.18.0 §2.5). */
export type RelecturaEmpresas = components["schemas"]["ResultadoEmpresas"];
export type EmpresaRetirada = components["schemas"]["EmpresaRetirada"];
export type EmpresaPorRetirar = components["schemas"]["EmpresaPorRetirar"];

/** Título (y botón) del modal que confirma el retiro: «¿Retirar 2 empresas?». */
export function tituloRetiro(n: number): string {
    return n === 1 ? "¿Retirar 1 empresa?" : `¿Retirar ${numero.format(n)} empresas?`;
}

/** El aviso del retiro pendiente de confirmar (la relectura automática nunca saca ni retira empresas). */
export function textoRetiroPendiente(n: number): string {
    return n === 1
        ? "Argos ya no trae activa 1 empresa de la conexión. Iris no la saca ni la retira sola:"
        : `Argos ya no trae activas ${numero.format(n)} empresas de la conexión. Iris no las saca ni las retira solas:`;
}

/** Los ids de un plan de retiro, como los pide `confirmar_retiro` («1,4»). */
export function idsConfirmarRetiro(plan: readonly EmpresaPorRetirar[]): string {
    return plan.map((e) => e.id).join(",");
}

/**
 * El plan nuevo que trae el 409 `plan_cambiado` de «Releer empresas» (extensión `porConfirmar` del
 * problema). Sin una lista válida devuelve `[]`: no se confirma nada que no se haya mostrado.
 */
export function planDelProblema(problema: unknown): EmpresaPorRetirar[] {
    if (typeof problema !== "object" || problema === null) return [];
    const lista = (problema as { porConfirmar?: unknown }).porConfirmar;
    if (!Array.isArray(lista)) return [];
    return lista.filter(
        (e): e is EmpresaPorRetirar =>
            typeof e === "object" && e !== null && typeof (e as EmpresaPorRetirar).id === "number" && typeof (e as EmpresaPorRetirar).nombre === "string" &&
            ((e as EmpresaPorRetirar).motivo === "inactiva_en_argos" || (e as EmpresaPorRetirar).motivo === "fuera_de_alcance"),
    );
}

/** Por qué Iris retiró una empresa, en palabras del PM. */
export const TEXTO_RETIRO: Record<EmpresaRetirada["motivo"], string> = {
    inactiva_en_argos: "Argos la desactivó",
    fuera_de_alcance: "Salió del alcance de Iris en Argos",
};

function contar(n: number, uno: string, varios: string): string | null {
    return n > 0 ? `${numero.format(n)} ${n === 1 ? uno : varios}` : null;
}

/**
 * El aviso después de «Releer empresas»: qué cambió (nuevas, actualizadas, retiradas, reactivadas,
 * demo) o que no hubo cambios. Con un Argos sin la lectura (`sinRuta`), lo dice: Iris sigue con las
 * empresas del enlace.
 */
export function avisoRelectura(r: RelecturaEmpresas): { titulo: string; descripcion: string } {
    if (r.sinRuta) {
        return { titulo: "Argos todavía no tiene la lectura de empresas", descripcion: "Iris sigue con las empresas que trajo el enlace. No cambió nada." };
    }
    const partes = [
        contar(r.nuevas?.length ?? 0, "nueva", "nuevas"),
        contar(r.actualizadas?.length ?? 0, "con datos nuevos", "con datos nuevos"),
        contar(r.retiradas?.length ?? 0, "retirada", "retiradas"),
        contar((r.fueraDeAlcance ?? []).filter((id) => !(r.retiradas ?? []).includes(id)).length, "fuera de la conexión", "fuera de la conexión"),
        contar(r.reactivadas?.length ?? 0, "reactivada", "reactivadas"),
        contar(r.demo?.length ?? 0, "marcada como demo", "marcadas como demo"),
    ].filter((p): p is string => p !== null);
    const activas = contar(r.activas?.length ?? 0, "empresa activa", "empresas activas") ?? "ninguna empresa activa";
    if (r.sinActivas) {
        return {
            titulo: "Argos no trajo empresas activas",
            descripcion: r.listaVacia ? "Argos no devolvió empresas; por seguridad Iris no cambió nada." : "Por seguridad Iris no retiró ninguna ni cambió la conexión.",
        };
    }
    if (r.paginada) {
        return { titulo: "Lectura incompleta", descripcion: `Argos mandó la lista por partes; por seguridad Iris no sacó ni retiró ninguna empresa.${partes.length > 0 ? ` ${partes.join(" · ")}.` : ""}` };
    }
    const porConfirmar = r.porConfirmar?.length ?? 0;
    if (porConfirmar > 0) {
        const resto = partes.length > 0 ? ` ${partes.join(" · ")}.` : "";
        return {
            titulo: "Confirma el retiro",
            descripcion: `${porConfirmar === 1 ? "1 empresa saldría de la conexión" : `${numero.format(porConfirmar)} empresas saldrían de la conexión`}: Iris no saca ninguna sin que lo confirmes.${resto}`,
        };
    }
    if (partes.length === 0) {
        return { titulo: "Empresas al día", descripcion: `Sin cambios: ${activas}.` };
    }
    return { titulo: "Empresas releídas", descripcion: `${partes.join(" · ")}. Quedan ${activas}.` };
}
