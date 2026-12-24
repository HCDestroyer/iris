// @iris/ui: componentes de Iris sobre HeroUI v3 (React Aria) con la identidad Horus. Fuente TS
// (sin build): la app la transpila (`transpilePackages`). Estilos: `@iris/ui/estilos.css`.
// Las pantallas importan de aquí, nunca de `@heroui/react` directamente (docs/ui/guia.md).
export { cn, coincideBusqueda, normalizarBusqueda } from "./utilidades";
export { Aviso, type PropsAviso } from "./componentes/aviso";
export { FranjaDemo, type PropsFranjaDemo } from "./componentes/franja-demo";
export { AvatarUsuario, inicialesDe, type PropsAvatarUsuario } from "./componentes/avatar-usuario";
export { AreaTexto, CampoArea, type PropsCampoArea } from "./componentes/area-texto";
export { Autocompletar, type OpcionAutocompletar, type PropsAutocompletar } from "./componentes/autocompletar";
export {
    avisar,
    cerrarAviso,
    colaAvisos,
    ProveedorAvisosEmergentes,
    useAvisoEmergente,
    type ContenidoAvisoEmergente,
    type PropsProveedorAvisosEmergentes,
} from "./componentes/aviso-emergente";
export { ATRIBUTO_EVITAR_AVISOS, desplazamientoAvisos, type CajaAviso, type EntradaDesplazamiento } from "./componentes/avisos-sin-tapar";
export { Boton, variantesBoton, type PropsBoton, type TamanoBoton, type VarianteBoton } from "./componentes/boton";
export { Camara, type PropsCamara } from "./componentes/camara";
export { Campo, type PropsCampo, type PropsEnvolturaCampo } from "./componentes/campo";
export { CampoCodigo, CampoConIcono, type PropsCampoCodigo, type PropsCampoConIcono } from "./componentes/campo-acceso";
export { CampoBusqueda, type PropsCampoBusqueda } from "./componentes/campo-busqueda";
export { CampoSecreto, type PropsCampoSecreto } from "./componentes/campo-secreto";
export { aNumero, CampoNumero, deNumero, type PropsCampoNumero } from "./componentes/campo-numero";
export { Cargando, type PropsCargando } from "./componentes/cargando";
export { Casilla, type PropsCasilla } from "./componentes/casilla";
export {
    Dialogo,
    DialogoCerrar,
    DialogoContenido,
    DialogoDisparador,
    DialogoPie,
    type PropsDialogo,
    type PropsDialogoContenido,
    type PropsDisparador,
} from "./componentes/dialogo";
export { Desplegable, type PropsDesplegable } from "./componentes/desplegable";
export { Entrada } from "./componentes/entrada";
export {
    abrirEscaner,
    admiteLinterna,
    FORMATOS_CODIGO,
    lectorNativo,
    lectorZxing,
    HojaEscaner,
    VisorEscaner,
    type CodigoLeido,
    type DependenciasEscaner,
    type GeometriaVisor,
    type Lector,
    type PropsHojaEscaner,
    type PropsVisorEscaner,
} from "./componentes/escaner";
export { dibujarTrazos, hayFirma, MAX_SVG_FIRMA, simplificar, trazosAPng, trazosASvg, type Punto, type Trazo } from "./componentes/firma";
export {
    asignarErrores,
    BotonEnviar,
    campoDelFormulario,
    DialogoConfirmar,
    DialogoProtegido,
    PanelProtegido,
    type PropsPanelProtegido,
    ErrorFormulario,
    ProveedorCambios,
    textoFaltan,
    useCambiosSinGuardar,
    useRegistroCambios,
    type ErrorDeCampo,
    type PropsBotonEnviar,
    type PropsDialogoConfirmar,
    type PropsDialogoProtegido,
    type PropsErrorFormulario,
} from "./componentes/formulario-modal";
export {
    BarraGuardar,
    clasesAncho,
    ContenidoPagina,
    type AnchoContenido,
    type PropsContenidoPagina,
    estadoSinMarcas,
    FormularioPagina,
    liberarProteccion,
    salirDeEntradaMarcada,
    rutaInterna,
    rutaQueSale,
    SeccionFormulario,
    useProteccionSalida,
    type ClicEnlace,
    type PropsBarraGuardar,
    type PropsFormularioPagina,
    type PropsSeccionFormulario,
    type ProteccionSalida,
} from "./componentes/formulario-pagina";
export { Esqueleto } from "./componentes/esqueleto";
export { EstadoVacio, type PropsEstadoVacio } from "./componentes/estado-vacio";
export { Etiqueta } from "./componentes/etiqueta";
export { Globo, type PropsGlobo } from "./componentes/globo";
export { BarraProgreso, Medidor, type PropsBarraProgreso, type PropsMedidor, type TonoBarra } from "./componentes/barra-progreso";
export { GraficaSerie, topeRedondo, tramosSinDatos, ultimoConDato, type PropsGraficaSerie, type SerieGrafica } from "./componentes/grafica-serie";
export { GrupoBotones, type PropsGrupoBotones } from "./componentes/grupo-botones";
export { GrupoOpciones, type OpcionGrupo, type PropsGrupoOpciones } from "./componentes/grupo-opciones";
export { ContadoresFiltro, GrupoSegmentado, type OpcionSegmentada, type PropsContadoresFiltro, type PropsGrupoSegmentado } from "./componentes/grupo-segmentado";
export { Hoja, HojaCerrar, HojaContenido, HojaDisparador, type PropsHojaContenido } from "./componentes/hoja";
export { InsigniaEstado, type PropsInsigniaEstado } from "./componentes/insignia-estado";
export { Interruptor, type PropsInterruptor } from "./componentes/interruptor";
export { LienzoFirma, type PropsLienzoFirma } from "./componentes/lienzo-firma";
export { ListaEleccion, type OpcionEleccion, type PropsListaEleccion } from "./componentes/lista-eleccion";
export { ListaOpciones, type OpcionLista, type PropsListaOpciones } from "./componentes/lista-opciones";
export { idOpcion, ListaSugerencias, teclasSugerencias, type PropsListaSugerencias, type SugerenciaLista } from "./componentes/lista-sugerencias";
export { LogoIris, MarcaIris } from "./componentes/marca";
export { Migas, ProveedorRutas, type Miga, type PropsMigas, type PropsProveedorRutas } from "./componentes/migas";
export {
    MenuDesplegable,
    MenuDesplegableContenido,
    MenuDesplegableDisparador,
    MenuDesplegableElemento,
    MenuDesplegableEtiqueta,
    MenuDesplegableSeparador,
    MenuEnLinea,
    type PropsMenuEnLinea,
    type PropsMenuDesplegable,
    type PropsMenuDesplegableContenido,
    type PropsMenuDesplegableElemento,
} from "./componentes/menu-desplegable";
export { ListaRecortada, type PropsListaRecortada } from "./componentes/lista-recortada";
export { MenuArchivos, type OpcionArchivo, type PropsMenuArchivos } from "./componentes/menu-archivos";
export { PaletaBusqueda, type ElementoPaleta, type PropsPaletaBusqueda, type SeccionPaleta } from "./componentes/paleta-busqueda";
export { PanelEmergente, type PropsPanelEmergente } from "./componentes/panel-emergente";
export { PantallaCompleta, type PropsPantallaCompleta } from "./componentes/pantalla-completa";
export { PanelAyuda, ProveedorAyuda, useAyuda, type PedidoAyuda, type PropsPanelAyuda, type PropsProveedorAyuda, type PropsRenderAyuda } from "./componentes/panel-ayuda";
export { PanelLateral, type PropsPanelLateral } from "./componentes/panel-lateral";
export { Pestanas, type Pestana, type PropsPestanas } from "./componentes/pestanas";
export { SelectorArchivo, type PropsSelectorArchivo } from "./componentes/selector-archivo";
export { VistaPreviaArchivos, type ArchivoEnVista, type PropsVistaPreviaArchivos } from "./componentes/vista-previa-archivos";
export {
    ALTO_MAX_FOTO,
    AlbumFotos,
    ANCHO_MAX_FOTO,
    ANCHO_MIN_FOTO,
    CELDAS_ALBUM,
    FotoMensaje,
    medidasFoto,
    PROPORCION_POR_DEFECTO,
    type EstadoFoto,
    type FotoDeAlbum,
    type MedidasFoto,
    type PropsAlbumFotos,
    type PropsFotoMensaje,
} from "./componentes/fotos";
export { VisorFotos, type FotoEnVisor, type PropsVisorFotos } from "./componentes/visor-fotos";
export { ControlesLlamada, ControlLlamada, TecladoTelefono, type PropsControlLlamada, type PropsTecladoTelefono } from "./componentes/teclado-telefono";
export { CampoSelector, leerOpciones, Selector, type OpcionSelector, type PropsCampoSelector, type PropsSelector } from "./componentes/selector";
export {
    aFecha,
    aHora,
    CampoFecha,
    CampoHora,
    deHora,
    hoyEnGuatemala,
    SelectorFecha,
    SelectorRangoFechas,
    ZONA_GUATEMALA,
    type PropsCampoFecha,
    type PropsCampoHora,
    type PropsSelectorFecha,
    type PropsSelectorRangoFechas,
    type RangoFechas,
} from "./componentes/selector-fecha";
export { Tabla, TablaCelda, TablaCuerpo, TablaEncabezado, TablaFila, TablaTitulo } from "./componentes/tabla";
export {
    RELLENO_TARJETA,
    SANGRAR_AL_BORDE,
    Tarjeta,
    TarjetaContenido,
    TarjetaDescripcion,
    TarjetaEncabezado,
    TarjetaPie,
    TarjetaTitulo,
} from "./componentes/tarjeta";
export { estadoHeroui, iconoPorTono, type Tono } from "./componentes/tonos";
// Rediseño (nov. 2026): marco del panel, listas, fichas y piezas nuevas.
export { AccionFija, type PropsAccionFija } from "./componentes/accion-fija";
export { BotonManual, BotonManualPantalla, esClaveManual, PATRON_CLAVE_MANUAL, ProveedorManual, rutaManual, useClaveManual, type PropsBotonManual } from "./componentes/boton-manual";
export { CampoMoneda, type PropsCampoMoneda } from "./componentes/campo-moneda";
export {
    BotonBuscar,
    BotonFlotante,
    CapsulaEncabezado,
    CLASE_EN_CAPSULA,
    CLASE_ISLA_ENCABEZADO,
    EncabezadoPanel,
    IndicadorEstado,
    useEnCapsula,
    type PropsBotonBuscar,
    type PropsBotonFlotante,
    type PropsCapsulaEncabezado,
    type PropsEncabezadoPanel,
    type PropsIndicadorEstado,
    type TonoIndicador,
} from "./componentes/encabezado-panel";
export { FranjaFicha, type ContadorFicha, type PropsFranjaFicha } from "./componentes/franja-ficha";
export { HojaFija, type PropsHojaFija } from "./componentes/hoja-fija";
export { FilaLista, ListaFilas, type PropsFilaLista, type PropsListaFilas, type TonoIconoFila } from "./componentes/lista-filas";
export { gruposMenuAcciones, MenuAcciones, type AccionMenu, type PropsMenuAcciones } from "./componentes/menu-acciones";
export { AvatarCuenta, CajonPerfil, MenuCuenta, type OpcionCuenta, type PropsCajonPerfil, type PropsMenuCuenta } from "./componentes/menu-cuenta";
export { FilaCuentaMenu, MenuCompleto, type PropsFilaCuentaMenu, type PropsMenuCompleto } from "./componentes/menu-completo";
export {
    MenuIsla,
    textoContadorIsla,
    type EntradaIsla,
    type GrupoIsla,
    type PropsMenuIsla,
    type TonoContadorIsla,
} from "./componentes/menu-isla";
export { PestanasSegmentadas, type PestanaSegmentada, type PropsPestanasSegmentadas, type TonoContador } from "./componentes/pestanas-segmentadas";
export { VistaRapida, type PropsVistaRapida } from "./componentes/vista-rapida";
// Fase 1 del kit (dic. 2026, reglas de Argos): pasos, secuencias, confirmaciones por nivel y ajustes.
export { BloqueAjustes, type PropsBloqueAjustes } from "./componentes/bloque-ajustes";
export {
    filtrarListaAjustes,
    ListaAjustes,
    MarcoAjustes,
    PantallaAjustes,
    type EntradaListaAjustes,
    type GrupoListaAjustes,
    type PropsListaAjustes,
    type PropsMarcoAjustes,
    type PropsPantallaAjustes,
} from "./componentes/marco-ajustes";
export { PanelIndicador, type PropsPanelIndicador, type TonoIndicadorPanel } from "./componentes/panel-indicador";
export {
    AccionMotivoModal,
    claveTrasErrorPorOmision,
    coincideEscribir,
    ConfirmacionModal,
    errorPorOmision,
    ProveedorConfirmaciones,
    ResumenPares,
    TEXTO_ERROR_GENERICO,
    type AjustesConfirmaciones,
    type ErrorConfirmacion,
    type ParResumen,
    type PropsAccionMotivoModal,
    type PropsConfirmacionModal,
    type PropsResumenPares,
} from "./componentes/confirmacion";
export { claveIdempotencia } from "./idempotencia";
export {
    BarraNavegacion,
    BotonBarra,
    DestinoBarra,
    LUGAR_PUNTO_BARRA,
    VARIABLE_BARRA_NAVEGACION,
    type PropsBarraNavegacion,
    type PropsBotonBarra,
    type PropsDestinoBarra,
} from "./componentes/barra-navegacion";
export {
    BotonIsla,
    DURACION_DESCARTADO_MS,
    DURACION_GUARDADO_DESHACER_MS,
    DURACION_GUARDADO_MS,
    porcentajeProceso,
    ProveedorIslaDinamica,
    textoCambios,
    textoSeleccion,
    useAntesDeSalir,
    useCambiosPendientes,
    useHayIslaDinamica,
    useHaySinGuardar,
    useIslaDinamica,
    useProcesoIsla,
    useSeleccionIsla,
    VARIABLE_ISLA_DINAMICA,
    vistaIsla,
    type CambiosIsla,
    type ConfirmacionBotonIsla,
    type GuardadoIsla,
    type ProcesoIsla,
    type PropsBotonIsla,
    type PropsBotonIslaPeligro,
    type SeleccionIsla,
    type VistaIsla,
} from "./componentes/isla-dinamica";
export { aplicarValores, avisosSinRestaurar, leerValores } from "./componentes/valores-formulario";
export { CADUCIDAD_RESTAURACION_MS, crearAlmacenRestauracion, type AlmacenRestauracion } from "./componentes/restauracion-isla";
export { altoConIsla, ANCHO_ESCRITORIO, EVENTO_ISLA, PanelBarraAccion, VARIABLE_BARRA_ACCION, type PropsPanelBarraAccion } from "./componentes/panel-barra-accion";
export { estadosPasos, Pasos, ResumenPaso, textoResumen, type EstadoPaso, type PasoAsistente, type PropsPasos, type PropsResumenPaso } from "./componentes/pasos";
export {
    ASPECTO_VERIFICACION,
    calcularAvance,
    ListaVerificacion,
    SecuenciaAvance,
    type Avance,
    type EstadoVerificacion,
    type PropsListaVerificacion,
    type PropsSecuenciaAvance,
    type SeccionVerificacion,
} from "./componentes/secuencia-avance";
