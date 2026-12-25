"use client";

import { useEffect, useRef, type ComponentProps, type ReactNode, type RefObject } from "react";
import { cn } from "../utilidades";

/**
 * La isla de acción de Iris (la de `PanelBarraAccion` y los pasos): sólida, con borde, radio de isla
 * (22 px), sombra y desenfoque. La reusan el pie de la hoja lateral (`HojaContenido`, `DialogoPie`
 * dentro de un `PanelProtegido`) y el de `VistaRapida`.
 */
export const CLASES_ISLA_ACCION =
    "rounded-[var(--iris-isla-radio)] border border-[var(--iris-isla-borde)] bg-[var(--iris-isla-fondo)] shadow-[var(--iris-isla-sombra)] [backdrop-filter:var(--iris-isla-desenfoque)]";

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

/** La barra de navegación y la isla dinámica avisan con este evento (en `window`) cuando cambia lo que ocupan abajo. */
export const EVENTO_ISLA = "iris-isla-reserva";

/** Aire entre la barra y la barra de navegación (0.5rem). */
const AIRE_SOBRE_ISLA = 8;

/**
 * Alto que la barra ocupa abajo contando la barra de navegación del teléfono (`reserva`, en px): si
 * la hay, la barra de acción va 8 px encima de ella; si no, lo que mide desde el borde (`altoPublicado`).
 */
export function altoConIsla(elemento: HTMLElement, reserva: number): number {
    const alto = altoPublicado(elemento);
    if (alto === 0 || reserva <= 0) return alto;
    return Math.ceil(elemento.getBoundingClientRect().height + reserva + AIRE_SOBRE_ISLA);
}

/**
 * Publica en `--iris-barra-accion` (en `<html>`) lo que ocupa abajo una barra de acción fija
 * (`PanelBarraAccion`, `AccionFija` del teléfono), contando la barra de navegación: el contenido del
 * panel deja ese espacio. Se recalcula al cambiar de tamaño la barra, al cruzar 1024 px y cuando la
 * barra de navegación aparece o cambia; al irse (o con `activa` en falso) vuelve a 0.
 */
export function usePublicarBarraAccion(ref: RefObject<HTMLElement | null>, activa = true): void {
    useEffect(() => {
        const elemento = ref.current;
        if (!activa || !elemento || typeof window === "undefined") return undefined;
        const raiz = document.documentElement;
        const publicar = () => {
            const reserva = Number.parseFloat(getComputedStyle(raiz).getPropertyValue("--iris-barra-navegacion")) || 0;
            raiz.style.setProperty(VARIABLE_BARRA_ACCION, `${altoConIsla(elemento, reserva)}px`);
        };
        publicar();
        const observador = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(publicar);
        observador?.observe(elemento);
        const medio = window.matchMedia(`(min-width: ${ANCHO_ESCRITORIO}px)`);
        medio.addEventListener("change", publicar);
        // La barra de navegación apareció, se fue o cambió de alto.
        window.addEventListener(EVENTO_ISLA, publicar);
        return () => {
            observador?.disconnect();
            medio.removeEventListener("change", publicar);
            window.removeEventListener(EVENTO_ISLA, publicar);
            raiz.style.setProperty(VARIABLE_BARRA_ACCION, "0px");
        };
    }, [ref, activa]);
}

/**
 * Barra de acción del teléfono (Argos `PanelBarraAccion`): una isla fija abajo, a 12 px de los
 * bordes y sobre el área segura, con la acción principal (botones de alto completo: 48 px). Si la
 * barra de navegación del teléfono está a la vista, va 8 px encima de ella. Mientras
 * se ve publica su alto en `--iris-barra-accion` (en `<html>`) para que el contenido deje ese
 * espacio abajo (`pb-[var(--iris-barra-accion)]`); al irse lo vuelve a 0. Desde 1024 px se oculta
 * (o queda en su lugar con `escritorio="en-linea"`).
 */
export function PanelBarraAccion({ etiqueta, children, escritorio = "oculta", className, ...props }: PropsPanelBarraAccion) {
    const ref = useRef<HTMLDivElement>(null);
    usePublicarBarraAccion(ref);
    return (
        <div
            ref={ref}
            role="group"
            aria-label={etiqueta}
            data-slot="panel-barra-accion"
            data-escritorio={escritorio}
            data-avisos-evitar=""
            className={cn(
                // Teléfono: isla fija abajo, sólida, con borde y sombra; botones de 48 px.
                "fixed inset-x-3 bottom-[max(max(0.75rem,env(safe-area-inset-bottom)),calc(var(--iris-barra-navegacion,0px)+0.5rem))] z-30 flex min-w-0 items-center gap-2.5 p-2.5",
                CLASES_ISLA_ACCION,
                "[&_.button]:h-12 [&_.button]:text-[0.9375rem]",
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
