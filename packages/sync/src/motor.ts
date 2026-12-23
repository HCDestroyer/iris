// Motor de sincronización de la app de campo (`contratos/sync.md`). Núcleo sin DOM: persiste en
// un `Almacen`, habla con la API por un `Transporte` y un `Subidor`, y mide el tiempo con un
// `Reloj`, todos inyectados. Pensado para React (`useSyncExternalStore(motor.suscribir,
// motor.obtenerEstado)`) sin depender de React.
import type { Almacen, LoteEscritura } from "./almacen";
import {
    aplicarOperacion,
    bodegaDeOrden,
    descontarExistencias,
    ESTADOS_PAUSABLES,
    ESTADOS_TERMINALES,
    formularioConRespuestas,
    notasSinVersion,
    TIPOS_BLOQUEADOS_EN_PAUSA,
    TIPOS_EVIDENCIA,
    TIPOS_SUELTOS,
    versionNotaValida,
} from "./aplicar";
import {
    operacionRecibirTraslado,
    type Cambios,
    type CambiosConTurno,
    type DatosPorTipo,
    type DatosPorTipoTarea,
    type OperacionTareaCable,
    type Tarea,
    type TipoOperacionTarea,
    type LineaRecepcion,
    type NotaOrden,
    type PlantillaFormulario,
    type Existencias,
    type OperacionCable,
    type OrdenCampo,
    type Problema,
    type ResultadoOperacion,
    type RutaCampo,
    type TipoAdjunto,
    type TipoOperacion,
} from "./contrato";
import { codigoProblema, ErrorSync, ErrorTransporte, PREFIJO_PROBLEMA } from "./errores";
import { grupoTarea, grupoTraslado, tareaDeOperacion, type OperacionTareaLocal, type AdjuntoLocal, type AvisoServidor, type MetaSync, type OperacionLocal, type OperacionTrasladoLocal, type OrdenLocal, type TurnoDelDia } from "./modelo";
import { datosDelClienteCambiaron } from "./vivo";
import { calcularEspera, ESPERA_POR_DEFECTO, relojSistema, type OpcionesEspera, type Reloj } from "./reloj";
import type { RespuestaApi, Subidor, Transporte } from "./transporte";
import { crearGeneradorUuid7 } from "./uuid7";

export const DIA_MS = 24 * 60 * 60 * 1000;

/** Rechazos que dicen algo de la orden entera: no bloquean la cola, la API juzga cada operación. */
export const CODIGOS_TERMINALES: ReadonlySet<string> = new Set(["orden_cancelada", "orden_reasignada"]);

/**
 * Choque con otra transacción en la API (409 `concurrencia`): no es un rechazo. La API no lo
 * guarda; la operación (y lo que sigue de su orden) queda en la cola con el mismo id y la pasada
 * termina con un `ErrorTransporte` para que el bucle reintente con espera corta (§3).
 */
export const CODIGOS_REINTENTABLES: ReadonlySet<string> = new Set(["concurrencia"]);

/**
 * Esperas de una sola operación (§3): la API no la guardó y pide volver a mandarla más tarde
 * (`traslado_sin_confirmar`: Argos no respondió al confirmar el traslado; `recepcion_en_envio`: la
 * recepción de otro se está mandando). Queda en la cola con su id y su propia espera exponencial
 * (y lo que sigue de su grupo detrás); el resto de la cola sigue saliendo y el bucle no se detiene
 * ni lanza `ErrorTransporte`. Pasado `ESPERA_OPERACION_MAX_MS` desde la primera espera, queda
 * `rechazada` con el último error («Rehacer» o «Descartar»).
 */
export const CODIGOS_ESPERA_OPERACION: ReadonlySet<string> = new Set(["traslado_sin_confirmar", "recepcion_en_envio"]);

/** Tope de la espera de una operación antes de rechazarla (24 h). */
export const ESPERA_OPERACION_MAX_MS = 24 * 60 * 60 * 1000;

/** La operación sin su espera propia (al rehacerla o aplicarla). */
function sinEspera(op: OperacionLocal): OperacionLocal {
    const resto = { ...op };
    delete resto.esperaHasta;
    delete resto.esperaDesde;
    delete resto.esperas;
    return resto;
}

/** El adjunto sin su espera propia (al subirlo, rehacerlo o rechazarlo). */
function sinEsperaAdjunto(adjunto: AdjuntoLocal): AdjuntoLocal {
    const resto = { ...adjunto };
    delete resto.esperaHasta;
    delete resto.esperaDesde;
    delete resto.esperas;
    return resto;
}

/** Rechazo que solo repite uno anterior de la misma orden en el lote: vuelve a la cola, detrás. */
export const CODIGO_BLOQUEADA = "bloqueada_por_rechazo";

/** Tope de la API para `POST /sync/lote` (4 MiB) con margen para el sobre. */
const BYTES_LOTE = 3.5 * 1024 * 1024;

export interface OpcionesMotor {
    almacen: Almacen;
    transporte: Transporte;
    /** Sin subidor los adjuntos quedan en cola y `orden.cerrar` espera. */
    subidor?: Subidor;
    reloj?: Reloj;
    /** Generador de UUID v7 (por defecto, el propio con el reloj del motor). */
    generarId?: () => string;
    espera?: Partial<OpcionesEspera>;
    /** Operaciones por lote (100; la API acepta hasta 200). */
    tamanoLote?: number;
    /** Bytes de JSON por lote (3,5 MiB; la API acepta hasta 4 MiB). */
    bytesLote?: number;
    /** `plataforma` del lote (`pwa`, `android`, `ios`…). */
    plataforma?: string;
    /** Bytes por PATCH de tus (256 KiB). */
    tamanoParte?: number;
    /** Caducidad de los datos sin sincronizar (7 días). */
    caducidadMs?: number;
    /** Cada cuánto el bucle pide cambios con la app abierta (60 s). */
    intervaloMs?: number;
    /** SHA-256 en hexadecimal (por defecto `crypto.subtle`; en Expo, `expo-crypto`: Hermes no trae `subtle`). */
    sha256?: (datos: Uint8Array) => Promise<string>;
    /**
     * Comprueba, antes de cada llamada que envía o baja datos (lote, alta y tus de adjuntos,
     * paquete y cambios), que la sesión abierta sigue siendo la del dueño de esta cola. Debe
     * lanzar `ErrorTransporte` (`errorSesionAjena()` si es otra persona). Sin ella no se comprueba.
     */
    verificarIdentidad?: () => Promise<void>;
}

/**
 * - `sin_sesion`: 401/403; hay que volver a entrar.
 * - `sin_empresa`: la empresa activa ya no vale (403 `empresa_no_permitida`/`sin_empresa`, 422
 *   `empresa_requerida`); hay que elegir otra.
 */
export type Conexion = "desconocida" | "en_linea" | "sin_conexion" | "sin_sesion" | "sin_empresa";

export type Aviso = "material_excede_existencia";

export interface ErrorVisible {
    mensaje: string;
    status: number | null;
    problema: Problema | null;
}

/** Orden tal como la ve el técnico: lo último del servidor más su cola aplicada. */
export interface OrdenVista extends OrdenCampo {
    reasignada: boolean;
    /** Operaciones suyas por enviar. */
    pendientes: number;
    rechazos: number;
    /** Un rechazo o una espera de adjuntos retiene la cola de esta orden. */
    bloqueada: boolean;
    esperandoAdjuntos: boolean;
    subidasPendientes: number;
    /**
     * Argos cambió datos que la orden muestra (cliente, servicio, dirección, contacto) desde la
     * última vez que el teléfono la tenía: la pantalla de la orden muestra «Datos del cliente
     * actualizados» hasta que el técnico lo cierra (`descartarDatosCliente`). Solo en memoria.
     */
    datosClienteActualizados?: boolean;
}

export interface ResumenSubidas {
    /** Por crear, subiendo o rechazadas (todo lo que no llegó). */
    pendientes: number;
    bytesPendientes: number;
    conError: number;
    /** Rechazadas por la API: esperan «Descartar» o «Rehacer». */
    rechazadas: number;
}

export interface EstadoSync {
    conexion: Conexion;
    sincronizando: boolean;
    /** Operaciones por enviar (incluye las retenidas detrás de un rechazo). */
    pendientes: number;
    /** Las mismas, en el orden de la cola (para mostrarlas). */
    cola: readonly OperacionLocal[];
    /** Rechazadas: el técnico decide `descartar` o `rehacer`. */
    rechazos: readonly OperacionLocal[];
    /** `orden.cerrar` que reintentará sola cuando terminen sus subidas. */
    esperandoAdjuntos: readonly OperacionLocal[];
    /** Recepciones de traslado en la cola (por enviar, en espera o rechazadas), en su orden. */
    recepciones: readonly OperacionTrasladoLocal[];
    subidas: ResumenSubidas;
    adjuntos: readonly AdjuntoLocal[];
    ordenes: readonly OrdenVista[];
    /** Existencias de las bodegas del técnico menos lo usado en la cola (`null` sin paquete). */
    existencias: Existencias | null;
    ruta: RutaCampo | null;
    /** Turno de la agenda del día del paquete (`null` si no hay o ese día no trabaja). */
    turno: TurnoDelDia | null;
    /** Catálogo de plantillas activas para agregar formularios (vacío sin paquete). */
    plantillas: readonly PlantillaFormulario[];
    /** Operaciones aplicadas con aviso (`version_anterior`, `pausa_ajustada`): el técnico las ve y las descarta. */
    avisos: readonly AvisoServidor[];
    /**
     * Tareas propias del técnico: las del servidor con lo que queda en la cola aplicado (una nueva
     * aparece al momento; completar o anular cambian su estado). Sin las anuladas. Por inicio.
     */
    tareas: readonly TareaVista[];
    /** La empresa permite tomar órdenes libres y el técnico tiene el permiso (requiere señal). */
    tomarLibres: boolean;
    fecha: string | null;
    ultimaSincronizacion: number | null;
    /** Pasaron 7 días sin sincronizar: se borró lo del servidor y hay que bajar el paquete. */
    caducado: boolean;
    /** Hora del próximo reintento tras una falla (espera exponencial). */
    proximoIntento: number | null;
    ultimoError: ErrorVisible | null;
    desfaseMs: number;
}

export interface ResultadoRegistro {
    operacion: OperacionLocal;
    avisos: Aviso[];
}

export interface EntradaAdjunto {
    ordenId: number;
    tipo: TipoAdjunto;
    datos: Uint8Array;
    mime: string;
    /** Cuenta para el cierre (foto de un ítem obligatorio, firma si la plantilla la pide). */
    obligatorio?: boolean;
    /** Ítem foto del checklist: `itemId` para `adjunto.registrar`, `codigo` para el alta (`claveChecklist`). */
    item?: { itemId: number; codigo: string };
    lat?: number;
    lon?: number;
    /** Hora de captura sin corregir (EXIF o reloj del teléfono). */
    tomadoEn?: string;
    descripcion?: string;
}

/** Recepción de un traslado de Argos firmada por el técnico (contrato 0.5.0 §3.3). */
export interface EntradaRecepcion {
    trasladoId: number;
    /** PNG de la firma del técnico (entidad `traslado`). */
    firma: Uint8Array;
    /** Solo si faltó algo: por línea lo recibido y las series que no llegaron. */
    lineas?: LineaRecepcion[];
}

/** Tarea en la vista: la del servidor o la local, con lo que queda por enviar. */
export type TareaVista = Tarea & {
    /** Operaciones suyas por enviar (la tarea nueva sin señal tiene al menos su `tarea.crear`). */
    pendientes: number;
    /** Alguna operación suya fue rechazada (el técnico decide en «Por enviar»). */
    rechazada: boolean;
};

/** Aplica a las tareas del servidor las operaciones de tarea de la cola, en orden. */
export function tareasConCola(servidor: readonly Tarea[], ops: readonly OperacionLocal[], tecnicoId: number, ahora: string): TareaVista[] {
    const porId = new Map<string, TareaVista>(servidor.map((t) => [t.id, { ...t, pendientes: 0, rechazada: false }]));
    for (const op of ops) {
        if (op.tipo !== "tarea.crear" && op.tipo !== "tarea.completar" && op.tipo !== "tarea.anular") {
            continue;
        }
        const id = tareaDeOperacion(op);
        const rechazada = op.estado === "rechazada";
        const pendiente = op.estado === "pendiente" ? 1 : 0;
        if (op.tipo === "tarea.crear") {
            const previa = porId.get(id);
            if (previa) {
                porId.set(id, { ...previa, pendientes: previa.pendientes + pendiente, rechazada: previa.rechazada || rechazada });
                continue;
            }
            const inicio = new Date(op.datos.inicio);
            // Local hasta que la API la confirme (sin técnico ni autor: es del dueño del teléfono).
            porId.set(id, {
                id,
                empresaId: null,
                tecnicoId,
                creadaPor: null,
                que: op.datos.que.trim(),
                inicio: op.datos.inicio,
                fin: new Date(inicio.getTime() + op.datos.duracionMin * 60_000).toISOString(),
                duracionMin: op.datos.duracionMin,
                ordenId: op.datos.ordenId ?? null,
                clienteId: op.datos.clienteId ?? null,
                origen: "campo",
                estado: "pendiente",
                completadaEn: null,
                anuladaEn: null,
                motivo: null,
                version: 0,
                creadoEn: ahora,
                pendientes: pendiente,
                rechazada,
            });
            continue;
        }
        const t = porId.get(id);
        if (!t) {
            continue;
        }
        const conCola = { ...t, pendientes: t.pendientes + pendiente, rechazada: t.rechazada || rechazada };
        if (op.estado !== "pendiente" || t.estado !== "pendiente") {
            porId.set(id, conCola);
        } else if (op.tipo === "tarea.completar") {
            porId.set(id, { ...conCola, estado: "completada", completadaEn: op.ocurridoEn });
        } else {
            porId.set(id, { ...conCola, estado: "anulada", anuladaEn: op.ocurridoEn, motivo: op.datos.motivo ?? null });
        }
    }
    return [...porId.values()].filter((t) => t.estado !== "anulada").sort((a, b) => a.inicio.localeCompare(b.inicio) || a.id.localeCompare(b.id));
}

type Oyente = (estado: EstadoSync) => void;

async function sha256Sistema(datos: Uint8Array): Promise<string> {
    const resumen = await globalThis.crypto.subtle.digest("SHA-256", datos as Uint8Array<ArrayBuffer>);
    return Array.from(new Uint8Array(resumen), (x) => x.toString(16).padStart(2, "0")).join("");
}

/** Adjunto local al que apunta una operación (alta pendiente o rechazada la retienen). */
function adjuntoDeOp(op: OperacionLocal): string | null {
    switch (op.tipo) {
        case "adjunto.registrar":
            return op.datos.adjuntoId;
        case "firma.capturar":
            return op.datos.adjuntoId ?? null;
        case "checklist.marcar":
            return typeof op.datos.valor === "string" ? op.datos.valor : null;
        case "traslado.recibir":
            return op.datos.firmaAdjuntoId;
        default:
            return null;
    }
}

/** La misma operación apuntando a otro adjunto (al rehacer un adjunto rechazado). */
function cambiarAdjunto(op: OperacionLocal, de: string, a: string): OperacionLocal {
    switch (op.tipo) {
        case "adjunto.registrar":
            return op.datos.adjuntoId === de ? { ...op, datos: { ...op.datos, adjuntoId: a } } : op;
        case "firma.capturar":
            return op.datos.adjuntoId === de ? { ...op, datos: { ...op.datos, adjuntoId: a } } : op;
        case "checklist.marcar":
            return op.datos.valor === de ? { ...op, datos: { ...op.datos, valor: a } } : op;
        case "traslado.recibir":
            return op.datos.firmaAdjuntoId === de ? { ...op, datos: { ...op.datos, firmaAdjuntoId: a } } : op;
        default:
            return op;
    }
}

/** La operación con el id de formulario cambiado (si cita uno de `renombres`). */
function renombrarFormulario(op: OperacionLocal, renombres: ReadonlyMap<string, string>): OperacionLocal {
    if (renombres.size === 0) {
        return op;
    }
    if (op.tipo === "orden.quitar_formulario") {
        const nuevo = renombres.get(op.datos.formularioId);
        return nuevo ? { ...op, datos: { ...op.datos, formularioId: nuevo } } : op;
    }
    if (op.tipo === "checklist.marcar" && op.datos.formularioId !== undefined) {
        const nuevo = renombres.get(op.datos.formularioId);
        return nuevo ? { ...op, datos: { ...op.datos, formularioId: nuevo } } : op;
    }
    return op;
}

function aCable(op: OperacionLocal): OperacionCable {
    if (op.tipo === "tarea.crear" || op.tipo === "tarea.completar" || op.tipo === "tarea.anular") {
        // Sin `ordenId` ni `versionBase`: la API la agrupa por tarea.
        const cable: OperacionTareaCable = { id: op.id, tipo: op.tipo, ocurridoEn: op.ocurridoEn, datos: op.datos } as OperacionTareaCable;
        return cable as unknown as OperacionCable;
    }
    if (op.tipo === "traslado.recibir") {
        // Sin `ordenId` ni `versionBase`: la API la agrupa por traslado.
        return operacionRecibirTraslado(op.id, op.datos, op.ocurridoEn) as unknown as OperacionCable;
    }
    return {
        id: op.id,
        tipo: op.tipo,
        ordenId: op.ordenId,
        versionBase: op.versionBase,
        ocurridoEn: op.ocurridoEn,
        datos: op.datos,
    } as OperacionCable;
}

/**
 * Lo que pide `faltan_adjuntos`: `errors[].field` sin el prefijo `adjuntos.` (claves de I1:
 * `firma`, `foto:<código del ítem>`; también se acepta el id del adjunto).
 */
export function faltantesDe(problema: Problema | null): string[] {
    return (problema?.errors ?? []).map((e) => e.field.replace(/^adjuntos\./, ""));
}

/** ¿Este adjunto local cubre la clave faltante `firma`, `foto:<código>` o su id? */
export function cubreFaltante(adjunto: Pick<AdjuntoLocal, "id" | "tipo" | "claveChecklist">, faltante: string): boolean {
    if (faltante === adjunto.id) {
        return true;
    }
    const [tipo, clave] = faltante.split(":", 2);
    if (tipo !== adjunto.tipo) {
        return false;
    }
    return clave === undefined || clave === adjunto.claveChecklist;
}

/** Hora de la cita de una orden (ms): la de la agenda (`cita.inicio`) o, sin ella, `programadaInicio`. */
export function inicioCita(orden: Pick<OrdenCampo, "cita" | "programadaInicio">): number | null {
    const iso = orden.cita?.inicio ?? orden.programadaInicio ?? null;
    const ms = iso ? Date.parse(iso) : Number.NaN;
    return Number.isNaN(ms) ? null : ms;
}

/**
 * Orden de «Mis órdenes de hoy»: primero las de la ruta publicada en su orden (`ruta.ordenIds`,
 * paradas del paquete), luego por hora de cita (las sin cita al final) y por número.
 */
export function compararOrdenesDelDia(paradas: ReadonlyMap<number, number>) {
    const parada = (o: Pick<OrdenCampo, "id">) => paradas.get(o.id) ?? Number.MAX_SAFE_INTEGER;
    const cita = (o: Pick<OrdenCampo, "cita" | "programadaInicio">) => inicioCita(o) ?? Number.MAX_SAFE_INTEGER;
    return (a: Pick<OrdenCampo, "id" | "numero" | "cita" | "programadaInicio">, b: Pick<OrdenCampo, "id" | "numero" | "cita" | "programadaInicio">) =>
        parada(a) - parada(b) || cita(a) - cita(b) || a.numero.localeCompare(b.numero);
}

/** Ventana en que el servidor manda la red y la ubicación de una orden terminada (§2.4). */
export const VENTANA_DATOS_SERVICIO_MS = 24 * 60 * 60 * 1000;

/**
 * Lista blanca de lo que se conserva del servicio de una orden que ya no es del técnico: todo lo
 * demás (router, IP, dirección, coordenadas y cualquier campo nuevo) se borra del teléfono.
 */
const CAMPOS_CONSERVADOS_SERVICIO = new Set(["id", "codigo", "plan", "zona", "precioMensual", "moneda", "estado", "sincronizadoEn"]);

/** La orden guarda del servicio algo fuera de la lista blanca (red, ubicación u otro campo). */
export function conDatosSensibles(base: OrdenCampo): boolean {
    const s = base.servicio;
    return s !== undefined && s !== null && Object.keys(s).some((k) => !CAMPOS_CONSERVADOS_SERVICIO.has(k));
}

/** La orden con su servicio reducido a la lista blanca (sin red ni ubicación). */
export function sinRedNiUbicacion(base: OrdenCampo): OrdenCampo {
    const s = base.servicio;
    if (!s) return base;
    const servicio = Object.fromEntries(Object.entries(s).filter(([k]) => CAMPOS_CONSERVADOS_SERVICIO.has(k))) as typeof s;
    return { ...base, servicio };
}

export class MotorSync {
    private readonly almacen: Almacen;
    private readonly transporte: Transporte;
    private readonly subidor: Subidor | null;
    private readonly reloj: Reloj;
    private readonly generarId: () => string;
    private readonly espera: OpcionesEspera;
    private readonly tamanoLote: number;
    private readonly bytesLote: number;
    private readonly plataforma: string;
    private readonly tamanoParte: number;
    private readonly caducidadMs: number;
    private readonly intervaloMs: number;
    private readonly sha256: (datos: Uint8Array) => Promise<string>;
    private readonly verificarIdentidad: (() => Promise<void>) | null;

    private readonly ops = new Map<string, OperacionLocal>();
    private readonly ordenes = new Map<number, OrdenLocal>();
    private readonly adjuntos = new Map<string, AdjuntoLocal>();
    private meta: MetaSync;
    private readonly enVuelo = new Set<string>();
    /** Desfase y último contacto medidos en memoria, a guardar con la próxima escritura. */
    private metaSucia = false;

    private conexion: Conexion = "desconocida";
    /** Cuántas veces avisó el navegador que se cayó la señal (`establecerConexion(false)`). */
    private caidas = 0;
    private sincronizando = 0;
    private proximoIntento: number | null = null;
    private ultimoError: ErrorVisible | null = null;
    private cadena: Promise<unknown> = Promise.resolve();
    /**
     * Acciones del técnico que encolan (registrar, adjuntar, recibir, rehacer un adjunto) de a una:
     * cada una lee la `secuencia` y valida contra la cola antes de su `await`, así dos toques seguidos
     * no comparten `secuencia` ni se saltan una validación. No espera a la red (aparte de `cadena`).
     */
    private cadenaLocal: Promise<unknown> = Promise.resolve();
    private readonly oyentes = new Set<Oyente>();
    private instantanea: EstadoSync;

    private bucle: AbortController | null = null;
    private sueno: AbortController | null = null;
    private enEspera = false;
    /** `reintentarAhora` / `despertar` llegaron sin espera que cortar: la próxima no se duerme. */
    private reintentoPedido = false;
    /** Operaciones que chocaron (`concurrencia`) en la pasada en curso, y el problema de la última. */
    private chocadas = new Set<string>();
    private choque: Problema | null = null;
    private despertarPedido = false;
    /**
     * Órdenes guardadas por una app anterior a 0.16 (notas sin `version`) que ya se volvieron a
     * bajar en esta sesión: si siguen así (no vienen en el paquete), no se insiste en cada pasada.
     */
    private readonly refrescadas = new Set<number>();
    /** Órdenes con datos de Argos que cambiaron mientras estaban en el teléfono (aviso en pantalla). */
    private readonly clienteActualizado = new Set<number>();

    private constructor(opciones: OpcionesMotor, meta: MetaSync) {
        this.almacen = opciones.almacen;
        this.transporte = opciones.transporte;
        this.subidor = opciones.subidor ?? null;
        this.reloj = opciones.reloj ?? relojSistema;
        const reloj = this.reloj;
        this.generarId = opciones.generarId ?? crearGeneradorUuid7(() => reloj.ahora());
        this.espera = { ...ESPERA_POR_DEFECTO, ...opciones.espera };
        this.tamanoLote = opciones.tamanoLote ?? 100;
        this.bytesLote = opciones.bytesLote ?? BYTES_LOTE;
        this.plataforma = opciones.plataforma ?? "pwa";
        this.tamanoParte = opciones.tamanoParte ?? 256 * 1024;
        this.caducidadMs = opciones.caducidadMs ?? 7 * DIA_MS;
        this.intervaloMs = opciones.intervaloMs ?? 60_000;
        this.sha256 = opciones.sha256 ?? sha256Sistema;
        this.verificarIdentidad = opciones.verificarIdentidad ?? null;
        this.meta = meta;
        this.instantanea = this.calcularEstado();
    }

    /** Carga lo guardado en el teléfono y aplica la caducidad. No llama a la red. */
    static async abrir(opciones: OpcionesMotor): Promise<MotorSync> {
        const contenido = await opciones.almacen.cargar();
        const motor = new MotorSync(opciones, contenido.meta);
        for (const op of contenido.operaciones) {
            motor.ops.set(op.id, op);
        }
        for (const orden of contenido.ordenes) {
            motor.ordenes.set(orden.id, orden);
        }
        for (const adjunto of contenido.adjuntos) {
            motor.adjuntos.set(adjunto.id, adjunto);
        }
        if (motor.meta.dispositivoId === null) {
            await motor.guardar({ meta: { dispositivoId: motor.generarId() } });
        }
        await motor.verificarCaducidad();
        motor.emitir();
        return motor;
    }

    // --- Suscripción ------------------------------------------------------------------------

    /** Devuelve la función para desuscribirse (firma de `useSyncExternalStore`). */
    suscribir = (oyente: Oyente): (() => void) => {
        this.oyentes.add(oyente);
        return () => {
            this.oyentes.delete(oyente);
        };
    };

    /** Instantánea inmutable: cambia de identidad solo cuando algo cambió. */
    obtenerEstado = (): EstadoSync => this.instantanea;

    obtenerOrden(id: number): OrdenVista | null {
        return this.instantanea.ordenes.find((o) => o.id === id) ?? null;
    }

    get dispositivoId(): string {
        return this.meta.dispositivoId ?? "";
    }

    // --- Acciones del técnico ---------------------------------------------------------------

    /**
     * Encola una acción: primero la guarda en el almacén (si falla, lanza y no queda nada),
     * luego la aplica a la vista y despierta el envío.
     */
    async registrar<T extends TipoOperacion>(tipo: T, ordenId: number, entradaOriginal: DatosPorTipo[T]): Promise<ResultadoRegistro> {
        return this.local(async () => {
            // Se trabaja sobre una copia: completar `versionNota` o `versionId` nunca toca los datos de quien llama.
            const datos = { ...entradaOriginal } as DatosPorTipo[T];
            const vista = this.validarAccion(tipo, ordenId, datos);
            if (tipo === "nota.editar" || tipo === "nota.eliminar") {
                // La versión de la nota que ve el técnico (ya validada): nunca sale sin `versionNota`.
                const entrada = datos as DatosPorTipo["nota.eliminar"];
                if (!versionNotaValida(entrada.versionNota)) {
                    entrada.versionNota = (vista.notas ?? []).find((n) => n.id === entrada.notaId)?.version ?? entrada.versionNota;
                }
            }
            const avisos: Aviso[] = [];
            let plantilla: PlantillaFormulario | undefined;
            if (tipo === "orden.agregar_formulario") {
                // La versión que vio el técnico (la de su catálogo) y una copia para aplicarla sin señal.
                const entrada = datos as DatosPorTipo["orden.agregar_formulario"];
                plantilla = this.plantillaDelCatalogo(entrada.plantillaId);
                if (entrada.versionId === undefined) {
                    entrada.versionId = plantilla.versionId;
                }
            }
            if (tipo === "material.usar") {
                const { productoId, cantidad } = datos as DatosPorTipo["material.usar"];
                const bodega = bodegaDeOrden(this.instantanea.existencias, vista.bodegaId);
                const disponible = bodega?.lineas?.find((e) => e.productoId === productoId)?.cantidad ?? 0;
                if (cantidad > disponible) {
                    avisos.push("material_excede_existencia");
                }
            }
            const secuencia = this.meta.secuencia + 1;
            const operacion = {
                id: this.generarId(),
                tipo,
                ordenId,
                versionBase: vista.version,
                ocurridoEn: this.ocurridoAhora(),
                datos,
                secuencia,
                estado: "pendiente",
                error: null,
                intentos: 0,
                ...(plantilla ? { plantilla: structuredClone(plantilla) } : {}),
            } as OperacionLocal;
            await this.guardar({ operaciones: { poner: [operacion] }, meta: { secuencia } });
            this.emitir();
            this.despertar();
            return { operacion, avisos };
    
        });
    }

    /**
     * Encola una operación de tarea propia (`tarea.crear`, `tarea.completar`, `tarea.anular`). En
     * `tarea.crear` el id de la operación es el de la tarea: aparece en la vista al momento. Se
     * agrupa por tarea (`grupoTarea`): un rechazo solo detiene lo que sigue de esa tarea.
     */
    async registrarTarea<T extends TipoOperacionTarea>(tipo: T, datos: DatosPorTipoTarea[T]): Promise<OperacionTareaLocal> {
        return this.local(async () => {
            const id = this.generarId();
            const tareaId = tipo === "tarea.crear" ? id : (datos as DatosPorTipoTarea["tarea.completar"]).tareaId;
            if (tipo !== "tarea.crear") {
                const actual = this.calcularEstado().tareas.find((t) => t.id === tareaId);
                if (!actual) {
                    throw new ErrorSync("tarea_desconocida", "La tarea ya no está en el teléfono");
                }
                if (actual.estado !== "pendiente") {
                    throw new ErrorSync("tarea_cerrada", actual.estado === "completada" ? "La tarea ya está hecha" : "La tarea está anulada");
                }
            }
            const secuencia = this.meta.secuencia + 1;
            const operacion = {
                id,
                tipo,
                ordenId: grupoTarea(tareaId),
                versionBase: 0,
                ocurridoEn: this.ocurridoAhora(),
                datos,
                secuencia,
                estado: "pendiente",
                error: null,
                intentos: 0,
            } as OperacionTareaLocal;
            await this.guardar({ operaciones: { poner: [operacion] }, meta: { secuencia } });
            this.emitir();
            this.despertar();
            return operacion;
        });
    }

    /**
     * Guarda una foto, firma o documento y encola su `adjunto.registrar`, todo en una escritura.
     * La subida corre en `sincronizar`; `orden.cerrar` espera a los `obligatorio`.
     */
    async agregarAdjunto(entrada: EntradaAdjunto): Promise<{ adjunto: AdjuntoLocal; operacion: OperacionLocal }> {
        return this.local(async () => {
            const vista = this.validarAccion("adjunto.registrar", entrada.ordenId);
            const id = this.generarId();
            const adjunto: AdjuntoLocal = {
                id,
                ordenId: entrada.ordenId,
                tipo: entrada.tipo,
                claveChecklist: entrada.item?.codigo ?? null,
                obligatorio: entrada.obligatorio ?? false,
                mime: entrada.mime,
                tamano: entrada.datos.byteLength,
                sha256: await this.sha256(entrada.datos),
                lat: entrada.lat ?? null,
                lon: entrada.lon ?? null,
                tomadoEn: entrada.tomadoEn ?? null,
                estado: "por_crear",
                offset: 0,
                intentos: 0,
                ultimoError: null,
                problema: null,
            };
            const datos: DatosPorTipo["adjunto.registrar"] = { adjuntoId: id, tipo: entrada.tipo };
            if (entrada.item) {
                datos.itemId = entrada.item.itemId;
            }
            if (entrada.descripcion) {
                datos.descripcion = entrada.descripcion;
            }
            const secuencia = this.meta.secuencia + 1;
            const operacion: OperacionLocal = {
                id: this.generarId(),
                tipo: "adjunto.registrar",
                ordenId: entrada.ordenId,
                versionBase: vista.version,
                ocurridoEn: this.ocurridoAhora(),
                datos,
                secuencia,
                estado: "pendiente",
                error: null,
                intentos: 0,
            };
            await this.guardar({
                adjuntos: { poner: [adjunto] },
                bytes: { poner: [{ id, datos: entrada.datos }] },
                operaciones: { poner: [operacion] },
                meta: { secuencia },
            });
            this.emitir();
            this.despertar();
            return { adjunto, operacion };
    
        });
    }

    /**
     * Recibe un traslado: guarda la firma (adjunto de la entidad `traslado`) y encola
     * `traslado.recibir`, todo en una escritura. Se agrupa por traslado (`grupoTraslado`): no la
     * retiene ninguna orden y su espera o su rechazo solo detienen lo que sigue de ese traslado.
     */
    async recibirTraslado(entrada: EntradaRecepcion): Promise<{ adjunto: AdjuntoLocal; operacion: OperacionTrasladoLocal }> {
        return this.local(async () => {
            if (!Number.isSafeInteger(entrada.trasladoId) || entrada.trasladoId <= 0) {
                throw new ErrorSync("traslado_invalido", "Traslado inválido");
            }
            const grupo = grupoTraslado(entrada.trasladoId);
            if ([...this.ops.values()].some((op) => op.ordenId === grupo)) {
                throw new ErrorSync("traslado_en_cola", "Ya recibiste este traslado: está por enviar");
            }
            const id = this.generarId();
            const adjunto: AdjuntoLocal = {
                id,
                ordenId: grupo,
                entidad: "traslado",
                tipo: "firma",
                claveChecklist: null,
                obligatorio: true,
                mime: "image/png",
                tamano: entrada.firma.byteLength,
                sha256: await this.sha256(entrada.firma),
                lat: null,
                lon: null,
                tomadoEn: null,
                estado: "por_crear",
                offset: 0,
                intentos: 0,
                ultimoError: null,
                problema: null,
            };
            const ahora = this.ocurridoAhora();
            const secuencia = this.meta.secuencia + 1;
            const operacion: OperacionTrasladoLocal = {
                id: this.generarId(),
                tipo: "traslado.recibir",
                ordenId: grupo,
                versionBase: 0,
                ocurridoEn: ahora,
                datos: {
                    trasladoId: entrada.trasladoId,
                    firmaAdjuntoId: id,
                    recibidoEn: ahora,
                    ...(entrada.lineas && entrada.lineas.length > 0 ? { lineas: entrada.lineas } : {}),
                },
                secuencia,
                estado: "pendiente",
                error: null,
                intentos: 0,
            };
            await this.guardar({
                adjuntos: { poner: [adjunto] },
                bytes: { poner: [{ id, datos: entrada.firma }] },
                operaciones: { poner: [operacion] },
                meta: { secuencia },
            });
            this.emitir();
            this.despertar();
            return { adjunto, operacion };
    
        });
    }

    /** El técnico ya vio el aviso de una operación aplicada. */
    async descartarAviso(id: string): Promise<void> {
        await this.serializar(() => this.guardar({ meta: { avisos: this.meta.avisos.filter((a) => a.id !== id) } }));
        this.emitir();
    }

    /** El técnico descarta una operación rechazada (o en espera de adjuntos). */
    async descartar(id: string): Promise<void> {
        const op = this.opDecidible(id);
        await this.guardar({ operaciones: { borrar: [op.id] }, ...this.borrarAdjuntoDe([op]) });
        this.emitir();
        this.despertar();
    }

    /** Descarta todo lo que queda por enviar de una orden (p. ej. reasignada o cancelada). */
    async descartarOrden(ordenId: number): Promise<number> {
        const ops = [...this.ops.values()].filter((op) => op.ordenId === ordenId && !this.enVuelo.has(op.id));
        if (ops.length === 0) {
            return 0;
        }
        const lote: LoteEscritura = { operaciones: { borrar: ops.map((o) => o.id) }, ...this.borrarAdjuntoDe(ops) };
        const orden = this.ordenes.get(ordenId);
        const quedan = [...this.ops.values()].some((op) => op.ordenId === ordenId && this.enVuelo.has(op.id));
        if (orden?.reasignada && !quedan) {
            lote.ordenes = { borrar: [ordenId] };
        }
        await this.guardar(lote);
        this.emitir();
        this.despertar();
        return ops.length;
    }

    /**
     * Rehace una operación rechazada en su mismo lugar de la cola: id nuevo, `versionBase` actual
     * y, si se pasan, datos corregidos. Conserva `ocurridoEn` (cuándo lo hizo el técnico).
     *
     * Una edición o eliminación de nota (rechazada por versión o por un dato que faltaba) primero
     * vuelve a bajar la orden del servidor y va con la versión que trae: la base local puede ser
     * vieja (p. ej. guardada antes de 0.16, sin `version`). Sin señal usa la base si tiene versión;
     * si no, lanza `nota_sin_version` y la operación queda rechazada, sin cambios.
     */
    async rehacer<T extends TipoOperacion>(id: string, datos?: DatosPorTipo[T]): Promise<OperacionLocal> {
        let op = this.opDecidible(id);
        let datosNuevos: OperacionLocal["datos"] | undefined = datos;
        if (op.tipo === "nota.editar" || op.tipo === "nota.eliminar") {
            // La versión que el técnico revisó (la de la base antes de volver a bajarla).
            const revisada = this.notaDeOp(op)?.version;
            const refresco = await this.refrescarDelServidor();
            op = this.opDecidible(id);
            const actual = this.notaDeOp(op);
            if (refresco === "ok" && versionNotaValida(revisada) && actual && versionNotaValida(actual.version) && actual.version !== revisada) {
                // Despacho la cambió entre que el técnico revisó el conflicto y tocó «Rehacer»: no se
                // pisa en silencio (contratos/sync.md). Queda rechazada con el texto nuevo a la vista.
                await this.marcarNotaCambiada(op, actual.texto);
                throw new ErrorSync("nota_cambiada", `La nota cambió en el servidor mientras la revisabas. Ahora dice: «${resumirTexto(actual.texto)}». Revísala y toca «Rehacer» otra vez, o «Descartar».`);
            }
            datosNuevos = this.datosNotaRehecha(op, datos as Partial<DatosPorTipo["nota.editar"]> | undefined, refresco);
        }
        const orden = this.ordenes.get(op.ordenId);
        const nueva = {
            ...sinEspera(op),
            id: this.generarId(),
            datos: datosNuevos ?? op.datos,
            versionBase: orden?.base.version ?? op.versionBase,
            estado: "pendiente",
            error: null,
            intentos: 0,
        } as OperacionLocal;
        const renombres = new Map(op.tipo === "orden.agregar_formulario" ? [[op.id, nueva.id]] : []);
        const reescritas = this.reescribirFormularios(renombres, new Set([op.id]));
        await this.guardar({ operaciones: { borrar: [op.id], poner: [nueva, ...reescritas] } });
        this.emitir();
        this.despertar();
        return nueva;
    }

    /**
     * Descarta un adjunto rechazado por la API: borra sus bytes y lo que queda por enviar que lo
     * use (su `adjunto.registrar`, la marca del checklist o la firma que lo citan).
     */
    async descartarAdjunto(id: string): Promise<void> {
        const adjunto = this.adjuntoRechazado(id);
        const ops = [...this.ops.values()].filter((op) => adjuntoDeOp(op) === id && !this.enVuelo.has(op.id));
        await this.guardar({
            adjuntos: { borrar: [adjunto.id] },
            bytes: { borrar: [adjunto.id] },
            operaciones: { borrar: ops.map((o) => o.id) },
        });
        this.emitir();
        this.despertar();
    }

    /**
     * Rehace un adjunto rechazado con un id nuevo (la API pide otro id) y los mismos bytes. Lo que
     * queda en la cola apuntando al viejo pasa al nuevo; si su `adjunto.registrar` ya se aplicó,
     * se encola otro.
     */
    async rehacerAdjunto(id: string): Promise<AdjuntoLocal> {
        return this.local(async () => {
            const previo = this.adjuntoRechazado(id);
            const bytes = await this.almacen.leerBytes(id);
            if (bytes === null) {
                throw new ErrorSync("adjunto_desconocido", "Los bytes del adjunto ya no están en el teléfono");
            }
            const nuevoId = this.generarId();
            const nuevo: AdjuntoLocal = { ...sinEsperaAdjunto(previo), id: nuevoId, estado: "por_crear", offset: 0, intentos: 0, ultimoError: null, problema: null };
            const reescritas = [...this.ops.values()]
                .filter((op) => adjuntoDeOp(op) === id && !this.enVuelo.has(op.id))
                .map((op) => cambiarAdjunto({ ...op, estado: "pendiente", error: null } as OperacionLocal, id, nuevoId));
            const lote: LoteEscritura = {
                adjuntos: { borrar: [id], poner: [nuevo] },
                bytes: { borrar: [id], poner: [{ id: nuevoId, datos: bytes }] },
                operaciones: { poner: reescritas },
            };
            if (previo.entidad !== "traslado" && !reescritas.some((op) => op.tipo === "adjunto.registrar")) {
                const orden = this.ordenes.get(previo.ordenId);
                const item = orden?.base.checklist?.find((i) => i.codigo === previo.claveChecklist);
                const datos: DatosPorTipo["adjunto.registrar"] = { adjuntoId: nuevoId, tipo: previo.tipo };
                if (item) {
                    datos.itemId = item.itemId;
                }
                const secuencia = this.meta.secuencia + 1;
                reescritas.push({
                    id: this.generarId(),
                    tipo: "adjunto.registrar",
                    ordenId: previo.ordenId,
                    versionBase: orden?.base.version ?? 0,
                    ocurridoEn: this.ocurridoAhora(),
                    datos,
                    secuencia,
                    estado: "pendiente",
                    error: null,
                    intentos: 0,
                });
                lote.meta = { secuencia };
            }
            await this.guardar(lote);
            this.emitir();
            this.despertar();
            return nuevo;
    
        });
    }

    /**
     * Al cerrar sesión con cosas por enviar: borra del teléfono todo lo que vino del servidor
     * (órdenes con datos del cliente, existencias, ruta, cursor) y conserva solo la cola y los
     * adjuntos pendientes, que la app no muestra sin una sesión verificada del dueño.
     */
    async olvidarDatosDelServidor(): Promise<void> {
        this.detener();
        await this.serializar(() =>
            this.guardar({
                ordenes: { borrar: [...this.ordenes.keys()] },
                adjuntos: { borrar: [...this.adjuntos.values()].filter((a) => a.estado === "subido").map((a) => a.id) },
                meta: { cursor: null, fecha: null, existencias: null, ruta: null, turno: null, plantillas: null, tareas: null, tomarLibres: false },
            }),
        );
        this.emitir();
    }

    // --- Red ----------------------------------------------------------------------------------

    /** Baja el paquete del día (`GET /campo/paquete`) y reemplaza lo del servidor. */
    cargarPaquete(fecha: string): Promise<void> {
        return this.serializar(() => this.bajarPaquete(fecha));
    }

    /**
     * Una pasada completa: caducidad, subidas, lotes y cambios. Lanza `ErrorTransporte` si la red
     * falla (lo ya confirmado queda guardado). Las llamadas se encadenan, nunca corren a la vez.
     */
    sincronizar(): Promise<void> {
        return this.serializar(async () => {
            await this.verificarCaducidad();
            await this.recortarCaducas();
            // Primero lo que no depende de archivos (el estado llega rápido aunque la señal sea
            // mala), luego las subidas, y otra vuelta para lo que ellas liberaron. Lo que el
            // servidor no contestó no se repite en la misma pasada.
            const sinRespuesta = new Set<string>();
            this.chocadas.clear();
            this.choque = null;
            await this.refrescarCacheAnterior();
            await this.enviarPendientes(sinRespuesta);
            const errorSubida = await this.subirAdjuntos();
            await this.enviarPendientes(sinRespuesta);
            await this.traerCambios();
            if (errorSubida) {
                throw errorSubida;
            }
            if (this.chocadas.size > 0) {
                // Siguen en la cola con su id: el bucle reintenta tras la espera.
                throw new ErrorTransporte("http", "La API pidió reintentar: la orden cambió a la vez en otro lado", 409, this.choque);
            }
        });
    }

    /**
     * El servidor avisó que hay cambios (flujo `GET /campo/eventos`): la próxima pasada corre ya,
     * salvo que el bucle esté esperando tras una falla (respeta la espera exponencial).
     */
    avisoDelServidor(): void {
        this.despertar();
    }

    /** El técnico cerró el aviso «Datos del cliente actualizados» de la orden. */
    descartarDatosCliente(ordenId: number): void {
        if (this.clienteActualizado.delete(ordenId)) {
            this.emitir();
        }
    }

    /** Arranca el bucle: sincroniza, espera `intervaloMs` y, tras una falla, espera exponencial. */
    iniciar(): void {
        if (this.bucle) {
            return;
        }
        const control = new AbortController();
        this.bucle = control;
        // La primera pasada corre ya: lo pedido antes de arrancar no suma otra.
        this.reintentoPedido = false;
        this.despertarPedido = false;
        void this.correrBucle(control.signal);
    }

    detener(): void {
        this.bucle?.abort();
        this.bucle = null;
        this.sueno?.abort();
    }

    /** El adaptador avisa de `online`/`offline`. Al volver la señal, reintenta enseguida. */
    establecerConexion(enLinea: boolean): void {
        if (!enLinea) {
            this.caidas += 1;
            this.actualizarConexion("sin_conexion");
            return;
        }
        if (this.conexion === "sin_conexion") {
            this.actualizarConexion("desconocida");
        }
        this.reintentarAhora();
    }

    /** «Reintentar» del técnico (o volver a entrar tras perder la sesión): corta la espera. */
    reintentarAhora(): void {
        this.enEspera = false;
        if (this.sueno) {
            this.sueno.abort();
        } else if (this.bucle) {
            // Llegó mientras corría una pasada (p. ej. vuelve la señal con un envío fallando):
            // al terminarla no se espera. Sin bucle no hay nada que pedir (`iniciar` ya sincroniza).
            this.reintentoPedido = true;
        }
    }

    // --- Internos: bucle ----------------------------------------------------------------------

    /** Una acción nueva despierta al bucle, salvo que esté esperando por una falla. */
    private despertar(): void {
        if (!this.enEspera) {
            if (this.sueno) {
                this.sueno.abort();
            } else if (this.bucle) {
                this.despertarPedido = true;
            }
        }
    }

    private async correrBucle(senal: AbortSignal): Promise<void> {
        let intento = 0;
        while (!senal.aborted) {
            let espera = this.intervaloMs;
            try {
                await this.sincronizar();
                // Una operación o una firma con espera propia que vence antes del intervalo: se despierta entonces.
                espera = Math.min(this.intervaloMs, Math.max(1_000, this.proximaEsperaPropia() - this.reloj.ahora()));
                intento = 0;
                this.enEspera = false;
                this.proximoIntento = null;
            } catch (e) {
                if (!(e instanceof ErrorTransporte)) {
                    this.ultimoError = { mensaje: e instanceof Error ? e.message : String(e), status: null, problema: null };
                }
                if (e instanceof ErrorTransporte && e.esDeSesion) {
                    // Sin sesión, o con la de otra persona: el bucle se detiene con la cola intacta
                    // hasta que el dueño vuelva a entrar (la app crea otro motor o llama `iniciar`).
                    this.bucle = null;
                    this.proximoIntento = null;
                    this.emitir();
                    break;
                }
                if (e instanceof ErrorTransporte && e.esDeEmpresa) {
                    // Sin empresa válida no sirve insistir: espera a `reintentarAhora` (o al intervalo).
                    espera = this.intervaloMs;
                } else {
                    espera = calcularEspera(intento, this.espera);
                    intento += 1;
                }
                this.enEspera = true;
                this.proximoIntento = this.reloj.ahora() + espera;
            }
            this.emitir();
            if (senal.aborted) {
                break;
            }
            const reintentar = this.reintentoPedido || (this.despertarPedido && !this.enEspera);
            this.reintentoPedido = false;
            this.despertarPedido = false;
            if (reintentar) {
                this.enEspera = false;
                continue;
            }
            const sueno = new AbortController();
            this.sueno = sueno;
            await this.reloj.esperar(espera, sueno.signal);
            this.sueno = null;
        }
    }

    /** Hora en que vence la próxima espera propia futura (operaciones y firmas de traslado); infinito si no hay. */
    private proximaEsperaPropia(): number {
        const ahora = this.reloj.ahora();
        let proxima = Number.POSITIVE_INFINITY;
        for (const op of this.ops.values()) {
            if (op.estado === "pendiente" && op.esperaHasta !== undefined && op.esperaHasta > ahora) {
                proxima = Math.min(proxima, op.esperaHasta);
            }
        }
        for (const a of this.adjuntos.values()) {
            if (a.estado === "por_crear" && a.esperaHasta !== undefined && a.esperaHasta > ahora) {
                proxima = Math.min(proxima, a.esperaHasta);
            }
        }
        return proxima;
    }

    /** Corre una acción del técnico detrás de la anterior (ver `cadenaLocal`). */
    private local<T>(tarea: () => Promise<T>): Promise<T> {
        const resultado = this.cadenaLocal.then(tarea);
        this.cadenaLocal = resultado.catch(() => undefined);
        return resultado;
    }

    private serializar<T>(tarea: () => Promise<T>): Promise<T> {
        const resultado = this.cadena.then(async () => {
            this.sincronizando += 1;
            this.emitir();
            try {
                return await tarea();
            } finally {
                this.sincronizando -= 1;
                this.emitir();
            }
        });
        this.cadena = resultado.catch(() => undefined);
        return resultado;
    }

    /** Llama a la API, mide el desfase y actualiza la conexión. */
    private async llamar<T>(fn: () => Promise<RespuestaApi<T>>): Promise<RespuestaApi<T>> {
        const inicio = this.reloj.ahora();
        const caidas = this.caidas;
        try {
            const respuesta = await fn();
            const fin = this.reloj.ahora();
            if (respuesta.horaServidor !== null) {
                // Punto medio del viaje: el servidor respondió más o menos a la mitad.
                this.meta = { ...this.meta, desfaseMs: Math.round(respuesta.horaServidor - (inicio + fin) / 2) };
            }
            this.meta = { ...this.meta, ultimaSincronizacion: fin };
            this.metaSucia = true;
            this.ultimoError = null;
            // Pedida antes de que el navegador avisara que se cayó la señal: la respuesta ya venía en
            // camino y no dice que haya red ahora (si no, «en línea» hasta la próxima pasada).
            if (caidas === this.caidas || this.conexion !== "sin_conexion") this.actualizarConexion("en_linea");
            return respuesta;
        } catch (e) {
            if (e instanceof ErrorTransporte) {
                this.ultimoError = { mensaje: e.message, status: e.status, problema: e.problema };
                this.actualizarConexion(
                    e.tipo === "red" ? "sin_conexion" : e.esDeEmpresa ? "sin_empresa" : e.esDeSesion ? "sin_sesion" : "en_linea",
                );
            }
            throw e;
        }
    }

    /** `verificarIdentidad` con el mismo manejo de errores que una llamada a la API. */
    private async verificar(): Promise<void> {
        const fn = this.verificarIdentidad;
        if (fn) {
            await this.llamar(async () => {
                await fn();
                return { datos: null, horaServidor: null };
            });
        }
    }

    private actualizarConexion(conexion: Conexion): void {
        if (this.conexion !== conexion) {
            this.conexion = conexion;
            this.emitir();
        }
    }

    // --- Internos: caducidad --------------------------------------------------------------

    /**
     * Red y ubicación del servicio (contrato con Argos 0.8.0 §2.4): el servidor solo las manda de las
     * órdenes del técnico abiertas o terminadas hace menos de 24 h. Lo guardado en el teléfono sigue
     * la misma regla: una orden terminada hace más de 24 h, cancelada o reasignada las pierde aquí,
     * aunque no llegue un cambio que lo diga.
     */
    private async recortarCaducas(): Promise<void> {
        const limite = this.reloj.ahora() - VENTANA_DATOS_SERVICIO_MS;
        const poner: OrdenLocal[] = [];
        for (const o of this.ordenes.values()) {
            if (!conDatosSensibles(o.base)) continue;
            const fin = o.base.finalizadaEn ? Date.parse(o.base.finalizadaEn) : Number.NaN;
            const terminada = o.base.estado === "cerrada" || o.base.estado === "fallida";
            if (o.reasignada || o.base.estado === "cancelada" || (terminada && (Number.isNaN(fin) || fin < limite))) {
                poner.push({ ...o, base: sinRedNiUbicacion(o.base) });
            }
        }
        if (poner.length > 0) {
            await this.guardar({ ordenes: { poner, borrar: [] } });
        }
    }

    private async verificarCaducidad(): Promise<void> {
        const ultima = this.meta.ultimaSincronizacion;
        if (ultima === null || this.meta.fecha === null || this.reloj.ahora() - ultima <= this.caducidadMs) {
            return;
        }
        // Se borra lo que vino del servidor; el trabajo del técnico (cola y adjuntos) nunca.
        const conOps = this.ordenesConOps();
        await this.guardar({
            ordenes: { borrar: [...this.ordenes.keys()].filter((id) => !conOps.has(id)) },
            meta: { cursor: null, fecha: null, existencias: null, ruta: null, turno: null, plantillas: null, tareas: null, tomarLibres: false },
        });
    }

    // --- Internos: adjuntos -------------------------------------------------------------------

    /**
     * Sube lo pendiente. Sin red, sin sesión o sin empresa corta la pasada; otro error de un
     * archivo queda en ese adjunto (visible) y siguen los demás. Devuelve el primer error
     * reintentable, para que el bucle espere antes de la próxima pasada.
     */
    private async subirAdjuntos(): Promise<ErrorTransporte | null> {
        if (!this.subidor) {
            return null;
        }
        let reintentable: ErrorTransporte | null = null;
        const ahora = this.reloj.ahora();
        const porSubir = [...this.adjuntos.values()].filter(
            (a) => (a.estado === "por_crear" || a.estado === "subiendo") && (a.esperaHasta === undefined || a.esperaHasta <= ahora),
        );
        for (const adjunto of porSubir) {
            try {
                await this.subirUno(this.subidor, adjunto);
            } catch (e) {
                if (!(e instanceof ErrorTransporte) || e.tipo === "red" || e.esDeSesion || e.esDeEmpresa) {
                    throw e;
                }
                const actual = this.adjuntos.get(adjunto.id);
                if (actual?.entidad === "traslado" && actual.estado === "por_crear" && e.status === 404) {
                    // El traslado aún no llega a Iris (webhook de Argos): la firma espera con su
                    // propia espera exponencial; tras ESPERA_OPERACION_MAX_MS queda rechazada.
                    const momento = this.reloj.ahora();
                    const desde = actual.esperaDesde ?? momento;
                    const esperas = actual.esperas ?? 0;
                    const agotada = momento - desde >= ESPERA_OPERACION_MAX_MS;
                    await this.guardar({
                        adjuntos: {
                            poner: [
                                agotada
                                    ? { ...sinEsperaAdjunto(actual), estado: "rechazado", intentos: actual.intentos + 1, ultimoError: e.message, problema: e.problema }
                                    : {
                                          ...actual,
                                          intentos: actual.intentos + 1,
                                          ultimoError: e.message,
                                          esperaDesde: desde,
                                          esperas: esperas + 1,
                                          esperaHasta: momento + calcularEspera(esperas, this.espera),
                                      },
                            ],
                        },
                    });
                } else if (e.esReintentable) {
                    // 429 `demasiadas_subidas`, 5xx (`almacen_no_disponible`…): temporal.
                    reintentable ??= e;
                    if (actual) {
                        await this.guardar({ adjuntos: { poner: [{ ...actual, intentos: actual.intentos + 1, ultimoError: e.message }] } });
                    }
                } else if (actual) {
                    // Definitivo (`mime_no_permitido`, `tamano_excedido`, `sha256_distinto`, 410
                    // `adjunto_rechazado`, 404…): el técnico lo descarta o lo rehace con otro id.
                    await this.guardar({
                        adjuntos: {
                            poner: [{ ...actual, estado: "rechazado", intentos: actual.intentos + 1, ultimoError: e.message, problema: e.problema }],
                        },
                    });
                }
                this.emitir();
            }
        }
        return reintentable;
    }

    private async subirUno(subidor: Subidor, inicial: AdjuntoLocal): Promise<void> {
        let adjunto = inicial;
        const llamarSubida = <T>(fn: () => Promise<T>) =>
            this.llamar(async () => ({ datos: await fn(), horaServidor: null })).then((r) => r.datos);
        const actualizar = async (cambios: Partial<AdjuntoLocal>) => {
            adjunto = { ...adjunto, ...cambios };
            await this.guardar({ adjuntos: { poner: [adjunto] } });
            this.emitir();
        };
        await this.verificar();
        if (adjunto.estado === "por_crear") {
            // El alta es idempotente por id: repetida devuelve lo recibido para retomar.
            const creado = await llamarSubida(() => subidor.crear(this.entradaAlta(adjunto)));
            await actualizar({ estado: "subiendo", offset: Math.min(creado.recibido, adjunto.tamano) });
            if (creado.estado === "completo") {
                await this.terminarSubida(adjunto);
                return;
            }
            if (creado.estado === "rechazado") {
                throw new ErrorTransporte("http", creado.motivoRechazo ?? "Adjunto rechazado", 410);
            }
        } else {
            // Reanudación tras un corte: lo que cuenta es lo que el servidor confirma (HEAD).
            const offset = await llamarSubida(() => subidor.consultarOffset(adjunto.id));
            if (offset !== adjunto.offset) {
                await actualizar({ offset: Math.min(offset, adjunto.tamano) });
            }
        }
        const bytes = adjunto.offset < adjunto.tamano ? await this.almacen.leerBytes(adjunto.id) : null;
        if (adjunto.offset < adjunto.tamano && bytes === null) {
            throw new ErrorTransporte("http", "Los bytes del adjunto ya no están en el teléfono", 410);
        }
        for (let vueltas = 0; ; vueltas += 1) {
            const desde = adjunto.offset;
            // Con todo enviado, un PATCH vacío en `tamano` confirma el cierre (y repite el de un 503).
            const parte = bytes ? bytes.subarray(desde, Math.min(adjunto.tamano, desde + this.tamanoParte)) : new Uint8Array(0);
            let nuevo: number;
            try {
                nuevo = await llamarSubida(() => subidor.enviarParte(adjunto.id, desde, parte));
            } catch (e) {
                const offset = e instanceof ErrorTransporte && e.codigo === "offset_distinto" ? Number(e.cabeceras?.get("Upload-Offset")) : Number.NaN;
                if (Number.isInteger(offset) && offset >= 0 && offset <= adjunto.tamano && vueltas < 50) {
                    // El servidor tiene otra cantidad (p. ej. una parte llegó y la respuesta no): sigue desde ahí.
                    await actualizar({ offset });
                    continue;
                }
                throw e;
            }
            if (nuevo < desde || nuevo > adjunto.tamano || (nuevo === desde && desde < adjunto.tamano)) {
                throw new ErrorTransporte("http", `Upload-Offset inesperado (${nuevo})`, 409);
            }
            await actualizar({ offset: nuevo, ultimoError: null });
            if (nuevo >= adjunto.tamano) {
                break;
            }
        }
        await this.terminarSubida(adjunto);
    }

    private async terminarSubida(adjunto: AdjuntoLocal): Promise<void> {
        const listo: AdjuntoLocal = { ...sinEsperaAdjunto(adjunto), estado: "subido", offset: adjunto.tamano, ultimoError: null, problema: null };
        await this.guardar({ adjuntos: { poner: [listo] }, bytes: { borrar: [adjunto.id] } });
        await this.liberarEsperas(adjunto.ordenId);
        this.emitir();
    }

    /** Alta del adjunto (I1): entidad `orden`, `claveChecklist` = código del ítem foto. */
    private entradaAlta(adjunto: AdjuntoLocal): Parameters<Subidor["crear"]>[0] {
        const entrada: Parameters<Subidor["crear"]>[0] = {
            id: adjunto.id,
            entidad: adjunto.entidad ?? "orden",
            // La firma de un traslado lleva el id del traslado (su grupo es negativo).
            entidadId: String(adjunto.entidad === "traslado" ? -adjunto.ordenId : adjunto.ordenId),
            tipo: adjunto.tipo,
            mime: adjunto.mime,
            tamano: adjunto.tamano,
            sha256: adjunto.sha256,
        };
        if (adjunto.claveChecklist !== null) {
            entrada.claveChecklist = adjunto.claveChecklist;
        }
        if (adjunto.lat !== null && adjunto.lon !== null) {
            entrada.lat = adjunto.lat;
            entrada.lon = adjunto.lon;
        }
        const tomado = adjunto.tomadoEn === null ? Number.NaN : Date.parse(adjunto.tomadoEn);
        if (!Number.isNaN(tomado)) {
            // `tomadoEn` va corregido con el desfase medido (la API no lo corrige).
            entrada.tomadoEn = new Date(tomado + this.meta.desfaseMs).toISOString();
        }
        return entrada;
    }

    /** ¿Queda por subir algún adjunto de la orden que cubra lo que falta? */
    private faltaSubir(ordenId: number, faltantes: readonly string[]): boolean {
        return [...this.adjuntos.values()].some(
            (a) =>
                a.ordenId === ordenId &&
                (a.estado === "por_crear" || a.estado === "subiendo") &&
                (faltantes.length === 0 || faltantes.some((f) => cubreFaltante(a, f))),
        );
    }

    /** `orden.cerrar` en espera vuelve a la cola (con id nuevo) cuando ya no falta nada que subir. */
    private async liberarEsperas(ordenId: number): Promise<void> {
        const listas = [...this.ops.values()].filter(
            (op) => op.ordenId === ordenId && op.estado === "esperando_adjuntos" && !this.faltaSubir(ordenId, faltantesDe(op.error)),
        );
        if (listas.length > 0) {
            await this.guardar({
                operaciones: { borrar: listas.map((o) => o.id), poner: listas.map((o) => this.conIdNuevo(o)) },
            });
        }
    }

    private borrarAdjuntoDe(ops: readonly OperacionLocal[]): LoteEscritura {
        const ids = ops
            .map((op) =>
                op.tipo === "adjunto.registrar"
                    ? this.adjuntos.get(op.datos.adjuntoId)
                    : op.tipo === "traslado.recibir"
                      ? this.adjuntos.get(op.datos.firmaAdjuntoId)
                      : undefined,
            )
            .filter((a): a is AdjuntoLocal => a !== undefined && a.estado !== "subido")
            .map((a) => a.id);
        return ids.length > 0 ? { adjuntos: { borrar: ids }, bytes: { borrar: ids } } : {};
    }

    private adjuntoRechazado(id: string): AdjuntoLocal {
        const adjunto = this.adjuntos.get(id);
        if (!adjunto) {
            throw new ErrorSync("adjunto_desconocido", "El adjunto ya no está en el teléfono");
        }
        if (adjunto.estado !== "rechazado") {
            throw new ErrorSync("adjunto_no_rechazado", "Solo se descarta o rehace un adjunto rechazado");
        }
        return adjunto;
    }

    // --- Internos: lote -------------------------------------------------------------------

    private ordenadas(): OperacionLocal[] {
        return [...this.ops.values()].sort((a, b) => a.secuencia - b.secuencia);
    }

    /** Una operación que aún no puede salir retiene a las siguientes de su orden. */
    private retenida(op: OperacionLocal): boolean {
        const adjuntoId = adjuntoDeOp(op);
        const adjunto = adjuntoId === null ? undefined : this.adjuntos.get(adjuntoId);
        if (adjunto && (adjunto.estado === "por_crear" || adjunto.estado === "rechazado")) {
            // La API no conoce el id hasta `POST /adjuntos` (registrar, foto del checklist, firma).
            return true;
        }
        if (op.tipo === "orden.cerrar") {
            return [...this.adjuntos.values()].some((a) => a.ordenId === op.ordenId && a.obligatorio && a.estado !== "subido");
        }
        return false;
    }

    /** Órdenes cuya cola está detenida por un rechazo (no terminal) o una espera de adjuntos. */
    private ordenesBloqueadas(): Set<number> {
        const bloqueadas = new Set<number>();
        for (const op of this.ops.values()) {
            if (TIPOS_SUELTOS.has(op.tipo as TipoOperacion)) {
                continue;
            }
            if (op.estado === "esperando_adjuntos" || (op.estado === "rechazada" && !CODIGOS_TERMINALES.has(codigoProblema(op.error) ?? ""))) {
                bloqueadas.add(op.ordenId);
            }
        }
        return bloqueadas;
    }

    private seleccionarLote(sinRespuesta: ReadonlySet<string>): OperacionLocal[] {
        const lote: OperacionLocal[] = [];
        const detenidas = new Set<number>();
        const ahora = this.reloj.ahora();
        let bytes = 0;
        for (const op of this.ordenadas()) {
            // llamada.directa va sola (TIPOS_SUELTOS): ni la detiene la orden ni detiene a la orden.
            const suelta = TIPOS_SUELTOS.has(op.tipo as TipoOperacion);
            if (op.estado !== "pendiente") {
                // Lo posterior a un rechazo de la misma orden no sale hasta que el técnico decida.
                if (!suelta && (op.estado === "esperando_adjuntos" || !CODIGOS_TERMINALES.has(codigoProblema(op.error) ?? ""))) {
                    detenidas.add(op.ordenId);
                }
                continue;
            }
            if (detenidas.has(op.ordenId) && !suelta) {
                continue;
            }
            if (sinRespuesta.has(op.id) || this.retenida(op) || (op.esperaHasta !== undefined && op.esperaHasta > ahora)) {
                detenidas.add(op.ordenId);
                continue;
            }
            const tamano = JSON.stringify(op.datos).length + 300;
            if (lote.length > 0 && bytes + tamano > this.bytesLote) {
                break;
            }
            bytes += tamano;
            lote.push(op);
            if (lote.length >= this.tamanoLote) {
                break;
            }
        }
        return lote;
    }

    private async enviarPendientes(sinRespuesta: Set<string>): Promise<void> {
        for (;;) {
            const lote = this.seleccionarLote(sinRespuesta);
            if (lote.length === 0) {
                return;
            }
            for (const op of lote) {
                this.enVuelo.add(op.id);
            }
            let avance: boolean;
            try {
                const datos = await this.enviarLote(lote);
                const resultados = datos.resultados ?? [];
                avance = await this.procesarResultados(lote, resultados);
                const contestadas = new Set(resultados.map((r) => r.id));
                for (const op of lote) {
                    if (!contestadas.has(op.id) || this.chocadas.has(op.id)) {
                        sinRespuesta.add(op.id);
                    }
                }
            } catch (e) {
                await this.contarIntento(lote);
                throw e;
            } finally {
                for (const op of lote) {
                    this.enVuelo.delete(op.id);
                }
            }
            if (!avance) {
                return;
            }
        }
    }

    /**
     * `POST /sync/lote` con `enviadoEn` del mismo reloj que `ocurridoEn` (la API mide el desfase y
     * corrige cada hora). Un 409 `dispositivo_ajeno` (el dispositivo es de otro usuario en la API:
     * la sesión abierta no es la del dueño de la cola) es error de sesión: no se regenera el
     * dispositivo, la cola queda intacta y el bucle se detiene.
     */
    private async enviarLote(lote: readonly OperacionLocal[]) {
        await this.verificar();
        const peticion = {
            dispositivoId: this.dispositivoId,
            plataforma: this.plataforma,
            enviadoEn: new Date(this.reloj.ahora()).toISOString(),
            operaciones: lote.map(aCable),
            ...(this.meta.cursor !== null ? { cursor: this.meta.cursor } : {}),
        };
        return (await this.llamar(() => this.transporte.enviarLote(peticion))).datos;
    }

    private async contarIntento(lote: readonly OperacionLocal[]): Promise<void> {
        const poner = lote
            .map((op) => this.ops.get(op.id))
            .filter((op): op is OperacionLocal => op !== undefined)
            .map((op) => ({ ...op, intentos: op.intentos + 1 }));
        await this.guardar({ operaciones: { poner } }).catch(() => undefined);
    }

    /** `orden.agregar_formulario` del lote que vuelven a la cola con otro id: id viejo → nuevo. */
    private renombresDeFormulario(lote: readonly OperacionLocal[], poner: readonly OperacionLocal[]): Map<string, string> {
        const renombres = new Map<string, string>();
        for (const op of lote) {
            if (op.tipo !== "orden.agregar_formulario") {
                continue;
            }
            const nueva = poner.find((p) => p.tipo === "orden.agregar_formulario" && p.secuencia === op.secuencia && p.id !== op.id);
            if (nueva) {
                renombres.set(op.id, nueva.id);
            }
        }
        return renombres;
    }

    /** Las operaciones de la cola (fuera de `excluir` y del lote en vuelo) que citan un formulario renombrado. */
    private reescribirFormularios(renombres: ReadonlyMap<string, string>, excluir: ReadonlySet<string>): OperacionLocal[] {
        if (renombres.size === 0) {
            return [];
        }
        return [...this.ops.values()]
            .filter((op) => !excluir.has(op.id) && !this.enVuelo.has(op.id))
            .map((op) => [op, renombrarFormulario(op, renombres)] as const)
            .filter(([antes, despues]) => antes !== despues)
            .map(([, despues]) => despues);
    }

    private conIdNuevo(op: OperacionLocal): OperacionLocal {
        return { ...sinEspera(op), id: this.generarId(), estado: "pendiente", error: null, intentos: 0 };
    }

    /**
     * Aplica los resultados del lote en una sola escritura. Devuelve si hubo avance (para seguir
     * con el siguiente lote).
     */
    private async procesarResultados(lote: readonly OperacionLocal[], resultados: readonly ResultadoOperacion[]): Promise<boolean> {
        const porId = new Map(resultados.map((r) => [r.id, r]));
        const ordenes = new Map<number, OrdenLocal>();
        const leerOrden = (id: number) => ordenes.get(id) ?? this.ordenes.get(id);
        const borrar: string[] = [];
        const poner: OperacionLocal[] = [];
        let existencias = this.meta.existencias;
        /** Primer rechazo (no terminal) de cada orden en este lote. */
        const causas = new Set<number>();
        /** Órdenes (grupos) con una operación en espera propia en este lote. */
        const esperando = new Set<number>();
        const avisos: AvisoServidor[] = [];
        /** Tareas como quedaron en el servidor (tarea.* aplicadas en este lote). */
        const tareasNuevas = new Map<string, Tarea>();
        let avance = false;

        for (const op of lote) {
            const r = porId.get(op.id);
            if (!r) {
                poner.push({ ...op, intentos: op.intentos + 1 });
                continue;
            }
            if (r.estado === "rechazada" && CODIGOS_ESPERA_OPERACION.has(codigoProblema(r.error ?? null) ?? "")) {
                // Espera de esta operación: no detiene la cola ni el bucle.
                avance = true;
                if (esperando.has(op.ordenId)) {
                    // La API responde lo mismo a lo que sigue de su grupo: espera detrás, sin espera propia.
                    poner.push({ ...op, intentos: op.intentos + 1 });
                    continue;
                }
                esperando.add(op.ordenId);
                const ahora = this.reloj.ahora();
                const desde = op.esperaDesde ?? ahora;
                if (ahora - desde >= ESPERA_OPERACION_MAX_MS) {
                    causas.add(op.ordenId);
                    poner.push({ ...sinEspera(op), estado: "rechazada", error: r.error ?? null });
                    continue;
                }
                const esperas = op.esperas ?? 0;
                poner.push({
                    ...op,
                    intentos: op.intentos + 1,
                    error: r.error ?? null,
                    esperaDesde: desde,
                    esperas: esperas + 1,
                    esperaHasta: ahora + calcularEspera(esperas, this.espera),
                });
                continue;
            }
            if (r.estado === "rechazada" && CODIGOS_REINTENTABLES.has(codigoProblema(r.error ?? null) ?? "")) {
                // Choque, no rechazo: queda pendiente con el mismo id (la API no lo guardó).
                poner.push({ ...op, intentos: op.intentos + 1 });
                this.chocadas.add(op.id);
                this.choque = r.error ?? null;
                continue;
            }
            avance = true;
            const orden = leerOrden(op.ordenId);
            if (r.estado === "aplicada" || r.estado === "duplicada") {
                borrar.push(op.id);
                if (r.tarea) {
                    tareasNuevas.set(r.tarea.tarea.id, r.tarea.tarea);
                    if (r.aviso === "solapa_con" && op.tipo === "tarea.crear") {
                        avisos.push({ id: op.id, ordenId: op.ordenId, tipo: op.tipo, aviso: r.aviso });
                    }
                }
                if (op.tipo !== "traslado.recibir" && (r.aviso === "version_anterior" || r.aviso === "pausa_ajustada")) {
                    avisos.push({ id: op.id, ordenId: op.ordenId, tipo: op.tipo, aviso: r.aviso });
                }
                if (orden) {
                    let base = aplicarOperacion(orden.base, op);
                    if (r.orden) {
                        base = { ...base, version: r.orden.version, estado: r.orden.estado };
                    }
                    ordenes.set(orden.id, { ...orden, base });
                }
                if (op.tipo === "material.usar") {
                    existencias = descontarExistencias(existencias, [op], (id) => leerOrden(id)?.base.bodegaId ?? null);
                }
                continue;
            }
            // Rechazada.
            const error = r.error ?? null;
            const codigo = codigoProblema(error) ?? "";
            if (orden) {
                let actual: OrdenLocal = orden;
                if (r.orden) {
                    actual = { ...actual, base: { ...actual.base, version: r.orden.version, estado: r.orden.estado } };
                }
                if (codigo === "orden_reasignada") {
                    actual = { ...actual, reasignada: true };
                } else if (codigo === "orden_cancelada" && !r.orden) {
                    actual = { ...actual, base: { ...actual.base, estado: "cancelada" } };
                }
                ordenes.set(actual.id, actual);
            }
            borrar.push(op.id);
            if (codigo === CODIGO_BLOQUEADA || (causas.has(op.ordenId) && !CODIGOS_TERMINALES.has(codigo))) {
                // Consecuencia del rechazo anterior de su orden: vuelve a la cola, detrás de él,
                // con id nuevo (la API guarda el resultado por id).
                poner.push(this.conIdNuevo(op));
                continue;
            }
            if (!CODIGOS_TERMINALES.has(codigo)) {
                causas.add(op.ordenId);
            }
            const espera =
                codigo === "faltan_adjuntos" && op.tipo === "orden.cerrar" && this.faltaSubir(op.ordenId, faltantesDe(error));
            poner.push({ ...op, estado: espera ? "esperando_adjuntos" : "rechazada", error });
        }

        // Un formulario agregado que vuelve a la cola con id nuevo cambia de id: lo que lo cita también.
        const renombres = this.renombresDeFormulario(lote, poner);
        const reescritas = this.reescribirFormularios(renombres, new Set(lote.map((o) => o.id)));
        const ponerFinal = [...poner.map((o) => renombrarFormulario(o, renombres)), ...reescritas];
        const borrarFinal = borrar.filter((id) => !ponerFinal.some((p) => p.id === id));
        const meta: Partial<MetaSync> = {};
        if (existencias !== this.meta.existencias) {
            meta.existencias = existencias;
        }
        if (avisos.length > 0) {
            meta.avisos = [...this.meta.avisos, ...avisos];
        }
        if (tareasNuevas.size > 0) {
            const previas = (this.meta.tareas ?? []).filter((t) => !tareasNuevas.has(t.id));
            meta.tareas = [...previas, ...tareasNuevas.values()];
        }
        await this.guardar({
            operaciones: { poner: ponerFinal, borrar: borrarFinal },
            ordenes: { poner: [...ordenes.values()] },
            ...(Object.keys(meta).length > 0 ? { meta } : {}),
        });
        this.emitir();
        return avance;
    }

    // --- Internos: cambios ------------------------------------------------------------------

    private async traerCambios(): Promise<void> {
        let cursor = this.meta.cursor;
        if (cursor !== null) {
            await this.verificar();
        }
        for (let pagina = 0; cursor !== null && pagina < 50; pagina += 1) {
            const actual: string = cursor;
            const { datos } = await this.llamar(() => this.transporte.obtenerCambios(actual, this.meta.ruta?.trazo ? this.meta.ruta.id : 0));
            const conOps = this.ordenesConOps();
            const poner = new Map<number, OrdenLocal>();
            const borrar = new Set<number>();
            for (const cambio of datos.cambios ?? []) {
                const local = poner.get(cambio.ordenId) ?? this.ordenes.get(cambio.ordenId);
                if (cambio.tipo === "reasignada") {
                    if (conOps.has(cambio.ordenId) && local) {
                        // Ya no es suya: se conserva por su cola, sin la red ni la ubicación del servicio.
                        poner.set(local.id, { ...local, base: sinRedNiUbicacion(local.base), reasignada: true });
                    } else {
                        poner.delete(cambio.ordenId);
                        borrar.add(cambio.ordenId);
                    }
                    continue;
                }
                if (cambio.orden) {
                    borrar.delete(cambio.ordenId);
                    // Una que estaba reasignada (sin red ni ubicación del servicio) no se compara: la
                    // diferencia es por el recorte, no porque Argos cambiara algo.
                    if (local && !local.reasignada && datosDelClienteCambiaron(local.base, cambio.orden)) {
                        this.clienteActualizado.add(cambio.ordenId);
                    }
                    poner.set(cambio.ordenId, { id: cambio.ordenId, base: cambio.orden, reasignada: false });
                } else if (cambio.tipo === "cancelada" && local) {
                    poner.set(local.id, { ...local, base: sinRedNiUbicacion({ ...local.base, estado: "cancelada" }) });
                }
            }
            // Si la API manda el turno (hoy solo viene en el paquete), es el del día del paquete.
            const { turno } = datos as CambiosConTurno;
            const fecha = this.meta.fecha;
            await this.guardar({
                ordenes: { poner: [...poner.values()], borrar: [...borrar] },
                meta: {
                    cursor: datos.cursor,
                    ...(turno && fecha !== null ? { turno: { ...turno, fecha } } : {}),
                    // El catálogo de cambios reemplaza al guardado (una desactivada ya no se ofrece).
                    ...(datos.plantillas !== undefined ? { plantillas: datos.plantillas ?? [] } : {}),
                    // Las tareas de cambios reemplazan a las guardadas (así llegan las del supervisor).
                    ...(datos.tareas !== undefined ? { tareas: datos.tareas ?? [] } : {}),
                    ...(datos.tomarLibres !== undefined ? { tomarLibres: datos.tomarLibres } : {}),
                    ...this.rutaDeCambios(datos),
                },
            });
            this.emitir();
            if (!datos.hayMas || datos.cursor === actual) {
                return;
            }
            cursor = datos.cursor;
        }
    }

    /**
     * La ruta publicada de hoy tal como está ahora (publicaron otra, quedó desactualizada o ya no
     * hay). Solo si el día del servidor es el del paquete (el reloj del teléfono no cuenta). El trazo no cambia en una ruta publicada:
     * la API no lo repite y se conserva el guardado.
     */
    private rutaDeCambios(datos: Cambios): { ruta?: RutaCampo | null } {
        const dia = datos.fecha ?? datos.ruta?.fecha;
        if (!dia || dia !== this.meta.fecha) {
            return {};
        }
        const previa = this.meta.ruta;
        if (!datos.ruta) {
            return previa ? { ruta: null } : {};
        }
        if (datos.ruta.trazoRetirado) {
            return { ruta: datos.ruta };
        }
        const trazo = datos.ruta.trazo ?? (previa && previa.id === datos.ruta.id ? previa.trazo : undefined);
        return { ruta: trazo ? { ...datos.ruta, trazo } : datos.ruta };
    }

    // --- Internos: paquete y caché anterior --------------------------------------------------

    /** `GET /campo/paquete`: reemplaza lo del servidor (las órdenes con cola se conservan). */
    private async bajarPaquete(fecha: string): Promise<void> {
        await this.verificar();
        const { datos: paquete } = await this.llamar(() => this.transporte.obtenerPaquete(fecha));
        const ordenes = paquete.ordenes ?? [];
        for (const o of ordenes) {
            const local = this.ordenes.get(o.id);
            if (local && !local.reasignada && datosDelClienteCambiaron(local.base, o)) {
                this.clienteActualizado.add(o.id);
            }
        }
        const enPaquete = new Set(ordenes.map((o) => o.id));
        const conOps = this.ordenesConOps();
        const borrar = [...this.ordenes.keys()].filter((id) => !enPaquete.has(id) && !conOps.has(id));
        // Las que quedan solo por su cola (ya no vienen en el paquete) pierden la red y la ubicación.
        const fuera = [...this.ordenes.values()].filter((o) => !enPaquete.has(o.id) && conOps.has(o.id) && conDatosSensibles(o.base));
        await this.guardar({
            ordenes: { poner: [...ordenes.map((base) => ({ id: base.id, base, reasignada: false })), ...fuera.map((o) => ({ ...o, base: sinRedNiUbicacion(o.base) }))], borrar },
            meta: {
                cursor: paquete.cursor,
                fecha: paquete.fecha,
                existencias: paquete.existencias,
                ruta: paquete.ruta ?? null,
                // Sin `turno` = ese día no trabaja según la agenda (o no tiene ficha).
                turno: paquete.turno ? { ...paquete.turno, fecha: paquete.fecha } : null,
                plantillas: paquete.plantillas ?? [],
                tareas: paquete.tareas ?? [],
                tomarLibres: paquete.tomarLibres ?? false,
            },
        });
    }

    /**
     * Órdenes guardadas por una app anterior a 0.16 (notas sin `version`): vuelve a bajar el
     * paquete del día antes de enviar, así la vista y lo que se encole llevan la versión. Sin red
     * (o sin sesión) corta la pasada como cualquier llamada; otro error de la API no la detiene y
     * no se insiste hasta que el motor se vuelva a abrir.
     */
    private async refrescarCacheAnterior(): Promise<void> {
        const fecha = this.meta.fecha;
        const viejas = [...this.ordenes.values()].filter((o) => !this.refrescadas.has(o.id) && notasSinVersion(o.base)).map((o) => o.id);
        if (fecha === null || viejas.length === 0) {
            return;
        }
        try {
            await this.bajarPaquete(fecha);
        } catch (e) {
            if (!(e instanceof ErrorTransporte) || e.tipo === "red" || e.esDeSesion || e.esDeEmpresa) {
                throw e;
            }
        }
        for (const id of viejas) {
            this.refrescadas.add(id);
        }
        this.emitir();
    }

    /**
     * Vuelve a bajar el paquete del día para «Rehacer»: `ok`, `sin_paquete`, `red` (sin señal) o
     * `api` (la API respondió con error). Sin sesión o sin empresa válida lanza (hay que entrar).
     */
    private async refrescarDelServidor(): Promise<"ok" | "sin_paquete" | "red" | "api"> {
        const fecha = this.meta.fecha;
        if (fecha === null) {
            return "sin_paquete";
        }
        try {
            await this.serializar(() => this.bajarPaquete(fecha));
            return "ok";
        } catch (e) {
            if (!(e instanceof ErrorTransporte) || e.esDeSesion || e.esDeEmpresa) {
                throw e;
            }
            return e.tipo === "red" ? "red" : "api";
        }
    }

    /** La nota de una operación de nota: en la base (lo del servidor) o, si es de un `nota.agregar` en cola, en la vista. */
    private notaDeOp(op: OperacionLocal): NotaOrden | undefined {
        if (op.tipo !== "nota.editar" && op.tipo !== "nota.eliminar") {
            return undefined;
        }
        const notaId = op.datos.notaId;
        return this.ordenes.get(op.ordenId)?.base.notas?.find((n) => n.id === notaId) ?? this.obtenerOrden(op.ordenId)?.notas?.find((n) => n.id === notaId);
    }

    /** Deja la operación rechazada con `conflicto_version` y el texto que trae ahora el servidor. */
    private async marcarNotaCambiada(op: OperacionLocal, texto: string): Promise<void> {
        const error: Problema = {
            type: `${PREFIJO_PROBLEMA}conflicto_version`,
            title: "Conflicto de versión",
            status: 409,
            detail: `La nota cambió en el servidor: «${resumirTexto(texto)}»`,
        };
        await this.guardar({ operaciones: { poner: [{ ...op, estado: "rechazada", error } as OperacionLocal] } });
        this.emitir();
    }

    /**
     * Datos de una nota rehecha con la versión de la base (lo último del servidor); si la nota es
     * de un `nota.agregar` aún en cola, la de la vista. Nunca devuelve una `versionNota` inválida.
     */
    private datosNotaRehecha(op: OperacionLocal, datos: Partial<DatosPorTipo["nota.editar"]> | undefined, refresco: "ok" | "sin_paquete" | "red" | "api"): OperacionLocal["datos"] {
        if (op.tipo !== "nota.editar" && op.tipo !== "nota.eliminar") {
            return { ...op.datos, ...datos } as OperacionLocal["datos"];
        }
        const nota = this.notaDeOp(op);
        if (!nota) {
            throw new ErrorSync("nota_desconocida", "Esa nota ya no está en la orden: toca «Descartar».");
        }
        if (!versionNotaValida(nota.version)) {
            throw new ErrorSync(
                "nota_sin_version",
                refresco === "ok"
                    ? "No se pudo leer la versión de la nota en el servidor. Toca «Descartar» y vuelve a editarla."
                    : refresco === "api"
                      ? "El servidor no respondió bien al traer la nota. Toca «Rehacer» otra vez en un momento."
                      : "Sin conexión: no se pudo traer la nota del servidor. Conéctate y toca «Rehacer» otra vez.",
            );
        }
        const versionNota = datos?.versionNota !== undefined && versionNotaValida(datos.versionNota) ? datos.versionNota : nota.version;
        return { ...op.datos, ...datos, versionNota } as OperacionLocal["datos"];
    }

    // --- Internos: estado -----------------------------------------------------------------

    private ordenesConOps(): Set<number> {
        return new Set([...this.ops.values()].map((op) => op.ordenId));
    }

    /** Hora del teléfono sin corregir: la API la corrige con el desfase de `enviadoEn` (I2). */
    private ocurridoAhora(): string {
        return new Date(this.reloj.ahora()).toISOString();
    }

    private plantillaDelCatalogo(plantillaId: number): PlantillaFormulario {
        const plantilla = (this.meta.plantillas ?? []).find((p) => p.id === plantillaId && p.activa);
        if (!plantilla) {
            throw new ErrorSync("plantilla_desconocida", "Ese formulario ya no está en el catálogo del teléfono");
        }
        return plantilla;
    }

    /** Reglas de pausa y formularios (las mismas que la API) antes de encolar. */
    private validarFormularioYPausa(tipo: TipoOperacion, vista: OrdenVista, datos: unknown): void {
        if (vista.estado === "pausada" && TIPOS_BLOQUEADOS_EN_PAUSA.has(tipo)) {
            throw new ErrorSync("orden_pausada", "La orden está pausada: primero reanúdala");
        }
        switch (tipo) {
            case "orden.pausar": {
                if (vista.estado === "pausada") {
                    throw new ErrorSync("orden_pausada", "La orden ya está pausada");
                }
                if (!ESTADOS_PAUSABLES.has(vista.estado)) {
                    throw new ErrorSync("transicion_invalida", "Solo se pausa una orden en camino o en sitio");
                }
                const { motivo, nota } = datos as DatosPorTipo["orden.pausar"];
                if (motivo === "otro" && !nota?.trim()) {
                    throw new ErrorSync("nota_requerida", "Con «Otro motivo» la nota es obligatoria");
                }
                return;
            }
            case "nota.editar":
            case "nota.eliminar": {
                const { notaId } = datos as DatosPorTipo["nota.eliminar"];
                const nota = (vista.notas ?? []).find((n) => n.id === notaId);
                if (!nota) {
                    throw new ErrorSync("nota_desconocida", "Esa nota ya no está en la orden");
                }
                if (!versionNotaValida(nota.version)) {
                    // Orden guardada por una app anterior a 0.16: se pide al bucle que la vuelva a bajar.
                    this.reintentarAhora();
                    throw new ErrorSync(
                        "nota_sin_version",
                        "Esta nota se guardó con una versión anterior de la app. Conéctate para actualizar la orden y vuelve a intentarlo.",
                    );
                }
                if (tipo === "nota.editar" && (datos as DatosPorTipo["nota.editar"]).texto.trim() === nota.texto.trim()) {
                    throw new ErrorSync("sin_cambios", "La nota no cambió");
                }
                return;
            }
            case "orden.reanudar":
                if (vista.estado !== "pausada") {
                    throw new ErrorSync("orden_no_pausada", "La orden no está pausada");
                }
                return;
            case "orden.agregar_formulario": {
                const { plantillaId } = datos as DatosPorTipo["orden.agregar_formulario"];
                this.plantillaDelCatalogo(plantillaId);
                if ((vista.formularios ?? []).some((f) => f.plantillaId === plantillaId)) {
                    throw new ErrorSync("formulario_duplicado", "La orden ya tiene ese formulario");
                }
                return;
            }
            case "orden.quitar_formulario": {
                const { formularioId } = datos as DatosPorTipo["orden.quitar_formulario"];
                const formulario = (vista.formularios ?? []).find((f) => f.id === formularioId);
                if (!formulario) {
                    throw new ErrorSync("formulario_desconocido", "Ese formulario ya no está en la orden");
                }
                if (formulario.origen === "tipo") {
                    throw new ErrorSync("formulario_del_tipo", "El formulario del tipo de orden no se puede quitar");
                }
                if (formulario.origen !== "tecnico") {
                    throw new ErrorSync("formulario_ajeno", "Solo puedes quitar los formularios que agregaste tú");
                }
                if (formularioConRespuestas(vista, formularioId)) {
                    throw new ErrorSync("formulario_con_respuestas", "El formulario ya tiene respuestas");
                }
                return;
            }
            default:
                return;
        }
    }

    private validarAccion(tipo: TipoOperacion, ordenId: number, datos?: unknown): OrdenVista {
        const vista = this.obtenerOrden(ordenId);
        if (!vista) {
            throw new ErrorSync("orden_desconocida", "La orden no está en el teléfono");
        }
        if (vista.reasignada) {
            throw new ErrorSync("orden_reasignada", "La orden se asignó a otro técnico");
        }
        if (vista.estado === "cancelada" && !TIPOS_EVIDENCIA.has(tipo)) {
            throw new ErrorSync("orden_cancelada", "La orden fue cancelada: solo se aceptan notas y adjuntos");
        }
        if (ESTADOS_TERMINALES.has(vista.estado) && vista.estado !== "cancelada" && !TIPOS_EVIDENCIA.has(tipo)) {
            throw new ErrorSync("orden_terminada", "La orden ya está cerrada");
        }
        this.validarFormularioYPausa(tipo, vista, datos);
        return vista;
    }

    private opDecidible(id: string): OperacionLocal {
        const op = this.ops.get(id);
        if (!op) {
            throw new ErrorSync("operacion_desconocida", "La operación ya no está en la cola");
        }
        if (op.estado === "pendiente") {
            throw new ErrorSync("operacion_no_rechazada", "Solo se descarta o rehace una operación rechazada");
        }
        return op;
    }

    /** Persiste primero y, solo si se guardó, aplica a la memoria. */
    private async guardar(entrada: LoteEscritura): Promise<void> {
        const lote: LoteEscritura = this.metaSucia
            ? {
                  ...entrada,
                  meta: { desfaseMs: this.meta.desfaseMs, ultimaSincronizacion: this.meta.ultimaSincronizacion, ...entrada.meta },
              }
            : entrada;
        await this.almacen.escribir(lote);
        this.metaSucia = false;
        for (const id of lote.operaciones?.borrar ?? []) {
            this.ops.delete(id);
        }
        for (const op of lote.operaciones?.poner ?? []) {
            this.ops.set(op.id, op);
        }
        for (const id of lote.ordenes?.borrar ?? []) {
            this.ordenes.delete(id);
        }
        for (const orden of lote.ordenes?.poner ?? []) {
            this.ordenes.set(orden.id, orden);
        }
        for (const id of lote.adjuntos?.borrar ?? []) {
            this.adjuntos.delete(id);
        }
        for (const adjunto of lote.adjuntos?.poner ?? []) {
            this.adjuntos.set(adjunto.id, adjunto);
        }
        if (lote.meta) {
            this.meta = { ...this.meta, ...lote.meta };
        }
    }

    private emitir(): void {
        this.instantanea = this.calcularEstado();
        for (const oyente of this.oyentes) {
            oyente(this.instantanea);
        }
    }

    private calcularEstado(): EstadoSync {
        const ops = this.ordenadas();
        const pendientes = ops.filter((op) => op.estado === "pendiente");
        const bloqueadas = this.ordenesBloqueadas();
        const adjuntos = [...this.adjuntos.values()];
        const porSubir = adjuntos.filter((a) => a.estado !== "subido");
        const posiciones = new Map((this.meta.ruta?.ordenIds ?? []).map((id, i) => [id, i]));
        const ordenes: OrdenVista[] = [...this.ordenes.values()].map((orden) => {
            const suyas = ops.filter((op) => op.ordenId === orden.id);
            const base = suyas.filter((op) => op.estado === "pendiente").reduce(aplicarOperacion, orden.base);
            return {
                ...base,
                reasignada: orden.reasignada,
                pendientes: suyas.filter((op) => op.estado === "pendiente").length,
                rechazos: suyas.filter((op) => op.estado === "rechazada").length,
                bloqueada: bloqueadas.has(orden.id),
                esperandoAdjuntos: suyas.some((op) => op.estado === "esperando_adjuntos"),
                subidasPendientes: porSubir.filter((a) => a.ordenId === orden.id).length,
                datosClienteActualizados: this.clienteActualizado.has(orden.id),
            };
        });
        ordenes.sort(compararOrdenesDelDia(posiciones));
        const bodegaDe = (id: number) => this.ordenes.get(id)?.base.bodegaId ?? null;
        return {
            conexion: this.conexion,
            sincronizando: this.sincronizando > 0,
            pendientes: pendientes.length,
            cola: pendientes,
            rechazos: ops.filter((op) => op.estado === "rechazada"),
            esperandoAdjuntos: ops.filter((op) => op.estado === "esperando_adjuntos"),
            recepciones: ops.filter((op): op is OperacionTrasladoLocal => op.tipo === "traslado.recibir"),
            subidas: {
                pendientes: porSubir.length,
                bytesPendientes: porSubir.reduce((s, a) => s + (a.tamano - a.offset), 0),
                conError: porSubir.filter((a) => a.ultimoError !== null).length,
                rechazadas: adjuntos.filter((a) => a.estado === "rechazado").length,
            },
            adjuntos,
            ordenes,
            existencias: descontarExistencias(this.meta.existencias, pendientes, bodegaDe),
            ruta: this.meta.ruta,
            turno: this.meta.turno,
            plantillas: this.meta.plantillas ?? [],
            avisos: this.meta.avisos,
            tareas: tareasConCola(this.meta.tareas ?? [], ops, 0, this.ocurridoAhora()),
            tomarLibres: this.meta.tomarLibres ?? false,
            fecha: this.meta.fecha,
            ultimaSincronizacion: this.meta.ultimaSincronizacion,
            caducado: this.meta.fecha === null && this.meta.ultimaSincronizacion !== null,
            proximoIntento: this.proximoIntento,
            ultimoError: this.ultimoError,
            desfaseMs: this.meta.desfaseMs,
        };
    }
}

/** Un texto de nota en una línea y corto, para un aviso (nunca se registra). */
function resumirTexto(texto: string, maximo = 120): string {
    const linea = texto.replace(/\s+/g, " ").trim();
    return linea.length > maximo ? `${linea.slice(0, maximo - 1)}…` : linea;
}
