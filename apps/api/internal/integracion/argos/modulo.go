// Package argos es el conector de lectura con ArgosISP (contratos/argosisp.md §1–§2):
//
//   - enlace de conexión en los dos sentidos, token atk_… y secreto del webhook cifrados, conector
//     apagado hasta que un administrador lo activa y receptor de webhooks firmados: la base común
//     de internal/integracion/conector (este módulo crea el Nucleo y le agrega Argos);
//   - cliente HTTP de Argos sobre conector.Cliente (timeouts, reintentos con espera en lecturas,
//     problem+json mapeado, protección contra SSRF);
//   - instantáneas de lectura (argos_clientes, argos_servicios, argos_zonas, argos_routers)
//     refrescadas al abrir la ficha (más de 24 h) y por webhook; si Argos no responde se
//     devuelve la última instantánea marcada stale;
//   - procesamiento de los webhooks guardados en integracion.entrantes (job de River).
//
// Cada acción es un caso de uso de internal/auditoria. Las lecturas que llaman a Argos no
// sostienen una transacción abierta durante la llamada HTTP: verifican permiso y conector en un
// caso corto, llaman a Argos y guardan la instantánea y la fila de auditoría en otro.
package argos

import (
	"context"
	"errors"
	"net/netip"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	argosbd "github.com/HCDestroyer/iris/apps/api/internal/integracion/argos/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/conector"
	conectorbd "github.com/HCDestroyer/iris/apps/api/internal/integracion/conector/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
)

// Sistema es el valor de integracion.conectores.sistema para Argos.
const Sistema = "argosisp"

// Remoto identifica a Argos en los errores (argos_no_disponible, argos_rechazo…).
var Remoto = conector.Remoto{Codigo: "argos", Nombre: "Argos", VariableRedes: "IRIS_ARGOS_REDES_PERMITIDAS", VariableOrigenes: "IRIS_ARGOS_ORIGENES"}

// Encolador inserta un job de River dentro de la transacción del caso de uso (atómico con lo
// que el caso escribe). En cmd/iris es river.Client.InsertTx; nil = no se encola (OpenAPI).
type Encolador = conector.Encolador

// Config del módulo.
type Config struct {
	// Cifrador para el token y el secreto del webhook. nil = no se puede conectar ni recibir
	// webhooks (422 cifrado_no_disponible).
	Cifrador *nucleo.Cifrador
	// BaseURL pública de Iris (IRIS_BASE_URL): URL del webhook y de los enlaces de conexión.
	BaseURL string
	// RedesPermitidas (IRIS_ARGOS_REDES_PERMITIDAS): redes internas a las que sí se puede
	// conectar (Argos en la red local de dev o lab). Todo lo demás interno se bloquea
	// (conector/red.go).
	// Origenes de los que se acepta un enlace de conexión (IRIS_*_ORIGENES, normalizados).
	Origenes        []string
	RedesPermitidas []netip.Prefix
	// Timeout de cada llamada a Argos (5 s).
	Timeout time.Duration
	// Reintentos de las lecturas idempotentes (3 intentos en total) y espera base (200 ms,
	// se duplica en cada intento).
	Intentos int
	Espera   time.Duration
	// VentanaWebhook: desfase máximo de X-Webhook-Timestamp (5 min); vale para todos los
	// conectores del núcleo.
	VentanaWebhook time.Duration
	// VigenciaInstantanea: edad tras la cual la ficha se refresca al abrirla (24 h, §2.2).
	VigenciaInstantanea time.Duration
	// VigenciaEnlace de los enlaces que genera Iris (15 min, §1.3).
	VigenciaEnlace time.Duration
	// PermitirHTTP acepta base_url http:// (solo desarrollo y pruebas).
	PermitirHTTP bool
	// Encolar los jobs de River (procesar webhooks, sincronizar catálogos).
	Encolar Encolador
	// Version de Iris para el User-Agent.
	Version string
	// PlazoListaTecnicos: tope de una llamada con sinVincular, que puede leer hasta 10 páginas de
	// Argos (15 s). Al vencer, se entrega lo leído con su nextCursor.
	PlazoListaTecnicos time.Duration
	// RitmoSincronizacion: pausa mínima entre dos peticiones de la primera sincronización (200 ms:
	// como máximo 5 por segundo en total, contrato 0.8.0 §2.5).
	RitmoSincronizacion time.Duration
	// ContratoIris: la versión del contrato que Iris informa a Argos ("" = ContratoIris). La carga de
	// vínculos y el permiso de la verificación (0.14.0 §4.5, §6.6) corren solo si es ≥ 0.14.0.
	ContratoIris string
	// Vinculos: la carga inicial de vínculos (agenda.CargarVinculos; también con UsarVinculos).
	Vinculos CargaVinculos
}

// Modulo reúne los casos de uso del conector Argos.
type Modulo struct {
	// verificacion: caché y cupos de la verificación de clientes en la búsqueda.
	verificacion *verificaciones
	// refrescos: una sola lectura en curso por (conector, cliente) y cuota de «Refrescar».
	refrescos           *refrescos
	guardarFichaInterna *auditoria.Caso[entradaGuardarFicha, struct{}]
	// guardarTrasladoLeido: el traslado confirmado con GET /inventario/traslados/:id.
	guardarTrasladoLeido *auditoria.Caso[argosbd.GuardarTrasladoParams, struct{}]
	// guardarCuentas: la instantánea de cuentas bancarias (0.8.0 §7.8).
	guardarCuentas *auditoria.Caso[lecturaCuentas, ResultadoCuentas]
	// guardarContactos guarda en la caché los contactos leídos de Argos (§3.5).
	guardarContactos *auditoria.Caso[entradaGuardarContactos, int]
	// guardarVerificacion: una tanda de servicios de una falla general leídos en Argos (0.13.0 §3.11).
	guardarVerificacion *auditoria.Caso[tandaVerificada, int]
	// cargaCuentas y cargaBancos: la instantánea de cuentas y bancos (B5); nil = solo contar.
	cargaCuentas, cargaBancos CargaCatalogoBancario
	// Portal del cliente de Argos (0.9.0 §11): la sesión de cada petición (portal.go).
	prepararPortal *auditoria.Caso[CabecerasPortal, previoPortal]
	cerrarPortal   *auditoria.Caso[entradaCerrarPortal, SesionPortal]
	cfg            Config
	nucleo         *conector.Nucleo
	// Carga inicial de vínculos (0.14.0 §6.6).
	iniciarCarga        *auditoria.Caso[int64, ResultadoCargaVinculos]
	marcarCargaCerrada  *auditoria.Caso[ResultadoCargaVinculos, ResultadoCargaVinculos]
	avisarCargaDetenida *auditoria.Caso[entradaCargaDetenida, bool]
	conexion            *conector.Conexion

	Conectar        *conector.Conectar
	Previsualizar   *auditoria.Caso[conector.EntradaConectar, conector.Previsualizacion]
	GenerarEnlace   *auditoria.Caso[struct{}, EnlaceGenerado]
	CanjearConexion *auditoria.Caso[EntradaCanjear, ConexionCanjeada]
	// «Conectar con un botón» (contrato 0.4.0 §1.4).
	Autorizar             *auditoria.Caso[conector.EntradaAutorizar, conector.AutorizacionIniciada]
	CompletarAutorizacion *conector.CompletarAutorizacion
	ActivarConector       *auditoria.Caso[EntradaActivarConector, Conector]
	DesactivarConector    *auditoria.Caso[EntradaCambioConector, Conector]
	ListarConectores      *auditoria.Caso[nucleo.ParamsPagina, nucleo.Pagina[Conector]]
	RecibirWebhook        *auditoria.Caso[EntradaWebhook, WebhookRecibido]
	ProcesarEntrante      *ProcesarEntrante
	BuscarClientes        *BuscarClientes
	ObtenerFicha          *ObtenerFicha
	ResolverIP            *ResolverIP
	SincronizarCatalogos  *SincronizarCatalogos
	// RefrescarPreciosPlan: catalogo.cambiado de un plan con precio (0.8.0 §2.3), en su job.
	RefrescarPreciosPlan *RefrescarPreciosPlan
	// Contrato 0.5.0: versión de Argos e informe del contrato de Iris.
	InformarContrato *InformarContrato
	// RevisarVersion encola ya InformarContrato (POST /integraciones/conectores/{id}/revisar-version).
	RevisarVersion *auditoria.Caso[EntradaRevisarVersion, Conector]
	// ReleerEmpresas: GET /integraciones/iris/empresas y su aplicación (contrato 0.18.0 §2.5).
	ReleerEmpresas *ReleerEmpresas
	// Selector de técnicos de Argos para el vínculo de agenda.
	ListarTecnicosArgos *ListarTecnicosArgos
	// AbrirArgos: autologin Iris → Argos (contrato 0.7.0 §1.3).
	AbrirArgos *AbrirArgos
	// Primera sincronización y estado de la conexión (contrato 0.8.0 §1.5 y §2.5, B7).
	PrimeraSincronizacion  *PrimeraSincronizacion
	InformarSincronizacion *InformarSincronizacion
	Sincronizar            *auditoria.Caso[EntradaSincronizar, Sincronizacion]
	EstadoConexion         *auditoria.Caso[struct{}, EstadoConexionArgos]
	// VerCapacidades: GET /integraciones/argosisp/capacidades (0.14.2 §4.3), para el token de Argos.
	VerCapacidades       *auditoria.Caso[struct{}, CapacidadesConector]
	RegistrarCertificado *auditoria.Caso[EntradaCertificado, ResultadoCertificado]

	// Directorio de clientes entre varios Argos (contrato 0.20.0 §16): directorio.go.
	ServidoresDirectorio *ServidoresDirectorio
	BuscarDirectorio     *BuscarDirectorio
	LeerDirectorio       *LeerDirectorio

	// capMensajeria: capacidades.mensajeria[] (0.15.0 §13.3); la conecta cmd/iris.
	capMensajeria DeclararMensajeria
}

// Alias de los tipos comunes de conexión (el OpenAPI los publica con estos nombres).
type (
	Conector               = conector.Conector
	EnlaceGenerado         = conector.EnlaceGenerado
	EntradaConectar        = conector.EntradaConectar
	EntradaCanjear         = conector.EntradaCanjear
	ConexionCanjeada       = conector.ConexionCanjeada
	EntradaCambioConector  = conector.EntradaCambioConector
	EntradaActivarConector = conector.EntradaActivarConector
	EntradaWebhook         = conector.EntradaWebhook
	WebhookRecibido        = conector.WebhookRecibido
	CuerpoWebhook          = conector.CuerpoWebhook
)

// Nuevo arma el módulo: crea el núcleo de conectores y le agrega Argos.
func Nuevo(cfg Config) *Modulo {
	if cfg.RitmoSincronizacion <= 0 {
		cfg.RitmoSincronizacion = 200 * time.Millisecond
	}
	if cfg.VigenciaInstantanea <= 0 {
		cfg.VigenciaInstantanea = 24 * time.Hour
	}
	m := &Modulo{cfg: cfg, verificacion: nuevasVerificaciones(), refrescos: nuevosRefrescos(), guardarFichaInterna: nuevoGuardarFichaInterna(),
		guardarTrasladoLeido: nuevoGuardarTrasladoLeido(), guardarCuentas: nuevoGuardarCuentas(),
		guardarContactos: nuevoGuardarContactos()}
	m.iniciarCarga, m.marcarCargaCerrada = nuevoIniciarCargaVinculos(m), nuevoMarcarCargaCerrada(m)
	m.avisarCargaDetenida = nuevoAvisarCargaDetenida(m)
	m.nucleo = conector.Nuevo(conector.Config{
		Cifrador: cfg.Cifrador, BaseURL: cfg.BaseURL, VentanaWebhook: cfg.VentanaWebhook, VigenciaEnlace: cfg.VigenciaEnlace,
		PermitirHTTP: cfg.PermitirHTTP, Encolar: cfg.Encolar, Version: cfg.Version,
	})
	m.conexion = m.nucleo.Agregar(conector.Sistema{
		Nombre: Sistema, Remoto: Remoto, PrefijoToken: "atk_", RutaCanje: "/integraciones/iris/conexion/canjear",
		RutaAutorizar:     "/integraciones/iris/autorizar",
		RegistrarEmpresas: true, RedesPermitidas: cfg.RedesPermitidas, Origenes: cfg.Origenes, Etiqueta: "Argos",
		Timeout: cfg.Timeout, Intentos: cfg.Intentos, Espera: cfg.Espera,
		// 0.19.0 §1.6: el receptor acepta la firma v2 (y lo anuncia con capacidades.firma_v2).
		FirmaV2: true,
		// Primera carga de zonas y routers e informe del contrato (0.5.0), en la transacción de la
		// activación (también al reconectar: el conector nuevo se activa).
		AlActivar: func(ctx context.Context, tx pgx.Tx, conectorID int64) error {
			// 0.14.0 §6.6 (A-1): los vínculos de la misma instancia de Argos pasan al conector nuevo.
			if err := migrarVinculos(ctx, tx, conectorID); err != nil {
				return err
			}
			if cfg.Encolar == nil {
				return nil
			}
			if err := cfg.Encolar(ctx, tx, ArgsSincronizarCatalogos{Motivo: MotivoActivacion}); err != nil {
				return err
			}
			if err := m.encolarInformarContrato(ctx, tx, conectorID); err != nil {
				return err
			}
			// 0.8.0 §2.5: primera sincronización de un conector que nunca la tuvo.
			return m.encolarPrimeraSincronizacion(ctx, tx, conectorID)
		},
		Contrato: contratoIrisDe(cfg), Capacidades: capacidades,
		// 0.6.2: el canje exige el receptor de Argos (§1.3) y manda receptor_argos: true.
		ExigirReceptor: true,
		// 0.9.0 §1.2: el canje entrega además el token_portal (cuando Iris habla un contrato ≥ 0.9.0;
		// la misma versión que manda en Contrato).
		TokenPortal: soportaPortalIris(cfg),
		// 0.6.3: el atk_ de un canje que Iris no completa se revoca en Argos (job).
		RutaRevocarCanje: "/integraciones/iris/conexion/revocar",
		// 0.6.3: al reconectar, el iris_pat_ del conector anterior vive hasta que el atk_ nuevo responda.
		ConfirmarReconexion: true,
		TrabajoEntrante:     func(id int64) river.JobArgs { return ArgsProcesarEntrante{EntranteID: id} },
	})
	m.Conectar = m.conexion.Conectar
	m.Previsualizar = m.conexion.Previsualizar
	m.GenerarEnlace = m.conexion.GenerarEnlace
	m.CanjearConexion = m.conexion.CanjearConexion
	m.Autorizar = m.conexion.Autorizar
	m.CompletarAutorizacion = m.conexion.CompletarAutorizacion
	m.RecibirWebhook = m.conexion.RecibirWebhook
	m.ActivarConector = m.nucleo.ActivarConector
	m.DesactivarConector = m.nucleo.DesactivarConector
	m.ListarConectores = m.nucleo.ListarConectores
	m.ProcesarEntrante = nuevoProcesarEntrante(m)
	m.guardarVerificacion = m.nuevoGuardarVerificacion()
	m.BuscarClientes = nuevoBuscarClientes(m)
	m.ObtenerFicha = nuevoObtenerFicha(m)
	m.ResolverIP = nuevoResolverIP(m)
	m.SincronizarCatalogos = nuevoSincronizarCatalogos(m)
	m.RefrescarPreciosPlan = nuevoRefrescarPreciosPlan(m)
	m.InformarContrato = nuevoInformarContrato(m)
	m.RevisarVersion = nuevoRevisarVersion(m)
	m.ReleerEmpresas = nuevoReleerEmpresas(m)
	m.ListarTecnicosArgos = nuevoListarTecnicosArgos(m)
	m.AbrirArgos = nuevoAbrirArgos(m)
	// 0.8.0 §2.5 paso 5: la primera sincronización llena la instantánea de cuentas (B5); los bancos solo
	// se leen y se cuentan (Iris no los guarda).
	m.FijarCargasBancarias(m.CargaCuentasBancarias, nil)
	m.PrimeraSincronizacion = nuevaPrimeraSincronizacion(m)
	m.InformarSincronizacion = nuevoInformarSincronizacion(m)
	m.Sincronizar = nuevoSincronizar(m)
	m.EstadoConexion = nuevoEstadoConexion(m)
	m.VerCapacidades = nuevoVerCapacidades(m)
	m.prepararPortal, m.cerrarPortal = nuevoPrepararPortal(m), nuevoCerrarPortal(m)
	m.RegistrarCertificado = nuevoRegistrarCertificado()
	m.ServidoresDirectorio, m.BuscarDirectorio, m.LeerDirectorio = nuevoServidoresDirectorio(m), nuevoBuscarDirectorio(m), nuevoLeerDirectorio(m)
	return m
}

// Config devuelve la configuración.
func (m *Modulo) Config() Config { return m.cfg }

// Nucleo devuelve el núcleo de conectores (Horus se agrega a él: horus.Nuevo).
func (m *Modulo) Nucleo() *conector.Nucleo { return m.nucleo }

// clienteDe arma el cliente HTTP de Argos de un conector leído (token descifrado).
func (m *Modulo) clienteDe(c conector.Leido) *Cliente {
	return &Cliente{Cliente: m.conexion.Cliente(c), contrato: c.ContratoAcordado()}
}

// conectorActivo devuelve el conector Argos activo o 503 conector_apagado.
func (m *Modulo) conectorActivo(ctx context.Context, q conector.DBTX) (conector.Leido, error) {
	return m.conexion.Activo(ctx, q)
}

func soloLecturas[Out any](Out) bool { return false }

// RechazosSinAuditar devuelve cuántos 401 anónimos (webhooks y canjes de cualquier conector) se
// rechazaron sin auditar desde el arranque.
func (m *Modulo) RechazosSinAuditar() int64 { return m.nucleo.RechazosSinAuditar() }

// ClienteActivo devuelve el cliente HTTP (con la protección contra SSRF) del conector Argos
// activo, o 503 conector_apagado. Lo usa la cola de pendientes para escribir en Argos.
func (m *Modulo) ClienteActivo(ctx context.Context, q conector.DBTX) (*Cliente, error) {
	c, err := m.conectorActivo(ctx, q)
	if err != nil {
		return nil, err
	}
	return m.clienteDe(c), nil
}

// ConectorActivoID: el id del conector Argos activo (o 503 conector_apagado).
func (m *Modulo) ConectorActivoID(ctx context.Context, q conector.DBTX) (int64, error) {
	c, err := m.conectorActivo(ctx, q)
	return c.ID, err
}

// HayConectorActivo indica si hay un conector Argos activo (sin descifrar su token).
func (m *Modulo) HayConectorActivo(ctx context.Context, q conector.DBTX) (bool, error) {
	_, err := conectorbd.New(q).ConectorActivo(ctx, Sistema)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	return err == nil, err
}

// HayConectorRegistrado indica si alguna vez se conectó Argos (hay un conector, activo o
// apagado). Sin ninguno, Iris está en modo «sin conector» y no encola acciones hacia Argos.
func (m *Modulo) HayConectorRegistrado(ctx context.Context, q conector.DBTX) (bool, error) {
	var hay bool
	err := q.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM integracion.conectores WHERE sistema = $1)", Sistema).Scan(&hay)
	return hay, err
}
