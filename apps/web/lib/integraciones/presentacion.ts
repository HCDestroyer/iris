import type { Schema } from "@iris/contratos";
import { CircleAlert, CircleCheck, CircleDashed, SearchX, ShieldAlert, Unplug, type LucideIcon } from "lucide-react";
import { z } from "zod";

export type Conector = Schema<"Conector">;
export type Sistema = Conector["sistema"];
export type Previsualizacion = Schema<"Previsualizacion">;

export const SISTEMAS: Record<Sistema, string> = { argosisp: "Argos", horus: "Horus Flow" };

/**
 * Qué pasa con el acceso del conector reemplazado (`conexion.go`, «revocarAnterior»): con Argos
 * (confirma la reconexión) su token sigue valiendo hasta que Argos use el nuevo, o 24 h, salvo que
 * se pida cortarlo ya; con Horus se revoca en el mismo paso.
 */
export function textoAccesoAnterior(sistema: Sistema, revocarAnterior: boolean): string {
    if (revocarAnterior || sistema !== "argosisp") return "Su token se revoca en el mismo paso: deja de valer ya.";
    return "Su acceso a Iris sigue hasta que Argos use el nuevo (24 h como máximo).";
}

/** El conector activo del mismo sistema que se apagaría al activar `c` (a lo más uno por sistema). */
export function activoQueReemplaza(c: Pick<Conector, "id" | "sistema">, todos: readonly Conector[]): Conector | undefined {
    return todos.find((x) => x.sistema === c.sistema && x.estado === "activo" && x.id !== c.id);
}

/** Por qué no se permite un origen (`Previsualizacion.motivo`). */
export function textoMotivoOrigen(motivo: string | null): string {
    switch (motivo) {
        case "origenes_no_configurados":
            return "Iris no tiene configurados los orígenes permitidos para este sistema (IRIS_ARGOS_ORIGENES / IRIS_HORUS_ORIGENES). Pide al equipo técnico que agregue este origen.";
        case "origen_no_permitido":
            return "Este origen no está en la lista de orígenes permitidos ni es el del conector activo. No conectes con un enlace que no esperabas.";
        default:
            return motivo ? `No se permite este origen (${motivo}).` : "No se permite este origen.";
    }
}

/** El enlace parece de conexión (`https://<sistema>/conectar#<código>`); la API valida el resto. */
export function enlaceValido(enlace: string): boolean {
    try {
        const u = new URL(enlace.trim());
        return (u.protocol === "https:" || u.protocol === "http:") && u.hash.length > 1;
    } catch {
        return false;
    }
}

export type AutorizacionCompletada = Schema<"AutorizacionCompletada">;

/**
 * Dirección del panel de Argos para «Conectar con Argos»: http(s) con host, sin usuario, consulta
 * ni fragmento. Devuelve el origen (`https://host[:puerto]`, como lo normaliza la API) o `null`.
 */
export function origenPanel(crudo: string): string | null {
    let u: URL;
    try {
        u = new URL(crudo.trim());
    } catch {
        return null;
    }
    if ((u.protocol !== "https:" && u.protocol !== "http:") || !u.hostname || u.username || u.password || u.search || u.hash) {
        return null;
    }
    return u.origin;
}

/** Lo que trae el fragmento de `/administracion/integraciones/argos/vuelta` (contrato 0.4.0 §1.4). */
export type Vuelta = { state: string; codigo: string; api: string } | { state: string; error: string };

/** Lee el fragmento de la vuelta; `null` si no trae un `state` con `codigo` y `api`, o con `error`. */
export function leerVuelta(hash: string): Vuelta | null {
    const p = new URLSearchParams(hash.startsWith("#") ? hash.slice(1) : hash);
    const state = p.get("state")?.trim() ?? "";
    if (!state || state.length > 200) return null;
    const error = p.get("error")?.trim();
    if (error) return { state, error: error.slice(0, 100) };
    const codigo = p.get("codigo")?.trim() ?? "";
    const api = p.get("api")?.trim() ?? "";
    if (!codigo || !api || codigo.length > 200 || api.length > 500) return null;
    return { state, codigo, api };
}

/** Título y texto de un error de «completar» (por código del problem+json). */
export function mensajeVuelta(codigo: string | undefined, estado: number): { titulo: string; texto: string } {
    switch (codigo) {
        case "rechazado":
            return { titulo: "Rechazaste la conexión en Argos", texto: "No se conectó nada. Si fue un error, vuelve a intentarlo y pulsa «Aprobar» en Argos." };
        case "state_vencido":
            return { titulo: "La autorización venció", texto: "Pasaron más de 10 minutos desde que pulsaste «Conectar con Argos». Vuelve a intentarlo." };
        case "state_invalido":
            return {
                titulo: "Esta vuelta de Argos no es válida",
                texto: "Ya se usó, no la inició esta sesión o no la inició Iris. Si tú pulsaste «Conectar con Argos», vuelve a intentarlo desde aquí.",
            };
        case "origen_no_permitido":
            return {
                titulo: "La API de Argos no está permitida",
                texto: "La dirección de la API que mandó Argos no está en IRIS_ARGOS_ORIGENES. Pide al equipo técnico que la agregue y vuelve a intentarlo.",
            };
        case "origenes_no_configurados":
            return { titulo: "Faltan los orígenes de Argos", texto: "Iris no tiene configurado IRIS_ARGOS_ORIGENES. Pide al equipo técnico que agregue la API de Argos." };
        case "codigo_invalido":
            return { titulo: "Argos no aceptó el código", texto: "El código venció, ya se usó o no corresponde a esta autorización. Vuelve a intentarlo." };
        case "idempotencia_en_proceso":
            return { titulo: "Iris sigue completando la conexión", texto: "Otra pestaña o un envío anterior aún está conectando con Argos. Espera un momento y reintenta." };
        case "argos_no_disponible":
            return { titulo: "Argos no responde", texto: "No se pudo completar el canje con Argos. Vuelve a intentarlo en unos minutos." };
        default:
            if (estado === 0) return { titulo: "Sin conexión con Iris", texto: "No se pudo enviar la respuesta de Argos. Revisa tu conexión y reintenta." };
            return { titulo: "No se pudo conectar con Argos", texto: "Vuelve a intentarlo. Si se repite, revisa la configuración del conector." };
    }
}

/** Alcance que informó el canje (`alcanceGlobal`). */
export function textoAlcance(alcanceGlobal: boolean | undefined): string {
    if (alcanceGlobal === true) return "Todas las empresas, también las que se creen después en Argos";
    if (alcanceGlobal === false) return "Solo las empresas de la lista";
    return "Argos no lo informó";
}

/**
 * Panel del conector para mostrar: el que informó el canje o el configurado. `null` si solo se
 * conoce la API (conectores anteriores a Argos 0.4.0).
 */
export function panelDe(c: Pick<Conector, "panelUrl" | "urlPublica" | "apiUrl">): string | null {
    if (c.panelUrl) return c.panelUrl;
    return c.urlPublica && c.urlPublica !== c.apiUrl ? c.urlPublica : null;
}

/** Clave de sessionStorage con el último panel usado en «Conectar con Argos» (para «Reintentar»). */
export const CLAVE_PANEL_ARGOS = "iris.integraciones.panel-argos";

/** Formulario «Conectar con Argos»: espejo de `EntradaAutorizar` (la API normaliza al origen). */
export const esquemaPanelArgos = z.object({
    panelUrl: z
        .string()
        .trim()
        .min(1, "Escribe la dirección del panel de Argos")
        .max(500, "La dirección es demasiado larga")
        .refine((v) => origenPanel(v) !== null, "Debe ser la dirección del panel: https://argos.tu-isp.com"),
});
export type DatosPanelArgos = z.infer<typeof esquemaPanelArgos>;

/**
 * El panel escrito no es el de ningún conector de Argos conocido (hay al menos uno): el panel pide
 * confirmación antes de mandar al administrador allá. Sin conectores no hay con qué comparar.
 */
export function panelDesconocido(origen: string, conocidos: readonly string[]): boolean {
    return conocidos.length > 0 && !conocidos.includes(origen);
}

/** Paneles de los conectores de Argos (sin repetir), para comparar con el que se escribe. */
export function panelesDeArgos(conectores: readonly Conector[]): string[] {
    const paneles = conectores.filter((c) => c.sistema === "argosisp").map((c) => panelDe(c));
    return [...new Set(paneles.filter((p): p is string => p !== null))];
}

/** Cuerpo de activar o desactivar un conector. `revocarAnterior` solo va al activar con reemplazo marcado. */
export function cuerpoCambioConector(
    accion: "activar" | "desactivar",
    version: number,
    d: { motivo: string; revocarAnterior: boolean },
): Schema<"EntradaActivarConector"> {
    return { version, ...(d.motivo ? { motivo: d.motivo } : {}), ...(accion === "activar" && d.revocarAnterior ? { revocarAnterior: true } : {}) };
}

/** Resultado de la última lectura de la versión del otro sistema (`versionEstado`). */
export type EstadoVersion = NonNullable<Conector["versionEstado"]>;

/** Cómo se muestra el resultado: tono, icono y texto juntos (§10); `ayuda` si el servidor no trae detalle. */
export type PresentacionVersion = { tono: "neutral" | "success" | "warning" | "error"; icono: LucideIcon; texto: string; ayuda: string };

const PRESENTACION_VERSION: Record<EstadoVersion, PresentacionVersion> = {
    ok: { tono: "success", icono: CircleCheck, texto: "Responde bien", ayuda: "Iris leyó la versión de Argos sin problemas." },
    ruta_no_existe: {
        tono: "warning",
        icono: SearchX,
        texto: "La ruta de la versión no existe",
        ayuda: "Argos no conoce la ruta de la versión: es un Argos anterior a 1.6.0 o la dirección apunta al panel y no a la API.",
    },
    sin_permiso: { tono: "error", icono: ShieldAlert, texto: "Sin permiso", ayuda: "Argos rechazó el acceso de Iris. Revisa la conexión en Argos o vuelve a conectar." },
    no_responde: { tono: "error", icono: Unplug, texto: "No responde", ayuda: "Iris no pudo hablar con Argos: revisa la dirección de la API y que Argos esté en línea." },
    error: { tono: "error", icono: CircleAlert, texto: "Error al leer la versión", ayuda: "Argos respondió algo que Iris no esperaba." },
};

const SIN_REVISAR: PresentacionVersion = { tono: "neutral", icono: CircleDashed, texto: "Sin revisar", ayuda: "Iris todavía no leyó la versión de este conector." };

/** Presentación de `versionEstado`; sin estado (nunca se revisó), «Sin revisar». */
export function presentacionVersion(estado: Conector["versionEstado"]): PresentacionVersion {
    return (estado ? PRESENTACION_VERSION[estado] : undefined) ?? SIN_REVISAR;
}

/** El conector de Argos que se diagnostica: el activo o, si no hay, el más reciente. */
export function conectorArgos(conectores: readonly Conector[]): Conector | undefined {
    const argos = conectores.filter((c) => c.sistema === "argosisp");
    return argos.find((c) => c.estado === "activo") ?? argos.at(-1);
}

/** Estado de un conector en Integraciones (decisión del PM, como Argos): Probada, Falla, Sin probar o Apagada. */
export type EstadoConector = "probada" | "falla" | "sin_probar" | "apagada";

export const PRESENTACION_CONECTOR: Record<EstadoConector, { tono: "neutral" | "success" | "warning" | "error"; icono: LucideIcon; texto: string }> = {
    probada: { tono: "success", icono: CircleCheck, texto: "Probada" },
    falla: { tono: "error", icono: CircleAlert, texto: "Falla" },
    sin_probar: { tono: "warning", icono: CircleDashed, texto: "Sin probar" },
    apagada: { tono: "neutral", icono: Unplug, texto: "Apagada" },
};

/**
 * Apagada si el conector está apagado; activo: Probada si la última lectura del otro sistema salió
 * bien (o, sin lectura, si ya llegó algún aviso suyo, como con Horus), Falla si salió mal y Sin
 * probar si todavía no hay ni lectura ni aviso.
 */
export function estadoConector(c: Pick<Conector, "estado" | "versionEstado" | "ultimoWebhookEn">): EstadoConector {
    if (c.estado !== "activo") return "apagada";
    if (c.versionEstado === "ok") return "probada";
    if (c.versionEstado) return "falla";
    return c.ultimoWebhookEn ? "probada" : "sin_probar";
}

/** Los sistemas sin un conector activo (Iris trabaja con sus datos para lo de ese sistema). */
export function sistemasSinConectar(conectores: readonly Pick<Conector, "sistema" | "estado">[]): Sistema[] {
    return (["argosisp", "horus"] as const).filter((s) => !conectores.some((c) => c.sistema === s && c.estado === "activo"));
}

/** Ancla del diagnóstico del conector de Argos en `/administracion/integraciones`. */
export const ANCLA_DIAGNOSTICO_ARGOS = "diagnostico-argos";
/** Adónde lleva «Ver el conector de Argos» desde técnicos y bodegas. */
export const RUTA_DIAGNOSTICO_ARGOS = `/administracion/integraciones#${ANCLA_DIAGNOSTICO_ARGOS}`;
