import type { Schema } from "@iris/contratos";
import { z } from "zod";
import { api, resolver } from "@/lib/api/cliente";
import type { Permiso } from "@/lib/menu";
import type { AparienciaPublica, Paleta } from "./tema";

/*
 * Administración › Apariencia (API: internal/nucleo/apariencia): tipos de `packages/contratos`, las
 * llamadas, el esquema zod espejo del validador del servidor y la lógica pura de la pantalla.
 */

export type Apariencia = Schema<"Apariencia">;
export type TemaApariencia = Schema<"TemaApariencia">;
export type ArchivoApariencia = Schema<"ArchivoApariencia">;
export type EntradaApariencia = Schema<"CuerpoGuardarApariencia">;
export type CodigoTema = Apariencia["tema"];
export type ModoApariencia = Apariencia["modoPredeterminado"];

export const PERMISO_VER_APARIENCIA = "apariencia.ver" satisfies Permiso;
export const PERMISO_EDITAR_APARIENCIA = "apariencia.editar" satisfies Permiso;
export const PERMISO_SUBIR_LOGO = "apariencia.subir_logo" satisfies Permiso;
export const PERMISO_QUITAR_LOGO = "apariencia.quitar_logo" satisfies Permiso;
export const PERMISO_SUBIR_FONDO = "apariencia.subir_fondo" satisfies Permiso;
export const PERMISO_QUITAR_FONDO = "apariencia.quitar_fondo" satisfies Permiso;
export const PERMISO_RESTABLECER_APARIENCIA = "apariencia.restablecer" satisfies Permiso;

/** Logo o fondo del inicio de sesión. */
export type UsoArchivo = "logo" | "fondo";

export const LIMITE_BYTES: Record<UsoArchivo, number> = { logo: 512 * 1024, fondo: 1536 * 1024 };
export const TIPOS_ARCHIVO: Record<UsoArchivo, readonly string[]> = {
    logo: ["image/png", "image/svg+xml"],
    fondo: ["image/png", "image/jpeg", "image/webp", "image/svg+xml"],
};
export const ACEPTA: Record<UsoArchivo, string> = {
    logo: ".png,.svg,image/png,image/svg+xml",
    fondo: ".png,.jpg,.jpeg,.webp,.svg,image/png,image/jpeg,image/webp,image/svg+xml",
};
export const TEXTO_TIPOS: Record<UsoArchivo, string> = { logo: "PNG o SVG, hasta 512 KB", fondo: "PNG, JPEG, WebP o SVG, hasta 1,5 MB" };

// --- Llamadas -----------------------------------------------------------------------------------

export function leerApariencia(signal?: AbortSignal) {
    return resolver(api().GET("/api/v1/apariencia", { signal }));
}

export function guardarApariencia(entrada: EntradaApariencia, clave: string) {
    return resolver(api().PUT("/api/v1/apariencia", { params: { header: { "Idempotency-Key": clave } }, body: entrada }));
}

/** Sube el archivo (multipart, parte «archivo»): el servidor decide el tipo por su firma. */
export function subirArchivo(uso: UsoArchivo, archivo: File) {
    const datos = new FormData();
    datos.append("archivo", archivo, archivo.name);
    const opciones = { body: { archivo: archivo.name }, bodySerializer: () => datos };
    return uso === "logo"
        ? resolver(api().POST("/api/v1/apariencia/logo-login", opciones))
        : resolver(api().POST("/api/v1/apariencia/fondo-login", opciones));
}

export function quitarArchivo(uso: UsoArchivo, version: number, clave: string) {
    const opciones = { params: { header: { "Idempotency-Key": clave } }, body: { version } };
    return uso === "logo"
        ? resolver(api().POST("/api/v1/apariencia/logo-login/quitar", opciones))
        : resolver(api().POST("/api/v1/apariencia/fondo-login/quitar", opciones));
}

export function restablecerApariencia(version: number, clave: string) {
    return resolver(api().POST("/api/v1/apariencia/restablecer", { params: { header: { "Idempotency-Key": clave } }, body: { version } }));
}

// --- Formulario ---------------------------------------------------------------------------------

/** Una línea, sin caracteres invisibles (de control, de formato ni separadores), como el servidor. */
const unaLinea = (v: string) => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v);
const largo = (v: string) => [...v].length;

export const esquemaApariencia = z.object({
    tema: z.enum(["indigo", "azul", "violeta", "esmeralda", "naranja", "rosa", "pizarra"]),
    modoPredeterminado: z.enum(["sistema", "claro", "oscuro"]),
    marca: z
        .string()
        .trim()
        .min(1, "Escribe el nombre de la marca")
        .refine((v) => largo(v) <= 60, "Hasta 60 caracteres")
        .refine(unaLinea, "Escríbelo en una sola línea, sin caracteres invisibles"),
    eslogan: z
        .string()
        .trim()
        .refine((v) => largo(v) <= 120, "Hasta 120 caracteres")
        .refine(unaLinea, "Escríbelo en una sola línea, sin caracteres invisibles"),
});
export type ValoresApariencia = z.infer<typeof esquemaApariencia>;
export const CAMPOS_APARIENCIA = ["tema", "modoPredeterminado", "marca", "eslogan"] as const;

export function valoresApariencia(a: Apariencia): ValoresApariencia {
    return { tema: a.tema, modoPredeterminado: a.modoPredeterminado, marca: a.marca, eslogan: a.eslogan };
}

export function entradaApariencia(version: number, v: ValoresApariencia): EntradaApariencia {
    return { version, ...v };
}

/** La paleta de un tema del catálogo (el índigo de fábrica si no está). */
export function paletaDeTema(temas: readonly TemaApariencia[] | null | undefined, codigo: string): Paleta {
    const t = temas?.find((x) => x.codigo === codigo) ?? temas?.[0];
    return t
        ? { color: t.codigo, claro: t.claro, claroHover: t.claroHover, oscuro: t.oscuro, oscuroHover: t.oscuroHover }
        : { color: "indigo", claro: "#4f46e5", claroHover: "#4338ca", oscuro: "#818cf8", oscuroHover: "#a5b4fc" };
}

/** La apariencia pública que resulta de lo guardado (para aplicarla en el panel tras guardar). */
export function publicaDe(a: Apariencia): AparienciaPublica {
    return {
        paleta: paletaDeTema(a.temas, a.tema),
        modoPredeterminado: a.modoPredeterminado,
        marca: a.marca,
        eslogan: a.eslogan,
        logoLogin: a.logoLogin?.url ?? null,
        fondoLogin: a.fondoLogin?.url ?? null,
        version: a.version,
    };
}

// --- Archivos -----------------------------------------------------------------------------------

/**
 * Revisión rápida en el navegador antes de subir (el servidor vuelve a decidir por la firma): el
 * tamaño y la extensión o el tipo que dice el navegador. `null` si se puede intentar.
 */
export function problemaArchivo(uso: UsoArchivo, archivo: Pick<File, "name" | "size" | "type">): string | null {
    if (archivo.size === 0) return "El archivo está vacío.";
    if (archivo.size > LIMITE_BYTES[uso]) return `${uso === "logo" ? "El logo" : "El fondo"} puede pesar hasta ${uso === "logo" ? "512 KB" : "1,5 MB"}.`;
    const ext = archivo.name.toLowerCase().split(".").pop() ?? "";
    const porExtension: Record<string, string> = { png: "image/png", svg: "image/svg+xml", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" };
    const tipo = archivo.type || porExtension[ext] || "";
    if (!TIPOS_ARCHIVO[uso].includes(tipo)) return `${uso === "logo" ? "El logo" : "El fondo"} debe ser ${uso === "logo" ? "PNG o SVG" : "PNG, JPEG, WebP o SVG"}.`;
    return null;
}

/** Tamaño legible («320 KB», «1,2 MB»). */
export function tamanoLegible(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(Math.round((bytes / (1024 * 1024)) * 10) / 10).toString().replace(".", ",")} MB`;
}
