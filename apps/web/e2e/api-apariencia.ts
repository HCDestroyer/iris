import type { Schema } from "@iris/contratos";
import type { Request, Route } from "@playwright/test";
import {
    PERMISO_EDITAR_APARIENCIA,
    PERMISO_QUITAR_FONDO,
    PERMISO_QUITAR_LOGO,
    PERMISO_RESTABLECER_APARIENCIA,
    PERMISO_SUBIR_FONDO,
    PERMISO_SUBIR_LOGO,
    PERMISO_VER_APARIENCIA,
    type Apariencia,
    type EntradaApariencia,
    type TemaApariencia,
} from "../lib/apariencia/datos";
import type { AparienciaPublica } from "../lib/apariencia/tema";

/*
 * Apariencia de la instalación en la API falsa (internal/nucleo/apariencia), tipada con
 * `packages/contratos`. Una sola fila: exige operar sin límite de empresa (403), versión (409), y
 * el logo y el fondo por su «huella» (aquí, un contador). Los archivos subidos se sirven tal cual.
 */

type Problema = Schema<"Problema">;

export const PERMISOS_APARIENCIA = [
    PERMISO_VER_APARIENCIA,
    PERMISO_EDITAR_APARIENCIA,
    PERMISO_SUBIR_LOGO,
    PERMISO_QUITAR_LOGO,
    PERMISO_SUBIR_FONDO,
    PERMISO_QUITAR_FONDO,
    PERMISO_RESTABLECER_APARIENCIA,
] as const;

/** El catálogo de la API (temas.go). */
export const TEMAS: TemaApariencia[] = [
    { codigo: "indigo", nombre: "Índigo", claro: "#4f46e5", claroHover: "#4338ca", oscuro: "#818cf8", oscuroHover: "#a5b4fc" },
    { codigo: "azul", nombre: "Azul", claro: "#2563eb", claroHover: "#1d4ed8", oscuro: "#60a5fa", oscuroHover: "#93c5fd" },
    { codigo: "violeta", nombre: "Violeta", claro: "#7c3aed", claroHover: "#6d28d9", oscuro: "#a78bfa", oscuroHover: "#c4b5fd" },
    { codigo: "esmeralda", nombre: "Esmeralda", claro: "#047a47", claroHover: "#065f3a", oscuro: "#34d58a", oscuroHover: "#7ee8b0" },
    { codigo: "naranja", nombre: "Naranja", claro: "#c2410c", claroHover: "#9a3412", oscuro: "#fb923c", oscuroHover: "#fdba74" },
    { codigo: "rosa", nombre: "Rosa", claro: "#be185d", claroHover: "#9d174d", oscuro: "#f472b6", oscuroHover: "#f9a8d4" },
    { codigo: "pizarra", nombre: "Pizarra", claro: "#475569", claroHover: "#334155", oscuro: "#94a3b8", oscuroHover: "#cbd5e1" },
];

/** Logo de ejemplo (SVG) y fondo de ejemplo (SVG con un degradado suave). */
export const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 48"><rect width="48" height="48" rx="12" fill="#047a47"/><path d="M12 32a12 12 0 0 1 24 0" stroke="#fff" stroke-width="4" fill="none" stroke-linecap="round"/><text x="58" y="32" font-family="system-ui,sans-serif" font-size="22" font-weight="700" fill="#047a47">RedSur</text></svg>`;
export const FONDO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice"><defs><linearGradient id="f" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0f3d2e"/><stop offset="1" stop-color="#5fb38c"/></linearGradient></defs><rect width="1600" height="1000" fill="url(#f)"/><circle cx="1300" cy="200" r="260" fill="#ffffff" fill-opacity="0.08"/><circle cx="250" cy="850" r="320" fill="#ffffff" fill-opacity="0.06"/></svg>`;

const INDIGO: TemaApariencia = { codigo: "indigo", nombre: "Índigo", claro: "#4f46e5", claroHover: "#4338ca", oscuro: "#818cf8", oscuroHover: "#a5b4fc" };

export type OpcionesApariencia = {
    tema?: Apariencia["tema"];
    modoPredeterminado?: Apariencia["modoPredeterminado"];
    marca?: string;
    eslogan?: string;
    /** Con logo y fondo de ejemplo ya subidos. */
    conArchivos?: boolean;
    /** El primer PUT responde 409. */
    conflicto?: boolean;
    /** La lectura pública falla (500): el panel se queda en índigo. */
    fallaPublica?: boolean;
};

type ArchivoFalso = { nombre: string; mime: string; contenido: Buffer };

export type ApiApariencia = {
    /** Cuerpos de `PUT /apariencia` con su Idempotency-Key. */
    guardados: { cuerpo: EntradaApariencia; idempotencia: string | undefined }[];
    /** Subidas (logo o fondo) con su tamaño. */
    subidas: { uso: "logo" | "fondo"; tamano: number }[];
    quitados: ("logo" | "fondo")[];
    restablecidos: number;
    manejarPublica: (route: Route, ruta: string) => Promise<boolean>;
    manejar: (x: Pedido) => Promise<boolean>;
};

type Pedido = { route: Route; req: Request; metodo: string; ruta: string; cuerpo: unknown; idempotencia: string | undefined; puede: (p: string) => boolean; sinLimiteDeEmpresa: boolean };

const P = (codigo: string, status: number, title: string): Problema => ({ type: `urn:iris:problema:${codigo}`, title, status });
const json = (route: Route, cuerpo: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(cuerpo) });
const problema = (route: Route, p: Problema) => route.fulfill({ status: p.status, headers: { "Content-Type": "application/problem+json" }, body: JSON.stringify(p) });

/** La parte «archivo» de un multipart/form-data. */
function archivoDelMultipart(req: Request): Buffer | null {
    const tipo = req.headers()["content-type"] ?? "";
    const limite = /boundary=(?:"([^"]+)"|([^;]+))/.exec(tipo);
    const cuerpo = req.postDataBuffer();
    if (!limite || !cuerpo) return null;
    const separador = Buffer.from(`--${limite[1] ?? limite[2]}`);
    const inicio = cuerpo.indexOf(Buffer.from('name="archivo"'));
    if (inicio < 0) return null;
    const datos = cuerpo.indexOf(Buffer.from("\r\n\r\n"), inicio) + 4;
    const fin = cuerpo.indexOf(separador, datos);
    return cuerpo.subarray(datos, fin - 2);
}

function tipoPorFirma(b: Buffer): string {
    if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
    if (b.subarray(0, 4).toString() === "RIFF" && b.subarray(8, 12).toString() === "WEBP") return "image/webp";
    if (b.toString("utf8").includes("<svg")) return "image/svg+xml";
    return "";
}

const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/svg+xml": "svg" };

export function apiApariencia(opciones: OpcionesApariencia | undefined) {
    let n = 0;
    const nuevoArchivo = (uso: "logo" | "fondo", mime: string, contenido: Buffer): ArchivoFalso => ({
        nombre: `${uso}-login-${(++n).toString(16).padStart(16, "0")}.${EXT[mime] ?? "bin"}`,
        mime,
        contenido,
    });
    let fila = {
        tema: opciones?.tema ?? ("indigo" as Apariencia["tema"]),
        modoPredeterminado: opciones?.modoPredeterminado ?? ("sistema" as Apariencia["modoPredeterminado"]),
        marca: opciones?.marca ?? "Iris",
        eslogan: opciones?.eslogan ?? "",
        logo: opciones?.conArchivos ? nuevoArchivo("logo", "image/svg+xml", Buffer.from(LOGO_SVG)) : null,
        fondo: opciones?.conArchivos ? nuevoArchivo("fondo", "image/svg+xml", Buffer.from(FONDO_SVG)) : null,
        version: 1,
    };
    let conflicto = opciones?.conflicto ?? false;
    const fallaPublica = opciones?.fallaPublica ?? false;
    const registro: Omit<ApiApariencia, "manejar" | "manejarPublica"> = { guardados: [], subidas: [], quitados: [], restablecidos: 0 };

    const archivo = (a: ArchivoFalso | null) => (a ? { nombre: a.nombre, url: `/api/v1/apariencia/archivos/${a.nombre}`, mime: a.mime as "image/png", tamano: a.contenido.length, sha256: "0".repeat(64) } : undefined);
    const tema = (): TemaApariencia => TEMAS.find((t) => t.codigo === fila.tema) ?? INDIGO;

    function ver(): Apariencia {
        const fabrica = fila.tema === "indigo" && fila.modoPredeterminado === "sistema" && fila.marca === "Iris" && fila.eslogan === "" && !fila.logo && !fila.fondo;
        const logo = archivo(fila.logo);
        const fondo = archivo(fila.fondo);
        return {
            tema: fila.tema,
            modoPredeterminado: fila.modoPredeterminado,
            marca: fila.marca,
            eslogan: fila.eslogan,
            ...(logo ? { logoLogin: logo } : {}),
            ...(fondo ? { fondoLogin: fondo } : {}),
            fabrica,
            version: fila.version,
            actualizadoEn: "2026-12-03T15:00:00Z",
            temas: TEMAS,
            limites: { marca: 60, eslogan: 120, logoBytes: 524288, fondoBytes: 1572864 },
        };
    }

    function publica(): AparienciaPublica {
        const t = tema();
        return {
            paleta: { color: t.codigo, claro: t.claro, claroHover: t.claroHover, oscuro: t.oscuro, oscuroHover: t.oscuroHover },
            modoPredeterminado: fila.modoPredeterminado,
            marca: fila.marca,
            eslogan: fila.eslogan,
            logoLogin: fila.logo ? `/api/v1/apariencia/archivos/${fila.logo.nombre}` : null,
            fondoLogin: fila.fondo ? `/api/v1/apariencia/archivos/${fila.fondo.nombre}` : null,
            version: fila.version,
        };
    }

    /** Lo público (sin sesión): la apariencia y sus archivos. No cuenta como petición del panel. */
    async function manejarPublica(route: Route, ruta: string): Promise<boolean> {
        if (ruta === "/api/v1/apariencia/publica") {
            if (fallaPublica) return (await problema(route, P("error_interno", 500, "Error interno")), true);
            return (await route.fulfill({ status: 200, contentType: "application/json", headers: { "Cache-Control": "no-cache", ETag: `"v${fila.version}"` }, body: JSON.stringify(publica()) }), true);
        }
        const m = /^\/api\/v1\/apariencia\/archivos\/(.+)$/.exec(ruta);
        if (!m) return false;
        const a = [fila.logo, fila.fondo].find((x) => x?.nombre === m[1]);
        if (!a) return (await problema(route, P("no_encontrado", 404, "No encontrado")), true);
        await route.fulfill({ status: 200, headers: { "Content-Type": a.mime, "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" }, body: a.contenido });
        return true;
    }

    async function manejar(x: Pedido): Promise<boolean> {
        const { route, metodo, ruta } = x;
        if (ruta !== "/api/v1/apariencia" && !ruta.startsWith("/api/v1/apariencia/")) return false;
        if (!x.sinLimiteDeEmpresa) return (await problema(route, P("prohibido", 403, "Sin permiso")), true);
        const prohibido = async (permiso: string) => !x.puede(permiso) && (await problema(route, P("prohibido", 403, `Falta el permiso ${permiso}`)), true);
        const conVersion = async (): Promise<boolean> => {
            const v = (x.cuerpo as { version?: number } | undefined)?.version;
            if (v !== fila.version) {
                await problema(route, P("conflicto_version", 409, "Conflicto de versión"));
                return false;
            }
            return true;
        };
        if (ruta === "/api/v1/apariencia" && metodo === "GET") {
            if (await prohibido(PERMISO_VER_APARIENCIA)) return true;
            return (await json(route, ver()), true);
        }
        if (ruta === "/api/v1/apariencia" && metodo === "PUT") {
            if (await prohibido(PERMISO_EDITAR_APARIENCIA)) return true;
            const entrada = x.cuerpo as EntradaApariencia;
            registro.guardados.push({ cuerpo: entrada, idempotencia: x.idempotencia });
            if (conflicto) {
                conflicto = false;
                return (await problema(route, P("conflicto_version", 409, "Conflicto de versión")), true);
            }
            if (!(await conVersion())) return true;
            const cambio = entrada.tema !== fila.tema || entrada.modoPredeterminado !== fila.modoPredeterminado || entrada.marca.trim() !== fila.marca || entrada.eslogan.trim() !== fila.eslogan;
            fila = { ...fila, tema: entrada.tema, modoPredeterminado: entrada.modoPredeterminado, marca: entrada.marca.trim(), eslogan: entrada.eslogan.trim(), version: fila.version + (cambio ? 1 : 0) };
            return (await json(route, ver()), true);
        }
        const subir = /^\/api\/v1\/apariencia\/(logo|fondo)-login$/.exec(ruta);
        if (subir && metodo === "POST") {
            const uso = subir[1] as "logo" | "fondo";
            if (await prohibido(uso === "logo" ? PERMISO_SUBIR_LOGO : PERMISO_SUBIR_FONDO)) return true;
            const b = archivoDelMultipart(x.req);
            if (!b || b.length === 0) return (await problema(route, P("validacion", 422, "Elige un archivo")), true);
            const mime = tipoPorFirma(b);
            const permitidos = uso === "logo" ? ["image/png", "image/svg+xml"] : ["image/png", "image/jpeg", "image/webp", "image/svg+xml"];
            if (!permitidos.includes(mime)) return (await problema(route, { ...P("tipo_no_permitido", 422, "Tipo no permitido"), detail: uso === "logo" ? "El logo debe ser PNG o SVG" : "El fondo debe ser PNG, JPEG, WebP o SVG" }), true);
            registro.subidas.push({ uso, tamano: b.length });
            fila = { ...fila, [uso]: nuevoArchivo(uso, mime, Buffer.from(b)), version: fila.version + 1 };
            return (await json(route, ver()), true);
        }
        const quitar = /^\/api\/v1\/apariencia\/(logo|fondo)-login\/quitar$/.exec(ruta);
        if (quitar && metodo === "POST") {
            const uso = quitar[1] as "logo" | "fondo";
            if (await prohibido(uso === "logo" ? PERMISO_QUITAR_LOGO : PERMISO_QUITAR_FONDO)) return true;
            if (!(await conVersion())) return true;
            registro.quitados.push(uso);
            if (fila[uso]) fila = { ...fila, [uso]: null, version: fila.version + 1 };
            return (await json(route, ver()), true);
        }
        if (ruta === "/api/v1/apariencia/restablecer" && metodo === "POST") {
            if (await prohibido(PERMISO_RESTABLECER_APARIENCIA)) return true;
            if (!(await conVersion())) return true;
            registro.restablecidos++;
            fila = { tema: "indigo", modoPredeterminado: "sistema", marca: "Iris", eslogan: "", logo: null, fondo: null, version: fila.version + 1 };
            return (await json(route, ver()), true);
        }
        return false;
    }

    const api: ApiApariencia = Object.assign(registro, { manejar, manejarPublica });
    return api;
}
