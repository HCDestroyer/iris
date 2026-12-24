"use client";

import { ChevronDown, ChevronUp } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../utilidades";
import { Boton } from "./boton";

export type PropsHojaFija = {
    /** Nombre de lo que lleva la hoja, para el asa («Ampliar rutas»). */
    etiqueta: string;
    /** Ampliada: ocupa casi toda la pantalla; si no, menos de la mitad y el mapa manda. */
    expandida: boolean;
    alCambiar: (expandida: boolean) => void;
    children: ReactNode;
    className?: string;
};

/**
 * Hoja inferior fija del teléfono sobre un mapa: siempre a la vista, no tapa ni bloquea lo de atrás
 * y se amplía con su asa. No es el `Drawer` de HeroUI porque ese es modal: pone telón, atrapa el foco
 * y se cierra al tocar fuera, y aquí el mapa se sigue usando. Desde 1024 px no pinta nada: su
 * contenido es la columna de al lado. Va dentro de un contenedor flex en columna con alto definido.
 */
export function HojaFija({ etiqueta, expandida, alCambiar, children, className }: PropsHojaFija) {
    const Icono = expandida ? ChevronDown : ChevronUp;
    return (
        <div
            data-slot="hoja-fija"
            data-expandida={expandida || undefined}
            className={cn(
                "relative z-10 -mt-5 flex min-h-0 flex-none flex-col overflow-hidden rounded-t-[var(--iris-radio-isla)] border-t border-border bg-[var(--iris-tarjeta)] shadow-[var(--iris-sombra-flotante)]",
                expandida ? "h-[88%]" : "max-h-[60%]",
                "pb-[max(var(--iris-barra-navegacion,0px),var(--iris-isla-dinamica-reserva,0px),env(safe-area-inset-bottom))]",
                "lg:mt-0 lg:h-full lg:max-h-none lg:rounded-none lg:border-0 lg:bg-transparent lg:pb-0 lg:shadow-none lg:overflow-visible",
                className,
            )}
        >
            <Boton
                variante="fantasma"
                className="group/asa h-6 w-full flex-none rounded-none p-0 hover:bg-transparent lg:hidden"
                aria-expanded={expandida}
                aria-label={`${expandida ? "Reducir" : "Ampliar"} ${etiqueta}`}
                onClick={() => alCambiar(!expandida)}
            >
                <span aria-hidden className="flex h-1.5 w-10 items-center justify-center rounded-full bg-border group-data-focus-visible/asa:bg-primary" />
                <Icono aria-hidden className="absolute right-3 size-4 text-muted-foreground" />
            </Boton>
            {children}
        </div>
    );
}
