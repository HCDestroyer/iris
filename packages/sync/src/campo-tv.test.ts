import { describe, expect, it } from "vitest";
import { aplicarOperacion } from "./aplicar";
import { aplicaTV, datosTV, entregaTV, ESTADOS_TV, esquemaTV, pasosDe } from "./campo";

// B38 (contrato argosisp.md 0.17.0 §12.2): el paso «TV del cliente», su formulario y cómo se ve en el
// teléfono antes de que responda el servidor. La contraseña nunca entra a la vista.

const tvBase = {
    disponible: true,
    noDisponible: null,
    entrega: "iris" as const,
    usuario: null,
    conContrasena: false,
    anotadoEn: null,
    mensaje: "no_aplica" as const,
    estado: "ninguna" as const,
    intentos: [],
    puedeAnotar: true,
    puedeReintentar: false,
};

describe("TV en la orden", () => {
    it("el paso aparece solo con TV disponible, antes del cierre y siempre opcional", () => {
        expect(pasosDe({ tv: tvBase } as never)).toEqual(["llegada", "checklist", "materiales", "fotos", "tv", "cierre"]);
        expect(pasosDe({ tv: { ...tvBase, disponible: false } } as never)).not.toContain("tv");
        expect(aplicaTV({})).toBe(false);
    });

    it("el formulario acepta vacíos y el formato de Nodo, sin repetir el valor en el error", () => {
        expect(esquemaTV.safeParse({ usuario: "", contrasena: "" }).success).toBe(true);
        expect(esquemaTV.safeParse({ usuario: "amorales", contrasena: "Tv-Morales-2026" }).success).toBe(true);
        const malo = esquemaTV.safeParse({ usuario: "A.Morales", contrasena: "corta" });
        expect(malo.success).toBe(false);
        expect(JSON.stringify(malo.error?.issues)).not.toContain("A.Morales");
        expect(datosTV({ usuario: " amorales ", contrasena: "" })).toEqual({ usuario: "amorales" });
    });

    it("quién entrega las credenciales: por WhatsApp solo si el técnico las escribió", () => {
        expect(entregaTV("iris", true).titulo).toContain("WhatsApp");
        expect(entregaTV("iris", false).texto).toContain("la empresa se los manda");
        expect(entregaTV("ninguno", true).enPersona).toBe(true);
        expect(ESTADOS_TV.fallida.tono).toBe("error");
    });

    it("anotar y reintentar se ven al momento, sin la contraseña", () => {
        const orden = { id: 7, tv: tvBase } as unknown as Parameters<typeof aplicarOperacion>[0];
        const anotada = aplicarOperacion(orden, {
            id: "op-1",
            tipo: "orden.anotar_tv",
            ordenId: 7,
            datos: { usuario: "amorales", contrasena: "Tv-Morales-2026" },
            ocurridoEn: "2026-12-18T10:00:00Z",
        } as never);
        expect(anotada.tv?.usuario).toBe("amorales");
        expect(anotada.tv?.conContrasena).toBe(true);
        expect(anotada.tv?.mensaje).toBe("por_enviar");
        expect(JSON.stringify(anotada)).not.toContain("Tv-Morales-2026");
        const reintento = aplicarOperacion(anotada, {
            id: "op-2",
            tipo: "orden.reintentar_tv",
            ordenId: 7,
            datos: { usuario: "amorales2", contrasena: "Otra-Clave-99" },
            ocurridoEn: "2026-12-18T10:05:00Z",
        } as never);
        expect(reintento.tv?.estado).toBe("pendiente");
        expect(reintento.tv?.actual?.origen).toBe("reintento");
        expect(reintento.tv?.puedeReintentar).toBe(false);
        expect(JSON.stringify(reintento)).not.toContain("Otra-Clave-99");
    });
});
