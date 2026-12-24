"use client";

import { Boton, GrupoSegmentado } from "@iris/ui";
import { House } from "lucide-react";
import type { Ruta } from "@/lib/despacho/rutas";

type Salida = Ruta["salida"];

/**
 * De dónde sale la ruta: la bodega, donde está el técnico (solo hoy y viendo ubicaciones) o lo que
 * decida Iris (`auto`), que siempre se puede. Cambiarlo vuelve a proponer. Lo usan el Mapa y el despacho.
 */
export function SaleDe({
    ruta,
    enviando,
    vePosiciones,
    esHoy,
    alCambiar,
    ponerBase,
}: {
    ruta: Pick<Ruta, "salida" | "origenSalida">;
    enviando: boolean;
    vePosiciones: boolean;
    esHoy: boolean;
    alCambiar: (s: Salida) => void;
    ponerBase?: (() => void) | undefined;
}) {
    const nota =
        ruta.origenSalida === "ultima_parada"
            ? "Ya empezó: la ruta sigue desde la última parada hecha."
            : ruta.origenSalida === "primera_parada"
              ? "No tiene bodega puesta ni ubicación reciente: la ruta empieza en la primera parada."
              : esHoy && !vePosiciones
                ? "Para «Donde está» hace falta ver ubicaciones (campo.ver_posiciones)."
                : null;
    const conPosicion = (esHoy && vePosiciones) || ruta.salida === "posicion";
    return (
        <div className="grid gap-1.5" data-testid="sale-de">
            <div className="flex items-center gap-3">
                <span className="flex-none text-sm text-muted-foreground">Sale de</span>
                <GrupoSegmentado<Salida>
                    etiqueta="Sale de"
                    className="flex-1 flex-nowrap rounded-xl bg-relleno p-1 [&>*]:flex-auto"
                    claseOpcion="h-9 text-[0.8125rem] rounded-lg whitespace-nowrap"
                    deshabilitado={enviando}
                    valor={ruta.salida}
                    alCambiar={(s) => s !== ruta.salida && alCambiar(s)}
                    opciones={[
                        { valor: "base", etiqueta: "Bodega" },
                        ...(conPosicion ? [{ valor: "posicion" as const, etiqueta: "Donde está" }] : []),
                        { valor: "auto", etiqueta: "Que decida Iris" },
                    ]}
                />
            </div>
            {nota ? (
                <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                    {nota}
                    {ruta.origenSalida === "primera_parada" && ponerBase ? (
                        <Boton variante="enlace" tamano="sm" className="h-auto p-0 text-xs" onClick={ponerBase}>
                            <House />
                            Poner la bodega
                        </Boton>
                    ) : null}
                </p>
            ) : null}
        </div>
    );
}
