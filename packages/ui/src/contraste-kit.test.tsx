// Contraste (WCAG 2.2 AA, texto 4,5:1) de las piezas del kit que ponen texto sobre un color o una
// capa translúcida: la cifra de la pastilla elegida de `ContadoresFiltro` y el texto de las islas
// (`--iris-isla-fondo`) sobre lo peor que puede haber detrás. Los valores salen de iris-tokens.css.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ContadoresFiltro } from "./componentes/grupo-segmentado";

const tokens = readFileSync(fileURLToPath(new URL("./estilos/iris-tokens.css", import.meta.url)), "utf8");
const [claro = "", oscuro = ""] = tokens.split("/* ---------- Tema oscuro ---------- */");
const valor = (bloque: string, nombre: string) => new RegExp(`--iris-${nombre}:\\s*([^;]+);`).exec(bloque)?.[1]?.trim() ?? "";

type Rgb = [number, number, number];

function hex(h: string): Rgb {
    const limpio = h.replace("#", "");
    return [0, 2, 4].map((i) => parseInt(limpio.slice(i, i + 2), 16)) as Rgb;
}

/** `rgb(15 20 36 / 0.92)` → color y alfa. */
function rgba(texto: string): { color: Rgb; alfa: number } {
    const m = /rgb\(\s*(\d+)\s+(\d+)\s+(\d+)\s*\/\s*([\d.]+)\s*\)/.exec(texto);
    if (!m) throw new Error(`no es rgb(… / a): ${texto}`);
    return { color: [Number(m[1]), Number(m[2]), Number(m[3])], alfa: Number(m[4]) };
}

function sobre(arriba: Rgb, alfa: number, abajo: Rgb): Rgb {
    return arriba.map((v, i) => Math.round(v * alfa + (abajo[i] ?? 0) * (1 - alfa))) as Rgb;
}

function luminancia(c: Rgb): number {
    const [r = 0, g = 0, b = 0] = c.map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contraste(a: Rgb, b: Rgb): number {
    const [x, y] = [luminancia(a), luminancia(b)];
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const BLANCO: Rgb = [255, 255, 255];
const NEGRO: Rgb = [0, 0, 0];

describe("contraste de las piezas del kit", () => {
    it("ContadoresFiltro: la cifra de la elegida va sin velo, sobre el índigo sólido, y pasa 4,5:1", () => {
        const html = renderToStaticMarkup(<ContadoresFiltro etiqueta="Estado" valor="a" alCambiar={() => undefined} opciones={[{ valor: "a", etiqueta: "Todos", contador: 12 }]} />);
        expect(html).not.toContain("color-mix");
        expect(html).toContain("group-data-selected/filtro:bg-transparent");
        for (const bloque of [claro, oscuro]) {
            expect(contraste(hex(valor(bloque, "sobre-primario")), hex(valor(bloque, "primario")))).toBeGreaterThanOrEqual(4.5);
        }
    });

    it("islas: el texto apagado pasa 4,5:1 sobre la isla aunque detrás haya lo opuesto (blanco en oscuro, negro en claro)", () => {
        const islaClaro = rgba(valor(claro, "isla-fondo"));
        const islaOscuro = rgba(valor(oscuro, "isla-fondo"));
        expect(contraste(hex(valor(claro, "texto-apagado")), sobre(islaClaro.color, islaClaro.alfa, NEGRO))).toBeGreaterThanOrEqual(4.5);
        // Un mapa OSM detrás de la isla en oscuro: el peor caso es blanco.
        expect(contraste(hex(valor(oscuro, "texto-apagado")), sobre(islaOscuro.color, islaOscuro.alfa, BLANCO))).toBeGreaterThanOrEqual(4.5);
    });

    it("isla dinámica: cápsula oscura igual en los dos temas; texto, «Guardar» y botones pasan 4,5:1", () => {
        // Los tokens van solo en el bloque claro: el oscuro no los redefine (misma cápsula).
        expect(oscuro).not.toMatch(/--iris-isla-dinamica-fondo/);
        const v = (n: string) => hex(valor(claro, `isla-dinamica-${n}`));
        expect(valor(claro, "isla-dinamica-fondo")).toBe("#0f172a");
        expect(valor(claro, "isla-dinamica-texto")).toBe("#f8fafc");
        expect(valor(claro, "isla-dinamica-primario")).toBe("#4f46e5");
        expect(contraste(v("texto"), v("fondo"))).toBeGreaterThanOrEqual(4.5);
        expect(contraste(v("tenue"), v("fondo"))).toBeGreaterThanOrEqual(4.5);
        expect(contraste(v("primario-texto"), v("primario"))).toBeGreaterThanOrEqual(4.5);
        expect(contraste(v("primario-texto"), v("primario-hover"))).toBeGreaterThanOrEqual(4.5);
        expect(contraste(v("secundario-texto"), v("secundario"))).toBeGreaterThanOrEqual(4.5);
        expect(contraste(v("secundario-texto"), v("fondo"))).toBeGreaterThanOrEqual(4.5);
        expect(contraste(v("peligro-texto"), v("secundario"))).toBeGreaterThanOrEqual(4.5);
        // Íconos de estado, avance y foco (no texto): 3:1 sobre la cápsula.
        for (const n of ["atencion", "exito", "peligro", "avance", "foco"]) expect(contraste(v(n), v("fondo"))).toBeGreaterThanOrEqual(3);
    });

    it("sin transparencias (prefers-reduced-transparency): islas opacas y sin desenfoque", () => {
        const bloque = /@media \(prefers-reduced-transparency: reduce\) \{([\s\S]*?)\n\}/.exec(tokens)?.[1] ?? "";
        expect(bloque).toMatch(/--iris-isla-fondo:\s*#ffffff;/);
        expect(bloque).toMatch(/--iris-isla-fondo:\s*#0f1424;/);
        expect(bloque.match(/--iris-isla-desenfoque:\s*none;/g)).toHaveLength(2);
    });
});
