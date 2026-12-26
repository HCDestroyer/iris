"use client";

import { useRef, type ComponentProps, type ReactNode } from "react";
import { cn } from "../utilidades";
import { CLASES_ISLA_ACCION, usePublicarBarraAccion } from "./panel-barra-accion";

export type PropsAccionFija = Omit<ComponentProps<"div">, "role"> & {
    /** Nombre accesible del grupo («Acciones de la orden»). */
    etiqueta: string;
    children: ReactNode;
    /**
     * `telefono` (por omisión): fija abajo solo en el teléfono (debajo de `lg`), como la isla de
     * acción, encima de la barra de navegación; en escritorio queda en su lugar, sin marco (la franja
     * de la ficha). `siempre`: franja fija abajo en todo tamaño (columna de la app de campo).
     */
    modo?: "telefono" | "siempre";
};

/**
 * Acción fija abajo (regla 10, «Teléfono»): la acción principal de una ficha o de un paso queda a
 * la vista. Los botones van dentro: el principal con `className="flex-1"` (crece) y los secundarios
 * redondos.
 *
 * - `telefono`: la isla de acción de Iris (la de `PanelBarraAccion`: sólida, con borde, sombra y
 *   desenfoque, a 12 px de los bordes) 8 px encima de la barra de navegación del teléfono
 *   (`--iris-barra-navegacion`), con botones de 48 px. Mientras está fija publica lo que ocupa abajo
 *   en `--iris-barra-accion`, así el contenido del panel deja ese relleno y nada queda tapado. Desde
 *   1024 px es un grupo más de la pantalla, en su lugar y con los botones de su tamaño. Es un solo
 *   nodo: la acción no se dibuja dos veces (una por tamaño).
 * - `siempre`: franja de tarjeta con borde arriba y el área segura del teléfono, en el lugar de la
 *   isla de menú (app de campo).
 */
export function AccionFija({ etiqueta, children, modo = "telefono", className, ...props }: PropsAccionFija) {
    const ref = useRef<HTMLDivElement>(null);
    usePublicarBarraAccion(ref, modo === "telefono");
    return (
        <div
            ref={ref}
            role="group"
            aria-label={etiqueta}
            data-slot="accion-fija"
            data-modo={modo}
            data-avisos-evitar=""
            className={cn(
                "z-30 flex min-w-0 items-center gap-2.5",
                modo === "siempre"
                    ? "sticky bottom-0 border-t border-border bg-[var(--iris-tarjeta)] px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] [&_.button]:h-[3.125rem] [&_.button]:text-[0.9375rem]"
                    : cn(
                          "fixed inset-x-3 bottom-[max(max(0.75rem,env(safe-area-inset-bottom)),calc(var(--iris-barra-navegacion,0px)+0.5rem))] p-2.5",
                          CLASES_ISLA_ACCION,
                          "max-lg:[&_.button]:h-12 max-lg:[&_.button]:text-[0.9375rem]",
                          "lg:static lg:inset-auto lg:z-auto lg:rounded-none lg:border-0 lg:bg-transparent lg:p-0 lg:shadow-none lg:[backdrop-filter:none]",
                      ),
                className,
            )}
            {...props}
        >
            {children}
        </div>
    );
}
