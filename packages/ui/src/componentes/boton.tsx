"use client";

import { Button } from "@heroui/react";
import { buttonVariants } from "@heroui/styles";
import { isValidElement, type ComponentProps, type MouseEvent, type ReactElement, type ReactNode } from "react";
import { cn } from "../utilidades";
import { Ranura } from "./ranura";

/**
 * Variantes de botón, las mismas de Argos (dic. 2026):
 *
 * - `primario`: índigo sólido. La acción principal, una sola por vista, con aire alrededor; su texto
 *   es un verbo (con la cifra si aplica: «Cobrar 3»).
 * - `fantasma`: neutro sin borde. La más usada: acciones secundarias de filas y barras, botones de
 *   solo ícono (con `aria-label` y globo), «Más», cerrar y «Volver».
 * - `contorno`: neutro con borde. La secundaria junto a la principal («Descartar», filtros,
 *   «Reintentar»).
 * - `enlace`: la acción de la esquina de un bloque («Agregar», «Ver todo») y la navegación en un texto.
 * - `peligro`: rojo sólido. Solo el botón de confirmar algo destructivo dentro de los modales de
 *   nivel 2 y 3 (`AccionMotivoModal`, `ConfirmacionModal`); nunca suelto en una barra.
 * - `contornoPeligro`: contorno y texto rojos. **Temporal**: las acciones destructivas que hoy están
 *   sueltas en una barra o una fila (colgar, descartar, quitar); en la fase 5 pasan a «Más › Cuidado»
 *   y abren su modal.
 *
 * El relleno «suave» no es de botones: queda para insignias y avisos. `secundario` es el nombre
 * viejo de `contorno` (se ve igual) y `tinta` es la acción principal de la app de campo (`/campo`).
 */
export type VarianteBoton = "primario" | "fantasma" | "contorno" | "enlace" | "peligro" | "contornoPeligro" | "tinta" | /** @deprecated usar `contorno` */ "secundario";
export type TamanoBoton = "md" | "sm" | "lg" | "icono" | "icono-sm";

/** Variante de Iris → variante de HeroUI (`Button variant`). */
const VARIANTE_HEROUI = {
    primario: "primary",
    tinta: "primary",
    secundario: "outline",
    contorno: "outline",
    fantasma: "ghost",
    peligro: "danger",
    contornoPeligro: "outline",
    enlace: "ghost",
} as const satisfies Record<VarianteBoton, string>;

/** Neutro con borde de 1 px (`contorno` y su nombre viejo `secundario`). */
const CONTORNO = "text-foreground [--button-fg:var(--hx-text)]";

/**
 * Ajustes de Iris sobre la variante de HeroUI (rediseño, nov. 2026): píldora por omisión (quien
 * necesite otra forma pasa su `rounded-*`, que gana por tailwind-merge). Medidas: 40 / 32 / 48 px.
 */
const AJUSTE_VARIANTE: Record<VarianteBoton, string> = {
    // La acción primaria de la vista: índigo lleno, sin halo.
    primario: "shadow-none",
    // Acción principal en tinta (app de campo): fondo del color del texto y texto del fondo, sin halo.
    tinta: "shadow-none hover:shadow-none [--hx-glow-brand:transparent] [--button-bg:var(--hx-text)] [--button-fg:var(--hx-bg)] [--button-bg-hover:color-mix(in_oklab,var(--hx-text)_88%,var(--hx-bg))] [--button-bg-pressed:color-mix(in_oklab,var(--hx-text)_80%,var(--hx-bg))]",
    secundario: CONTORNO,
    contorno: CONTORNO,
    // Neutro: el texto del tema, no el índigo.
    fantasma: "text-foreground [--button-fg:var(--hx-text)]",
    // Confirmar lo destructivo: rojo sólido (blanco sobre #B91C1C: 6,47:1; oscuro, #121828 sobre #F87171: 6,40:1).
    peligro: "shadow-none",
    // Temporal (fase 5 → «Más › Cuidado»): borde y texto en tono de error, como antes de dic. 2026.
    contornoPeligro: "border-error/60 text-error [--button-fg:var(--hx-error)] [--button-bg-hover:color-mix(in_oklab,var(--hx-error)_10%,transparent)]",
    enlace: "h-auto bg-transparent p-0 text-primary underline-offset-4 [--button-fg:var(--hx-primary)] [--button-bg-hover:transparent] hover:underline active:scale-100",
};

const AJUSTE_TAMANO: Record<TamanoBoton, string> = {
    md: "h-10 px-4 text-sm md:h-10",
    sm: "h-8 px-3 text-sm md:h-8",
    lg: "h-12 px-5 text-base md:h-12",
    icono: "size-10 p-0 md:size-10",
    "icono-sm": "size-8 p-0 md:size-8",
};

export type OpcionesBoton = { variante?: VarianteBoton | null | undefined; tamano?: TamanoBoton | null | undefined };

function opcionesHeroui({ variante, tamano }: OpcionesBoton) {
    const v = variante ?? "primario";
    const t = tamano ?? "md";
    return {
        v,
        t,
        variant: VARIANTE_HEROUI[v],
        size: t === "sm" || t === "icono-sm" ? ("sm" as const) : t === "lg" ? ("lg" as const) : ("md" as const),
        isIconOnly: t === "icono" || t === "icono-sm",
    };
}

/** Ajustes de Iris que van encima de las clases de HeroUI: píldora, íconos de 16 px y medidas. */
function ajustesHorus(v: VarianteBoton, t: TamanoBoton): string {
    return cn("rounded-full [&_svg]:size-4", AJUSTE_TAMANO[t], AJUSTE_VARIANTE[v]);
}

/**
 * Clases del botón (HeroUI `buttonVariants` + ajustes de Horus) para lo que no es un `Boton`: un
 * `<label>` (p. ej. `Camara`) o un `<a>` con `asChild`.
 */
export function variantesBoton(opciones: OpcionesBoton = {}): string {
    const { v, t, variant, size, isIconOnly } = opcionesHeroui(opciones);
    return cn(buttonVariants({ variant, size, isIconOnly }), ajustesHorus(v, t));
}

export type PropsBoton = ComponentProps<"button"> &
    OpcionesBoton & {
        /** Renderiza el hijo (p. ej. un `<Link>`) con el estilo del botón. */
        asChild?: boolean;
    };

/*
 * Atributos que el `Button` de React Aria no deja pasar (filtra lo que no conoce): van directo al
 * `<button>` por `render`. `title` (globo del navegador), `role`, `tabIndex`, `aria-invalid`,
 * `aria-keyshortcuts` y el arrastre nativo (`draggable`, `onDrag*`, `onDrop`), que usa el
 * calendario de despacho; React Aria no impide el arrastre de un elemento `draggable`.
 */
const DIRECTO = /^(title|role|tabIndex|draggable|onDrag[A-Za-z]*|onDrop|aria-(invalid|keyshortcuts|busy|checked|selected|owns|live|atomic|errormessage|roledescription|hidden))$/;

/**
 * Botón de Iris: el `Button` de HeroUI (React Aria) con las variantes de Iris. `disabled`,
 * `onClick`, `type="submit"`, `title` y los `data-*` funcionan como en un `<button>`; React Aria
 * agrega el estado de presión, el foco visible (`data-focus-visible`) y el teclado. Como todo
 * `Button` de React Aria, el clic no sigue subiendo a los padres. Dentro de un disparador de
 * React Aria (menú, popover, tooltip) se conecta solo. Los botones solo-icono llevan `aria-label`
 * (y `title` como tooltip). Con `asChild`, el hijo (un enlace) toma el estilo.
 */
export function Boton({ className, variante, tamano, asChild = false, type, disabled, onClick, children, ...props }: PropsBoton) {
    const { v, t, variant, size, isIconOnly } = opcionesHeroui({ variante, tamano });
    if (asChild) {
        const { ref, ...resto } = props;
        return (
            <Ranura
                data-slot="boton"
                className={cn(variantesBoton({ variante, tamano }), className)}
                {...(onClick ? { onClick: onClick as ComponentProps<typeof Ranura>["onClick"] } : {})}
                {...resto}
                ref={ref as ComponentProps<typeof Ranura>["ref"]}
            >
                {children}
            </Ranura>
        );
    }
    const directos: Record<string, unknown> = {};
    const paraAria: Record<string, unknown> = {};
    for (const [clave, valor] of Object.entries(props)) {
        if (DIRECTO.test(clave)) directos[clave] = valor;
        else paraAria[clave] = valor;
    }
    return (
        <Button
            data-slot="boton"
            variant={variant}
            size={size}
            isIconOnly={isIconOnly}
            className={cn(ajustesHorus(v, t), className)}
            type={type ?? "button"}
            isDisabled={disabled ?? false}
            {...(onClick ? { onClick: onClick as (evento: MouseEvent<Element>) => void } : {})}
            {...(paraAria as ComponentProps<typeof Button>)}
            render={(dom) => <button {...(dom as ComponentProps<"button">)} {...directos} />}
        >
            {children as ReactNode}
        </Button>
    );
}

/**
 * ¿El elemento es un `Boton` de React Aria? Esos se conectan solos con los disparadores (menú,
 * popover, globo); el resto (enlaces, `asChild`) se envuelve con `Pressable` o `Focusable`.
 */
export function esBotonAria(elemento: ReactElement): boolean {
    if (!isValidElement<PropsBoton>(elemento) || elemento.props.asChild) return false;
    // Los envoltorios de `Boton` (p. ej. `BotonFlotante`) se marcan con `esBotonAria`.
    return elemento.type === Boton || (elemento.type as { esBotonAria?: boolean }).esBotonAria === true;
}
