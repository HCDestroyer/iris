// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BotonManual } from "./componentes/boton-manual";
import { PanelAyuda, ProveedorAyuda, type PropsRenderAyuda } from "./componentes/panel-ayuda";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** `matchMedia` falso: escritorio (desde `sm`) o teléfono. */
function pantalla(escritorio: boolean) {
    vi.stubGlobal(
        "matchMedia",
        vi.fn((consulta: string) => ({
            matches: escritorio,
            media: consulta,
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
        })),
    );
}

function Ayuda({ clave, abierto, alCerrar }: PropsRenderAyuda) {
    return (
        <PanelAyuda abierto={abierto} alCerrar={alCerrar} titulo={`Sección ${clave}`} pie={<a href={`/manual/${clave}`}>Abrir el manual completo</a>}>
            <p>Contenido de {clave}</p>
        </PanelAyuda>
    );
}

function App({ ruta, children }: { ruta: string; children?: ReactNode }) {
    return (
        <ProveedorAyuda ruta={ruta} renderizar={(p) => <Ayuda {...p} />}>
            <BotonManual clave="tickets/lista" />
            {children}
        </ProveedorAyuda>
    );
}

let contenedor: HTMLDivElement;
let raiz: Root;

beforeEach(() => {
    contenedor = document.createElement("div");
    document.body.append(contenedor);
    raiz = createRoot(contenedor);
    vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => {
        f(0);
        return 0;
    });
});

afterEach(() => {
    act(() => raiz.unmount());
    contenedor.remove();
    vi.unstubAllGlobals();
});

const boton = () => document.querySelector<HTMLElement>('[data-slot="boton-manual"]');
const panel = () => document.querySelector<HTMLElement>('[data-slot="panel-ayuda"]');

describe("BotonManual con ProveedorAyuda (ayuda en contexto)", () => {
    it("sin proveedor sigue siendo un enlace al manual; con proveedor, un botón que abre un diálogo", () => {
        expect(renderToStaticMarkup(<BotonManual clave="tickets/lista" />)).toMatch(/<a[^>]*href="\/manual\/tickets\/lista"/);
        const html = renderToStaticMarkup(<App ruta="/tickets" />);
        expect(html).toMatch(/<button[^>]*aria-label="Manual de esta pantalla"/);
        expect(html).toContain('aria-haspopup="dialog"');
        expect(html).toContain('aria-expanded="false"');
        expect(html).not.toMatch(/ href=/);
        // Nada de la ayuda antes del primer «?».
        expect(html).not.toContain("panel-ayuda");
    });

    it("escritorio: panel lateral sin telón con la sección; Escape la cierra y el foco vuelve al «?»", () => {
        pantalla(true);
        act(() => raiz.render(<App ruta="/tickets" />));
        act(() => boton()?.click());
        const abierto = panel();
        expect(abierto).not.toBeNull();
        expect(abierto?.getAttribute("role")).toBe("dialog");
        expect(abierto?.getAttribute("aria-modal")).toBe("false");
        expect(abierto?.getAttribute("aria-label")).toBe("Ayuda: Sección tickets/lista");
        expect(abierto?.textContent).toContain("Contenido de tickets/lista");
        expect(abierto?.querySelector("a")?.getAttribute("href")).toBe("/manual/tickets/lista");
        expect(boton()?.getAttribute("aria-expanded")).toBe("true");
        // Sin telón.
        expect(document.querySelector(".drawer__backdrop")).toBeNull();
        // El foco entra al panel (a «Cerrar la ayuda»).
        expect(document.activeElement?.getAttribute("aria-label")).toBe("Cerrar la ayuda");

        act(() => {
            document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        });
        expect(panel()).toBeNull();
        expect(document.activeElement).toBe(boton());
    });

    it("«Cerrar la ayuda» la cierra y el foco vuelve al «?»", () => {
        pantalla(true);
        act(() => raiz.render(<App ruta="/tickets" />));
        act(() => boton()?.click());
        act(() => document.querySelector<HTMLElement>('[aria-label="Cerrar la ayuda"]')?.click());
        expect(panel()).toBeNull();
        expect(document.activeElement).toBe(boton());
    });

    it("al cambiar de ruta se cierra", () => {
        pantalla(true);
        act(() => raiz.render(<App ruta="/tickets" />));
        act(() => boton()?.click());
        expect(panel()).not.toBeNull();
        act(() => raiz.render(<App ruta="/ordenes" />));
        expect(panel()).toBeNull();
    });

    it("teléfono: hoja que sube desde abajo, modal, con su asa y «Cerrar la ayuda»", () => {
        pantalla(false);
        act(() => raiz.render(<App ruta="/campo" />));
        act(() => boton()?.click());
        const hoja = panel();
        expect(hoja).not.toBeNull();
        expect(hoja?.getAttribute("data-hoja")).toBe("inferior");
        expect(hoja?.getAttribute("aria-label")).toBe("Ayuda: Sección tickets/lista");
        expect(hoja?.className).toContain("h-[92dvh]");
        expect(document.querySelector(".drawer__content--bottom")).not.toBeNull();
        expect(hoja?.querySelector('[aria-label="Cerrar la ayuda"]')).not.toBeNull();
        expect(hoja?.textContent).toContain("Contenido de tickets/lista");
    });
});
