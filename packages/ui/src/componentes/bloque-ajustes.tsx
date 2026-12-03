import type { LucideIcon } from "lucide-react";
import { useId, type ReactNode } from "react";
import { cn } from "../utilidades";

export type PropsBloqueAjustes = {
    /** Título corto del bloque, en versalitas de 12 px («Conexión», «Horario»). */
    titulo: string;
    icono?: LucideIcon;
    /** Una línea bajo el título: para qué sirve. */
    descripcion?: ReactNode;
    /** La acción del bloque, a la derecha del título en la misma fila (un `Boton variante="enlace"`). */
    accion?: ReactNode;
    /**
     * `aviso`: panel ámbar sin borde (algo que pide atención, p. ej. «Falta conectar la IA»). Por
     * omisión, sin fondo.
     */
    tono?: "normal" | "aviso";
    children?: ReactNode;
    className?: string;
};

/**
 * Bloque de una pantalla de ajustes (Argos `ConfiguracionBloque`): una sección dentro de la tarjeta,
 * nunca otra tarjeta (un solo nivel de tarjeta). Va separada del bloque anterior por una línea; su
 * encabezado lleva el título en versalitas con su ícono a la izquierda y la acción a la derecha, en
 * la misma fila. Es una `<section>` con nombre (su título), así los lectores de pantalla la listan.
 * Sirve también desde un componente de servidor.
 */
export function BloqueAjustes({ titulo, icono: Icono, descripcion, accion, tono = "normal", children, className }: PropsBloqueAjustes) {
    const idTitulo = useId();
    return (
        <section
            aria-labelledby={idTitulo}
            data-slot="bloque-ajustes"
            data-tono={tono}
            className={cn(
                "grid min-w-0 gap-3 py-5 first:pt-0 last:pb-0 [&+&]:border-t [&+&]:border-border",
                tono === "aviso" && "rounded-xl border-0 bg-atencion-fondo px-4 py-4 first:pt-4 last:pb-4 [&+&]:border-t-0 [&+&]:mt-4",
                className,
            )}
        >
            <div className="flex min-w-0 items-start justify-between gap-3">
                <div className="grid min-w-0 gap-1">
                    <h3 id={idTitulo} className={cn("flex items-center gap-2 text-xs font-semibold tracking-[0.06em] uppercase", tono === "aviso" ? "text-warning" : "text-muted-foreground")}>
                        {Icono ? <Icono aria-hidden className="size-4 shrink-0" /> : null}
                        {titulo}
                    </h3>
                    {descripcion ? <p className="text-sm text-muted-foreground">{descripcion}</p> : null}
                </div>
                {accion ? <div className="flex-none">{accion}</div> : null}
            </div>
            {children}
        </section>
    );
}
