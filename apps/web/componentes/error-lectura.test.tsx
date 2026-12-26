import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ErrorApi } from "@/lib/api/errores";
import { ErrorLectura } from "./error-lectura";

describe("error de una lectura", () => {
    it("sesión desde Argos (403 reautenticacion_requerida): «Confirma tu contraseña» con la acción, no un error", () => {
        // P. ej. las opciones del préstamo de un número (canales.prestar, sensible).
        const html = renderToStaticMarkup(
            <ErrorLectura error={new ErrorApi({ estado: 403, codigo: "reautenticacion_requerida", titulo: "Confirma tu contraseña" })} reintentar={() => undefined} que="el número" />,
        );
        expect(html).toContain("Confirma tu contraseña");
        expect(html).toContain("Confirmar contraseña");
        expect(html).toContain("para ver el número confirma tu contraseña");
        expect(html).not.toContain("No se pudo cargar");
    });

    it("otro error: «No se pudo cargar» con «Reintentar»", () => {
        const html = renderToStaticMarkup(<ErrorLectura error={new ErrorApi({ estado: 500, codigo: "error_interno", titulo: "Error interno" })} reintentar={() => undefined} que="el número" />);
        expect(html).toContain("No se pudo cargar el número");
        expect(html).toContain("Reintentar");
        expect(html).not.toContain("Confirmar contraseña");
    });
});
