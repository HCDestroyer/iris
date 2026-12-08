"use client";

import { BotonManualPantalla, DialogoConfirmar, Pasos, ResumenPaso, useProteccionSalida, type PasoAsistente } from "@iris/ui";
import type { FormEventHandler, ReactNode } from "react";
import { useId } from "react";

/*
 * Pantalla de un asistente por pasos (fase 3 del rediseño, regla de Argos «Asistente por pasos»):
 * título con su «?», el progreso compacto (`Pasos`) arriba, el contenido del paso en una sola
 * tarjeta y, al pie, el resumen de lo elegido en una línea junto a «Anterior / Siguiente»
 * (`ResumenPaso`, que en el teléfono es la barra de acción fija). Se puede volver a un paso hecho;
 * nunca saltar a uno por venir. Con cambios sin guardar, salir pregunta antes (igual que
 * `FormularioPagina`).
 *
 * La usan la primera conexión de la centralita, «Agregar número», el buzón nuevo y «Enlazar» del
 * Servidor de IA.
 */

export type PropsAsistentePasos<I extends string> = {
    titulo: string;
    descripcion?: ReactNode;
    /** Nombre accesible del progreso («Pasos para conectar la centralita»). */
    etiquetaPasos: string;
    pasos: readonly PasoAsistente<I>[];
    actual: I;
    /** Volver a un paso hecho. */
    alElegir?: (id: I) => void;
    /** Pasos hechos que están en otra pantalla (p. ej. «Elegir modo»): elegirlos sale ahí, preguntando si hay cambios. */
    salirA?: Partial<Record<I, string>>;
    /**
     * Lo elegido hasta aquí, en partes cortas: «Oficina · 10.20.0.5 · iris_lectura». En el último
     * paso no se muestra: ese paso es el resumen (un mismo dato, una sola vez por pantalla).
     */
    resumen?: readonly (string | null | undefined | false)[];
    /**
     * «Anterior» y la acción del paso. Como función recibe `salir(ruta)`: para «Cancelar» o volver
     * a otra pantalla preguntando antes si hay cambios (un `router.push` directo no pregunta).
     */
    botones: ReactNode | ((salir: (ruta: string) => void) => ReactNode);
    /** Hay algo escrito: salir pregunta antes. */
    sucio?: boolean;
    navegar?: (ruta: string) => void;
    /** El aviso de error del paso (va arriba del contenido). */
    error?: ReactNode;
    /** Enter en un campo envía el paso (la acción principal). */
    alEnviar?: FormEventHandler<HTMLFormElement>;
    /** Lo que va debajo de la tarjeta (ayuda para quien administra el otro sistema). */
    despues?: ReactNode;
    "data-testid"?: string;
    children: ReactNode;
};

/** La barra del paso flota encima de la isla de abajo del teléfono, no sobre ella. */
const CLASE_SOBRE_ISLA = "bottom-[calc(var(--iris-alto-isla-inferior,4.875rem)+0.625rem+env(safe-area-inset-bottom))]";

export function AsistentePasos<I extends string>({
    titulo,
    descripcion,
    etiquetaPasos,
    pasos,
    actual,
    alElegir,
    salirA,
    resumen,
    botones,
    sucio = false,
    navegar,
    error,
    alEnviar,
    despues,
    "data-testid": testId,
    children,
}: PropsAsistentePasos<I>) {
    const proteccion = useProteccionSalida(sucio, navegar);
    const idTitulo = useId();
    const cuerpo = (
        <>
            {error}
            {/* Sin nombre propio: el paso ya lo dice `Pasos` (y así no compite con las etiquetas de los campos). */}
            <div data-slot="paso-asistente" data-paso={actual} className="surface-card grid min-w-0 gap-4 p-4 sm:p-6 [&>*]:min-w-0">
                {children}
            </div>
            <ResumenPaso
                resumen={pasos.at(-1)?.id === actual ? [] : resumen}
                etiqueta="Acciones del paso"
                // En el teléfono, encima de la isla de navegación de abajo (4.875 rem desde el borde).
                className={CLASE_SOBRE_ISLA}
            >
                {typeof botones === "function" ? botones(proteccion.salir) : botones}
            </ResumenPaso>
        </>
    );
    return (
        <div data-slot="asistente-pasos" data-testid={testId} className="mx-auto grid w-full max-w-3xl min-w-0 gap-4 pb-[var(--iris-barra-accion,0px)] [&>*]:min-w-0 lg:pb-0">
            <header className="grid gap-1">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <h1 id={idTitulo} className="min-w-0 text-xl font-semibold tracking-[-0.015em] break-words sm:text-2xl">
                        {titulo}
                    </h1>
                    <BotonManualPantalla />
                </div>
                {descripcion ? <p className="text-sm text-muted-foreground">{descripcion}</p> : null}
            </header>
            <Pasos
                etiqueta={etiquetaPasos}
                pasos={pasos}
                actual={actual}
                {...(alElegir || salirA
                    ? {
                          alElegir: (id: I) => {
                              const ruta = salirA?.[id];
                              if (ruta) proteccion.salir(ruta);
                              else alElegir?.(id);
                          },
                      }
                    : {})}
            />
            {alEnviar ? (
                <form noValidate onSubmit={alEnviar} aria-labelledby={idTitulo} className="grid min-w-0 gap-4 [&>*]:min-w-0">
                    {cuerpo}
                </form>
            ) : (
                <div className="grid min-w-0 gap-4 [&>*]:min-w-0">{cuerpo}</div>
            )}
            {despues}
            <DialogoConfirmar
                open={proteccion.pendiente !== null}
                onOpenChange={(abierto) => !abierto && proteccion.seguir()}
                titulo="¿Descartar los cambios?"
                descripcion="Lo que escribiste en estos pasos todavía no se guardó. Si sales ahora, se pierde."
                textoCancelar="Seguir editando"
                textoConfirmar="Descartar cambios"
                peligro
                alConfirmar={proteccion.confirmar}
            />
        </div>
    );
}
