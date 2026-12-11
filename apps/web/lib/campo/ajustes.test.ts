import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ajusteDeRuta, buscarAjustes, contextoDe } from "@/lib/ajustes/catalogo";
import { claveManualDeRuta } from "@/lib/manual/claves";
import { type AjustesCampo, entradaDe, esquemaAjustesCampo, mismaEmpresa, MODOS_ACTIVACION, PERMISO_AJUSTES_CAMPO, textoAvisoAjustesCampo, valoresDe } from "./ajustes";

const openapi = JSON.parse(readFileSync(fileURLToPath(new URL("../../../../packages/contratos/openapi.json", import.meta.url)), "utf8"));

const FABRICA: AjustesCampo = {
    empresaId: 1,
    tecnicosTomanLibres: false,
    activacionModo: "al_cerrar",
    cierreExigeBienvenida: false,
    cierreExigeClaves: false,
    porDefecto: true,
    version: 0,
};

describe("ajustes de la app de campo", () => {
    it("los modos y los campos son los del OpenAPI (EntradaFijarAjustes)", () => {
        const entrada = openapi.components.schemas.EntradaFijarAjustes;
        expect(entrada.properties.activacionModo.enum).toEqual([...MODOS_ACTIVACION]);
        expect(Object.keys(esquemaAjustesCampo.shape).sort()).toEqual(Object.keys(entrada.properties).filter((k) => k !== "version" && k !== "$schema").sort());
        expect(openapi.components.schemas.Permiso.enum).toContain(PERMISO_AJUSTES_CAMPO);
    });

    it("manda todos los campos con la versión leída (0 con los de fábrica)", () => {
        const d = { ...valoresDe(FABRICA), cierreExigeClaves: true };
        expect(esquemaAjustesCampo.parse(d)).toEqual(d);
        expect(entradaDe(FABRICA.version, d)).toEqual({ version: 0, tecnicosTomanLibres: false, activacionModo: "al_cerrar", cierreExigeBienvenida: false, cierreExigeClaves: true });
        expect(esquemaAjustesCampo.safeParse({ ...d, activacionModo: "otro" }).success).toBe(false);
    });

    it("solo se guarda en la empresa de lo leído", () => {
        expect(mismaEmpresa(10, 10, undefined)).toBe(true);
        expect(mismaEmpresa(10, 10, 10)).toBe(true);
        // Sin conector: null y sin cabecera.
        expect(mismaEmpresa(null, null, undefined)).toBe(true);
        // La activa cambió sin recargar, o el navegador ya mandaría otra empresa.
        expect(mismaEmpresa(10, 20, undefined)).toBe(false);
        expect(mismaEmpresa(10, 10, 20)).toBe(false);
        expect(mismaEmpresa(10, null, undefined)).toBe(false);
        expect(mismaEmpresa(null, 10, undefined)).toBe(false);
    });

    it("el aviso dice el modo, las claves y las libres; la bienvenida solo con «exigir lista»", () => {
        expect(textoAvisoAjustesCampo({ ...FABRICA, cierreExigeClaves: true })).toBe(
            "Ajustes de campo guardados. Activación: al cerrar la orden; exige las claves al cerrar; sin órdenes libres.",
        );
        expect(textoAvisoAjustesCampo({ ...FABRICA, activacionModo: "exigir_lista", cierreExigeBienvenida: true, tecnicosTomanLibres: true })).toBe(
            "Ajustes de campo guardados. Activación: exigir la activación lista; exige la bienvenida; las claves se pueden saltar; los técnicos toman órdenes libres.",
        );
        expect(textoAvisoAjustesCampo({ ...FABRICA, activacionModo: "pendiente_agente", cierreExigeBienvenida: true })).not.toContain("bienvenida");
    });

    it("está en Ajustes › Órdenes y campo, por empresa, con su manual y solo con campo.configurar", () => {
        const p = ajusteDeRuta("/administracion/app-campo");
        expect(p?.grupo).toBe("campo");
        expect(p?.porEmpresa).toBe(true);
        expect(claveManualDeRuta("/administracion/app-campo")).toBe("administracion/app-campo");
        const ctx = (permisos: string[]) => contextoDe({ permisos: permisos as never, todasLasEmpresas: false, modoEmpresa: "multiempresa" });
        expect(buscarAjustes(ctx([PERMISO_AJUSTES_CAMPO]), "claves de los equipos").map((x) => x.id)).toEqual(["app-campo"]);
        expect(buscarAjustes(ctx(["plantillas.ver"]), "ordenes libres")).toEqual([]);
    });
});
