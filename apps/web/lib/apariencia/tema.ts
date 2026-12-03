import type { Schema } from "@iris/contratos";

/*
 * Apariencia de la instalación en el panel (API: internal/nucleo/apariencia). Lógica pura: la
 * paleta del tema elegido se vuelve un bloque CSS que sobrescribe los tokens `--iris-*` del color
 * principal, su degradado y su tinte, en claro y en oscuro. Si la API no responde o trae algo raro,
 * queda el índigo de fábrica (los tokens de `iris-tokens.css` ya son índigo).
 */

export type AparienciaPublica = Schema<"AparienciaPublica">;
export type Paleta = Schema<"PaletaApariencia">;
export type ModoPredeterminado = AparienciaPublica["modoPredeterminado"];

/** `id` del `<style>` que lleva el tema (uno solo en la página). */
export const ID_ESTILO_TEMA = "apariencia-tema";

/** Cian fijo del acento (claro) y su versión para texto blanco encima (cian 700). */
const CIAN = "#06b6d4";
const CIAN_TEXTO = "#0e7490";

export const PALETA_FABRICA: Paleta = { color: "indigo", claro: "#4f46e5", claroHover: "#4338ca", oscuro: "#818cf8", oscuroHover: "#a5b4fc" };

export const APARIENCIA_FABRICA: AparienciaPublica = {
    paleta: PALETA_FABRICA,
    modoPredeterminado: "sistema",
    marca: "Iris",
    eslogan: "",
    logoLogin: null,
    fondoLogin: null,
    version: 0,
};

const HEX = /^#[0-9a-f]{6}$/;
const COLORES = new Set<string>(["indigo", "azul", "violeta", "esmeralda", "naranja", "rosa", "pizarra"]);
const MODOS = new Set<string>(["sistema", "claro", "oscuro"]);
/** Rutas de los archivos: solo las de la API, con el nombre que arma el servidor (nunca otra URL). */
const RUTA_ARCHIVO = /^\/api\/v1\/apariencia\/archivos\/(logo|fondo)-login-[0-9a-f]{16}-[0-9a-f]{8}\.(png|jpg|webp|svg)$/;

function esObjeto(v: unknown): v is Record<string, unknown> {
    return typeof v === "object" && v !== null;
}

/** La paleta solo se usa si cada color es `#rrggbb`: va dentro de un `<style>` (nada de CSS inyectado). */
export function paletaValida(v: unknown): v is Paleta {
    return (
        esObjeto(v) &&
        typeof v.color === "string" &&
        COLORES.has(v.color) &&
        [v.claro, v.claroHover, v.oscuro, v.oscuroHover].every((c) => typeof c === "string" && HEX.test(c))
    );
}

function rutaArchivo(v: unknown): string | null {
    return typeof v === "string" && RUTA_ARCHIVO.test(v) ? v : null;
}

function texto(v: unknown, max: number, porDefecto: string): string {
    return typeof v === "string" && v.length <= max * 4 ? v : porDefecto;
}

/**
 * Normaliza lo que respondió `GET /apariencia/publica`. Lo que no es válido vuelve al valor de
 * fábrica: una respuesta rara nunca rompe el panel ni mete CSS o una URL ajena.
 */
export function normalizarApariencia(v: unknown): AparienciaPublica {
    if (!esObjeto(v)) return APARIENCIA_FABRICA;
    const marca = texto(v.marca, 60, "Iris").trim();
    return {
        paleta: paletaValida(v.paleta) ? v.paleta : PALETA_FABRICA,
        modoPredeterminado: typeof v.modoPredeterminado === "string" && MODOS.has(v.modoPredeterminado) ? (v.modoPredeterminado as ModoPredeterminado) : "sistema",
        marca: marca === "" ? "Iris" : marca,
        eslogan: texto(v.eslogan, 120, "").trim(),
        logoLogin: rutaArchivo(v.logoLogin),
        fondoLogin: rutaArchivo(v.fondoLogin),
        version: typeof v.version === "number" && Number.isInteger(v.version) ? v.version : 0,
    };
}

/** El modo predeterminado como lo entiende next-themes. */
export function temaInicial(modo: ModoPredeterminado): "system" | "light" | "dark" {
    return modo === "claro" ? "light" : modo === "oscuro" ? "dark" : "system";
}

/** Variables del color principal en claro (texto blanco encima). */
export function variablesClaro(p: Paleta): Record<string, string> {
    return {
        "--iris-primario": p.claro,
        "--iris-primario-hover": p.claroHover,
        "--iris-primario-suave": `color-mix(in srgb, ${p.claro} 10%, #ffffff)`,
        "--iris-primario-texto": p.claroHover,
        "--iris-gradiente": `linear-gradient(135deg, ${p.claro}, ${CIAN})`,
        "--iris-gradiente-texto": `linear-gradient(135deg, ${p.claro}, ${p.claroHover} 55%, ${CIAN_TEXTO})`,
        "--iris-aura-1": `color-mix(in srgb, ${p.claro} 14%, #ffffff)`,
        "--iris-grafica-1": p.claro,
    };
}

/** Variables del color principal en oscuro (texto #0B0F1A encima; el degradado con texto queda el claro). */
export function variablesOscuro(p: Paleta): Record<string, string> {
    return {
        "--iris-primario": p.oscuro,
        "--iris-primario-hover": p.oscuroHover,
        "--iris-primario-suave": `color-mix(in srgb, ${p.oscuro} 14%, transparent)`,
        "--iris-primario-texto": p.oscuroHover,
        "--iris-gradiente": `linear-gradient(135deg, ${p.claro}, ${CIAN})`,
        "--iris-gradiente-texto": `linear-gradient(135deg, ${p.claro}, ${p.claroHover} 55%, ${CIAN_TEXTO})`,
        "--iris-aura-1": `color-mix(in srgb, ${p.claro} 22%, transparent)`,
        "--iris-grafica-1": p.oscuro,
    };
}

function bloque(selector: string, variables: Record<string, string>): string {
    return `${selector}{${Object.entries(variables)
        .map(([k, v]) => `${k}:${v}`)
        .join(";")}}`;
}

/**
 * CSS del tema: gana a `iris-tokens.css` por especificidad (`:root:not(.dark)` y `:root.dark`), sin
 * depender del orden de las hojas. El índigo de fábrica no necesita nada (los tokens ya lo son). Los
 * colores se vuelven a validar aquí: una paleta inválida da el CSS de fábrica (vacío).
 */
export function cssTema(p: Paleta | null | undefined): string {
    if (!paletaValida(p) || p.color === "indigo") return "";
    return [
        bloque(":root:not(.dark),:root.light,:root[data-theme='light']", variablesClaro(p)),
        bloque(":root.dark,:root[data-theme='dark']", variablesOscuro(p)),
    ].join("\n");
}

/** Cambia el tema de la página ya abierta (tras guardar o al leer la apariencia en el navegador). */
export function aplicarTema(p: Paleta | null | undefined, documento: Document = document): void {
    let estilo = documento.getElementById(ID_ESTILO_TEMA);
    if (!estilo) {
        estilo = documento.createElement("style");
        estilo.id = ID_ESTILO_TEMA;
        documento.head.appendChild(estilo);
    }
    const css = cssTema(p);
    if (estilo.textContent !== css) estilo.textContent = css;
}
