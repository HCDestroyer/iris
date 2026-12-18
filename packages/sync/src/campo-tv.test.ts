import { describe, expect, it } from "vitest";
import { aplicarOperacion } from "./aplicar";
import { aplicaTV, avisoMensajeTV, CREDENCIALES_TV_DESCARTADAS, datosTV, entregaTV, ESTADOS_TV, esquemaTV, pasosDe } from "./campo";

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
    pedidaAlCerrar: false,
    credencialesDescartadas: false,
    descarteCodigo: null,
};

describe("TV en la orden: el mensaje y lo que no se usó", () => {
    it("antes de cerrar avisa si el mensaje no consta como enviado", () => {
        expect(avisoMensajeTV({ mensaje: "por_enviar", estado: "en_proceso" })?.texto).toContain("todavía no está lista");
        expect(avisoMensajeTV({ mensaje: "por_enviar", estado: "lista" })?.texto).toContain("no se confirma");
        expect(avisoMensajeTV({ mensaje: "fallido", estado: "lista" })?.texto).toContain("No se le pudo mandar");
        expect(avisoMensajeTV({ mensaje: "enviado", estado: "lista" })).toBeNull();
        expect(avisoMensajeTV({ mensaje: "por_enviar", estado: "lista", credencialesDescartadas: true })).toBeNull();
        expect(`${CREDENCIALES_TV_DESCARTADAS.titulo} ${CREDENCIALES_TV_DESCARTADAS.texto}`).not.toMatch(/Nodo|Argos/);
    });

    it("anotar en modo «al cerrar» no promete el mensaje; reintentar sin contraseña hereda la del intento", () => {
        const orden = { id: 7, tv: { ...tvBase, pedidaAlCerrar: true, credencialesDescartadas: true } } as unknown as Parameters<typeof aplicarOperacion>[0];
        const anotada = aplicarOperacion(orden, {
            id: "op-1",
            tipo: "orden.anotar_tv",
            ordenId: 7,
            datos: { usuario: "amorales", contrasena: "Tv-Morales-2026" },
            ocurridoEn: "2026-12-18T10:00:00Z",
        } as never);
        expect(anotada.tv?.mensaje).toBe("no_aplica");
        expect(anotada.tv?.credencialesDescartadas).toBe(false);
        const conBase = { ...anotada, tv: { ...anotada.tv, actual: { intento: 1, conContrasena: true } } } as typeof anotada;
        const reintento = aplicarOperacion(conBase, { id: "op-2", tipo: "orden.reintentar_tv", ordenId: 7, datos: {}, ocurridoEn: "2026-12-18T10:05:00Z" } as never);
        expect(reintento.tv?.actual?.conContrasena).toBe(true);
    });
});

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
        // Modo «al cerrar»: el mensaje no alcanza a salir; lo escrito se entrega en persona.
        expect(entregaTV("iris", true, true).enPersona).toBe(true);
        expect(entregaTV("iris", false, true).texto).toContain("la empresa se los manda");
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
