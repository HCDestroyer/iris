import { describe, expect, it } from "vitest";
import { empresaDeLaUrl } from "./empresa";

describe("empresa pedida por la URL (0.16.1)", () => {
    it("solo en la ficha de una plantilla de WhatsApp y con la forma exacta", () => {
        expect(empresaDeLaUrl("/administracion/plantillas-whatsapp/12", "?empresa=3")).toBe(3);
        expect(empresaDeLaUrl("/administracion/plantillas-whatsapp/12", "")).toBeUndefined();
        for (const [ruta, busqueda] of [
            ["/tickets/12", "?empresa=3"],
            ["/administracion/plantillas-whatsapp", "?empresa=3"],
            ["/administracion/plantillas-whatsapp/12/editar", "?empresa=3"],
            ["/administracion/plantillas-whatsapp/12", "?empresa=0"],
            ["/administracion/plantillas-whatsapp/12", "?empresa=3&x=1"],
            ["/administracion/plantillas-whatsapp/12", "?empresa=abc"],
            ["/administracion/plantillas-whatsapp/12", "?empresa=99999999999999999999"],
        ] as const) {
            expect(empresaDeLaUrl(ruta, busqueda)).toBeUndefined();
        }
    });
});
