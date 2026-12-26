// Package soporte: tickets con SLA por categoría y prioridad (calendario laboral y feriados de
// Guatemala), conversación con notas internas, historial y cron de SLA.
//
// Cada acción es un caso de uso de internal/auditoria (transacción, permiso, auditoría y
// outbox); los handlers (rutas.go) y el trabajo de River (trabajo_sla.go) solo validan y
// llaman. Las transiciones de estado son acciones explícitas (POST /tickets/{id}/<acción>).
package soporte

import (
	"context"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/argos"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/horus"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/adjuntos"
	"github.com/HCDestroyer/iris/apps/api/internal/soporte/correo"
)

// Tablas operativas con empresa_id que se adoptan (POST /empresas/{id}/adoptar-sin-empresa)
// al pasar de «sin conector» a empresas registradas. Los mensajes y el historial copian la
// empresa de su ticket, así que se adoptan con él. Las categorías, SLA y calendarios no: en
// ellos empresa_id null significa «de todas las empresas», no «sin empresa».
func init() {
	nucleo.RegistrarTablaConEmpresa("soporte.tickets")
	nucleo.RegistrarTablaConEmpresa("soporte.ticket_mensajes")
	nucleo.RegistrarTablaConEmpresa("soporte.ticket_eventos")
	nucleo.RegistrarTablaConEmpresa("soporte.buzones")
	nucleo.RegistrarTablaConEmpresa("soporte.correos_entrantes")
	nucleo.RegistrarTablaConEmpresa("soporte.correos_salientes")
	nucleo.RegistrarTablaConEmpresa("soporte.encuestas")
}

// Config del módulo.
type Config struct {
	// Reloj da la hora actual (time.Now por defecto). Las pruebas lo fijan.
	Reloj func() time.Time
	// Portal: topes anti spam del portal del cliente (IRIS_PORTAL_*; LimitesPortalDesdeEntorno).
	Portal LimitesPortal
	// Cifrador (IRIS_CLAVE_CIFRADO) cifra las contraseñas de los buzones. Sin él no se pueden
	// crear ni activar buzones (422 cifrado_no_configurado).
	Cifrador *nucleo.Cifrador
	// Correo: red (SSRF, CA, tiempo) y límites de la entrada por correo.
	Correo ConfigCorreo
	// Encolar inserta un job de River en la transacción del caso de uso (en cmd/worker,
	// river.Client.InsertTx). nil = no se encola (API sin worker, OpenAPI, pruebas).
	Encolar func(ctx context.Context, tx pgx.Tx, args river.JobArgs) error
	// Encuestas de satisfacción: claves del enlace, URL pública, vigencia y tope de abuso.
	Encuestas ConfigEncuestas
	// AsegurarArgos (argos.Modulo.AsegurarInstantanea): antes de crear un ticket con cliente y
	// servicio, los deja en la instantánea para validarlos. nil = no se verifica.
	AsegurarArgos argos.Asegurador
	// PortalArgos resuelve la sesión del portal del cliente de Argos (argos.Modulo.SesionPortal,
	// contrato 0.9.0 §11) y valida clientes al conciliar. nil = las rutas de §11 responden 503.
	PortalArgos PortalArgos
	// Almacen guarda los adjuntos que sube el portal de Argos (§11.6). nil = no se aceptan.
	Almacen adjuntos.Almacen
	// Directorio lee los clientes de otros servidores Argos (argos.Modulo.LeerDirectorio, contrato
	// 0.20.0 §16). nil = no se pueden abrir tickets de ellos (503).
	Directorio LectorDirectorio
}

// PortalArgos es lo que soporte usa del conector Argos para el portal del cliente (§11).
type PortalArgos interface {
	SesionPortal(ctx context.Context, cab argos.CabecerasPortal) (argos.SesionPortal, error)
	ValidarCliente(ctx context.Context, clienteID int64) (argos.ClienteValidado, error)
}

// ConfigCorreo de la entrada y salida por correo.
type ConfigCorreo struct {
	Red correo.Opciones
	// TamanoMax (IRIS_CORREO_TAMANO_MAX, bytes): un correo más grande solo se importa con sus
	// cabeceras (10 MiB por defecto).
	TamanoMax int64
	// PlazoPrueba: tiempo total de buzones.probar (IMAP + SMTP; 20 s por defecto).
	PlazoPrueba time.Duration
}

func (c ConfigCorreo) plazoPrueba() time.Duration {
	if c.PlazoPrueba <= 0 {
		return 20 * time.Second
	}
	return c.PlazoPrueba
}

func (c ConfigCorreo) tamanoMax() int64 {
	if c.TamanoMax <= 0 {
		return 10 << 20
	}
	return c.TamanoMax
}

// Modulo reúne los casos de uso de soporte.
type Modulo struct {
	cfg Config

	CrearTicket         *argos.ConInstantanea[EntradaCrearTicket, Ticket]
	AsignarTicket       *auditoria.Caso[EntradaAsignarTicket, Ticket]
	ResponderTicket     *auditoria.Caso[EntradaResponderTicket, TicketConMensaje]
	AgregarNotaInterna  *auditoria.Caso[EntradaNotaInterna, TicketConMensaje]
	EscalarTicket       *auditoria.Caso[EntradaEscalarTicket, Ticket]
	PonerTicketEnEspera *auditoria.Caso[EntradaPonerEnEspera, Ticket]
	ReanudarTicket      *auditoria.Caso[EntradaReanudarTicket, Ticket]
	ResolverTicket      *auditoria.Caso[EntradaResolverTicket, Ticket]
	ReabrirTicket       *auditoria.Caso[EntradaReabrirTicket, Ticket]
	CerrarTicket        *auditoria.Caso[EntradaCerrarTicket, Ticket]
	FusionarTickets     *auditoria.Caso[EntradaFusionarTickets, ResultadoFusion]

	// RefrescarClienteExterno relee la copia de un cliente de otro servidor Argos (cliente_externo.go).
	RefrescarClienteExterno *RefrescadorExterno

	VerTicket        *auditoria.Caso[EntradaVerTicket, Ticket]
	ListarTickets    *auditoria.Caso[EntradaListarTickets, nucleo.Pagina[Ticket]]
	ResumirTickets   *auditoria.Caso[EntradaResumirTickets, ResumenTickets]
	ListarMensajes   *auditoria.Caso[EntradaListarMensajes, nucleo.Pagina[Mensaje]]
	ListarEventos    *auditoria.Caso[EntradaListarEventos, nucleo.Pagina[EventoTicket]]
	ListarCategorias *auditoria.Caso[EntradaListarCategorias, nucleo.Pagina[Categoria]]
	ListarSLAs       *auditoria.Caso[struct{}, nucleo.Pagina[SLA]]

	RevisarSLA *RevisorSLA

	CrearBuzon      *auditoria.Caso[EntradaCrearBuzon, Buzon]
	EditarBuzon     *auditoria.Caso[EntradaEditarBuzon, Buzon]
	ActivarBuzon    *auditoria.Caso[EntradaCambiarBuzon, Buzon]
	DesactivarBuzon *auditoria.Caso[EntradaCambiarBuzon, Buzon]
	VerBuzon        *auditoria.Caso[EntradaVerBuzon, Buzon]
	ListarBuzones   *auditoria.Caso[EntradaListarBuzones, nucleo.Pagina[Buzon]]
	ProbarBuzon     *ProbadorBuzon

	// Internos del worker (actor sistema).
	ProgramarLecturas *auditoria.Caso[EntradaProgramarLecturas, int]
	RegistrarCorreo   *auditoria.Caso[EntradaRegistrarCorreo, ResultadoRegistrarCorreo]
	CerrarLectura     *auditoria.Caso[EntradaCerrarLectura, struct{}]
	ProcesarCorreo    *auditoria.Caso[EntradaProcesarCorreo, ResultadoProcesarCorreo]
	EncolarRespuesta  *auditoria.Caso[EntradaEncolarRespuesta, ResultadoEncolarRespuesta]
	RegistrarEnvio    *auditoria.Caso[EntradaRegistrarEnvio, struct{}]

	// Eventos de Horus (worker, actor sistema): horus.go.
	IncidenteHorus   *auditoria.Caso[EntradaIncidenteHorus, ResultadoHorus]
	HallazgoAbierto  *auditoria.Caso[horus.HallazgoAbierto, ResultadoHorus]
	HallazgoResuelto *auditoria.Caso[horus.HallazgoResuelto, ResultadoHorus]
	DescartarHorus   *auditoria.Caso[EntradaDescartarHorus, ResultadoHorus]
	AvisarTanda      *auditoria.Caso[ArgsAvisarHijos, int]
	// Caídas repetidas y falla general desde Argos (contrato 0.13.0 §3.11; B29 y B30).
	CaidasArgos        *auditoria.Caso[EntradaCaidas, ResultadoRed]
	FallaArgos         *auditoria.Caso[EntradaFalla, ResultadoRed]
	CerrarFallaGeneral *auditoria.Caso[ArgsCerrarFallaGeneral, bool]
	VencerVerificacion *auditoria.Caso[ArgsVencerVerificacion, bool]
	FallaServicios     *auditoria.Caso[EntradaFallaServicios, ResultadoRed]
	VerAjustesRed      *auditoria.Caso[struct{}, AjustesRed]
	GuardarAjustesRed  *auditoria.Caso[AjustesRed, AjustesRed]

	// Portal del cliente (actor cliente): portal.go.
	ListarTicketsPortal     *auditoria.Caso[EntradaListarTicketsPortal, nucleo.Pagina[TicketPortal]]
	VerTicketPortal         *auditoria.Caso[EntradaVerTicketPortal, TicketPortal]
	ListarMensajesPortal    *auditoria.Caso[EntradaListarMensajesPortal, nucleo.Pagina[MensajePortal]]
	CrearTicketPortal       *auditoria.Caso[EntradaCrearTicketPortal, TicketPortal]
	ResponderTicketPortal   *auditoria.Caso[EntradaResponderTicketPortal, TicketPortalConMensaje]
	ConfirmarSolucionPortal *auditoria.Caso[EntradaConfirmarSolucion, TicketPortal]
	ListarCategoriasPortal  *auditoria.Caso[struct{}, nucleo.Pagina[CategoriaPortal]]

	// Portal del cliente de Argos (contrato 0.9.0 §11): portal_argos.go.
	CategoriasPortalArgos  *auditoria.Caso[argos.SesionPortal, nucleo.Pagina[CategoriaPortal]]
	TicketsPortalArgos     *auditoria.Caso[EntradaTicketsPortalArgos, nucleo.Pagina[TicketPortalArgos]]
	VerTicketPortalArgos   *auditoria.Caso[EntradaTicketPortalArgos, TicketPortalArgos]
	MensajesPortalArgos    *auditoria.Caso[EntradaTicketPortalArgos, nucleo.Pagina[MensajePortalArgos]]
	AdjuntoPortalArgos     *auditoria.Caso[EntradaAdjuntoPortalArgos, AdjuntoDescargado]
	CrearTicketPortalArgos *auditoria.Caso[EntradaCrearTicketArgos, TicketPortalArgos]
	ResponderPortalArgos   *auditoria.Caso[EntradaResponderArgos, TicketYMensajeArgos]
	ConfirmarPortalArgos   *auditoria.Caso[EntradaConfirmarArgos, TicketPortalArgos]
	// ConciliarClientes: tickets creados sin poder confirmar el cliente con Argos (§11.2; job).
	ConciliarClientes *ConciliadorClientes

	// Encuestas de satisfacción: encuestas.go.
	VerEncuestaPublica *auditoria.Caso[EntradaEncuestaPublica, EncuestaPublica]
	ResponderEncuesta  *auditoria.Caso[EntradaResponderEncuesta, EncuestaPublica]
	ListarEncuestas    *auditoria.Caso[EntradaListarEncuestas, nucleo.Pagina[Encuesta]]
	CompartirEncuesta  *auditoria.Caso[EntradaCompartirEncuesta, EnlaceEncuesta]
	topeEncuestas      topeFallidos
	limiteIPEncuestas  nucleo.LimiteIP
	rechazosEncuesta   atomic.Int64
}

// Nuevo arma el módulo.
func Nuevo(cfg Config) *Modulo {
	if cfg.Reloj == nil {
		cfg.Reloj = time.Now
	}
	m := &Modulo{cfg: cfg}
	m.limiteIPEncuestas = nucleo.LimiteIP{Max: MaxFallidosEncuestaPorIP, Ventana: VentanaFallidosEncuestaIP, Excluidas: cfg.Encuestas.IPsSinLimite}
	if cfg.Encuestas.MaxFallidosPorIP > 0 {
		m.limiteIPEncuestas.Max = cfg.Encuestas.MaxFallidosPorIP
	}
	if cfg.Encuestas.VentanaPorIP > 0 {
		m.limiteIPEncuestas.Ventana = cfg.Encuestas.VentanaPorIP
	}
	m.CrearTicket = &argos.ConInstantanea[EntradaCrearTicket, Ticket]{
		Caso: m.nuevoCrearTicket(), Permiso: nucleo.PermTicketsCrear, Asegurar: cfg.AsegurarArgos,
		Ids:      func(in EntradaCrearTicket) (*int64, *int64) { return in.ClienteID, in.ServicioID },
		Preparar: m.prepararExterno,
	}
	m.RefrescarClienteExterno = m.nuevoRefrescadorExterno()
	m.AsignarTicket = m.nuevoAsignarTicket()
	m.ResponderTicket = m.nuevoResponderTicket()
	m.AgregarNotaInterna = m.nuevoAgregarNotaInterna()
	m.EscalarTicket = m.nuevoEscalarTicket()
	m.PonerTicketEnEspera = m.nuevoPonerTicketEnEspera()
	m.ReanudarTicket = m.nuevoReanudarTicket()
	m.ResolverTicket = m.nuevoResolverTicket()
	m.ReabrirTicket = m.nuevoReabrirTicket()
	m.CerrarTicket = m.nuevoCerrarTicket()
	m.FusionarTickets = m.nuevoFusionarTickets()
	m.VerTicket = m.nuevoVerTicket()
	m.ListarTickets = m.nuevoListarTickets()
	m.ResumirTickets = m.nuevoResumirTickets()
	m.ListarMensajes = m.nuevoListarMensajes()
	m.ListarEventos = m.nuevoListarEventos()
	m.ListarCategorias = nuevoListarCategorias()
	m.ListarSLAs = nuevoListarSLAs()
	m.RevisarSLA = m.nuevoRevisarSLA()
	m.CrearBuzon = m.nuevoCrearBuzon()
	m.EditarBuzon = m.nuevoEditarBuzon()
	m.ActivarBuzon = m.nuevoCambiarBuzon(true)
	m.DesactivarBuzon = m.nuevoCambiarBuzon(false)
	m.VerBuzon = m.nuevoVerBuzon()
	m.ListarBuzones = m.nuevoListarBuzones()
	m.ProbarBuzon = m.nuevoProbarBuzon()
	m.ProgramarLecturas = m.nuevoProgramarLecturas()
	m.RegistrarCorreo = m.nuevoRegistrarCorreo()
	m.CerrarLectura = m.nuevoCerrarLectura()
	m.ProcesarCorreo = m.nuevoProcesarCorreo()
	m.EncolarRespuesta = m.nuevoEncolarRespuesta()
	m.RegistrarEnvio = m.nuevoRegistrarEnvio()
	m.IncidenteHorus = m.nuevoIncidenteHorus()
	m.HallazgoAbierto = m.nuevoHallazgoAbierto()
	m.HallazgoResuelto = m.nuevoHallazgoResuelto()
	m.DescartarHorus = m.nuevoDescartarHorus()
	m.AvisarTanda = m.nuevoAvisarTanda()
	m.CaidasArgos = m.nuevoCaidasArgos()
	m.FallaArgos = m.nuevoFallaArgos()
	m.CerrarFallaGeneral = m.nuevoCerrarFallaGeneral()
	m.VencerVerificacion = m.nuevoVencerVerificacion()
	m.FallaServicios = m.nuevoFallaServicios()
	m.VerAjustesRed = m.nuevoVerAjustesRed()
	m.GuardarAjustesRed = m.nuevoGuardarAjustesRed()
	m.ListarTicketsPortal = m.nuevoListarTicketsPortal()
	m.VerTicketPortal = m.nuevoVerTicketPortal()
	m.ListarMensajesPortal = m.nuevoListarMensajesPortal()
	m.CrearTicketPortal = m.nuevoCrearTicketPortal()
	m.ResponderTicketPortal = m.nuevoResponderTicketPortal()
	m.ConfirmarSolucionPortal = m.nuevoConfirmarSolucionPortal()
	m.ListarCategoriasPortal = nuevoListarCategoriasPortal()
	m.CategoriasPortalArgos = nuevoCategoriasPortalArgos()
	m.TicketsPortalArgos = m.nuevoTicketsPortalArgos()
	m.VerTicketPortalArgos = m.nuevoVerTicketPortalArgos()
	m.MensajesPortalArgos = m.nuevoMensajesPortalArgos()
	m.AdjuntoPortalArgos = m.nuevoAdjuntoPortalArgos()
	m.CrearTicketPortalArgos = m.nuevoCrearTicketPortalArgos()
	m.ResponderPortalArgos = m.nuevoResponderPortalArgos()
	m.ConfirmarPortalArgos = m.nuevoConfirmarPortalArgos()
	m.ConciliarClientes = m.nuevoConciliarClientes()
	m.VerEncuestaPublica = m.nuevoVerEncuestaPublica()
	m.ResponderEncuesta = m.nuevoResponderEncuesta()
	m.ListarEncuestas = m.nuevoListarEncuestas()
	m.CompartirEncuesta = m.nuevoCompartirEncuesta()
	return m
}

// ahora es la hora del módulo en UTC, truncada a microsegundos (la precisión de Postgres).
func (m *Modulo) ahora() time.Time { return m.cfg.Reloj().UTC().Truncate(time.Microsecond) }

// soloLecturas: las consultas no dejan fila de auditoría al terminar bien (sí al fallar).
func soloLecturas[Out any](Out) bool { return false }
