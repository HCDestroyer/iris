import { describe, expect, it } from "vitest";
import { ErrorApi } from "@/lib/api/errores";
import { opcionPasarEmpresa } from "./pasar-empresa";

// «Pasar a otra empresa» (§15.3): qué ofrece el menú según lo que respondió /empresas-destino.
describe("opción «Pasar a otra empresa»", () => {
    const cable = { empresaId: 2, nombre: "Cable Norte" };

    it("con empresas: pasar, nombrándolas", () => {
        expect(opcionPasarEmpresa({ lista: [cable, { empresaId: 3, nombre: "Fibra Sur" }] })).toEqual({
            accion: "pasar",
            titulo: "Pasar a otra empresa",
            detalle: "A Cable Norte o Fibra Sur, con los mensajes del cliente.",
            empresas: [cable, { empresaId: 3, nombre: "Fibra Sur" }],
        });
    });

    it("sesión desde Argos (403 reautenticacion_requerida): no se oculta, pide confirmar la contraseña", () => {
        const o = opcionPasarEmpresa({ error: new ErrorApi({ estado: 403, codigo: "reautenticacion_requerida", titulo: "Confirma tu contraseña" }) });
        expect(o?.accion).toBe("confirmar");
        expect(o?.detalle).toContain("confirma tu contraseña");
        expect(o && "empresas" in o).toBe(false);
    });

    it("sin empresas, sin leer o con otro error: no se ofrece", () => {
        expect(opcionPasarEmpresa(null)).toBeNull();
        expect(opcionPasarEmpresa({ lista: [] })).toBeNull();
        expect(opcionPasarEmpresa({ error: new ErrorApi({ estado: 403, codigo: "prohibido", titulo: "x" }) })).toBeNull();
        expect(opcionPasarEmpresa({ error: new ErrorApi({ estado: 500, codigo: "error_interno", titulo: "x" }) })).toBeNull();
    });
});
