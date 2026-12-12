// «Reducir movimiento» del teléfono para toda la app (sin dependencias pesadas: las pruebas lo fijan
// desde `prueba/preparar.ts`).
import { useMemo, useSyncExternalStore } from "react";
import { AccessibilityInfo } from "react-native";
import { MOVIMIENTO } from "./tokens";

/*
 * «Reducir movimiento» del teléfono: lo lee el sistema al abrir y lo sigue mientras la app está
 * abierta (`reduceMotionChanged`). Con él encendido no hay animaciones: las hojas aparecen y se
 * van sin deslizarse, las vistas no se funden, los esqueletos no laten y la nube no pulsa.
 */
let movimientoReducido = false;
let movimientoFijo = false;
const oyentesMovimiento = new Set<() => void>();
function avisarMovimiento(v: boolean) {
    if (v !== movimientoReducido) {
        movimientoReducido = v;
        oyentesMovimiento.forEach((o) => o());
    }
}
let escuchandoSistema = false;
function escucharSistema() {
    if (escuchandoSistema || movimientoFijo) {
        return;
    }
    escuchandoSistema = true;
    try {
        void AccessibilityInfo.isReduceMotionEnabled?.()
            .then((v) => !movimientoFijo && avisarMovimiento(v === true))
            .catch(() => undefined);
        AccessibilityInfo.addEventListener?.("reduceMotionChanged", (v: boolean) => !movimientoFijo && avisarMovimiento(v));
    } catch {
        // Sin la API (web vieja): con movimiento.
    }
}

/**
 * Fija «Reducir movimiento» sin preguntar al sistema (las pruebas lo encienden en
 * `prueba/preparar.ts` para no esperar animaciones; la prueba de las animaciones lo apaga).
 */
export function fijarMovimientoReducido(v: boolean | null): void {
    movimientoFijo = v !== null;
    avisarMovimiento(v ?? false);
}

/**
 * Animaciones de la app: `reducido` si el teléfono pide reducir movimiento, y `duracion(ms)` que
 * vale 0 en ese caso. Toda animación de la app pasa por aquí (150–250 ms, `MOVIMIENTO`).
 */
export function useMovimiento(): { reducido: boolean; duracion: (ms: number) => number; d: typeof MOVIMIENTO } {
    const reducido = useSyncExternalStore(
        (o) => {
            escucharSistema();
            oyentesMovimiento.add(o);
            return () => oyentesMovimiento.delete(o);
        },
        () => movimientoReducido,
        () => movimientoReducido,
    );
    return useMemo(() => ({ reducido, duracion: (ms: number) => (reducido ? 0 : ms), d: MOVIMIENTO }), [reducido]);
}

