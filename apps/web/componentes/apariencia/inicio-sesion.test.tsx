import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { APARIENCIA_FABRICA } from "@/lib/apariencia/tema";
import { FondoInicio, VistaMarca } from "./inicio-sesion";

describe("marca del inicio de sesión", () => {
    it("sin logo: el de Iris, la marca y sin eslogan", () => {
        const html = renderToStaticMarkup(<VistaMarca marca="Iris" eslogan="" logo={null} />);
        expect(html).toContain('data-testid="marca-inicio"');
        expect(html).toContain(">Iris<");
        expect(html).not.toContain("<img");
        expect(html).not.toContain("eslogan-inicio");
    });

    it("con logo y eslogan: la imagen con su texto alternativo y el eslogan (escapado)", () => {
        const html = renderToStaticMarkup(<VistaMarca marca="Redes <del> Sur" eslogan="Internet & más" logo="/api/v1/apariencia/archivos/logo-login-0123456789abcdef-a1b2c3d4.png" />);
        expect(html).toContain('src="/api/v1/apariencia/archivos/logo-login-0123456789abcdef-a1b2c3d4.png"');
        expect(html).toContain('alt="Logo de Redes &lt;del&gt; Sur"');
        expect(html).toContain("Internet &amp; más");
    });

    it("el fondo cubre la pantalla solo si hay uno", () => {
        const sin = renderToStaticMarkup(<FondoInicio apariencia={APARIENCIA_FABRICA}>x</FondoInicio>);
        expect(sin).toContain('data-con-fondo="false"');
        expect(sin).not.toContain("background-image");
        const con = renderToStaticMarkup(<FondoInicio apariencia={{ ...APARIENCIA_FABRICA, fondoLogin: "/api/v1/apariencia/archivos/fondo-login-0123456789abcdef-a1b2c3d4.webp" }}>x</FondoInicio>);
        expect(con).toContain('data-con-fondo="true"');
        expect(con).toContain("background-image:url(&quot;/api/v1/apariencia/archivos/fondo-login-0123456789abcdef-a1b2c3d4.webp&quot;)");
    });
});
