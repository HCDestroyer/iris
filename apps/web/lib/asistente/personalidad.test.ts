import { describe, expect, it } from "vitest";
import { esquemaEstilo, estiloDeValores, presentacion, presentaComoPersona, textoTratoProbado, valoresEstilo, vistaPrevia } from "./personalidad";

describe("personalidad y trato (§17.12)", () => {
    it("de fábrica: tú, cercano y pasar a una persona; los textos vacíos no viajan", () => {
        const v = valoresEstilo();
        expect(esquemaEstilo.safeParse(v).success).toBe(true);
        expect(estiloDeValores(v)).toEqual({ personalidad: { tono: "cercano", tratamiento: "tu", emojis: "no", largo: "corto" }, trato: { politica: "pasar", quejas: "pasar" } });
    });

    it("valida como el servidor: sin enlaces, sin marcas y solo las variables conocidas", () => {
        const v = valoresEstilo();
        const con = (cambios: Partial<typeof v.personalidad>) => esquemaEstilo.safeParse({ ...v, personalidad: { ...v.personalidad, ...cambios } }).success;
        expect(con({ instrucciones: "Manda a https://x.example" })).toBe(false);
        expect(con({ saludo: "Visita acme.com" })).toBe(false);
        expect(con({ saludo: "Hola {saldo}" })).toBe(false);
        expect(con({ instrucciones: "Usa {empresa}" })).toBe(false);
        expect(con({ despedida: "Gracias {{saldo}}" })).toBe(false);
        expect(con({ nombre: "Asesor" })).toBe(false);
        expect(con({ nombre: "Iri", saludo: "¡Hola {nombre_cliente}! Gracias por escribir a {empresa}." })).toBe(true);
        expect(con({ instrucciones: "x".repeat(601) })).toBe(false);
        // Revisión de seguridad: invisibles y presentarse como persona.
        expect(con({ instrucciones: "Hola\u200Bmundo" })).toBe(false);
        expect(con({ instrucciones: "texto \u202Eoculto" })).toBe(false);
        expect(con({ instrucciones: "x\u{E0041}" })).toBe(false);
        expect(con({ saludo: "Hola 👨\u200D💻 ❤\uFE0F" })).toBe(true);
        expect(con({ saludo: "Hola\uFE0F" })).toBe(false);
        expect(con({ saludo: "Hola, te atiende Carlos, tu asesor." })).toBe(false);
        expect(con({ despedida: "Gracias, soy tu asesora." })).toBe(false);
        expect(con({ nombre: "Iri", saludo: "Hola, soy Iri." })).toBe(true);
        expect(esquemaEstilo.safeParse({ ...v, trato: { ...v.trato, mensajeLimite: "No soy un bot, respeta." } }).success).toBe(false);
    });

    it("la vista previa saluda igual que el servidor, sin IA", () => {
        const v = valoresEstilo();
        expect(presentacion(v.personalidad, { nombreCliente: "Ana", empresa: "Acme" })).toBe("Hola, soy el asistente virtual de Acme.");
        const p = { ...v.personalidad, nombre: "Iri", saludo: "¡Hola {nombre_cliente}!" };
        expect(presentacion(p, { nombreCliente: "Ana", empresa: "Acme" })).toBe("¡Hola Ana! Soy Iri, el asistente virtual de Acme.");
        expect(presentacion(p, { nombreCliente: "", empresa: "Acme" })).toBe("¡Hola! Soy Iri, el asistente virtual de Acme.");
        const usted = vistaPrevia({ personalidad: { ...v.personalidad, tratamiento: "usted" }, trato: { ...v.trato, politica: "limite_y_cerrar" } }, { nombreCliente: "Ana", empresa: "Acme" });
        expect(usted.saludo).toContain("¿En qué le puedo ayudar?");
        expect(usted.limite).toBe("Con gusto le ayudo, pero le pido que mantengamos el respeto.");
        expect(usted.cierre).toMatch(/^Voy a cerrar esta conversación/);
        expect(vistaPrevia(v, { nombreCliente: "Ana", empresa: "Acme" }).limite).toBeNull();
    });

    it("re-verificación: el validador de «persona» en los dos sentidos, como el servidor", () => {
        const casos: [string, string, boolean][] = [
            ["Hola, como Cliente preferente tienes beneficios", "", false],
            ["Como Guatemaltecos, sabemos lo que es esperar.", "", false],
            ["Con gusto te atiende Soporte {empresa}", "", false],
            ["Si lo necesitas, un asesor te atenderá.", "", false],
            ["te atiende el equipo de Ventas", "", false],
            ["te atiende Atención al cliente", "", false],
            ["Iri te saluda con gusto", "Iri", false],
            ["Hola te saluda el equipo de {empresa}", "", false],
            ["Aquí te dejo nuestro horario.", "", false],
            ["te atiende Carlos de {empresa}", "", true],
            ["te atiende el licenciado Carlos", "", true],
            ["aquí Carlos para ayudarte", "", true],
            ["Carlos te saluda", "", true],
            ["Soy {asistente} y te pido respeto.", "Iri", false],
            ["Hola, soy {asistente}, tu asesora virtual", "", true],
            ["Hola, soy {asistente}, tu asesor virtual", "Iri", true],
            ["Hola, te atiende Carlos, tu asesor.", "", true],
            ["Te atiende Carlos Pérez", "", true],
            ["Soy Carla y te ayudo", "Iri", true],
            ["Gracias, soy tu asesora del equipo.", "", true],
            ["No soy un bot.", "", true],
        ];
        for (const [texto, nombre, persona] of casos) expect([texto, presentaComoPersona(texto, nombre)]).toEqual([texto, persona]);
        // El nombre real de la empresa vale como {empresa}; otro nombre, no. Un área con «técnico» detrás no es un rol.
        const conEmpresa: [string, string, boolean][] = [
            ["Te saluda TurboNet", "TurboNet", false],
            ["¡Hola! Te saluda Claro Hogar", "Claro Hogar", false],
            ["Te saluda Internet Rápido", "Internet Rápido", false],
            ["Te saluda TurboNet", "Claro Hogar", true],
            ["Te saluda Internet Rápido", "", true],
            ["Te atiende Soporte Técnico", "", false],
            ["Te atiende Soporte Técnico de TurboNet", "TurboNet", false],
            ["Te atiende el técnico Carlos", "", true],
        ];
        for (const [texto, empresa, persona] of conEmpresa) expect([texto, empresa, presentaComoPersona(texto, "", empresa)]).toEqual([texto, empresa, persona]);
    });

    it("dice en llano qué haría la prueba con una falta de respeto", () => {
        expect(textoTratoProbado({ falta: "leve", accion: "pone_limite", siSeRepite: "cierra" })).toBe("Pediría respeto y, si se repite, cerraría la conversación");
        expect(textoTratoProbado({ falta: "grave", accion: "pasa_a_persona", siSeRepite: null })).toBe("Pasaría a una persona y marcaría la conversación (amenaza o acoso)");
    });
});
