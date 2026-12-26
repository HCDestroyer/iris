package mensajeria

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/argos"
	argosbd "github.com/HCDestroyer/iris/apps/api/internal/integracion/argos/bd"
	mensajeriabd "github.com/HCDestroyer/iris/apps/api/internal/mensajeria/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/adjuntos"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
)

// Bandeja de conversaciones con clientes (contratos/conversaciones.md): modelo, alcance y feed.

// Estados de una conversación.
const (
	EstadoConvAbierta   = "abierta"
	EstadoConvEsperando = "esperando_cliente"
	EstadoConvResuelta  = "resuelta"
)

// Dirección de un mensaje.
const (
	DirEntrante = "entrante"
	DirSaliente = "saliente"
	DirNota     = "nota"
	DirSistema  = "sistema"
)

// Estados de entrega de un mensaje saliente.
const (
	EntregaEnCola    = "en_cola"
	EntregaEnviado   = "enviado"
	EntregaEntregado = "entregado"
	EntregaLeido     = "leido"
	EntregaFallido   = "fallido"
)

// Tipos de evento del feed de la bandeja.
const (
	EventoConvMensajeNuevo      = "mensaje_nuevo"
	EventoConvMensajeActualizad = "mensaje_actualizado"
	EventoConvActualizada       = "conversacion_actualizada"
	EventoConvMencion           = "mencion"
	EventoConvGuardia           = "guardia"
	EventoConvAvisoSinAtender   = "aviso_sin_atender"
)

// CanalConversaciones: LISTEN/NOTIFY del feed de la bandeja (carga: la empresa, «0» sin empresa).
const CanalConversaciones = "iris_conversaciones"

// EntidadAdjuntosConversacion es la conversación con un cliente en el módulo de adjuntos.
const EntidadAdjuntosConversacion = "conversacion"

// MaxTextoWhatsApp: caracteres de un mensaje de texto de WhatsApp.
const MaxTextoWhatsApp = 4096

// VentanaWhatsApp: después del último mensaje del cliente solo se pueden mandar plantillas.
const VentanaWhatsApp = 24 * time.Hour

func init() {
	for _, t := range []string{"mensajeria.asistente_categorias", "mensajeria.asistente_clasificaciones", "mensajeria.colas", "mensajeria.etiquetas", "mensajeria.respuestas_rapidas", "mensajeria.contactos_iris",
		"mensajeria.conversaciones", "mensajeria.conversacion_mensajes", "mensajeria.conv_eventos", "mensajeria.boletas", "mensajeria.promesas",
		"mensajeria.disponibilidad", "mensajeria.ajustes_bandeja"} {
		nucleo.RegistrarTablaConEmpresa(t)
	}
}

// Tipos de la API ----------------------------------------------------------------------------

// UsuarioRef es un usuario de Iris tal como lo muestra la bandeja.
type UsuarioRef struct {
	ID     int64  `json:"id"`
	Nombre string `json:"nombre"`
}

// CanalRef es el número de WhatsApp de la conversación.
type CanalRef struct {
	ID     int64    `json:"id"`
	Nombre string   `json:"nombre"`
	Numero string   `json:"numero" doc:"Número remitente en E.164"`
	Usos   []string `json:"usos" doc:"avisos, soporte, cobros, ventas"`
}

// ColaRef es la cola de la conversación.
type ColaRef struct {
	ID     int64  `json:"id"`
	Nombre string `json:"nombre"`
}

// EtiquetaRef es una etiqueta puesta en una conversación.
type EtiquetaRef struct {
	ID     int64  `json:"id"`
	Nombre string `json:"nombre"`
	Color  string `json:"color" enum:"neutro,marca,info,exito,alerta,peligro"`
}

// ContactoConversacion dice con quién es la conversación (solo ids: los datos de un cliente salen
// de la instantánea de Argos).
type ContactoConversacion struct {
	Tipo           string `json:"tipo" enum:"cliente,contacto_iris,prospecto,desconocido"`
	ClienteID      *int64 `json:"clienteId" nullable:"true" doc:"Cliente en Argos"`
	ServicioID     *int64 `json:"servicioId" nullable:"true" doc:"Servicio en Argos"`
	ContactoIrisID *int64 `json:"contactoIrisId" nullable:"true"`
	ProspectoID    *int64 `json:"prospectoId" nullable:"true"`
	// ProspectoRestringido: contrato con Argos §3.6 (P2).
	ProspectoRestringido bool    `json:"prospectoRestringido" required:"false" doc:"El número es de un prospecto registrado desde Argos pero no es su principal: no se le comparte la cotización, la dirección ni el plan (hasta confirmar con un código al principal). false sin prospecto"`
	Asociacion           *string `json:"asociacion" nullable:"true" enum:"automatica,manual" doc:"automatica: una sola coincidencia del número en la instantánea de Argos"`
	Verificado           bool    `json:"verificado" doc:"El número coincide con un teléfono del cliente en Argos (o lo confirmó un supervisor). Sin verificar: ni plantillas fuera de ventana, ni boletas, ni promesas"`
	Verificacion         *string `json:"verificacion" nullable:"true" required:"false" enum:"numero,fuerte" doc:"Nivel de la verificación (§17.8): numero = el número coincide; fuerte = lo confirmó una persona o pasó el desafío de identidad de Argos. null: sin verificar"`
	// VerificacionVenceEn: hasta cuándo vale la verificación fuerte (la vigencia efectiva, §17.8.2).
	VerificacionVenceEn *time.Time `json:"verificacionVenceEn" nullable:"true" required:"false" doc:"Solo con verificacion = fuerte: cuándo vence (después vuelve a numero). null en cualquier otro caso"`
}

// VentanaConversacion es la ventana de 24 h de WhatsApp.
type VentanaConversacion struct {
	Abierta  bool       `json:"abierta" doc:"Se puede mandar texto y adjuntos; si no, solo plantillas aprobadas"`
	CierraEn *time.Time `json:"cierraEn" nullable:"true" doc:"24 h después del último mensaje del cliente"`
}

// SLAConversacion es el tiempo de respuesta de la cola.
type SLAConversacion struct {
	Estado      string     `json:"estado" enum:"sin,en_tiempo,por_vencer,vencido" doc:"sin: nada pendiente o la cola no tiene SLA"`
	VenceEn     *time.Time `json:"venceEn" nullable:"true"`
	EsperaDesde *time.Time `json:"esperaDesde" nullable:"true" doc:"Primer mensaje del cliente sin contestar"`
}

// UltimoMensajeResumen es la vista previa en la lista.
type UltimoMensajeResumen struct {
	Direccion string  `json:"direccion" enum:"entrante,saliente,nota,sistema"`
	Tipo      string  `json:"tipo"`
	Texto     *string `json:"texto" nullable:"true" doc:"Primeros 140 caracteres (texto plano)"`
	Evento    *string `json:"evento" nullable:"true" doc:"Mensaje de sistema: su tipo"`
	// Automatico: el mismo valor que en MensajeConversacion (la lista muestra «Bot: …»).
	Automatico *string   `json:"automatico" nullable:"true" enum:"bot,fuera_de_horario,asistente,permiso_llamada" doc:"Saliente automático: el bot, la respuesta de fuera de horario, (3b) el asistente de IA o la solicitud de permiso de llamada (esta sí tiene autor)"`
	CreadoEn   time.Time `json:"creadoEn"`
}

// ConversacionCliente es una conversación con un cliente tal como la ve un usuario.
type ConversacionCliente struct {
	ID                 int64                 `json:"id"`
	EmpresaID          *int64                `json:"empresaId" nullable:"true"`
	Version            int32                 `json:"version"`
	Canal              CanalRef              `json:"canal"`
	Cola               *ColaRef              `json:"cola,omitempty" doc:"Ausente: sin cola"`
	Numero             string                `json:"numero" doc:"Teléfono del contacto en E.164"`
	PerfilNombre       *string               `json:"perfilNombre" nullable:"true" doc:"Nombre del perfil de WhatsApp"`
	Titulo             string                `json:"titulo" doc:"Cliente de Argos > contacto de Iris > perfil de WhatsApp > número"`
	Contacto           ContactoConversacion  `json:"contacto"`
	Estado             string                `json:"estado" enum:"abierta,esperando_cliente,resuelta"`
	ReabiertaEn        *time.Time            `json:"reabiertaEn" nullable:"true"`
	Asignado           *UsuarioRef           `json:"asignado,omitempty" doc:"Ausente: sin asignar"`
	Etiquetas          []EtiquetaRef         `json:"etiquetas"`
	Ventana            VentanaConversacion   `json:"ventana"`
	SLA                SLAConversacion       `json:"sla"`
	UltimoMensaje      *UltimoMensajeResumen `json:"ultimoMensaje,omitempty"`
	Espera             *EsperaConversacion   `json:"espera,omitempty" doc:"Ausente si está asignada o resuelta: quién está disponible en la cola y cuándo contesta el bot"`
	NoLeidos           int64                 `json:"noLeidos" doc:"Mensajes del cliente después de tu lectura"`
	CategoriaMensajes  *CategoriaMensajesRef `json:"categoria,omitempty" doc:"Categoría de mensajes (§17); ausente: sin categoría"`
	CategoriaConfianza *float32              `json:"categoriaConfianza" nullable:"true" required:"false" doc:"0 a 1; null si la puso un agente"`
	CategoriaOrigen    *string               `json:"categoriaOrigen" nullable:"true" required:"false" enum:"asistente,agente"`
	ActividadAsistente *ActividadAsistente   `json:"actividadAsistente,omitempty" doc:"Lo último que hizo el asistente en la conversación"`
	Asistente          *AsistenteConv        `json:"asistente,omitempty" doc:"El asistente atiende (o atendió) solo esta conversación (§17.8). Ausente: nunca la atendió en este periodo"`
	AtencionAsistente  *AtencionAsistente    `json:"atencionAsistente,omitempty" doc:"§17.11: si el asistente atiende sola esta conversación ahora y, si no, por qué. Ausente: resuelta, de solo lectura, o la empresa no tiene el asistente atendiendo solo y nadie lo pausó aquí"`
	SoloLectura        bool                  `json:"soloLectura,omitempty" doc:"true: el número ya no está compartido con tu empresa (préstamo revocado, §15.3) y solo se puede leer. Ausente = false"`
	UltimaActividad    time.Time             `json:"ultimaActividad"`
	CreadaEn           time.Time             `json:"creadaEn"`
}

// ActividadAsistente es la línea del asistente en la lista (§17.4).
type ActividadAsistente struct {
	Tipo  string    `json:"tipo" enum:"clasifico,sugirio,transfirio,respondio_manual,respondio_falla,respondio,ticket_creado,visita_agendada,prospecto_registrado,boleta_enviada,saldo_informado,promesa_pedida,reconexion_pedida,identidad_verificada,espera_persona"`
	Texto string    `json:"texto" doc:"Texto corto en español ya armado (nunca texto del cliente ni montos)"`
	En    time.Time `json:"en"`
}

// AsistenteConv es el estado del asistente autónomo en la conversación (3b).
type AsistenteConv struct {
	Estado string `json:"estado" enum:"atendiendo,espera_persona,detenido"`
	Turnos int32  `json:"turnos"`
	// MotivoPaso: por qué pasó la conversación a una persona (solo con estado espera_persona).
	MotivoPaso *string `json:"motivoPaso" nullable:"true" required:"false" enum:"cliente_lo_pidio,enojo,falta_respeto,sin_respuesta,herramienta_fallo,max_turnos,tope,asistente_apagado,venta" doc:"Solo con estado = espera_persona: el motivo del relevo, de lista cerrada (asistente_apagado: apagaron el modo autónomo o se llegó al tope mientras atendía; venta: un interesado que quiere contratar). null en cualquier otro caso"`
}

// EsperaConversacion es lo que el panel muestra de una conversación sin asignar (fase 1.1).
type EsperaConversacion struct {
	Disponibles      []UsuarioRef `json:"disponibles" doc:"Disponibles en la cola (hasta 5); sin cola, en la empresa"`
	TotalDisponibles int64        `json:"totalDisponibles"`
	BotContestaEn    *time.Time   `json:"botContestaEn" nullable:"true" doc:"Cuándo contesta el bot si nadie la toma (cuenta regresiva)"`
	BotMotivo        *string      `json:"botMotivo" nullable:"true" enum:"sin_confirmacion,sin_disponibles"`
	BotAtendio       bool         `json:"botAtendio" doc:"El bot ya contestó en esta espera"`
}

// MiembroEquipo es un miembro o supervisor de la cola de la conversación.
type MiembroEquipo struct {
	ID         int64  `json:"id"`
	Nombre     string `json:"nombre"`
	Rol        string `json:"rol" enum:"miembro,supervisor"`
	Disponible bool   `json:"disponible"`
}

// VinculoConversacion es algo creado desde la conversación.
type VinculoConversacion struct {
	Tipo       string    `json:"tipo" enum:"ticket,orden,prospecto,boleta,promesa"`
	ID         string    `json:"id"`
	Referencia string    `json:"referencia" doc:"TK-004812, OT-000102, PR-000001…"`
	CreadoEn   time.Time `json:"creadoEn"`
}

// ParticipanteConversacion la ve sin ser de su cola.
type ParticipanteConversacion struct {
	ID     int64  `json:"id"`
	Nombre string `json:"nombre"`
	Origen string `json:"origen" enum:"mencion,guardia"`
}

// ServicioResumenConversacion es un servicio de la instantánea de Argos con lo que lo identifica
// (contrato argosisp.md 0.8.0 §2.4): plan, precio, zona, estado y, según los permisos
// servicios.ver_red y servicios.ver_ubicacion, router, IP y dirección (el servidor omite lo que el
// actor no puede ver). plan y zona se conservan por compatibilidad (= planNombre, zonaNombre).
type ServicioResumenConversacion struct {
	argos.Servicio
	Plan string `json:"plan" doc:"= planNombre (compatibilidad)"`
	Zona string `json:"zona" doc:"= zonaNombre (compatibilidad)"`
}

// ClienteResumenConversacion sale de la instantánea de lectura de Argos (nunca se edita en Iris).
type ClienteResumenConversacion struct {
	ID             int64                         `json:"id"`
	Nombre         string                        `json:"nombre"`
	Codigo         string                        `json:"codigo"`
	Servicios      []ServicioResumenConversacion `json:"servicios"`
	SincronizadoEn time.Time                     `json:"sincronizadoEn"`
}

// ConversacionClienteDetalle agrega vínculos, participantes y el resumen del cliente.
type ConversacionClienteDetalle struct {
	ConversacionCliente
	Vinculos       []VinculoConversacion       `json:"vinculos"`
	Participantes  []ParticipanteConversacion  `json:"participantes"`
	ClienteResumen *ClienteResumenConversacion `json:"clienteResumen,omitempty" doc:"Ausente sin cliente o sin instantánea"`
	RolContacto    *RolContactoConv            `json:"rolContacto,omitempty" doc:"Quién habla respecto del cliente (contrato con Argos §3.5 y §3.8): titular o contacto, sus permisos, sus servicios y los que tiene a cargo. Sin cliente, solo si el número está en varios clientes (varios). Ausente sin cliente ni varios"`
	Resumen        *ResumenGuardadoRef         `json:"resumen,omitempty" doc:"§16.4: la conversación tiene un resumen del asistente guardado (el texto: GET …/resumen). Ausente si nadie lo ha pedido"`
	Supervisores   []UsuarioRef                `json:"supervisores" doc:"Supervisores de su cola"`
	Equipo         []MiembroEquipo             `json:"equipo" doc:"Miembros y supervisores de su cola con su disponibilidad (sin cola, [])"`
}

// AdjuntoMensaje es el archivo de un mensaje (módulo de adjuntos).
type AdjuntoMensaje struct {
	ID          uuid.UUID `json:"id"`
	Estado      string    `json:"estado" enum:"pendiente,subiendo,completo,rechazado"`
	Mime        string    `json:"mime"`
	Tamano      int64     `json:"tamano"`
	URLDescarga string    `json:"urlDescarga"`
	Ancho       *int32    `json:"ancho" nullable:"true" required:"false" doc:"Imagen: ancho en píxeles como se ve (orientación EXIF aplicada), leído de la cabecera. null = sin medidas (documento, WebP, mensaje anterior o cabecera ilegible): el panel reserva 4:3"`
	Alto        *int32    `json:"alto" nullable:"true" required:"false" doc:"Imagen: alto en píxeles como se ve; null junto con ancho"`
}

// PlantillaMensaje es la plantilla aprobada de un mensaje saliente.
type PlantillaMensaje struct {
	// Una de las dos: plantillaId (plantilla de la cuenta del número, GET …/plantillas) o codigo (mapa
	// propio de un número sin cuenta).
	PlantillaID *int64            `json:"plantillaId,omitempty" minimum:"1" doc:"Plantilla de la cuenta de WhatsApp del número (PlantillaDisponible.plantillaId)"`
	Codigo      string            `json:"codigo,omitempty" maxLength:"60" doc:"Código del catálogo (PlantillaDisponible.codigo, con plantillaId null). En la respuesta: el nombre en Meta si salió por plantillaId"`
	Variables   map[string]string `json:"variables" doc:"Los datos que se escriben (VariableConv.nombre → valor); los automáticos no van"`
}

// EventoSistema es un mensaje de sistema («Andrea creó TK-004812»): el panel arma el texto.
type EventoSistema struct {
	Tipo           string  `json:"tipo" doc:"conversacion_creada, asignada, tomada, transferida, resuelta, reabierta, etiquetada, cliente_asociado, contacto_iris_creado, ticket_creado, orden_creada, prospecto_creado, prospecto_vinculado (el asistente ligó el prospecto abierto del número), boleta_registrada, boleta_fallida, promesa_creada, respondio_aviso, fuera_de_horario, guardia_avisada, manual_enviado; 1.1: aviso_sin_atender, bot_atendio, bot_sin_respuesta (el bot no pudo escribirle al cliente), menu_elegido, pasada, iniciada; 3b: reconexion_pedida (detalle: aceptada | rechazada; motivo; hasta), reconexion_actualizada (detalle: activa | cumplida | incumplida | cancelada; motivo; fin: comprobante_rechazado | vencida_sin_revisar | otro al cancelarse), identidad_verificada (detalle: coincide | no_coincide | no_disponible | demasiados_intentos | supervisor); §17.11: asistente_pausado (detalle: el motivo de la pausa), asistente_reanudado (detalle: pausado | persona_presente | espera_persona)"`
	ActorNombre    *string `json:"actorNombre,omitempty"`
	AsignadoNombre *string `json:"asignadoNombre,omitempty"`
	ColaNombre     *string `json:"colaNombre,omitempty"`
	Referencia     *string `json:"referencia,omitempty" doc:"TK-…, OT-…, PR-…"`
	EntidadID      *string `json:"entidadId,omitempty"`
	Plantilla      *string `json:"plantilla,omitempty" doc:"respondio_aviso: la plantilla del aviso"`
	Detalle        *string `json:"detalle,omitempty"`
	Minutos        *int32  `json:"minutos,omitempty" doc:"bot_atendio: minutos que esperó"`
	Disponibles    *int64  `json:"disponibles,omitempty" doc:"aviso_sin_atender: a cuántos se avisó"`
	// Motivo: reconexion_pedida y reconexion_actualizada: con qué motivo se pidió (fuera_de_horario | sin_personal).
	Motivo *string `json:"motivo,omitempty" doc:"reconexion_pedida, reconexion_actualizada: fuera_de_horario | sin_personal (contrato con Argos 0.8.0 §7.3)"`
	// Fin: reconexion_actualizada cancelada: por qué terminó (lista cerrada).
	Fin *string `json:"fin,omitempty" doc:"reconexion_actualizada (cancelada): comprobante_rechazado | vencida_sin_revisar | otro"`
	// Hasta: reconexion_pedida (aceptada) y reconexion_actualizada (activa): hasta cuándo vale (instante de Argos).
	Hasta *time.Time `json:"hasta,omitempty" doc:"reconexion_pedida (aceptada), reconexion_actualizada (activa): hasta cuándo vale la reconexión temporal; no es la hora del corte"`
}

// MensajeConversacion es un mensaje de la conversación.
type MensajeConversacion struct {
	ID             uuid.UUID         `json:"id"`
	ConversacionID int64             `json:"conversacionId"`
	Seq            int64             `json:"seq"`
	Direccion      string            `json:"direccion" enum:"entrante,saliente,nota,sistema"`
	Tipo           string            `json:"tipo" enum:"texto,imagen,documento,audio,video,ubicacion,plantilla,contacto,sistema,llamada"`
	Llamada        *LlamadaEnMensaje `json:"llamada,omitempty" doc:"Con tipo llamada: la llamada de WhatsApp (contratos/voz.md §3.2)"`
	BuzonDeVoz     bool              `json:"buzonDeVoz,omitempty" doc:"Un audio que es el recado del buzón de voz de una llamada fuera de horario"`
	Texto          *string           `json:"texto" nullable:"true" doc:"Texto plano: nunca se interpreta como HTML"`
	Adjunto        *AdjuntoMensaje   `json:"adjunto,omitempty"`
	Ubicacion      *UbicacionChat    `json:"ubicacion,omitempty"`
	Plantilla      *PlantillaMensaje `json:"plantilla,omitempty"`
	Autor          *UsuarioRef       `json:"autor,omitempty" doc:"Saliente y nota; ausente en entrante, sistema y respuestas automáticas"`
	EstadoEntrega  *string           `json:"estadoEntrega" nullable:"true" enum:"en_cola,enviado,entregado,leido,fallido"`
	MotivoFalla    *string           `json:"motivoFalla" nullable:"true" doc:"Con fallido: numero_invalido, rechazado_por_canal, fuera_de_ventana, agotado, sin_permiso, token_invalido (Meta rechazó el token del número) , sin_permiso_meta (el token no tiene permiso sobre el número), cliente_sin_confirmar, plantilla_no_disponible o dato_faltante (Iris no la mandó). La causa en llano va en causaFalla"`
	CodigoFalla    *CodigoFalla      `json:"codigoFalla,omitempty" doc:"Solo para quien administra los números (mensajeria.configurar) y solo si Meta respondió con un error: el status HTTP y su código numérico. Nunca el texto de Meta ni nada del token"`
	CausaFalla     *CausaFalla       `json:"causaFalla,omitempty" doc:"Con fallido: por qué no salió y qué hacer, en llano (el código de Meta traducido con un mapa; nunca su texto)"`
	Menciones      []UsuarioRef      `json:"menciones"`
	Evento         *EventoSistema    `json:"evento,omitempty"`
	CreadoEn       time.Time         `json:"creadoEn"`
	EnviadoEn      *time.Time        `json:"enviadoEn" nullable:"true"`
	EntregadoEn    *time.Time        `json:"entregadoEn" nullable:"true"`
	LeidoEn        *time.Time        `json:"leidoEn" nullable:"true"`
	Automatico     *string           `json:"automatico" nullable:"true" enum:"bot,fuera_de_horario,asistente,permiso_llamada" doc:"Saliente automático: el bot, la respuesta de fuera de horario, (3b) el asistente de IA o la solicitud de permiso de llamada (esta sí tiene autor)"`
	AutorTipo      string            `json:"autorTipo" required:"false" enum:"cliente,persona,asistente_ia,sistema" doc:"Quién lo escribió (§17.4)"`
	Origen         *string           `json:"origen,omitempty" enum:"telefono,historial" doc:"No salió de Iris: telefono (mandado desde la app WhatsApp Business, «Desde el teléfono») o historial (traído de la app). Ausente = Iris (§15.2)"`
}

// Alcance -------------------------------------------------------------------------------------

// alcanceConv: quién mira, en qué empresa (0 = sin conector) y si supervisa.
type alcanceConv struct {
	usuario   int64
	empresa   int64
	supervisa bool
	// sugerencias: recibe las sugerencias del asistente (conversaciones.sugerencias, §16).
	sugerencias bool
	// asistente: quien actúa es el asistente de IA que atiende solo (actor asistente_ia, §17.8). No
	// hay usuario (0): solo ve las conversaciones de su empresa que él atiende y que nadie tiene.
	asistente bool
	// soloCentralita: entró al flujo solo por tener una extensión de la centralita (sin
	// conversaciones.ver): recibe sus ventanas de la centralita y nunca eventos de conversaciones.
	soloCentralita bool
	// Lo que puede ver o hacer en la ventana de la centralita (se vuelve a leer en cada revalidación).
	verClientes, anotaLlamadas, supervisaExtensiones bool
}

// NombreAsistenteIA: cómo se muestra el asistente en los mensajes de sistema.
const NombreAsistenteIA = "Asistente de IA"

// casosDelAsistente son los únicos casos de uso de la bandeja que aceptan al actor asistente_ia
// (§17.8). Cualquier otro lo rechaza aunque algún día su rol tuviera el permiso: se deniega por
// defecto. Aprobar o rechazar boletas, tomar, asignar, resolver, asociar y configurar no están.
var casosDelAsistente = map[string]bool{
	"conversaciones.responder": true, "conversaciones.crear_ticket": true, "conversaciones.registrar_boleta": true,
	"conversaciones.registrar_promesa": true, "conversaciones.simular_promesa": true, "conversaciones.pedir_reconexion": true,
	"mensajeria.asistente_consultar": true,
	// Con un número en varios clientes, comparar el número de servicio que da el cliente (B22).
	"conversaciones.elegir_cliente": true,
	// agendar_visita (§17.10): el caso lo acepta, pero su permiso (ordenes.crear) solo lo lleva el
	// contexto que arman las herramientas de visita con la acción encendida en el perfil vigente.
	"conversaciones.crear_orden": true,
	// vender (.claude/integration/asistente-ventas.md): como crear_orden, su permiso (prospectos.crear)
	// solo lo lleva el contexto de las herramientas de venta con la acción encendida.
	"conversaciones.crear_prospecto": true,
	// Gestión de cobro (contrato con Argos 0.13.0 §3.12): el caso lo acepta, pero el rol asistente_ia
	// todavía no lleva su permiso (no hay herramienta que la registre).
	"conversaciones.registrar_gestion_cobro": true,
}

// alcanceAccionDe es alcanceConvDe y, además, acepta al asistente de IA (actor asistente_ia) solo en
// los casos de casosDelAsistente. El permiso de cada caso de uso sigue mandando.
func alcanceAccionDe(ctx context.Context, caso string) (alcanceConv, error) {
	actor := contexto.ActorDe(ctx)
	if actor.Tipo != contexto.ActorAsistenteIA {
		return alcanceConvDe(ctx)
	}
	if !casosDelAsistente[caso] {
		return alcanceConv{}, nucleo.Prohibido("El asistente de IA no puede usar esta acción")
	}
	// La empresa es la que fijó el servidor al armar el contexto del turno; nunca sale del modelo.
	if actor.EmpresaID != contexto.EmpresaDe(ctx) {
		return alcanceConv{}, conversacionClienteNoEncontrada()
	}
	return alcanceConv{asistente: true, empresa: actor.EmpresaID}, nil
}

// Niveles de verificación del cliente de una conversación.
const (
	// VerificacionNumero: el número de WhatsApp coincide con un teléfono del cliente en Argos.
	VerificacionNumero = "numero"
	// VerificacionFuerte: lo confirmó una persona con permiso, o pasó el desafío de identidad de Argos,
	// en este periodo abierto de la conversación (identidad_verificada_en; al resolverse se pierde).
	VerificacionFuerte = "fuerte"
)

// verificacionDe: "" (sin verificar), numero o fuerte. La fuerte vale en el periodo abierto en que se
// obtuvo y solo hasta identidad_vence_en (verificacionFuerteMin de la empresa, 60 min por defecto):
// después vuelve a «numero» y hay que verificar otra vez.
//
// vigencia es el verificacionFuerteMin ACTUAL de la empresa: la vigencia efectiva es el mínimo entre
// identidad_vence_en (lo fijado al verificar) e identidad_verificada_en + vigencia. Así, si la empresa
// acorta el ajuste, las verificaciones ya dadas también se acortan (nunca se alargan).
func verificacionDe(c mensajeriabd.MensajeriaConversacion, ahora time.Time, vigencia time.Duration) string {
	switch {
	case c.ClienteID == nil || !c.ClienteVerificado:
		return ""
	case c.Estado != EstadoConvResuelta && ahora.Before(venceFuerte(c, vigencia)):
		return VerificacionFuerte
	}
	return VerificacionNumero
}

// venceFuerte: hasta cuándo vale la verificación fuerte de la conversación (la vigencia efectiva: el
// mínimo entre identidad_vence_en e identidad_verificada_en + vigencia). Sin verificación fuerte, la
// hora cero (ya vencida).
func venceFuerte(c mensajeriabd.MensajeriaConversacion, vigencia time.Duration) time.Time {
	if c.IdentidadVerificadaEn == nil || c.IdentidadVenceEn == nil {
		return time.Time{}
	}
	vence := *c.IdentidadVenceEn
	if otro := c.IdentidadVerificadaEn.Add(vigencia); otro.Before(vence) {
		vence = otro
	}
	return vence
}

// vigenciaFuerte: el verificacionFuerteMin actual de la empresa.
func vigenciaFuerte(ctx context.Context, q *mensajeriabd.Queries, empresa int64) (time.Duration, error) {
	aj, err := leerAjustesAsistente(ctx, q, empresa)
	if err != nil {
		return 0, err
	}
	if aj == nil {
		return VerificacionFuerteMinDefecto * time.Minute, nil
	}
	return time.Duration(aj.VerificacionFuerteMin) * time.Minute, nil
}

// motivosDePaso: los motivos de relevo que el panel puede pintar (lista cerrada).
var motivosDePaso = []string{PasoClientePidio, PasoEnojo, PasoFaltaRespeto, PasoSinRespuesta, PasoHerramientaFallo, PasoMaxTurnos, PasoTope, PasoAsistenteApagado, PasoVenta}

// PasoAsistenteApagado: apagaron el modo autónomo (o se llegó al tope) mientras el asistente atendía;
// la conversación vuelve al camino normal sin un turno que lo registre.
const PasoAsistenteApagado = "asistente_apagado"

// fijarMotivoPaso deja en la conversación por qué el asistente la pasó a una persona.
func fijarMotivoPaso(ctx context.Context, q *mensajeriabd.Queries, c *mensajeriabd.MensajeriaConversacion, motivo string) error {
	if !slices.Contains(motivosDePaso, motivo) {
		return nil
	}
	if err := q.FijarMotivoPaso(ctx, mensajeriabd.FijarMotivoPasoParams{ID: c.ID, Motivo: &motivo}); err != nil {
		return err
	}
	c.AsistenteMotivoPaso = &motivo
	return nil
}

// Detalles del mensaje de sistema identidad_verificada (lista cerrada; nunca el documento).
const (
	IdentidadCoincide           = "coincide"
	IdentidadNoCoincide         = "no_coincide"
	IdentidadNoDisponible       = "no_disponible"
	IdentidadDemasiadosIntentos = "demasiados_intentos"
	IdentidadSupervisor         = "supervisor"
)

// VerificacionFuerteMinDefecto: minutos que vale la verificación fuerte si la empresa no fijó otro valor.
const VerificacionFuerteMinDefecto = 60

// fijarVerificacionFuerte deja la conversación con la verificación fuerte desde ahora, por los minutos
// que fijó la empresa.
func (m *Modulo) fijarVerificacionFuerte(ctx context.Context, q *mensajeriabd.Queries, c *mensajeriabd.MensajeriaConversacion) error {
	minutos := int32(VerificacionFuerteMinDefecto)
	aj, err := leerAjustesAsistente(ctx, q, empresaDeConv(*c))
	if err != nil {
		return err
	}
	if aj != nil {
		minutos = aj.VerificacionFuerteMin
	}
	ahora := m.ahora()
	vence := ahora.Add(time.Duration(minutos) * time.Minute)
	if err := q.FijarIdentidadVerificada(ctx, mensajeriabd.FijarIdentidadVerificadaParams{ID: c.ID, Ahora: &ahora, Vence: &vence}); err != nil {
		return err
	}
	c.IdentidadVerificadaEn, c.IdentidadVenceEn = &ahora, &vence
	return nil
}

// usuarioPtr: quién queda como autor (nil = el asistente de IA).
func (a alcanceConv) usuarioPtr() *int64 {
	if a.asistente || a.usuario == 0 {
		return nil
	}
	u := a.usuario
	return &u
}

// alcanceConvDe exige una persona con sesión (no un token de API ni una integración) y
// conversaciones.ver: cualquier lectura o acción sobre conversaciones (también las que piden otro
// permiso, como tickets.crear) pasa por aquí. Si no, 404 (no se revela que existe).
func alcanceConvDe(ctx context.Context) (alcanceConv, error) {
	actor := contexto.ActorDe(ctx)
	if actor.Tipo != contexto.ActorUsuario || actor.ID == 0 || !contexto.PermisosDe(ctx).Tiene(string(nucleo.PermConversacionesVer)) {
		return alcanceConv{}, conversacionClienteNoEncontrada()
	}
	a := alcanceConv{usuario: actor.ID}
	if contexto.EmpresasDe(ctx).Estado == contexto.EmpresaActiva {
		a.empresa = contexto.EmpresaDe(ctx)
	}
	a.supervisa = contexto.PermisosDe(ctx).Tiene(string(nucleo.PermConversacionesSupervisar))
	a.sugerencias = contexto.PermisosDe(ctx).Tiene(string(nucleo.PermConversacionesSugerencias))
	a.permisosCentralita(ctx)
	return a, nil
}

func (a *alcanceConv) permisosCentralita(ctx context.Context) {
	p := contexto.PermisosDe(ctx)
	a.verClientes = p.Tiene(string(nucleo.PermClientesVer))
	a.anotaLlamadas = p.Tiene(string(nucleo.PermLlamadasAnotar))
	a.supervisaExtensiones = p.Tiene(string(nucleo.PermCentralitaAsignarExtension))
}

// alcanceFlujoDe es el alcance del feed de la bandeja: con conversaciones.ver, el de siempre; sin
// él, solo si tiene una extensión activa en la centralita activa de la empresa (E4a), y entonces
// solo para sus ventanas de la centralita.
func alcanceFlujoDe(ctx context.Context, q *mensajeriabd.Queries) (alcanceConv, error) {
	if contexto.PermisosDe(ctx).Tiene(string(nucleo.PermConversacionesVer)) {
		return alcanceConvDe(ctx)
	}
	actor := contexto.ActorDe(ctx)
	if actor.Tipo != contexto.ActorUsuario || actor.ID == 0 {
		return alcanceConv{}, conversacionClienteNoEncontrada()
	}
	a := alcanceConv{usuario: actor.ID, soloCentralita: true}
	if contexto.EmpresasDe(ctx).Estado == contexto.EmpresaActiva {
		a.empresa = contexto.EmpresaDe(ctx)
	}
	tiene, err := q.TieneExtensionActiva(ctx, mensajeriabd.TieneExtensionActivaParams{Usuario: a.usuario, Empresa: a.empresa})
	if err != nil {
		return alcanceConv{}, err
	}
	if !tiene {
		return alcanceConv{}, nucleo.Prohibido("Te falta el permiso conversaciones.ver")
	}
	a.permisosCentralita(ctx)
	return a, nil
}

// empresaPtr: la empresa para guardar (nil sin conector).
func (a alcanceConv) empresaPtr() *int64 {
	if a.empresa == 0 {
		return nil
	}
	e := a.empresa
	return &e
}

func conversacionClienteNoEncontrada() *nucleo.Problema {
	return nucleo.NoEncontrado("La conversación no existe o no la puedes ver")
}

// convVisible lee la conversación (con FOR UPDATE si bloquear) o 404 si el actor no la ve.
func convVisible(ctx context.Context, q *mensajeriabd.Queries, a alcanceConv, id int64, bloquear bool) (mensajeriabd.MensajeriaConversacion, error) {
	if a.asistente {
		return convDelAsistente(ctx, q, a, id, bloquear)
	}
	ok, err := q.ConversacionVisible(ctx, mensajeriabd.ConversacionVisibleParams{ID: id, Empresa: a.empresa, Usuario: a.usuario, Supervisa: a.supervisa})
	if err != nil {
		return mensajeriabd.MensajeriaConversacion{}, err
	}
	if !ok {
		return mensajeriabd.MensajeriaConversacion{}, conversacionClienteNoEncontrada()
	}
	if bloquear {
		// Una acción: la conversación de un préstamo revocado es de solo lectura (§15.3).
		c, err := q.ConversacionClienteParaActualizar(ctx, id)
		if err != nil {
			return c, err
		}
		if lectura, err := soloLecturaConv(ctx, q, c); err != nil || lectura {
			if err == nil {
				err = conversacionSoloLectura()
			}
			return mensajeriabd.MensajeriaConversacion{}, err
		}
		return c, nil
	}
	return q.ConversacionClientePorID(ctx, id)
}

// convDelAsistente: lo que el asistente de IA puede tocar. La conversación es de su empresa, nadie
// la tiene, no está resuelta ni es de solo lectura, y él la está atendiendo. Si una persona la tomó
// o escribió a mitad del turno (estado detenido), ya no la ve: el turno en curso no envía nada más.
func convDelAsistente(ctx context.Context, q *mensajeriabd.Queries, a alcanceConv, id int64, bloquear bool) (mensajeriabd.MensajeriaConversacion, error) {
	leer := q.ConversacionClientePorID
	if bloquear {
		leer = q.ConversacionClienteParaActualizar
	}
	c, err := leer(ctx, id)
	if errors.Is(err, pgx.ErrNoRows) {
		return c, conversacionClienteNoEncontrada()
	}
	if err != nil {
		return c, err
	}
	if empresaDeConv(c) != a.empresa || c.AsignadoA != nil || c.Estado == EstadoConvResuelta || c.AsistentePausadoEn != nil ||
		c.AsistenteEstado == nil || *c.AsistenteEstado != AsistenteAtendiendo {
		return mensajeriabd.MensajeriaConversacion{}, conversacionClienteNoEncontrada()
	}
	if lectura, err := soloLecturaConv(ctx, q, c); err != nil || lectura {
		if err == nil {
			err = conversacionClienteNoEncontrada()
		}
		return mensajeriabd.MensajeriaConversacion{}, err
	}
	return c, nil
}

// exigirVersion: 409 si la versión leída ya cambió.
func exigirVersionConv(c mensajeriabd.MensajeriaConversacion, version int32) error {
	if c.Version != version {
		return nucleo.ConflictoVersion("conversacion", c.ID)
	}
	return nil
}

func empresaDeConv(c mensajeriabd.MensajeriaConversacion) int64 {
	if c.EmpresaID == nil {
		return 0
	}
	return *c.EmpresaID
}

// Estado de la conversación ---------------------------------------------------------------------

// guardarConv escribe el estado (la fila se leyó con FOR UPDATE). subir: cambió algo que el
// usuario edita (asignación, cola, estado, etiquetas, contacto) y sube la versión.
func guardarConv(ctx context.Context, q *mensajeriabd.Queries, c mensajeriabd.MensajeriaConversacion, subir bool) (mensajeriabd.MensajeriaConversacion, error) {
	sube := int32(0)
	if subir {
		sube = 1
	}
	return q.GuardarConversacion(ctx, mensajeriabd.GuardarConversacionParams{ID: c.ID, PerfilNombre: c.PerfilNombre, ColaID: c.ColaID,
		AsignadoA: c.AsignadoA, AsignadoEn: c.AsignadoEn, Estado: c.Estado, ClienteID: c.ClienteID, ServicioID: c.ServicioID,
		ContactoIrisID: c.ContactoIrisID, ProspectoID: c.ProspectoID, Asociacion: c.Asociacion, ClienteVerificado: c.ClienteVerificado,
		VerificadoPor: c.VerificadoPor, UltimoEntranteEn: c.UltimoEntranteEn,
		EsperaDesde: c.EsperaDesde, SlaVenceEn: c.SlaVenceEn, SlaAvisado: c.SlaAvisado, ResueltaEn: c.ResueltaEn, ReabiertaEn: c.ReabiertaEn,
		UltimaActividad: c.UltimaActividad, SubeVersion: sube})
}

// slaDe calcula el vencimiento del SLA desde la espera con el SLA de la cola (nil = sin SLA).
func (m *Modulo) slaDe(ctx context.Context, q *mensajeriabd.Queries, c mensajeriabd.MensajeriaConversacion) (*time.Time, error) {
	if c.EsperaDesde == nil {
		return nil, nil
	}
	// Sin cola puede haber SLA igual: el de la categoría (§17.3).
	var cola mensajeriabd.MensajeriaCola
	if c.ColaID != nil {
		var err error
		cola, err = q.ColaPorID(ctx, mensajeriabd.ColaPorIDParams{ID: *c.ColaID, Empresa: empresaDeConv(c)})
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return nil, err
		}
	}
	return m.venceSLA(ctx, q, c, cola, *c.EsperaDesde)
}

// venceSLA: desde + SLA de la cola; si el mensaje llegó con el horario (de la cola o del número)
// cerrado, el SLA empieza a contar al abrir.
func (m *Modulo) venceSLA(ctx context.Context, q *mensajeriabd.Queries, c mensajeriabd.MensajeriaConversacion, cola mensajeriabd.MensajeriaCola, desde time.Time) (*time.Time, error) {
	minutos := cola.SlaRespuestaMin
	// El SLA de primera respuesta de la categoría gana sobre el de la cola (§17.3).
	if c.CategoriaID != nil {
		k, err := q.CategoriaPorID(ctx, mensajeriabd.CategoriaPorIDParams{ID: *c.CategoriaID, Empresa: empresaDeConv(c)})
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return nil, err
		}
		if err == nil && k.SlaPrimeraRespuestaMin != nil {
			minutos = k.SlaPrimeraRespuestaMin
		}
	}
	if minutos == nil {
		return nil, nil
	}
	cal, err := calendarioEfectivo(ctx, q, cola.HorarioID, c.CanalID)
	if err != nil {
		return nil, err
	}
	inicio, ok := slaConHorario(cal, desde)
	if !ok {
		return nil, nil
	}
	v := inicio.Add(time.Duration(*minutos) * time.Minute)
	return &v, nil
}

func estadoSLA(vence, espera *time.Time, slaMin, porVencerMin *int32, ahora time.Time) SLAConversacion {
	s := SLAConversacion{Estado: "sin", VenceEn: vence, EsperaDesde: espera}
	if vence == nil {
		return s
	}
	margen := time.Minute
	switch {
	case porVencerMin != nil:
		margen = time.Duration(*porVencerMin) * time.Minute
	case slaMin != nil:
		margen = max(time.Minute, time.Duration(*slaMin)*time.Minute/4)
	}
	switch {
	case !ahora.Before(*vence):
		s.Estado = "vencido"
	case !ahora.Before(vence.Add(-margen)):
		s.Estado = "por_vencer"
	default:
		s.Estado = "en_tiempo"
	}
	return s
}

func ventanaDe(ultimoEntrante *time.Time, ahora time.Time) VentanaConversacion {
	if ultimoEntrante == nil {
		return VentanaConversacion{}
	}
	cierra := ultimoEntrante.Add(VentanaWhatsApp)
	return VentanaConversacion{Abierta: ahora.Before(cierra), CierraEn: &cierra}
}

func contactoDeConv(c mensajeriabd.MensajeriaConversacion, ahora time.Time, vigencia time.Duration, prospectoRestringido bool) ContactoConversacion {
	k := ContactoConversacion{Tipo: "desconocido", ClienteID: c.ClienteID, ServicioID: c.ServicioID, ContactoIrisID: c.ContactoIrisID,
		ProspectoID: c.ProspectoID, ProspectoRestringido: c.ProspectoID != nil && prospectoRestringido, Asociacion: c.Asociacion,
		Verificado: c.ClienteID != nil && c.ClienteVerificado}
	if v := verificacionDe(c, ahora, vigencia); v != "" {
		k.Verificacion = &v
		if v == VerificacionFuerte {
			vence := venceFuerte(c, vigencia)
			k.VerificacionVenceEn = &vence
		}
	}
	switch {
	case c.ClienteID != nil:
		k.Tipo = "cliente"
	case c.ContactoIrisID != nil:
		k.Tipo = "contacto_iris"
	case c.ProspectoID != nil:
		k.Tipo = "prospecto"
	}
	return k
}

// resumirConvs arma las conversaciones (en el orden de ids) tal como las ve el usuario.
func (m *Modulo) resumirConvs(ctx context.Context, q *mensajeriabd.Queries, usuario int64, ids []int64) ([]ConversacionCliente, error) {
	if len(ids) == 0 {
		return []ConversacionCliente{}, nil
	}
	filas, err := q.ResumenConversacionesCliente(ctx, mensajeriabd.ResumenConversacionesClienteParams{Usuario: usuario, Ids: ids})
	if err != nil {
		return nil, err
	}
	etiquetas := map[int64][]EtiquetaRef{}
	es, err := q.EtiquetasDeConversaciones(ctx, ids)
	if err != nil {
		return nil, err
	}
	for _, e := range es {
		etiquetas[e.ConversacionID] = append(etiquetas[e.ConversacionID], EtiquetaRef{ID: e.ID, Nombre: e.Nombre, Color: e.Color})
	}
	ahora := m.ahora()
	disp := map[[2]int64][]UsuarioRef{}
	vigencias := map[int64]time.Duration{}
	autonomos := map[int64]autonomoEmpresa{}
	franjas := map[[3]int64]bool{}
	porID := make(map[int64]ConversacionCliente, len(filas))
	for _, f := range filas {
		c := mensajeriabd.MensajeriaConversacion{ID: f.ID, ClienteID: f.ClienteID, ServicioID: f.ServicioID, ContactoIrisID: f.ContactoIrisID,
			ProspectoID: f.ProspectoID, Asociacion: f.Asociacion, ClienteVerificado: f.ClienteVerificado, VerificadoPor: f.VerificadoPor,
			IdentidadVerificadaEn: f.IdentidadVerificadaEn, IdentidadVenceEn: f.IdentidadVenceEn, Estado: f.Estado}
		if _, ok := vigencias[derefEmpresa(f.EmpresaID)]; !ok {
			v, err := vigenciaFuerte(ctx, q, derefEmpresa(f.EmpresaID))
			if err != nil {
				return nil, err
			}
			vigencias[derefEmpresa(f.EmpresaID)] = v
		}
		v := ConversacionCliente{ID: f.ID, EmpresaID: f.EmpresaID, Version: f.Version,
			Canal:  CanalRef{ID: f.CanalID, Nombre: f.CanalNombre, Numero: f.CanalNumero, Usos: f.CanalUsos},
			Numero: f.Numero, PerfilNombre: f.PerfilNombre, Contacto: contactoDeConv(c, ahora, vigencias[derefEmpresa(f.EmpresaID)], f.ProspectoRestringido), Estado: f.Estado, ReabiertaEn: f.ReabiertaEn,
			Etiquetas: etiquetas[f.ID], Ventana: ventanaDe(f.UltimoEntranteEn, ahora),
			SLA:      estadoSLA(f.SlaVenceEn, f.EsperaDesde, f.SlaRespuestaMin, f.SlaPorVencerMin, ahora),
			NoLeidos: f.NoLeidos, SoloLectura: f.SoloLectura, UltimaActividad: f.UltimaActividad, CreadaEn: f.CreatedAt,
			CategoriaConfianza: f.CategoriaConfianza, CategoriaOrigen: f.CategoriaOrigen}
		if f.CategoriaID != nil && f.CategoriaNombre != nil && f.CategoriaTono != nil {
			v.CategoriaMensajes = &CategoriaMensajesRef{ID: *f.CategoriaID, Nombre: *f.CategoriaNombre, Tono: *f.CategoriaTono}
			// El SLA de la categoría gana: el «por vencer» es su 25 %.
			if f.CategoriaSlaMin != nil {
				v.SLA = estadoSLA(f.SlaVenceEn, f.EsperaDesde, f.CategoriaSlaMin, nil, ahora)
			}
		}
		if f.AsistenteActividadTipo != nil && f.AsistenteActividadTexto != nil && f.AsistenteActividadEn != nil {
			v.ActividadAsistente = &ActividadAsistente{Tipo: *f.AsistenteActividadTipo, Texto: *f.AsistenteActividadTexto, En: *f.AsistenteActividadEn}
		}
		if f.AsistenteEstado != nil {
			v.Asistente = &AsistenteConv{Estado: *f.AsistenteEstado, Turnos: f.AsistenteTurnos}
			if *f.AsistenteEstado == AsistenteEsperaPersona && f.AsistenteMotivoPaso != nil && slices.Contains(motivosDePaso, *f.AsistenteMotivoPaso) {
				v.Asistente.MotivoPaso = f.AsistenteMotivoPaso
			}
		}
		emp := derefEmpresa(f.EmpresaID)
		if _, ok := autonomos[emp]; !ok {
			e, err := m.autonomoDeEmpresa(ctx, q, emp)
			if err != nil {
				return nil, err
			}
			autonomos[emp] = e
		}
		if v.AtencionAsistente, err = atencionAsistente(f, autonomos[emp], func() (bool, error) {
			// La franja vigente del horario de la cola (o del número), con caché por cola y número.
			clave := [3]int64{emp, -1, f.CanalID}
			if f.ColaID != nil {
				clave[1] = *f.ColaID
			}
			solo, ok := franjas[clave]
			if !ok {
				c.EmpresaID, c.CanalID = f.EmpresaID, f.CanalID
				if _, _, solo, err = m.perfilDeCola(ctx, q, c, *autonomos[emp].aj, f.ColaID); err != nil {
					return false, err
				}
				franjas[clave] = solo
			}
			return solo, nil
		}); err != nil {
			return nil, err
		}
		if v.Etiquetas == nil {
			v.Etiquetas = []EtiquetaRef{}
		}
		if f.ColaID != nil && f.ColaNombre != nil {
			v.Cola = &ColaRef{ID: *f.ColaID, Nombre: *f.ColaNombre}
		}
		if f.AsignadoA != nil && f.AsignadoNombre != nil {
			v.Asignado = &UsuarioRef{ID: *f.AsignadoA, Nombre: *f.AsignadoNombre}
		}
		switch {
		case f.ClienteNombre != nil && *f.ClienteNombre != "":
			v.Titulo = *f.ClienteNombre
		case f.ContactoIrisNombre != nil:
			v.Titulo = *f.ContactoIrisNombre
		case f.PerfilNombre != nil && *f.PerfilNombre != "":
			v.Titulo = *f.PerfilNombre
		default:
			v.Titulo = f.Numero
		}
		if f.UltimoDireccion != nil && f.UltimoCreadoEn != nil {
			u := &UltimoMensajeResumen{Direccion: *f.UltimoDireccion, CreadoEn: *f.UltimoCreadoEn, Automatico: f.UltimoAutomatico}
			if f.UltimoTipo != nil {
				u.Tipo = *f.UltimoTipo
			}
			if f.UltimoTexto != nil {
				t := recortar(*f.UltimoTexto, largoVistaPrevia)
				u.Texto = &t
			}
			if len(f.UltimoEvento) > 0 {
				var e EventoSistema
				if json.Unmarshal(f.UltimoEvento, &e) == nil {
					u.Evento = &e.Tipo
				}
			}
			v.UltimoMensaje = u
		}
		if f.AsignadoA == nil && f.Estado != EstadoConvResuelta {
			e, err := esperaDe(ctx, q, disp, f.EmpresaID, f.ColaID)
			if err != nil {
				return nil, err
			}
			e.BotContestaEn, e.BotMotivo, e.BotAtendio = f.BotVenceEn, f.BotMotivo, f.BotAtendioEn != nil
			v.Espera = &e
		}
		porID[f.ID] = v
	}
	salida := make([]ConversacionCliente, 0, len(ids))
	for _, id := range ids {
		if v, ok := porID[id]; ok {
			salida = append(salida, v)
		}
	}
	return salida, nil
}

func (m *Modulo) resumirConv(ctx context.Context, q *mensajeriabd.Queries, usuario, id int64) (ConversacionCliente, error) {
	cs, err := m.resumirConvs(ctx, q, usuario, []int64{id})
	if err != nil {
		return ConversacionCliente{}, err
	}
	if len(cs) == 0 {
		return ConversacionCliente{}, conversacionClienteNoEncontrada()
	}
	return cs[0], nil
}

// esperaDe arma los disponibles de la cola de una conversación que espera (con caché por cola).
func esperaDe(ctx context.Context, q *mensajeriabd.Queries, cache map[[2]int64][]UsuarioRef, empresa, cola *int64) (EsperaConversacion, error) {
	e := int64(0)
	if empresa != nil {
		e = *empresa
	}
	clave := [2]int64{e, -1}
	if cola != nil {
		clave[1] = *cola
	}
	us, ok := cache[clave]
	if !ok {
		var err error
		if us, err = disponiblesDe(ctx, q, e, cola); err != nil {
			return EsperaConversacion{}, err
		}
		cache[clave] = us
	}
	out := EsperaConversacion{Disponibles: []UsuarioRef{}, TotalDisponibles: int64(len(us))}
	out.Disponibles = append(out.Disponibles, us[:min(len(us), maxDisponiblesEspera)]...)
	return out, nil
}

// detalleConv arma el detalle de una conversación.
func (m *Modulo) detalleConv(ctx context.Context, q *mensajeriabd.Queries, usuario int64, c mensajeriabd.MensajeriaConversacion) (ConversacionClienteDetalle, error) {
	r, err := m.resumirConv(ctx, q, usuario, c.ID)
	if err != nil {
		return ConversacionClienteDetalle{}, err
	}
	d := ConversacionClienteDetalle{ConversacionCliente: r, Vinculos: []VinculoConversacion{}, Participantes: []ParticipanteConversacion{}}
	if d.Supervisores, d.Equipo, err = equipoDeCola(ctx, q, empresaDeConv(c), c.ColaID); err != nil {
		return d, err
	}
	vs, err := q.VinculosDeConversacion(ctx, c.ID)
	if err != nil {
		return d, err
	}
	for _, v := range vs {
		d.Vinculos = append(d.Vinculos, VinculoConversacion{Tipo: v.Tipo, ID: v.EntidadID, Referencia: v.Referencia, CreadoEn: v.CreatedAt})
	}
	ps, err := q.ParticipantesDeConversacion(ctx, c.ID)
	if err != nil {
		return d, err
	}
	for _, p := range ps {
		d.Participantes = append(d.Participantes, ParticipanteConversacion{ID: p.UsuarioID, Nombre: p.Nombre, Origen: p.Origen})
	}
	switch res, err := q.ResumenVigente(ctx, mensajeriabd.ResumenVigenteParams{ConversacionID: c.ID, Empresa: empresaDeConv(c)}); {
	case errors.Is(err, pgx.ErrNoRows):
	case err != nil:
		return d, err
	default:
		d.Resumen = &ResumenGuardadoRef{ID: res.ID, GeneradoEn: res.GeneradoEn, Desactualizado: res.MensajesNuevos > 0, MensajesNuevos: res.MensajesNuevos}
	}
	// Una conversación sin empresa cuando hay empresas registradas no muestra el cliente: podría ser
	// de otra empresa (contrato argosisp.md 0.8.0 §2.4, revisión de seguridad).
	sinEmpresa := c.EmpresaID == nil && contexto.EmpresasDe(ctx).Estado != contexto.EmpresaSinConector && contexto.EmpresasDe(ctx).Estado != contexto.EmpresaNoResuelta
	if c.ClienteID != nil && !sinEmpresa {
		filtro, err := empresaDeFiltro(ctx, q, empresaDeConv(c))
		if err != nil {
			return d, err
		}
		cl, err := q.ClienteInstantanea(ctx, *c.ClienteID)
		switch {
		case errors.Is(err, pgx.ErrNoRows):
		case err != nil:
			return d, err
		case !clienteDeEmpresa(cl, filtro):
			// La instantánea dice que el cliente ya no es de la empresa de la conversación (cambió de
			// empresa en Argos): no se muestran sus datos.
		default:
			res := &ClienteResumenConversacion{ID: cl.ID, Nombre: cl.Nombre, Codigo: cl.Codigo, Servicios: []ServicioResumenConversacion{}, SincronizadoEn: cl.SincronizadoEn}
			empresa := int64(0)
			if c.EmpresaID != nil {
				empresa = *c.EmpresaID
			}
			// Los servicios solo con clientes.ver (la visibilidad de red y ubicación también lo exige).
			var filas []mensajeriabd.IntegracionArgosServicio
			if contexto.PermisosDe(ctx).Tiene(string(nucleo.PermClientesVer)) {
				if filas, err = q.ServiciosInstantanea(ctx, cl.ID); err != nil {
					return d, err
				}
			}
			ss, err := argos.ServiciosVisibles(ctx, nil, aFilasArgos(filas), empresa)
			if err != nil {
				return d, err
			}
			for _, s := range ss {
				res.Servicios = append(res.Servicios, ServicioResumenConversacion{Servicio: s, Plan: s.PlanNombre, Zona: s.ZonaNombre})
			}
			d.ClienteResumen = res
		}
	}
	k, err := m.rolContactoDeConv(ctx, q, c)
	if err != nil {
		return d, err
	}
	if k != nil && !contexto.PermisosDe(ctx).Tiene(string(nucleo.PermClientesVer)) {
		// Los servicios (código y nombre) solo con clientes.ver, como en el resumen del cliente.
		k.Servicios = []ServicioContacto{}
		for i := range k.ACargo {
			k.ACargo[i].Servicios = []ServicioContacto{}
		}
	}
	d.RolContacto = k
	return d, nil
}

// Mensajes ----------------------------------------------------------------------------------------

// mensajesConv convierte filas de mensajes (con nombres de autores y menciones y estado de adjuntos).
func mensajesConv(ctx context.Context, q *mensajeriabd.Queries, filas []mensajeriabd.MensajeriaConversacionMensaje) ([]MensajeConversacion, error) {
	if len(filas) == 0 {
		return []MensajeConversacion{}, nil
	}
	// El código numérico del rechazo de Meta solo lo ve quien administra los números.
	administra := contexto.PermisosDe(ctx).Tiene(string(nucleo.PermMensajeriaConfigurar))
	var personas []int64
	var adjs []uuid.UUID
	for _, f := range filas {
		if f.AutorID != nil {
			personas = append(personas, *f.AutorID)
		}
		personas = append(personas, f.Menciones...)
		if id := uuidDe(f.AdjuntoID); id != nil {
			adjs = append(adjs, *id)
		}
	}
	nombres := map[int64]string{}
	if len(personas) > 0 {
		ns, err := q.NombresUsuarios(ctx, personas)
		if err != nil {
			return nil, err
		}
		for _, n := range ns {
			nombres[n.ID] = n.Nombre
		}
	}
	estados := map[uuid.UUID]mensajeriabd.EstadosAdjuntosRow{}
	if len(adjs) > 0 {
		es, err := q.EstadosAdjuntos(ctx, adjs)
		if err != nil {
			return nil, err
		}
		for _, e := range es {
			estados[e.ID] = e
		}
	}
	llamadas, err := llamadasDeMensajes(ctx, q, filas)
	if err != nil {
		return nil, err
	}
	out := make([]MensajeConversacion, 0, len(filas))
	for _, f := range filas {
		x := aMensajeConv(f, nombres, estados)
		if administra {
			x.CodigoFalla = codigoFallaDe(f)
		}
		x.BuzonDeVoz = f.BuzonDeVoz
		if id := uuidDe(f.LlamadaID); id != nil {
			if l, ok := llamadas[*id]; ok {
				x.Llamada = &l
			}
		}
		out = append(out, x)
	}
	return out, nil
}

// CodigoFalla: con qué rechazó Meta un mensaje, en números (para soporte: se busca en la
// documentación de errores de Meta).
type CodigoFalla struct {
	Status    *int32 `json:"status" nullable:"true" doc:"Status HTTP de la respuesta de Meta (null si el rechazo llegó después, por webhook)"`
	Codigo    *int32 `json:"codigo" nullable:"true" doc:"Código de error de Meta (p. ej. 190 = token; 10 y 200–299 = permisos; 131047 = fuera de la ventana de 24 h)"`
	Subcodigo *int32 `json:"subcodigo" nullable:"true"`
}

// codigoFallaDe: el código de la falla de un mensaje, o nil si Meta no dio ninguno.
func codigoFallaDe(f mensajeriabd.MensajeriaConversacionMensaje) *CodigoFalla {
	if f.FallaStatus == nil && f.FallaCodigo == nil && f.FallaSubcodigo == nil {
		return nil
	}
	return &CodigoFalla{Status: f.FallaStatus, Codigo: f.FallaCodigo, Subcodigo: f.FallaSubcodigo}
}

func aMensajeConv(f mensajeriabd.MensajeriaConversacionMensaje, nombres map[int64]string, estados map[uuid.UUID]mensajeriabd.EstadosAdjuntosRow) MensajeConversacion {
	m := MensajeConversacion{ID: f.ID, ConversacionID: f.ConversacionID, Seq: f.Seq, Direccion: f.Direccion, Tipo: f.Tipo, Texto: f.Texto,
		EstadoEntrega: f.EstadoEntrega, MotivoFalla: f.MotivoFalla, Menciones: []UsuarioRef{}, CreadoEn: f.CreadoEn, EnviadoEn: f.EnviadoEn,
		EntregadoEn: f.EntregadoEn, LeidoEn: f.LeidoEn, Automatico: f.Automatico, Origen: f.Origen, CausaFalla: causaFallaDe(f)}
	m.AutorTipo = "sistema"
	switch {
	case f.Direccion == DirEntrante:
		m.AutorTipo = "cliente"
	case f.AutorID != nil:
		m.AutorTipo = "persona"
	case f.Automatico != nil && *f.Automatico == AutomaticoAsistente:
		m.AutorTipo = "asistente_ia"
	}
	if f.AutorID != nil {
		m.Autor = &UsuarioRef{ID: *f.AutorID, Nombre: nombres[*f.AutorID]}
	}
	for _, u := range f.Menciones {
		m.Menciones = append(m.Menciones, UsuarioRef{ID: u, Nombre: nombres[u]})
	}
	if id := uuidDe(f.AdjuntoID); id != nil {
		a := &AdjuntoMensaje{ID: *id, Estado: adjuntos.EstadoPendiente, URLDescarga: adjuntos.RutaDescarga(*id), Ancho: f.AdjuntoAncho, Alto: f.AdjuntoAlto}
		if e, ok := estados[*id]; ok {
			a.Estado, a.Mime, a.Tamano = e.Estado, e.Mime, e.Tamano
		}
		m.Adjunto = a
	} else if f.MedioID != nil {
		// Medio entrante que aún se descarga de Meta.
		m.Adjunto = &AdjuntoMensaje{Estado: adjuntos.EstadoPendiente}
	}
	if f.Lat != nil && f.Lon != nil {
		m.Ubicacion = &UbicacionChat{Lat: *f.Lat, Lon: *f.Lon}
	}
	if f.Plantilla != nil {
		p := &PlantillaMensaje{Codigo: *f.Plantilla, PlantillaID: f.PlantillaWaID, Variables: map[string]string{}}
		_ = json.Unmarshal(f.Variables, &p.Variables)
		m.Plantilla = p
	}
	if len(f.Evento) > 0 {
		var e EventoSistema
		if json.Unmarshal(f.Evento, &e) == nil {
			m.Evento = &e
		}
	}
	return m
}

// nuevoMensaje son los datos de un mensaje a agregar.
type nuevoMensaje struct {
	id            uuid.UUID
	direccion     string
	tipo          string
	texto         *string
	adjunto       *uuid.UUID
	medio         *string
	lat, lon      *float64
	plantilla     *string
	plantillaWA   *int64
	variables     []byte
	autor         *int64
	menciones     []int64
	evento        *EventoSistema
	respuesta     *int64
	proveedor     *string
	hash          []byte
	clave         *string
	creadoEn      time.Time
	estadoEntrega *string
	automatico    *string
	// origen: telefono (eco) o historial (§15.2).
	origen *string
	// medidas de la imagen adjunta (null si no es imagen o no se leyeron).
	medidas medidas
}

// agregarMensaje asigna el seq (la conversación debe estar bloqueada), lo guarda y lo pone en el
// feed. Actualiza c con la última actividad.
func (m *Modulo) agregarMensaje(ctx context.Context, t *auditoria.Tx, c *mensajeriabd.MensajeriaConversacion, n nuevoMensaje) (mensajeriabd.MensajeriaConversacionMensaje, error) {
	q := mensajeriabd.New(t)
	if n.id == uuid.Nil {
		id, err := uuid.NewV7()
		if err != nil {
			return mensajeriabd.MensajeriaConversacionMensaje{}, err
		}
		n.id = id
	}
	ahora := m.ahora()
	if n.creadoEn.IsZero() {
		n.creadoEn = ahora
	}
	seq, err := q.AvanzarSeqConversacion(ctx, mensajeriabd.AvanzarSeqConversacionParams{ID: c.ID, MensajeID: pgUUID(&n.id), Ahora: ahora})
	if err != nil {
		return mensajeriabd.MensajeriaConversacionMensaje{}, err
	}
	c.UltimoSeq = seq
	if ahora.After(c.UltimaActividad) {
		c.UltimaActividad = ahora
	}
	var evento []byte
	if n.evento != nil {
		if evento, err = json.Marshal(n.evento); err != nil {
			return mensajeriabd.MensajeriaConversacionMensaje{}, err
		}
	}
	if n.menciones == nil {
		n.menciones = []int64{}
	}
	f, err := q.InsertarMensajeConversacion(ctx, mensajeriabd.InsertarMensajeConversacionParams{ID: n.id, ConversacionID: c.ID, EmpresaID: c.EmpresaID,
		Seq: seq, Direccion: n.direccion, Tipo: n.tipo, Texto: n.texto, AdjuntoID: pgUUID(n.adjunto), MedioID: n.medio, Lat: n.lat, Lon: n.lon,
		Plantilla: n.plantilla, Variables: n.variables, AutorID: n.autor, Menciones: n.menciones, Evento: evento, RespuestaRapidaID: n.respuesta,
		EstadoEntrega: n.estadoEntrega, ProveedorID: n.proveedor, HashContenido: n.hash, IdempotencyKey: n.clave, CreadoEn: n.creadoEn, Automatico: n.automatico,
		Origen: n.origen, AdjuntoAncho: n.medidas.ancho, AdjuntoAlto: n.medidas.alto, PlantillaWaID: n.plantillaWA})
	if err != nil {
		return f, err
	}
	return f, m.emitirEventoConv(ctx, t, *c, EventoConvMensajeNuevo, &f.ID, nil)
}

// sistema agrega un mensaje de sistema.
func (m *Modulo) sistema(ctx context.Context, t *auditoria.Tx, c *mensajeriabd.MensajeriaConversacion, e EventoSistema) error {
	_, err := m.agregarMensaje(ctx, t, c, nuevoMensaje{direccion: DirSistema, tipo: "sistema", evento: &e})
	return err
}

// Feed ----------------------------------------------------------------------------------------------

// emitirEventoConv agrega el cambio al feed de la bandeja con el candado de la empresa hasta el
// COMMIT (los ids quedan en orden de COMMIT) y avisa con NOTIFY.
func (m *Modulo) emitirEventoConv(ctx context.Context, t *auditoria.Tx, c mensajeriabd.MensajeriaConversacion, tipo string, mensaje *uuid.UUID, usuario *int64) error {
	q := mensajeriabd.New(t)
	clave := strconv.FormatInt(empresaDeConv(c), 10)
	if err := q.CandadoChat(ctx, "conv:eventos:"+clave); err != nil {
		return err
	}
	if _, err := q.InsertarEventoConv(ctx, mensajeriabd.InsertarEventoConvParams{EmpresaID: c.EmpresaID, ConversacionID: c.ID, Tipo: tipo,
		MensajeID: pgUUID(mensaje), UsuarioID: usuario, OcurridoEn: m.ahora()}); err != nil {
		return err
	}
	return q.NotificarConv(ctx, clave)
}

// Errores comunes ------------------------------------------------------------------------------------

func usuarioNoDisponibleConv() *nucleo.Problema {
	return nucleo.ReglaNegocio("usuario_no_disponible", "Ese usuario no existe, no está activo, no opera en esta empresa o no atiende conversaciones")
}

func campoConv(campo, mensaje, regla string) *nucleo.Problema {
	return nucleo.Validacion(nucleo.ErrorCampo{Field: campo, Message: mensaje, Rule: regla})
}

func reglaConv(codigo, detalle string) *nucleo.Problema {
	return nucleo.NuevoProblema(http.StatusUnprocessableEntity, codigo, "No se puede", detalle)
}

func nombrePtr(s string) *string { return &s }

// aFilasArgos convierte filas de la instantánea leídas con las consultas de mensajería (mismo
// esquema) al tipo de argos, para usar su convertidor y su recorte por permisos (§2.4).
func aFilasArgos(filas []mensajeriabd.IntegracionArgosServicio) []argosbd.IntegracionArgosServicio {
	salida := make([]argosbd.IntegracionArgosServicio, len(filas))
	for i, f := range filas {
		salida[i] = argosbd.IntegracionArgosServicio(f)
	}
	return salida
}
