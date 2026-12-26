"use client";

import { useCallback, useEffect, useReducer, useRef } from "react";
import { useEspera } from "@/componentes/clientes/directorio";
import { api, resolver } from "@/lib/api/cliente";
import { ErrorApi } from "@/lib/api/errores";
import { errorExterno, reducirBusqueda, type EstadoBusqueda, type GrupoServidor } from "@/lib/directorio/directorio";
import { useEmpresaPantalla } from "@/lib/empresa-pantalla";

export type BusquedaDirectorio = {
    estado: EstadoBusqueda | null;
    espera: number;
    esperar: (segundos: number) => void;
    /** `servidores`: ids de la conexión; sin ellos, en todos. */
    buscar: (q: string, servidores?: number[]) => void;
    /** La misma búsqueda otra vez, en los mismos servidores. */
    repetir: () => void;
    /** Repite solo en ese servidor. */
    reintentar: (g: GrupoServidor) => void;
    limpiar: () => void;
};

/**
 * La búsqueda en los otros servidores. Cada una lleva su número y su `AbortController`: al buscar otra
 * cosa o cambiar de empresa, lo que venga en camino se cancela y, si llega, se descarta.
 * `alPerderServidor`: uno de los elegidos ya no está en el alcance (hay que releer la lista).
 */
export function useBusquedaDirectorio(alPerderServidor: () => void): BusquedaDirectorio {
    const empresa = useEmpresaPantalla();
    const [estado, despachar] = useReducer(reducirBusqueda, null);
    const { segundos: espera, esperar } = useEspera();
    const numero = useRef(0);
    const control = useRef<AbortController | null>(null);
    const ultimos = useRef<number[] | undefined>(undefined);
    useEffect(() => () => control.current?.abort(), []);

    const limpiar = useCallback(() => {
        control.current?.abort();
        control.current = null;
        numero.current += 1;
        despachar({ tipo: "limpiar" });
    }, []);

    const pedir = (q: string, servidores: number[] | undefined, senal: AbortSignal) =>
        resolver(api().POST("/api/v1/directorio/buscar", { body: { q, ...(servidores ? { servidores } : {}) }, headers: empresa.cabeceras, signal: senal }));

    /** Corre la petición; solo avisa si la búsqueda sigue siendo la vigente y la empresa es la misma. */
    function correr<T>(peticion: Promise<T>, senal: AbortSignal, llego: (r: T) => void, fallo: (e: unknown) => void) {
        const vale = () => {
            if (senal.aborted) return false;
            if (empresa.vigente()) return true;
            limpiar();
            return false;
        };
        peticion.then(
            (r) => {
                if (vale()) llego(r);
            },
            (e: unknown) => {
                if (!vale()) return;
                const segundos = errorExterno(e).espera;
                if (segundos) esperar(segundos);
                fallo(e);
            },
        );
    }

    function buscar(q: string, servidores?: number[]) {
        limpiar();
        ultimos.current = servidores;
        if (!empresa.vigente()) return;
        const c = new AbortController();
        control.current = c;
        const n = numero.current;
        despachar({ tipo: "iniciar", n, q });
        correr(
            pedir(q, servidores, c.signal),
            c.signal,
            (r) => despachar({ tipo: "llego", n, r }),
            (error) => {
                if (error instanceof ErrorApi && error.codigo === "directorio_servidor_no_disponible") alPerderServidor();
                despachar({ tipo: "fallo", n, error });
            },
        );
    }

    function reintentar(g: GrupoServidor) {
        const c = control.current;
        if (!estado || !c || g.reintentando) return;
        const { n, q } = estado;
        const { servidorUid, id } = g.servidor;
        despachar({ tipo: "reintentar", n, servidorUid });
        correr(
            pedir(q, [id], c.signal),
            c.signal,
            (r) => despachar({ tipo: "reintento_llego", n, servidorUid, r }),
            (error) => despachar({ tipo: "reintento_fallo", n, servidorUid, error }),
        );
    }

    return { estado, espera, esperar, buscar, reintentar, limpiar, repetir: () => estado && buscar(estado.q, ultimos.current) };
}
