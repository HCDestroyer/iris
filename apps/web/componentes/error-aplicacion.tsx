"use client";

import { Boton, EstadoVacio, Tarjeta } from "@iris/ui";
import { RotateCw, TriangleAlert } from "lucide-react";
import { useEffect } from "react";
import { detalleDeError, esErrorDeCarga, puedeRecargar } from "@/lib/error-cliente";

function almacenSesion(): Storage | null {
    try {
        return window.sessionStorage;
    } catch {
        return null;
    }
}

/**
 * Pantalla de un error de cliente que no se atrapó antes (en lugar de «Application error»). Si es de
 * carga (versión nueva publicada con la pestaña abierta) recarga sola, una vez; si no, dice qué pasó
 * con su texto y deja «Reintentar» y «Recargar la página».
 */
export function ErrorAplicacion({ error, reintentar }: { error: Error & { digest?: string }; reintentar: () => void }) {
    const deCarga = esErrorDeCarga(error);
    useEffect(() => {
        console.error(error);
        if (deCarga && puedeRecargar(almacenSesion(), Date.now())) window.location.reload();
    }, [error, deCarga]);
    return (
        <main className="mx-auto grid min-h-dvh max-w-lg content-center gap-4 p-4" data-testid="error-aplicacion">
            <Tarjeta>
                <EstadoVacio
                    icono={TriangleAlert}
                    titulo={deCarga ? "Hay una versión nueva de Iris" : "Algo salió mal en esta pantalla"}
                    descripcion={
                        deCarga
                            ? "Recarga la página para abrir la versión nueva."
                            : "No se perdió nada de lo guardado. Prueba «Reintentar»; si sigue igual, recarga la página y avisa a quien administra Iris con el texto de abajo."
                    }
                />
                <div className="flex flex-wrap justify-center gap-2 pb-4">
                    <Boton onClick={reintentar}>
                        <RotateCw aria-hidden />
                        Reintentar
                    </Boton>
                    <Boton variante="secundario" onClick={() => window.location.reload()}>
                        Recargar la página
                    </Boton>
                </div>
            </Tarjeta>
            {deCarga ? null : (
                <pre data-testid="error-detalle" className="max-w-full overflow-x-auto rounded-xl bg-elevated p-3 text-xs break-words whitespace-pre-wrap text-muted-foreground">
                    {detalleDeError(error)}
                </pre>
            )}
        </main>
    );
}
