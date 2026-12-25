"use client";

import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../utilidades";
import { AccionFija } from "./accion-fija";

export type ContadorFicha = {
    /** «Tickets abiertos». */
    etiqueta: string;
    /** «3», «Q 250.00». */
    valor: ReactNode;
};

export type PropsFranjaFicha = {
    /** Nombre de lo que se ve («José López», «OT-000042»). Es el `<h1>` de la ficha (hasta 2 líneas; completo en `title`). */
    titulo: ReactNode;
    /** Bajo el título: código, tipo, cliente. Una línea: si se corta, el texto completo va en `title`. */
    detalle?: ReactNode;
    /** Ícono de Lucide en su ficha de color índigo tenue. */
    icono?: LucideIcon;
    /** O un avatar propio (`AvatarUsuario`). */
    avatar?: ReactNode;
    /** Estados (`InsigniaEstado`), junto al título. */
    insignias?: ReactNode;
    /** Cifras de la ficha (máximo 4 a la vista). */
    contadores?: readonly ContadorFicha[];
    /** El «?» del manual (`BotonManual`) junto al título. */
    manual?: ReactNode;
    /** Una sola acción principal (`Boton`). En el teléfono va fija abajo (`AccionFija`), con «Más». */
    accion?: ReactNode;
    /** «Más» con el resto de las acciones (`MenuAcciones`). */
    mas?: ReactNode;
    /** Nombre del grupo de acciones («Acciones de OT-000042»). Por omisión, con el título si es texto. */
    etiquetaAcciones?: string;
    className?: string;
};

/**
 * Franja de una ficha (rediseño, regla de fichas): la identidad, sus contadores, una sola acción
 * principal y «Más» con menú, todo en una fila dentro de una tarjeta. En el teléfono (debajo de
 * 1024 px) los contadores bajan a su propia fila y la acción principal, con «Más», va fija abajo
 * (`AccionFija`), encima de la barra de navegación; el contenido deja su relleno abajo
 * (`--iris-barra-accion`). En escritorio queda en la franja. Es el mismo nodo en los dos tamaños:
 * la acción nunca aparece dos veces, así que la pantalla no pone otra `AccionFija` ni repite la
 * acción. Un dato aparece una sola vez: lo que dice la franja no se repite en el resumen.
 */
export function FranjaFicha({ titulo, detalle, icono: Icono, avatar, insignias, contadores = [], manual, accion, mas, etiquetaAcciones, className }: PropsFranjaFicha) {
    return (
        <section data-slot="franja-ficha" className={cn("surface-card flex min-w-0 flex-wrap items-center gap-x-5 gap-y-3 rounded-[var(--iris-isla-radio)] px-4 py-3.5 sm:px-5", className)} data-avisos-evitar="">
            <div className="flex min-w-0 flex-[1_1_16rem] items-center gap-3">
                {avatar ??
                    (Icono ? (
                        <span aria-hidden className="grid size-12 flex-none place-content-center rounded-2xl bg-primario-suave text-primario-texto">
                            <Icono className="size-5" />
                        </span>
                    ) : null)}
                <div className="grid min-w-0 gap-0.5">
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                        <h1 className="line-clamp-2 min-w-0 text-xl leading-tight font-bold tracking-[-0.015em] break-words" {...(typeof titulo === "string" ? { title: titulo } : {})}>
                            {titulo}
                        </h1>
                        {manual}
                        {insignias}
                    </div>
                    {detalle ? (
                        <p className="truncate text-sm text-muted-foreground" {...(typeof detalle === "string" ? { title: detalle } : {})}>
                            {detalle}
                        </p>
                    ) : null}
                </div>
            </div>
            {contadores.length > 0 ? (
                <dl className="flex min-w-0 flex-wrap items-center gap-2" data-slot="contadores-ficha">
                    {contadores.slice(0, 4).map((c) => (
                        // Indicador: panel gris sin borde (Argos, tablero NuevoClienteFicha `.stat`).
                        <div key={c.etiqueta} data-slot="indicador" className="grid gap-0.5 rounded-[14px] bg-indicador px-3 py-2">
                            <dt className="text-[0.6875rem] whitespace-nowrap text-[var(--iris-texto-apagado)]">{c.etiqueta}</dt>
                            <dd className="text-base leading-tight font-semibold whitespace-nowrap tabular-nums">{c.valor}</dd>
                        </div>
                    ))}
                </dl>
            ) : null}
            {accion || mas ? (
                <AccionFija
                    etiqueta={etiquetaAcciones ?? (typeof titulo === "string" ? `Acciones de ${titulo}` : "Acciones de la ficha")}
                    // Si la acción no dibuja nada (sin permisos), no queda una isla vacía.
                    className="lg:ml-auto lg:max-w-full [&:not(:has(a,button))]:hidden"
                >
                    {/* Teléfono: los botones llenan la isla (el principal crece; los de solo ícono, redondos de 48 px). */}
                    <div
                        data-slot="acciones-ficha"
                        className="flex max-w-full min-w-0 flex-wrap items-center gap-2 max-lg:flex-1 max-lg:[&_.button--icon-only]:size-12 max-lg:[&_.button:not(.button--icon-only)]:flex-auto max-lg:[&>*:not(.button--icon-only)]:flex-auto max-lg:[&>*:first-child:not(.button--icon-only)]:grow-[3]"
                    >
                        {accion}
                        {mas}
                    </div>
                </AccionFija>
            ) : null}
        </section>
    );
}
