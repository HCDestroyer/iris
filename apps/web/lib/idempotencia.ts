"use client";

import { useEffect, useMemo, useRef } from "react";
import { claveTrasError, nuevaClaveIdempotencia } from "./api/cliente";

export type ClaveIdempotencia = {
    /** Clave del intento actual (se reusa al reintentar el mismo envío sin respuesta). */
    actual: () => string;
    /** El envío terminó bien: el próximo es otro intento lógico. */
    renovar: () => void;
    /**
     * El envío falló: clave nueva solo tras un 4xx definitivo (la API guardó ese error); sin
     * respuesta, con 408, 429, 5xx o 409 `idempotencia_en_proceso`, la misma (`claveTrasError`).
     */
    trasError: (error: unknown) => void;
};

/**
 * `Idempotency-Key` de un formulario o acción, para usar desde manejadores (nunca durante el render).
 *
 * `contexto`: lo que identifica el intento lógico cuando el componente sigue montado entre uno y
 * otro (si el modal está abierto, la entidad que se edita, `${abierto}:${id}`). Al cambiar, la clave
 * se renueva: tras un 409 `idempotencia_no_repetible` (o un 5xx) la clave se conserva para no
 * repetir la acción, y sin esto volver a abrir el modal o pasar a otra entidad seguiría con ella
 * (con el mismo cuerpo, trabado hasta recargar; con otro, un 422 `idempotencia_reutilizada`). Un
 * componente que se desmonta al cerrar ya estrena clave al volver a montarse.
 */
export function useClaveIdempotencia(contexto?: string | number | boolean | null): ClaveIdempotencia {
    const clave = useRef<string | null>(null);
    const anterior = useRef(contexto);
    useEffect(() => {
        if (anterior.current === contexto) return;
        anterior.current = contexto;
        clave.current = nuevaClaveIdempotencia();
    }, [contexto]);
    return useMemo(
        () => ({
            actual: () => (clave.current ??= nuevaClaveIdempotencia()),
            renovar: () => {
                clave.current = nuevaClaveIdempotencia();
            },
            trasError: (error: unknown) => {
                clave.current = claveTrasError(error, clave.current ?? nuevaClaveIdempotencia());
            },
        }),
        [],
    );
}

/**
 * Para las claves que se llevan a mano (`useRef`/`useState` con `claveTrasError`): llama a `renovar`
 * cuando cambia `contexto` (`${abierto}:${id}`). Tras un 409 `idempotencia_no_repetible` o
 * `idempotencia_resultado_incierto` la clave se conserva; sin esto, volver a abrir el modal o pasar a
 * otra entidad con el componente montado seguiría con ella y quedaría trabado hasta recargar.
 */
export function useRenovarClaveAlCambiar(contexto: string | number | boolean | null | undefined, renovar: () => void): void {
    const anterior = useRef(contexto);
    const accion = useRef(renovar);
    useEffect(() => {
        accion.current = renovar;
    });
    useEffect(() => {
        if (anterior.current === contexto) return;
        anterior.current = contexto;
        accion.current();
    }, [contexto]);
}

/**
 * Corre una acción con la clave de `clave`: si sale bien, la renueva (el próximo envío es otro
 * intento); si falla, aplica `trasError` (la misma clave sin respuesta, para no repetir lo que sí
 * llegó) y vuelve a lanzar el error, que se queda en el modal que la llamó.
 */
export async function conClave<T>(clave: Pick<ClaveIdempotencia, "actual" | "renovar" | "trasError">, accion: (clave: string) => Promise<T>): Promise<T> {
    let resultado: T;
    try {
        resultado = await accion(clave.actual());
    } catch (e) {
        clave.trasError(e);
        throw e;
    }
    clave.renovar();
    return resultado;
}
