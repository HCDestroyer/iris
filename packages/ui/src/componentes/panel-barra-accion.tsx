"use client";

import { useEffect, useRef, type ComponentProps, type ReactNode } from "react";
import { cn } from "../utilidades";

/** Variable CSS donde la barra publica su alto (0 sin barra o desde 1024 px). */
export const VARIABLE_BARRA_ACCION = "--iris-barra-accion";

/** Desde este ancho manda el menú lateral y la barra no se muestra (o queda en su lugar). */
export const ANCHO_ESCRITORIO = 1024;

export type PropsPanelBarraAccion = Omit<ComponentProps<"div">, "role"> & {
    /** Nombre accesible del grupo («Acciones del ajuste»). */
    etiqueta: string;
    children: ReactNode;
    /**
     * Desde 1024 px: `oculta` (por omisión: la pantalla ya muestra sus botones en el pie, como
     * «Descartar / Guardar» de los ajustes) o `en-linea` (la misma barra queda en su lugar, al pie
     * del contenido: así la usa `ResumenPaso`).
     */
    escritorio?: "oculta" | "en-linea";
};

/** Alto que la barra ocupa abajo: el suyo si está fija (teléfono), 0 si no se ve o va en su lugar. */
export function altoPublicado(elemento: HTMLElement): number {
    const estilo = getComputedStyle(elemento);
    if (estilo.display === "none" || estilo.position !== "fixed") return 0;
    const caja = elemento.getBoundingClientRect();
    // La isla flota a 12 px del borde: se reserva también ese aire.
    return Math.ceil(window.innerHeight - caja.top);
}

/** La isla dinámica avisa con este evento (en `window`) cuando cambia lo que reserva abajo. */
export const EVENTO_ISLA = "iris-isla-reserva";

/** Aire entre la barra y la isla dinámica (0.5rem). */
const AIRE_SOBRE_ISLA = 8;

/**
 * Alto que la barra ocupa abajo contando la isla dinámica a tamaño completo (`reserva`, en px): si
 * hay isla, la barra va 8 px encima de ella; si no, lo que mide desde el borde (`altoPublicado`). Así
 * el espacio que deja el contenido no cambia mientras la isla se compacta al desplazar.
 */
export function altoConIsla(elemento: HTMLElement, reserva: number): number {
    const alto = altoPublicado(elemento);
    if (alto === 0 || reserva <= 0) return alto;
    return Math.ceil(elemento.getBoundingClientRect().height + reserva + AIRE_SOBRE_ISLA);
}

/**
 * Barra de acción del teléfono (Argos `PanelBarraAccion`): una isla fija abajo, a 12 px de los
 * bordes y sobre el área segura, con la acción principal (botones de alto completo: 48 px). Si la
 * isla dinámica está a la vista, va 8 px encima de ella (`--iris-isla-inferior`) y la sigue cuando se
 * compacta. Mientras
 * se ve publica su alto en `--iris-barra-accion` (en `<html>`) para que el contenido deje ese
 * espacio abajo (`pb-[var(--iris-barra-accion)]`); al irse lo vuelve a 0. Desde 1024 px se oculta
 * (o queda en su lugar con `escritorio="en-linea"`).
 */
export function PanelBarraAccion({ etiqueta, children, escritorio = "oculta", className, ...props }: PropsPanelBarraAccion) {
    const ref = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const elemento = ref.current;
        if (!elemento || typeof window === "undefined") return undefined;
        const raiz = document.documentElement;
        const publicar = () => {
            const reserva = Number.parseFloat(getComputedStyle(raiz).getPropertyValue("--iris-isla-reserva")) || 0;
            raiz.style.setProperty(VARIABLE_BARRA_ACCION, `${altoConIsla(elemento, reserva)}px`);
        };
        publicar();
        const observador = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(publicar);
        observador?.observe(elemento);
        const medio = window.matchMedia(`(min-width: ${ANCHO_ESCRITORIO}px)`);
        medio.addEventListener("change", publicar);
        // La isla dinámica cambió de tamaño completo (apareció, se fue o cambió el ancho).
        window.addEventListener(EVENTO_ISLA, publicar);
        return () => {
            observador?.disconnect();
            medio.removeEventListener("change", publicar);
            window.removeEventListener(EVENTO_ISLA, publicar);
            raiz.style.setProperty(VARIABLE_BARRA_ACCION, "0px");
        };
    }, []);
    return (
        <div
            ref={ref}
            role="group"
            aria-label={etiqueta}
            data-slot="panel-barra-accion"
            data-escritorio={escritorio}
            className={cn(
                // Teléfono: isla fija abajo, sólida, con borde y sombra; botones de 48 px.
                "fixed inset-x-3 bottom-[max(max(0.75rem,env(safe-area-inset-bottom)),calc(var(--iris-isla-inferior,0px)+0.5rem))] z-30 flex min-w-0 items-center gap-2.5 rounded-[var(--iris-isla-radio)] border border-[var(--iris-isla-borde)] bg-[var(--iris-isla-fondo)] p-2.5 shadow-[var(--iris-isla-sombra)] [backdrop-filter:var(--iris-isla-desenfoque)]",
                // Sigue a la isla dinámica cuando se compacta (sin animación si se pidió menos movimiento).
                "transition-[bottom] duration-200 ease-out motion-reduce:transition-none [&_.button]:h-12 [&_.button]:text-[0.9375rem]",
                escritorio === "oculta"
                    ? "lg:hidden"
                    : "lg:static lg:inset-auto lg:z-auto lg:rounded-none lg:border-0 lg:bg-transparent lg:p-0 lg:shadow-none lg:[&_.button]:h-10 lg:[&_.button]:text-sm",
                className,
            )}
            {...props}
        >
            {children}
        </div>
    );
}
