import { CircleAlert, CircleCheck, CircleDashed, CircleX, Info, type LucideIcon } from "lucide-react";

/**
 * Tonos semánticos de estado: la paleta viva de Argos (dic. 2026) — verde (`success`), ámbar
 * (`warning`), rojo (`error`), celeste (`info`) y gris (`neutral`: sin comprobar, no leído, en
 * pausa). La urgencia decide el color; el icono distingue y el texto siempre está. `primary` nunca
 * es un estado.
 */
export type Tono = "neutral" | "info" | "success" | "warning" | "error";

export const iconoPorTono: Record<Tono, LucideIcon> = {
    neutral: CircleDashed,
    info: Info,
    success: CircleCheck,
    warning: CircleAlert,
    error: CircleX,
};

/** Texto e icono del tono. */
export const textoPorTono: Record<Tono, string> = {
    neutral: "text-muted-foreground",
    info: "text-info",
    success: "text-success",
    warning: "text-warning",
    error: "text-error",
};

/**
 * Fondo de la insignia (píldora del rediseño): el `-fondo` del estado, sin borde. Los textos pasan
 * 4,5:1 sobre su fondo en los dos temas (`docs/ui/guia.md`, «Contraste»).
 */
export const fondoInsigniaPorTono: Record<Tono, string> = {
    neutral: "border-transparent bg-neutro-fondo text-neutro-insignia",
    info: "border-transparent bg-info-fondo text-info-insignia",
    success: "border-transparent bg-exito-fondo text-exito-insignia",
    warning: "border-transparent bg-atencion-fondo text-atencion-insignia",
    error: "border-transparent bg-peligro-fondo text-peligro-insignia",
};

/**
 * Barra de color a la izquierda del `Aviso` (Argos: «alertas con barra de color a la izquierda»):
 * una sombra interior de 4 px con el `-punto` del tono, que respeta el radio de la caja.
 */
export const barraPorTono: Record<Tono, string> = {
    neutral: "shadow-[inset_4px_0_0_var(--iris-neutro-punto)]",
    info: "shadow-[inset_4px_0_0_var(--iris-info-punto)]",
    success: "shadow-[inset_4px_0_0_var(--iris-exito-punto)]",
    warning: "shadow-[inset_4px_0_0_var(--iris-atencion-punto)]",
    error: "shadow-[inset_4px_0_0_var(--iris-peligro-punto)]",
};

/**
 * Fondo del `Aviso`: suave y SÓLIDO (10 % del tono sobre la tarjeta del tema, sin transparencia: lo
 * de atrás no se ve a través), sin borde; la barra de la izquierda pone el color.
 */
export const fondoAvisoPorTono: Record<Tono, string> = {
    neutral: "bg-elevated",
    info: "bg-[color-mix(in_oklab,var(--hx-info)_10%,var(--hx-bg))]",
    success: "bg-[color-mix(in_oklab,var(--hx-success)_10%,var(--hx-bg))]",
    warning: "bg-[color-mix(in_oklab,var(--hx-warning)_10%,var(--hx-bg))]",
    error: "bg-[color-mix(in_oklab,var(--hx-error)_10%,var(--hx-bg))]",
};

/**
 * Tono de Iris → estado de HeroUI (`Alert`, `Toast`). HeroUI no tiene «info» ni «neutral» y su
 * `accent` es el índigo de la marca (nunca un estado): los dos van a `default` con el color del tono.
 */
export const estadoHeroui = {
    neutral: "default",
    info: "default",
    success: "success",
    warning: "warning",
    error: "danger",
} as const satisfies Record<Tono, string>;

/** Tono de Iris → color de HeroUI `Chip`. */
export const colorChipHeroui = estadoHeroui;
