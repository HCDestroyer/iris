// Isla dinámica (decisión del PM, dic. 2026; Argos IslaDinamica): solo existe cuando hay algo pendiente.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FormularioPagina, SeccionFormulario } from "./componentes/formulario-pagina";
import { BotonIsla, porcentajeProceso, ProveedorIslaDinamica, textoCambios, textoSeleccion, useCambiosPendientes, useSeleccionIsla, vistaIsla, type CambiosIsla, type ProcesoIsla, type SeleccionIsla } from "./componentes/isla-dinamica";

const nada = () => undefined;
const cambios: CambiosIsla = { cantidad: 2, enviando: false, formulario: "f1", alDescartar: nada };
const seleccion: SeleccionIsla = { cantidad: 5, acciones: <BotonIsla>Asignar…</BotonIsla>, alQuitar: nada };
const proceso: ProcesoIsla = { texto: "Generando 120 de 412", hecho: 120, total: 412 };

const mapa = <T,>(v?: T) => new Map<string, T>(v ? [["a", v]] : []);

describe("vistaIsla: prioridad", () => {
    it("sin nada pendiente no hay isla", () => {
        expect(vistaIsla({ cambios: mapa(), seleccion: mapa(), procesos: mapa(), guardado: null })).toBeNull();
    });

    it("manda lo que pide acción: cambios, luego selección; después «Guardado» y al final el proceso", () => {
        expect(vistaIsla({ cambios: mapa(cambios), seleccion: mapa(seleccion), procesos: mapa(proceso), guardado: { clave: 1 } })?.tipo).toBe("cambios");
        expect(vistaIsla({ cambios: mapa(), seleccion: mapa(seleccion), procesos: mapa(proceso), guardado: { clave: 1 } })?.tipo).toBe("seleccion");
        expect(vistaIsla({ cambios: mapa(), seleccion: mapa(), procesos: mapa(proceso), guardado: { clave: 1 } })?.tipo).toBe("guardado");
        expect(vistaIsla({ cambios: mapa(), seleccion: mapa(), procesos: mapa(proceso), guardado: null })?.tipo).toBe("proceso");
    });
});

describe("textos", () => {
    it("cambios, selección y avance", () => {
        expect(textoCambios(1)).toBe("1 cambio sin guardar");
        expect(textoCambios(3)).toBe("3 cambios sin guardar");
        expect(textoCambios(undefined)).toBe("Cambios sin guardar");
        expect(textoSeleccion(1)).toBe("1 seleccionado");
        expect(textoSeleccion(5)).toBe("5 seleccionados");
        expect(porcentajeProceso({ hecho: 120, total: 412 })).toBe(29);
        expect(porcentajeProceso({})).toBeNull();
        expect(porcentajeProceso({ hecho: 500, total: 412 })).toBe(100);
    });
});

/** La isla tal como la pinta el proveedor con lo que registran sus hijos (en el servidor, el primer render). */
function Con({ c, s }: { c?: CambiosIsla; s?: SeleccionIsla }) {
    useCambiosPendientes(c ?? null);
    useSeleccionIsla(s ?? null);
    return null;
}

describe("ProveedorIslaDinamica", () => {
    it("sin nada pendiente: una región de estado vacía y oculta (la isla no existe)", () => {
        const html = renderToStaticMarkup(
            <ProveedorIslaDinamica>
                <Con />
            </ProveedorIslaDinamica>,
        );
        expect(html).toMatch(/<div role="status" aria-live="polite" data-slot="isla-dinamica"/);
        expect(html).toContain("hidden");
        expect(html).not.toContain("isla-dinamica-capsula");
    });

    it("por encima del contenido y de los paneles laterales (z-40); en escritorio centrada sobre el área de trabajo", () => {
        const html = renderToStaticMarkup(<ProveedorIslaDinamica>{null}</ProveedorIslaDinamica>);
        expect(html).toContain("z-[45]");
        expect(html).toContain("lg:left-[var(--iris-marco-izquierda,1rem)]");
        expect(html).toContain("lg:bottom-6");
        // Teléfono: encima de la barra de navegación (o de la barra de acción).
        expect(html).toContain("calc(max(var(--iris-barra-navegacion,0px),var(--iris-barra-accion,0px))+0.5rem)");
    });
});

describe("FormularioPagina en el panel", () => {
    it("sin barra fija al pie ni marca junto al título: «Guardar» va en la isla; el `<form>` tiene su id para enviarlo desde ella", () => {
        const html = renderToStaticMarkup(
            <ProveedorIslaDinamica>
                <FormularioPagina titulo="Editar servicio" alEnviar={nada} sucio tarjetaUnica alDescartar={nada} barra={{ nota: "Al guardar, Iris avisa a Argos." }}>
                    <SeccionFormulario titulo="Plan">x</SeccionFormulario>
                </FormularioPagina>
            </ProveedorIslaDinamica>,
        );
        expect(html).not.toContain('data-slot="barra-guardar"');
        expect(html).not.toContain("Cambios sin guardar");
        expect(html).toMatch(/<form id="[^"]+"/);
        expect(html).toContain('data-isla="true"');
        // La nota de la barra queda como una línea al final del formulario.
        expect(html).toContain("Al guardar, Iris avisa a Argos.");
        // Sin tocar nada, la isla no existe.
        expect(html).not.toContain("isla-dinamica-capsula");
    });

    it("fuera del panel (sin proveedor) sigue la barra fija al pie", () => {
        const html = renderToStaticMarkup(
            <FormularioPagina titulo="Nuevo" alEnviar={nada} volverA="/x">
                <p>Campos</p>
            </FormularioPagina>,
        );
        expect(html).toContain('data-slot="barra-guardar"');
    });
});

describe("BotonIsla", () => {
    it("44 px en el teléfono, 36 px en escritorio; «Guardar» en índigo con su texto blanco; el foco se ve", () => {
        const html = renderToStaticMarkup(<BotonIsla tono="principal">Guardar</BotonIsla>);
        expect(html).toContain("h-11");
        expect(html).toContain("lg:h-9");
        expect(html).toContain("bg-[var(--iris-isla-dinamica-primario)]");
        expect(html).toContain("text-[var(--iris-isla-dinamica-primario-texto)]");
        expect(html).toContain("outline-[var(--iris-isla-dinamica-foco)]");
        const contorno = renderToStaticMarkup(<BotonIsla tono="contorno">Descartar</BotonIsla>);
        expect(contorno).toContain("border-[var(--iris-isla-dinamica-borde)]");
    });
});
