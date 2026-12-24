import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FranjaDemo } from "./componentes/franja-demo";

describe("FranjaDemo", () => {
    it("anuncia la instalación de demostración con ícono, texto y color de atención", () => {
        const html = renderToStaticMarkup(<FranjaDemo />);
        expect(html).toContain('data-slot="franja-demo"');
        expect(html).toContain('role="status"');
        expect(html).toContain('aria-label="Instalación de demostración"');
        expect(html).toContain('data-forma="franja"');
        expect(html).toContain("Demo");
        expect(html).toContain("no sale ningún mensaje");
        expect(html).toContain("text-warning");
        expect(html).toMatch(/<svg[^>]*aria-hidden="true"/);
    });

    it("en chip deja solo «Demo» y el texto en el globo nativo", () => {
        const html = renderToStaticMarkup(<FranjaDemo forma="chip" />);
        expect(html).toContain('data-forma="chip"');
        expect(html).toContain(">Demo<");
        expect(html).toContain('aria-label="Instalación de demostración. Datos ficticios: no sale ningún mensaje, correo ni aviso."');
        expect(html).toContain("rounded-full");
    });
});
