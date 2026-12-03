// Isla dinámica (decisión del PM, dic. 2026): cápsula de vidrio abajo que se compacta al desplazar.
import { Bell, ClipboardList, Ellipsis, LayoutDashboard, LifeBuoy } from "lucide-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BotonIsla, DestinoIsla, IslaDinamica, siguienteEstadoIsla, type EstadoDesplazamiento } from "./componentes/isla-dinamica";
import { altoConIsla, PanelBarraAccion } from "./componentes/panel-barra-accion";
import { Boton } from "./componentes/boton";

const isla = (compacta: boolean, forma: "telefono" | "escritorio" = "telefono") =>
    renderToStaticMarkup(
        <IslaDinamica etiqueta="Accesos rápidos" forma={forma} compacta={compacta}>
            <DestinoIsla href="/" etiqueta="Inicio" icono={LayoutDashboard} actual />
            <DestinoIsla href="/tickets" etiqueta="Tickets" icono={LifeBuoy} contador={7} tonoContador="atencion" />
            <DestinoIsla href="/ordenes" etiqueta="Órdenes y tareas" etiquetaCorta="Órdenes" icono={ClipboardList} />
            <BotonIsla icono={Bell} etiqueta="Avisos" aria-label="Avisos: 2 avisos sin leer" punto="peligro" />
            <BotonIsla icono={Ellipsis} etiqueta="Más" />
        </IslaDinamica>,
    );

describe("IslaDinamica", () => {
    it("teléfono: cápsula de vidrio a 12 px de los bordes y sobre el área segura, sin barra a todo el ancho", () => {
        const html = isla(false);
        expect(html).toMatch(/<nav aria-label="Accesos rápidos" data-slot="isla-dinamica" data-forma="telefono"/);
        expect(html).toContain("inset-x-3");
        expect(html).toContain("bottom-[max(0.75rem,env(safe-area-inset-bottom))]");
        for (const t of ["rounded-[var(--iris-isla-radio)]", "bg-[var(--iris-isla-fondo)]", "border-[var(--iris-isla-borde)]", "shadow-[var(--iris-isla-sombra)]", "[backdrop-filter:var(--iris-isla-desenfoque)]"]) {
            expect(html).toContain(t);
        }
        // Sin fondo de barra de borde a borde.
        expect(html).not.toMatch(/[" ](inset-x-0|w-full|w-screen)[" ]/);
        expect(html).not.toContain("data-compacta");
    });

    it("destinos con ícono y nombre corto, la pantalla abierta marcada y el punto con su número para lectores", () => {
        const html = isla(false);
        expect(html).toMatch(/<a [^>]*aria-label="Inicio"[^>]*aria-current="page"/);
        expect(html).toMatch(/aria-label="Tickets, 7"/);
        expect(html).toMatch(/>Órdenes<\/span>/);
        expect(html).toMatch(/data-slot="punto-isla"/);
        expect(html).toMatch(/aria-label="Avisos: 2 avisos sin leer"/);
        // Los botones llevan su globo (title) y la forma de un destino.
        expect(html).toMatch(/title="Más"/);
        expect(html).toContain("min-h-14");
    });

    it("compacta: solo íconos (el nombre queda para lectores), más baja y más angosta", () => {
        const html = isla(true);
        expect(html).toMatch(/data-compacta="true"/);
        expect(html).toContain("max-w-[17.5rem]");
        expect(html).toContain("group-data-[compacta=true]/isla:sr-only");
        expect(html).toContain("group-data-[compacta=true]/isla:min-h-10");
        // Sin animación si la persona pidió menos movimiento.
        expect(html).toContain("motion-reduce:transition-none");
    });

    it("escritorio: centrada sobre el área de trabajo, del ancho de lo que lleva y con los botones en fila", () => {
        const html = isla(false, "escritorio");
        expect(html).toMatch(/data-forma="escritorio"/);
        expect(html).toContain("left-[calc((var(--iris-marco-izquierda,1rem)+100vw-1rem)/2)]");
        expect(html).toContain("-translate-x-1/2");
        expect(html).not.toContain("inset-x-3");
        expect(html).toContain("h-10");
    });

    it("la acción principal en la isla de escritorio va en índigo sólido", () => {
        const html = renderToStaticMarkup(
            <IslaDinamica etiqueta="Atajos" forma="escritorio">
                <BotonIsla icono={LifeBuoy} etiqueta="Nuevo ticket" principal />
            </IslaDinamica>,
        );
        expect(html).toContain("button--primary");
        expect(html).not.toContain("text-[var(--iris-texto-apagado)]");
    });
});

describe("siguienteEstadoIsla", () => {
    const pasos = (ys: number[]) => {
        let e: EstadoDesplazamiento = { compacta: false, ancla: 0 };
        return ys.map((y) => (e = siguienteEstadoIsla(e, y)).compacta);
    };

    it("se compacta al bajar más de 12 px y vuelve al subir más de 12 px", () => {
        expect(pasos([20, 30, 32, 60, 300, 295, 290, 280, 260])).toEqual([false, false, false, true, true, true, true, false, false]);
    });

    it("arriba del todo siempre está completa, aunque se haya bajado", () => {
        expect(pasos([400, 20])).toEqual([true, false]);
    });

    it("no parpadea con movimientos chicos en los dos sentidos", () => {
        expect(pasos([100, 108, 104, 110, 106])).toEqual([true, true, true, true, true]);
        expect(pasos([100, 108, 104, 110, 106].map((y) => y - 70))).toEqual([true, true, true, true, true]);
    });

    it("al subir con la isla completa, la medida empieza desde el punto más alto", () => {
        // Sube de 500 a 200 (completa) y luego baja 10: no se compacta todavía; 20, sí.
        let e: EstadoDesplazamiento = { compacta: false, ancla: 500 };
        e = siguienteEstadoIsla(e, 200);
        expect(siguienteEstadoIsla(e, 210).compacta).toBe(false);
        expect(siguienteEstadoIsla(e, 220).compacta).toBe(true);
    });
});

describe("PanelBarraAccion sobre la isla dinámica", () => {
    it("va 8 px encima de la isla (o a 12 px del borde sin ella) y la sigue al compactarse", () => {
        const html = renderToStaticMarkup(
            <PanelBarraAccion etiqueta="Acción principal">
                <Boton>Crear</Boton>
            </PanelBarraAccion>,
        );
        expect(html).toContain("bottom-[max(max(0.75rem,env(safe-area-inset-bottom)),calc(var(--iris-isla-inferior,0px)+0.5rem))]");
        expect(html).toContain("transition-[bottom]");
        expect(html).toContain("motion-reduce:transition-none");
    });

    it("reserva su alto contando la isla a tamaño completo (no cambia mientras la isla se compacta)", () => {
        const g = globalThis as unknown as { getComputedStyle: unknown; window: unknown };
        const antes = { getComputedStyle: g.getComputedStyle, window: g.window };
        g.window = { innerHeight: 844 };
        g.getComputedStyle = () => ({ display: "flex", position: "fixed" });
        // Barra de 68 px cuya parte de arriba está en 676 (la isla compactada la bajó).
        const caja = { getBoundingClientRect: () => ({ top: 676, height: 68 }) } as unknown as HTMLElement;
        try {
            expect(altoConIsla(caja, 82)).toBe(68 + 82 + 8);
            // Sin isla: lo que mide desde el borde, como antes.
            expect(altoConIsla(caja, 0)).toBe(168);
            g.getComputedStyle = () => ({ display: "none", position: "fixed" });
            expect(altoConIsla(caja, 82)).toBe(0);
        } finally {
            g.getComputedStyle = antes.getComputedStyle;
            g.window = antes.window;
        }
    });
});
