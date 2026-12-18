// Aviso en vivo de la app de campo (`GET /api/v1/campo/eventos`, `contratos/sync.md` §1). El flujo
// SSE solo dice «hay cambios» (evento `cambios`, `data: {}`, nunca datos de la orden ni del
// cliente): la app despierta el motor, que pide `GET /campo/cambios` con su cursor como en el
// sondeo de cada minuto. Así los datos de Argos (nombre, teléfono, dirección, plan, estado,
// titular) y lo que cambia despacho llegan al momento, sin recargar, y la cola local, los
// conflictos y la empresa activa siguen las reglas de siempre.
//
// - Solo en primer plano: `alFrente()` abre; `aSegundoPlano()` y `detener()` cierran. Al volver al
//   frente el motor ya sincroniza solo; el flujo se reabre y avisa al abrir.
// - Reconexión: a los 3 s; si el flujo duró menos de 5 s, el doble que la anterior (hasta 5 min).
//   429/503 esperan su `Retry-After` (o 5 min). 401/403 lo detienen: el motor ve la sesión perdida
//   en su próxima pasada y la app vuelve a entrar (crea otro).
// - Sin flujo (sin `ReadableStream` o sin red) el sondeo del motor sigue valiendo.
import { abrirFlujoSSE, type OpcionesFlujoFetch } from "./chat/flujo-fetch";
import type { OrdenCampo } from "./contrato";
import type { ErrorTransporte } from "./errores";

export const RUTA_EVENTOS_CAMPO = "/api/v1/campo/eventos";

/** Lo que oye un flujo abierto. `alCerrar` sin error: lo cerró el servidor (o venció el latido). */
export interface OyentesVivo {
    alAbrir(): void;
    alAviso(): void;
    alCerrar(error?: ErrorTransporte): void;
}

/** Abre un flujo (una sola petición). `cerrar()` no avisa `alCerrar`. */
export type AbrirVivoCampo = (oyentes: OyentesVivo) => { cerrar(): void };

/** El flujo con un `fetch` que entrega el cuerpo por partes (`expo/fetch` en la app, el del navegador en la PWA). */
export function crearVivoCampoFetch(o: OpcionesFlujoFetch): AbrirVivoCampo {
    return (oyentes) =>
        abrirFlujoSSE(o, RUTA_EVENTOS_CAMPO, {}, {
            alAbrir: () => oyentes.alAbrir(),
            alCerrar: (error) => oyentes.alCerrar(error),
            alEvento: (e) => {
                if (e.tipo === "cambios") {
                    oyentes.alAviso();
                }
            },
        });
}

export type EstadoVivo = "apagado" | "conectando" | "en_vivo" | "esperando" | "detenido";

export interface OpcionesTiempoReal {
    abrir: AbrirVivoCampo;
    /** Hay cambios en el servidor: en la app, `motor.avisoDelServidor()`. */
    alAviso: () => void;
    alCambiarEstado?: (estado: EstadoVivo) => void;
    /** Espera antes de reconectar (3 s, el `retry` del servidor). */
    reconexionMs?: number;
    /** Tope de la espera entre flujos cortos seguidos (5 min). */
    esperaMaxMs?: number;
    ahora?: () => number;
    programar?: (fn: () => void, ms: number) => unknown;
    cancelar?: (id: unknown) => void;
}

/** Un flujo que se cerró antes de esto es «corto» (la misma regla que el chat). */
const FLUJO_MINIMO_MS = 5_000;
const MINUTO_MS = 60_000;

function esperaPedida(error: ErrorTransporte): number {
    const valor = error.cabeceras?.get("Retry-After");
    const segundos = valor ? Number(valor) : Number.NaN;
    return Number.isFinite(segundos) && segundos > 0 ? Math.min(segundos * 1000, 10 * MINUTO_MS) : 5 * MINUTO_MS;
}

/** Un flujo a la vez, solo con la app al frente, con reconexión y esperas. */
export class TiempoRealCampo {
    private readonly o: Required<Omit<OpcionesTiempoReal, "alCambiarEstado">> & Pick<OpcionesTiempoReal, "alCambiarEstado">;
    private flujo: { cerrar(): void } | null = null;
    private temporizador: unknown = null;
    private alFrenteAhora = false;
    private detenido = false;
    private cortos = 0;
    private estadoActual: EstadoVivo = "apagado";

    constructor(o: OpcionesTiempoReal) {
        this.o = {
            reconexionMs: 3_000,
            esperaMaxMs: 5 * MINUTO_MS,
            ahora: () => Date.now(),
            programar: (fn, ms) => setTimeout(fn, ms),
            cancelar: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
            ...o,
        };
    }

    get estado(): EstadoVivo {
        return this.estadoActual;
    }

    /** La app está (o volvió) al frente: abre el flujo si no hay uno. */
    alFrente(): void {
        if (this.detenido) {
            return;
        }
        this.alFrenteAhora = true;
        if (!this.flujo && this.temporizador === null) {
            this.abrir();
        }
    }

    /** La app pasó a segundo plano: cierra el flujo sin reconectar. */
    aSegundoPlano(): void {
        this.alFrenteAhora = false;
        this.cerrarTodo();
        if (!this.detenido) {
            this.fijar("apagado");
        }
    }

    /** Fin (cerrar sesión, cambiar de empresa, sesión perdida): no vuelve a abrir. */
    detener(): void {
        this.detenido = true;
        this.alFrenteAhora = false;
        this.cerrarTodo();
        this.fijar("detenido");
    }

    private cerrarTodo(): void {
        if (this.temporizador !== null) {
            this.o.cancelar(this.temporizador);
            this.temporizador = null;
        }
        const f = this.flujo;
        this.flujo = null;
        f?.cerrar();
    }

    private fijar(estado: EstadoVivo): void {
        if (estado !== this.estadoActual) {
            this.estadoActual = estado;
            this.o.alCambiarEstado?.(estado);
        }
    }

    private abrir(): void {
        this.fijar("conectando");
        const abiertoEn = this.o.ahora();
        let propio: { cerrar(): void } | null = null;
        const vigente = () => propio !== null && this.flujo === propio;
        propio = this.o.abrir({
            alAbrir: () => {
                if (vigente()) {
                    this.fijar("en_vivo");
                    // Al abrir el servidor manda un `cambios`; por si se perdió algo mientras tanto.
                    this.o.alAviso();
                }
            },
            alAviso: () => {
                if (vigente()) {
                    this.o.alAviso();
                }
            },
            alCerrar: (error) => {
                if (!vigente()) {
                    return;
                }
                this.flujo = null;
                this.alCerrar(this.o.ahora() - abiertoEn, error);
            },
        });
        // Los oyentes llegan después (el fetch es asíncrono): desde aquí el flujo es el vigente.
        this.flujo = propio;
    }

    private alCerrar(duroMs: number, error?: ErrorTransporte): void {
        if (this.detenido || !this.alFrenteAhora) {
            return;
        }
        if (error?.status === 401 || error?.status === 403) {
            // Sin sesión o sin permiso: el motor lo descubre en su pasada; no se insiste.
            this.detener();
            return;
        }
        let espera: number;
        if (error?.status === 429 || error?.status === 503) {
            espera = esperaPedida(error);
        } else {
            this.cortos = duroMs >= FLUJO_MINIMO_MS ? 0 : this.cortos + 1;
            espera = this.cortos === 0 ? this.o.reconexionMs : Math.min(this.o.esperaMaxMs, this.o.reconexionMs * 2 ** this.cortos);
        }
        this.fijar("esperando");
        this.temporizador = this.o.programar(() => {
            this.temporizador = null;
            if (this.alFrenteAhora && !this.detenido) {
                this.abrir();
            }
        }, espera);
    }
}

/** Lo que la pantalla muestra de Argos en una orden (para comparar dos versiones). */
function datosVisibles(o: OrdenCampo): unknown[] {
    const c = o.cliente;
    const s = o.servicio;
    return [
        o.clienteId ?? null,
        o.servicioId ?? null,
        o.direccion ?? null,
        o.lat ?? null,
        o.lon ?? null,
        o.referencia ?? null,
        o.contacto?.nombre ?? null,
        o.contacto?.telefono ?? null,
        c ? [c.id, c.codigo, c.nombre, c.telefono, c.direccion, c.lat ?? null, c.lon ?? null, c.estado, (c.telefonos ?? []).map((t: { e164: string | null; mostrar: string }) => t.e164 ?? t.mostrar)] : null,
        s ? [s.id, s.codigo, s.plan, s.zona ?? null, s.direccion ?? null, s.lat ?? null, s.lon ?? null, s.estado, s.tipoServicio ?? null, s.precioMensual ?? null, s.moneda ?? null, s.ip ?? null, s.router ?? null] : null,
    ];
}

/**
 * Argos cambió algo que el técnico ve de la orden: el cliente (nombre, teléfonos, dirección,
 * estado), el servicio (plan, estado, dirección, precio, tipo) o lo que la orden copió (dirección,
 * coordenadas, referencia, contacto) al aplicarlo despacho. El titular nuevo también cuenta.
 */
export function datosDelClienteCambiaron(antes: OrdenCampo, despues: OrdenCampo): boolean {
    return JSON.stringify(datosVisibles(antes)) !== JSON.stringify(datosVisibles(despues));
}
