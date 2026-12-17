// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Boton } from "./componentes/boton";
import { DialogoPie } from "./componentes/dialogo";
import { PanelProtegido } from "./componentes/formulario-modal";
import { Hoja, HojaContenido } from "./componentes/hoja";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/*
 * Panel lateral (`HojaContenido`, `PanelProtegido`): el encabezado y el pie de acciones quedan
 * fijos y solo el cuerpo se desplaza (pedido del PM, dic. 2026: los botones quedaban al final del
 * contenido y solo se veían bajando).
 */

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

const parte = (slot: string) => document.querySelector<HTMLElement>(`[data-slot="${slot}"]`);

describe("HojaContenido", () => {
    it("encabezado fijo, cuerpo que se desplaza y pie fijo fuera del cuerpo, con la zona segura", () => {
        act(() =>
            raiz.render(
                <Hoja open onOpenChange={() => undefined}>
                    <HojaContenido titulo="Registrar visita" lado="derecha" pie={<Boton>Guardar</Boton>}>
                        <p>Contenido largo</p>
                    </HojaContenido>
                </Hoja>,
            ),
        );
        const hoja = parte("hoja");
        const encabezado = parte("hoja-encabezado");
        const cuerpo = parte("hoja-cuerpo");
        const pie = parte("hoja-pie");
        expect(hoja).not.toBeNull();
        // El panel no se desplaza: solo el cuerpo.
        expect(hoja?.className).toContain("overflow-hidden");
        expect(hoja?.className).not.toContain("overflow-y-auto");
        expect(hoja?.className).toContain("flex-col");
        // Tres franjas, en orden y hermanas: el pie no está dentro de lo que se desplaza.
        expect([...(hoja?.children ?? [])]).toEqual([encabezado, cuerpo, pie]);
        expect(encabezado?.className).toContain("flex-none");
        expect(encabezado?.textContent).toContain("Registrar visita");
        expect(cuerpo?.className).toMatch(/\bflex-1\b/);
        expect(cuerpo?.className).toContain("min-h-0");
        expect(cuerpo?.className).toContain("overflow-y-auto");
        expect(cuerpo?.textContent).toBe("Contenido largo");
        expect(pie?.className).toContain("flex-none");
        expect(pie?.className).toContain("env(safe-area-inset-bottom)");
        expect(pie?.textContent).toBe("Guardar");
    });

    it("sin pie, el cuerpo deja la zona segura abajo", () => {
        act(() =>
            raiz.render(
                <Hoja open onOpenChange={() => undefined}>
                    <HojaContenido titulo="Más">
                        <p>Menú</p>
                    </HojaContenido>
                </Hoja>,
            ),
        );
        expect(parte("hoja-pie")).toBeNull();
        expect(parte("hoja-cuerpo")?.className).toContain("env(safe-area-inset-bottom)");
    });
});

describe("PanelProtegido", () => {
    it("el `DialogoPie` de un formulario queda dentro del `<form>` (lo envía) y en el cuerpo que se desplaza", () => {
        act(() =>
            raiz.render(
                <PanelProtegido open onOpenChange={() => undefined} titulo="Programar visita">
                    <form>
                        <p>Campos</p>
                        <DialogoPie>
                            <Boton type="submit">Programar</Boton>
                        </DialogoPie>
                    </form>
                </PanelProtegido>,
            ),
        );
        const pie = parte("dialogo-pie");
        expect(pie).not.toBeNull();
        expect(pie?.closest("form")).not.toBeNull();
        expect(pie?.closest('[data-slot="hoja-cuerpo"]')).not.toBeNull();
    });

    it("la hoja de estilos pega ese pie abajo: sticky, al fondo y con la zona segura", () => {
        const css = readFileSync(path.resolve(__dirname, "estilos/estilos.css"), "utf8").replace(/\s+/g, " ");
        const regla = /\[data-slot="hoja-cuerpo"\] \[data-slot="dialogo-pie"\] \{([^}]*)\}/.exec(css)?.[1] ?? "";
        expect(regla).toContain("position: sticky");
        expect(regla).toContain("bottom: 0");
        expect(regla).toContain("margin-top: auto");
        expect(regla).toContain("env(safe-area-inset-bottom)");
        expect(css).toMatch(/\[data-slot="hoja-cuerpo"\] > form \{[^}]*flex: 1 0 auto/);
    });

    it("acepta un pie en la ranura, fuera del cuerpo", () => {
        act(() =>
            raiz.render(
                <PanelProtegido open onOpenChange={() => undefined} titulo="Detalle" pie={<Boton>Listo</Boton>}>
                    <p>Contenido</p>
                </PanelProtegido>,
            ),
        );
        const pie = parte("hoja-pie");
        expect(pie?.textContent).toBe("Listo");
        expect(pie?.closest('[data-slot="hoja-cuerpo"]')).toBeNull();
    });
});
