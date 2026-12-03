/*
 * Volver a disponible al regresar (contrato §14.5). Si el servidor me pasó a «No disponible» por
 * inactividad y la empresa tiene encendido `volverAlRegresar`, mi primera actividad real en el panel
 * (teclado, ratón, toque o la pestaña a la vista; nunca un latido ni una relectura automática) pide
 * `POST /conversaciones/disponibilidad/regresar`. El servidor vuelve a validar la regla.
 *
 * - Nunca por `manual`, `horario` ni `cierre_sesion`: solo `inactividad`.
 * - Un intento por versión: si el servidor dice que no (409, 422), no se insiste hasta leer otra
 *   versión. Tras un fallo de red, 429 o 5xx se vuelve a intentar con la siguiente actividad, pero
 *   no antes de `esperaTrasFalloMs`.
 * - Si la actividad que me trajo de vuelta llegó justo antes de enterarme de la inactividad (al
 *   volver a la pestaña, la relectura o el latido la descubren después), cuenta si fue en los
 *   últimos `recienteMs`.
 *
 * La lógica no toca el DOM ni el reloj real, para probarla con Vitest.
 */

import type { Disponibilidad } from "./tipos";
import type { TrasFallo } from "./latido";

export type OpcionesRegreso = {
    /** Pide el regreso con la versión que se ve. */
    enviar: (version: number) => Promise<unknown>;
    ahora?: () => number;
    /** Una actividad de hace este tiempo o menos cuenta al enterarse de la inactividad. */
    recienteMs?: number;
    /** Tras un fallo de red, 429 o 5xx, no se reintenta antes de esto. */
    esperaTrasFalloMs?: number;
    trasFallo?: (error: unknown) => TrasFallo;
};

export type Regreso = {
    /** La disponibilidad que se ve ahora (o null mientras carga). */
    datos: (d: Pick<Disponibilidad, "estado" | "origen" | "version" | "volverAlRegresar"> | null) => void;
    /** Actividad real de la persona. */
    actividad: () => void;
    detener: () => void;
};

export const RECIENTE_MS = 10_000;
export const ESPERA_TRAS_FALLO_MS = 30_000;

/** ¿Esta disponibilidad vuelve sola con la actividad? */
export function vuelveAlRegresar(d: Pick<Disponibilidad, "estado" | "origen" | "volverAlRegresar"> | null): boolean {
    return !!d && d.estado === "no_disponible" && d.origen === "inactividad" && d.volverAlRegresar;
}

export function crearRegreso({ enviar, ahora = Date.now, recienteMs = RECIENTE_MS, esperaTrasFalloMs = ESPERA_TRAS_FALLO_MS, trasFallo = () => "seguir" }: OpcionesRegreso): Regreso {
    let actual: Parameters<Regreso["datos"]>[0] = null;
    let ultimaActividad = Number.NEGATIVE_INFINITY;
    let intentada: number | null = null;
    let esperarHasta = Number.NEGATIVE_INFINITY;
    let enCurso = false;
    let parado = false;

    function intentar() {
        const d = actual;
        if (parado || enCurso || !d || !vuelveAlRegresar(d) || intentada === d.version || ahora() < esperarHasta) return;
        intentada = d.version;
        enCurso = true;
        enviar(d.version)
            .catch((e: unknown) => {
                const que = trasFallo(e);
                if (que === "detener") parado = true;
                else if (que === "esperar") {
                    // Se puede volver a intentar esta versión con la próxima actividad, tras la espera.
                    intentada = null;
                    esperarHasta = ahora() + esperaTrasFalloMs;
                }
            })
            .finally(() => {
                enCurso = false;
            });
    }

    return {
        datos(d) {
            actual = d;
            if (ahora() - ultimaActividad <= recienteMs) intentar();
        },
        actividad() {
            ultimaActividad = ahora();
            intentar();
        },
        detener() {
            parado = true;
        },
    };
}
