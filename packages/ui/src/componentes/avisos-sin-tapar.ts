"use client";

import { useEffect, type RefObject } from "react";

/*
 * Los avisos emergentes nunca tapan las acciones de la página.
 *
 * Las piezas del kit que llevan acciones fijas o al pie se marcan con `data-avisos-evitar`
 * (`AccionFija`, `PanelBarraAccion`, `BarraNavegacion`, la cápsula de `IslaDinamica`,
 * `BarraGuardar` y `FranjaFicha`). Mientras hay avisos a la vista, la región se corre lo justo para
 * no cruzarse con ninguna de ellas: los de abajo suben por encima (en el teléfono, sobre la barra de
 * acción y la de navegación; en escritorio, sobre la isla dinámica o el pie que estén a la vista) y
 * los de arriba bajan. Se recalcula al aparecer o irse una de esas piezas, al desplazarse y al
 * cambiar el tamaño de la ventana.
 */

/** Atributo de las piezas que un aviso emergente no debe tapar. */
export const ATRIBUTO_EVITAR_AVISOS = "data-avisos-evitar";

export type CajaAviso = { top: number; bottom: number; left: number; right: number };

export type EntradaDesplazamiento = {
    /** De qué borde sale la región: `abajo` (bottom, bottom end) o `arriba` (top, top end). */
    lado: "abajo" | "arriba";
    /** Distancia de la región a su borde sin obstáculos (px). */
    base: number;
    /** Alto de lo que ocupan los avisos (px). */
    alto: number;
    /** Borde izquierdo y derecho de la región (px). */
    izquierda: number;
    derecha: number;
    altoVentana: number;
    obstaculos: readonly CajaAviso[];
    /** Aire entre el aviso y la pieza que evita (px). */
    aire?: number;
};

/**
 * Distancia de la región a su borde (px) para que los avisos no se crucen con ningún obstáculo: se
 * aleja del borde, pieza por pieza, hasta quedar libre. Si ya no cabe en la ventana, vuelve a la
 * base (un aviso que tapa algo es mejor que uno fuera de la pantalla).
 */
export function desplazamientoAvisos({ lado, base, alto, izquierda, derecha, altoVentana, obstaculos, aire = 8 }: EntradaDesplazamiento): number {
    const enColumna = obstaculos.filter((o) => o.right > izquierda && o.left < derecha && o.bottom > o.top);
    let distancia = base;
    for (let vuelta = 0; vuelta <= enColumna.length; vuelta += 1) {
        const arriba = lado === "abajo" ? altoVentana - distancia - alto : distancia;
        const abajo = arriba + alto;
        const choques = enColumna.filter((o) => o.top < abajo && o.bottom > arriba);
        if (choques.length === 0) {
            return arriba < 0 || abajo > altoVentana ? base : distancia;
        }
        distancia =
            lado === "abajo"
                ? Math.max(...choques.map((o) => altoVentana - o.top)) + aire
                : Math.max(...choques.map((o) => o.bottom)) + aire;
    }
    return base;
}

function visible(elemento: Element): boolean {
    const caja = elemento.getBoundingClientRect();
    if (caja.width === 0 || caja.height === 0) return false;
    const estilo = getComputedStyle(elemento);
    return estilo.visibility !== "hidden" && estilo.display !== "none";
}

/** Obstáculos a la vista (con alguna parte dentro de la ventana). */
function obstaculosVisibles(): CajaAviso[] {
    const alto = window.innerHeight;
    return Array.from(document.querySelectorAll(`[${ATRIBUTO_EVITAR_AVISOS}]`))
        .filter(visible)
        .map((e) => e.getBoundingClientRect())
        .filter((c) => c.bottom > 0 && c.top < alto)
        .map((c) => ({ top: c.top, bottom: c.bottom, left: c.left, right: c.right }));
}

/**
 * Corre la región de avisos (`ref`) para no tapar las piezas marcadas. Solo escucha mientras hay
 * avisos (`suscribir` / `hayAvisos`, de la cola).
 */
export function useAvisosSinTapar(ref: RefObject<HTMLElement | null>, lado: "abajo" | "arriba", suscribir: (fn: () => void) => () => void, hayAvisos: () => boolean): void {
    useEffect(() => {
        if (typeof window === "undefined") return undefined;
        const propiedad = lado === "abajo" ? "bottom" : "top";
        let cuadro = 0;
        let apagar: (() => void) | null = null;

        const calcular = () => {
            cuadro = 0;
            const region = ref.current;
            if (!region) return;
            const avisos = Array.from(region.querySelectorAll<HTMLElement>('[data-slot="toast"]'));
            // La base es la de su clase (o la regla de la app): se lee sin el ajuste anterior.
            region.style.removeProperty(propiedad);
            if (avisos.length === 0) return;
            const base = Number.parseFloat(getComputedStyle(region)[propiedad]) || 0;
            const caja = region.getBoundingClientRect();
            const alto = Math.max(...avisos.map((a) => a.offsetHeight));
            const distancia = desplazamientoAvisos({
                lado,
                base,
                alto,
                izquierda: caja.left,
                derecha: caja.right,
                altoVentana: window.innerHeight,
                obstaculos: obstaculosVisibles(),
            });
            if (Math.abs(distancia - base) > 0.5) region.style.setProperty(propiedad, `${distancia}px`);
        };
        const pedir = () => {
            if (cuadro === 0) cuadro = window.requestAnimationFrame(calcular);
        };

        const encender = () => {
            if (apagar) return;
            // Los cambios de estilo de la propia región los hace este cálculo: no cuentan.
            const observador = new MutationObserver((registros) => {
                if (registros.some((r) => !(r.type === "attributes" && r.target === ref.current))) pedir();
            });
            observador.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "hidden", ATRIBUTO_EVITAR_AVISOS] });
            document.addEventListener("scroll", pedir, { capture: true, passive: true });
            window.addEventListener("resize", pedir);
            // Lo que se anima (la isla dinámica que crece) se mueve sin cambiar el DOM: al terminar la
            // animación y, por si acaso, cada 250 ms mientras haya avisos.
            document.addEventListener("transitionend", pedir, true);
            document.addEventListener("animationend", pedir, true);
            const reloj = window.setInterval(pedir, 250);
            apagar = () => {
                observador.disconnect();
                document.removeEventListener("scroll", pedir, { capture: true });
                window.removeEventListener("resize", pedir);
                document.removeEventListener("transitionend", pedir, true);
                document.removeEventListener("animationend", pedir, true);
                window.clearInterval(reloj);
            };
        };
        const alCambiar = () => {
            if (hayAvisos()) {
                encender();
                pedir();
            } else {
                apagar?.();
                apagar = null;
            }
        };
        const desuscribir = suscribir(alCambiar);
        alCambiar();
        return () => {
            desuscribir();
            apagar?.();
            if (cuadro !== 0) window.cancelAnimationFrame(cuadro);
        };
    }, [ref, lado, suscribir, hayAvisos]);
}
