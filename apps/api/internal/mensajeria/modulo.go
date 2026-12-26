// Package mensajeria es el servicio de mensajería de Iris (contrato Iris ↔ ArgosISP 0.6.0 §6,
// fase 1): avisos con plantillas aprobadas, permisos de contacto, reglas contra spam y webhooks de
// entrega hacia Argos. Corre en su propio proceso (cmd/mensajeria) con su schema `mensajeria`; la
// API reenvía /api/v1/mensajeria a ese proceso. Ver README.md.
package mensajeria

import (
	"context"
	"fmt"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/campo"
	"github.com/HCDestroyer/iris/apps/api/internal/comercial"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/argos"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/conector"
	mensajeriabd "github.com/HCDestroyer/iris/apps/api/internal/mensajeria/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria/relevo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/adjuntos"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/config"
	"github.com/HCDestroyer/iris/apps/api/internal/soporte"
)

// Cola de River de la mensajería: la trabaja solo el proceso de mensajería.
const Cola = "mensajeria"

// MetaURLPorDefecto es la Graph API de Meta (WhatsApp Cloud API).
const MetaURLPorDefecto = "https://graph.facebook.com/v21.0"

// Contactos da el contacto de un cliente de Argos desde la instantánea (§2.2), refrescada si tiene
// más de 24 h. La implementa argos.Modulo.ContactoCliente.
type Contactos interface {
	ContactoCliente(ctx context.Context, clienteID int64) (argos.ContactoArgos, error)
}

// Ventana es un horario diario en minutos desde la medianoche local; Inicio > Fin cruza la
// medianoche (21:00–07:00).
type Ventana struct {
	Inicio, Fin int
}

// Config del módulo.
type Config struct {
	// Cifrador de las credenciales de los canales y del secreto del receptor de Argos. nil = no se
	// pueden configurar canales ni firmar webhooks.
	Cifrador *nucleo.Cifrador
	// Contactos de Argos (nil = sin Argos: ningún cliente tiene contacto).
	Contactos Contactos
	// Encolar jobs de River en la transacción del caso de uso (nil = no se encola: OpenAPI).
	Encolar conector.Encolador
	// Simulado: las empresas sin canal configurado usan el canal simulado (desarrollo y CI).
	// Nunca en producción (IRIS_MENSAJERIA_SIMULADO): sin canal, el aviso es bloqueado/canal_no_disponible.
	Simulado bool
	// LimiteDiario de avisos automáticos por cliente y día (3, §6.5).
	LimiteDiario int
	// PorMinuto: envíos por minuto por número remitente (20, §6.5).
	PorMinuto int
	// Silencio: horario sin envíos (21:00–07:00, hora de Guatemala).
	Silencio Ventana
	// Zona de los días y el silencio (America/Guatemala).
	Zona *time.Location
	// MetaURL de la Graph API (pruebas: un servidor falso).
	MetaURL string
	// Llamadas: la Graph API de llamadas de WhatsApp (voz E1). nil = el cliente real sobre MetaURL.
	Llamadas GraphLlamadas
	// Plantillas: la Graph API de plantillas de WhatsApp. nil = el cliente real sobre MetaURL.
	Plantillas GraphPlantillas
	// HTTPMeta hacia Meta; HTTPArgos hacia el receptor de Argos (con la protección contra SSRF).
	HTTPMeta  *http.Client
	HTTPArgos *http.Client
	// SinConfirmar: un aviso en cola sin acuse del canal después de esto falla con agotado (72 h).
	SinConfirmar time.Duration
	// Ahora (pruebas).
	Ahora func() time.Time
	// Version de Iris (User-Agent).
	Version string
	// ContratoIris: la versión del contrato con Argos que habla Iris ("" = argos.ContratoIris; las
	// pruebas fijan una más nueva). Lo que Iris hace hacia Argos vale solo si la alcanzan las dos: esta
	// y la acordada con el conector (conector.ContratoAcordado).
	ContratoIris string

	// Chat interno del equipo (contratos/chat.md).
	// ChatPorMinuto: mensajes por minuto por usuario (30).
	ChatPorMinuto int
	// ChatPlazoEliminar: hasta cuándo el autor puede eliminar un mensaje (15 min).
	ChatPlazoEliminar time.Duration
	// ChatLatido: comentario de SSE para que proxies y teléfonos no corten la conexión (25 s).
	ChatLatido time.Duration
	// ChatDuracionMax: cada flujo SSE se cierra después de esto (30 min) y el cliente se reconecta
	// con Last-Event-ID: así se vuelven a verificar la sesión y los permisos.
	ChatDuracionMax time.Duration
	// ChatRetencion: días que se guarda el feed de eventos (7 días); un cursor más viejo es 410.
	ChatRetencion time.Duration
	// ChatSSEMax: flujos SSE abiertos en el proceso (IRIS_CHAT_SSE_MAX, 1000); el siguiente, 503.
	ChatSSEMax int
	// ChatSSEPorUsuario: flujos SSE por usuario en el proceso (5); el sexto, 429.
	ChatSSEPorUsuario int
	// ChatLecturas: lecturas del feed a la vez desde los flujos SSE (16): un NOTIFY despierta a
	// muchos flujos y no deben tomar todo el pool.
	ChatLecturas int
	// ChatFotosSinEnviar: una foto del chat que ningún mensaje muestra se retira después de esto
	// (48 h).
	ChatFotosSinEnviar time.Duration
	// Almacen de los adjuntos (el mismo que la API): para borrar la foto de un mensaje eliminado.
	// nil = solo se rechaza (no se puede ver ni descargar) y queda en el log.
	Almacen adjuntos.Almacen

	// Bandeja de conversaciones con clientes (contratos/conversaciones.md).
	// Argos: búsqueda por teléfono, instantánea, boletas y promesas (nil = sin Argos).
	Argos ArgosAtencion
	// Soporte, Campo y Comercial: los casos que la bandeja reutiliza (crear ticket, orden y
	// prospecto). nil = esa acción responde 503.
	Soporte   *soporte.Modulo
	Campo     *campo.Modulo
	Comercial *comercial.Modulo
	// MaxMedioEntrante: bytes de un archivo que manda el cliente (25 MB).
	MaxMedioEntrante int64
	// BaseURL pública de Iris (IRIS_BASE_URL): los enlaces de manuales para el cliente.
	BaseURL string
	// EnlaceManual: cuánto vale un enlace público a un manual (30 días).
	EnlaceManual time.Duration

	// Conexión con Meta y QR (contratos/conversaciones.md §15).
	// Meta: la conexión fija del entorno (IRIS_META_MODO=saas); vacía = la configura el administrador.
	Meta MetaEntorno
	// ServicioCentral: el cliente del servicio central «Iris Cloud» (modo compartida). nil = aún no
	// existe y todo responde servicio_central_no_disponible.
	ServicioCentral RegistroMeta

	// Asistente de IA (contratos/conversaciones.md §16).
	// FabricaIA arma el proveedor de una empresa (nil = NuevoProveedor; pruebas: uno falso).
	FabricaIA FabricaProveedor
	// PlazoIA: cuánto se espera una sugerencia o un resumen (90 s; Ollama puede tardar 20–40 s).
	PlazoIA time.Duration
	// PlazoPruebaIA: probar la conexión y listar modelos (30 s).
	PlazoPruebaIA time.Duration
	// RetardoFallaPruebaIA: una falla de probar o de listar modelos responde, como pronto, a este tiempo
	// del inicio (12 s: más que los 10 s de conexión), para que la latencia no sirva de oráculo de
	// puertos abiertos o cerrados.
	RetardoFallaPruebaIA time.Duration
	// PermitirLoopbackIA: el servidor de IA puede estar en loopback (127.0.0.0/8, ::1, localhost;
	// IRIS_ASISTENTE_PERMITIR_LOOPBACK, para Ollama en el mismo host). Por defecto no.
	PermitirLoopbackIA bool
	// RedesPermitidasIA: IRIS_ASISTENTE_REDES_PERMITIDAS. Si no está vacía, el proveedor del asistente
	// solo puede estar en una IP no pública dentro de estas redes (RedIA); vacía, cualquier privada.
	RedesPermitidasIA []netip.Prefix
	// RedesInternasIA: IRIS_RED_COMPOSE, la subred de los servicios de la instalación: el proveedor del
	// asistente nunca puede estar ahí.
	RedesInternasIA []netip.Prefix
	// IPsSinLimite: las IP que no identifican a un cliente (IRIS_RED_COMPOSE y los proxies confiables):
	// los límites por IP de los endpoints públicos no las cuentan.
	IPsSinLimite []netip.Prefix
	// SondeoCancelacionIA: cada cuánto una generación mira si la descartaron (2 s).
	SondeoCancelacionIA time.Duration
	// EsperaAsistente: en modo automático, cuánto se espera desde el último mensaje del cliente
	// para juntar mensajes seguidos (20 s).
	EsperaAsistente time.Duration

	// Centralita Issabel (contratos/voz.md §3.12, E4a).
	// CentralitaLoopback permite el AMI en loopback (solo pruebas).
	CentralitaLoopback bool
	// CentralitaPuertos: puertos del AMI permitidos además del 5039 (instalación; pruebas).
	CentralitaPuertos []int
	// CentralitaPlazo para conectar y entrar (10 s).
	CentralitaPlazo time.Duration
	// CentralitaRevision: cada cuánto el motor revisa centralitas y extensiones (30 s).
	CentralitaRevision time.Duration
	// CentralitaGracia: una caída más corta no cambia el estado (60 s).
	CentralitaGracia time.Duration
	// CentralitaPing: latido al AMI (20 s).
	CentralitaPing time.Duration
	// CentralitaEventosSeg: eventos por segundo que se procesan como mucho (200).
	CentralitaEventosSeg int

	// Teléfono de Iris (contratos/voz.md §3.12, E4c).
	// TURN: lo que el .env dice del relevo de audio (puertos, socket, IRIS_TELEFONO_APAGADO y lo que se
	// importa una vez de una instalación anterior). Lo demás se configura en el panel (telefono_relevo.go).
	TURN TURNEntorno
	// TelefonoLatido: cada cuánto el puente revisa la sesión, los permisos y la extensión (10 s).
	TelefonoLatido time.Duration
	// TelefonoVidaMax: una conexión del teléfono no vive más que esto (12 h).
	TelefonoVidaMax time.Duration
	// Guardia del teléfono de la app (llamadas entrantes en la app, §3.12).
	// GuardiaRevision: cada cuánto se revisan las guardias (5 s).
	GuardiaRevision time.Duration
	// GuardiaVida: cuánto vale una guardia que la app no renueva (24 h).
	GuardiaVida time.Duration
	// TimbreEspera: cuánto suena una entrante esperando al teléfono antes de pasar a «no disponible» (30 s).
	TimbreEspera time.Duration
	// GuardiaReintento: la espera antes de volver a intentar registrar una guardia que no pudo (60 s).
	GuardiaReintento time.Duration
}

// Modulo reúne los casos de uso.
type Modulo struct {
	cfg Config

	// asociarPorContactos asocia una conversación sin cliente tras leer los contactos de Argos (B22).
	asociarPorContactos *auditoria.Caso[entradaAsociarPorContactos, bool]
	// contactosArgosCambiados quita la verificación a las conversaciones de un contacto que Argos quitó.
	contactosArgosCambiados *auditoria.Caso[entradaContactosArgos, int]

	// saldos: caché corta de «tiene saldo vencido» por empresa y cliente (voz; solo en memoria).
	saldosMu sync.Mutex
	saldos   map[[2]int64]*saldoLlamada

	// Relevo: el relevo de audio del teléfono de Iris (contratos/voz.md §3.12, E4c).
	Relevo CasosRelevo

	// ServidorIA: el servidor de IA de la instalación (contratos/voz.md §4).
	ServidorIA *CasosServidorIA

	EnviarAviso *EnviarAviso
	// ReenviarWebhook vuelve a la cola un webhook agotado hacia Argos (0.14.0 §6.6).
	ReenviarWebhook *auditoria.Caso[EntradaReenviarWebhook, WebhookSalida]
	VerAviso        *auditoria.Caso[EntradaVerAviso, AvisoDetalle]
	// Enlace de un solo uso para cambiar el Wi-Fi (asistente_equipos.go; 0.9.0 §12.4, B14).
	VerEnlaceWifi           *auditoria.Caso[string, EnlaceWifiPublico]
	UsarEnlaceWifi          *auditoria.Caso[EntradaWifiPublico, WifiPedido]
	RegistrarConsentimiento *RegistrarConsentimiento
	ListarPlantillas        *auditoria.Caso[EntradaPlantillas, ListaPlantillas]
	// PlantillasArgos: lo que Argos lee de las plantillas de WhatsApp de una empresa (§6.7, B32).
	PlantillasArgos *auditoria.Caso[EntradaPlantillasArgos, ListaPlantillasArgos]
	// GestionesCobro: gestiones de cobro hacia Argos (contrato 0.13.0 §3.12, B31).
	GestionesCobro  *GestionesCobro
	CrearCanal      *CasoCanal[EntradaCrearCanal]
	ActualizarCanal *CasoCanal[EntradaActualizarCanal]
	ActivarCanal    *auditoria.Caso[EntradaCambioCanal, Canal]
	DesactivarCanal *auditoria.Caso[EntradaCambioCanal, Canal]
	ListarCanales   *auditoria.Caso[struct{}, ListaCanales]
	VerCanal        *auditoria.Caso[EntradaVerCanal, Canal]
	ProbarCanal     *ProbarCanal
	RecibirMeta     *auditoria.Caso[EntradaMeta, MetaRecibido]
	VerificarMeta   *auditoria.Caso[EntradaVerificarMeta, string]

	// Chat interno del equipo.
	Chat casosChat
	// Bandeja de conversaciones con clientes.
	Conv casosConv
	// Voz: llamadas de WhatsApp contestadas en el panel (contratos/voz.md, E1).
	Voz casosVoz
	// Horarios y manuales (PR B).
	Horarios casosHorarios
	// Plantillas de WhatsApp por cuenta (contratos/plantillas-whatsapp.md).
	PlantillasWA casosPlantillasWA
	// Conexión con Meta, QR y préstamo de números (§15).
	Meta casosMeta
	// Asistente de IA (§16).
	Asistente casosAsistente
	// Centralita: conexión, extensiones y llamadas de la centralita Issabel (E4a).
	Centralita casosCentralita
	// despertarCentralitas: los NOTIFY iris_centralitas (los lee EscucharConversaciones).
	despertarCentralitas chan string
	// idProceso: el dueño del arriendo de las conexiones AMI de este proceso.
	idProceso string
	// guardias: las guardias del teléfono que corre este proceso (telefono_guardia.go).
	guardias *gestorGuardias
	// topeTimbres y rechazosTimbre: el freno del rechazo sin sesión y los rechazos sin auditar.
	topeTimbres topeTimbres
	// limiteIPTimbres: claves inválidas por IP (el valor cero usa MaxTimbresInvalidosPorIP).
	limiteIPTimbres nucleo.LimiteIP
	// limiteEnlaceWifi: todas las peticiones del enlace público de Wi-Fi por IP (Permitir).
	limiteEnlaceWifi nucleo.LimiteIP
	rechazosTimbre   atomic.Int64
	// difusorConv despierta los flujos SSE de la bandeja (NOTIFY iris_conversaciones).
	difusorConv *difusor
	// alRecibir: lo que pasa después de guardar un mensaje del cliente (fuera de horario, PR B).
	alRecibir func(ctx context.Context, t *auditoria.Tx, c *mensajeriabd.MensajeriaConversacion, canal mensajeriabd.MensajeriaCanal,
		f mensajeriabd.MensajeriaConversacionMensaje) error
	abrirFlujoConv   *auditoria.Caso[entradaFlujo, flujoConv]
	prepararMedio    *auditoria.Caso[uuid.UUID, medioPorBajar]
	guardarMedio     *auditoria.Caso[medioBajado, struct{}]
	prepararMensaje  *auditoria.Caso[uuid.UUID, mensajePreparado]
	registrarMensaje *auditoria.Caso[entradaRegistrarMensaje, registrado]
	prepararBoleta   *auditoria.Caso[uuid.UUID, boletaPorEnviar]
	resultadoBoleta  *auditoria.Caso[resultadoBoleta, struct{}]
	vencerSLA        *auditoria.Caso[struct{}, int]
	vencerDisp       *auditoria.Caso[int64, bool]
	auditarBot       *auditoria.Caso[botAuditado, struct{}]
	dispararBot      *auditoria.Caso[int64, bool]
	botDiferido      *auditoria.Caso[int64, bool]
	permisoBoleta    *auditoria.Caso[int64, alcanceConv]
	// permisoCuentasCliente: «Enviar cuentas» (conversaciones.responder, contrato con Argos 0.8.0 §7.8).
	permisoCuentasCliente *auditoria.Caso[int64, alcanceConv]
	// revisionCuentas: textos con números de cuenta escritos a mano (§10.3, filas 12 a 14).
	revisionCuentas *auditoria.Caso[struct{}, RevisionCuentas]
	// Aprobar y rechazar boletas (contrato con Argos 0.7.0 §7.7).
	boletas       *DecidirBoleta
	verBoleta     *auditoria.Caso[EntradaBoletaID, Boleta]
	listarBoletas *auditoria.Caso[EntradaConversacion, ListaBoletas]
	// difusor despierta los flujos SSE con el NOTIFY iris_chat (EscucharChat).
	difusor *difusor
	// lecturas: semáforo de las lecturas del feed de los flujos SSE (ChatLecturas).
	lecturas chan struct{}
	// resumenes: GET /chat/resumen reciente por usuario y empresa (tope de frecuencia, en memoria).
	resumenes *cacheResumen
	// trasLeerCabeza: solo pruebas (entre la cabeza y los eventos de leerFeed).
	trasLeerCabeza func()
	// antesDeProbarRegistro: solo pruebas (entre la preparación de «Probar registro» y el REGISTER).
	antesDeProbarRegistro func()
	// trasProbarRegistro: solo pruebas (después del REGISTER, con el contexto de la petición).
	trasProbarRegistro func(ctx context.Context)
	// antesDeLeerFlujo: solo pruebas (en los flujos SSE del chat y la bandeja, entre la autorización
	// que da el alcance y la lectura del feed; recibe el usuario del flujo). Se fija antes de abrirlos.
	antesDeLeerFlujo func(usuario int64)
	// trasPrepararCuentas: pruebas; corre entre armar el texto de «Enviar cuentas» y la transacción.
	trasPrepararCuentas func(empresa *int64)
	// alRevalidarFlujo: solo pruebas (cada revalidación de un flujo SSE del chat o la bandeja, con el
	// usuario del flujo y dónde: pagina, latido o toque). Se fija antes de abrirlos.
	alRevalidarFlujo func(usuario int64, donde string)
	// sondeoSiguienteIA: solo pruebas (hace fallar el sondeo de lo «siguiente» del servidor de IA).
	sondeoSiguienteIA func() error
	// fallarFila: solo pruebas (un error en una fila del barrido de disponibilidad o del bot).
	fallarFila  func(id int64) error
	retirarFoto *auditoria.Caso[uuid.UUID, string]

	prepararEnvio   *auditoria.Caso[entradaPreparar, preparado]
	registrarEnvio  *auditoria.Caso[entradaRegistrar, registrado]
	procesarMeta    *auditoria.Caso[int64, struct{}]
	vencerAvisos    *auditoria.Caso[struct{}, int]
	entregarWebhook *auditoria.Caso[entradaEntregar, struct{}]
}

// Nuevo arma el módulo con los valores por defecto.
func Nuevo(cfg Config) *Modulo {
	if cfg.LimiteDiario <= 0 {
		cfg.LimiteDiario = 3
	}
	if cfg.PorMinuto <= 0 {
		cfg.PorMinuto = 20
	}
	if cfg.Silencio == (Ventana{}) {
		cfg.Silencio = Ventana{Inicio: 21 * 60, Fin: 7 * 60}
	}
	if cfg.Zona == nil {
		zona, err := time.LoadLocation("America/Guatemala")
		if err != nil {
			zona = time.FixedZone("America/Guatemala", -6*3600)
		}
		cfg.Zona = zona
	}
	if cfg.MetaURL == "" {
		cfg.MetaURL = MetaURLPorDefecto
	}
	cfg.MetaURL = strings.TrimRight(cfg.MetaURL, "/")
	if cfg.HTTPMeta == nil {
		cfg.HTTPMeta = &http.Client{Timeout: 15 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	}
	if cfg.HTTPArgos == nil {
		cfg.HTTPArgos = conector.NuevoHTTP(nil)
	}
	if cfg.SinConfirmar <= 0 {
		cfg.SinConfirmar = 72 * time.Hour
	}
	if cfg.Ahora == nil {
		cfg.Ahora = time.Now
	}
	if cfg.ChatPorMinuto <= 0 {
		cfg.ChatPorMinuto = 30
	}
	if cfg.ChatPlazoEliminar <= 0 {
		cfg.ChatPlazoEliminar = 15 * time.Minute
	}
	if cfg.ChatLatido <= 0 {
		cfg.ChatLatido = 25 * time.Second
	}
	if cfg.ChatDuracionMax <= 0 {
		cfg.ChatDuracionMax = 30 * time.Minute
	}
	if cfg.ChatRetencion <= 0 {
		cfg.ChatRetencion = 7 * 24 * time.Hour
	}
	if cfg.ChatSSEMax <= 0 {
		cfg.ChatSSEMax = 1000
	}
	if cfg.ChatSSEPorUsuario <= 0 {
		cfg.ChatSSEPorUsuario = 5
	}
	if cfg.ChatLecturas <= 0 {
		cfg.ChatLecturas = 16
	}
	if cfg.ChatFotosSinEnviar <= 0 {
		cfg.ChatFotosSinEnviar = 48 * time.Hour
	}
	if cfg.MaxMedioEntrante <= 0 {
		cfg.MaxMedioEntrante = 25 << 20
	}
	if cfg.FabricaIA == nil {
		cfg.FabricaIA = NuevoProveedor
	}
	if cfg.PlazoIA <= 0 {
		cfg.PlazoIA = 90 * time.Second
	}
	if cfg.PlazoPruebaIA <= 0 {
		cfg.PlazoPruebaIA = 30 * time.Second
	}
	if cfg.RetardoFallaPruebaIA <= 0 {
		cfg.RetardoFallaPruebaIA = RetardoFallaPruebaIA
	}
	if cfg.SondeoCancelacionIA <= 0 {
		cfg.SondeoCancelacionIA = 2 * time.Second
	}
	if cfg.EsperaAsistente <= 0 {
		cfg.EsperaAsistente = 20 * time.Second
	}
	if cfg.CentralitaPlazo <= 0 {
		cfg.CentralitaPlazo = 10 * time.Second
	}
	if cfg.CentralitaRevision <= 0 {
		cfg.CentralitaRevision = centralitaRevision
	}
	if cfg.CentralitaGracia <= 0 {
		cfg.CentralitaGracia = centralitaGracia
	}
	if cfg.CentralitaPing <= 0 {
		cfg.CentralitaPing = centralitaPing
	}
	if cfg.CentralitaEventosSeg <= 0 {
		cfg.CentralitaEventosSeg = centralitaEventosSeg
	}
	if cfg.TelefonoLatido <= 0 {
		cfg.TelefonoLatido = 10 * time.Second
	}
	if cfg.TelefonoVidaMax <= 0 {
		cfg.TelefonoVidaMax = 12 * time.Hour
	}
	if cfg.GuardiaRevision <= 0 {
		cfg.GuardiaRevision = 5 * time.Second
	}
	if cfg.GuardiaVida <= 0 {
		cfg.GuardiaVida = 24 * time.Hour
	}
	if cfg.TimbreEspera <= 0 {
		cfg.TimbreEspera = 30 * time.Second
	}
	if cfg.GuardiaReintento <= 0 {
		cfg.GuardiaReintento = time.Minute
	}
	if cfg.TURN.Vida <= 0 {
		cfg.TURN.Vida = 10 * time.Minute
	}
	if cfg.TURN.Puerto == 0 {
		cfg.TURN.Puerto, cfg.TURN.PuertoMin, cfg.TURN.PuertoMax = 3478, 49160, 49660
	}
	if cfg.TURN.Socket == "" {
		cfg.TURN.Socket = relevo.SocketPorDefecto
	}
	if cfg.EnlaceManual <= 0 {
		cfg.EnlaceManual = 30 * 24 * time.Hour
	}
	m := &Modulo{cfg: cfg, difusor: nuevoDifusor(), difusorConv: nuevoDifusor(), lecturas: make(chan struct{}, cfg.ChatLecturas),
		resumenes:        nuevoCacheResumen(vigenciaResumen),
		limiteIPTimbres:  nucleo.LimiteIP{Max: MaxTimbresInvalidosPorIP, Ventana: VentanaTimbresIP, Excluidas: cfg.IPsSinLimite},
		limiteEnlaceWifi: nucleo.LimiteIP{Max: MaxEnlaceWifiPorIP, Ventana: VentanaEnlaceWifiIP, Excluidas: cfg.IPsSinLimite}}
	m.EnviarAviso = nuevoEnviarAviso(m)
	m.ReenviarWebhook = nuevoReenviarWebhook(m)
	m.VerAviso = nuevoVerAviso(m)
	m.RegistrarConsentimiento = nuevoRegistrarConsentimiento(m)
	m.ListarPlantillas = nuevoListarPlantillas(m)
	m.PlantillasArgos = m.nuevoPlantillasArgos()
	m.CrearCanal = nuevoCasoCrearCanal(m)
	m.ActualizarCanal = nuevoCasoActualizarCanal(m)
	m.ActivarCanal = nuevoCambioCanal(m, "mensajeria.activar_canal", true)
	m.DesactivarCanal = nuevoCambioCanal(m, "mensajeria.desactivar_canal", false)
	m.ListarCanales = nuevoListarCanales(m)
	m.VerCanal = nuevoVerCanal(m)
	m.ProbarCanal = nuevoProbarCanal(m)
	m.RecibirMeta = nuevoRecibirMeta(m)
	m.VerificarMeta = nuevoVerificarMeta(m)
	m.prepararEnvio = nuevoPrepararEnvio(m)
	m.registrarEnvio = nuevoRegistrarEnvio(m)
	m.procesarMeta = nuevoProcesarMeta(m)
	m.vencerAvisos = nuevoVencerAvisos(m)
	m.entregarWebhook = nuevoEntregarWebhook(m)
	m.Chat = nuevosCasosChat(m)
	m.retirarFoto = nuevoRetirarFotoSinEnviar(m)
	m.Conv = nuevosCasosConv(m)
	m.GestionesCobro = &GestionesCobro{registrar: m.nuevoRegistrarGestionCobro(), Listar: m.nuevoListarGestionesCobro()}
	m.asociarPorContactos = nuevoAsociarPorContactos(m)
	m.contactosArgosCambiados = nuevoContactosArgosCambiados(m)
	m.Voz = nuevosCasosVoz(m)
	m.ServidorIA = nuevosCasosServidorIA(m)
	m.abrirFlujoConv = nuevoAbrirFlujoConv(m)
	m.prepararMedio = nuevoPrepararMedio(m)
	m.guardarMedio = nuevoGuardarMedio(m)
	m.prepararMensaje = nuevoPrepararMensaje(m)
	m.registrarMensaje = nuevoRegistrarMensaje(m)
	m.prepararBoleta = nuevoPrepararBoleta(m)
	m.resultadoBoleta = nuevoResultadoBoleta(m)
	m.vencerSLA = nuevoVencerSLA(m)
	m.vencerDisp = nuevoVencerDisponibilidad(m)
	m.dispararBot = nuevoDispararBot(m)
	m.botDiferido = nuevoBotDiferido(m)
	m.auditarBot = nuevoAuditarBot()
	m.permisoBoleta = nuevoPermisoBoleta()
	m.permisoCuentasCliente = nuevoAlcanceCuentas("conversaciones.texto_cuentas", nucleo.PermConversacionesResponder)
	m.revisionCuentas = nuevaRevisionCuentas()
	m.boletas = nuevoDecidirBoleta(m)
	m.verBoleta = nuevoVerBoleta(m)
	m.listarBoletas = nuevoListarBoletas(m)
	m.alRecibir = m.alRecibirBandeja
	m.Horarios = nuevosCasosHorarios(m)
	m.PlantillasWA = nuevosCasosPlantillasWA(m)
	m.Meta = nuevosCasosMeta(m)
	m.Asistente = nuevosCasosAsistente(m)
	m.Centralita = nuevosCasosCentralita(m)
	m.Relevo = nuevosCasosRelevo(m)
	m.despertarCentralitas = make(chan string, 64)
	m.idProceso = uuid.Must(uuid.NewV7()).String()
	m.guardias = nuevoGestorGuardias(m)
	m.VerEnlaceWifi = m.nuevoVerEnlaceWifi()
	m.UsarEnlaceWifi = m.nuevoUsarEnlaceWifi()
	return m
}

// ValidarCentralitas comprueba los tiempos del motor de la centralita: el plazo de la conexión y de
// la base tiene que ser menor que el latido. Si no, el arriendo no alcanza para la renovación
// siguiente y dos réplicas podrían quedar conectadas a la vez. cmd/mensajeria no arranca sin esto.
func (m *Modulo) ValidarCentralitas() error {
	if m.cfg.CentralitaPlazo >= m.cfg.CentralitaPing {
		return fmt.Errorf("mensajeria: CentralitaPlazo (%s) tiene que ser menor que CentralitaPing (%s)", m.cfg.CentralitaPlazo, m.cfg.CentralitaPing)
	}
	return nil
}

// Config devuelve la configuración (con los valores por defecto).
func (m *Modulo) Config() Config { return m.cfg }

func (m *Modulo) ahora() time.Time { return m.cfg.Ahora().UTC() }

// encolar inserta un job en la transacción (no hace nada sin Encolar).
func (m *Modulo) encolar(ctx context.Context, tx pgx.Tx, args river.JobArgs) error {
	if m.cfg.Encolar == nil {
		return nil
	}
	return m.cfg.Encolar(ctx, tx, args)
}

// Entorno ------------------------------------------------------------------------------------

// Entorno es la configuración del proceso de mensajería que viene de IRIS_MENSAJERIA_*.
type Entorno struct {
	// Puerto HTTP del proceso (IRIS_MENSAJERIA_PUERTO, 3510).
	Puerto int
	// URL con que la API reenvía /api/v1/mensajeria (IRIS_MENSAJERIA_URL; vacía = 503).
	URL          string
	Simulado     bool
	LimiteDiario int
	PorMinuto    int
	Silencio     Ventana
	MetaURL      string
	// RedesArgos: redes internas permitidas hacia el receptor de Argos (IRIS_ARGOS_REDES_PERMITIDAS).
	RedesArgos []netip.Prefix
	// ChatSSEMax: flujos SSE del chat abiertos a la vez en el proceso (IRIS_CHAT_SSE_MAX, 1000).
	ChatSSEMax int
	// Meta: conexión fija del entorno (IRIS_META_MODO=saas y sus IRIS_META_*).
	Meta MetaEntorno
	// PermitirLoopbackIA: IRIS_ASISTENTE_PERMITIR_LOOPBACK (false).
	PermitirLoopbackIA bool
	// RedesPermitidasIA: IRIS_ASISTENTE_REDES_PERMITIDAS (CIDR o IP separadas por coma; vacía = cualquier
	// IP privada, como antes). RedesInternasIA: IRIS_RED_COMPOSE (siempre bloqueadas para el asistente).
	RedesPermitidasIA []netip.Prefix
	RedesInternasIA   []netip.Prefix
	// TURN del teléfono de Iris (IRIS_TELEFONO_APAGADO, IRIS_TURN_PUERTO*, IRIS_TURN_SOCKET, IRIS_TURN_VIDA y,
	// para importar una vez, IRIS_TURN_URLS, IRIS_TURN_SECRETO, IRIS_TURN_RELAY_IP, IRIS_TURN_ISSABEL_IP).
	TURN TURNEntorno
}

// EntornoDesdeVariables lee IRIS_MENSAJERIA_*:
//
//	IRIS_MENSAJERIA_PUERTO (3510), IRIS_MENSAJERIA_URL (la usa la API), IRIS_MENSAJERIA_SIMULADO
//	(false), IRIS_MENSAJERIA_LIMITE_DIARIO (3), IRIS_MENSAJERIA_POR_MINUTO (20),
//	IRIS_MENSAJERIA_SILENCIO (21:00-07:00), IRIS_MENSAJERIA_META_URL (Graph API v21.0),
//	IRIS_CHAT_SSE_MAX (1000 flujos SSE del chat por proceso).
func EntornoDesdeVariables() (Entorno, error) {
	e := Entorno{Puerto: 3510, LimiteDiario: 3, PorMinuto: 20, Silencio: Ventana{Inicio: 21 * 60, Fin: 7 * 60}, MetaURL: MetaURLPorDefecto,
		URL: strings.TrimSpace(os.Getenv("IRIS_MENSAJERIA_URL"))}
	var errs []string
	e.ChatSSEMax = 1000
	enteros := map[string]*int{"IRIS_MENSAJERIA_PUERTO": &e.Puerto, "IRIS_MENSAJERIA_LIMITE_DIARIO": &e.LimiteDiario, "IRIS_MENSAJERIA_POR_MINUTO": &e.PorMinuto,
		"IRIS_CHAT_SSE_MAX": &e.ChatSSEMax}
	for nombre, destino := range enteros {
		if v := strings.TrimSpace(os.Getenv(nombre)); v != "" {
			n, err := strconv.Atoi(v)
			if err != nil || n <= 0 || n > 65535 {
				errs = append(errs, nombre+" inválido: "+v)
				continue
			}
			*destino = n
		}
	}
	if v := strings.TrimSpace(os.Getenv("IRIS_MENSAJERIA_SIMULADO")); v != "" {
		b, err := strconv.ParseBool(v)
		if err != nil {
			errs = append(errs, "IRIS_MENSAJERIA_SIMULADO inválido: "+v)
		}
		e.Simulado = b
	}
	if v := strings.TrimSpace(os.Getenv("IRIS_ASISTENTE_PERMITIR_LOOPBACK")); v != "" {
		b, err := strconv.ParseBool(v)
		if err != nil {
			errs = append(errs, "IRIS_ASISTENTE_PERMITIR_LOOPBACK inválido: "+v)
		}
		e.PermitirLoopbackIA = b
	}
	for _, v := range []struct {
		nombre  string
		destino *[]netip.Prefix
	}{{"IRIS_ASISTENTE_REDES_PERMITIDAS", &e.RedesPermitidasIA}, {"IRIS_RED_COMPOSE", &e.RedesInternasIA}} {
		redes, err := config.ParsearRedes(os.Getenv(v.nombre))
		if err != nil {
			errs = append(errs, v.nombre+" inválido: "+err.Error())
		}
		*v.destino = redes
	}
	if v := strings.TrimSpace(os.Getenv("IRIS_MENSAJERIA_SILENCIO")); v != "" {
		s, err := ParsearVentana(v)
		if err != nil {
			errs = append(errs, "IRIS_MENSAJERIA_SILENCIO inválido (HH:MM-HH:MM): "+v)
		}
		e.Silencio = s
	}
	if v := strings.TrimSpace(os.Getenv("IRIS_MENSAJERIA_META_URL")); v != "" {
		if !strings.HasPrefix(v, "https://") && !strings.HasPrefix(v, "http://") {
			errs = append(errs, "IRIS_MENSAJERIA_META_URL inválida: "+v)
		}
		e.MetaURL = v
	}
	// Iris en la nube (§15.1): la conexión con Meta la fija el entorno.
	switch modo := strings.ToLower(strings.TrimSpace(os.Getenv("IRIS_META_MODO"))); modo {
	case "":
	case ModoMetaSaaS:
		e.Meta = MetaEntorno{Modo: ModoMetaSaaS, AppID: strings.TrimSpace(os.Getenv("IRIS_META_APP_ID")),
			AppSecret: strings.TrimSpace(os.Getenv("IRIS_META_APP_SECRET")), ConfigID: strings.TrimSpace(os.Getenv("IRIS_META_CONFIG_ID")),
			GraphVersion: strings.TrimSpace(os.Getenv("IRIS_META_GRAPH_VERSION")), VerifyToken: strings.TrimSpace(os.Getenv("IRIS_META_VERIFY_TOKEN"))}
		if e.Meta.AppID != "" && !reDigitos.MatchString(e.Meta.AppID) {
			errs = append(errs, "IRIS_META_APP_ID inválido (solo dígitos)")
		}
		if e.Meta.ConfigID != "" && !reDigitos.MatchString(e.Meta.ConfigID) {
			errs = append(errs, "IRIS_META_CONFIG_ID inválido (solo dígitos)")
		}
		if e.Meta.GraphVersion != "" && !reVersionGraph.MatchString(e.Meta.GraphVersion) {
			errs = append(errs, "IRIS_META_GRAPH_VERSION inválida (vNN.N)")
		}
	default:
		errs = append(errs, "IRIS_META_MODO inválido (vacío o saas): "+modo)
	}
	t, err := TURNDesdeVariables()
	if err != nil {
		errs = append(errs, err.Error())
	}
	e.TURN = t
	if len(errs) > 0 {
		return e, fmt.Errorf("configuración de mensajería: %s", strings.Join(errs, "; "))
	}
	return e, nil
}

// ValidarSimulado impide el canal simulado en producción: con IRIS_BASE_URL https en un host que no
// es local (la señal de producción del instalador), el proceso no arranca con
// IRIS_MENSAJERIA_SIMULADO=true. Así un aviso de Argos nunca se da por entregado sin salir a WhatsApp.
func ValidarSimulado(simulado bool, baseURL string) error {
	if !simulado {
		return nil
	}
	u, err := url.Parse(strings.TrimSpace(baseURL))
	if err != nil || u.Scheme != "https" {
		return nil
	}
	host := strings.ToLower(u.Hostname())
	if host == "localhost" || strings.HasSuffix(host, ".localhost") {
		return nil
	}
	if ip, err := netip.ParseAddr(host); err == nil && ip.IsLoopback() {
		return nil
	}
	return fmt.Errorf("IRIS_MENSAJERIA_SIMULADO=true no se permite en producción (IRIS_BASE_URL=%s): el canal simulado da por "+
		"entregados avisos que nunca salen a WhatsApp. Ponlo en false y configura el canal de cada empresa (POST /api/v1/mensajeria/canales)", u.Scheme+"://"+u.Host)
}

// ParsearVentana lee «HH:MM-HH:MM».
func ParsearVentana(s string) (Ventana, error) {
	a, b, ok := strings.Cut(strings.TrimSpace(s), "-")
	if !ok {
		return Ventana{}, fmt.Errorf("falta el guion")
	}
	ini, err1 := minutos(a)
	fin, err2 := minutos(b)
	if err1 != nil || err2 != nil || ini == fin {
		return Ventana{}, fmt.Errorf("horario inválido")
	}
	return Ventana{Inicio: ini, Fin: fin}, nil
}

func minutos(s string) (int, error) {
	t, err := time.Parse("15:04", strings.TrimSpace(s))
	if err != nil {
		return 0, err
	}
	return t.Hour()*60 + t.Minute(), nil
}
