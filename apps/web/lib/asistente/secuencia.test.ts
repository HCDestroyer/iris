import { calcularAvance } from "@iris/ui";
import { describe, expect, it, vi } from "vitest";
import type { Categoria } from "./fase3";
import { seccionesAsistente, type UsoAsistente } from "./secuencia";
import type { AjustesAsistente } from "./tipos";

const ajustes = (extra: Partial<AjustesAsistente> = {}): AjustesAsistente =>
    ({ activo: true, proveedor: "ollama", url: "http://ia.local", modelo: "qwen3", claveGuardadaEn: null, modoAutonomo: "nunca", version: 2, ...extra }) as AjustesAsistente;
const categoria = (activa = true) => ({ id: 1, nombre: "Sin internet", activa }) as Categoria;
const uso = (porcentaje: number, pausado = false) => ({ estado: "listo" as const, datos: { porcentaje, pausado, topeTokensMes: 2_000_000, mes: "2026-12" } as UsoAsistente });
const por = (s: ReturnType<typeof seccionesAsistente>, id: string) => s.find((x) => x.id === id);

describe("Asistente listo · N de 4", () => {
    it("todo listo: 4 de 4", () => {
        const s = seccionesAsistente(ajustes(), [categoria()], uso(42));
        expect(s.map((x) => x.id)).toEqual(["ia", "preguntas", "tipos", "limites"]);
        expect(calcularAvance(s)).toMatchObject({ tipo: "contado", hechas: 4, total: 4 });
        // Sin repetir «Encendido / Apagado» (lo dice el interruptor).
        expect(por(s, "preguntas")?.detalle).toBe("Solo sugiere respuestas");
        expect(por(s, "limites")?.detalle).toContain("42 %");
    });

    it("sin IA: lo primero es conectarla", () => {
        const s = seccionesAsistente(ajustes({ url: "", modelo: "" }), [categoria()], uso(0));
        expect(calcularAvance(s)).toMatchObject({ tipo: "contado", hechas: 3, primeraPendiente: { id: "ia", href: "/administracion/asistente/conexion" } });
    });

    it("nunca guardado: las preguntas llevan a la primera pregunta y los tipos se crean al guardar", () => {
        const ir = vi.fn();
        const s = seccionesAsistente(ajustes({ version: 0 }), [], uso(0), { irAPreguntas: ir });
        por(s, "preguntas")?.alAbrir?.();
        expect(ir).toHaveBeenCalledOnce();
        expect(por(s, "tipos")).toMatchObject({ estado: "falta", detalle: expect.stringContaining("al guardar") });
        expect(por(s, "tipos")?.href).toBeUndefined();
        // Solo cuentan los tipos activos.
        expect(por(seccionesAsistente(ajustes(), [categoria(false)], uso(0)), "tipos")?.estado).toBe("falta");
    });

    it("en el tope: falta, dice hasta cuándo y lleva siempre a «Límites»", () => {
        const l = por(seccionesAsistente(ajustes(), [categoria()], uso(100, true)), "limites");
        expect(l).toMatchObject({ estado: "falta", href: "/administracion/asistente/limites" });
        expect(l?.detalle).toContain("Pausado hasta el");
        expect(por(seccionesAsistente(ajustes(), [categoria()], uso(42)), "limites")?.href).toBe("/administracion/asistente/limites");
    });

    it("sin poder leer el uso no hay total", () => {
        const s = seccionesAsistente(ajustes(), [categoria()], { estado: "error", error: new Error("500") });
        expect(calcularAvance(s)).toEqual({ tipo: "incompleto", sinLeer: 1 });
    });
});
