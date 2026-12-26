import { describe, expect, it } from "vitest";
import { entradaSeguridad, esquemaAjustesSeguridad, textoAdminsSinMfa, textoAvisoSeguridad, valoresSeguridad } from "./ajustes";

describe("ajustes de seguridad (espejo de seguridad.configurar)", () => {
    const ajustes = { mfaObligatorioAdmins: false, version: 4, mfaDisponible: true, adminsSinMfa: 2 };

    it("manda la versión leída y el interruptor", () => {
        expect(valoresSeguridad(ajustes)).toEqual({ mfaObligatorioAdmins: false });
        expect(entradaSeguridad(ajustes, { mfaObligatorioAdmins: true })).toEqual({ version: 4, mfaObligatorioAdmins: true });
        expect(esquemaAjustesSeguridad.safeParse({ mfaObligatorioAdmins: "si" }).success).toBe(false);
    });

    it("cuenta a los administradores sin MFA en singular y plural", () => {
        expect(textoAdminsSinMfa(0)).toBe("Todos los administradores tienen la verificación en dos pasos.");
        expect(textoAdminsSinMfa(1)).toBe("1 administrador todavía no tiene la verificación en dos pasos.");
        expect(textoAdminsSinMfa(5)).toBe("5 administradores todavía no tienen la verificación en dos pasos.");
    });

    it("confirma lo que quedó", () => {
        expect(textoAvisoSeguridad({ mfaObligatorioAdmins: true })).toBe("Ahora se exige la verificación en dos pasos a los administradores");
        expect(textoAvisoSeguridad({ mfaObligatorioAdmins: false })).toBe("Ya no se exige la verificación en dos pasos a los administradores");
    });
});
