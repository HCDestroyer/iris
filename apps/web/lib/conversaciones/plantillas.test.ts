import { describe, expect, it } from "vitest";
import { ErrorApi } from "@/lib/api/errores";
import { agruparPlantillas, cuerpoPlantilla, datosFaltantes, erroresPorDato, explicarErrorPlantilla, filtrarPlantillas, nombreIdioma, valoresVista } from "./plantillas";
import type { PlantillaDisponible } from "./tipos";

const p = (x: Partial<PlantillaDisponible> & Pick<PlantillaDisponible, "nombre">): PlantillaDisponible => ({
    clave: `wa:${x.nombre}:${x.idioma ?? "es"}`,
    plantillaId: 1,
    codigo: "",
    etiqueta: x.nombre,
    idioma: "es",
    categoria: "servicio",
    variables: [],
    encabezado: null,
    vistaPrevia: "Hola",
    pie: null,
    botones: [],
    disponible: true,
    motivo: null,
    motivoTexto: null,
    sugerida: false,
    requiereCliente: false,
    ...x,
});

describe("plantillas de la bandeja", () => {
    it("una fila por plantilla aunque tenga varios idiomas; sugeridas arriba y no disponibles al final", () => {
        const lista = [
            p({ nombre: "pausada", disponible: false, motivo: "pausada", motivoTexto: "Pausada por calidad" }),
            p({ nombre: "seguimiento", idioma: "en_US" }),
            p({ nombre: "seguimiento", idioma: "es_MX" }),
            p({ nombre: "recordatorio", sugerida: true }),
        ];
        const grupos = agruparPlantillas(lista);
        expect(grupos.map((g) => g.clave)).toEqual(["recordatorio", "seguimiento", "pausada"]);
        const seg = grupos[1];
        expect(seg?.variantes).toHaveLength(2);
        // Se muestra la variante en español.
        expect(seg?.principal.idioma).toBe("es_MX");
    });

    it("busca sin acentos en el nombre, la etiqueta y el texto", () => {
        const grupos = agruparPlantillas([p({ nombre: "a", etiqueta: "Visita técnica" }), p({ nombre: "b", vistaPrevia: "Tu factura vence" })]);
        expect(filtrarPlantillas(grupos, "tecnica").map((g) => g.clave)).toEqual(["a"]);
        expect(filtrarPlantillas(grupos, "FACTURA").map((g) => g.clave)).toEqual(["b"]);
        expect(filtrarPlantillas(grupos, "")).toHaveLength(2);
    });

    it("los datos automáticos no se escriben ni faltan, pero se ven en la vista previa", () => {
        const pl = p({
            nombre: "r",
            variables: [
                { nombre: "cliente_nombre", etiqueta: "Nombre del cliente", ejemplo: "Ana", formato: "texto", maximo: 1024, automatica: true, valor: "Ana López", obligatoria: true },
                { nombre: "2", etiqueta: "Dato 2", ejemplo: "TK-1", formato: "texto", maximo: 1024, automatica: false, valor: null, obligatoria: true },
            ],
        });
        expect(datosFaltantes(pl, {})).toEqual(["2"]);
        expect(valoresVista(pl, { "2": "TK-9" })).toEqual({ "2": "TK-9", cliente_nombre: "Ana López" });
        expect(cuerpoPlantilla(pl, { "2": " TK-9 ", cliente_nombre: "x" })).toEqual({ plantillaId: 1, variables: { "2": "TK-9" } });
        expect(cuerpoPlantilla({ ...pl, plantillaId: null, codigo: "bienvenida" }, { "2": "a" })).toEqual({ codigo: "bienvenida", variables: { "2": "a" } });
    });

    it("el error del envío dice la causa (no solo «Datos inválidos») y cada dato va a su campo", () => {
        const e = new ErrorApi({
            estado: 422,
            codigo: "validacion",
            titulo: "Revisa los datos de la plantilla",
            detalle: "Escribe «Dato 2»",
            errores: [{ field: "plantilla.variables.2", message: "Escribe «Dato 2»", rule: "requerida" }],
        });
        expect(explicarErrorPlantilla(e)).toEqual({ titulo: "Revisa los datos de la plantilla", detalle: "Escribe «Dato 2»" });
        expect(erroresPorDato(e)).toEqual({ "2": "Escribe «Dato 2»" });
        const pausada = new ErrorApi({ estado: 422, codigo: "plantilla_no_disponible", titulo: "No se puede", detalle: "«Aviso»: Pausada por calidad" });
        expect(explicarErrorPlantilla(pausada)).toEqual({ titulo: "No se puede usar esta plantilla", detalle: "«Aviso»: Pausada por calidad" });
    });

    it("nombra los idiomas", () => {
        expect(nombreIdioma("es_MX")).toBe("Español (MX)");
        expect(nombreIdioma("en_US")).toBe("Inglés (US)");
        expect(nombreIdioma("es")).toBe("Español");
    });
});
