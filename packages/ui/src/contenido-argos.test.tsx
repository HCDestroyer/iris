// Contenido y formularios con el estilo de los tableros de Argos (NuevoClientes, OperFacturas,
// RedRouters, RedRoutersMovil, NuevoClienteFicha y Formularios): listas, tablas, indicadores,
// contadores que filtran, franja de la ficha, secciones del formulario, ancho y obligatorios.
import { Plug } from "lucide-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CampoArea } from "./componentes/area-texto";
import { Campo } from "./componentes/campo";
import { clasesAncho, ContenidoPagina, FormularioPagina, SeccionFormulario } from "./componentes/formulario-pagina";
import { FranjaFicha } from "./componentes/franja-ficha";
import { ContadoresFiltro } from "./componentes/grupo-segmentado";
import { FilaLista } from "./componentes/lista-filas";
import { PanelIndicador } from "./componentes/panel-indicador";
import { Tabla, TablaCelda, TablaCuerpo, TablaEncabezado, TablaFila, TablaTitulo } from "./componentes/tabla";

const nada = () => undefined;

describe("contenido como los tableros de Argos", () => {
    it("FilaLista: hover y mano solo si la fila hace algo; cifras a la derecha; ícono de 38 px", () => {
        const conEnlace = renderToStaticMarkup(<FilaLista titulo="TK-1" href="/tickets/1" extremo={<span>Q 250.00</span>} icono={Plug} />);
        expect(conEnlace).toContain('data-clicable="true"');
        expect(conEnlace).toContain("hover:bg-fila-hover");
        expect(conEnlace).toContain("cursor-pointer");
        expect(conEnlace).toContain("tabular-nums sm:text-right");
        expect(conEnlace).toContain("size-[2.375rem]");
        const quieta = renderToStaticMarkup(<FilaLista titulo="Solo se lee" />);
        expect(quieta).not.toContain("hover:bg-fila-hover");
        expect(quieta).not.toContain("cursor-pointer");
    });

    it("Tabla sin caja propia, cabecera gris de borde a borde y hover solo en filas clicables", () => {
        const html = renderToStaticMarkup(
            <Tabla>
                <TablaEncabezado>
                    <TablaFila>
                        <TablaTitulo>Cliente</TablaTitulo>
                        <TablaTitulo className="text-right">Saldo</TablaTitulo>
                    </TablaFila>
                </TablaEncabezado>
                <TablaCuerpo>
                    <TablaFila onClick={nada}>
                        <TablaCelda>Ana</TablaCelda>
                        <TablaCelda className="text-right">Q 0.00</TablaCelda>
                    </TablaFila>
                    <TablaFila>
                        <TablaCelda>Luis</TablaCelda>
                        <TablaCelda className="text-right">Q 5.00</TablaCelda>
                    </TablaFila>
                </TablaCuerpo>
            </Tabla>,
        );
        expect(html).toContain("rounded-none border-0 bg-transparent p-0 shadow-none");
        expect(html).toMatch(/<thead[^>]*bg-cabecera-tabla/);
        expect(html).toMatch(/<th[^>]*bg-cabecera-tabla[^>]*uppercase/);
        expect(html.match(/hover:bg-fila-hover/g)).toHaveLength(1);
        // `data-clicable` vale con booleano, texto o presente; `false` lo apaga.
        const fila = (props: Record<string, unknown>) => renderToStaticMarkup(<table><tbody><TablaFila {...props} /></tbody></table>);
        for (const valor of [true, "true", ""]) expect(fila({ "data-clicable": valor })).toContain("hover:bg-fila-hover");
        for (const valor of [false, "false", undefined]) expect(fila({ "data-clicable": valor })).not.toContain("hover:bg-fila-hover");
    });

    it("ContadoresFiltro: pastillas con su cifra, la elegida en índigo sólido", () => {
        const html = renderToStaticMarkup(
            <ContadoresFiltro
                etiqueta="Filtrar por estado"
                valor="todos"
                alCambiar={nada}
                opciones={[
                    { valor: "todos", etiqueta: "Todos", contador: 1284 },
                    { valor: "al_dia", etiqueta: "Al día", contador: 1102 },
                ]}
            />,
        );
        expect(html).toContain('data-variante="filtros"');
        expect(html).toContain('role="radiogroup"');
        expect(html).toContain("data-selected:bg-primary");
        expect(html).toContain("rounded-full border border-border");
        expect(html).toMatch(/aria-checked="true"[^>]*>[\s\S]*?Todos/);
    });

    it("PanelIndicador y contadores de la ficha: panel gris sin borde", () => {
        const panel = renderToStaticMarkup(<PanelIndicador etiqueta="Saldo" valor="Q 400.00" detalle="2 facturas vencidas" icono={Plug} tono="peligro" />);
        expect(panel).toContain("bg-indicador");
        expect(panel).not.toMatch(/\bborder\b/);
        expect(panel).toContain("tabular-nums");
        const franja = renderToStaticMarkup(<FranjaFicha titulo="José López" contadores={[{ etiqueta: "Saldo", valor: "Q 400.00" }]} />);
        expect(franja).toMatch(/data-slot="indicador" class="[^"]*bg-indicador/);
        expect(franja).toContain("rounded-[var(--iris-isla-radio)]");
    });
});

describe("formularios como el tablero Formularios de Argos", () => {
    it("FormularioPagina: secciones en una tarjeta separadas por línea, con título y frase de ayuda", () => {
        const html = renderToStaticMarkup(
            <FormularioPagina titulo="Editar servicio" alEnviar={nada} ancho="formulario" tarjetaUnica>
                <SeccionFormulario titulo="Plan y precio" descripcion="Lo que se cobra cada mes">
                    <p>campos</p>
                </SeccionFormulario>
                <SeccionFormulario titulo="Equipo">
                    <p>campos</p>
                </SeccionFormulario>
            </FormularioPagina>,
        );
        expect(html).toMatch(/data-slot="secciones-formulario" class="surface-card[^"]*divide-y divide-separador/);
        // Dentro, las secciones no son tarjetas (un solo nivel de tarjeta).
        expect(html).not.toMatch(/data-slot="seccion-formulario" class="[^"]*surface-card/);
        expect(html).toContain("Lo que se cobra cada mes");
        expect(html).toContain("max-w-[var(--iris-ancho-formulario)]");
        // Sin cambios todavía, sin la marca «Cambios sin guardar».
        expect(html).not.toContain("Cambios sin guardar");
        // Suelta, la sección sigue siendo su propia tarjeta; sin `ancho`, el ancho de siempre.
        expect(renderToStaticMarkup(<SeccionFormulario titulo="Suelta">x</SeccionFormulario>)).toMatch(/class="[^"]*surface-card/);
        expect(renderToStaticMarkup(<FormularioPagina titulo="X" alEnviar={nada}>x</FormularioPagina>)).toContain("max-w-3xl");
        // `tituloOculto`: el título sigue (nombra al formulario) pero solo para lectores; sin él, nada cambia.
        const oculto = renderToStaticMarkup(
            <FormularioPagina titulo="Credenciales de Soporte" alEnviar={nada} tituloOculto>
                x
            </FormularioPagina>,
        );
        expect(oculto).toMatch(/<h1 id="[^"]+" class="sr-only">Credenciales de Soporte<\/h1>/);
        expect(renderToStaticMarkup(<FormularioPagina titulo="X" alEnviar={nada}>x</FormularioPagina>)).not.toContain("sr-only");
        // Con `tituloOculto` no queda nada oculto más que el h1: ni el «?», ni la marca, ni la descripción ni la acción.
        const todo = renderToStaticMarkup(
            <FormularioPagina titulo="Configurar" descripcion="Uso y cola" alEnviar={nada} tituloOculto sucio tarjetaUnica accionTitulo={<span>Acción del título</span>}>
                <SeccionFormulario titulo="Uso">x</SeccionFormulario>
            </FormularioPagina>,
        );
        expect(todo).not.toContain("Cambios sin guardar");
        expect(todo).not.toContain("Uso y cola");
        expect(todo).not.toContain("Acción del título");
        expect(todo).not.toContain("aria-describedby");
        expect(todo).not.toMatch(/data-slot="boton-manual"/);
    });

    it("sin que la persona toque nada, no hay marca «Cambios sin guardar» (lo que la pantalla ajusta sola no cuenta)", () => {
        const html = renderToStaticMarkup(
            <FormularioPagina titulo="Editar servicio" alEnviar={nada} sucio tarjetaUnica>
                <SeccionFormulario titulo="Plan">x</SeccionFormulario>
            </FormularioPagina>,
        );
        expect(html).not.toContain("Cambios sin guardar");
    });

    it("por omisión (sin `tarjetaUnica`) se ve como siempre: cada sección su tarjeta y sin la marca", () => {
        const html = renderToStaticMarkup(
            <FormularioPagina titulo="Nuevo buzón" alEnviar={nada} sucio>
                <SeccionFormulario titulo="Recibir">x</SeccionFormulario>
                <div data-testid="otro-hijo">sin sección</div>
            </FormularioPagina>,
        );
        expect(html).not.toContain('data-slot="secciones-formulario"');
        expect(html).toMatch(/data-slot="seccion-formulario" class="[^"]*surface-card/);
        expect(html).not.toContain("Cambios sin guardar");
        // Los hijos que no son secciones quedan sueltos, como antes (no dentro de una tarjeta).
        expect(html).toMatch(/<form[^>]*>[\s\S]*?<div data-testid="otro-hijo">/);
        expect(html).toContain("max-w-3xl");
    });

    it("ContenidoPagina: formulario ~720, lectura ~960 y completo a lo ancho (por omisión)", () => {
        expect(clasesAncho("formulario")).toContain("max-w-[var(--iris-ancho-formulario)]");
        expect(clasesAncho("lectura")).toContain("max-w-[var(--iris-ancho-lectura)]");
        expect(clasesAncho("completo")).toBe("w-full");
        expect(renderToStaticMarkup(<ContenidoPagina>x</ContenidoPagina>)).toContain('data-ancho="completo"');
    });

    it("campos: asterisco en los obligatorios y el error con su ícono", () => {
        expect(renderToStaticMarkup(<CampoArea etiqueta="Motivo" required />)).toMatch(/<label[^>]*label--required/);
        expect(renderToStaticMarkup(<Campo etiqueta="Nombre" required />)).toMatch(/data-required="true"/);
        expect(renderToStaticMarkup(<CampoArea etiqueta="Nota" />)).not.toContain("label--required");
        expect(renderToStaticMarkup(<Campo etiqueta="Precio" error="Debe ser mayor que cero" />)).toMatch(/data-slot="error"[^>]*>.*<svg[\s\S]*Debe ser mayor que cero/);
    });
});
