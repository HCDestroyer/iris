// @iris/sync: motor de sincronización sin conexión de la app de campo (`contratos/sync.md`).
// Núcleo sin DOM; el adaptador de IndexedDB está en `@iris/sync/dexie` y los dobles de prueba
// en `@iris/sync/pruebas`. Las formas del cable vienen de `@iris/contratos`.
export * from "./contrato";
export type { Almacen, CambiosTabla, ContenidoAlmacen, LoteEscritura } from "./almacen";
export { AlmacenMemoria } from "./almacen-memoria";
export {
    aplicarOperacion,
    bodegaDeOrden,
    descontarExistencias,
    formularioConRespuestas,
    fusionarMarca,
    itemsDeFormulario,
    normalizarMac,
    notasSinVersion,
    segundosPausada,
    valorDe,
    versionNotaValida,
    ESTADOS_PAUSABLES,
    ESTADOS_TERMINALES,
    TIPOS_BLOQUEADOS_EN_PAUSA,
    TIPOS_EVIDENCIA,
    TIPOS_SUELTOS,
} from "./aplicar";
export { CODIGO_RESULTADO_INCIERTO, CODIGO_SESION_AJENA, codigoProblema, errorSesionAjena, ErrorSync, ErrorTransporte, PREFIJO_PROBLEMA, type CodigoErrorLocal } from "./errores";
export {
    CABECERA_APP,
    CABECERA_CANAL,
    CABECERA_PENDIENTES,
    cabecerasApp,
    crearSubidorApi,
    crearTransporteApi,
    crearTransportePosicionesApi,
    crearInventarioApi,
    crearHistorialApi,
    type OrdenHistorial,
    crearLibresApi,
    type InventarioCampo,
    type LibresCampo,
    type OrdenCampoTomada,
    valorCabeceraApp,
    type IdentidadApp,
} from "./http";
export { esGrupoTarea, grupoTarea, grupoTraslado, tareaDeOperacion } from "./modelo";
export type {
    AdjuntoLocal,
    EstadoOperacionLocal,
    EstadoSubida,
    AvisoServidor,
    MetaSync,
    OperacionLocal,
    OperacionOrdenLocal,
    OperacionTareaLocal,
    OperacionTrasladoLocal,
    OrdenLocal,
    TurnoDelDia,
} from "./modelo";
export {
    CODIGO_BLOQUEADA,
    CODIGOS_ESPERA_OPERACION,
    CODIGOS_REINTENTABLES,
    CODIGOS_TERMINALES,
    compararOrdenesDelDia,
    cubreFaltante,
    DIA_MS,
    ESPERA_OPERACION_MAX_MS,
    faltantesDe,
    inicioCita,
    MotorSync,
    tareasConCola,
    type TareaVista,
    type Aviso,
    type Conexion,
    type EntradaAdjunto,
    type EntradaRecepcion,
    type ErrorVisible,
    type EstadoSync,
    type OpcionesMotor,
    type OrdenVista,
    type ResultadoRegistro,
    type ResumenSubidas,
} from "./motor";
export {
    ColaPosiciones,
    msDeRetryAfter,
    normalizarPunto,
    type AlmacenPosiciones,
    type CambiosPosiciones,
    type DescartadasLocales,
    type EstadoPosiciones,
    type OpcionesColaPosiciones,
    type PosicionLocal,
    type TransportePosiciones,
} from "./posiciones";
export { calcularEspera, ESPERA_POR_DEFECTO, relojSistema, type OpcionesEspera, type Reloj } from "./reloj";
export type { RespuestaApi, Subidor, Transporte } from "./transporte";
export { crearGeneradorUuid7, msDeUuid7, RE_UUID7, type FuenteAzar, type GeneradorUuid7 } from "./uuid7";
export {
    crearVivoCampoFetch,
    datosDelClienteCambiaron,
    RUTA_EVENTOS_CAMPO,
    TiempoRealCampo,
    type AbrirVivoCampo,
    type EstadoVivo,
    type OpcionesTiempoReal,
    type OyentesVivo,
} from "./vivo";
