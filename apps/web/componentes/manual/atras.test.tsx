// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DESDE_IRIS } from "@/lib/historial";
import { BotonAtras } from "./atras";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const router = { back: vi.fn(), push: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

let caja: HTMLDivElement;
let raiz: Root;

beforeEach(() => {
    router.back.mockClear();
    router.push.mockClear();
    caja = document.body.appendChild(document.createElement("div"));
    raiz = createRoot(caja);
});

afterEach(() => {
    act(() => raiz.unmount());
    caja.remove();
});

function pulsarAtras() {
    act(() => raiz.render(<BotonAtras volverA="/campo" />));
    const boton = [...caja.querySelectorAll("button")].find((b) => b.textContent === "Atrás");
    expect(boton).toBeDefined();
    act(() => boton?.click());
}

describe("«Atrás» del manual", () => {
    it("abierto desde una pantalla de Iris, vuelve a ella", () => {
        window.history.pushState({ [DESDE_IRIS]: true }, "", "/campo/manual/hoy");
        pulsarAtras();
        expect(router.back).toHaveBeenCalledOnce();
        expect(router.push).not.toHaveBeenCalled();
    });

    it("abierto por un enlace directo (con otra página en el historial), va al inicio y no sale de Iris", () => {
        window.history.pushState(null, "", "/otra");
        window.history.replaceState({ __NA: true }, "", "/campo/manual/hoy");
        expect(window.history.length).toBeGreaterThan(1);
        pulsarAtras();
        expect(router.back).not.toHaveBeenCalled();
        expect(router.push).toHaveBeenCalledWith("/campo");
    });
});
