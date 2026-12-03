// Barra de navegación del teléfono (decisión del PM, dic. 2026): cápsula de vidrio abajo, no la isla dinámica.
import { Bell, ClipboardList, Ellipsis, LayoutDashboard, LifeBuoy } from "lucide-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BarraNavegacion, BotonBarra, DestinoBarra } from "./componentes/barra-navegacion";
import { Boton } from "./componentes/boton";
import { altoConIsla, PanelBarraAccion } from "./componentes/panel-barra-accion";

const barra = () =>
    renderToStaticMarkup(
        <BarraNavegacion etiqueta="Accesos rápidos">
            <DestinoBarra href="/" etiqueta="Inicio" icono={LayoutDashboard} actual />
            <DestinoBarra href="/tickets" etiqueta="Tickets" icono={LifeBuoy} contador={7} tonoContador="atencion" />
            <DestinoBarra href="/ordenes" etiqueta="Órdenes y tareas" etiquetaCorta="Órdenes" icono={ClipboardList} />
            <BotonBarra icono={Bell} etiqueta="Avisos" aria-label="Avisos: 2 avisos sin leer" />
            <BotonBarra icono={Ellipsis} etiqueta="Más" />
        </BarraNavegacion>,
    );

describe("BarraNavegacion", () => {
    it("cápsula de vidrio a 12 px de los bordes y sobre el área segura, sin barra a todo el ancho y solo en el teléfono", () => {
        const html = barra();
        expect(html).toMatch(/<nav aria-label="Accesos rápidos" data-slot="barra-navegacion"/);
        expect(html).toContain("inset-x-3");
        expect(html).toContain("bottom-[max(0.75rem,env(safe-area-inset-bottom))]");
        expect(html).toContain("lg:hidden");
        for (const t of ["rounded-[var(--iris-isla-radio)]", "bg-[var(--iris-isla-fondo)]", "border-[var(--iris-isla-borde)]", "shadow-[var(--iris-isla-sombra)]", "[backdrop-filter:var(--iris-isla-desenfoque)]"]) {
            expect(html).toContain(t);
        }
        expect(html).not.toMatch(/[" ](inset-x-0|w-full|w-screen)[" ]/);
        // Ya no se compacta al desplazar.
        expect(html).not.toContain("compacta");
    });

    it("destinos con ícono y nombre corto, la pantalla abierta marcada y el punto con su número para lectores", () => {
        const html = barra();
        expect(html).toMatch(/<a [^>]*aria-label="Inicio"[^>]*aria-current="page"/);
        expect(html).toMatch(/aria-label="Tickets, 7"/);
        expect(html).toMatch(/>Órdenes<\/span>/);
        expect(html).toMatch(/data-slot="punto-barra"/);
        expect(html).toMatch(/aria-label="Avisos: 2 avisos sin leer"/);
        expect(html).toMatch(/title="Más"/);
        expect(html).toContain("min-h-14");
    });
});

describe("PanelBarraAccion sobre la barra de navegación", () => {
    it("va 8 px encima de la barra (o a 12 px del borde sin ella)", () => {
        const html = renderToStaticMarkup(
            <PanelBarraAccion etiqueta="Acción principal">
                <Boton>Crear</Boton>
            </PanelBarraAccion>,
        );
        expect(html).toContain("bottom-[max(max(0.75rem,env(safe-area-inset-bottom)),calc(var(--iris-barra-navegacion,0px)+0.5rem))]");
    });

    it("reserva su alto contando la barra de navegación", () => {
        const g = globalThis as unknown as { getComputedStyle: unknown; window: unknown };
        const antes = { getComputedStyle: g.getComputedStyle, window: g.window };
        g.window = { innerHeight: 844 };
        g.getComputedStyle = () => ({ display: "flex", position: "fixed" });
        const caja = { getBoundingClientRect: () => ({ top: 676, height: 68 }) } as unknown as HTMLElement;
        try {
            expect(altoConIsla(caja, 82)).toBe(68 + 82 + 8);
            expect(altoConIsla(caja, 0)).toBe(168);
            g.getComputedStyle = () => ({ display: "none", position: "fixed" });
            expect(altoConIsla(caja, 82)).toBe(0);
        } finally {
            g.getComputedStyle = antes.getComputedStyle;
            g.window = antes.window;
        }
    });
});
