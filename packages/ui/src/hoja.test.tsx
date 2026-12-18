// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Boton } from "./componentes/boton";
import { Dialogo, DialogoContenido, DialogoPie } from "./componentes/dialogo";
import { PanelProtegido } from "./componentes/formulario-modal";
import { Hoja, HojaContenido } from "./componentes/hoja";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/*
 * Panel lateral (`HojaContenido`, `PanelProtegido`): el encabezado queda fijo, solo el cuerpo se
 * desplaza y las acciones van en la isla flotante de Iris (pedido del PM, dic. 2026: los botones
 * quedaban al final del contenido y solo se veían bajando; «debe seguir el diseño, tipo isla»).
 */

/** Las clases de la isla de acción (las de `PanelBarraAccion`), pegada abajo y separada de los bordes. */
function esIslaFlotante(elemento: HTMLElement | null) {
    const clases = elemento?.className ?? "";
    expect(clases).toContain("sticky");
    expect(clases).toContain("bottom-[max(0.75rem,env(safe-area-inset-bottom))]");
    expect(clases).toContain("mx-[calc(0.75rem-var(--hoja-px,1rem))]");
    expect(clases).toContain("mt-auto");
    expect(clases).toContain("rounded-[var(--iris-isla-radio)]");
    expect(clases).toContain("bg-[var(--iris-isla-fondo)]");
    expect(clases).toContain("shadow-[var(--iris-isla-sombra)]");
    expect(clases).toContain("border-[var(--iris-isla-borde)]");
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

const parte = (slot: string) => document.querySelector<HTMLElement>(`[data-slot="${slot}"]`);

describe("HojaContenido", () => {
    it("encabezado fijo, cuerpo que se desplaza y la isla de acciones pegada abajo dentro del cuerpo", () => {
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
        // El panel no se desplaza: solo el cuerpo.
        expect(hoja?.className).toContain("overflow-hidden");
        expect(hoja?.className).not.toContain("overflow-y-auto");
        expect([...(hoja?.children ?? [])]).toEqual([encabezado, cuerpo]);
        expect(encabezado?.className).toContain("flex-none");
        expect(encabezado?.textContent).toContain("Registrar visita");
        expect(cuerpo?.className).toMatch(/\bflex-1\b/);
        expect(cuerpo?.className).toContain("min-h-0");
        expect(cuerpo?.className).toContain("overflow-y-auto");
        expect(cuerpo?.className).toContain("px-[var(--hoja-px)]");
        expect(cuerpo?.className).toContain("[--hoja-px:1rem]");
        // La isla es lo último del cuerpo: el contenido pasa por debajo y al final queda encima de ella.
        expect(cuerpo?.lastElementChild).toBe(pie);
        esIslaFlotante(pie);
        expect(pie?.textContent).toBe("Guardar");
    });

    it("sin pie, el cuerpo deja su aire abajo", () => {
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
        expect(parte("hoja-cuerpo")?.className).toContain("pb-[max(1rem,env(safe-area-inset-bottom))]");
    });
});

describe("PanelProtegido", () => {
    it("el `DialogoPie` de un formulario es la isla flotante y sigue dentro del `<form>` (lo envía)", () => {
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
        expect(pie?.getAttribute("data-flotante")).toBe("true");
        expect(pie?.closest("form")).not.toBeNull();
        expect(pie?.closest('[data-slot="hoja-cuerpo"]')).not.toBeNull();
        esIslaFlotante(pie);
        // Sin hojas de estilo globales: las utilidades del formulario (`grid`, `sm:grid-cols-2`) mandan.
        expect(pie?.className).not.toContain("flex-col-reverse");
    });

    it("fuera de una hoja, `DialogoPie` sigue siendo la fila de botones del diálogo", () => {
        act(() =>
            raiz.render(
                <DialogoPie>
                    <Boton>Listo</Boton>
                </DialogoPie>,
            ),
        );
        const pie = parte("dialogo-pie");
        expect(pie?.getAttribute("data-flotante")).toBeNull();
        expect(pie?.className).toContain("flex-col-reverse");
        expect(pie?.className).not.toContain("sticky");
    });

    it("un modal abierto desde la hoja pinta su fila de botones, no la isla (el contexto cruza el portal)", () => {
        act(() =>
            raiz.render(
                <PanelProtegido open onOpenChange={() => undefined} titulo="Ficha">
                    <Dialogo open onOpenChange={() => undefined}>
                        <DialogoContenido titulo="Aprobar y registrar pago">
                            <DialogoPie>
                                <Boton>Aprobar</Boton>
                            </DialogoPie>
                        </DialogoContenido>
                    </Dialogo>
                </PanelProtegido>,
            ),
        );
        const pies = [...document.querySelectorAll<HTMLElement>('[data-slot="dialogo-pie"]')];
        expect(pies).toHaveLength(1);
        expect(pies[0]?.getAttribute("data-flotante")).toBeNull();
        expect(pies[0]?.className).toContain("flex-col-reverse");
    });

    it("acepta un pie en la ranura, en la isla", () => {
        act(() =>
            raiz.render(
                <PanelProtegido open onOpenChange={() => undefined} titulo="Detalle" pie={<Boton>Listo</Boton>}>
                    <p>Contenido</p>
                </PanelProtegido>,
            ),
        );
        const pie = parte("hoja-pie");
        expect(pie?.textContent).toBe("Listo");
        esIslaFlotante(pie);
    });
});
