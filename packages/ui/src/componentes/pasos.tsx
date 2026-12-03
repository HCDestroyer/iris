"use client";

import { Check } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../utilidades";
import { BarraProgreso } from "./barra-progreso";
import { Boton } from "./boton";
import { PanelBarraAccion } from "./panel-barra-accion";

/*
 * Asistente por pasos (Argos, «Patrones generales»): progreso compacto arriba y el resumen de lo
 * elegido en una línea junto a los botones. HeroUI v3 no trae un «stepper»: es una composición de
 * `Boton` (los pasos hechos que se pueden volver a abrir), `BarraProgreso` (el teléfono) y una lista
 * ordenada con `aria-current="step"`. Su motivo está en `docs/ui/guia.md` («Lo que no se usa de
 * HeroUI»).
 */

export type PasoAsistente<I extends string = string> = {
    id: I;
    /** Nombre corto del paso («Datos», «Probar»). */
    titulo: string;
};

export type EstadoPaso = "hecho" | "actual" | "despues";

export type PropsPasos<I extends string = string> = {
    /** Nombre accesible del progreso («Pasos para agregar el número»). */
    etiqueta: string;
    pasos: readonly PasoAsistente<I>[];
    /** Paso en el que se está. */
    actual: I;
    /**
     * Volver a un paso hecho. Nunca se salta a uno por venir: esos no se pueden tocar. Sin él (o con
     * `soloVer`) los pasos solo se muestran.
     */
    alElegir?: (id: I) => void;
    /** Solo mostrar dónde va (p. ej. el embudo de un prospecto): ningún paso es un botón. */
    soloVer?: boolean;
    className?: string;
};

/** Estado de cada paso según el actual: los de antes, hechos; los de después, por venir. */
export function estadosPasos<I extends string>(pasos: readonly PasoAsistente<I>[], actual: I): EstadoPaso[] {
    const i = pasos.findIndex((p) => p.id === actual);
    return pasos.map((_, j) => (j < i ? "hecho" : j === i ? "actual" : "despues"));
}

const TEXTO_ESTADO: Record<EstadoPaso, string> = { hecho: "hecho", actual: "en curso", despues: "por hacer" };

/**
 * Progreso de un asistente: en escritorio, los pasos en una fila (número o ✓, nombre y una línea
 * entre ellos); en el teléfono (menos de 640 px), una línea «Paso 2 de 5 · Datos» con su barra por
 * pasos. El actual lleva `aria-current="step"`; cada paso dice su estado a los lectores de pantalla.
 */
export function Pasos<I extends string = string>({ etiqueta, pasos, actual, alElegir, soloVer = false, className }: PropsPasos<I>) {
    const estados = estadosPasos(pasos, actual);
    const indice = Math.max(0, pasos.findIndex((p) => p.id === actual));
    const tituloActual = pasos[indice]?.titulo ?? "";
    return (
        <nav aria-label={etiqueta} data-slot="pasos" className={cn("min-w-0", className)}>
            {/* Teléfono: una línea y la barra por pasos. */}
            <div className="grid gap-1.5 sm:hidden" data-slot="pasos-compacto">
                <p className="text-sm">
                    <span className="font-semibold">
                        Paso {indice + 1} de {pasos.length}
                    </span>
                    <span className="text-muted-foreground"> · {tituloActual}</span>
                </p>
                <BarraProgreso valor={indice + 1} maximo={pasos.length} pasos etiqueta={etiqueta} textoValor={`Paso ${indice + 1} de ${pasos.length}: ${tituloActual}`} />
            </div>
            {/* Escritorio: la fila completa. */}
            <ol className="hidden min-w-0 items-center gap-2 sm:flex">
                {pasos.map((p, j) => {
                    const estado = estados[j] ?? "despues";
                    const puede = estado === "hecho" && !soloVer && alElegir !== undefined;
                    const marca = (
                        <span
                            aria-hidden
                            data-slot="marca-paso"
                            className={cn(
                                "grid size-6 shrink-0 place-items-center rounded-full text-xs font-bold tabular-nums",
                                estado === "hecho" && "bg-primario-suave text-primario-texto",
                                estado === "actual" && "bg-primary text-primary-foreground",
                                estado === "despues" && "bg-relleno text-muted-foreground",
                            )}
                        >
                            {estado === "hecho" ? <Check className="size-3.5" strokeWidth={3} /> : j + 1}
                        </span>
                    );
                    const nombre = (
                        <>
                            {marca}
                            <span className={cn("truncate text-[0.8125rem]", estado === "actual" ? "font-semibold text-foreground" : "text-muted-foreground")}>{p.titulo}</span>
                            <span className="sr-only">({TEXTO_ESTADO[estado]})</span>
                        </>
                    );
                    return (
                        <li
                            key={p.id}
                            data-estado={estado}
                            aria-current={estado === "actual" ? "step" : undefined}
                            className="flex min-w-0 items-center gap-2 [&:not(:last-child)]:flex-1 [&:not(:last-child)]:after:h-px [&:not(:last-child)]:after:min-w-4 [&:not(:last-child)]:after:flex-1 [&:not(:last-child)]:after:bg-border [&:not(:last-child)]:after:content-['']"
                        >
                            {puede ? (
                                <Boton variante="fantasma" tamano="sm" className="min-w-0 gap-2 px-2" onClick={() => alElegir(p.id)} title={`Volver a «${p.titulo}»`}>
                                    {nombre}
                                </Boton>
                            ) : (
                                <span className="flex min-w-0 items-center gap-2 px-2">{nombre}</span>
                            )}
                        </li>
                    );
                })}
            </ol>
        </nav>
    );
}

export type PropsResumenPaso = {
    /** Lo elegido hasta aquí, en partes cortas: «Plan Hogar 20 · Q250.00 · Zona 1». */
    resumen?: readonly (string | null | undefined | false)[];
    /** Los botones del paso: «Anterior» (`contorno`) y la acción del paso (`primario`). */
    children: ReactNode;
    /** Nombre accesible de la barra en el teléfono. */
    etiqueta?: string;
    className?: string;
};

/** «Plan Hogar 20 · Q250.00» (deja fuera lo vacío). */
export function textoResumen(partes: PropsResumenPaso["resumen"] = []): string {
    return partes.filter((p): p is string => typeof p === "string" && p.trim() !== "").join(" · ");
}

/**
 * Pie del asistente: el resumen de lo elegido en una línea (se corta con «…» y completo en el
 * globo) a la izquierda y los botones a la derecha. En el teléfono es la barra de acción fija
 * (`PanelBarraAccion`): el resumen arriba y los botones de alto completo; desde 1024 px queda en su
 * lugar, al pie del paso.
 */
export function ResumenPaso({ resumen, children, etiqueta = "Acciones del paso", className }: PropsResumenPaso) {
    const texto = textoResumen(resumen);
    return (
        <PanelBarraAccion etiqueta={etiqueta} escritorio="en-linea" className={cn("flex-col items-stretch gap-2 lg:flex-row lg:items-center lg:gap-3", className)}>
            {texto ? (
                <p data-slot="resumen-paso" aria-live="polite" title={texto} className="min-w-0 truncate text-sm text-muted-foreground lg:flex-1">
                    {texto}
                </p>
            ) : (
                <span className="hidden lg:block lg:flex-1" />
            )}
            <div className="flex min-w-0 items-center gap-2 [&>*:last-child]:flex-1 lg:[&>*:last-child]:flex-none">{children}</div>
        </PanelBarraAccion>
    );
}
