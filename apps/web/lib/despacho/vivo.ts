import { ErrorTransporte, type OyentesVivo } from "@iris/sync";
import { crearLectorSSE } from "../conversaciones/sse";
import { CABECERA_EMPRESA, empresaGuardada } from "../empresa";

/*
 * Mapa del despacho en vivo (`GET /api/v1/campo/posiciones/eventos`): el flujo solo dice qué cambió
 * (`posiciones`, `rutas`; `data: {}`), nunca quién ni dónde, y la pantalla vuelve a leer. Se lee con
 * `fetch` (cabecera `X-Iris-Empresa` y estado HTTP); la reconexión, las esperas y el alto en 401/403
 * los pone `TiempoRealCampo` de `@iris/sync`, el mismo de la app de campo.
 */

export const RUTA_VIVO_DESPACHO = "/api/v1/campo/posiciones/eventos";

export type AvisoDespacho = "posiciones" | "rutas";

/** El servidor manda un latido cada 25 s: sin nada en 60 s el flujo está muerto. */
const SIN_LATIDO_MS = 60_000;

export type OpcionesVivoDespacho = {
    alAviso: (que: AvisoDespacho) => void;
    fetch?: typeof globalThis.fetch;
    leerEmpresa?: () => number | undefined;
    sinLatidoMs?: number;
};

/** Abre un flujo (una sola petición). `cerrar()` la aborta y no avisa `alCerrar`. */
export function abrirVivoDespacho(o: OpcionesVivoDespacho): (oyentes: OyentesVivo) => { cerrar(): void } {
    return (oyentes) => {
        const control = new AbortController();
        let cerrado = false;
        let plazo: ReturnType<typeof setTimeout> | undefined;
        const terminar = () => {
            cerrado = true;
            clearTimeout(plazo);
            control.abort();
        };
        const fin = (error?: ErrorTransporte) => {
            if (cerrado) return;
            terminar();
            oyentes.alCerrar(error);
        };
        const renovar = () => {
            clearTimeout(plazo);
            plazo = setTimeout(() => fin(), o.sinLatidoMs ?? SIN_LATIDO_MS);
        };
        void (async () => {
            try {
                renovar();
                const empresa = (o.leerEmpresa ?? empresaGuardada)();
                const r = await (o.fetch ?? globalThis.fetch)(RUTA_VIVO_DESPACHO, {
                    headers: { Accept: "text/event-stream", ...(empresa !== undefined ? { [CABECERA_EMPRESA]: String(empresa) } : {}) },
                    credentials: "include",
                    cache: "no-store",
                    signal: control.signal,
                });
                if (cerrado) return;
                if (!r.ok || !r.body) {
                    fin(r.ok ? new ErrorTransporte("red", "El flujo no trajo cuerpo") : new ErrorTransporte("http", `HTTP ${r.status}`, r.status, null, r.headers));
                    return;
                }
                oyentes.alAbrir();
                renovar();
                const lector = r.body.getReader();
                const texto = new TextDecoder();
                const sse = crearLectorSSE();
                for (;;) {
                    const { done, value } = await lector.read();
                    if (cerrado) return;
                    if (done) break;
                    renovar();
                    for (const e of sse.agregar(texto.decode(value, { stream: true }))) {
                        if (e.tipo === "posiciones" || e.tipo === "rutas") o.alAviso(e.tipo);
                    }
                }
                fin();
            } catch (e) {
                fin(new ErrorTransporte("red", e instanceof Error ? e.message : "Sin conexión"));
            }
        })();
        return { cerrar: () => !cerrado && terminar() };
    };
}

/**
 * Una relectura a la vez sin perder avisos: lo que llega mientras se lee pide otra al terminar (y
 * solo una, por muchos avisos que lleguen).
 */
export function crearRelectura(leer: () => Promise<void>): () => Promise<void> {
    let enCurso: Promise<void> | null = null;
    let otra = false;
    return () => {
        if (enCurso) {
            otra = true;
            return enCurso;
        }
        enCurso = (async () => {
            try {
                do {
                    otra = false;
                    await leer();
                } while (otra);
            } finally {
                enCurso = null;
            }
        })();
        return enCurso;
    };
}
