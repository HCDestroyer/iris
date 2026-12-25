// @vitest-environment jsdom
import { ClipboardList } from "lucide-react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Boton } from "./componentes/boton";
import { FranjaFicha } from "./componentes/franja-ficha";
import { EVENTO_ISLA } from "./componentes/panel-barra-accion";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/*
 * La acción principal de una ficha (regla 10, «Teléfono»): en el teléfono va fija abajo con
 * `AccionFija`, encima de la barra de navegación, y publica lo que ocupa en `--iris-barra-accion`
 * (el contenido del panel deja ese relleno); en escritorio queda en la franja. jsdom no aplica
 * Tailwind: el tamaño de pantalla se simula con la regla `position` que pondría `lg:static`.
 */

const ALTO_VENTANA = 844;
const ALTO_ISLA = 68;
const RESERVA_NAVEGACION = 80;

let raiz: Root;
let caja: HTMLDivElement;
let estilo: HTMLStyleElement;

function pantalla(tipo: "telefono" | "escritorio") {
    estilo.textContent = `[data-slot="accion-fija"] { position: ${tipo === "telefono" ? "fixed" : "static"}; }`;
}

beforeEach(() => {
    vi.stubGlobal(
        "matchMedia",
        vi.fn((consulta: string) => ({ matches: false, media: consulta, addEventListener: () => undefined, removeEventListener: () => undefined })),
    );
    Object.defineProperty(window, "innerHeight", { configurable: true, value: ALTO_VENTANA });
    // La isla mide 68 px y queda 8 px sobre la barra de navegación (80 px desde el borde).
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        if (this.dataset.slot !== "accion-fija") return new DOMRect(0, 0, 0, 0);
        const top = ALTO_VENTANA - RESERVA_NAVEGACION - 8 - ALTO_ISLA;
        return new DOMRect(12, top, 366, ALTO_ISLA);
    });
    estilo = document.head.appendChild(document.createElement("style"));
    document.documentElement.style.setProperty("--iris-barra-navegacion", `${RESERVA_NAVEGACION}px`);
    caja = document.body.appendChild(document.createElement("div"));
    raiz = createRoot(caja);
});

afterEach(() => {
    act(() => raiz.unmount());
    caja.remove();
    estilo.remove();
    document.documentElement.style.removeProperty("--iris-barra-navegacion");
    document.documentElement.style.removeProperty("--iris-barra-accion");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

function ficha(props: { accion?: boolean; mas?: boolean } = { accion: true, mas: true }) {
    return (
        <FranjaFicha
            icono={ClipboardList}
            titulo="OT-000042"
            detalle="Instalación · José López"
            accion={props.accion ? <Boton>Programar visita</Boton> : undefined}
            mas={props.mas ? <Boton variante="secundario">Más</Boton> : undefined}
        />
    );
}

const grupo = () => caja.querySelector<HTMLElement>('[data-slot="accion-fija"]');
const reserva = () => document.documentElement.style.getPropertyValue("--iris-barra-accion");

describe("FranjaFicha: acción principal fija en el teléfono", () => {
    it("teléfono: la acción y «Más» van en la isla fija, sobre la barra de navegación, y el contenido deja su relleno", () => {
        pantalla("telefono");
        act(() => raiz.render(ficha()));
        const fija = grupo();
        expect(fija).not.toBeNull();
        expect(fija?.getAttribute("role")).toBe("group");
        expect(fija?.getAttribute("aria-label")).toBe("Acciones de OT-000042");
        expect(fija?.dataset.modo).toBe("telefono");
        // Encima de la barra de navegación, nunca debajo.
        expect(fija?.className).toContain("calc(var(--iris-barra-navegacion,0px)+0.5rem)");
        expect(fija?.className).toMatch(/(^| )fixed( |$)/);
        expect(fija?.textContent).toBe("Programar visitaMás");
        // Isla + barra de navegación + 8 px de aire: lo que el panel deja libre abajo.
        expect(reserva()).toBe(`${ALTO_ISLA + RESERVA_NAVEGACION + 8}px`);
    });

    it("escritorio: la acción queda en la franja (en su lugar, sin reservar espacio abajo)", () => {
        pantalla("escritorio");
        act(() => raiz.render(ficha()));
        const fija = grupo();
        const franja = caja.querySelector('[data-slot="franja-ficha"]');
        expect(fija?.parentElement).toBe(franja);
        expect(fija?.className).toContain("lg:static");
        expect(fija?.className).toContain("lg:ml-auto");
        expect(reserva()).toBe("0px");
    });

    it("la acción se dibuja una sola vez (no una copia por tamaño de pantalla)", () => {
        pantalla("telefono");
        act(() => raiz.render(ficha()));
        expect(caja.querySelectorAll('[data-slot="accion-fija"]')).toHaveLength(1);
        expect([...caja.querySelectorAll("button")].filter((b) => b.textContent === "Programar visita")).toHaveLength(1);
    });

    it("al pasar a escritorio (o irse la ficha) deja de reservar espacio abajo", () => {
        pantalla("telefono");
        act(() => raiz.render(ficha()));
        expect(reserva()).not.toBe("0px");
        pantalla("escritorio");
        act(() => {
            window.dispatchEvent(new Event(EVENTO_ISLA));
        });
        expect(reserva()).toBe("0px");
        pantalla("telefono");
        act(() => {
            window.dispatchEvent(new Event(EVENTO_ISLA));
        });
        expect(reserva()).not.toBe("0px");
        act(() => raiz.render(ficha({ accion: false, mas: false })));
        expect(grupo()).toBeNull();
        expect(reserva()).toBe("0px");
    });

    it("sin acción ni «Más» no hay isla", () => {
        pantalla("telefono");
        act(() => raiz.render(ficha({ accion: false, mas: false })));
        expect(grupo()).toBeNull();
        expect(reserva()).toBe("");
    });

    it("si la acción no dibuja nada (sin permisos), la isla se oculta en lugar de quedar vacía", () => {
        pantalla("telefono");
        act(() => raiz.render(ficha()));
        expect(grupo()?.className).toContain("[&:not(:has(a,button))]:hidden");
    });

    it("solo con «Más» también va fija (es la única acción de la ficha)", () => {
        pantalla("telefono");
        act(() => raiz.render(ficha({ accion: false, mas: true })));
        expect(grupo()?.textContent).toBe("Más");
    });
});
