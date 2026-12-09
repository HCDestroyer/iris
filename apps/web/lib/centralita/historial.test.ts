import { describe, expect, it } from "vitest";
import type { Llamada } from "@/lib/voz/tipos";
import {
    consultaHistorial,
    duracionLlamada,
    errorBusqueda,
    FILTROS_HISTORIAL_INICIALES,
    hayFiltrosHistorial,
    numeroLegible,
    personasDeLlamada,
    quienLlamo,
    resultadoLlamada,
} from "./historial";

const base = {
    id: "0190",
    origen: "centralita",
    direccion: "entrante",
    numero: "+50255123480",
    titulo: "+50255123480",
    contacto: { tipo: "desconocido" },
    estado: "terminada",
    tramos: [],
    sonoEn: "2026-12-09T15:00:00Z",
    puede: { anotar: false, colgar: false, contestar: false, escucharGrabacion: false, rechazar: false, tomar: false, transferir: false },
    version: 1,
} satisfies Partial<Llamada>;

const llamada = (extra: Partial<Llamada>): Llamada => ({ ...base, ...extra }) as Llamada;

describe("resultadoLlamada", () => {
    it("dice cómo terminó con ícono, texto y color", () => {
        expect(resultadoLlamada({ estado: "terminada" })).toMatchObject({ clave: "contestada", tono: "success", texto: "Contestada" });
        expect(resultadoLlamada({ estado: "perdida", motivoFin: "nadie_contesto" })).toEqual({ clave: "perdida", tono: "warning", texto: "Perdida", detalle: "Nadie contestó" });
        expect(resultadoLlamada({ estado: "sonando" })).toMatchObject({ tono: "info", texto: "Sonando" });
        expect(resultadoLlamada({ estado: "en_curso" })).toMatchObject({ texto: "En llamada" });
        expect(resultadoLlamada({ estado: "rechazada" })).toMatchObject({ tono: "neutral", texto: "Rechazada" });
    });
    it("nunca muestra un código de motivo que no conoce", () => {
        expect(resultadoLlamada({ estado: "perdida", motivoFin: "codigo_raro_x" }).detalle).toBeUndefined();
        expect(resultadoLlamada({ estado: "perdida", motivoFin: "cliente_colgo" }).detalle).toBe("Quien llamaba colgó");
    });
});

describe("duracionLlamada", () => {
    it("formatea la duración de las contestadas y no inventa la de las demás", () => {
        expect(duracionLlamada({ estado: "terminada", duracionSeg: 95 })).toBe("1 min 35 s");
        expect(duracionLlamada({ estado: "terminada", duracionSeg: 48 })).toBe("48 s");
        expect(duracionLlamada({ estado: "terminada", duracionSeg: 600 })).toBe("10 min");
        expect(duracionLlamada({ estado: "perdida", duracionSeg: 12 })).toBeUndefined();
        expect(duracionLlamada({ estado: "terminada" })).toBeUndefined();
    });
});

describe("quién y con quién", () => {
    it("usa el cliente si se conoce y, si no, el número legible", () => {
        expect(quienLlamo(llamada({ titulo: "María Pérez", contacto: { tipo: "cliente", clienteId: 4 } }))).toEqual({ nombre: "María Pérez", conocido: true });
        expect(quienLlamo(llamada({}))).toEqual({ nombre: "+502 5512 3480", conocido: false });
        expect(quienLlamo(llamada({ numero: "", titulo: "" }))).toEqual({ nombre: "Número oculto", conocido: false });
    });
    it("da formato solo a los números de Guatemala", () => {
        expect(numeroLegible("+50255123480")).toBe("+502 5512 3480");
        expect(numeroLegible("+14155550100")).toBe("+14155550100");
    });
    it("nombra a quien contestó, o a todos a quienes les sonó", () => {
        const cent = (receptores: { usuarioId: number; nombre: string; extension: string }[], extension?: string): Llamada["centralita"] => ({
            id: 7, receptores, coincidencias: 0, candidatos: [], asociar: false, ...(extension ? { extension } : {}),
        });
        expect(personasDeLlamada(llamada({ usuario: { id: 1, nombre: "Ana" }, centralita: cent([], "201") }))).toBe("Ana (201)");
        const dos = [{ usuarioId: 1, nombre: "Ana", extension: "201" }, { usuarioId: 2, nombre: "Luis", extension: "202" }];
        expect(personasDeLlamada(llamada({ centralita: cent(dos) }))).toBe("Ana (201) y Luis (202)");
        expect(personasDeLlamada(llamada({ centralita: cent([]) }))).toBe("");
    });
});

describe("filtros", () => {
    it("sin filtros pide todas, y solo manda lo que la persona eligió", () => {
        expect(consultaHistorial(FILTROS_HISTORIAL_INICIALES)).toEqual({ todas: true });
        expect(hayFiltrosHistorial(FILTROS_HISTORIAL_INICIALES)).toBe(false);
        const f = { buscar: " 5512 ", direccion: "saliente", estado: "perdida", extension: "201", rango: { inicio: "2026-12-01", fin: "2026-12-09" } } as const;
        expect(hayFiltrosHistorial(f)).toBe(true);
        expect(consultaHistorial(f)).toEqual({ todas: true, direccion: "saliente", estado: "perdida", extension: "201", buscar: "5512", desde: "2026-12-01", hasta: "2026-12-09" });
    });
    it("un rango a medio escribir o al revés no se manda", () => {
        const con = (inicio: string, fin: string) => consultaHistorial({ ...FILTROS_HISTORIAL_INICIALES, rango: { inicio, fin } });
        expect(con("2026-12-08", "0002-12-08")).toEqual({ todas: true });
        expect(con("2026-12-09", "2026-12-01")).toEqual({ todas: true });
        expect(con("2026-12-08", "2026-12-08")).toEqual({ todas: true, desde: "2026-12-08", hasta: "2026-12-08" });
    });
    it("un número de menos de 3 dígitos no se manda (el servidor lo rechazaría)", () => {
        expect(errorBusqueda("55")).toMatch(/3 dígitos/);
        expect(errorBusqueda("+5 5")).toMatch(/3 dígitos/);
        expect(errorBusqueda("555")).toBeNull();
        expect(errorBusqueda("Ma")).toBeNull();
        expect(errorBusqueda("")).toBeNull();
        expect(consultaHistorial({ ...FILTROS_HISTORIAL_INICIALES, buscar: "55" })).toEqual({ todas: true });
    });
});
