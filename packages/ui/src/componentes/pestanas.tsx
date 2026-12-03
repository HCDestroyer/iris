"use client";

import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { PestanasSegmentadas } from "./pestanas-segmentadas";

export type Pestana<I extends string = string> = {
    id: I;
    /** Texto visible de la pestaña (y su nombre accesible). */
    etiqueta: string;
    icono?: LucideIcon;
    /** Contenido del panel. Si la pestaña navega (`href`), puede omitirse. */
    contenido?: ReactNode;
    /** Pestaña que cambia la URL (p. ej. `/tickets/42/historial`): las fichas con pestañas de la fase 3. */
    href?: string;
    deshabilitada?: boolean;
    /** Número junto a la etiqueta (p. ej. órdenes abiertas). */
    contador?: number;
};

export type PropsPestanas<I extends string = string> = {
    /** Nombre accesible de la lista de pestañas («Secciones del ticket»). */
    etiqueta: string;
    pestanas: readonly Pestana<I>[];
    /** Pestaña elegida (controlada). Sin ella, empieza en `inicial` o en la primera. */
    seleccionada?: I;
    inicial?: I;
    alCambiar?: (id: I) => void;
    className?: string;
};

/**
 * Pestañas: desde dic. 2026 hay **un solo estilo** (Argos: barra gris y la activa en blanco), el de
 * `PestanasSegmentadas`. `Pestanas` queda como el mismo componente con su nombre de siempre
 * (HeroUI `Tabs`, React Aria: flechas, Inicio/Fin y en el teléfono la tira se desliza de lado).
 * Para avanzar por pasos no se usan pestañas: `Pasos`.
 */
export function Pestanas<I extends string = string>(props: PropsPestanas<I>) {
    return <PestanasSegmentadas<I> {...props} />;
}
