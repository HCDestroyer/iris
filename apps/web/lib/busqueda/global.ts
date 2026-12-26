import type { Schema } from "@iris/contratos";
import { coincideBusqueda } from "@iris/ui";
import { CircleUserRound, ClipboardList, Handshake, LifeBuoy, UserRound, type LucideIcon } from "lucide-react";
import { ajustesPermitidos, tituloGrupo, type ContextoAjustes } from "../ajustes/catalogo";
import { menuVisible, tieneAlguno, type AlcanceMenu, type Permiso } from "../menu";
import { contactoConServidor } from "../directorio/directorio";

/*
 * Buscador global (Ctrl/⌘ + K): pantallas (filtradas por permiso, en el navegador) y registros
 * con los listados de siempre (`q` + `limit`): tickets, órdenes, prospectos y clientes de Argos.
 * Sin endpoints nuevos.
 */

export type ResultadoBusqueda = {
    id: string;
    etiqueta: string;
    detalle?: string;
    icono?: LucideIcon;
    href: string;
    /** Otras palabras con que se encuentra (las de Ajustes, del catálogo). */
    palabras?: readonly string[];
};

export type Fuente = "tickets" | "ordenes" | "prospectos" | "clientes";

/** Por fuente: título, permisos (basta uno) y letras mínimas para preguntar a la API. */
export const FUENTES: readonly { id: Fuente; titulo: string; permisos: readonly Permiso[]; minimo: number }[] = [
    { id: "tickets", titulo: "Tickets", permisos: ["tickets.ver"], minimo: 2 },
    { id: "ordenes", titulo: "Órdenes", permisos: ["ordenes.ver", "ordenes.ver_propias"], minimo: 2 },
    { id: "prospectos", titulo: "Prospectos", permisos: ["prospectos.ver"], minimo: 2 },
    // Argos busca desde 2 letras; con 3 se evitan búsquedas inútiles contra Argos en cada tecla.
    { id: "clientes", titulo: "Clientes", permisos: ["clientes.ver"], minimo: 3 },
];

export const LIMITE_POR_FUENTE = 5;

/** Sin tildes ni mayúsculas, para comparar lo escrito con los nombres de las pantallas. */
export function normalizar(texto: string): string {
    return texto.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

/**
 * Pantallas que el usuario puede abrir: el menú, las de Ajustes (del mismo catálogo que la lista de
 * Ajustes, con su grupo y sus palabras clave) y su perfil.
 */
export function pantallasVisibles(permisos: readonly Permiso[], alcance: Omit<ContextoAjustes, "permisos"> & Pick<AlcanceMenu, "directorio">): ResultadoBusqueda[] {
    const menu = menuVisible(permisos, alcance).map((e) => ({ id: `pantalla:${e.href}`, etiqueta: e.etiqueta, icono: e.icono, href: e.href }));
    const ajustes = ajustesPermitidos({ ...alcance, permisos }).map((p) => ({
        id: `pantalla:${p.href}`,
        etiqueta: p.titulo,
        detalle: `Ajustes › ${tituloGrupo(p.grupo)}`,
        icono: p.icono,
        href: p.href,
        palabras: p.palabras,
    }));
    return [...menu, ...ajustes, { id: "pantalla:/cuenta", etiqueta: "Mi perfil", icono: CircleUserRound, href: "/cuenta" }];
}

/** Pantallas cuyo nombre (o sección) contiene lo escrito; sin texto, todas. */
export function filtrarPantallas(pantallas: readonly ResultadoBusqueda[], texto: string): ResultadoBusqueda[] {
    if (!normalizar(texto)) return [...pantallas];
    return pantallas.filter((p) => coincideBusqueda([p.etiqueta, p.detalle, ...(p.palabras ?? [])], texto));
}

/** Fuentes que se consultan con este texto y estos permisos. */
export function fuentesActivas(permisos: readonly Permiso[], texto: string): Fuente[] {
    const largo = texto.trim().length;
    return FUENTES.filter((f) => tieneAlguno(permisos, f.permisos) && largo >= f.minimo).map((f) => f.id);
}

export const resultadoTicket = (t: Schema<"Ticket">): ResultadoBusqueda => ({
    id: `ticket:${t.id}`,
    etiqueta: `${t.numero} · ${t.asunto}`,
    ...(contactoConServidor(t) ? { detalle: contactoConServidor(t) ?? "" } : {}),
    icono: LifeBuoy,
    href: `/tickets/${t.id}`,
});

export const resultadoOrden = (o: Schema<"Orden">): ResultadoBusqueda => ({
    id: `orden:${o.id}`,
    etiqueta: o.numero,
    ...(o.direccion ? { detalle: o.direccion } : {}),
    icono: ClipboardList,
    href: `/ordenes/${o.id}`,
});

export const resultadoProspecto = (p: Schema<"Prospecto">): ResultadoBusqueda => ({
    id: `prospecto:${p.id}`,
    etiqueta: `${p.numero} · ${p.nombre}`,
    ...(p.direccion ? { detalle: p.direccion } : {}),
    icono: Handshake,
    href: `/comercial/${p.id}`,
});

/** Un cliente lleva a sus tickets (la bandeja filtrada por cliente). */
export const resultadoCliente = (c: Schema<"ClienteResumen">): ResultadoBusqueda => ({
    id: `cliente:${c.id}`,
    etiqueta: c.nombre,
    detalle: [c.codigo, c.direccion].filter(Boolean).join(" · "),
    icono: UserRound,
    // Solo el id: la bandeja lee el nombre de la API (un nombre en la URL se podría falsificar).
    href: `/tickets?clienteId=${c.id}`,
});
