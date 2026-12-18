// Corte manual del cable (contrato argosisp.md 0.15.0 y 0.16.2 §13.2): la causa que ve el técnico,
// sin nombres de sistemas, también con las causas del ACS.
import { describe, expect, it } from "vitest";
import { textoCausaCorte } from "./campo";

const SISTEMAS = /smartolt|\bacs\b|genieacs|argos|tr-069/i;

describe("textoCausaCorte", () => {
    it("las causas del ACS tienen texto para el técnico", () => {
        expect(textoCausaCorte("acs_sin_parametro")).toBe("la ONU no admite cortar el cable a distancia");
        expect(textoCausaCorte("acs_fallo")).toBe("la ONU no respondió al cambio a distancia");
    });

    it("ningún texto nombra sistemas", () => {
        for (const c of ["sin_onu", "instancia_no_operativa", "smartolt_fallo", "catv_no_soportado", "acs_sin_parametro", "acs_fallo", "otra", "nueva", null, undefined]) {
            expect(textoCausaCorte(c)).not.toMatch(SISTEMAS);
        }
    });

    it("una causa desconocida se muestra como otra causa", () => {
        expect(textoCausaCorte("acs_otro")).toBe("otra causa");
        expect(textoCausaCorte(null)).toBe("otra causa");
    });
});
