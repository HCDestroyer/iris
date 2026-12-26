// Reportes de violaciones de la CSP (`report-uri` y `report-to`, app/csp-reporte/route.ts). El
// navegador los manda sin sesión, así que cualquiera puede escribir aquí: se leen con un tope de
// tamaño, se reducen a lo que sirve para corregir la política (directiva, origen bloqueado, ruta de
// la página) y se registran con un límite de tasa. Nunca se registra la consulta ni el fragmento de
// una URL (ids, tokens de /encuesta#… o /sso/entrar#…), ni el `script-sample` (puede traer datos de
// la página), ni la IP. Sin React ni Next: se prueba con Vitest.

/** Ruta del panel que recibe los reportes (fuera de /api: no va a la API Go). */
export const RUTA_REPORTE_CSP = "/csp-reporte";
/** Nombre del grupo de `report-to` (cabecera `Reporting-Endpoints`). */
export const GRUPO_REPORTE_CSP = "csp";
/** Cuerpo máximo aceptado (un reporte real pesa < 2 KB; el Reporting API agrupa varios). */
export const TAMANO_MAXIMO = 16 * 1024;
/** Reportes por ventana que se registran, para todo el proceso. */
export const TOPE_POR_VENTANA = 60;
export const VENTANA_MS = 60_000;
/** Reportes por cuerpo: el Reporting API puede agrupar varios en un solo envío. */
const MAXIMO_POR_CUERPO = 10;

/** Lo que se registra de una violación. */
export interface ViolacionCsp {
    directiva: string;
    bloqueado: string;
    documento: string;
    disposicion: "enforce" | "report" | "";
    fuente: string;
    linea: number | null;
}

const texto = (v: unknown, max = 200): string => (typeof v === "string" ? v.slice(0, max) : "");

/**
 * Una URL sin consulta ni fragmento. Lo bloqueado se reduce a su origen (un `connect-src` o `img-src`
 * a otro sitio puede llevar datos en la ruta); las palabras de la CSP (`inline`, `eval`, `data`,
 * `blob`, `wasm-eval`…) pasan tal cual.
 */
export function limpiarUrl(valor: unknown, soloOrigen = false): string {
    const v = texto(valor, 2048).trim();
    if (!v) return "";
    if (/^[a-z-]+$/i.test(v)) return v.toLowerCase();
    try {
        const url = new URL(v);
        if (url.protocol === "http:" || url.protocol === "https:" || url.protocol === "ws:" || url.protocol === "wss:") {
            return soloOrigen ? url.origin : `${url.origin}${url.pathname}`.slice(0, 200);
        }
        // data:, blob:, chrome-extension:… : solo el esquema.
        return url.protocol.replace(/:$/, "");
    } catch {
        return "otro";
    }
}

/** Un reporte de cualquiera de los dos formatos (`csp-report` de `report-uri` o el del Reporting API). */
function desdeCuerpo(cuerpo: Record<string, unknown>, formato: "uri" | "api"): ViolacionCsp {
    // report-uri usa guiones (`violated-directive`); el Reporting API, camelCase (`effectiveDirective`).
    const campo = (uri: string, api: string): unknown => (formato === "uri" ? cuerpo[uri] : cuerpo[api]);
    const directiva = texto(campo("effective-directive", "effectiveDirective"), 60) || texto(campo("violated-directive", "effectiveDirective"), 60).split(" ")[0] || "";
    const disposicion = texto(campo("disposition", "disposition"), 10);
    const linea = Number(campo("line-number", "lineNumber"));
    return {
        directiva: directiva.replace(/[^a-z-]/gi, ""),
        bloqueado: limpiarUrl(campo("blocked-uri", "blockedURL"), true),
        documento: (() => {
            const url = limpiarUrl(campo("document-uri", "documentURL"));
            // Solo la ruta del panel: el origen es el propio.
            try {
                return new URL(url).pathname;
            } catch {
                return url;
            }
        })(),
        disposicion: disposicion === "enforce" || disposicion === "report" ? disposicion : "",
        fuente: limpiarUrl(campo("source-file", "sourceFile")),
        linea: Number.isInteger(linea) && linea > 0 ? linea : null,
    };
}

/**
 * Lee el cuerpo que mandó el navegador: `application/csp-report` (`{ "csp-report": {…} }`) o
 * `application/reports+json` (`[{ type: "csp-violation", body: {…} }]`). Lo que no se entiende se
 * descarta (lista vacía), nunca lanza.
 */
export function leerReportes(crudo: string): ViolacionCsp[] {
    let datos: unknown;
    try {
        datos = JSON.parse(crudo);
    } catch {
        return [];
    }
    if (Array.isArray(datos)) {
        return datos
            .filter((r): r is { type: string; body: Record<string, unknown> } => typeof r === "object" && r !== null && r.type === "csp-violation" && typeof r.body === "object" && r.body !== null)
            .slice(0, MAXIMO_POR_CUERPO)
            .map((r) => desdeCuerpo(r.body, "api"));
    }
    if (typeof datos === "object" && datos !== null) {
        const r = (datos as Record<string, unknown>)["csp-report"];
        if (typeof r === "object" && r !== null) return [desdeCuerpo(r as Record<string, unknown>, "uri")];
    }
    return [];
}

/**
 * Límite de tasa de proceso (ventana fija): como mucho `tope` reportes registrados por ventana; los
 * demás se cuentan y se dicen en el primer registro de la ventana siguiente.
 */
export class LimiteReportes {
    private inicio = 0;
    private usados = 0;
    private omitidos = 0;

    constructor(
        private readonly tope = TOPE_POR_VENTANA,
        private readonly ventanaMs = VENTANA_MS,
    ) {}

    /** ¿Se registra este? Si sí, cuántos se omitieron antes (para decirlo una vez). */
    tomar(ahora: number): { registrar: boolean; omitidosAntes: number } {
        if (ahora - this.inicio >= this.ventanaMs) {
            this.inicio = ahora;
            this.usados = 0;
        }
        if (this.usados >= this.tope) {
            this.omitidos++;
            return { registrar: false, omitidosAntes: 0 };
        }
        this.usados++;
        const omitidosAntes = this.omitidos;
        this.omitidos = 0;
        return { registrar: true, omitidosAntes };
    }
}

/** Línea de log (JSON en una línea, como el resto del servidor). */
export function lineaDeLog(v: ViolacionCsp, omitidosAntes: number): string {
    return JSON.stringify({ msg: "csp_violacion", ...v, ...(omitidosAntes > 0 ? { omitidos_antes: omitidosAntes } : {}) });
}
