// Flujo SSE del chat (`GET /api/v1/mensajeria/chat/eventos`) leído con un `fetch` que entrega el
// cuerpo por partes: en la app nativa, `expo/fetch` (Expo 58), que comparte las cookies de la sesión
// con el `fetch` de React Native (Android: el `CookieJar` de OkHttp; iOS: `HTTPCookieStorage`). A
// diferencia de `EventSource`, ve el estado HTTP (401/403 detienen, 429/503 esperan) y manda las
// cabeceras de la app (`X-Iris-Empresa`, `X-Iris-Canal`, `X-Iris-App`) y `Last-Event-ID`.
//
// - Un latido (`: latido`, cada 25 s) o cualquier byte renueva el plazo; sin nada en `sinLatidoMs`
//   (60 s) el flujo se da por muerto: se corta y avisa `alCerrar` (el motor reconecta).
// - `cerrar()` aborta la petición y no avisa (lo pide el motor: segundo plano, detener).
// - El contenido de un mensaje nunca se registra.
import { ErrorTransporte } from "../errores";
import type { Problema } from "../contrato";
import type { AbrirFlujoChat, EventoChat, OyentesFlujo } from "./tipos";

/** Tipos de evento del flujo (`event:`); otro tipo se ignora. */
const TIPOS_EVENTO: ReadonlySet<string> = new Set<EventoChat["tipo"]>(["mensaje_nuevo", "mensaje_eliminado", "leido", "conversacion_actualizada"]);

export const RUTA_FLUJO_CHAT = "/api/v1/mensajeria/chat/eventos";
/** El servidor manda un latido cada 25 s: sin nada en 60 s, el flujo está muerto. */
export const SIN_LATIDO_MS = 60_000;

export type EventoSSE = { id: string | undefined; tipo: string; datos: string };

/** Tope de una línea del flujo (en caracteres) y de los `data:` de un evento: 64 KiB y 256 KiB. */
export const MAX_LINEA = 64 * 1024;
export const MAX_EVENTO = 256 * 1024;

/** El flujo mandó una línea o un evento más grande que los topes: se corta y se reconecta. */
export class ErrorSSEGrande extends Error {
    constructor() {
        super("Evento SSE demasiado grande");
        this.name = "ErrorSSEGrande";
    }
}

/**
 * Lector incremental de `text/event-stream` (WHATWG «Server-sent events» §9.2.6): recibe trozos de
 * texto y devuelve los eventos que cerró (línea en blanco). Los comentarios (`: latido`) se ignoran.
 * Solo guarda la línea a medias (nunca más de `MAX_LINEA`) y cada trozo se recorre una vez; una
 * línea o un evento más grandes lanzan `ErrorSSEGrande`.
 */
export function crearLectorSSE(): { agregar: (trozo: string) => EventoSSE[] } {
    let resto = "";
    /** El trozo anterior terminó en CR: si este empieza con LF, es el mismo salto (CRLF). */
    let crPendiente = false;
    let id: string | undefined;
    let tipo = "";
    let datos: string[] = [];
    let tamanoDatos = 0;
    let hayDatos = false;
    const linea = (texto: string, salida: EventoSSE[]) => {
        if (texto.length > MAX_LINEA) {
            throw new ErrorSSEGrande();
        }
        if (texto === "") {
            if (hayDatos) {
                salida.push({ id, tipo: tipo || "message", datos: datos.join("\n") });
            }
            id = undefined;
            tipo = "";
            datos = [];
            tamanoDatos = 0;
            hayDatos = false;
            return;
        }
        if (texto.startsWith(":")) {
            return;
        }
        const dos = texto.indexOf(":");
        const campo = dos === -1 ? texto : texto.slice(0, dos);
        let valor = dos === -1 ? "" : texto.slice(dos + 1);
        if (valor.startsWith(" ")) {
            valor = valor.slice(1);
        }
        if (campo === "data") {
            tamanoDatos += valor.length + 1;
            if (tamanoDatos > MAX_EVENTO) {
                throw new ErrorSSEGrande();
            }
            datos.push(valor);
            hayDatos = true;
        } else if (campo === "event") {
            tipo = valor;
        } else if (campo === "id" && !valor.includes("\0")) {
            id = valor;
        }
        // `retry:` se ignora: los plazos de reconexión los decide el motor.
    };
    return {
        agregar(trozo) {
            const salida: EventoSSE[] = [];
            let inicio = 0;
            if (crPendiente && trozo.startsWith("\n")) {
                inicio = 1;
            }
            crPendiente = false;
            // Solo el último salto del trozo: lo de antes son líneas completas, lo de después la mitad de una.
            const ultimo = Math.max(trozo.lastIndexOf("\n"), trozo.lastIndexOf("\r"));
            if (ultimo < inicio) {
                resto += trozo.slice(inicio);
                if (resto.length > MAX_LINEA) {
                    throw new ErrorSSEGrande();
                }
                return salida;
            }
            const completas = resto + trozo.slice(inicio, ultimo + 1);
            resto = trozo.slice(ultimo + 1);
            if (resto.length > MAX_LINEA) {
                throw new ErrorSSEGrande();
            }
            // Un CR al final puede ser la mitad de un CRLF: el LF del siguiente trozo no es otra línea.
            crPendiente = trozo[ultimo] === "\r";
            const partes = completas.split(/\r\n|\n|\r/);
            partes.pop();
            for (const p of partes) {
                linea(p, salida);
            }
            return salida;
        },
    };
}

/** Lo mínimo de una respuesta de `fetch` con el cuerpo por partes (`expo/fetch` y el de Node). */
export interface RespuestaFlujo {
    ok: boolean;
    status: number;
    headers: { get(nombre: string): string | null };
    body: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> } } | null;
    json(): Promise<unknown>;
}

export type FetchFlujo = (url: string, init: { method: "GET"; headers: Record<string, string>; signal: AbortSignal }) => Promise<RespuestaFlujo>;

export interface OpcionesFlujoFetch {
    /** Origen de la API, sin `/` final (`https://iris.ejemplo.gt`). */
    baseUrl: string;
    /** `fetch` que entrega el cuerpo por partes: `expo/fetch` en la app nativa. */
    fetch: FetchFlujo;
    /** Cabeceras de la app en cada apertura (empresa, canal, versión; un `Authorization` si lo hay). */
    cabeceras?: () => Record<string, string>;
    sinLatidoMs?: number;
    /** Temporizador del plazo del latido (en pruebas, uno falso). */
    programar?: (fn: () => void, ms: number) => unknown;
    cancelar?: (id: unknown) => void;
}

function esProblema(v: unknown): v is Problema {
    return typeof v === "object" && v !== null && typeof (v as Problema).type === "string" && typeof (v as Problema).status === "number";
}

async function errorDe(r: RespuestaFlujo): Promise<ErrorTransporte> {
    let problema: Problema | null = null;
    try {
        const cuerpo = await r.json();
        problema = esProblema(cuerpo) ? cuerpo : null;
    } catch {
        // Sin cuerpo legible: basta el estado.
    }
    const cabeceras = new Headers();
    const retry = r.headers.get("Retry-After");
    if (retry !== null) {
        cabeceras.set("Retry-After", retry);
    }
    return new ErrorTransporte("http", problema?.title ?? `HTTP ${r.status}`, r.status, problema, cabeceras);
}

/** Lo que oye `abrirFlujoSSE`: cada evento SSE crudo (sin comentarios) y el cierre. */
export interface OyentesSSE {
    alAbrir(): void;
    alEvento(e: EventoSSE): void;
    /** Sin `error` = el servidor cerró o el plazo del latido venció; nunca tras `cerrar()`. */
    alCerrar(error?: ErrorTransporte): void;
}

/**
 * Abre una sola petición `GET` de `text/event-stream` con un `fetch` que entrega el cuerpo por
 * partes y entrega cada evento crudo. La comparten el chat y el aviso en vivo de campo
 * (`GET /campo/eventos`).
 */
export function abrirFlujoSSE(o: OpcionesFlujoFetch, url: string, extra: Record<string, string>, oyentes: OyentesSSE): { cerrar(): void } {
    const sinLatidoMs = o.sinLatidoMs ?? SIN_LATIDO_MS;
    const programar = o.programar ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
    const cancelar = o.cancelar ?? ((id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>));
    const control = new AbortController();
    let cerrado = false;
    let plazo: unknown = null;
    const fin = (error?: ErrorTransporte) => {
        if (cerrado) {
            return;
        }
        cerrado = true;
        if (plazo !== null) {
            cancelar(plazo);
            plazo = null;
        }
        control.abort();
        oyentes.alCerrar(error);
    };
    const renovar = () => {
        if (plazo !== null) {
            cancelar(plazo);
        }
        plazo = programar(() => fin(), sinLatidoMs);
    };
    const cabeceras: Record<string, string> = { ...o.cabeceras?.(), Accept: "text/event-stream", "Cache-Control": "no-cache", ...extra };
    void (async () => {
        try {
            renovar();
            const r = await o.fetch(`${o.baseUrl}${url}`, { method: "GET", headers: cabeceras, signal: control.signal });
            if (cerrado) {
                return;
            }
            if (!r.ok || !r.body) {
                fin(r.ok ? new ErrorTransporte("red", "El flujo no trajo cuerpo") : await errorDe(r));
                return;
            }
            oyentes.alAbrir();
            renovar();
            const lector = r.body.getReader();
            const decodificador = new TextDecoder();
            const sse = crearLectorSSE();
            for (;;) {
                const { done, value } = await lector.read();
                if (cerrado) {
                    void lector.cancel().catch(() => undefined);
                    return;
                }
                // Al terminar se vacía el decodificador (un carácter partido al final).
                const texto = done ? decodificador.decode() : decodificador.decode(value, { stream: true });
                if (!done) {
                    renovar();
                }
                let eventos: EventoSSE[];
                try {
                    eventos = sse.agregar(texto);
                } catch (e) {
                    if (e instanceof ErrorSSEGrande) {
                        void lector.cancel().catch(() => undefined);
                        fin(new ErrorTransporte("red", e.message));
                        return;
                    }
                    throw e;
                }
                for (const e of eventos) {
                    if (cerrado) {
                        return;
                    }
                    oyentes.alEvento(e);
                }
                if (done) {
                    break;
                }
            }
            fin();
        } catch (e) {
            // Red cortada o abortado por `cerrar()` (en ese caso `fin` ya no avisa).
            fin(cerrado ? undefined : new ErrorTransporte("red", e instanceof Error ? e.message : "Sin conexión"));
        }
    })();
    return {
        cerrar: () => {
            if (cerrado) {
                return;
            }
            cerrado = true;
            if (plazo !== null) {
                cancelar(plazo);
                plazo = null;
            }
            control.abort();
        },
    };
}

/**
 * `AbrirFlujoChat` sobre un `fetch` con el cuerpo por partes. Cada llamada abre una sola petición;
 * el motor nunca abre otra sin cerrar la anterior.
 */
export function crearFlujoFetch(o: OpcionesFlujoFetch): AbrirFlujoChat {
    return (desde, oyentes: OyentesFlujo) => {
        const url = `${RUTA_FLUJO_CHAT}${desde ? `?desde=${encodeURIComponent(desde)}` : ""}`;
        return abrirFlujoSSE(o, url, desde ? { "Last-Event-ID": desde } : {}, {
            alAbrir: () => oyentes.alAbrir(),
            alCerrar: (error) => oyentes.alCerrar(error),
            alEvento: (e) => {
                if (!TIPOS_EVENTO.has(e.tipo)) {
                    return;
                }
                let evento: EventoChat;
                try {
                    evento = JSON.parse(e.datos) as EventoChat;
                } catch {
                    // Un evento ilegible no rompe el flujo (y su contenido nunca se registra).
                    return;
                }
                oyentes.alEvento(evento);
            },
        });
    };
}
