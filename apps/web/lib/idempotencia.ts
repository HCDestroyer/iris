"use client";

import { useMemo, useRef } from "react";
import { claveTrasError, claveTrasErrorDeArgos, nuevaClaveIdempotencia } from "./api/cliente";

export type ClaveIdempotencia = {
    /** Clave del intento actual (se reusa al reintentar el mismo envío sin respuesta). */
    actual: () => string;
    /** El envío terminó bien: el próximo es otro intento lógico. */
    renovar: () => void;
    /** El envío falló: nueva clave si la API respondió (guardó el error), la misma si no hubo respuesta. */
    trasError: (error: unknown) => void;
    /** Como `trasError`, para acciones que pasan por Argos: tras un 503 `argos_no_disponible` conserva la clave. */
    trasErrorDeArgos: (error: unknown) => void;
};

/** `Idempotency-Key` de un formulario o acción, para usar desde manejadores (nunca durante el render). */
export function useClaveIdempotencia(): ClaveIdempotencia {
    const clave = useRef<string | null>(null);
    return useMemo(
        () => ({
            actual: () => (clave.current ??= nuevaClaveIdempotencia()),
            renovar: () => {
                clave.current = nuevaClaveIdempotencia();
            },
            trasError: (error: unknown) => {
                clave.current = claveTrasError(error, clave.current ?? nuevaClaveIdempotencia());
            },
            trasErrorDeArgos: (error: unknown) => {
                clave.current = claveTrasErrorDeArgos(error, clave.current ?? nuevaClaveIdempotencia());
            },
        }),
        [],
    );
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
