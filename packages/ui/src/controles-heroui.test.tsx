import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Autocompletar } from "./componentes/autocompletar";
import { AvatarUsuario, inicialesDe } from "./componentes/avatar-usuario";
import { CampoBusqueda } from "./componentes/campo-busqueda";
import { Cargando } from "./componentes/cargando";
import { aNumero, CampoNumero, deNumero } from "./componentes/campo-numero";
import { asignarRef, conAvisoValor } from "./componentes/control-nativo";
import { Desplegable } from "./componentes/desplegable";
import { Interruptor } from "./componentes/interruptor";
import { ListaOpciones } from "./componentes/lista-opciones";
import { CampoSelector, leerOpciones, Selector } from "./componentes/selector";
import { Campo } from "./componentes/campo";
import { aHora, CampoFecha, CampoHora, deHora } from "./componentes/selector-fecha";

/*
 * Envoltorios de HeroUI que reemplazaron a controles nativos o hechos a mano (Select, DatePicker,
 * TimeField, NumberField, SearchField, Switch, Avatar, ListBox y ComboBox con opciones ricas).
 */

describe("puente con react-hook-form (control-nativo)", () => {
    it("avisa cuando alguien escribe `value` y manda el foco al control visible", () => {
        const escritos: string[] = [];
        let enfocado = 0;
        const input = { value: "", name: "prioridad", focus: () => undefined };
        const envuelto = conAvisoValor(
            input,
            (v) => escritos.push(v),
            () => (enfocado += 1),
        );
        envuelto.value = "alta";
        (envuelto as { value: unknown }).value = 3;
        (envuelto as { value: unknown }).value = null;
        expect(escritos).toEqual(["alta", "3", ""]);
        expect(input.value).toBeNull();
        expect(envuelto.name).toBe("prioridad");
        envuelto.focus();
        expect(enfocado).toBe(1);
    });

    it("asignarRef sirve con función y con objeto", () => {
        let recibido: string | null = "x";
        asignarRef<string>((v) => {
            recibido = v;
        }, null);
        expect(recibido).toBeNull();
        const objeto = { current: null as string | null };
        asignarRef(objeto, "a");
        expect(objeto.current).toBe("a");
        asignarRef<string>(undefined, "b");
    });
});

describe("Selector (HeroUI Select)", () => {
    it("lee las <option> de fragmentos, listas y condiciones, con su texto y si están deshabilitadas", () => {
        const tecnicos = [
            { id: 7, nombre: "Ana", codigo: "A1" },
            { id: 8, nombre: "Luis", codigo: "L2" },
        ];
        const opciones = leerOpciones(
            <>
                <option value="">Todos</option>
                {tecnicos.map((t) => (
                    <option key={t.id} value={t.id}>
                        {t.nombre} ({t.codigo})
                    </option>
                ))}
                {tecnicos.length > 5 ? <option value="x">Nunca</option> : null}
                <optgroup label="Otros">
                    <option disabled value="z">
                        Zeta
                    </option>
                    <option>Sin valor</option>
                </optgroup>
            </>,
        );
        expect(opciones).toEqual([
            { valor: "", texto: "Todos", deshabilitada: false },
            { valor: "7", texto: "Ana (A1)", deshabilitada: false },
            { valor: "8", texto: "Luis (L2)", deshabilitada: false },
            { valor: "z", texto: "Zeta", deshabilitada: true },
            { valor: "Sin valor", texto: "Sin valor", deshabilitada: false },
        ]);
    });

    it("tamaño sm y md, deshabilitado y el valor vacío como opción", () => {
        const chico = renderToStaticMarkup(
            <Selector aria-label="Estado" tamano="sm" value="" disabled>
                <option value="">Todos</option>
                <option value="a">A</option>
            </Selector>,
        );
        expect(chico).toMatch(/<button[^>]*data-valor=""[^>]*class="[^"]*\bh-8\b/);
        expect(chico).toMatch(/<button[^>]*disabled=""/);
        expect(chico).toContain(">Todos</span>");
        const normal = renderToStaticMarkup(
            <Selector aria-label="Estado" value="zz" placeholder="Elige el estado">
                <option value="a">A</option>
            </Selector>,
        );
        expect(normal).toMatch(/<button[^>]*class="[^"]*\bh-10\b/);
        // Un valor que no está entre las opciones muestra el texto de ayuda.
        expect(normal).toContain("Elige el estado");
    });

    it("CampoSelector: ayuda enlazada y el input oculto con el name de register", () => {
        const html = renderToStaticMarkup(
            <CampoSelector id="c" etiqueta="Cuadrilla" ayuda="La que atiende la zona" name="cuadrillaId" defaultValue="2">
                <option value="1">Norte</option>
                <option value="2">Sur</option>
            </CampoSelector>,
        );
        expect(html).toMatch(/<button[^>]*aria-describedby="[^"]*c-ayuda/);
        expect(html).toContain('id="c-ayuda"');
        expect(html).toContain(">Sur</span>");
        expect(html).toMatch(/<input type="hidden" data-slot="valor-nativo" name="cuadrillaId" value="2"/);
    });
});

describe("CampoFecha y CampoHora (DatePicker y TimeField)", () => {
    it("convierte HH:MM de ida y vuelta (24 h)", () => {
        expect(aHora("08:30")?.hour).toBe(8);
        expect(aHora("17:05:00")?.minute).toBe(5);
        expect(aHora("24:00")).toBeNull();
        expect(aHora("8.30")).toBeNull();
        expect(aHora("")).toBeNull();
        expect(deHora(aHora("7:05"))).toBe("07:05");
        expect(deHora(null)).toBe("");
    });

    it("fecha con register: segmentos día/mes/año, error enlazado y el valor AAAA-MM-DD en el input oculto", () => {
        const html = renderToStaticMarkup(<CampoFecha id="f" etiqueta="Fecha" name="fecha" defaultValue="2026-11-20" error="Elige una fecha futura" />);
        expect(html).toContain('data-valor="2026-11-20"');
        expect(html).toMatch(/<input type="hidden" data-slot="valor-nativo" name="fecha" value="2026-11-20"/);
        expect(html.indexOf('data-type="day"')).toBeLessThan(html.indexOf('data-type="month"'));
        expect(html).toContain('aria-label="Abrir calendario"');
        expect(html).toMatch(/aria-describedby="[^"]*f-error/);
        expect(html).toContain("Elige una fecha futura");
    });

    it("hora: hora y minutos sin AM/PM, y vacía si no hay valor", () => {
        const html = renderToStaticMarkup(<CampoHora etiqueta="Hora" value="15:30" onChange={() => undefined} />);
        expect(html).toContain('data-type="hour"');
        expect(html).toContain('data-type="minute"');
        expect(html).not.toContain('data-type="dayPeriod"');
        expect(html).toContain(">15</span>");
        const vacia = renderToStaticMarkup(<CampoHora etiqueta="Hora" name="hora" />);
        expect(vacia).toMatch(/name="hora" value=""/);
    });

    it("se ven como `Campo`: la misma etiqueta, 40 px de alto, borde de error y el reloj en la hora", () => {
        const campo = renderToStaticMarkup(<Campo etiqueta="Texto" />);
        const etiquetaCampo = /<label class="([^"]*)"[^>]*data-slot="etiqueta"/.exec(campo)?.[1];
        for (const html of [
            renderToStaticMarkup(<CampoFecha etiqueta="Día" name="dia" error="Elige el día" />),
            renderToStaticMarkup(<CampoHora etiqueta="Hora" name="hora" error="Elige la hora" />),
        ]) {
            const etiqueta = /<(?:label|span) class="([^"]*)"[^>]*data-slot="etiqueta"/.exec(html)?.[1];
            expect(etiqueta).toBeDefined();
            expect(etiqueta).toBe(etiquetaCampo);
            expect(html).toMatch(/class="[^"]*iris-grupo-segmentos[^"]*h-10[^"]*shadow-none[^"]*data-\[invalid=true\]:border-error/);
            expect(html).toMatch(/data-invalid="true"/);
        }
        const hora = renderToStaticMarkup(<CampoHora etiqueta="Hora" name="hora" />);
        expect(hora).toMatch(/<svg(?=[^>]*lucide-clock)(?=[^>]*aria-hidden="true")/);
        expect(hora).not.toContain('data-invalid="true"');
    });
});

describe("CampoNumero (NumberField)", () => {
    it("texto del formulario ↔ número", () => {
        expect(aNumero("250.5")).toBe(250.5);
        expect(aNumero("")).toBeNull();
        expect(aNumero("abc")).toBeNull();
        expect(deNumero(199.99)).toBe("199.99");
        expect(deNumero(Number.NaN)).toBe("");
        expect(deNumero(null)).toBe("");
    });

    it("con pasos: botones − y + con íconos de Lucide; el monto sin pasos", () => {
        const cantidad = renderToStaticMarkup(<CampoNumero etiqueta="Cantidad" conPasos name="cantidad" defaultValue="2" />);
        expect(cantidad).toContain("lucide-minus");
        expect(cantidad).toContain("lucide-plus");
        expect(cantidad).toContain('data-slot="campo-numero"');
        expect(cantidad).toMatch(/<label[^>]*>Cantidad<\/label>/);
        expect(cantidad).toMatch(/name="cantidad" value="2"/);
        const monto = renderToStaticMarkup(<CampoNumero etiqueta="Precio unitario" name="precio" />);
        expect(monto).not.toContain("lucide-plus");
    });
});

describe("CampoBusqueda (SearchField)", () => {
    it("input de búsqueda con su etiqueta (visible u oculta) y la lupa de Lucide", () => {
        const html = renderToStaticMarkup(<CampoBusqueda etiqueta="Buscar" etiquetaVisible={false} valor="fibra" alCambiar={() => undefined} placeholder="Número o asunto" />);
        expect(html).toMatch(/<input[^>]*type="search"/);
        expect(html).toMatch(/class="[^"]*sr-only[^"]*"[^>]*>Buscar|>Buscar<\/span>/);
        expect(html).toContain("sr-only");
        expect(html).toContain("lucide-search");
        expect(html).toContain('value="fibra"');
    });
});

describe("Interruptor (Switch)", () => {
    it("un checkbox real con role switch, marcado por defecto y con ayuda", () => {
        const html = renderToStaticMarkup(<Interruptor id="s" etiqueta="Todo el día" ayuda="Sin hora de inicio ni fin" defaultChecked name="todoElDia" />);
        expect(html).toMatch(/<input[^>]*id="s"[^>]*role="switch"|<input[^>]*role="switch"[^>]*id="s"/);
        expect(html).toMatch(/<input[^>]*checked=""/);
        expect(html).toMatch(/name="todoElDia"/);
        expect(html).toContain("Todo el día");
        expect(html).toContain('id="s-ayuda"');
        expect(html).toMatch(/<input[^>]*aria-describedby="[^"]*s-ayuda/);
        // El input cubre la etiqueta (clic en cualquier parte, como la casilla).
        expect(html).toContain("iris-entrada-cubierta");
    });
});

describe("AvatarUsuario (Avatar)", () => {
    it("iniciales y el Avatar de HeroUI, decorativo", () => {
        expect(inicialesDe("Ana López")).toBe("AL");
        expect(inicialesDe("María José Pérez Cux")).toBe("MC");
        expect(inicialesDe("iris")).toBe("I");
        expect(inicialesDe("  ")).toBe("?");
        const html = renderToStaticMarkup(<AvatarUsuario nombre="Luis Pérez" />);
        expect(html).toMatch(/class="avatar\b/);
        expect(html).toContain('aria-hidden="true"');
        expect(html).toContain("LP");
    });
});

describe("ListaOpciones (ListBox) y Autocompletar con opciones ricas", () => {
    it("ListaOpciones es un listbox con su nombre y opciones con contenido propio", () => {
        const html = renderToStaticMarkup(
            <ListaOpciones
                etiqueta="Servicios del cliente"
                opciones={[
                    { valor: "1", texto: "Fibra 100", contenido: <span>Fibra 100 · Activo</span> },
                    { valor: "2", texto: "Radio 10", contenido: <span>Radio 10 · Suspendido</span>, deshabilitada: true },
                ]}
                alElegir={() => undefined}
            />,
        );
        expect(html).toMatch(/role="listbox"[^>]*aria-label="Servicios del cliente"|aria-label="Servicios del cliente"[^>]*role="listbox"/);
        expect(html.match(/role="option"/g)).toHaveLength(2);
        expect(html).toContain("Radio 10 · Suspendido");
        expect(html).toMatch(/aria-disabled="true"/);
    });

    it("ListaOpciones en filas: sin caja por opción, separadas con una línea", () => {
        const opciones = [{ valor: "1", texto: "Uno", contenido: "Uno" }];
        const filas = renderToStaticMarkup(<ListaOpciones etiqueta="Clientes" variante="filas" opciones={opciones} alElegir={() => undefined} />);
        expect(filas).toContain("divide-separador");
        expect(filas).not.toContain("rounded-md border border-border");
        const tarjetas = renderToStaticMarkup(<ListaOpciones etiqueta="Clientes" opciones={opciones} alElegir={() => undefined} />);
        expect(tarjetas).toContain("rounded-md border border-border");
        // La fila con su vista rápida abierta queda resaltada.
        const activa = renderToStaticMarkup(<ListaOpciones etiqueta="Clientes" variante="filas" activa={opciones[0]?.valor ?? null} opciones={opciones} alElegir={() => undefined} />);
        expect(activa.match(/data-activa="true"/g)).toHaveLength(1);
    });

    it("Autocompletar con lupa, texto controlado y límite de caracteres", () => {
        const html = renderToStaticMarkup(
            <Autocompletar
                etiqueta="Cliente en Argos"
                opciones={[{ valor: "1", etiqueta: "Ana Morales", contenido: <span>Ana Morales · CL-0503</span> }]}
                valor={null}
                alCambiar={() => undefined}
                alBuscar={() => undefined}
                texto="Ana"
                conLupa
                maxLength={100}
                cargando
            />,
        );
        expect(html).toMatch(/<input[^>]*role="combobox"/);
        expect(html).toContain('value="Ana"');
        expect(html).toMatch(/maxLength="100"|maxlength="100"/);
        expect(html).toContain("lucide-search");
    });
});

describe("Desplegable (Disclosure)", () => {
    it("es un botón con `aria-expanded` dentro de un encabezado, cerrado por omisión, con el chevron de Lucide", () => {
        const html = renderToStaticMarkup(<Desplegable titulo="Avanzado">Puerto 5039</Desplegable>);
        expect(html).toContain('class="disclosure');
        expect(html).toMatch(/<h3[^>]*>/);
        expect(html).toMatch(/<button[^>]*aria-expanded="false"/);
        expect(html).toContain("lucide-chevron-down");
        expect(html).toContain("Avanzado");
        const abierto = renderToStaticMarkup(
            <Desplegable titulo="Avanzado" abierto nivel={2}>
                Puerto 5039
            </Desplegable>,
        );
        expect(abierto).toMatch(/<h2[^>]*>/);
        expect(abierto).toMatch(/<button[^>]*aria-expanded="true"/);
    });
});

describe("Cargando (Spinner)", () => {
    it("anuncia su texto; decorativo queda oculto para lectores y del tamaño pedido", () => {
        const html = renderToStaticMarkup(<Cargando visible texto="Preparando el PDF…" />);
        expect(html).toContain('role="status"');
        expect(html).toContain("Preparando el PDF…");
        const deco = renderToStaticMarkup(<Cargando decorativo tamano="lg" />);
        expect(deco).not.toContain('role="status"');
        expect(deco).toMatch(/^<span aria-hidden="true"/);
        expect(deco).toContain("size-7");
    });
});
