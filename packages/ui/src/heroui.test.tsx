import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Aviso } from "./componentes/aviso";
import { Boton, variantesBoton } from "./componentes/boton";
import { Campo } from "./componentes/campo";
import { Entrada } from "./componentes/entrada";
import { BotonEnviar } from "./componentes/formulario-modal";
import { Cargando } from "./componentes/cargando";
import { Esqueleto } from "./componentes/esqueleto";
import { EstadoVacio } from "./componentes/estado-vacio";
import { InsigniaEstado } from "./componentes/insignia-estado";
import { unirProps } from "./componentes/ranura";
import { Selector } from "./componentes/selector";
import { Tabla, TablaCelda, TablaCuerpo, TablaFila } from "./componentes/tabla";
import { Tarjeta, TarjetaTitulo } from "./componentes/tarjeta";
import { CircleCheck } from "lucide-react";

const leer = (ruta: string) => readFileSync(fileURLToPath(new URL(ruta, import.meta.url)), "utf8");

describe("tema de Iris para HeroUI", () => {
    const tema = leer("./estilos/tema-heroui.css");

    it("cada color que usan los componentes de HeroUI apunta a un token de Iris (o a su alias de Horus)", () => {
        const requeridas = [
            "accent",
            "accent-foreground",
            "accent-hover",
            "focus",
            "background",
            "foreground",
            "muted",
            "default",
            "default-foreground",
            "surface",
            "overlay",
            "border",
            "separator",
            "success",
            "warning",
            "danger",
            "danger-foreground",
            "field-background",
            "field-border",
        ];
        for (const nombre of requeridas) {
            const declaracion = new RegExp(`--${nombre}:\\s*([^;]+);`).exec(tema);
            expect(declaracion, `falta --${nombre}`).not.toBeNull();
            expect(declaracion?.[1], `--${nombre} no usa un token --iris-* ni --hx-*`).toMatch(/--(iris|hx)-/);
        }
    });

    it("la marca es el índigo de Iris: accent, focus y link son el primario; el suave es índigo tenue", () => {
        expect(tema).toMatch(/--accent:\s*var\(--iris-primario\);/);
        expect(tema).toMatch(/--accent-foreground:\s*var\(--iris-sobre-primario\);/);
        expect(tema).toMatch(/--focus:\s*var\(--iris-primario\);/);
        expect(tema).toMatch(/--link:\s*var\(--iris-primario\);/);
        expect(tema).toMatch(/--accent-soft:\s*var\(--iris-primario-suave\);/);
    });

    it("ningún teal queda en el tema, los tokens ni los alias de Horus", () => {
        const tokens = leer("./estilos/iris-tokens.css");
        for (const teal of ["#0f766e", "#115e59", "#2dd4bf", "#14b8a6", "#042f2e", "#0d9488"]) {
            expect(tema.toLowerCase()).not.toContain(teal);
            expect(tokens.toLowerCase()).not.toContain(teal);
        }
        // Cada color de Horus que usa el código apunta a su token de Iris.
        for (const [hx, iris] of [
            ["primary", "primario"],
            ["on-primary", "sobre-primario"],
            ["bg-muted", "fondo"],
            ["card", "tarjeta"],
            ["border", "borde"],
            ["text", "texto"],
        ]) {
            expect(tokens).toMatch(new RegExp(`--hx-${hx}:\\s*var\\(--iris-${iris}\\);`));
        }
    });

    it("sin colores crudos: ningún hexadecimal en el tema", () => {
        expect(tema).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    });

    it("estilos.css importa HeroUI, luego los tokens de Horus, los de Iris y el tema (en ese orden)", () => {
        const estilos = leer("./estilos/estilos.css");
        const heroui = estilos.indexOf('@import "@heroui/styles"');
        const tokens = estilos.indexOf('@import "./horus-tokens.css"');
        const iris = estilos.indexOf('@import "./iris-tokens.css"');
        const temaHeroui = estilos.indexOf('@import "./tema-heroui.css"');
        expect(heroui).toBeGreaterThanOrEqual(0);
        expect(tokens).toBeGreaterThan(heroui);
        expect(iris).toBeGreaterThan(tokens);
        expect(temaHeroui).toBeGreaterThan(iris);
        // `muted` es de HeroUI (texto atenuado): Iris no lo redefine como fondo.
        expect(estilos).not.toMatch(/--color-muted:/);
    });

    it("lo flotante es sólido: `--iris-flotante`, sin vidrio ni desenfoque, y telón oscurecido", () => {
        // Blanco en claro, #18203A en oscuro (los dos opacos; el token cambia con el tema).
        expect(tema).toMatch(/--overlay:\s*var\(--iris-flotante\);/);
        expect(tema).toMatch(/--backdrop:\s*var\(--iris-telon\);/);
        expect(tema).not.toMatch(/--overlay:\s*var\(--hx-glass/);
        expect(tema).not.toMatch(/blur\(/);
        expect(tema).toMatch(/\.modal__backdrop,\s*\.alert-dialog__backdrop,\s*\.drawer__backdrop\s*\{\s*background-color:\s*var\(--backdrop\);/);
        // Ningún envoltorio usa el vidrio fuerte en lo flotante.
        for (const archivo of ["dialogo", "hoja", "panel-emergente", "menu-desplegable", "globo", "formulario-modal", "paleta-busqueda"]) {
            expect(leer(`./componentes/${archivo}.tsx`), archivo).not.toContain("glass-strong");
        }
    });

    it("los avisos tienen fondo tintado opaco por tono (mezclado con el lienzo, sin transparencia)", () => {
        const html = renderToStaticMarkup(<Aviso tono="error" titulo="No se pudo leer" />);
        expect(html).toContain("bg-[color-mix(in_oklab,var(--hx-error)_10%,var(--hx-bg))]");
        expect(html).not.toMatch(/bg-error\/10/);
    });

    it("la versión instalada de HeroUI es la fijada (v3)", () => {
        const requerir = createRequire(import.meta.url);
        const paquete = JSON.parse(readFileSync(requerir.resolve("@heroui/react/package.json"), "utf8")) as { version: string };
        expect(paquete.version).toMatch(/^3\./);
    });
});

describe("componentes de siempre, por dentro HeroUI", () => {
    it("Boton es un <button> nativo con las clases de HeroUI, en píldora", () => {
        const html = renderToStaticMarkup(
            <Boton title="Guardar cambios" data-testid="g">
                Guardar
            </Boton>,
        );
        expect(html).toMatch(/^<button[^>]*type="button"/);
        expect(html).toContain("button--primary");
        expect(html).toContain("rounded-full");
        expect(html).toContain('title="Guardar cambios"');
        expect(html).toContain('data-testid="g"');
        expect(html).toContain('data-slot="boton"');
    });

    it("Boton sin `type` dentro de un formulario es type=\"button\": no envía; BotonEnviar sí", () => {
        const html = renderToStaticMarkup(
            <form>
                <Boton>Filtros</Boton>
                <BotonEnviar>Guardar</BotonEnviar>
            </form>,
        );
        expect(html).toMatch(/<button[^>]*type="button"[^>]*>Filtros<\/button>/);
        expect(html).toMatch(/<button[^>]*type="submit"[^>]*>Guardar<\/button>/);
        expect(html.match(/type="submit"/g)).toHaveLength(1);
    });

    it("variantes de Iris → variantes de HeroUI (las de Argos: primario, fantasma, contorno, enlace y peligro)", () => {
        expect(variantesBoton({ variante: "primario" })).toContain("button--primary");
        expect(variantesBoton({ variante: "contorno" })).toContain("button--outline");
        expect(variantesBoton({ variante: "fantasma", tamano: "icono" })).toContain("button--icon-only");
        expect(variantesBoton({ variante: "fantasma" })).toContain("button--ghost");
        // Peligro: rojo sólido (solo para confirmar dentro de los modales de nivel 2 y 3).
        expect(variantesBoton({ variante: "peligro" })).toContain("button--danger");
        expect(variantesBoton({ variante: "peligro" })).not.toContain("button--outline");
        // `secundario` es el nombre viejo de `contorno`: se ve igual.
        const secundario = variantesBoton({ variante: "secundario", tamano: "sm" });
        expect(secundario).toContain("button--sm");
        expect(secundario).toContain("button--outline");
        expect(secundario.replace("button--sm", "button--md").replace(/h-8|px-3|md:h-8/g, "")).toBe(
            variantesBoton({ variante: "contorno" }).replace(/h-10|px-4|md:h-10/g, ""),
        );
        // Quien necesita otra forma pasa su `rounded-*` y gana.
        expect(renderToStaticMarkup(<Boton className="rounded-lg">x</Boton>)).not.toContain("rounded-full");
    });

    it("Boton asChild pasa estilo y props al hijo (p. ej. un enlace)", () => {
        const html = renderToStaticMarkup(
            <Boton asChild variante="contorno">
                <a href="/tickets">Tickets</a>
            </Boton>,
        );
        expect(html).toMatch(/^<a[^>]*href="\/tickets"/);
        expect(html).toContain("button--outline");
        expect(html).not.toContain("<button");
    });

    it("Ranura encadena manejadores (primero el del hijo) y respeta preventDefault", () => {
        const llamadas: string[] = [];
        const unidas = unirProps(
            { onClick: () => llamadas.push("ranura"), className: "a" },
            { onClick: (e: { defaultPrevented: boolean }) => llamadas.push(e.defaultPrevented ? "hijo-previene" : "hijo"), className: "b" },
        );
        (unidas.onClick as (e: { defaultPrevented: boolean }) => void)({ defaultPrevented: false });
        (unidas.onClick as (e: { defaultPrevented: boolean }) => void)({ defaultPrevented: true });
        expect(llamadas).toEqual(["hijo", "ranura", "hijo-previene"]);
        expect(unidas.className).toBe("a b");
    });

    it("Campo es el TextField de HeroUI con su Input y conserva etiqueta, ayuda y error enlazados", () => {
        const html = renderToStaticMarkup(<Campo id="c" etiqueta="Correo" error="Escribe un correo" ayuda="El de trabajo" />);
        expect(html).toMatch(/data-slot="textfield"|data-slot="campo"/);
        expect(html).toMatch(/class="[^"]*\btextfield\b/);
        expect(html).toMatch(/<label[^>]*for="c"/);
        expect(html).toMatch(/<input[^>]*id="c"/);
        expect(html).toMatch(/<input[^>]*class="[^"]*\binput\b/);
        expect(html).toMatch(/<input[^>]*aria-invalid="true"/);
        expect(html).toMatch(/<input[^>]*aria-describedby="c-ayuda c-error"/);
        expect(html).toMatch(/<input[^>]*data-slot="entrada"/);
    });

    it("contraseña: type y autoComplete llegan al <input> (gestores de contraseñas, como en DialogoReautenticar)", () => {
        const entrada = renderToStaticMarkup(<Entrada type="password" autoComplete="current-password" name="contrasena" />);
        expect(entrada).toMatch(/<input[^>]*type="password"/);
        expect(entrada).toMatch(/<input[^>]*autoComplete="current-password"|<input[^>]*autocomplete="current-password"/);
        expect(entrada).toMatch(/<input[^>]*name="contrasena"/);
        const campo = renderToStaticMarkup(<Campo etiqueta="Contraseña" type="password" autoComplete="current-password" />);
        expect(campo).toMatch(/<input[^>]*type="password"/);
        expect(campo).toMatch(/<input[^>]*autoComplete="current-password"|<input[^>]*autocomplete="current-password"/);
        const nueva = renderToStaticMarkup(<Campo etiqueta="Nueva contraseña" type="password" autoComplete="new-password" />);
        expect(nueva).toMatch(/autoComplete="new-password"|autocomplete="new-password"/);
    });

    it("Selector es el Select de HeroUI: botón con el valor y un input oculto para el formulario", () => {
        const html = renderToStaticMarkup(
            <Selector aria-label="Estado" name="estado" defaultValue="activos">
                <option value="">Todos</option>
                <option value="activos">Activos</option>
            </Selector>,
        );
        expect(html).toMatch(/class="select\b/);
        expect(html).toMatch(/<button[^>]*data-slot="select-trigger"[^>]*data-valor="activos"/);
        expect(html).toMatch(/aria-haspopup="listbox"/);
        expect(html).toContain("Activos");
        expect(html).toMatch(/<input type="hidden" data-slot="valor-nativo" name="estado" value="activos"/);
        // Chevron de Lucide, no el ícono de HeroUI.
        expect(html).toContain("lucide-chevron-down");
    });

    it("Tarjeta, Tabla, InsigniaEstado, Aviso, Esqueleto y EstadoVacio llevan las piezas de HeroUI", () => {
        expect(renderToStaticMarkup(<Tarjeta>x</Tarjeta>)).toMatch(/class="[^"]*\bcard\b[^"]*surface-card/);
        expect(
            renderToStaticMarkup(
                <Tarjeta>
                    <TarjetaTitulo>T</TarjetaTitulo>
                </Tarjeta>,
            ),
        ).toMatch(/<h2[^>]*card__title/);
        const tabla = renderToStaticMarkup(
            <Tabla aria-label="Órdenes">
                <TablaCuerpo>
                    <TablaFila>
                        <TablaCelda>1</TablaCelda>
                    </TablaFila>
                </TablaCuerpo>
            </Tabla>,
        );
        expect(tabla).toMatch(/<table[^>]*aria-label="Órdenes"/);
        expect(tabla).toContain("table__row");
        expect(tabla).toContain("table__cell");
        const insignia = renderToStaticMarkup(<InsigniaEstado tono="error" texto="Vencido" icono={CircleCheck} />);
        expect(insignia).toContain("chip--danger");
        expect(insignia).toContain('data-slot="insignia-estado"');
        const info = renderToStaticMarkup(<InsigniaEstado tono="info" texto="Comercial" />);
        expect(info).toContain("chip--default");
        expect(info).toContain("text-info");
        const aviso = renderToStaticMarkup(<Aviso tono="warning" titulo="Datos viejos" />);
        expect(aviso).toContain("alert--warning");
        // Barra de color a la izquierda y fondo suave, sin borde.
        expect(aviso).toContain("shadow-[inset_4px_0_0_var(--iris-atencion-punto)]");
        expect(aviso).toContain("border-0");
        expect(aviso).toContain('role="status"');
        expect(renderToStaticMarkup(<Esqueleto />)).toContain("skeleton--pulse");
        expect(renderToStaticMarkup(<EstadoVacio icono={CircleCheck} titulo="Nada pendiente" />)).toContain("empty-state");
        expect(renderToStaticMarkup(<Cargando />)).toMatch(/role="status"[\s\S]*spinner/);
    });
});
