package nucleo

import (
	"slices"
	"strings"

	"github.com/danielgtaylor/huma/v2"
)

// Permiso es el nombre de una acción del ACL (`modulo.verbo`), CLAUDE.md §8.
//
// Este archivo es el ÚNICO catálogo: `iris migrar` lo sincroniza con nucleo.permisos y arma
// los roles base, y el OpenAPI lo publica como el enum del esquema `Permiso`. Un caso de uso
// que exige un permiso que no está aquí no arranca (auditoria.Nuevo entra en pánico).
//
// Para agregar permisos (I2: tickets.*, ordenes.*…): una constante, una línea en Catalogo y,
// si corresponde, en RolesBase; luego `make openapi`.
type Permiso string

const (
	PermUsuariosVer        Permiso = "usuarios.ver"
	PermUsuariosCrear      Permiso = "usuarios.crear"
	PermUsuariosEditar     Permiso = "usuarios.editar"
	PermUsuariosDesactivar Permiso = "usuarios.desactivar"
	PermRolesVer           Permiso = "roles.ver"
	PermPermisosVer        Permiso = "permisos.ver"
	PermTokensVer          Permiso = "tokens.ver"
	PermTokensCrear        Permiso = "tokens.crear"
	PermTokensRevocar      Permiso = "tokens.revocar" //nolint:gosec // nombre de permiso, no una credencial
	// PermTokensEliminar: borrado lógico de un token revocado o vencido (POST /tokens/{id}/eliminar).
	PermTokensEliminar Permiso = "tokens.eliminar"

	// Roles propios (los base no se editan ni se desactivan) y su asignación con alcance.
	PermRolesCrear             Permiso = "roles.crear"
	PermRolesEditar            Permiso = "roles.editar"
	PermRolesActivar           Permiso = "roles.activar"
	PermRolesDesactivar        Permiso = "roles.desactivar"
	PermUsuariosAsignarRol     Permiso = "usuarios.asignar_rol"
	PermUsuariosQuitarRol      Permiso = "usuarios.quitar_rol"
	PermAccesosVer             Permiso = "accesos.ver"
	PermUsuariosCerrarSesiones Permiso = "usuarios.cerrar_sesiones"

	// Soporte (I2): una acción explícita por permiso, POST /tickets/{id}/<acción>.
	PermTicketsVer           Permiso = "tickets.ver"
	PermTicketsCrear         Permiso = "tickets.crear"
	PermTicketsAsignar       Permiso = "tickets.asignar"
	PermTicketsResponder     Permiso = "tickets.responder"
	PermTicketsNotaInterna   Permiso = "tickets.nota_interna"
	PermTicketsEscalar       Permiso = "tickets.escalar"
	PermTicketsPonerEnEspera Permiso = "tickets.poner_en_espera"
	PermTicketsReanudar      Permiso = "tickets.reanudar"
	PermTicketsResolver      Permiso = "tickets.resolver"
	PermTicketsReabrir       Permiso = "tickets.reabrir"
	PermTicketsCerrar        Permiso = "tickets.cerrar"
	PermTicketsFusionar      Permiso = "tickets.fusionar"
	// PermTicketsConfigurarCaidas: umbrales de caídas repetidas y de posible falla general de la
	// empresa (contrato con Argos 0.13.0 §3.11, B29). Admin y supervisión.
	PermTicketsConfigurarCaidas Permiso = "tickets.configurar_caidas"
	PermTicketsVerNotas         Permiso = "tickets.ver_notas"
	// PermTicketsListarTodos: un token (de integración o de API) lista tickets sin filtro de
	// cliente. Sin él, GET /tickets por token exige clienteId (422 filtro_cliente_requerido).
	// No cambia nada para las personas del panel. Un token nunca supera los permisos de su
	// dueño: solo puede llevarlo el token de un admin (todos) o de un usuario con un rol a
	// medida que lo incluya; ningún otro rol base lo trae.
	PermTicketsListarTodos Permiso = "tickets.listar_todos"

	// Buzones de correo (I2): entrada de tickets por IMAP y respuesta por SMTP.
	PermBuzonesActivar    Permiso = "buzones.activar"
	PermBuzonesCrear      Permiso = "buzones.crear"
	PermBuzonesDesactivar Permiso = "buzones.desactivar"
	PermBuzonesEditar     Permiso = "buzones.editar"
	PermBuzonesVer        Permiso = "buzones.ver"

	// Órdenes de trabajo (I2): una acción explícita por permiso, POST /ordenes/{id}/<acción>.
	// ordenes.ver_propias: solo las órdenes asignadas al actor (técnico); ordenes.registrar:
	// checklist, notas, materiales, equipos, firma y adjuntos de la orden.
	// ordenes.aplicar_datos_argos / ordenes.descartar_datos_argos: atender «Dato de Argos cambió».
	PermOrdenesAplicarDatosArgos   Permiso = "ordenes.aplicar_datos_argos"
	PermOrdenesDescartarDatosArgos Permiso = "ordenes.descartar_datos_argos"
	PermOrdenesAsignar             Permiso = "ordenes.asignar"
	PermOrdenesAsignarForm         Permiso = "ordenes.asignar_formulario"
	PermOrdenesCancelar            Permiso = "ordenes.cancelar"
	PermOrdenesCerrar              Permiso = "ordenes.cerrar"
	PermOrdenesCrear               Permiso = "ordenes.crear"
	// PermOrdenesCrearCambioTipo: pedir el cambio de tipo de un servicio (orden cambio_tipo, contrato
	// argosisp.md 0.15.1 §13.4, B36) y ver el precio del plan destino. Supervisor y admin; nunca el
	// asistente de IA.
	PermOrdenesCrearCambioTipo Permiso = "ordenes.crear_cambio_tipo"
	PermOrdenesFallar          Permiso = "ordenes.fallar"
	PermOrdenesIniciarCamino   Permiso = "ordenes.iniciar_camino"
	PermOrdenesLlegar          Permiso = "ordenes.llegar"
	PermOrdenesPausar          Permiso = "ordenes.pausar"
	PermOrdenesProgramar       Permiso = "ordenes.programar"
	PermOrdenesReabrir         Permiso = "ordenes.reabrir"
	PermOrdenesReanudar        Permiso = "ordenes.reanudar"
	PermOrdenesRegistrar       Permiso = "ordenes.registrar"
	// ordenes.tomar: el técnico toma para sí una orden libre de su zona o cuadrilla, si la
	// empresa lo permite (ajuste tecnicos_toman_libres de campo).
	PermOrdenesTomar       Permiso = "ordenes.tomar"
	PermOrdenesReprogramar Permiso = "ordenes.reprogramar"
	PermOrdenesVer         Permiso = "ordenes.ver"
	PermOrdenesVerPropias  Permiso = "ordenes.ver_propias"
	// PermOrdenesListarTodos: un token (de integración o de API) con ordenes.ver lista órdenes
	// sin filtro de cliente. Sin él, GET /ordenes por token exige clienteId (422
	// filtro_cliente_requerido). Como tickets.listar_todos: solo lo puede llevar el token de un
	// admin (todos) o de un usuario con un rol a medida que lo incluya.
	PermOrdenesListarTodos Permiso = "ordenes.listar_todos"

	// Paso «Confirmar titular y plan» de la orden de instalación (contrato argosisp.md 0.10.0 §3.4,
	// B18). Solo el técnico, en sus órdenes en curso (asignadas a él y en sitio): no hay acciones
	// del paso desde el panel (despacho no los tiene).
	// ordenes.cambiar_titular: registrar la identidad del titular (A41) o cambiarlo (A39);
	// ordenes.completar_datos: lo que falte del titular y del lugar (A43); ordenes.cambiar_plan: el
	// plan antes de activar (A40); ordenes.validar_identidad: un supervisor deja activar sin la
	// identidad registrada (o la manda revisada desde el panel): nunca cambia el titular.
	PermOrdenesCambiarTitular   Permiso = "ordenes.cambiar_titular"
	PermOrdenesCompletarDatos   Permiso = "ordenes.completar_datos"
	PermOrdenesCambiarPlan      Permiso = "ordenes.cambiar_plan"
	PermOrdenesValidarIdentidad Permiso = "ordenes.validar_identidad"

	// Equipos del cliente y activación desde la orden (contrato argosisp.md 0.9.0 §12, B12, B15 y
	// B16). ordenes.activar_servicio: pedir a Argos que aprovisione y active (el técnico solo en sus
	// órdenes en curso; con la orden cerrada, solo un agente); ordenes.cerrar_sin_activacion: un
	// supervisor cierra con motivo una instalación sin la activación lista (modo «exigir lista»);
	// servicios.ver_equipo y servicios.cambiar_wifi: el estado del equipo y el cambio de Wi-Fi desde
	// la orden o el ticket (también asignables al rol del asistente, B14); ordenes.reenviar_bienvenida:
	// reenviar la bienvenida del servicio; ordenes.registrar_cobro: registrar el cobro de la
	// instalación (factura única en Argos) y ordenes.cobro_editar_monto: cambiar su precio, con motivo.
	PermOrdenesActivarServicio Permiso = "ordenes.activar_servicio"
	// Claves de los equipos del cliente (contrato argosisp.md 0.16.0 §14): el técnico las anota al cerrar
	// (ordenes.anotar_clave_equipo, también saltar el paso con motivo) y un supervisor reenvía con
	// `reemplaza` la que Argos rechazó por tener otro aparato en el rol (ordenes.reemplazar_clave_equipo).
	PermOrdenesAnotarClaveEquipo Permiso = "ordenes.anotar_clave_equipo"
	// TV en la orden de instalación (contrato argosisp.md 0.17.0 §12.2, B38): el técnico escribe el
	// usuario y la contraseña de TV (ordenes.anotar_tv) y reintenta solo el paso Nodo
	// (ordenes.reintentar_tv; el técnico con la orden abierta, un agente también con la orden cerrada).
	PermOrdenesAnotarTV              Permiso = "ordenes.anotar_tv"
	PermOrdenesReintentarTV          Permiso = "ordenes.reintentar_tv"
	PermOrdenesReemplazarClaveEquipo Permiso = "ordenes.reemplazar_clave_equipo"
	PermOrdenesCerrarSinActivacion   Permiso = "ordenes.cerrar_sin_activacion"
	PermServiciosVerEquipo           Permiso = "servicios.ver_equipo"
	PermServiciosCambiarWifi         Permiso = "servicios.cambiar_wifi"
	PermOrdenesReenviarBienvenida    Permiso = "ordenes.reenviar_bienvenida"
	PermOrdenesRegistrarCobro        Permiso = "ordenes.registrar_cobro"
	PermOrdenesCobroEditarMonto      Permiso = "ordenes.cobro_editar_monto"
	// integraciones.confirmar_cuenta_bancaria: un admin confirma una cuenta recién cambiada en Argos
	// para que entre en la bienvenida antes de las 24 h (§12.5). Solo admin (todos los permisos).
	PermIntegracionesConfirmarCuentaBancaria Permiso = "integraciones.confirmar_cuenta_bancaria"
	// integraciones.confirmar_cobro: un supervisor dice si existe en Argos la factura de un cargo «por
	// confirmar» (422 capacidad_no_disponible tras un envío sin respuesta, 0.14.3 §3).
	PermIntegracionesConfirmarCobro Permiso = "integraciones.confirmar_cobro"

	// Ticket y orden de la mano (I2). tickets.crear_orden: crear la orden de trabajo del ticket y
	// asignarla (y programarla) en un paso; exige además ordenes.crear, ordenes.asignar y, con
	// fecha, ordenes.programar. ordenes.igualar_asignacion: copiar la asignación del ticket a su
	// orden o al revés; exige además ordenes.asignar o tickets.asignar (el lado que cambia).
	PermTicketsCrearOrden        Permiso = "tickets.crear_orden"
	PermOrdenesIgualarAsignacion Permiso = "ordenes.igualar_asignacion"

	// Plantillas de formularios (I2): catálogo administrable con versiones (ver lo usan despacho
	// y el técnico; el resto, admin y supervisor).
	PermPlantillasVer        Permiso = "plantillas.ver"
	PermPlantillasCrear      Permiso = "plantillas.crear"
	PermPlantillasEditar     Permiso = "plantillas.editar"
	PermPlantillasActivar    Permiso = "plantillas.activar"
	PermPlantillasDesactivar Permiso = "plantillas.desactivar"

	// App de campo (I2): paquete del día, cambios y lote de sincronización (contratos/sync.md);
	// posiciones en vivo (el técnico las envía; despacho ve la última de cada técnico).
	PermCampoSincronizar         Permiso = "campo.sincronizar"
	PermCampoRegistrarPosiciones Permiso = "campo.registrar_posiciones"
	PermCampoVerPosiciones       Permiso = "campo.ver_posiciones"
	// campo.ver_actividad: última conexión, sincronización, versión de la app y pendientes de cada
	// técnico (Administración → Actividad de la app).
	PermCampoVerActividad Permiso = "campo.ver_actividad"
	// campo.configurar: ajustes de la app de campo de la empresa (p. ej. que los técnicos tomen
	// órdenes libres).
	PermCampoConfigurar Permiso = "campo.configurar"
	// Inventario del técnico (contrato Iris ↔ ArgosISP 0.5.0 §3.3; I1): su propia bodega en Argos
	// (por su vínculo) y recibir órdenes de traslado con firma desde la app de campo.
	PermCampoVerBodega       Permiso = "campo.ver_bodega"
	PermCampoRecibirTraslado Permiso = "campo.recibir_traslado"

	// Agenda (I2): catálogos (zonas, cuadrillas, técnicos con turnos, ausencias y capacidad) y
	// calendario de citas. Una acción explícita por permiso.
	PermAgendaVer                 Permiso = "agenda.ver"
	PermAgendaCrearZona           Permiso = "agenda.crear_zona"
	PermAgendaEditarZona          Permiso = "agenda.editar_zona"
	PermAgendaActivarZona         Permiso = "agenda.activar_zona"
	PermAgendaDesactivarZona      Permiso = "agenda.desactivar_zona"
	PermAgendaCrearCuadrilla      Permiso = "agenda.crear_cuadrilla"
	PermAgendaEditarCuadrilla     Permiso = "agenda.editar_cuadrilla"
	PermAgendaActivarCuadrilla    Permiso = "agenda.activar_cuadrilla"
	PermAgendaDesactivarCuadrilla Permiso = "agenda.desactivar_cuadrilla"
	PermAgendaCrearTecnico        Permiso = "agenda.crear_tecnico"
	PermAgendaEditarTecnico       Permiso = "agenda.editar_tecnico"
	PermAgendaActivarTecnico      Permiso = "agenda.activar_tecnico"
	PermAgendaDesactivarTecnico   Permiso = "agenda.desactivar_tecnico"
	PermAgendaFijarTurnos         Permiso = "agenda.fijar_turnos"
	PermAgendaFijarCapacidad      Permiso = "agenda.fijar_capacidad"
	PermAgendaRegistrarAusencia   Permiso = "agenda.registrar_ausencia"
	PermAgendaAnularAusencia      Permiso = "agenda.anular_ausencia"
	// Tareas propias del técnico (I2): algo suyo con hora y duración que no es una orden. Las
	// crea, completa y anula el técnico (las suyas, también sin señal) o quien lo supervisa
	// (agenda.ver con alcance sobre su cuadrilla).
	PermAgendaCrearTarea     Permiso = "agenda.crear_tarea"
	PermAgendaCompletarTarea Permiso = "agenda.completar_tarea"
	PermAgendaAnularTarea    Permiso = "agenda.anular_tarea"
	// Vínculo del técnico con su usuario de Argos (contrato 0.5.0 §3.3; I1): define desde qué
	// bodega de Argos se consumen materiales y comodatos, así que es de administración.
	PermAgendaVincularArgos    Permiso = "agenda.vincular_argos"
	PermAgendaDesvincularArgos Permiso = "agenda.desvincular_argos"
	// Bodega de cuadrilla (contrato 0.11.0 §3.9, B26). asignar_jefe: el jefe recibe y firma los
	// traslados y responde por los faltantes (solo admin y supervisor). leer_integracion: Argos
	// lee la cuadrilla para conciliar su bodega (rol integracion_argos).
	PermCuadrillasAsignarJefe Permiso = "cuadrillas.asignar_jefe"
	// Equipos del cliente (0.12.0 §10.7 d, B27): con Argos < 0.12.0, una persona declara la pérdida
	// de un comodato que no se pudo recuperar (nunca sale sola desde el cierre).
	PermOrdenesDeclararPerdida    Permiso = "ordenes.declarar_perdida"
	PermCuadrillasLeerIntegracion Permiso = "cuadrillas.leer_integracion"
	// PermAdjuntosVerificarIntegracion: Argos verifica de servidor a servidor un cambio o un intento
	// de recuperación por su Idempotency-Key (0.14.0 §3.10; solo el rol integracion_argos).
	PermAdjuntosVerificarIntegracion Permiso = "adjuntos.verificar_integracion"

	// Rutas del día (I2): propuesta con OSRM, publicación y ruta propuesta frente a la real.
	PermRutasVer      Permiso = "rutas.ver"
	PermRutasProponer Permiso = "rutas.proponer"
	PermRutasPublicar Permiso = "rutas.publicar"

	// Seguimiento comercial (I2): prospecto → factibilidad → cotización → contrato → ganar. Una
	// acción explícita por permiso (POST /prospectos/{id}/<acción>).
	PermProspectosVer                Permiso = "prospectos.ver"
	PermProspectosCrear              Permiso = "prospectos.crear"
	PermProspectosEditar             Permiso = "prospectos.editar"
	PermProspectosAsignar            Permiso = "prospectos.asignar"
	PermProspectosContactar          Permiso = "prospectos.contactar"
	PermProspectosRegistrarActividad Permiso = "prospectos.registrar_actividad"
	PermProspectosPerder             Permiso = "prospectos.perder"
	PermProspectosReabrir            Permiso = "prospectos.reabrir"
	PermProspectosGanar              Permiso = "prospectos.ganar"
	// PermProspectosCompletarTareaArgos: marcar hecha la tarea «Abrir en Argos» de una solicitud del
	// portal de Argos ganada (contrato 0.9.0 §11.7): una persona ya la aplicó en Argos.
	PermProspectosCompletarTareaArgos Permiso = "prospectos.completar_tarea_argos"
	// PermProspectosConfigurarSolicitudes: los ajustes de las solicitudes del portal de Argos por empresa
	// (§10.4 punto 10: exigir contrato en un cambio de plan). Administración: admin y supervisor.
	PermProspectosConfigurarSolicitudes Permiso = "prospectos.configurar_solicitudes"
	// PermProspectosRegistrarIntegracion: registrar un prospecto desde Argos (contrato 0.10.0 §3.6,
	// A44). Solo del rol integracion_argos: no lee, no lista ni edita prospectos.
	PermProspectosRegistrarIntegracion Permiso = "prospectos.registrar_integracion"
	PermFactibilidadEvaluar            Permiso = "factibilidad.evaluar"
	PermFactibilidadConfigurar         Permiso = "factibilidad.configurar"
	// factibilidad.registrar_manual: el resultado de una visita técnica (supervisor, técnico).
	PermFactibilidadRegistrarManual Permiso = "factibilidad.registrar_manual"
	PermCotizacionesCrear           Permiso = "cotizaciones.crear"
	PermCotizacionesAceptar         Permiso = "cotizaciones.aceptar"
	PermContratosCrear              Permiso = "contratos.crear"
	PermContratosFirmar             Permiso = "contratos.firmar"

	// Reportes (I2): solo lectura, agregados de soporte y campo (con el alcance por zona o
	// cuadrilla del rol).
	PermReportesVer Permiso = "reportes.ver"
	// Encuestas de satisfacción (I2): la lista con calificación, comentario y el enlace para
	// compartir mientras esté pendiente.
	PermEncuestasVer Permiso = "encuestas.ver"
	// encuestas.compartir: pedir el enlace de una encuesta pendiente de canal enlace para
	// mandárselo al cliente (acción auditada).
	PermEncuestasCompartir Permiso = "encuestas.compartir"
)

// Empresas (multiempresa igual que Argos).
const (
	PermEmpresasAdoptar        Permiso = "empresas.adoptar"
	PermEmpresasCrear          Permiso = "empresas.crear"
	PermEmpresasEditar         Permiso = "empresas.editar"
	PermEmpresasTodas          Permiso = "empresas.todas"
	PermEmpresasVer            Permiso = "empresas.ver"
	PermUsuariosAsignarEmpresa Permiso = "usuarios.asignar_empresa"
	PermUsuariosQuitarEmpresa  Permiso = "usuarios.quitar_empresa"
	// PermUsuariosReiniciarMFA borra el TOTP de otro usuario y cierra sus sesiones (solo admin).
	PermUsuariosReiniciarMFA Permiso = "usuarios.reiniciar_mfa"
	// PermUsuariosRestablecerContrasena pone una contraseña temporal a otra persona y cierra sus
	// sesiones (solo admin).
	PermUsuariosRestablecerContrasena Permiso = "usuarios.restablecer_contrasena"
)

// Conector Argos (lectura) e integraciones.
const (
	// PermClientesDirectorio: buscar y leer clientes de los otros servidores Argos y abrirles tickets
	// (contrato 0.20.0 §16). De fábrica solo admin y supervisor (decisión del PM); un administrador lo
	// puede agregar a un rol propio. Solo sirve a una persona con su sesión: el asistente de IA, los
	// usuarios de integración y los tokens de API quedan fuera aunque su rol lo incluya
	// (argos.SoloPersonaDirectorio).
	PermClientesDirectorio   Permiso = "clientes.directorio"
	PermClientesEstadoCuenta Permiso = "clientes.estado_cuenta"
	PermClientesVer          Permiso = "clientes.ver"
	// Datos sensibles del servicio de Argos (contrato argosisp.md 0.8.0 §2.4, decidido por el PM en
	// §10.2 puntos 4 y 5). Sin ellos la API de Iris OMITE los campos: el filtro es del servidor.
	// servicios.ver_red: IP, prefijos IPv6, user_ppp, tipo de conexión, router y planta.
	PermServiciosVerRed Permiso = "servicios.ver_red"
	// servicios.ver_ubicacion: dirección, referencia, coordenadas y contacto en sitio del servicio.
	PermServiciosVerUbicacion   Permiso = "servicios.ver_ubicacion"
	PermIntegracionesActivar    Permiso = "integraciones.activar"
	PermIntegracionesConectar   Permiso = "integraciones.conectar"
	PermIntegracionesDesactivar Permiso = "integraciones.desactivar"
	// PermIntegracionesEliminar: borrado lógico de un conector apagado (POST /integraciones/conectores/{id}/eliminar).
	PermIntegracionesEliminar Permiso = "integraciones.eliminar"
	PermIntegracionesVer      Permiso = "integraciones.ver"
	// PermIntegracionesVerCapacidades: GET /integraciones/argosisp/capacidades (contrato con Argos
	// 0.14.2 §4.3): solo el token del panel de Argos lee las capacidades de su conector.
	PermIntegracionesVerCapacidades Permiso = "integraciones.ver_capacidades"
	// PermIntegracionesRevisarVersion: releer ya la versión del otro sistema (diagnóstico del
	// conector; POST /integraciones/conectores/{id}/revisar-version).
	PermIntegracionesRevisarVersion Permiso = "integraciones.revisar_version"
	// PermIntegracionesReleerEmpresas: releer ya las empresas de Argos («Releer empresas»,
	// POST /integraciones/conectores/{id}/releer-empresas; contrato 0.18.0 §2.5). Solo admin. Confirmar
	// un retiro exige además el permiso con alcance global.
	PermIntegracionesReleerEmpresas Permiso = "integraciones.releer_empresas"
	// PermIntegracionesSincronizar: reanudar o volver a lanzar la primera sincronización con Argos
	// (contrato 0.8.0 §2.5).
	PermIntegracionesSincronizar Permiso = "integraciones.sincronizar"
	// PermIntegracionesReenviarWebhook: volver a mandar a Argos un webhook de Iris que agotó sus
	// reintentos (POST /mensajeria/webhooks-salida/{id}/reenviar; contrato 0.14.0 §6.6).
	PermIntegracionesReenviarWebhook Permiso = "integraciones.reenviar_webhook"
)

// Adjuntos (fotos, firmas, documentos de órdenes y tickets) y cola de pendientes hacia Argos.
const (
	PermAdjuntosSubir           Permiso = "adjuntos.subir"
	PermAdjuntosVer             Permiso = "adjuntos.ver"
	PermIntegracionesReintentar Permiso = "integraciones.reintentar"
	// PermIntegracionesResolverPendiente: dar por resuelto a mano un pendiente rechazado por Argos
	// (ya corregido en Argos); sus dependientes (el cargo que esperaba al consumo) salen.
	PermIntegracionesResolverPendiente Permiso = "integraciones.resolver_pendiente"
	PermIntegracionesVerPendientes     Permiso = "integraciones.ver_pendientes"
	// PermIntegracionesAbrirArgos: pedir para uno mismo el enlace de autologin Iris → Argos («Abrir
	// en Argos» y «Vincular mi usuario de Argos»; contrato argosisp.md 0.7.0 §1.3). Solo personas
	// con sesión del panel. No es de administración: el enlace abre Argos con el usuario de Argos
	// vinculado a quien lo pide (la primera vez, Argos le exige su contraseña de Argos).
	PermIntegracionesAbrirArgos Permiso = "integraciones.abrir_argos"
)

// Boletas de pago (contrato argosisp.md 0.7.0 §7.7, pedido B3).
const (
	// PermBoletasAprobar: aprobar desde la conversación la boleta que mandó el cliente (Argos
	// registra el pago). El permiso real lo decide Argos con el usuario de Argos vinculado.
	PermBoletasAprobar Permiso = "boletas.aprobar"
	// PermBoletasRechazar: rechazar la boleta desde la conversación, con motivo y causa.
	PermBoletasRechazar Permiso = "boletas.rechazar"
)

// Mensajería (contrato Iris ↔ ArgosISP 0.6.0 §6; servicio cmd/mensajeria).
const (
	// PermMensajeriaEnviar: pedir avisos y consultar los propios (POST/GET /mensajeria/avisos). Es de la
	// integración integracion_argos (§1.2); ningún rol de persona lo recibe salvo admin (todos).
	PermMensajeriaEnviar Permiso = "mensajeria.enviar"
	// PermMensajeriaRegistrarConsentimiento: registrar el permiso de contacto de un cliente (§6.4).
	PermMensajeriaRegistrarConsentimiento Permiso = "mensajeria.registrar_consentimiento"
	// PermMensajeriaVer: ver las plantillas vigentes y en qué canales están aprobadas (§6.3).
	PermMensajeriaVer Permiso = "mensajeria.ver"
	// PermMensajeriaConfigurar: configurar los canales de una empresa (credenciales de WhatsApp).
	PermMensajeriaConfigurar Permiso = "mensajeria.configurar"
	// PermMensajeriaConexionMeta: la conexión con Meta de la instalación (app propia, servicio
	// central o la del entorno) para conectar números con QR (contratos/conversaciones.md §15.1).
	PermMensajeriaConexionMeta Permiso = "mensajeria.conexion_meta"
	// PermMensajeriaAsistenteConfigurar: el asistente de IA de la empresa (proveedor, URL, clave,
	// modelo, fuentes, tope y uso; contratos/conversaciones.md §16.1).
	PermMensajeriaAsistenteConfigurar Permiso = "mensajeria.asistente_configurar"
)

// Plantillas de WhatsApp por cuenta (contratos/plantillas-whatsapp.md). Distintas de plantillas.*,
// que son los formularios de campo. Crear, editar, borrar y enviar a Meta: solo administración;
// ver y sincronizar: también supervisión y soporte (decisión del PM).
const (
	PermPlantillasWhatsAppVer         Permiso = "plantillas_whatsapp.ver"
	PermPlantillasWhatsAppSincronizar Permiso = "plantillas_whatsapp.sincronizar"
	PermPlantillasWhatsAppCrear       Permiso = "plantillas_whatsapp.crear"
	PermPlantillasWhatsAppEditar      Permiso = "plantillas_whatsapp.editar"
	PermPlantillasWhatsAppBorrar      Permiso = "plantillas_whatsapp.borrar"
	// PermPlantillasWhatsAppLeerIntegracion: Argos lee las plantillas que puede usar una empresa de
	// su alcance (contrato 0.13.0 §6.7, B32). Solo del rol integracion_argos; no edita nada.
	PermPlantillasWhatsAppLeerIntegracion Permiso = "plantillas_whatsapp.leer_integracion"
)

// Voz, etapa E1 (contratos/voz.md §8.2): llamadas entrantes de WhatsApp contestadas en el panel.
const (
	PermLlamadasVer                 Permiso = "llamadas.ver"
	PermLlamadasContestar           Permiso = "llamadas.contestar"
	PermLlamadasRechazar            Permiso = "llamadas.rechazar"
	PermLlamadasColgar              Permiso = "llamadas.colgar"
	PermLlamadasAnotar              Permiso = "llamadas.anotar"
	PermLlamadasDescartarDevolucion Permiso = "llamadas.descartar_devolucion"
	PermLlamadasConfigurar          Permiso = "llamadas.configurar"
	// PermLlamadasSolicitarPermiso: pedir al contacto permiso para llamarlo.
	PermLlamadasSolicitarPermiso Permiso = "llamadas.solicitar_permiso"
	// PermLlamadasLlamar: llamar al contacto por WhatsApp (saliente: cuesta dinero). Sensible.
	PermLlamadasLlamar Permiso = "llamadas.llamar"
	// PermLlamadasDesbloquearNumero: levantar la ráfaga de un número («Dejar que vuelva a llamar»).
	PermLlamadasDesbloquearNumero Permiso = "llamadas.desbloquear_numero"
	// PermVozConfigurar: ajustes de voz de la empresa (grabación, límites). Sensible.
	PermVozConfigurar Permiso = "voz.configurar"
)

// Centralita Issabel (contratos/voz.md §3.12 y §8.2), etapa E4a de solo lectura.
const (
	// PermCentralitaConfigurar: la conexión con el AMI de la centralita (dirección, usuario,
	// contraseña, huella del certificado), probarla, encenderla y apagarla. Sensible.
	PermCentralitaConfigurar Permiso = "centralita.configurar"
	// PermCentralitaAsignarExtension: qué extensión de la centralita es de cada usuario (E4c: también
	// su credencial SIP, solo escritura, y «Probar registro»).
	PermCentralitaAsignarExtension Permiso = "centralita.asignar_extension"
	// PermCentralitaLlamar: llamar con su extensión desde el teléfono de Iris (E4c: desde una ficha o
	// el teclado, solo Guatemala y extensiones del equipo) y anotar la llamada directa de una orden.
	PermCentralitaLlamar Permiso = "centralita.llamar"
	// PermCentralitaTransferir: pasar una llamada en curso a una persona o grupo de su empresa (E4c).
	PermCentralitaTransferir Permiso = "centralita.transferir"
)

// Servidor de IA («Iris Voz», contratos/voz.md §4.8 y §8.2): es de la instalación, así que ver y
// administrar exigen además empresas.todas sin límite de alcance.
const (
	// PermServidorIAVer: ver la tarjeta del servidor de IA (estado, versión, GPU, modelos).
	PermServidorIAVer Permiso = "servidor_ia.ver"
	// PermServidorIAAdministrar: enlazar, activar, probar, rotar credenciales, empresas permitidas y
	// desactivar. Sensible.
	PermServidorIAAdministrar Permiso = "servidor_ia.administrar"
	// PermServidorIAVerUso: el uso del servidor de IA de la propia empresa y su estado general.
	PermServidorIAVerUso Permiso = "servidor_ia.ver_uso"
)

// Correo del sistema configurable desde el panel (contratos/correo-sistema.md).
const (
	// PermCorreoSistemaVer: ver el SMTP del correo del sistema (nunca la contraseña) y por dónde sale.
	PermCorreoSistemaVer Permiso = "correo_sistema.ver"
	// PermCorreoSistemaConfigurar: guardar, probar, activar y desactivar el correo del sistema.
	PermCorreoSistemaConfigurar Permiso = "correo_sistema.configurar"
)

// Datos legales del titular para las páginas públicas que pide Meta (contratos/legal.md).
const (
	// PermDatosLegalesVer: ver los datos legales de la instalación y si las páginas públicas están listas.
	PermDatosLegalesVer Permiso = "datos_legales.ver"
	// PermDatosLegalesConfigurar: cambiar lo que publican las páginas de privacidad, términos y eliminación de datos.
	PermDatosLegalesConfigurar Permiso = "datos_legales.configurar"
)

// Seguridad del acceso de la instalación (identidad/ajustes_seguridad.go).
const (
	// PermSeguridadVer: ver los ajustes de seguridad del acceso y cuántos administradores no tienen MFA.
	PermSeguridadVer Permiso = "seguridad.ver"
	// PermSeguridadConfigurar: exigir (o no) el MFA a los administradores.
	PermSeguridadConfigurar Permiso = "seguridad.configurar"
)

// Apariencia de la instalación (internal/nucleo/apariencia): color, modo predeterminado, marca y
// el logo y el fondo del inicio de sesión.
const (
	// PermAparienciaVer: ver la apariencia guardada y el catálogo de temas.
	PermAparienciaVer Permiso = "apariencia.ver"
	// PermAparienciaEditar: cambiar el tema, el modo predeterminado, la marca y el eslogan.
	PermAparienciaEditar Permiso = "apariencia.editar"
	// PermAparienciaSubirLogo / PermAparienciaQuitarLogo: el logo del inicio de sesión.
	PermAparienciaSubirLogo  Permiso = "apariencia.subir_logo"
	PermAparienciaQuitarLogo Permiso = "apariencia.quitar_logo"
	// PermAparienciaSubirFondo / PermAparienciaQuitarFondo: el fondo del inicio de sesión.
	PermAparienciaSubirFondo  Permiso = "apariencia.subir_fondo"
	PermAparienciaQuitarFondo Permiso = "apariencia.quitar_fondo"
	// PermAparienciaRestablecer: volver todo a los valores de fábrica (índigo, sin logo ni fondo).
	PermAparienciaRestablecer Permiso = "apariencia.restablecer"
)

// Salud del sistema y uso de almacenamiento (internal/nucleo/sistema). De la instalación: no dependen
// de la empresa activa. Por defecto solo admin.
const (
	// PermSistemaVerSalud: el estado de los componentes de Iris (API, base, Redis, colas, procesos y
	// host). Sin él, el botón «Sistema» del encabezado no aparece.
	PermSistemaVerSalud Permiso = "sistema.ver_salud"
	// PermSistemaVerAlmacenamiento: el uso de almacenamiento (volúmenes, adjuntos, base y Redis).
	PermSistemaVerAlmacenamiento Permiso = "sistema.ver_almacenamiento"
	// PermSistemaRecalcularAlmacenamiento: volver a medir el almacenamiento ahora (botón «Recalcular»).
	PermSistemaRecalcularAlmacenamiento Permiso = "sistema.recalcular_almacenamiento"
)

// Actividad reciente del Inicio (internal/nucleo/sistema). A diferencia de la salud, es de la empresa
// activa: lista lo que se hizo (quién, qué y cuándo) sin los datos de entrada de cada acción.
const (
	// PermActividadVer: ver la actividad reciente de la empresa (bloque «Actividad reciente» del Inicio y
	// su lista completa). Por defecto, admin y supervisor.
	PermActividadVer Permiso = "actividad.ver"
)

// Chat interno del equipo (servicio cmd/mensajeria; contratos/chat.md).
const (
	// PermChatVer: ver las conversaciones de las que eres miembro (y las de tu alcance con
	// chat.supervisar), sus mensajes y el flujo de eventos.
	PermChatVer Permiso = "chat.ver"
	// PermChatEnviar: abrir conversaciones, enviar, eliminar los propios (15 min) y unirse al hilo
	// de una orden que puedes ver.
	PermChatEnviar Permiso = "chat.enviar"
	// PermChatSupervisar: ser miembro de los chats de cuadrilla y de orden de tu alcance (zona o
	// cuadrilla; sin alcance, todos los de la empresa). Nunca da acceso a las directas.
	PermChatSupervisar Permiso = "chat.supervisar"
)

// Bandeja de conversaciones con clientes (servicio cmd/mensajeria; contratos/conversaciones.md).
const (
	// PermConversacionesVer: ver las conversaciones de tus colas, las sin cola, las asignadas a ti y
	// las que te mencionan, con sus mensajes, contadores y el flujo de eventos.
	PermConversacionesVer Permiso = "conversaciones.ver"
	// PermConversacionesSupervisar: ver todas las conversaciones de la empresa (todas las colas).
	PermConversacionesSupervisar Permiso = "conversaciones.supervisar"
	// PermConversacionesResponder: enviar mensajes y plantillas, notas internas con menciones.
	PermConversacionesResponder Permiso = "conversaciones.responder"
	// PermConversacionesIniciar: escribir primero (plantilla aprobada) a un cliente o contacto con
	// permiso de contacto. Sensible: manda mensajes a clientes por iniciativa propia.
	PermConversacionesIniciar Permiso = "conversaciones.iniciar"
	// PermConversacionesPasar: pasar la conversación que tienes a un compañero de la cola.
	PermConversacionesPasar Permiso = "conversaciones.pasar"
	// PermConversacionesSugerencias: ver y pedir sugerencias del asistente de IA y el resumen de una
	// conversación (§16.2; el asistente nunca envía: lo envía la persona).
	PermConversacionesSugerencias Permiso = "conversaciones.sugerencias"
	// PermConversacionesTomar: asignarse una conversación sin asignar.
	PermConversacionesTomar Permiso = "conversaciones.tomar"
	// PermConversacionesAsignar: asignar una conversación a otro agente o quitar la asignación.
	PermConversacionesAsignar Permiso = "conversaciones.asignar"
	// PermConversacionesTransferir: pasar una conversación a otra cola con un resumen.
	PermConversacionesTransferir Permiso = "conversaciones.transferir"
	// PermConversacionesEtiquetar: poner y quitar etiquetas.
	PermConversacionesEtiquetar Permiso = "conversaciones.etiquetar"
	// PermConversacionesCategorizar: corregir la categoría que el asistente le puso a una conversación.
	PermConversacionesCategorizar Permiso = "conversaciones.categorizar"
	// PermConversacionesPausarAsistente: pausar y reanudar el asistente de IA en una conversación
	// (contratos/conversaciones.md §17.11).
	PermConversacionesPausarAsistente Permiso = "conversaciones.pausar_asistente"
	// PermConversacionesResolver: resolver y reabrir.
	PermConversacionesResolver Permiso = "conversaciones.resolver"
	// PermConversacionesAsociar: asociar a un cliente de Argos y administrar contactos de Iris.
	PermConversacionesAsociar Permiso = "conversaciones.asociar"
	// PermConversacionesElegirCliente: con un número que está en varios clientes, comparar la
	// referencia que da el cliente (su número de servicio) y asociar el que coincida, sin ver los
	// datos de ninguno (contrato argosisp.md §3.5, B22).
	PermConversacionesElegirCliente Permiso = "conversaciones.elegir_cliente"
	// PermConversacionesRegistrarBoleta: mandar a Argos la boleta que envió el cliente (§7.2).
	PermConversacionesRegistrarBoleta Permiso = "conversaciones.registrar_boleta"
	// PermConversacionesRegistrarPromesa: simular y pedir a Argos una promesa de pago (§7.4).
	PermConversacionesRegistrarPromesa Permiso = "conversaciones.registrar_promesa"
	// PermConversacionesPedirReconexion: pedir a Argos una reconexión temporal mientras caja revisa la
	// boleta (§7.3). Por ahora solo lo usa el asistente de IA (fuera de horario o sin nadie disponible).
	PermConversacionesPedirReconexion Permiso = "conversaciones.pedir_reconexion"
	// PermConversacionesRegistrarGestionCobro: registrar en Argos una gestión de cobro (llamada,
	// mensaje, visita o promesa con su resultado) de la conversación, con el cliente confirmado
	// (contrato con Argos 0.13.0 §3.12, B31). Solo informativa: nunca cambia nada en Argos.
	PermConversacionesRegistrarGestionCobro Permiso = "conversaciones.registrar_gestion_cobro"
	// PermConversacionesConfigurar: etiquetas y respuestas rápidas de la empresa.
	PermConversacionesConfigurar Permiso = "conversaciones.configurar"
	// PermCanalesConfigurar: colas, uso, cola y horario de cada número de WhatsApp, horarios y
	// feriados (no las credenciales: esas son de mensajeria.configurar).
	PermCanalesConfigurar Permiso = "canales.configurar"
	// PermCanalesPrestar: prestar un número de WhatsApp a otra empresa de la instalación, revocar el
	// préstamo y pasarle conversaciones (contratos/conversaciones.md §15.3). Solo administración
	// (decisión del PM): además hay que operar en las dos empresas, la dueña y la que lo recibe.
	PermCanalesPrestar Permiso = "canales.prestar"
	// PermManualesVer: buscar y leer la biblioteca de manuales y sus sugerencias.
	PermManualesVer Permiso = "manuales.ver"
	// PermManualesEditar: crear, editar, activar y desactivar manuales.
	PermManualesEditar Permiso = "manuales.editar"
	// PermManualesRevocarEnlace: revocar un enlace público de un manual ya enviado.
	PermManualesRevocarEnlace Permiso = "manuales.revocar_enlace"
)

// Portal de soporte (/soporte).
const (
	PermPortalEmitir Permiso = "portal.emitir"
	// PermSSOEmitir: pedir un ticket de autologin («Ver en Iris»; contrato argosisp.md §1.2–§1.3).
	PermSSOEmitir Permiso = "sso.emitir"
)

// Portal del cliente de Argos (contrato argosisp.md 0.9.0 §11, B8): solo el token_portal de un
// conector Argos (§1.2), del rol integracion_argos. Ningún rol de persona los recibe y, aunque un
// admin los tenga (todos), las rutas de §11 exigen ese token (403 solo_integracion_argos).
const (
	PermPortalArgosVerTickets        Permiso = "portal_argos.ver_tickets"
	PermPortalArgosCrearTicket       Permiso = "portal_argos.crear_ticket"
	PermPortalArgosResponderTicket   Permiso = "portal_argos.responder_ticket"
	PermPortalArgosConfirmarSolucion Permiso = "portal_argos.confirmar_solucion"
	PermPortalArgosSolicitarServicio Permiso = "portal_argos.solicitar_servicio"
	PermPortalArgosVerSolicitudes    Permiso = "portal_argos.ver_solicitudes"
)

// PermisosPortalArgos son los del token_portal (§1.2), en este orden.
func PermisosPortalArgos() []Permiso {
	return []Permiso{PermPortalArgosVerTickets, PermPortalArgosCrearTicket, PermPortalArgosResponderTicket,
		PermPortalArgosConfirmarSolucion, PermPortalArgosSolicitarServicio, PermPortalArgosVerSolicitudes}
}

// PermisosSensibles son los de administración (usuarios, tokens, empresas, buzones,
// integraciones, plantillas, configuración comercial y emisión de accesos), no los de ver ni los
// operativos. Una sola fuente para el autologin desde Argos: quien tiene alguno (o
// empresas.todas) solo entra con TOTP, y en una sesión abierta por el autologin toda acción con
// uno de estos permisos exige re-autenticarse con la contraseña. Un permiso nuevo de esta clase
// debe agregarse aquí (lo verifica TestPermisosSensiblesCubrenLaAdministracion).
var PermisosSensibles = map[Permiso]bool{
	PermUsuariosCrear: true, PermUsuariosEditar: true, PermUsuariosDesactivar: true, PermUsuariosReiniciarMFA: true,
	PermUsuariosRestablecerContrasena: true, PermUsuariosAsignarEmpresa: true, PermUsuariosQuitarEmpresa: true,
	PermTokensCrear: true, PermTokensRevocar: true, PermTokensEliminar: true,
	PermRolesCrear: true, PermRolesEditar: true, PermRolesActivar: true, PermRolesDesactivar: true,
	PermUsuariosAsignarRol: true, PermUsuariosQuitarRol: true, PermUsuariosCerrarSesiones: true,
	PermEmpresasCrear: true, PermEmpresasEditar: true, PermEmpresasAdoptar: true,
	PermBuzonesCrear: true, PermBuzonesEditar: true, PermBuzonesActivar: true, PermBuzonesDesactivar: true,
	PermIntegracionesConectar: true, PermIntegracionesActivar: true, PermIntegracionesDesactivar: true, PermIntegracionesEliminar: true, PermIntegracionesReintentar: true, PermIntegracionesRevisarVersion: true, PermIntegracionesReleerEmpresas: true, PermIntegracionesSincronizar: true, PermIntegracionesReenviarWebhook: true,
	PermIntegracionesResolverPendiente: true, PermIntegracionesConfirmarCuentaBancaria: true, PermIntegracionesConfirmarCobro: true, PermPlantillasCrear: true, PermPlantillasEditar: true, PermPlantillasActivar: true, PermPlantillasDesactivar: true,
	PermFactibilidadConfigurar: true, PermProspectosConfigurarSolicitudes: true, PermPortalEmitir: true, PermSSOEmitir: true,
	PermPlantillasWhatsAppCrear: true, PermPlantillasWhatsAppEditar: true, PermPlantillasWhatsAppBorrar: true,
	PermAgendaVincularArgos: true, PermAgendaDesvincularArgos: true,
	// El jefe de cuadrilla firma lo que entra a la bodega compartida y responde por los faltantes.
	PermCuadrillasAsignarJefe: true,
	// Leer la membresía de todas las cuadrillas para conciliar con Argos: solo el token de Argos.
	PermCuadrillasLeerIntegracion: true, PermAdjuntosVerificarIntegracion: true, PermMensajeriaConfigurar: true, PermMensajeriaConexionMeta: true, PermMensajeriaAsistenteConfigurar: true, PermCanalesConfigurar: true, PermConversacionesConfigurar: true,
	PermConversacionesRegistrarPromesa: true, PermConversacionesRegistrarBoleta: true, PermConversacionesSupervisar: true,
	PermConversacionesPedirReconexion: true,
	PermTicketsConfigurarCaidas:       true,
	PermConversacionesIniciar:         true, PermCampoConfigurar: true,
	// El SMTP con el que Iris escribe a sus usuarios (servidor, credenciales y remitente).
	PermCorreoSistemaConfigurar: true,
	// Lo que publican las páginas legales (a quién escribe un cliente para ejercer sus derechos).
	PermDatosLegalesConfigurar: true,
	// Quién debe entrar con MFA: apagarlo debilita el acceso de todos los administradores.
	PermSeguridadConfigurar: true,
	// Lo que ve cualquiera en el inicio de sesión (marca, logo y fondo) y el color de todo el panel.
	PermAparienciaEditar: true, PermAparienciaSubirLogo: true, PermAparienciaQuitarLogo: true,
	PermAparienciaSubirFondo: true, PermAparienciaQuitarFondo: true, PermAparienciaRestablecer: true,
	// Medir el almacenamiento recorre el almacén de adjuntos y la base: solo quien administra la instalación.
	PermSistemaRecalcularAlmacenamiento: true,
	// Voz: los ajustes de voz de la empresa (las grabaciones llegan con E1c, con sus permisos).
	PermVozConfigurar: true,
	// La conexión con la centralita: credenciales del AMI y huella de su certificado.
	PermCentralitaConfigurar: true, PermCentralitaAsignarExtension: true,
	// El servidor de IA de la instalación: sus credenciales y quién puede usarlo.
	PermServidorIAAdministrar: true,
	// Una saliente cuesta dinero y, sin contestar, puede hacer que Meta revoque el permiso del contacto.
	PermLlamadasLlamar: true,
	// Aprobar una boleta registra un pago en Argos: de administración (MFA y re-autenticación en una
	// sesión abierta por el autologin).
	PermBoletasAprobar: true, PermBoletasRechazar: true,
	// Prestar un número a otra empresa le abre su bandeja (sus conversaciones y notas): solo administración.
	PermCanalesPrestar: true,
}

// EsSensible indica si el permiso es de administración (PermisosSensibles).
func EsSensible(p Permiso) bool { return PermisosSensibles[p] }

// DefPermiso es una entrada del catálogo.
type DefPermiso struct {
	Codigo      Permiso
	Descripcion string
}

// Catalogo es la lista ordenada de todos los permisos.
var Catalogo = []DefPermiso{
	{PermAccesosVer, "Ver el historial de accesos (quién entró, cuándo, por qué canal y con qué resultado) y las sesiones activas de los usuarios"},
	{PermActividadVer, "Ver la actividad reciente de la empresa: quién hizo qué y cuándo (sin los datos de cada acción)"},
	{PermAdjuntosSubir, "Registrar y subir adjuntos (fotos, firmas, documentos) de las órdenes y tickets que puedes trabajar"},
	{PermAdjuntosVer, "Ver y descargar los adjuntos de las órdenes y tickets que puedes ver (lectura auditada)"},
	{PermAdjuntosVerificarIntegracion, "Verificar que un cambio o un intento de recuperación lo mandó Iris, con su foto (token de Argos)"},
	{PermAgendaActivarCuadrilla, "Activar una cuadrilla"},
	{PermAgendaActivarTecnico, "Activar la ficha de agenda de un técnico"},
	{PermAgendaActivarZona, "Activar una zona"},
	{PermAgendaAnularAusencia, "Anular una ausencia registrada de un técnico"},
	{PermAgendaAnularTarea, "Anular una tarea propia de un técnico (la suya o la de un técnico que supervisas)"},
	{PermAgendaCompletarTarea, "Marcar como hecha una tarea propia de un técnico (la suya o la de un técnico que supervisas)"},
	{PermAgendaCrearCuadrilla, "Crear cuadrillas y las zonas que atienden"},
	{PermAgendaCrearTarea, "Agendar una tarea propia (algo que no es una orden), también sin señal desde la app de campo"},
	{PermAgendaCrearTecnico, "Dar de alta la ficha de agenda de un técnico (cuadrilla, bodega, habilidades, base)"},
	{PermAgendaCrearZona, "Crear zonas locales (sin conector o fuera del catálogo de Argos)"},
	{PermAgendaDesactivarCuadrilla, "Desactivar una cuadrilla"},
	{PermAgendaDesactivarTecnico, "Desactivar la ficha de agenda de un técnico (deja de ser asignable)"},
	{PermAgendaDesactivarZona, "Desactivar una zona"},
	{PermAgendaDesvincularArgos, "Quitar el vínculo de la ficha de un técnico con su usuario de Argos"},
	{PermAgendaEditarCuadrilla, "Editar una cuadrilla y sus zonas"},
	{PermAgendaEditarTecnico, "Editar la ficha de agenda de un técnico"},
	{PermAgendaEditarZona, "Editar una zona (nombre de las locales y polígono)"},
	{PermAgendaFijarCapacidad, "Fijar la capacidad diaria por tipo de orden de un técnico o una cuadrilla"},
	{PermAgendaFijarTurnos, "Fijar los turnos semanales de un técnico"},
	{PermAgendaRegistrarAusencia, "Registrar ausencias de un técnico (vacaciones, enfermedad…)"},
	{PermAgendaVer, "Ver la agenda: zonas, cuadrillas, técnicos, citas y disponibilidad (según el alcance)"},
	{PermAgendaVincularArgos, "Vincular la ficha de un técnico con su usuario de Argos (inventario por técnico, Argos ≥ 1.6.0) y ver los técnicos de Argos"},
	{PermAparienciaEditar, "Cambiar la apariencia de Iris: color principal (uno de 7 temas con contraste verificado), modo predeterminado, nombre de la marca y eslogan"},
	{PermAparienciaQuitarFondo, "Quitar la imagen de fondo del inicio de sesión"},
	{PermAparienciaQuitarLogo, "Quitar el logo del inicio de sesión"},
	{PermAparienciaRestablecer, "Restablecer la apariencia de fábrica (índigo, modo del sistema, marca Iris, sin logo ni fondo)"},
	{PermAparienciaSubirFondo, "Subir la imagen de fondo del inicio de sesión (PNG, JPEG, WebP o SVG saneado, hasta 1,5 MB)"},
	{PermAparienciaSubirLogo, "Subir el logo del inicio de sesión (PNG o SVG saneado, hasta 512 KB)"},
	{PermAparienciaVer, "Ver la apariencia de Iris (color, modo, marca, logo y fondo del inicio de sesión) y el catálogo de temas"},
	{PermBoletasAprobar, "Aprobar desde la conversación la boleta de pago del cliente: Argos registra el pago a nombre de tu usuario de Argos vinculado (que debe tener el permiso de caja)"},
	{PermBoletasRechazar, "Rechazar desde la conversación la boleta de pago del cliente, con motivo y causa (lo decide tu usuario de Argos vinculado)"},
	{PermBuzonesActivar, "Activar un buzón de correo (empieza a leer y abrir tickets)"},
	{PermBuzonesCrear, "Registrar buzones de correo (IMAP y SMTP) para la entrada de tickets"},
	{PermBuzonesDesactivar, "Desactivar un buzón de correo (deja de leerse)"},
	{PermBuzonesEditar, "Editar un buzón de correo y probar su conexión (nunca ver la contraseña)"},
	{PermBuzonesVer, "Ver los buzones de correo y su estado de lectura (nunca la contraseña)"},
	{PermCampoConfigurar, "Fijar los ajustes de la app de campo de la empresa (p. ej. que los técnicos tomen órdenes libres)"},
	{PermCampoRecibirTraslado, "Recibir con firma, desde la app de campo, una orden de traslado de Argos hacia tu bodega (operación traslado.recibir del lote)"},
	{PermCampoRegistrarPosiciones, "Enviar la ubicación en vivo desde la app de campo (solo el técnico con sesión de campo)"},
	{PermCampoSincronizar, "Usar la app de campo: paquete del día, cambios y lote de sincronización"},
	{PermCampoVerActividad, "Ver la actividad de la app de campo de cada técnico: última conexión y sincronización, versión, pendientes y última ubicación (según el alcance)"},
	{PermCampoVerBodega, "Ver tu bodega en Argos (existencias, unidades, kardex) y tus órdenes de traslado por recibir (por tu vínculo con Argos)"},
	{PermCampoVerPosiciones, "Ver la última ubicación de los técnicos (según el alcance)"},
	{PermCanalesConfigurar, "Configurar las colas de conversaciones y el uso, la cola y el horario de cada número de WhatsApp (no sus credenciales)"},
	{PermCanalesPrestar, "Prestar un número de WhatsApp a otra empresa en la que también operas, revocar el préstamo y pasarle conversaciones"},
	{PermCentralitaAsignarExtension, "Asignar y quitar la extensión de la centralita de cada usuario (a quién le sale la ventana cuando suena), su credencial SIP y «Probar registro»"},
	{PermCentralitaConfigurar, "Conectar la centralita Issabel: dirección, usuario y contraseña del AMI, huella del certificado, probar, encender y apagar; y el teléfono de Iris (WSS, límites y grupos)"},
	{PermCentralitaLlamar, "Llamar con tu extensión desde el teléfono de Iris (desde una ficha o el teclado) y anotar la llamada directa de una orden"},
	{PermCentralitaTransferir, "Pasar una llamada en curso a una persona o grupo de tu empresa"},
	{PermChatEnviar, "Abrir conversaciones del chat interno, enviar mensajes, eliminar los propios en 15 minutos y unirse al hilo de una orden que puedes ver"},
	{PermChatSupervisar, "Ser miembro de los chats de cuadrilla y de orden de tu alcance (zona o cuadrilla; sin alcance, todos los de la empresa). No da acceso a los mensajes directos"},
	{PermChatVer, "Ver tus conversaciones del chat interno del equipo y sus mensajes"},
	{PermClientesDirectorio, "Buscar clientes de los otros servidores Argos y abrirles tickets (solo atención; una persona con su sesión, nunca un token ni el asistente)"},
	{PermClientesEstadoCuenta, "Ver el estado de cuenta resumido de un cliente de Argos (saldo y facturas vencidas)"},
	{PermClientesVer, "Buscar clientes de Argos y ver su ficha y servicios (lectura auditada)"},
	{PermContratosCrear, "Generar el contrato de un prospecto con la cotización aceptada"},
	{PermContratosFirmar, "Registrar la firma del cliente en un contrato (genera el PDF firmado)"},
	{PermConversacionesAsignar, "Asignar una conversación con un cliente a otro agente o quitar la asignación"},
	{PermConversacionesAsociar, "Asociar una conversación a un cliente de Argos y administrar los contactos propios de Iris"},
	{PermConversacionesCategorizar, "Corregir la categoría de mensajes de una conversación (la que puso el asistente de IA)"},
	{PermConversacionesConfigurar, "Administrar las etiquetas y las respuestas rápidas de las conversaciones de la empresa"},
	{PermConversacionesElegirCliente, "Con un número que está en varios clientes, escribir el número de servicio que da el cliente para asociar el que coincida (sin ver los datos de ninguno)"},
	{PermConversacionesEtiquetar, "Poner y quitar etiquetas a una conversación"},
	{PermConversacionesIniciar, "Escribir primero por WhatsApp, con una plantilla aprobada, a un cliente o contacto con permiso de contacto desde un número de tus colas"},
	{PermConversacionesPasar, "Pasar la conversación que tienes a un compañero de la misma cola, con una nota interna"},
	{PermConversacionesPausarAsistente, "Pausar y reanudar el asistente de IA en una conversación (mientras está en pausa no le contesta solo al cliente)"},
	{PermConversacionesPedirReconexion, "Pedir a Argos una reconexión temporal mientras caja revisa la boleta del cliente (Argos decide)"},
	{PermConversacionesRegistrarBoleta, "Mandar a Argos la boleta de pago que envió el cliente por WhatsApp (caja la aprueba en Argos)"},
	{PermConversacionesRegistrarGestionCobro, "Registrar en Argos una gestión de cobro de la conversación (llamada, mensaje, visita o promesa y su resultado; solo informativa)"},
	{PermConversacionesRegistrarPromesa, "Simular y pedir a Argos una promesa de pago desde una conversación (Argos decide)"},
	{PermConversacionesResolver, "Resolver y reabrir conversaciones"},
	{PermConversacionesResponder, "Responder a los clientes por WhatsApp (texto, adjuntos y plantillas aprobadas) y escribir notas internas con menciones"},
	{PermConversacionesSugerencias, "Ver y pedir sugerencias de respuesta del asistente de IA (con sus fuentes) y el resumen de una conversación; el asistente nunca envía: el texto lo envía la persona"},
	{PermConversacionesSupervisar, "Ver todas las conversaciones con clientes de la empresa, de todas las colas"},
	{PermConversacionesTomar, "Tomar (asignarse) una conversación sin asignar"},
	{PermConversacionesTransferir, "Pasar una conversación a otra cola con un resumen"},
	{PermConversacionesVer, "Ver las conversaciones con clientes de tus colas, las asignadas a ti y las que te mencionan"},
	{PermCorreoSistemaConfigurar, "Configurar el correo del sistema (servidor SMTP, credenciales y remitente), probarlo, activarlo y desactivarlo"},
	{PermCorreoSistemaVer, "Ver la configuración del correo del sistema (nunca la contraseña) y por dónde salen hoy los correos"},
	{PermCotizacionesAceptar, "Marcar como aceptada por el cliente una cotización vigente"},
	{PermCotizacionesCrear, "Crear cotizaciones (y versiones nuevas) de un prospecto con los planes de Argos"},
	{PermCuadrillasAsignarJefe, "Asignar el jefe de una cuadrilla: recibe y firma los traslados a la bodega de la cuadrilla y responde por los faltantes (nunca a uno mismo)"},
	{PermCuadrillasLeerIntegracion, "Leer una cuadrilla, sus miembros y su jefe para conciliar la bodega de cuadrilla (token de Argos)"},
	{PermDatosLegalesConfigurar, "Configurar los datos legales del titular (razón social, contacto de privacidad, dirección y país) que publican las páginas de privacidad, términos y eliminación de datos"},
	{PermDatosLegalesVer, "Ver los datos legales del titular y si las páginas públicas que pide Meta están listas"},
	{PermEmpresasAdoptar, "Asignar una empresa a los datos operativos guardados sin empresa (modo sin conector); solo admin global"},
	{PermEmpresasCrear, "Registrar a mano una empresa de Argos (id, nombre, NIT) cuando el conector no la trajo"},
	{PermEmpresasEditar, "Editar el nombre y el NIT de una empresa registrada"},
	{PermEmpresasTodas, "Operar en todas las empresas sin asignación (rol global); el resto solo en sus empresas asignadas"},
	{PermEmpresasVer, "Ver las empresas registradas"},
	{PermEncuestasCompartir, "Pedir el enlace de una encuesta pendiente que no salió por correo, para compartirlo con el cliente (auditado)"},
	{PermEncuestasVer, "Ver las encuestas de satisfacción (estado, calificación y comentario; nunca el enlace)"},
	{PermFactibilidadConfigurar, "Configurar los umbrales de distancia de la factibilidad de la empresa"},
	{PermFactibilidadEvaluar, "Evaluar la factibilidad técnica de un prospecto (distancia al router o planta externa)"},
	{PermFactibilidadRegistrarManual, "Registrar la factibilidad de una visita técnica (manual; puede anular una automática con motivo)"},
	{PermIntegracionesAbrirArgos, "Abrir Argos con tu usuario desde Iris («Abrir en Argos») y vincular tu usuario de Argos (enlace de un solo uso, 60 s)"},
	{PermIntegracionesActivar, "Activar un conector con ArgosISP u Horus"},
	{PermIntegracionesConectar, "Conectar Iris con ArgosISP u Horus (enlace de conexión)"},
	{PermIntegracionesConfirmarCobro, "Confirmar si existe en Argos la factura de un cobro «por confirmar» (con su número, que Iris valida leyendo Argos) o que no existe (sale el cobro de reemplazo)"},
	{PermIntegracionesConfirmarCuentaBancaria, "Confirmar una cuenta bancaria recién cambiada en Argos para que entre ya en el mensaje de bienvenida (sin esperar 24 h)"},
	{PermIntegracionesDesactivar, "Desactivar un conector con ArgosISP u Horus"},
	{PermIntegracionesEliminar, "Eliminar un conector apagado que ya no se usa (queda en la auditoría; sus credenciales se borran)"},
	{PermIntegracionesReenviarWebhook, "Volver a mandar a Argos un aviso de Iris (webhook) que agotó sus reintentos, p. ej. el vínculo de un técnico"},
	{PermIntegracionesReintentar, "Reintentar a mano una acción pendiente hacia Argos (fallida o agotada)"},
	{PermIntegracionesReleerEmpresas, "Releer ya las empresas de Argos en un conector: registra las nuevas y actualiza nombres; sacar del alcance y retirar (sin borrar) las que Argos desactivó o sacó del alcance exige confirmarlo con alcance global (todas las empresas, sin límite de zona ni cuadrilla)"},
	{PermIntegracionesResolverPendiente, "Dar por resuelta a mano una acción hacia Argos que Argos rechazó o que nació incompleta (ya corregida en Argos): no vuelve a salir y lo que esperaba por ella sale"},
	{PermIntegracionesRevisarVersion, "Releer ya la versión de Argos en un conector (diagnóstico: la URL base y el status de la última lectura)"},
	{PermIntegracionesSincronizar, "Reanudar o volver a lanzar la primera sincronización con Argos (solo lee de Argos: zonas, planes, routers, cuentas, clientes y servicios)"},
	{PermIntegracionesVer, "Ver los conectores y su estado (nunca el token ni el secreto)"},
	{PermIntegracionesVerCapacidades, "Leer las capacidades de Iris del conector del token (lo usa Argos con el token de su panel)"},
	{PermIntegracionesVerPendientes, "Ver la cola de acciones pendientes hacia Argos y su último error"},
	{PermLlamadasAnotar, "Dejar la nota y el resultado de una llamada que atendiste (o de cualquiera, si supervisas)"},
	{PermLlamadasColgar, "Terminar la llamada que tienes (o cualquiera, si supervisas)"},
	{PermLlamadasConfigurar, "Encender y configurar las llamadas de WhatsApp de un número (cola, horario, cuánto suena, fuera de horario)"},
	{PermLlamadasContestar, "Recibir el timbre de las llamadas de WhatsApp en el panel y contestarlas"},
	{PermLlamadasDesbloquearNumero, "Dejar que un número rechazado por llamar muchas veces seguidas vuelva a llamar"},
	{PermLlamadasDescartarDevolucion, "Cerrar una llamada «por devolver» sin llamar, con motivo"},
	{PermLlamadasLlamar, "Llamar por WhatsApp al contacto de una conversación que dio permiso (devolver la llamada); tiene coste"},
	{PermLlamadasRechazar, "Dejar de recibir una llamada que suena; si supervisas, rechazarla para todos"},
	{PermLlamadasSolicitarPermiso, "Pedir al contacto de una conversación permiso para llamarlo por WhatsApp"},
	{PermLlamadasVer, "Ver las llamadas de las conversaciones que ves y la lista «Por devolver»"},
	{PermManualesEditar, "Crear, editar, activar y desactivar artículos de la biblioteca de manuales"},
	{PermManualesRevocarEnlace, "Revocar el enlace público de un manual enviado a un cliente"},
	{PermManualesVer, "Buscar y leer la biblioteca de manuales y sus sugerencias para una conversación"},
	{PermMensajeriaAsistenteConfigurar, "Configurar el asistente de IA de la empresa (proveedor, URL, clave, modelo, fuentes y tope de tokens) y ver su uso"},
	{PermMensajeriaConexionMeta, "Configurar la conexión con Meta de la instalación (app de Meta propia o servicio central) para conectar números de WhatsApp con QR"},
	{PermMensajeriaConfigurar, "Configurar los canales de mensajería de una empresa (WhatsApp: número, credenciales y plantillas aprobadas)"},
	{PermMensajeriaEnviar, "Pedir avisos por la mensajería de Iris y consultar su estado (lo usa Argos con su token de integración)"},
	{PermMensajeriaRegistrarConsentimiento, "Registrar el permiso de contacto (acepta o baja) de un cliente de Argos por un canal"},
	{PermMensajeriaVer, "Ver las plantillas de mensajería vigentes y en qué canales están aprobadas"},
	{PermOrdenesActivarServicio, "Pedir a Argos que aprovisione y active el servicio de una instalación (FTTH o wireless; el técnico solo en sus órdenes en curso; con la orden cerrada, solo un agente)"},
	{PermOrdenesAnotarClaveEquipo, "Anotar al cerrar el usuario y la clave de los equipos del cliente (antena, router, ONU) para Argos, o saltar el paso con motivo (el técnico solo en sus órdenes en sitio). La clave nunca se muestra"},
	{PermOrdenesAnotarTV, "Escribir en la orden de instalación el usuario y la contraseña de TV del cliente (opcionales; el técnico solo en sus órdenes en sitio). La contraseña nunca se muestra"},
	{PermOrdenesAplicarDatosArgos, "Aplicar a una orden abierta los datos nuevos de Argos (dirección, coordenadas, referencia y contacto) tras el aviso «Dato de Argos cambió»"},
	{PermOrdenesAsignar, "Asignar órdenes de trabajo a un técnico o cuadrilla"},
	{PermOrdenesAsignarForm, "Agregar formularios (plantillas) a una orden o quitarlos mientras no tengan respuestas"},
	{PermOrdenesCambiarPlan, "Cambiar el plan de una instalación antes de activarla (entre los permitidos, con motivo; el técnico solo en sus órdenes en sitio; despacho y supervisor desde el panel)"},
	{PermOrdenesCambiarTitular, "Registrar la identidad del titular de una instalación, cambiar el titular antes de activar (con la foto del documento) y tomar la firma del contrato regenerado (el técnico solo en sus órdenes en sitio)"},
	{PermOrdenesCancelar, "Cancelar órdenes de trabajo"},
	{PermOrdenesCerrar, "Cerrar órdenes de trabajo con su checklist, equipos, firma y adjuntos"},
	{PermOrdenesCerrarSinActivacion, "Cerrar con motivo una instalación sin la activación lista cuando la empresa la exige (supervisor)"},
	{PermOrdenesCobroEditarMonto, "Cambiar el precio del cobro de la instalación que trae la plantilla, con motivo auditado"},
	{PermOrdenesCompletarDatos, "Completar los datos que falten del titular y del lugar de una instalación antes de activarla (el técnico solo en sus órdenes en sitio; despacho y supervisor desde el panel)"},
	{PermOrdenesCrear, "Crear órdenes de trabajo (también desde un ticket)"},
	{PermOrdenesCrearCambioTipo, "Pedir el cambio de tipo de un servicio (abre una orden de cambio de tipo con el plan destino y su precio de Argos) y ver ese precio en la orden"},
	{PermOrdenesDeclararPerdida, "Declarar perdido un equipo en comodato que no se pudo recuperar (solo con Argos anterior a 0.12.0; desde 0.12.0 lo decide una persona en Argos)"},
	{PermOrdenesDescartarDatosArgos, "Descartar el aviso «Dato de Argos cambió» de una orden sin cambiar sus datos"},
	{PermOrdenesFallar, "Marcar una orden como fallida con su motivo"},
	{PermOrdenesIgualarAsignacion, "Igualar la asignación (técnico y cuadrilla) de una orden y su ticket, en el sentido que se elija"},
	{PermOrdenesIniciarCamino, "Marcar una orden en camino"},
	{PermOrdenesListarTodos, "Por token de API o de integración: listar las órdenes de la empresa sin filtrar por cliente (sin él, GET /ordenes por token exige clienteId). No cambia nada en el panel ni en la app de campo"},
	{PermOrdenesLlegar, "Marcar la llegada al sitio de una orden"},
	{PermOrdenesPausar, "Pausar una orden en camino o en sitio, con su motivo"},
	{PermOrdenesProgramar, "Programar órdenes pendientes (técnico y fecha)"},
	{PermOrdenesReabrir, "Reabrir órdenes fallidas o canceladas"},
	{PermOrdenesReanudar, "Reanudar una orden pausada"},
	{PermOrdenesReemplazarClaveEquipo, "Reenviar a Argos la clave de un equipo que Argos rechazó porque tiene otro aparato en ese rol, reemplazándolo (con motivo)"},
	{PermOrdenesReenviarBienvenida, "Reenviar el mensaje de bienvenida del servicio desde la orden"},
	{PermOrdenesRegistrar, "Registrar el trabajo de una orden: checklist, notas, materiales, equipos, firma y adjuntos"},
	{PermOrdenesRegistrarCobro, "Registrar el cobro de la instalación desde la orden (factura única en Argos, nunca Q0)"},
	{PermOrdenesReintentarTV, "Reintentar solo el alta de la TV cuando falló en el sistema de TV, sin repetir la activación (el técnico solo en sus órdenes abiertas; un agente también con la orden cerrada)"},
	{PermOrdenesReprogramar, "Reprogramar órdenes (nueva fecha o técnico)"},
	{PermOrdenesTomar, "Tomar para ti una orden libre (sin técnico) de tu zona o cuadrilla, si la empresa lo permite"},
	{PermOrdenesValidarIdentidad, "Validar desde el panel la identidad del titular de una instalación (supervisor, con motivo): solo permite activar, nunca cambia el titular"},
	{PermOrdenesVer, "Ver órdenes de trabajo (según el alcance) y su historial"},
	{PermOrdenesVerPropias, "Ver solo las órdenes de trabajo asignadas a uno mismo (técnico)"},
	{PermPermisosVer, "Ver el catálogo de permisos"},
	{PermPlantillasActivar, "Activar una plantilla de formulario"},
	{PermPlantillasCrear, "Crear plantillas de formulario (checklist)"},
	{PermPlantillasDesactivar, "Desactivar una plantilla de formulario (deja de ofrecerse; los formularios ya agregados siguen)"},
	{PermPlantillasEditar, "Editar plantillas de formulario (con uso, crea una versión nueva)"},
	{PermPlantillasVer, "Ver las plantillas de formulario y sus versiones"},
	{PermPlantillasWhatsAppBorrar, "Borrar plantillas de WhatsApp (también en Meta)"},
	{PermPlantillasWhatsAppCrear, "Crear plantillas de WhatsApp y enviarlas a Meta"},
	{PermPlantillasWhatsAppEditar, "Editar plantillas de WhatsApp, decidir dónde se usan y cambiar sus ajustes"},
	{PermPlantillasWhatsAppLeerIntegracion, "Leer las plantillas de WhatsApp que puede usar una empresa (lo usa Argos con su token de integración; no edita nada)"},
	{PermPlantillasWhatsAppSincronizar, "Sincronizar con Meta las plantillas de WhatsApp de una cuenta"},
	{PermPlantillasWhatsAppVer, "Ver las plantillas de WhatsApp de las cuentas de la empresa, su estado en Meta y su historial"},
	{PermPortalEmitir, "Emitir tickets de acceso al portal de soporte para un cliente de Argos (lo usa Argos con su token de integración)"},
	{PermPortalArgosConfirmarSolucion, "Portal de Argos: el cliente confirma la solución de su ticket (solo el token_portal de Argos)"},
	{PermPortalArgosCrearTicket, "Portal de Argos: el cliente abre un ticket (solo el token_portal de Argos)"},
	{PermPortalArgosResponderTicket, "Portal de Argos: el cliente escribe en su ticket (solo el token_portal de Argos)"},
	{PermPortalArgosSolicitarServicio, "Portal de Argos: el cliente pide un servicio, que llega a ventas como prospecto (solo el token_portal de Argos)"},
	{PermPortalArgosVerSolicitudes, "Portal de Argos: el cliente ve sus solicitudes de servicio (solo el token_portal de Argos)"},
	{PermPortalArgosVerTickets, "Portal de Argos: el cliente ve sus tickets y categorías (solo el token_portal de Argos)"},
	{PermProspectosAsignar, "Asignar un prospecto a un vendedor"},
	{PermProspectosCompletarTareaArgos, "Marcar hecha la tarea «Abrir en Argos» de una solicitud del portal de Argos ganada (cambio de plan, traslado u otro)"},
	{PermProspectosConfigurarSolicitudes, "Configurar las solicitudes del portal de Argos de la empresa (exigir contrato para ganar un cambio de plan)"},
	{PermProspectosContactar, "Marcar un prospecto como contactado"},
	{PermProspectosCrear, "Registrar prospectos (panel, web, referidos…)"},
	{PermProspectosEditar, "Editar los datos de un prospecto"},
	{PermProspectosGanar, "Ganar un prospecto: alta del cliente y el servicio en Argos y orden de instalación"},
	{PermProspectosPerder, "Marcar un prospecto como perdido, con motivo"},
	{PermProspectosReabrir, "Reabrir un prospecto perdido"},
	{PermProspectosRegistrarActividad, "Registrar llamadas, visitas y notas de un prospecto"},
	{PermProspectosRegistrarIntegracion, "Registrar prospectos desde Argos (lo usa Argos con su token de integración; no lee ni edita prospectos)"},
	{PermProspectosVer, "Ver prospectos, su embudo, actividades, cotizaciones y contratos (según el alcance)"},
	{PermReportesVer, "Ver los reportes de SLA, resolución, órdenes por técnico, primera visita y reincidencias (según el alcance; también en CSV)"},
	{PermRolesActivar, "Volver a activar un rol propio desactivado"},
	{PermRolesCrear, "Crear roles propios eligiendo sus permisos (solo los que tienes sin límite de alcance)"},
	{PermRolesDesactivar, "Desactivar un rol propio: deja de dar permisos y de poder asignarse (los roles base no)"},
	{PermRolesEditar, "Editar el nombre, la descripción y los permisos de un rol propio (los roles base no)"},
	{PermRolesVer, "Ver roles y sus permisos"},
	{PermRutasProponer, "Proponer la ruta del día de un técnico (orden de visita con OSRM y las ventanas de cita)"},
	{PermRutasPublicar, "Publicar la ruta del día de un técnico (la recibe en la app de campo)"},
	{PermRutasVer, "Ver las rutas del día: propuesta, publicada y el recorrido real (según el alcance)"},
	{PermSeguridadConfigurar, "Exigir o no la verificación en dos pasos (MFA) a los administradores que entran con contraseña"},
	{PermSeguridadVer, "Ver los ajustes de seguridad del acceso (si se exige MFA a los administradores) y cuántos administradores no lo tienen"},
	{PermServiciosCambiarWifi, "Cambiar el nombre o la clave del Wi-Fi del equipo del cliente desde la orden o el ticket (el técnico solo en sus órdenes en curso; la clave nunca se guarda)"},
	{PermServiciosVerEquipo, "Ver el estado del equipo del cliente (en línea, señal) desde la orden, el ticket o la conversación"},
	{PermServiciosVerRed, "Ver los datos de red de los servicios de Argos: IP, prefijos IPv6, usuario PPPoE, tipo de conexión, router y planta (el técnico, solo en sus órdenes)"},
	{PermServiciosVerUbicacion, "Ver la dirección, la referencia, las coordenadas y el contacto en sitio de los servicios de Argos (el técnico, solo en sus órdenes)"},
	{PermServidorIAAdministrar, "Administrar el servidor de IA de la instalación: enlazarlo, activarlo, probarlo, rotar sus credenciales, elegir qué empresas lo usan y desactivarlo (solo con todas las empresas)"},
	{PermServidorIAVer, "Ver el servidor de IA de la instalación: estado, versión, GPU y modelos (solo con todas las empresas)"},
	{PermServidorIAVerUso, "Ver el uso que tu empresa hace del servidor de IA y su estado general"},
	{PermSistemaRecalcularAlmacenamiento, "Volver a medir ahora el uso de almacenamiento (volúmenes, adjuntos, base y Redis); uno a la vez y auditado"},
	{PermSistemaVerAlmacenamiento, "Ver el uso de almacenamiento de la instalación: volúmenes, adjuntos por tipo, base de datos y Redis"},
	{PermSistemaVerSalud, "Ver la salud del sistema: API, base, Redis, colas, eventos, procesos, respaldos y el servidor (botón «Sistema» del encabezado)"},
	{PermSSOEmitir, "Pedir un ticket de autologin («Ver en Iris») para abrir un ticket, una orden o un prospecto (lo usa Argos con el token del canje)"},
	{PermTicketsAsignar, "Asignar tickets a un usuario o a una cuadrilla"},
	{PermTicketsCerrar, "Cerrar tickets (sin resolver, con motivo)"},
	{PermTicketsConfigurarCaidas, "Cambiar cuántas caídas de un servicio abren un ticket y cuándo Iris avisa una posible falla general"},
	{PermTicketsCrear, "Crear tickets de soporte"},
	{PermTicketsCrearOrden, "Crear la orden de trabajo de un ticket ya asignada (y programada si se elige fecha) en un paso"},
	{PermTicketsEscalar, "Escalar tickets (subir prioridad o nivel)"},
	{PermTicketsFusionar, "Fusionar un ticket duplicado en otro"},
	{PermTicketsListarTodos, "Por token de API o de integración: listar los tickets de la empresa sin filtrar por cliente (sin él, GET /tickets por token exige clienteId). No cambia nada en el panel"},
	{PermTicketsNotaInterna, "Agregar notas internas a un ticket"},
	{PermTicketsPonerEnEspera, "Poner tickets en espera (pausa el SLA de resolución)"},
	{PermTicketsReabrir, "Reabrir tickets resueltos"},
	{PermTicketsReanudar, "Reanudar tickets en espera"},
	{PermTicketsResolver, "Resolver tickets con su solución"},
	{PermTicketsResponder, "Responder al cliente en un ticket (mensaje público)"},
	{PermTicketsVer, "Ver tickets, su conversación, historial, categorías y SLA"},
	{PermTicketsVerNotas, "Ver las notas internas de los tickets"},
	{PermTokensCrear, "Crear tokens de API (iris_pat_) para un usuario"},
	{PermTokensEliminar, "Eliminar tokens de API revocados o vencidos (quedan en la auditoría; su hash se borra)"},
	{PermTokensRevocar, "Revocar tokens de API"},
	{PermTokensVer, "Ver tokens de API (nunca el valor)"},
	{PermUsuariosAsignarEmpresa, "Asignar a un usuario una empresa en que operar (solo empresas en que operas tú)"},
	{PermUsuariosAsignarRol, "Asignar un rol a un usuario, con alcance opcional por zona o cuadrilla"},
	{PermUsuariosCerrarSesiones, "Cerrar las sesiones activas de otro usuario (una o todas)"},
	{PermUsuariosCrear, "Crear usuarios y asignarles roles"},
	{PermUsuariosDesactivar, "Desactivar usuarios (no se borran)"},
	{PermUsuariosEditar, "Editar usuarios, su contraseña y sus roles"},
	{PermUsuariosQuitarEmpresa, "Quitar a un usuario una empresa (solo empresas en que operas tú)"},
	{PermUsuariosQuitarRol, "Quitar un rol (o una asignación con alcance) a un usuario"},
	{PermUsuariosReiniciarMFA, "Reiniciar el MFA de otro usuario (borra su TOTP y cierra sus sesiones)"},
	{PermUsuariosRestablecerContrasena, "Restablecer la contraseña de otro usuario (le pone una temporal y cierra sus sesiones)"},
	{PermUsuariosVer, "Ver y buscar usuarios"},
	{PermVozConfigurar, "Configurar la voz de la empresa: duración máxima de una llamada y a quién le suena primero"},
}

// DefRol es un rol base. Permisos nil = todos los del catálogo (admin).
type DefRol struct {
	Codigo      string
	Nombre      string
	Descripcion string
	Todos       bool
	Permisos    []Permiso
}

// permisosTickets son todos los de soporte (rol soporte y supervisor).
var permisosTickets = []Permiso{
	PermTicketsVer, PermTicketsCrear, PermTicketsAsignar, PermTicketsResponder, PermTicketsNotaInterna,
	PermTicketsEscalar, PermTicketsPonerEnEspera, PermTicketsReanudar, PermTicketsResolver,
	PermTicketsReabrir, PermTicketsCerrar, PermTicketsFusionar, PermTicketsVerNotas,
}

// permisosOrdenes son todos los de órdenes de trabajo (despacho, supervisor).
var permisosOrdenes = []Permiso{
	PermOrdenesVer, PermOrdenesVerPropias, PermOrdenesCrear, PermOrdenesAsignar, PermOrdenesProgramar,
	PermOrdenesReprogramar, PermOrdenesIniciarCamino, PermOrdenesLlegar, PermOrdenesRegistrar,
	PermOrdenesCerrar, PermOrdenesFallar, PermOrdenesCancelar, PermOrdenesReabrir, PermCampoSincronizar,
	PermOrdenesAsignarForm, PermOrdenesPausar, PermOrdenesReanudar, PermPlantillasVer,
	PermTicketsCrearOrden, PermOrdenesIgualarAsignacion, PermOrdenesAplicarDatosArgos, PermOrdenesDescartarDatosArgos,
	// 0.9.0 §12 (B12, B15, B16): activar, equipo, Wi-Fi, bienvenida y cobro de la instalación.
	PermOrdenesActivarServicio, PermServiciosVerEquipo, PermServiciosCambiarWifi, PermOrdenesReenviarBienvenida, PermOrdenesRegistrarCobro,
	// 0.16.0 §14: claves de los equipos del cliente.
	PermOrdenesAnotarClaveEquipo,
	// 0.17.0 §12.2: TV en la orden.
	PermOrdenesAnotarTV, PermOrdenesReintentarTV,
}

// permisosPlantillas son los de administrar plantillas de formulario (supervisor).
var permisosPlantillas = []Permiso{PermPlantillasCrear, PermPlantillasEditar, PermPlantillasActivar, PermPlantillasDesactivar}

// permisosAgenda son todos los de agenda (supervisor).
var permisosAgenda = []Permiso{
	PermAgendaVer, PermAgendaCrearZona, PermAgendaEditarZona, PermAgendaActivarZona, PermAgendaDesactivarZona,
	PermAgendaCrearCuadrilla, PermAgendaEditarCuadrilla, PermAgendaActivarCuadrilla, PermAgendaDesactivarCuadrilla,
	PermAgendaCrearTecnico, PermAgendaEditarTecnico, PermAgendaActivarTecnico, PermAgendaDesactivarTecnico,
	PermAgendaFijarTurnos, PermAgendaFijarCapacidad, PermAgendaRegistrarAusencia, PermAgendaAnularAusencia,
	PermCampoVerPosiciones, PermCampoVerActividad, PermAgendaCrearTarea, PermAgendaCompletarTarea, PermAgendaAnularTarea,
}

// permisosRutas son los de rutas del día (despacho, supervisor).
var permisosRutas = []Permiso{PermRutasVer, PermRutasProponer, PermRutasPublicar}

// permisosAtencion son los de atender conversaciones con clientes (despacho, ventas, soporte y
// supervisor); cada rol suma los suyos (contratos/conversaciones.md §4).
var permisosAtencion = []Permiso{PermConversacionesVer, PermConversacionesResponder, PermConversacionesTomar, PermConversacionesPasar,
	PermConversacionesEtiquetar, PermConversacionesCategorizar, PermConversacionesPausarAsistente, PermConversacionesResolver, PermManualesVer, PermConversacionesSugerencias, PermIntegracionesAbrirArgos,
	PermConversacionesElegirCliente,
	// Llamadas de WhatsApp en el panel (contratos/voz.md §8.2).
	PermLlamadasVer, PermLlamadasContestar, PermLlamadasRechazar, PermLlamadasColgar, PermLlamadasAnotar}

// permisosComercial son todos los del seguimiento comercial (ventas, supervisor) salvo
// factibilidad.configurar (umbrales de la empresa: supervisor y admin).
var permisosComercial = []Permiso{
	PermProspectosVer, PermProspectosCrear, PermProspectosEditar, PermProspectosAsignar, PermProspectosContactar,
	PermProspectosRegistrarActividad, PermProspectosPerder, PermProspectosReabrir, PermProspectosGanar,
	PermProspectosCompletarTareaArgos, PermFactibilidadEvaluar, PermCotizacionesCrear, PermCotizacionesAceptar, PermContratosCrear, PermContratosFirmar,
}

// RolesBase son los roles que crea y mantiene el seed (CLAUDE.md §8). Sus permisos se
// sincronizan en cada `iris migrar`: lo que no está aquí se les quita.
var RolesBase = []DefRol{
	{Codigo: "admin", Nombre: "Administrador", Descripcion: "Todos los permisos", Todos: true},
	{Codigo: "supervisor", Nombre: "Supervisor", Descripcion: "Supervisa soporte, campo y despacho",
		Permisos: append([]Permiso{PermUsuariosVer, PermRolesVer, PermPermisosVer, PermTokensVer,
			PermClientesVer, PermClientesDirectorio, PermClientesEstadoCuenta, PermServiciosVerRed, PermServiciosVerUbicacion, PermIntegracionesVer, PermEmpresasVer,
			PermAdjuntosSubir, PermAdjuntosVer, PermIntegracionesReintentar, PermIntegracionesResolverPendiente, PermIntegracionesVerPendientes,
			PermIntegracionesConfirmarCobro,
			PermTicketsConfigurarCaidas,
			PermBuzonesVer, PermBuzonesCrear, PermBuzonesEditar, PermBuzonesActivar, PermBuzonesDesactivar,
			PermChatVer, PermChatEnviar, PermChatSupervisar,
			PermLlamadasConfigurar, PermLlamadasDescartarDevolucion, PermLlamadasSolicitarPermiso, PermLlamadasLlamar, PermLlamadasDesbloquearNumero,
			PermCentralitaAsignarExtension, PermCentralitaLlamar, PermCentralitaTransferir,
			PermConversacionesSupervisar, PermConversacionesAsignar, PermConversacionesTransferir, PermConversacionesAsociar,
			PermConversacionesRegistrarBoleta, PermConversacionesRegistrarPromesa, PermConversacionesRegistrarGestionCobro, PermConversacionesConfigurar, PermCanalesConfigurar, PermManualesEditar, PermManualesRevocarEnlace,
			PermActividadVer, PermConversacionesIniciar, PermPlantillasWhatsAppVer, PermPlantillasWhatsAppSincronizar, PermCuadrillasAsignarJefe,
			PermOrdenesDeclararPerdida},
			slices.Concat(permisosAtencion, permisosTickets, permisosOrdenes, permisosAgenda, permisosRutas, permisosPlantillas, permisosComercial,
				[]Permiso{PermFactibilidadConfigurar, PermProspectosConfigurarSolicitudes, PermFactibilidadRegistrarManual, PermReportesVer, PermEncuestasVer, PermEncuestasCompartir,
					PermOrdenesValidarIdentidad, PermOrdenesCerrarSinActivacion, PermOrdenesCrearCambioTipo, PermOrdenesCobroEditarMonto, PermOrdenesReemplazarClaveEquipo,
					// Paso «Confirmar titular y plan» desde el panel (0.10.0 §3.4, «Quién»): completar datos y cambiar el plan.
					PermOrdenesCompletarDatos, PermOrdenesCambiarPlan})...)},
	{Codigo: "despacho", Nombre: "Despacho", Descripcion: "Programa órdenes y rutas",
		Permisos: append([]Permiso{PermUsuariosVer,
			PermClientesVer, PermServiciosVerUbicacion, PermAdjuntosSubir, PermAdjuntosVer, PermIntegracionesVerPendientes,
			PermTicketsVer, PermTicketsCrear, PermTicketsAsignar, PermTicketsNotaInterna, PermTicketsVerNotas,
			PermAgendaVer, PermAgendaFijarTurnos, PermAgendaRegistrarAusencia, PermAgendaAnularAusencia,
			PermAgendaCrearTarea, PermAgendaCompletarTarea, PermAgendaAnularTarea,
			PermCampoVerPosiciones, PermCampoVerActividad, PermChatVer, PermChatEnviar, PermCentralitaLlamar, PermCentralitaTransferir,
			// Paso «Confirmar titular y plan» desde el panel (0.10.0 §3.4, «Quién»).
			PermOrdenesCompletarDatos, PermOrdenesCambiarPlan},
			slices.Concat(permisosOrdenes, permisosRutas, permisosAtencion)...)},
	{Codigo: "tecnico", Nombre: "Técnico", Descripcion: "Trabaja órdenes en campo",
		// servicios.ver_red y servicios.ver_ubicacion: solo en los servicios de sus órdenes (alcance de
		// ordenes.ver_propias), contrato argosisp.md §2.4.
		Permisos: []Permiso{PermClientesVer, PermServiciosVerRed, PermServiciosVerUbicacion, PermAdjuntosSubir, PermAdjuntosVer,
			PermOrdenesVerPropias, PermOrdenesIniciarCamino, PermOrdenesLlegar, PermOrdenesRegistrar,
			PermOrdenesCerrar, PermOrdenesFallar, PermCampoSincronizar, PermCampoRegistrarPosiciones,
			PermOrdenesPausar, PermOrdenesReanudar, PermPlantillasVer, PermFactibilidadRegistrarManual,
			PermCampoVerBodega, PermCampoRecibirTraslado, PermChatVer, PermChatEnviar,
			PermAgendaCrearTarea, PermAgendaCompletarTarea, PermAgendaAnularTarea, PermOrdenesTomar,
			// El técnico llama por la empresa o desde su celular (E4c); no transfiere.
			PermCentralitaLlamar,
			// Paso «Confirmar titular y plan» (0.10.0 §3.4): solo en sus órdenes en sitio.
			PermOrdenesCambiarTitular, PermOrdenesCompletarDatos, PermOrdenesCambiarPlan,
			// Activación, equipo y Wi-Fi (0.9.0 §12): solo en sus órdenes en curso.
			PermOrdenesActivarServicio, PermServiciosVerEquipo, PermServiciosCambiarWifi,
			// Claves de los equipos del cliente (0.16.0 §14): solo en sus órdenes en sitio.
			PermOrdenesAnotarClaveEquipo,
			// TV en la orden (0.17.0 §12.2): anotar en sitio y reintentar con la orden abierta.
			PermOrdenesAnotarTV, PermOrdenesReintentarTV}},
	{Codigo: "soporte", Nombre: "Soporte", Descripcion: "Atiende tickets",
		Permisos: append([]Permiso{PermUsuariosVer,
			PermClientesVer, PermClientesEstadoCuenta, PermServiciosVerRed, PermServiciosVerUbicacion, PermAdjuntosSubir, PermAdjuntosVer, PermEncuestasVer, PermEncuestasCompartir,
			PermChatVer, PermChatEnviar, PermConversacionesTransferir, PermConversacionesAsociar, PermLlamadasDescartarDevolucion, PermLlamadasSolicitarPermiso,
			PermConversacionesRegistrarBoleta, PermConversacionesRegistrarPromesa, PermConversacionesRegistrarGestionCobro, PermConversacionesIniciar, PermCentralitaLlamar, PermCentralitaTransferir,
			PermPlantillasWhatsAppVer, PermPlantillasWhatsAppSincronizar,
			// Equipo y Wi-Fi del cliente desde el ticket (0.9.0 §12.3 y §12.4).
			PermServiciosVerEquipo, PermServiciosCambiarWifi},
			slices.Concat(permisosTickets, permisosAtencion)...)},
	{Codigo: "ventas", Nombre: "Ventas", Descripcion: "Seguimiento comercial",
		Permisos: append([]Permiso{PermClientesVer, PermClientesEstadoCuenta, PermServiciosVerUbicacion, PermAdjuntosVer, PermAdjuntosSubir, PermAgendaVer,
			PermConversacionesTransferir, PermConversacionesAsociar, PermConversacionesIniciar, PermLlamadasDescartarDevolucion, PermLlamadasSolicitarPermiso,
			PermCentralitaLlamar, PermCentralitaTransferir},
			slices.Concat(permisosComercial, permisosAtencion)...)},
	{Codigo: "lectura", Nombre: "Lectura", Descripcion: "Solo consulta",
		Permisos: []Permiso{PermUsuariosVer, PermRolesVer, PermPermisosVer,
			PermClientesVer, PermTicketsVer, PermOrdenesVer, PermAgendaVer, PermRutasVer, PermProspectosVer,
			PermReportesVer, PermChatVer, PermConversacionesVer, PermManualesVer, PermLlamadasVer}},
	// Caja (contrato argosisp.md 0.7.0 §7.7, pedido B3): aprueba y rechaza las boletas de las
	// conversaciones que ve (las de sus colas o donde la mencionan). El permiso real lo decide Argos
	// con su usuario de Argos vinculado. Es el único rol base, además de admin, con boletas.aprobar y
	// boletas.rechazar: un despliegue no le da poder de caja a nadie; quien lo necesite recibe este rol.
	{Codigo: "caja", Nombre: "Caja", Descripcion: "Aprueba y rechaza boletas de pago desde las conversaciones",
		Permisos: []Permiso{PermUsuariosVer, PermClientesVer, PermClientesEstadoCuenta, PermAdjuntosVer, PermConversacionesVer,
			PermManualesVer, PermBoletasAprobar, PermBoletasRechazar, PermIntegracionesAbrirArgos, PermConversacionesRegistrarGestionCobro}},
	// Roles de los usuarios de tipo integración (decisión del líder): el token que Iris entrega
	// a cada sistema (iris integracion crear) lleva solo lo de su contrato.
	//  - Argos: tickets.ver, tickets.crear, ordenes.ver y sso.emitir (contratos/argosisp.md §1.2).
	//    portal.emitir NO es
	//    del §1.2: es el pedido A9 (botón «Soporte» del portal de Argos), propuesto por Iris y
	//    pendiente de acordar con Argos; se deja por decisión del líder.
	//  - Horus: tickets.ver y tickets.crear (contratos/horus.md §1.2); sso.emitir cuando exista.
	{Codigo: "integracion_argos", Nombre: "Integración Argos", Descripcion: "Token de ArgosISP en Iris (contrato §1.2 y pedido A9 propuesto)",
		Permisos: []Permiso{PermTicketsVer, PermTicketsCrear, PermOrdenesVer, PermPortalEmitir, PermSSOEmitir,
			// Mensajería (contrato 0.6.0 §1.2 y §6): avisos, permisos de contacto y plantillas.
			PermMensajeriaEnviar, PermMensajeriaRegistrarConsentimiento, PermMensajeriaVer,
			// Prospectos registrados desde Argos (contrato 0.10.0 §3.6, A44): solo registrar.
			PermProspectosRegistrarIntegracion,
			// Capacidades de su conector (0.14.2 §4.3); nunca integraciones.ver.
			PermIntegracionesVerCapacidades,
			// Portal del cliente de Argos (0.9.0 §11): solo los usa el token_portal, recortado a estos.
			PermPortalArgosVerTickets, PermPortalArgosCrearTicket, PermPortalArgosResponderTicket,
			PermPortalArgosConfirmarSolucion, PermPortalArgosSolicitarServicio, PermPortalArgosVerSolicitudes,
			// Bodega de cuadrilla (0.11.0 §3.9): conciliar la cuadrilla.
			PermCuadrillasLeerIntegracion,
			// Equipos del cliente (0.14.0 §3.10): verificar cambios e intentos.
			PermAdjuntosVerificarIntegracion,
			// Plantillas de WhatsApp que puede usar cada empresa (contrato 0.13.0 §6.7, B32): solo leer.
			PermPlantillasWhatsAppLeerIntegracion}},
	{Codigo: "integracion_horus", Nombre: "Integración Horus", Descripcion: "Token de Horus Flow en Iris (contrato §1.2)",
		Permisos: []Permiso{PermTicketsVer, PermTicketsCrear}},
}

// PermisosDeRol devuelve los permisos efectivos de un rol base. «Todos» (admin) no incluye
// portal_argos.*: solo los lleva integracion_argos y solo se ejercen con el token_portal.
func (r DefRol) PermisosDeRol() []Permiso {
	if r.Todos {
		return slices.DeleteFunc(CodigosPermisos(), func(p Permiso) bool { return strings.HasPrefix(string(p), "portal_argos.") })
	}
	return r.Permisos
}

// CodigosPermisos devuelve los códigos del catálogo.
func CodigosPermisos() []Permiso {
	salida := make([]Permiso, 0, len(Catalogo))
	for _, p := range Catalogo {
		salida = append(salida, p.Codigo)
	}
	return salida
}

// EsPermiso indica si el código está en el catálogo.
func EsPermiso(codigo string) bool {
	return slices.ContainsFunc(Catalogo, func(p DefPermiso) bool { return string(p.Codigo) == codigo })
}

// DescripcionPermiso devuelve la descripción de un permiso del catálogo.
func DescripcionPermiso(codigo Permiso) string {
	for _, p := range Catalogo {
		if p.Codigo == codigo {
			return p.Descripcion
		}
	}
	return ""
}

// Schema publica Permiso como componente con enum en el OpenAPI (huma.SchemaProvider).
func (Permiso) Schema(r huma.Registry) *huma.Schema {
	const nombre = "Permiso"
	if _, ok := r.Map()[nombre]; !ok {
		enum := make([]any, 0, len(Catalogo))
		for _, p := range CodigosPermisos() {
			enum = append(enum, string(p))
		}
		r.Map()[nombre] = &huma.Schema{
			Type:        huma.TypeString,
			Title:       nombre,
			Description: "Permiso del ACL: nombre de la acción (`modulo.verbo`). Catálogo en internal/nucleo/permisos.go.",
			Enum:        enum,
		}
	}
	return &huma.Schema{Ref: "#/components/schemas/" + nombre}
}

// modulosPermiso agrupa los permisos por el prefijo de su código (`modulo.verbo`) en los módulos
// que ve el administrador al armar un rol: código del módulo y nombre legible.
var modulosPermiso = map[string][2]string{
	"tickets": {"soporte", "Soporte (tickets)"}, "buzones": {"soporte", "Soporte (tickets)"},
	"encuestas": {"encuestas", "Encuestas"},
	"ordenes":   {"ordenes", "Órdenes de trabajo"}, "plantillas": {"ordenes", "Órdenes de trabajo"},
	"adjuntos": {"ordenes", "Órdenes de trabajo"},
	"campo":    {"campo", "App de campo"},
	"chat":     {"chat", "Chat del equipo"},
	"agenda":   {"agenda", "Agenda y rutas"}, "rutas": {"agenda", "Agenda y rutas"},
	"prospectos": {"comercial", "Comercial"}, "factibilidad": {"comercial", "Comercial"},
	"cotizaciones": {"comercial", "Comercial"}, "contratos": {"comercial", "Comercial"},
	"reportes": {"reportes", "Reportes"},
	"clientes": {"integraciones", "Argos e integraciones"}, "integraciones": {"integraciones", "Argos e integraciones"},
	"portal": {"integraciones", "Argos e integraciones"}, "portal_argos": {"integraciones", "Argos e integraciones"}, "sso": {"integraciones", "Argos e integraciones"},
	"servidor_ia": {"integraciones", "Argos e integraciones"},
	"usuarios":    {"usuarios", "Usuarios y accesos"}, "accesos": {"usuarios", "Usuarios y accesos"},
	"tokens": {"usuarios", "Usuarios y accesos"},
	"roles":  {"roles", "Roles y permisos"}, "permisos": {"roles", "Roles y permisos"},
	"empresas":   {"empresas", "Empresas"},
	"sistema":    {"sistema", "Sistema"},
	"mensajeria": {"mensajeria", "Mensajería"}, "plantillas_whatsapp": {"mensajeria", "Mensajería"},
	"conversaciones": {"conversaciones", "Conversaciones con clientes"}, "canales": {"conversaciones", "Conversaciones con clientes"},
	"manuales": {"conversaciones", "Conversaciones con clientes"},
}

// ModuloDe devuelve el módulo (código y nombre legible) de un permiso.
func ModuloDe(p Permiso) (codigo, nombre string) {
	prefijo, _, _ := strings.Cut(string(p), ".")
	if m, ok := modulosPermiso[prefijo]; ok {
		return m[0], m[1]
	}
	return "otros", "Otros"
}

// RolAsistenteIA es el rol interno del asistente de IA cuando atiende solo (mensajería,
// contratos/conversaciones.md §17.7). No está en RolesBase ni en nucleo.roles: no se puede asignar a
// una persona, a un token ni a una integración, y su código no se puede usar en un rol propio. Solo
// lo lleva el actor asistente_ia (contexto.ComoAsistenteIA).
const RolAsistenteIA = "asistente_ia"

// PermisosAsistenteIA son los permisos del rol interno asistente_ia: responder, crear tickets,
// registrar la boleta, pedir la promesa y pedir la reconexión temporal. Nada de configuración, de
// aprobar o rechazar boletas, de supervisar ni de ver otras empresas; crear y programar órdenes
// llegará con agendar_visita. Cada herramienta exige además su acción encendida en el perfil vigente.
// PermisosAsistenteVisitas: lo que el rol asistente_ia suma para agendar una visita (crear la orden y
// programarla, conversaciones.md §17.10). No van en el contexto de cada turno: solo los llevan las
// herramientas de visita, y solo con la acción agendar_visita encendida en el perfil vigente.
func PermisosAsistenteVisitas() []Permiso {
	// tickets.ver: campo lee el ticket del que nace la orden (hereda su cliente, servicio y zona).
	// ordenes.ver: programar toma la orden que acaba de crear.
	return []Permiso{PermOrdenesCrear, PermOrdenesProgramar, PermOrdenesVer, PermTicketsVer}
}

// PermisosAsistenteVentas: lo que el rol asistente_ia suma para vender (registrar al interesado como
// prospecto, guardar su ubicación, evaluar la factibilidad y leer los planes de lista;
// .claude/integration/asistente-ventas.md). Como los de visitas, no van en el contexto de cada
// turno: solo los llevan las herramientas de venta, y solo con la acción vender encendida en el
// perfil vigente. Nunca ganar, asignar, perder, aceptar cotizaciones ni contratos: eso es de personas.
func PermisosAsistenteVentas() []Permiso {
	return []Permiso{PermProspectosCrear, PermProspectosVer, PermProspectosEditar, PermFactibilidadEvaluar}
}

// PermisosAsistentePlanes: lo que suma ver_planes, y solo en esa llamada: cotizaciones.crear es el
// permiso del caso de lectura de los planes (comercial.Planes). El asistente no tiene herramienta
// para cotizar.
func PermisosAsistentePlanes() []Permiso {
	return []Permiso{PermCotizacionesCrear}
}

func PermisosAsistenteIA() []Permiso {
	return []Permiso{PermConversacionesResponder, PermTicketsCrear, PermConversacionesRegistrarBoleta,
		PermConversacionesRegistrarPromesa, PermConversacionesPedirReconexion, PermConversacionesElegirCliente,
		// 0.9.0 §12.3 y §12.4 (B14): solo si la empresa enciende ver_equipo o cambiar_wifi.
		PermServiciosVerEquipo, PermServiciosCambiarWifi}
}
