/*
 * Mover el marcador de un técnico de una posición a la siguiente sin saltos. Con «menos movimiento»
 * o un salto grande (volvió la señal en otra parte de la ciudad) se coloca directo: animarlo
 * inventaría un recorrido.
 */

export type Punto = [lon: number, lat: number];

export const DURACION_MOVIMIENTO_MS = 900;
const SALTO_MAXIMO_M = 3_000;

export function metrosEntre([lon1, lat1]: Punto, [lon2, lat2]: Punto): number {
    const rad = Math.PI / 180;
    const x = (lon2 - lon1) * rad * Math.cos(((lat1 + lat2) / 2) * rad);
    const y = (lat2 - lat1) * rad;
    return Math.hypot(x, y) * 6_371_000;
}

/** Punto entre `a` y `b` en el avance `t` (0 a 1), con salida suave. */
export function puntoEntre(a: Punto, b: Punto, t: number): Punto {
    const k = Math.min(Math.max(t, 0), 1);
    const suave = 1 - (1 - k) ** 3;
    return [a[0] + (b[0] - a[0]) * suave, a[1] + (b[1] - a[1]) * suave];
}

type Cuadros = { pedir: (fn: (ms: number) => void) => number; cancelar: (id: number) => void; ahora: () => number; menosMovimiento: () => boolean };

const navegador: Cuadros = {
    pedir: (fn) => requestAnimationFrame(fn),
    cancelar: (id) => cancelAnimationFrame(id),
    ahora: () => performance.now(),
    menosMovimiento: () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false,
};

/** Lleva `poner` desde `desde` hasta `hasta`; devuelve cómo cancelarlo (se queda donde vaya). */
export function mover(desde: Punto, hasta: Punto, poner: (p: Punto) => void, c: Cuadros = navegador): () => void {
    const metros = metrosEntre(desde, hasta);
    if (metros < 1 || metros > SALTO_MAXIMO_M || c.menosMovimiento()) {
        poner(hasta);
        return () => undefined;
    }
    const inicio = c.ahora();
    let id = c.pedir(function paso() {
        const t = (c.ahora() - inicio) / DURACION_MOVIMIENTO_MS;
        poner(t >= 1 ? hasta : puntoEntre(desde, hasta, t));
        if (t < 1) id = c.pedir(paso);
    });
    return () => c.cancelar(id);
}
