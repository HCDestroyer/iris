// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HojaFija } from "./componentes/hoja-fija";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let raiz: Root;
let caja: HTMLDivElement;
beforeEach(() => {
    caja = document.body.appendChild(document.createElement("div"));
    raiz = createRoot(caja);
});
afterEach(() => {
    act(() => raiz.unmount());
    caja.remove();
});

describe("HojaFija", () => {
    it("su asa dice qué hace, cambia de tamaño y no es un diálogo (el mapa se sigue usando)", () => {
        const alCambiar = vi.fn();
        act(() => raiz.render(<HojaFija etiqueta="las rutas" expandida={false} alCambiar={alCambiar}>Lista</HojaFija>));
        const asa = caja.querySelector("button");
        expect(asa?.getAttribute("aria-label")).toBe("Ampliar las rutas");
        expect(asa?.getAttribute("aria-expanded")).toBe("false");
        expect(caja.querySelector('[role="dialog"]')).toBeNull();
        act(() => asa?.click());
        expect(alCambiar).toHaveBeenCalledWith(true);
        act(() => raiz.render(<HojaFija etiqueta="las rutas" expandida alCambiar={alCambiar}>Lista</HojaFija>));
        expect(caja.querySelector("button")?.getAttribute("aria-label")).toBe("Reducir las rutas");
        expect(caja.querySelector('[data-slot="hoja-fija"]')?.hasAttribute("data-expandida")).toBe(true);
    });
});
