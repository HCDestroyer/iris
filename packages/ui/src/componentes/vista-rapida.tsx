"use client";

import { X } from "lucide-react";
import { useId, type ReactNode } from "react";
import { cn } from "../utilidades";
import { Boton } from "./boton";
import { CLASES_ISLA_ACCION } from "./panel-barra-accion";
import { PanelLateral } from "./panel-lateral";

export type PropsVistaRapida = {
    abierto: boolean;
    alCerrar: () => void;
    /** Lo que se ve («Lentitud por las noches»); también es el nombre accesible. */
    titulo: string;
    /** Código sobre el título, en monoespaciada («TCK-001238»). */
    codigo?: string;
    /** Estados bajo el título (`InsigniaEstado`: prioridad, estado, SLA). */
    insignias?: ReactNode;
    /** Acciones al pie: la principal a lo ancho y debajo las secundarias. */
    pie?: ReactNode;
    children?: ReactNode;
    className?: string;
};

/**
 * Vista rápida de una fila: flota sobre la lista sin quitarle ancho ni oscurecerla (no es modal:
 * los clics fuera le llegan a la lista). Encabezado «Vista rápida» con el código, el título y sus
 * estados; el contenido se desplaza por dentro; las acciones van en la isla flotante del pie. Escape la cierra con el
 * foco adentro y el foco vuelve a la fila que la abrió (`PanelLateral` sin telón).
 */
export function VistaRapida({ abierto, alCerrar, titulo, codigo, insignias, pie, children, className }: PropsVistaRapida) {
    const idTitulo = useId();
    return (
        <PanelLateral
            abierto={abierto}
            alCerrar={alCerrar}
            etiqueta={`Vista rápida: ${titulo}`}
            data-slot="vista-rapida"
            className={cn("sm:w-[min(23.75rem,calc(100vw-2rem))] sm:top-[11.5rem] lg:top-[11.5rem] sm:right-6 sm:bottom-6 sm:rounded-[var(--iris-isla-radio)] sm:shadow-[0_0_0_1px_var(--iris-borde),var(--iris-sombra-modal)]", className)}
        >
            <header className="flex flex-none items-start gap-3 px-5 pt-5 pb-3">
                <div className="grid min-w-0 flex-1 gap-1">
                    <p className="text-[0.6875rem] font-bold tracking-[0.06em] text-[var(--iris-texto-apagado)] uppercase">Vista rápida</p>
                    {codigo ? <p className="font-mono text-xs text-muted-foreground">{codigo}</p> : null}
                    <h2 id={idTitulo} className="text-lg leading-tight font-semibold tracking-[-0.015em]">
                        {titulo}
                    </h2>
                    {insignias ? <div className="mt-1 flex flex-wrap items-center gap-1.5">{insignias}</div> : null}
                </div>
                <Boton variante="fantasma" tamano="icono-sm" aria-label="Cerrar vista rápida" title="Cerrar" onClick={alCerrar} data-foco-inicial>
                    <X />
                </Boton>
            </header>
            <div data-slot="vista-rapida-cuerpo" className={cn("flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-5", pie ? "pb-0" : "pb-5")}>
                {children}
                {/* Las acciones en la isla de acción, pegada abajo a 12 px de los bordes: el contenido pasa por debajo. */}
                {pie ? (
                    <footer
                        data-slot="vista-rapida-pie"
                        className={cn("sticky bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-10 -mx-2 mt-auto mb-3 grid flex-none gap-2 p-2", CLASES_ISLA_ACCION)}
                    >
                        {pie}
                    </footer>
                ) : null}
            </div>
        </PanelLateral>
    );
}
