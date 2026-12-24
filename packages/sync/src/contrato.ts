// Formas del cable de la app de campo, tomadas de `@iris/contratos` (OpenAPI generado de la API).
// Nada aquí declara a mano una forma que viaje: solo alias y derivados (`datos` de cada
// operación = el cuerpo de la acción del panel sin `version`, ver `apps/api/internal/campo`).
import type { Schema } from "@iris/contratos";

export type Problema = Schema<"Problema">;
export type ErrorCampo = Schema<"ErrorCampo">;

export type OrdenCampo = Schema<"OrdenCampo">;
export type ItemChecklist = Schema<"ItemChecklist">;
export type NotaOrden = Schema<"NotaOrden">;
export type MaterialOrden = Schema<"MaterialOrden">;
export type EquipoOrden = Schema<"EquipoOrden">;
export type FirmaOrden = Schema<"FirmaOrden">;
export type AdjuntoOrden = Schema<"AdjuntoOrden">;
export type Comodato = Schema<"Comodato">;
export type EquipoComodato = Schema<"EquipoComodato">;
export type ClienteCampo = Schema<"ClienteCampo">;
export type ServicioCampo = Schema<"ServicioCampo">;

export type Paquete = Schema<"Paquete">;
export type Existencias = Schema<"Existencias">;
export type ExistenciasBodega = Schema<"ExistenciasBodega">;
export type Existencia = Schema<"Existencia">;
export type RutaCampo = Schema<"RutaCampo">;
export type Cambios = Schema<"Cambios">;
/** Turno del técnico ese día según la agenda, sin las ausencias (`Paquete.turno`, I2). */
export type TurnoCampo = Schema<"TurnoCampo">;
export type TramoCampo = Schema<"TramoCampo">;
/**
 * `GET /campo/cambios` aún no trae el turno; si la API lo agrega con la misma forma del paquete,
 * el motor lo toma sin cambios (hasta entonces solo cuenta el del paquete).
 */
export type CambiosConTurno = Cambios & { turno?: TurnoCampo };
export type CitaOrden = Schema<"CitaOrden">;
/** Formularios y pausa (I2, PR #29). */
export type PlantillaFormulario = Schema<"PlantillaFormulario">;
export type ItemPlantilla = Schema<"ItemPlantilla">;
export type FormularioOrden = Schema<"FormularioOrden">;
export type PausaOrden = Schema<"PausaOrden">;
export type MotivoPausa = Schema<"EntradaPausar">["motivo"];
/** Aviso de una operación aplicada (`version_anterior`, `pausa_ajustada`…). */
export type AvisoResultado = NonNullable<Schema<"ResultadoOperacion">["aviso"]>;

/** Ubicación en vivo del técnico (`POST /campo/posiciones`, I2). */
export type EntradaPosiciones = Schema<"EntradaPosiciones">;
export type PuntoPosicion = Schema<"PuntoPosicion">;
export type RespuestaPosiciones = Schema<"RespuestaPosiciones">;
export type CambioOrden = Schema<"CambioOrden">;

export type EntradaLote = Schema<"EntradaLote">;
export type OperacionLote = Schema<"OperacionLote">;
export type RespuestaLote = Schema<"RespuestaLote">;
export type ResultadoOperacion = Schema<"ResultadoOperacion">;
export type OrdenVersion = Schema<"EstadoOrden">;

/** Alta de un adjunto (`POST /adjuntos`, I1) y su respuesta. */
export type EntradaRegistrarAdjunto = Schema<"EntradaRegistrar">;
export type Adjunto = Schema<"Adjunto">;

export type EstadoOrden = OrdenCampo["estado"];
export type TipoOrden = OrdenCampo["tipo"];
/** Todos los tipos del lote, también los que no son de una orden (`traslado.recibir`). */
export type TipoOperacionLote = OperacionLote["tipo"];
/** Operaciones de una orden: llevan `ordenId` y `versionBase` (el motor las agrupa por orden). */
export type TipoOperacion = Exclude<TipoOperacionLote, typeof TIPO_RECIBIR_TRASLADO | TipoOperacionTarea>;
export type TipoAdjunto = Adjunto["tipo"];
export type TipoItem = ItemChecklist["tipo"];
export type MotivoFalla = Schema<"EntradaFallarOrden">["motivoFalla"];
export type CondicionEquipo = NonNullable<EquipoOrden["condicion"]>;

export const ESTADOS_ORDEN = [
    "pendiente",
    "programada",
    "en_camino",
    "en_sitio",
    "pausada",
    "cerrada",
    "fallida",
    "cancelada",
] as const satisfies readonly EstadoOrden[];

export const TIPOS_OPERACION = [
    "orden.iniciar_camino",
    "orden.llegar",
    "checklist.marcar",
    "nota.agregar",
    "nota.editar",
    "nota.eliminar",
    "material.usar",
    "equipo.instalar",
    "equipo.retirar",
    "firma.capturar",
    "adjunto.registrar",
    "orden.cerrar",
    "orden.fallar",
    "orden.pausar",
    "orden.reanudar",
    "orden.agregar_formulario",
    "orden.quitar_formulario",
    "equipo.cambiar",
    "equipo.no_recuperado",
    "llamada.directa",
] as const satisfies readonly TipoOperacion[];

/** Qué número de la orden llamó el técnico (`llamada.directa`); el servidor pone el número. */
export const TELEFONOS_ORDEN = ["contacto", "movil", "principal"] as const;
export type TelefonoOrden = (typeof TELEFONOS_ORDEN)[number];

export const MOTIVOS_PAUSA = ["esperando_material", "cliente_ausente", "clima", "acceso", "otro"] as const satisfies readonly MotivoPausa[];

export const MOTIVOS_FALLA = [
    "cliente_ausente",
    "sin_acceso",
    "sin_cobertura",
    "falta_material",
    "equipo_defectuoso",
    "clima",
    "cliente_rechaza",
    "otro",
] as const satisfies readonly MotivoFalla[];

/** Valor de una marca del checklist: si_no → boolean, texto → string, número y medición → number, foto → uuid. */
export type ValorChecklist = boolean | number | string;

type SinVersion<T> = Omit<T, "version">;

/** `datos` de cada operación: el cuerpo de la acción del panel, sin `version` (I2). */
export interface DatosPorTipo {
    "orden.iniciar_camino": SinVersion<Schema<"EntradaPosicion">>;
    "orden.llegar": SinVersion<Schema<"EntradaPosicion">>;
    "checklist.marcar": SinVersion<Schema<"EntradaMarcarChecklist">> & { valor: ValorChecklist | null };
    "nota.agregar": SinVersion<Schema<"EntradaAgregarNota">>;
    /** `versionNota`: la de la nota que ve el teléfono (con lo pendiente aplicado); 409 si cambió. */
    "nota.editar": Schema<"EntradaEditarNotaCampo">;
    "nota.eliminar": Schema<"EntradaEliminarNotaCampo">;
    /** Siempre de la bodega de la orden: el lote rechaza `bodegaId`. */
    "material.usar": Omit<Schema<"EntradaUsarMaterial">, "version" | "bodegaId">;
    "equipo.instalar": SinVersion<Schema<"EntradaEquipo">>;
    "equipo.retirar": SinVersion<Schema<"EntradaEquipo">>;
    "firma.capturar": SinVersion<Schema<"EntradaCapturarFirma">>;
    "adjunto.registrar": SinVersion<Schema<"EntradaRegistrarAdjunto">>;
    "orden.cerrar": SinVersion<Schema<"EntradaCerrarOrden">>;
    "orden.fallar": SinVersion<Schema<"EntradaFallarOrden">>;
    "orden.pausar": SinVersion<Schema<"EntradaPausar">>;
    "orden.reanudar": SinVersion<Schema<"EntradaReanudar">>;
    "orden.agregar_formulario": Schema<"EntradaAgregarFormularioCampo">;
    "orden.quitar_formulario": Schema<"EntradaQuitarFormularioCampo">;
    /** Cambio de equipo (contrato con Argos 0.12.0 §3.10, B27): sale una unidad y entra otra. */
    "equipo.cambiar": SinVersion<Schema<"EntradaCambiarEquipo">>;
    /** Intento de recuperación en un retiro (0.12.0 §3.10): foto si se negó o se perdió, ubicación en sitio. */
    "equipo.no_recuperado": SinVersion<Schema<"EntradaNoRecuperado">>;
    /**
     * «Llamar desde mi celular» (E4c): el teléfono ya abrió `tel:`; la operación la anota en la orden
     * con la hora real (`ocurridoEn`). No cambia la orden. `datos` de `DatosLlamadaDirectaLote` en la API.
     */
    "llamada.directa": { telefono?: TelefonoOrden };
    // Paso «Confirmar titular y plan» (contrato argosisp.md 0.10.0 §3.4; `contratos/sync.md` §3b). Las
    // fotos del documento van solo en la cola local, cifradas, hasta que la operación queda aplicada.
    "orden.registrar_identidad": Schema<"EntradaRegistrarIdentidad">;
    "orden.cambiar_titular": Schema<"EntradaCambiarTitular">;
    "orden.completar_datos": Schema<"EntradaCompletarDatos">;
    "orden.cambiar_plan": Schema<"EntradaCambiarPlan">;
    // «Activar servicio» (contrato argosisp.md 0.9.0 §12.2; `contratos/sync.md` §2). La clave Wi-Fi
    // va solo en la cola local, cifrada, hasta que la operación queda aplicada o duplicada.
    "orden.activar_servicio": Schema<"EntradaActivarServicio">;
    /**
     * La firma del contrato regenerado a nombre del titular final (B20), en sitio: el contrato viene en
     * `GET /ordenes/{id}/titular` (`contratoPorFirmar`). La firma cubre la subida de precio.
     */
    "orden.firmar_contrato": Schema<"EntradaFirmarContrato">;
    // Claves de los equipos del cliente (contrato argosisp.md 0.16.0 §14; `contratos/sync.md` §2). La
    // clave va solo en la cola local, cifrada, hasta que la operación queda aplicada o duplicada.
    "equipo.anotar_clave": Schema<"EntradaAnotarClaveEquipo">;
    "orden.omitir_claves": Schema<"EntradaOmitirClaves">;
    // TV en la orden de instalación (contrato argosisp.md 0.17.0 §12.2, B38). La contraseña de TV va
    // solo en la cola local, cifrada, hasta que la operación queda aplicada o duplicada.
    "orden.anotar_tv": Schema<"EntradaAnotarTV">;
    "orden.reintentar_tv": Schema<"EntradaReintentarTV">;
    /**
     * Cambio de tipo de servicio (contrato argosisp.md 0.15.1 §13.4, B36): el técnico elige, sin señal,
     * el router de un cambio que agrega internet o IPTV (de `cambioTipo.routers` del paquete).
     */
    "orden.fijar_router_cambio": SinVersion<Schema<"EntradaFijarRouterCambio">>;
}

/** Una operación tal como viaja en `POST /sync/lote` (`OperacionLote` con `datos` tipados). */
export type OperacionCable = {
    [T in TipoOperacion]: Omit<OperacionLote, "tipo" | "datos" | "versionBase" | "ocurridoEn" | "ordenId"> & {
        tipo: T;
        ordenId: number;
        versionBase: number;
        ocurridoEn: string;
        datos: DatosPorTipo[T];
    };
}[TipoOperacion];

// Recepción de órdenes de traslado (contrato Iris ↔ ArgosISP 0.5.0 §3.3; `contratos/sync.md` §2 y §3).
// No es de una orden: sin `ordenId` ni `versionBase`; el servidor la agrupa por traslado.

/** Tipo de la operación que recibe una orden de traslado de Argos con firma. */
export const TIPO_RECIBIR_TRASLADO = "traslado.recibir" as const satisfies TipoOperacionLote;
/** `datos` de `traslado.recibir`: traslado, firma (adjunto PNG de la entidad «traslado»), hora y faltantes. */
export type EntradaRecibirTraslado = Schema<"EntradaRecibirTraslado">;
export type LineaRecepcion = Schema<"LineaRecepcion">;
/** Cómo va una recepción (`ResultadoOperacion.recepcion` y `Cambios.recepciones`). */
export type EstadoRecepcion = Schema<"EstadoRecepcion">;

/** Orden de traslado de Argos hacia la bodega del técnico (`GET /campo/inventario/traslados`). */
export type Traslado = Schema<"Traslado">;
export type LineaTraslado = Schema<"LineaTraslado">;
/** Bodega del técnico en Argos con existencias, unidades y kardex (`GET /campo/inventario/mi-bodega`). */
export type MiBodega = Schema<"MiBodegaRespuesta">;

/** `traslado.recibir` tal como viaja en `POST /sync/lote`. */
export type OperacionTrasladoCable = Omit<OperacionLote, "tipo" | "datos" | "versionBase" | "ocurridoEn" | "ordenId"> & {
    tipo: typeof TIPO_RECIBIR_TRASLADO;
    ocurridoEn: string;
    datos: EntradaRecibirTraslado;
};

/** Arma la operación `traslado.recibir` (id = UUID v7 del teléfono; idempotente por él). */
export function operacionRecibirTraslado(id: string, datos: EntradaRecibirTraslado, ocurridoEn: string): OperacionTrasladoCable {
    return { id, tipo: TIPO_RECIBIR_TRASLADO, ocurridoEn, datos };
}

// Tareas propias del técnico (agenda, I2; `contratos/sync.md` §2 y §3). No son de una orden: sin
// `ordenId` ni `versionBase`; el servidor las agrupa por tarea. En `tarea.crear` el id de la
// operación es el id de la tarea.

/** Tipos de las operaciones de tareas propias. */
export const TIPOS_TAREA = ["tarea.crear", "tarea.completar", "tarea.anular"] as const satisfies readonly TipoOperacionLote[];
export type TipoOperacionTarea = (typeof TIPOS_TAREA)[number];
/** Tarea propia del técnico (`Paquete.tareas`, `Cambios.tareas`). */
export type Tarea = Schema<"Tarea">;
/** Tarea en la lista de agenda del panel. */
export type TareaAgenda = Schema<"TareaAgenda">;
/** Respuesta de crear, completar o anular (`ResultadoOperacion.tarea`). */
export type RespuestaTarea = Schema<"RespuestaTarea">;
/** `datos` de `tarea.crear`: el cuerpo de `POST /agenda/tareas` sin `id` (el de la operación) ni `tecnicoId` (uno mismo). */
export type DatosTarea = Omit<Schema<"EntradaCrearTarea">, "id" | "tecnicoId">;
/**
 * `datos` de cada operación de tarea. `tarea.completar` y `tarea.anular` llevan la tarea por su
 * id (la acción del panel la lleva en la ruta) y, al anular, el motivo de `EntradaAnularTarea`.
 */
export interface DatosPorTipoTarea {
    "tarea.crear": DatosTarea;
    "tarea.completar": { tareaId: string };
    "tarea.anular": { tareaId: string } & Pick<Schema<"EntradaAnularTarea">, "motivo">;
}

/** Una operación de tarea tal como viaja en `POST /sync/lote`. */
export type OperacionTareaCable = {
    [T in TipoOperacionTarea]: Omit<OperacionLote, "tipo" | "datos" | "versionBase" | "ocurridoEn" | "ordenId"> & {
        tipo: T;
        ocurridoEn: string;
        datos: DatosPorTipoTarea[T];
    };
}[TipoOperacionTarea];

export function esOperacionTarea(tipo: string): tipo is TipoOperacionTarea {
    return (TIPOS_TAREA as readonly string[]).includes(tipo);
}

/** Órdenes libres que el técnico puede tomar (`GET /campo/ordenes-libres`) y su página. */
export type OrdenLibre = Schema<"OrdenLibre">;
export type OrdenesLibres = Schema<"OrdenesLibres">;
