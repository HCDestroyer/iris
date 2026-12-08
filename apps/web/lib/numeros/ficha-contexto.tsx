"use client";

import { createContext, use, useEffect, type ReactNode } from "react";
import type { Canal } from "./tipos";

/*
 * La franja de la ficha del número (layout de `numeros/[id]`) muestra el estado de la conexión. Las
 * pantallas de sus pestañas cambian el número (activar, desactivar, probar, guardar): con esto la
 * franja dice lo mismo que la pantalla, sin otra lectura.
 */

const ContextoFicha = createContext<((canal: Canal) => void) | null>(null);

export function ProveedorFichaNumero({ actualizar, children }: { actualizar: (canal: Canal) => void; children: ReactNode }) {
    return <ContextoFicha value={actualizar}>{children}</ContextoFicha>;
}

/** ¿La pantalla va dentro de la ficha del número? (la franja ya dice nombre, número y estado). */
export function useEnFichaNumero(): boolean {
    return use(ContextoFicha) !== null;
}

/** Mantiene la franja de la ficha al día con el número que tiene la pantalla. Fuera de la ficha no hace nada. */
export function useSincronizarFicha(canal: Canal | null | undefined) {
    const actualizar = use(ContextoFicha);
    useEffect(() => {
        if (canal) actualizar?.(canal);
    }, [actualizar, canal]);
}
