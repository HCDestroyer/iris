import type { Schema } from "@iris/contratos";
import { ajustesPermitidos, PERMISOS_AJUSTES } from "./ajustes/catalogo";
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
    type LucideIcon,
} from "lucide-react";

export type Permiso = Schema<"Permiso">;

/**
 * Grupos de la barra lateral (nuevo diseño del panel, nov. 2026), en este orden: la operación
 * diaria arriba (sin título visible), después Negocio y, fija al pie, «Ajustes». «Mis vistas» (las vistas
 * guardadas de la bandeja) no es un grupo del menú: la arma la barra lateral.
 */
export type GrupoMenu = "operacion" | "negocio" | "ajustes";

export const GRUPOS: readonly { id: GrupoMenu; etiqueta: string; tituloOculto?: boolean }[] = [
    { id: "operacion", etiqueta: "Operación", tituloOculto: true },
    { id: "negocio", etiqueta: "Negocio" },
    // Al pie de la isla, sin título ni acordeón: solo la entrada «Ajustes».
    { id: "ajustes", etiqueta: "Ajustes", tituloOculto: true },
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
    /** Texto corto para la barra inferior del teléfono («Órdenes»). */
    etiquetaCorta?: string;
    /**
     * Pantalla que se abre desde otra (Despacho, desde el Mapa) y se encuentra con el buscador
     * global, pero sin entrada propia en la barra lateral.
     */
    fueraDelMenu?: boolean;
    /** Otras rutas que también marcan esta entrada como la abierta (Ajustes: `/usuarios`). */
    tambienEn?: readonly string[];
    /**
     * Además de los permisos, ¿se puede abrir con el alcance del usuario? (Ajustes: si hay al menos
     * una pantalla permitida, contando las que piden todas las empresas.)
     */
    visible?: (permisos: readonly Permiso[], alcance: AlcanceMenu) => boolean;
};

/** El alcance del usuario (`GET /yo`): opera en todas las empresas o la instalación no tiene empresas. */
export type AlcanceMenu = { todasLasEmpresas: boolean; sinConector: boolean };

/** El alcance de un `GET /yo`. */
export function alcanceDe(yo: { todasLasEmpresas?: boolean | undefined; modoEmpresa?: string | undefined }): AlcanceMenu {
    return { todasLasEmpresas: yo.todasLasEmpresas === true, sinConector: yo.modoEmpresa === "sin_conector" };
}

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
    { href: "/conversaciones", grupo: "operacion", etiqueta: "Conversaciones", icono: MessagesSquare, permisos: ["conversaciones.ver"] },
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
    // «Ajustes» (antes «Usuarios» y «Administración»): una sola entrada, fija al pie de la isla. Se
    // muestra si hay al menos una pantalla del catálogo permitida (lib/ajustes/catalogo.ts);
    // Usuarios está adentro, en «Equipo y accesos», y su ruta no cambia.
    {
        href: "/administracion",
        grupo: "ajustes",
        etiqueta: "Ajustes",
        icono: Settings,
        permisos: PERMISOS_AJUSTES,
        tambienEn: ["/usuarios"],
        // Nunca «Ajustes» con la lista vacía: p. ej. con solo `sistema.ver_salud` en una empresa.
        visible: (permisos, alcance) => ajustesPermitidos({ permisos, ...alcance }).length > 0,
    },
];

/** ¿Alcanza alguno de `requeridos`? `null` = cualquiera con sesión. */
export function tieneAlguno(permisos: readonly Permiso[], requeridos: readonly Permiso[] | null): boolean {
    return requeridos === null || requeridos.some((p) => permisos.includes(p));
}

/** Entradas del menú que el usuario puede ver, en orden. */
export function menuVisible(permisos: readonly Permiso[] | null | undefined, alcance: AlcanceMenu): EntradaMenu[] {
    const propios = permisos ?? [];
    return MENU.filter((e) => tieneAlguno(propios, e.permisos) && (e.visible?.(propios, alcance) ?? true));
}

/** Entrada del menú activa para una ruta (la más específica). */
export function entradaActiva(ruta: string): EntradaMenu | undefined {
    return [...MENU]
        .sort((a, b) => b.href.length - a.href.length)
        .find((e) => (e.href === "/" ? ruta === "/" : [e.href, ...(e.tambienEn ?? [])].some((h) => ruta === h || ruta.startsWith(`${h}/`))));
}

export type GrupoVisible = { id: GrupoMenu; etiqueta: string; tituloOculto?: boolean; entradas: EntradaMenu[] };

/** Entradas visibles agrupadas para la barra lateral (los grupos sin entradas no aparecen). */
export function menuAgrupado(permisos: readonly Permiso[] | null | undefined, alcance: AlcanceMenu): GrupoVisible[] {
    const visibles = menuVisible(permisos, alcance).filter((e) => !e.fueraDelMenu);
    return GRUPOS.map((g) => ({ ...g, entradas: visibles.filter((e) => e.grupo === g.id) })).filter((g) => g.entradas.length > 0);
}

/** Accesos de la barra inferior del teléfono (más «Más», que abre el resto). */
export const BARRA_INFERIOR: readonly string[] = ["/", "/tickets", "/ordenes", "/agenda"];

/** Barra inferior y resto del menú (lo que va en «Más»), según los permisos. */
export function repartoTelefono(permisos: readonly Permiso[] | null | undefined, alcance: AlcanceMenu): { barra: EntradaMenu[]; resto: GrupoVisible[] } {
    const barra = menuVisible(permisos, alcance).filter((e) => BARRA_INFERIOR.includes(e.href));
    const resto = menuAgrupado(permisos, alcance)
        .map((g) => ({ ...g, entradas: g.entradas.filter((e) => !BARRA_INFERIOR.includes(e.href)) }))
        .filter((g) => g.entradas.length > 0);
    return { barra, resto };
}
