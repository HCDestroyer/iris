/*
 * Lo descartado que espera a «Deshacer» (isla dinámica), en memoria. Se guarda solo al pulsar
 * «Deshacer» y antes de navegar al formulario, y caduca: a los 10 s, al cambiar a otra ruta o de
 * empresa (o de sesión: `ambito`). Nunca cruza de una empresa a otra.
 */

import type { ValorCampo } from "./isla-dinamica";

/** Cuánto espera lo descartado a que el formulario lo tome (10 s). */
export const CADUCIDAD_RESTAURACION_MS = 10_000;

export type PedidoRestauracion = { ruta: string; valores: readonly ValorCampo[] };
type Guardada = PedidoRestauracion & { ambito: string; hasta: number };

export type AlmacenRestauracion = {
    /** Lo deja listo para el formulario de `ruta`, en el ámbito (empresa) actual. */
    pedir: (pedido: PedidoRestauracion, ambito: string) => void;
    /** Lo entrega (una sola vez) si es de esa ruta y ese ámbito y no caducó. */
    tomar: (ruta: string, ambito: string) => PedidoRestauracion | null;
    /** Se cambió de ruta: si no es la del formulario, se olvida. */
    alCambiarRuta: (pathname: string) => void;
    olvidar: () => void;
};

export function crearAlmacenRestauracion(ahora: () => number = () => Date.now()): AlmacenRestauracion {
    let guardada: Guardada | null = null;
    return {
        pedir: (pedido, ambito) => {
            guardada = { ...pedido, ambito, hasta: ahora() + CADUCIDAD_RESTAURACION_MS };
        },
        tomar: (ruta, ambito) => {
            const g = guardada;
            if (!g) return null;
            if (g.hasta < ahora() || g.ambito !== ambito) {
                guardada = null;
                return null;
            }
            if (g.ruta !== ruta) return null;
            guardada = null;
            return { ruta: g.ruta, valores: g.valores };
        },
        alCambiarRuta: (pathname) => {
            if (guardada && guardada.ruta.split("?")[0] !== pathname) guardada = null;
        },
        olvidar: () => {
            guardada = null;
        },
    };
}
