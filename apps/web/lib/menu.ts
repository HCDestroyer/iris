import type { Schema } from "@iris/contratos";
import { PERMISO_CONFIGURAR_ASISTENTE } from "./asistente/permisos";
import {
    CalendarDays,
    ChartColumn,
    ClipboardList,
    HardHat,
    Handshake,
    LayoutDashboard,
    LifeBuoy,
    Map as IconoMapa,
    MessageCircle,
    MessageSquareHeart,
    MessagesSquare,
    Route,
    Settings,
    Users,
    type LucideIcon,
} from "lucide-react";

export type Permiso = Schema<"Permiso">;

/**
 * Grupos de la barra lateral (nuevo diseño del panel, nov. 2026), en este orden: la operación
 * diaria arriba (sin título visible), después Negocio y Administración. «Mis vistas» (las vistas
 * guardadas de la bandeja) no es un grupo del menú: la arma la barra lateral.
 */
export type GrupoMenu = "operacion" | "negocio" | "administracion";

export const GRUPOS: readonly { id: GrupoMenu; etiqueta: string; tituloOculto?: boolean }[] = [
    { id: "operacion", etiqueta: "Operación", tituloOculto: true },
    { id: "negocio", etiqueta: "Negocio" },
    { id: "administracion", etiqueta: "Administración" },
];

export type EntradaMenu = {
    href: string;
    grupo: GrupoMenu;
    etiqueta: string;
    icono: LucideIcon;
    /**
     * Basta uno de estos permisos (nombres exactos del enum `Permiso` del OpenAPI) para ver la
     * entrada. `null`: la ven todos los usuarios con sesión.
     */
    permisos: readonly Permiso[] | null;
    /** Aún sin pantalla: muestra «Próximamente». */
    proximamente?: boolean;
    /** Texto corto para la isla del teléfono y el menú compacto («Órdenes», «Bandeja»). */
    etiquetaCorta?: string;
    /**
     * Pantalla que se abre desde otra (Despacho, desde el Mapa) y se encuentra con el buscador
     * global, pero sin entrada propia en la barra lateral.
     */
    fueraDelMenu?: boolean;
};

/*
 * `despacho.ver` todavía no existe en el enum `Permiso` (pedido a I2 en
 * .claude/integration/i3.md). Despacho usa mientras tanto `agenda.ver`, el permiso real más
 * cercano (calendario y mover citas; el mapa en vivo pide además `campo.ver_posiciones`). Esta
 * aserción de tipos falla en `pnpm typecheck` en cuanto el permiso exista en el contrato, para
 * pasar al permiso real en la misma PR que regenera packages/contratos.
 */
type AunNoExiste<P extends string> = P extends Permiso ? false : true;
export const permisosPendientes = {
    "despacho.ver": true satisfies AunNoExiste<"despacho.ver">,
} as const;

export const MENU: readonly EntradaMenu[] = [
    { href: "/", grupo: "operacion", etiqueta: "Inicio", icono: LayoutDashboard, permisos: null },
    { href: "/tickets", grupo: "operacion", etiqueta: "Tickets", icono: LifeBuoy, permisos: ["tickets.ver"] },
    { href: "/conversaciones", grupo: "operacion", etiqueta: "Conversaciones", etiquetaCorta: "Bandeja", icono: MessagesSquare, permisos: ["conversaciones.ver"] },
    // Chat interno del equipo (burbuja redonda: no se confunde con la bandeja de clientes).
    { href: "/equipo", grupo: "operacion", etiqueta: "Equipo", icono: MessageCircle, permisos: ["chat.ver"] },
    {
        href: "/ordenes",
        grupo: "operacion",
        etiqueta: "Órdenes y tareas",
        etiquetaCorta: "Órdenes",
        icono: ClipboardList,
        permisos: ["ordenes.ver", "ordenes.ver_propias"],
    },
    { href: "/agenda", grupo: "operacion", etiqueta: "Agenda", icono: CalendarDays, permisos: ["agenda.ver"] },
    // Mapa: técnicos en vivo (campo.ver_posiciones) y órdenes del día (agenda.ver).
    { href: "/mapa", grupo: "operacion", etiqueta: "Mapa", icono: IconoMapa, permisos: ["agenda.ver", "campo.ver_posiciones"] },
    {
        href: "/tecnicos",
        grupo: "operacion",
        etiqueta: "Técnicos",
        icono: HardHat,
        // Quien administra fichas (alta, edición, estado, turnos o ausencias); ver la agenda no basta.
        permisos: [
            "agenda.crear_tecnico",
            "agenda.editar_tecnico",
            "agenda.activar_tecnico",
            "agenda.desactivar_tecnico",
            "agenda.fijar_turnos",
            "agenda.registrar_ausencia",
            "agenda.anular_ausencia",
        ],
    },
    { href: "/despacho", grupo: "operacion", etiqueta: "Despacho", icono: Route, permisos: ["agenda.ver"], fueraDelMenu: true },
    { href: "/comercial", grupo: "negocio", etiqueta: "Comercial", icono: Handshake, permisos: ["prospectos.ver"] },
    { href: "/encuestas", grupo: "negocio", etiqueta: "Encuestas", icono: MessageSquareHeart, permisos: ["encuestas.ver"] },
    { href: "/reportes", grupo: "negocio", etiqueta: "Reportes", icono: ChartColumn, permisos: ["reportes.ver"] },
    { href: "/usuarios", grupo: "administracion", etiqueta: "Usuarios", icono: Users, permisos: ["usuarios.ver"] },
    {
        href: "/administracion",
        grupo: "administracion",
        etiqueta: "Administración",
        icono: Settings,
        permisos: [
            "buzones.ver",
            "plantillas.ver",
            "plantillas_whatsapp.ver",
            "integraciones.ver",
            "tokens.ver",
            "roles.ver",
            "permisos.ver",
            "accesos.ver",
            "campo.ver_actividad",
            "agenda.crear_cuadrilla",
            "agenda.editar_cuadrilla",
            "agenda.activar_cuadrilla",
            "agenda.desactivar_cuadrilla",
            "agenda.crear_zona",
            "agenda.editar_zona",
            "agenda.activar_zona",
            "agenda.desactivar_zona",
            "conversaciones.configurar",
            "canales.configurar",
            "manuales.ver",
            "apariencia.ver",
            // El admin de una empresa con solo `servidor_ia.ver_uso` llega por aquí a su tablero de uso.
            "servidor_ia.ver",
            "servidor_ia.ver_uso",
            "centralita.configurar",
            "centralita.asignar_extension",
            PERMISO_CONFIGURAR_ASISTENTE,
            // Salud del sistema y almacenamiento (solo admin por defecto).
            "sistema.ver_salud",
            "sistema.ver_almacenamiento",
        ],
    },
];

/** ¿Alcanza alguno de `requeridos`? `null` = cualquiera con sesión. */
export function tieneAlguno(permisos: readonly Permiso[], requeridos: readonly Permiso[] | null): boolean {
    return requeridos === null || requeridos.some((p) => permisos.includes(p));
}

/** Entradas del menú que el usuario puede ver, en orden. */
export function menuVisible(permisos: readonly Permiso[] | null | undefined): EntradaMenu[] {
    const propios = permisos ?? [];
    return MENU.filter((e) => tieneAlguno(propios, e.permisos));
}

/** Entrada del menú activa para una ruta (la más específica). */
export function entradaActiva(ruta: string): EntradaMenu | undefined {
    return [...MENU]
        .sort((a, b) => b.href.length - a.href.length)
        .find((e) => (e.href === "/" ? ruta === "/" : ruta === e.href || ruta.startsWith(`${e.href}/`)));
}

export type GrupoVisible = { id: GrupoMenu; etiqueta: string; tituloOculto?: boolean; entradas: EntradaMenu[] };

/** Entradas visibles agrupadas para la barra lateral (los grupos sin entradas no aparecen). */
export function menuAgrupado(permisos: readonly Permiso[] | null | undefined): GrupoVisible[] {
    const visibles = menuVisible(permisos).filter((e) => !e.fueraDelMenu);
    return GRUPOS.map((g) => ({ ...g, entradas: visibles.filter((e) => e.grupo === g.id) })).filter((g) => g.entradas.length > 0);
}

/**
 * Perfil de trabajo de la persona, sacado de sus permisos (no del nombre del rol: un rol propio con
 * los mismos permisos se ve igual). Decide los dos accesos de la isla del teléfono.
 *
 * - `supervision` (supervisor, admin): atiende tickets y asigna órdenes.
 * - `soporte` (soporte): atiende tickets. `atencion` (agente): responde conversaciones sin tickets.
 * - `campo` (despacho, técnico): asigna o trabaja órdenes.
 * - `ventas` (ventas): seguimiento comercial.
 * - `consulta` (lectura, caja y el resto): nada de lo anterior.
 */
export type PerfilIsla = "supervision" | "soporte" | "atencion" | "campo" | "ventas" | "consulta";

export function perfilIsla(permisos: readonly Permiso[] | null | undefined): PerfilIsla {
    const p = permisos ?? [];
    const tickets = p.includes("tickets.responder");
    const asignaOrdenes = p.includes("ordenes.asignar");
    if (tickets && asignaOrdenes) return "supervision";
    if (tickets) return "soporte";
    if (asignaOrdenes || p.includes("ordenes.registrar")) return "campo";
    if (p.includes("prospectos.crear")) return "ventas";
    if (p.includes("conversaciones.responder")) return "atencion";
    return "consulta";
}

/** Los dos accesos de cada perfil (decisión del PM, dic. 2026). */
export const ACCESOS_POR_PERFIL: Readonly<Record<PerfilIsla, readonly string[]>> = {
    supervision: ["/tickets", "/ordenes"],
    soporte: ["/tickets", "/conversaciones"],
    atencion: ["/tickets", "/conversaciones"],
    campo: ["/ordenes", "/agenda"],
    ventas: ["/comercial", "/agenda"],
    consulta: [],
};

/** Si uno de los dos no se puede ver, se completa con el primero visible de esta lista. */
const RELLENO_ISLA: readonly string[] = ["/tickets", "/ordenes", "/conversaciones", "/agenda", "/comercial", "/mapa"];

/**
 * Los dos accesos de la isla del teléfono (`Inicio · acceso 1 · acceso 2 · Avisos · Más`), según el
 * perfil y lo que se puede ver. Nunca repite uno ni pone uno sin permiso; con menos de dos visibles,
 * van los que haya.
 */
export function accesosIsla(permisos: readonly Permiso[] | null | undefined): EntradaMenu[] {
    const visibles = menuVisible(permisos).filter((e) => !e.fueraDelMenu);
    const elegidos: EntradaMenu[] = [];
    for (const href of [...ACCESOS_POR_PERFIL[perfilIsla(permisos)], ...RELLENO_ISLA]) {
        if (elegidos.length === 2) break;
        const entrada = visibles.find((e) => e.href === href);
        if (entrada && !elegidos.includes(entrada)) elegidos.push(entrada);
    }
    return elegidos;
}
