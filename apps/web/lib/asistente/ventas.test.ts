import { describe, expect, it } from "vitest";
import { accionEncendida, entradaLimites, esquemaLimites, PERFIL_POR_DEFECTO, valoresLimites, valoresPrincipal } from "./fase3";
import { resumenPerfil, valoresPerfil } from "./fase3b";
import type { AjustesAsistente } from "./tipos";
import { conVentas, resumenVentas } from "./ventas";

const AJUSTES: AjustesAsistente = {
    activo: true,
    proveedor: "ollama",
    url: "http://10.0.0.20:11434",
    claveGuardadaEn: null,
    modelo: "qwen3:32b",
    modo: "automatico",
    fuentes: { manuales: true, argos: true, horus: true, historial: true },
    topeTokensMes: 5_000_000,
    precioEntradaMillon: null,
    precioSalidaMillon: null,
    version: 4,
    perfiles: [{ ...PERFIL_POR_DEFECTO, acciones: { ...PERFIL_POR_DEFECTO.acciones, vender: true } }],
    ventas: { prospectosPorDiaEmpresa: 12, coberturasPorDia: 1 },
};

describe("asistente que vende", () => {
    it("«Vender» viene apagado de fábrica y un perfil guardado antes (sin la clave) se lee apagado", () => {
        expect(PERFIL_POR_DEFECTO.acciones.vender).toBe(false);
        const sinVender = { ...PERFIL_POR_DEFECTO.acciones };
        delete sinVender.vender;
        expect(accionEncendida(sinVender, "vender")).toBe(false);
        expect(valoresPerfil({ ...PERFIL_POR_DEFECTO, acciones: sinVender }).acciones.vender).toBe(false);
        expect(valoresPrincipal(AJUSTES, []).acciones.vender).toBe(true);
        expect(resumenPerfil(AJUSTES.perfiles?.[0] ?? PERFIL_POR_DEFECTO)).toBe("4 acciones encendidas · nada de dinero");
    });

    it("resume cómo vende en llano, con sus topes", () => {
        expect(conVentas(AJUSTES)).toBe(true);
        expect(conVentas({ ventas: undefined })).toBe(false);
        expect(resumenVentas({ prospectosPorDiaEmpresa: 12, coberturasPorDia: 1 })).toEqual([
            "Registra al interesado, revisa la cobertura con la ubicación que comparte y le da los planes de lista. No cotiza ni promete plazos: ventas cierra.",
            "Registra hasta 12 interesados al día y revisa la cobertura hasta 1 vez por conversación.",
        ]);
        expect(resumenVentas({ prospectosPorDiaEmpresa: 1, coberturasPorDia: 3 })[1]).toBe("Registra hasta 1 interesado al día y revisa la cobertura hasta 3 veces por conversación.");
    });

    it("Límites manda el bloque `ventas` completo, con los rangos del servidor", () => {
        const v = valoresLimites(AJUSTES);
        expect(v).toMatchObject({ prospectosPorDiaEmpresa: "12", coberturasPorDia: "1" });
        expect(entradaLimites(AJUSTES, { ...v, prospectosPorDiaEmpresa: "40", coberturasPorDia: "5" }).ventas).toEqual({ prospectosPorDiaEmpresa: 40, coberturasPorDia: 5 });
        expect(esquemaLimites.safeParse({ ...v, prospectosPorDiaEmpresa: "0" }).success).toBe(false);
        expect(esquemaLimites.safeParse({ ...v, prospectosPorDiaEmpresa: "501" }).success).toBe(false);
        expect(esquemaLimites.safeParse({ ...v, coberturasPorDia: "11" }).success).toBe(false);
        expect(esquemaLimites.safeParse({ ...v, coberturasPorDia: "10" }).success).toBe(true);
    });
});
