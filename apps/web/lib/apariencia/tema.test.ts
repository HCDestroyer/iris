import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { entradaApariencia, paletaDeTema, problemaArchivo, publicaDe, esquemaApariencia, tamanoLegible, type Apariencia, type TemaApariencia } from "./datos";
import { APARIENCIA_FABRICA, aplicarTema, cssTema, ID_ESTILO_TEMA, normalizarApariencia, PALETA_FABRICA, paletaValida, temaInicial, type Paleta } from "./tema";

const aqui = path.dirname(fileURLToPath(import.meta.url));

const ESMERALDA: Paleta = { color: "esmeralda", claro: "#047a47", claroHover: "#065f3a", oscuro: "#34d58a", oscuroHover: "#7ee8b0" };
const ROSA: Paleta = { color: "rosa", claro: "#be185d", claroHover: "#9d174d", oscuro: "#f472b6", oscuroHover: "#f9a8d4" };

/** Contraste WCAG entre dos #rrggbb (el mismo cálculo que la API, internal/nucleo/apariencia/temas.go). */
function contraste(a: string, b: string): number {
    const lum = (hex: string) =>
        [1, 3, 5]
            .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
            .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
            .reduce((s, c, i) => s + c * ([0.2126, 0.7152, 0.0722][i] ?? 0), 0);
    const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m) as [number, number];
    return (x + 0.05) / (y + 0.05);
}

describe("tema de la apariencia", () => {
    it("el índigo de fábrica no agrega CSS: los tokens ya son índigo", () => {
        expect(cssTema(PALETA_FABRICA)).toBe("");
        expect(cssTema(null)).toBe("");
        // El de fábrica es el de los tokens (docs/marca/iris-tokens.css).
        const tokens = readFileSync(path.resolve(aqui, "../../../../packages/ui/src/estilos/iris-tokens.css"), "utf8");
        expect(tokens).toContain(`--iris-primario: ${PALETA_FABRICA.claro};`);
        expect(tokens).toContain(`--iris-primario: ${PALETA_FABRICA.oscuro};`);
    });

    it("otro tema sobrescribe el primario, su degradado y su tinte, en claro y en oscuro, ganando por especificidad", () => {
        const css = cssTema(ESMERALDA);
        const [claro, oscuro] = css.split("\n") as [string, string];
        expect(claro.startsWith(":root:not(.dark),")).toBe(true);
        expect(claro).toContain("--iris-primario:#047a47");
        expect(claro).toContain("--iris-primario-hover:#065f3a");
        expect(claro).toContain("--iris-primario-texto:#065f3a");
        expect(claro).toContain("--iris-gradiente:linear-gradient(135deg, #047a47, #06b6d4)");
        expect(claro).toContain("--iris-gradiente-texto:linear-gradient(135deg, #047a47, #065f3a 55%, #0e7490)");
        expect(claro).toContain("--iris-primario-suave:color-mix(in srgb, #047a47 10%, #ffffff)");
        expect(oscuro.startsWith(":root.dark,")).toBe(true);
        expect(oscuro).toContain("--iris-primario:#34d58a");
        expect(oscuro).toContain("--iris-primario-hover:#7ee8b0");
        expect(oscuro).toContain("--iris-primario-suave:color-mix(in srgb, #34d58a 14%, transparent)");
        // El texto sobre el primario no se toca: blanco en claro, #0B0F1A en oscuro (iris-tokens.css).
        expect(css).not.toContain("--iris-sobre-primario");
        // Ni el cian del acento ni ningún teal.
        expect(css).not.toMatch(/#14b8a6|#0d9488|#2dd4bf|teal/i);
    });

    it("solo acepta colores #rrggbb: nada de CSS inyectado desde la respuesta", () => {
        const mala = { ...ROSA, claro: "red;}body{display:none" };
        expect(paletaValida(mala)).toBe(false);
        expect(cssTema(mala as Paleta)).toBe("");
        expect(paletaValida({ ...ROSA, color: "teal" })).toBe(false);
        expect(paletaValida(ROSA)).toBe(true);
    });

    it("normaliza la respuesta pública: lo raro vuelve a fábrica y las rutas solo pueden ser las de la API", () => {
        expect(normalizarApariencia(null)).toEqual(APARIENCIA_FABRICA);
        expect(normalizarApariencia("hola")).toEqual(APARIENCIA_FABRICA);
        const a = normalizarApariencia({
            paleta: ROSA,
            modoPredeterminado: "oscuro",
            marca: "  RedSur ",
            eslogan: " Internet que llega ",
            logoLogin: "/api/v1/apariencia/archivos/logo-login-0123456789abcdef-a1b2c3d4.svg",
            fondoLogin: "https://evil.example/fondo.png",
            version: 4,
        });
        expect(a).toEqual({
            paleta: ROSA,
            modoPredeterminado: "oscuro",
            marca: "RedSur",
            eslogan: "Internet que llega",
            logoLogin: "/api/v1/apariencia/archivos/logo-login-0123456789abcdef-a1b2c3d4.svg",
            fondoLogin: null,
            version: 4,
        });
        expect(normalizarApariencia({ paleta: { ...ROSA, oscuro: "url(x)" }, modoPredeterminado: "noche", marca: "" })).toMatchObject({ paleta: PALETA_FABRICA, modoPredeterminado: "sistema", marca: "Iris" });
        expect(normalizarApariencia({ logoLogin: 'javascript:alert(1)"' }).logoLogin).toBeNull();
    });

    it("el modo predeterminado es solo el inicial de next-themes", () => {
        expect(temaInicial("sistema")).toBe("system");
        expect(temaInicial("claro")).toBe("light");
        expect(temaInicial("oscuro")).toBe("dark");
    });

    it("aplicarTema cambia el <style> de la página (lo crea si no está)", () => {
        const estilos: { id: string; textContent: string }[] = [];
        const documento = {
            getElementById: (id: string) => estilos.find((e) => e.id === id) ?? null,
            createElement: () => ({ id: "", textContent: "" }),
            head: { appendChild: (e: { id: string; textContent: string }) => estilos.push(e) },
        } as unknown as Document;
        aplicarTema(ROSA, documento);
        expect(estilos).toHaveLength(1);
        expect(estilos[0]?.id).toBe(ID_ESTILO_TEMA);
        expect(estilos[0]?.textContent).toContain("--iris-primario:#be185d");
        aplicarTema(PALETA_FABRICA, documento);
        expect(estilos).toHaveLength(1);
        expect(estilos[0]?.textContent).toBe("");
    });
});

const sinColor = ({ claro, claroHover, oscuro, oscuroHover }: Paleta) => ({ claro, claroHover, oscuro, oscuroHover });
const TEMAS: TemaApariencia[] = [
    { codigo: "indigo", nombre: "Índigo", claro: "#4f46e5", claroHover: "#4338ca", oscuro: "#818cf8", oscuroHover: "#a5b4fc" },
    { codigo: "esmeralda", nombre: "Esmeralda", ...sinColor(ESMERALDA) },
    { codigo: "rosa", nombre: "Rosa", ...sinColor(ROSA) },
];

describe("pantalla Apariencia (lógica)", () => {
    it("la paleta del tema elegido sale del catálogo; uno desconocido, el primero (índigo)", () => {
        expect(paletaDeTema(TEMAS, "rosa")).toEqual(ROSA);
        expect(paletaDeTema(TEMAS, "x")).toEqual(PALETA_FABRICA);
        expect(paletaDeTema(null, "rosa")).toEqual(PALETA_FABRICA);
        // Cada paleta del catálogo de prueba pasa 4,5:1 contra el blanco (claro) y #0B0F1A (oscuro).
        for (const t of TEMAS) {
            expect(contraste(t.claro, "#ffffff"), t.codigo).toBeGreaterThanOrEqual(4.5);
            expect(contraste(t.oscuro, "#0b0f1a"), t.codigo).toBeGreaterThanOrEqual(4.5);
        }
    });

    it("lo guardado se vuelve la apariencia pública del panel", () => {
        const a: Apariencia = {
            tema: "rosa",
            modoPredeterminado: "claro",
            marca: "RedSur",
            eslogan: "Hola",
            logoLogin: { nombre: "logo-login-0123456789abcdef-a1b2c3d4.png", url: "/api/v1/apariencia/archivos/logo-login-0123456789abcdef-a1b2c3d4.png", mime: "image/png", tamano: 10, sha256: "x" },
            fabrica: false,
            version: 3,
            actualizadoEn: "2026-12-03T15:00:00Z",
            temas: TEMAS,
            limites: { marca: 60, eslogan: 120, logoBytes: 524288, fondoBytes: 1572864 },
        };
        expect(publicaDe(a)).toEqual({ paleta: ROSA, modoPredeterminado: "claro", marca: "RedSur", eslogan: "Hola", logoLogin: a.logoLogin?.url, fondoLogin: null, version: 3 });
        expect(entradaApariencia(3, { tema: "azul", modoPredeterminado: "oscuro", marca: "X", eslogan: "" })).toEqual({ version: 3, tema: "azul", modoPredeterminado: "oscuro", marca: "X", eslogan: "" });
    });

    it("el esquema es espejo del validador del servidor", () => {
        const base = { tema: "indigo", modoPredeterminado: "sistema", marca: "Iris", eslogan: "" };
        expect(esquemaApariencia.safeParse(base).success).toBe(true);
        expect(esquemaApariencia.safeParse({ ...base, marca: "ñ".repeat(60), eslogan: "é".repeat(120) }).success).toBe(true);
        expect(esquemaApariencia.safeParse({ ...base, marca: "   " }).success).toBe(false);
        expect(esquemaApariencia.safeParse({ ...base, marca: "ñ".repeat(61) }).success).toBe(false);
        expect(esquemaApariencia.safeParse({ ...base, marca: "Iris\nRed" }).success).toBe(false);
        expect(esquemaApariencia.safeParse({ ...base, eslogan: "a".repeat(121) }).success).toBe(false);
        expect(esquemaApariencia.safeParse({ ...base, eslogan: "hola‮" }).success).toBe(false);
        expect(esquemaApariencia.safeParse({ ...base, tema: "teal" }).success).toBe(false);
        expect(esquemaApariencia.safeParse({ ...base, modoPredeterminado: "noche" }).success).toBe(false);
    });

    it("revisa el archivo antes de subirlo (el servidor decide por la firma)", () => {
        expect(problemaArchivo("logo", { name: "logo.png", size: 1000, type: "image/png" })).toBeNull();
        expect(problemaArchivo("logo", { name: "logo.svg", size: 1000, type: "" })).toBeNull();
        expect(problemaArchivo("logo", { name: "foto.jpg", size: 1000, type: "image/jpeg" })).toBe("El logo debe ser PNG o SVG.");
        expect(problemaArchivo("logo", { name: "logo.png", size: 512 * 1024 + 1, type: "image/png" })).toBe("El logo puede pesar hasta 512 KB.");
        expect(problemaArchivo("fondo", { name: "fondo.webp", size: 1536 * 1024, type: "image/webp" })).toBeNull();
        expect(problemaArchivo("fondo", { name: "fondo.jpg", size: 1536 * 1024 + 1, type: "image/jpeg" })).toBe("El fondo puede pesar hasta 1,5 MB.");
        expect(problemaArchivo("fondo", { name: "fondo.gif", size: 10, type: "image/gif" })).toBe("El fondo debe ser PNG, JPEG, WebP o SVG.");
        expect(problemaArchivo("fondo", { name: "vacio.png", size: 0, type: "image/png" })).toBe("El archivo está vacío.");
        expect(tamanoLegible(320 * 1024)).toBe("320 KB");
        expect(tamanoLegible(1.2 * 1024 * 1024)).toBe("1,2 MB");
    });
});
