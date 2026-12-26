// Package identidad: usuarios (argon2id), sesiones del panel (cookie + CSRF por doble envío),
// TOTP opcional, roles y permisos con alcance, y tokens de API iris_pat_.
//
// Cada acción es un caso de uso de internal/auditoria; los handlers (rutas.go) solo validan y
// llaman. La resolución de credenciales de cada petición vive en middleware.go.
package identidad

import (
	"context"
	"net/netip"
	"sync/atomic"
	"time"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
)

// Config del módulo.
type Config struct {
	// DuracionSesion es la vida absoluta de una sesión (12 h por defecto).
	DuracionSesion time.Duration
	// CookieSegura pone Secure en las cookies (true salvo desarrollo sin HTTPS).
	CookieSegura bool
	// Cifrador para el secreto TOTP. nil = MFA no disponible (configurar responde 422).
	Cifrador *nucleo.Cifrador
	// EmisorTOTP aparece en la app autenticadora ("Iris" por defecto).
	EmisorTOTP string
	// LoginMaxFallos: inicios de sesión fallidos seguidos de un correo desde una misma IP (la
	// pareja correo + IP, dentro de LoginVentana) que bloquean esa pareja durante LoginBloqueo. 10,
	// 15 min y 15 min por defecto. Los fallos desde otra IP no bloquean a quien entra desde la suya
	// (limites_acceso.go).
	LoginMaxFallos int32
	LoginVentana   time.Duration
	LoginBloqueo   time.Duration
	// LoginMaxFallosIP: inicios de sesión fallidos desde una IP de cliente (IPv4 exacta, IPv6 por
	// /64), con cualquier correo, que bloquean esa IP durante LoginBloqueo (100 por defecto,
	// IRIS_LOGIN_MAX_FALLOS_IP): frena el rociado de contraseñas. Un correo que entró bien desde
	// esa IP en los últimos 7 días no queda fuera por ese bloqueo (CGNAT de un operador móvil:
	// muchos técnicos con la misma IP). La IP es la real (middlewareIPReal con IRIS_PROXIES_CONFIABLES).
	LoginMaxFallosIP int32
	// IPsSinLimite: las IP que no identifican a un cliente (la red del compose y los proxies
	// confiables: config.IPsSinLimite). Desde ellas no se cuenta ni se revisa el límite por IP, y el
	// de la pareja correo + IP sube a LoginMaxFallosCorreoCompartida (50 por defecto,
	// IRIS_LOGIN_MAX_FALLOS_CORREO_COMPARTIDA), porque ahí la pareja es en la práctica el correo.
	IPsSinLimite                   []netip.Prefix
	LoginMaxFallosCorreoCompartida int32
	// LoginMaxFallosGlobal: fallos de inicio de sesión de toda la instalación por minuto a partir
	// de los cuales se avisa en el log y la auditoría, y el límite por pareja baja a la mitad
	// (mínimo 3). Freno suave: no bloquea a nadie por sí solo (300 por defecto).
	LoginMaxFallosGlobal int32
	// MFAMaxFallos: códigos TOTP evaluados por sesión pendiente (5 por defecto); al llegar, la
	// sesión se revoca.
	MFAMaxFallos int32
	// MFAMaxFallosUsuario: códigos TOTP inválidos de un usuario (de todas sus sesiones, dentro de
	// LoginVentana; un login correcto no los borra, solo un código correcto) que lo bloquean para
	// el MFA, el login y el autologin. El bloqueo crece: LoginBloqueo × 2^episodio, hasta
	// MFABloqueoTope. 10 y 24 h por defecto.
	MFAMaxFallosUsuario int32
	MFABloqueoTope      time.Duration
	// MFAVentanaUsuario: ventana de ese contador (24 h, como AntiguedadMinimaPurgaIntentos): espaciar
	// los códigos no lo reinicia.
	MFAVentanaUsuario time.Duration

	// ips: lo que se ve de las IP de los inicios de sesión (para la salud del sistema).
	ips *observadorIPs

	// Portal de soporte (portal.go).
	// BaseURL pública de Iris (IRIS_BASE_URL): la URL de entrada al portal que se entrega a
	// Argos es <BaseURL>/soporte/entrar#<ticket> (vacía = relativa).
	BaseURL string
	// DuracionSesionPortal: vida absoluta de una sesión del portal (2 h).
	DuracionSesionPortal time.Duration
	// ValidarCliente lee en Argos un cliente que Iris no conoce al emitir un acceso al portal
	// (cmd/iris lo cablea con el conector Argos). nil = no se valida (se audita
	// cliente_validado=false).
	ValidarCliente ValidadorCliente
	// HayDirectorio dice si la instalación tiene el directorio de clientes entre varios Argos
	// (contrato argosisp.md §16.2). Lo lee de la base, sin llamar a Argos: GET /yo lo da en cada carga
	// del panel. cmd/iris lo cablea con el conector Argos; nil = no lo tiene.
	HayDirectorio func(ctx context.Context, t *auditoria.Tx) (bool, error)
	// VigenciaAccesoPortal: vida del ticket de acceso (60 s, un solo uso).
	VigenciaAccesoPortal time.Duration
	// PortalTope: canjes fallidos del portal (de todos, no por IP) por PortalVentanaTope a partir
	// de los cuales los fallidos responden 429 en vez de 401 hasta que termina la ventana: freno
	// y alarma globales, muy altos (1000 por minuto). Nunca bloquea un ticket válido. No hay
	// límite por IP: detrás del proxy del panel todos comparten la IP, y el ticket (256 bits,
	// 60 s, un solo uso) no se puede adivinar.
	PortalTope        int64
	PortalVentanaTope time.Duration

	// Autologin desde Argos (sso.go).
	// DuracionSesionSSO: vida absoluta de una sesión abierta por el autologin (8 h).
	DuracionSesionSSO time.Duration
	// SSOTopeEmision: tickets por conector y minuto (120); pasado, 429 con Retry-After.
	SSOTopeEmision int
	// SSOAlertaExternos y SSOVentanaAlerta: si un conector emite tickets para más de N
	// id_externo distintos en la ventana (20 en 10 min), log warn y anotación en la auditoría.
	SSOAlertaExternos int
	SSOVentanaAlerta  time.Duration
}

// Modulo reúne los casos de uso de identidad.
type Modulo struct {
	cfg Config
	// rechazosPortal cuenta los canjes del portal rechazados sin auditar (401, 429).
	rechazosPortal atomic.Int64
	// topePortal cuenta los canjes fallidos de la ventana en curso (freno global).
	topePortal topeVentana
	// rechazosSSO y topeSSO: lo mismo para el canje del autologin (contadores aparte).
	rechazosSSO atomic.Int64
	topeSSO     topeVentana

	CrearUsuario      *auditoria.Caso[EntradaCrearUsuario, Usuario]
	EditarUsuario     *auditoria.Caso[EntradaEditarUsuario, Usuario]
	DesactivarUsuario *auditoria.Caso[EntradaDesactivarUsuario, Usuario]
	ReiniciarMFA      *auditoria.Caso[EntradaReiniciarMFA, MFAReiniciado]
	// RestablecerContrasena pone una contraseña temporal a otra persona.
	RestablecerContrasena *auditoria.Caso[EntradaRestablecerContrasena, ContrasenaRestablecida]
	ListarUsuarios        *auditoria.Caso[EntradaListarUsuarios, nucleo.Pagina[Usuario]]
	VerUsuario            *auditoria.Caso[EntradaVerUsuario, Usuario]

	IniciarSesion *auditoria.Caso[EntradaIniciarSesion, SesionIniciada]
	VerificarMFA  *auditoria.Caso[EntradaVerificarMFA, SesionIniciada]
	CerrarSesion  *auditoria.Caso[struct{}, struct{}]
	ObtenerYo     *auditoria.Caso[struct{}, Yo]
	ConfigurarMFA *auditoria.Caso[struct{}, MFAConfigurado]
	ActivarMFA    *auditoria.Caso[EntradaActivarMFA, Usuario]
	// CambiarContrasena: el propio usuario (sesión), obligatorio tras una contraseña temporal.
	CambiarContrasena *auditoria.Caso[EntradaCambiarContrasena, ContrasenaCambiada]
	// Ajustes de seguridad del acceso (ajustes_seguridad.go).
	VerAjustesSeguridad    *auditoria.Caso[struct{}, AjustesSeguridad]
	EditarAjustesSeguridad *auditoria.Caso[EntradaEditarAjustesSeguridad, AjustesSeguridad]

	ListarRoles    *auditoria.Caso[nucleo.ParamsPagina, nucleo.Pagina[Rol]]
	ListarPermisos *auditoria.Caso[struct{}, nucleo.Pagina[PermisoInfo]]

	ListarEmpresas        *auditoria.Caso[nucleo.ParamsPagina, nucleo.Pagina[Empresa]]
	CrearEmpresa          *auditoria.Caso[EntradaCrearEmpresa, Empresa]
	EditarEmpresa         *auditoria.Caso[EntradaEditarEmpresa, Empresa]
	AsignarEmpresaUsuario *auditoria.Caso[EntradaEmpresaUsuario, Usuario]
	QuitarEmpresaUsuario  *auditoria.Caso[EntradaEmpresaUsuario, Usuario]
	AdoptarSinEmpresa     *auditoria.Caso[EntradaAdoptarSinEmpresa, DatosAdoptados]

	CrearToken   *auditoria.Caso[EntradaCrearToken, TokenCreado]
	RevocarToken *auditoria.Caso[EntradaRevocarToken, TokenAPI]
	ListarTokens *auditoria.Caso[EntradaListarTokens, nucleo.Pagina[TokenAPI]]
	// EliminarToken y el lote: borrado lógico de tokens revocados o vencidos (eliminar_token.go).
	EliminarToken           *auditoria.Caso[EntradaEliminarToken, TokenAPI]
	RevocarYEliminarToken   *auditoria.Caso[EntradaEliminarToken, TokenAPI]
	EliminarTokensInactivos *auditoria.Caso[EntradaTokensInactivos, TokensEliminados]
	ContarTokensEliminables *auditoria.Caso[EntradaTokensInactivos, TokensEliminables]
	eliminarTokenInterno    *auditoria.Caso[EntradaEliminarToken, TokenAPI]

	EmitirAccesoPortal  *EmitirAccesoPortal
	EntrarPortal        *auditoria.Caso[EntradaEntrarPortal, SesionPortal]
	ObtenerSesionPortal *auditoria.Caso[struct{}, SesionPortalActual]
	CerrarSesionPortal  *auditoria.Caso[struct{}, struct{}]

	// Autologin desde Argos (sso.go).
	EmitirTicketSSO   *auditoria.Caso[EntradaEmitirTicketSSO, TicketSSOEmitido]
	CanjearSSO        *auditoria.Caso[EntradaCanjearSSO, CanjeSSO]
	VincularSSO       *auditoria.Caso[EntradaVincularSSO, VinculoSSOCreado]
	ListarVinculosSSO *auditoria.Caso[EntradaVinculosSSO, nucleo.Pagina[VinculoSSO]]
	BorrarVinculoSSO  *auditoria.Caso[EntradaBorrarVinculoSSO, VinculoSSO]
	CrearVinculoSSO   *auditoria.Caso[EntradaCrearVinculoSSO, VinculoSSO]
	DescartarSSO      *auditoria.Caso[EntradaDescartarSSO, bool]
	// Reautenticar: confirmar la contraseña dentro de la sesión (la exige una sesión sso).
	Reautenticar *auditoria.Caso[EntradaReautenticar, Reautenticado]

	// Historial de accesos y sesiones activas (accesos.go).
	ListarAccesos         *auditoria.Caso[EntradaListarAccesos, nucleo.Pagina[Acceso]]
	ListarSesionesUsuario *auditoria.Caso[EntradaSesionesUsuario, nucleo.Pagina[SesionActiva]]
	CerrarSesionUsuario   *auditoria.Caso[EntradaCerrarSesionUsuario, SesionesCerradas]
	CerrarSesionesUsuario *auditoria.Caso[EntradaCerrarSesionesUsuario, SesionesCerradas]
	// Actividad de la app de campo por técnico (actividad_campo.go).
	ActividadCampo *auditoria.Caso[EntradaActividadCampo, ActividadCampo]
	// Roles propios y su asignación (roles.go).
	VerRol            *auditoria.Caso[EntradaVerRol, Rol]
	CrearRol          *auditoria.Caso[EntradaCrearRol, Rol]
	EditarRol         *auditoria.Caso[EntradaEditarRol, Rol]
	ActivarRol        *auditoria.Caso[EntradaCambiarActivoRol, Rol]
	DesactivarRol     *auditoria.Caso[EntradaCambiarActivoRol, Rol]
	AsignarRolUsuario *auditoria.Caso[EntradaRolUsuario, Usuario]
	QuitarRolUsuario  *auditoria.Caso[EntradaRolUsuario, Usuario]
}

// Nuevo arma el módulo.
func Nuevo(cfg Config) *Modulo {
	if cfg.DuracionSesion <= 0 {
		cfg.DuracionSesion = 12 * time.Hour
	}
	if cfg.EmisorTOTP == "" {
		cfg.EmisorTOTP = "Iris"
	}
	if cfg.LoginMaxFallos <= 0 {
		cfg.LoginMaxFallos = 10
	}
	if cfg.LoginVentana <= 0 {
		cfg.LoginVentana = LoginVentanaPorDefecto
	}
	if cfg.LoginBloqueo <= 0 {
		cfg.LoginBloqueo = LoginBloqueoPorDefecto
	}
	if cfg.MFAMaxFallos <= 0 {
		cfg.MFAMaxFallos = 5
	}
	if cfg.LoginMaxFallosIP <= 0 {
		cfg.LoginMaxFallosIP = 100
	}
	if cfg.LoginMaxFallosCorreoCompartida <= 0 {
		cfg.LoginMaxFallosCorreoCompartida = 50
	}
	if cfg.MFAVentanaUsuario <= 0 {
		cfg.MFAVentanaUsuario = AntiguedadMinimaPurgaIntentos
	}
	cfg.ips = &observadorIPs{}
	if cfg.LoginMaxFallosGlobal <= 0 {
		cfg.LoginMaxFallosGlobal = 300
	}
	if cfg.MFAMaxFallosUsuario <= 0 {
		cfg.MFAMaxFallosUsuario = 10
	}
	if cfg.MFABloqueoTope <= 0 {
		cfg.MFABloqueoTope = 24 * time.Hour
	}
	if cfg.DuracionSesionPortal <= 0 {
		cfg.DuracionSesionPortal = 2 * time.Hour
	}
	if cfg.VigenciaAccesoPortal <= 0 {
		cfg.VigenciaAccesoPortal = 60 * time.Second
	}
	if cfg.PortalTope <= 0 {
		cfg.PortalTope = 1000
	}
	if cfg.PortalVentanaTope <= 0 {
		cfg.PortalVentanaTope = time.Minute
	}
	if cfg.DuracionSesionSSO <= 0 {
		cfg.DuracionSesionSSO = 8 * time.Hour
	}
	if cfg.SSOTopeEmision <= 0 {
		cfg.SSOTopeEmision = 120
	}
	if cfg.SSOAlertaExternos <= 0 {
		cfg.SSOAlertaExternos = 20
	}
	if cfg.SSOVentanaAlerta <= 0 {
		cfg.SSOVentanaAlerta = 10 * time.Minute
	}
	m := &Modulo{cfg: cfg, topePortal: topeVentana{nombre: "portal"}, topeSSO: topeVentana{nombre: "autologin"}}
	m.CrearUsuario = nuevoCrearUsuario()
	m.EditarUsuario = nuevoEditarUsuario()
	m.DesactivarUsuario = nuevoDesactivarUsuario()
	m.ReiniciarMFA = nuevoReiniciarMFA()
	m.RestablecerContrasena = nuevoRestablecerContrasena()
	m.ListarUsuarios = nuevoListarUsuarios()
	m.VerUsuario = nuevoVerUsuario()
	m.IniciarSesion = nuevoIniciarSesion(cfg)
	m.VerificarMFA = nuevoVerificarMFA(cfg)
	m.CerrarSesion = nuevoCerrarSesion()
	m.ObtenerYo = nuevoObtenerYo(cfg)
	m.ConfigurarMFA = nuevoConfigurarMFA(cfg)
	m.ActivarMFA = nuevoActivarMFA(cfg)
	m.CambiarContrasena = nuevoCambiarContrasena(cfg)
	m.VerAjustesSeguridad = nuevoVerAjustesSeguridad(cfg)
	m.EditarAjustesSeguridad = nuevoEditarAjustesSeguridad(cfg)
	m.ListarRoles = nuevoListarRoles()
	m.ListarPermisos = nuevoListarPermisos()
	m.ListarEmpresas = nuevoListarEmpresas()
	m.CrearEmpresa = nuevoCrearEmpresa()
	m.EditarEmpresa = nuevoEditarEmpresa()
	m.AsignarEmpresaUsuario = nuevoCambiarEmpresaUsuario(true)
	m.QuitarEmpresaUsuario = nuevoCambiarEmpresaUsuario(false)
	m.AdoptarSinEmpresa = nuevoAdoptarSinEmpresa()
	m.CrearToken = nuevoCrearToken()
	m.RevocarToken = nuevoRevocarToken()
	m.ListarTokens = nuevoListarTokens()
	m.EliminarToken = nuevoEliminarToken(eliminarManual)
	m.RevocarYEliminarToken = nuevoEliminarToken(eliminarRevocando)
	m.eliminarTokenInterno = nuevoEliminarToken(eliminarInterno)
	m.EliminarTokensInactivos = nuevoEliminarTokensInactivos(m.EliminarToken)
	m.ContarTokensEliminables = nuevoContarTokensEliminables()
	m.EmitirAccesoPortal = nuevoEmitirAccesoPortal(cfg)
	m.EntrarPortal = nuevoEntrarPortal(m)
	m.ObtenerSesionPortal = nuevoObtenerSesionPortal()
	m.CerrarSesionPortal = nuevoCerrarSesionPortal()
	m.EmitirTicketSSO = nuevoEmitirTicketSSO(cfg)
	m.CanjearSSO = nuevoCanjearSSO(m)
	m.VincularSSO = nuevoVincularSSO()
	m.ListarVinculosSSO = nuevoListarVinculosSSO()
	m.BorrarVinculoSSO = nuevoBorrarVinculoSSO()
	m.CrearVinculoSSO = nuevoCrearVinculoSSO()
	m.DescartarSSO = nuevoDescartarSSO()
	m.Reautenticar = nuevoReautenticar(cfg)
	m.ListarAccesos = nuevoListarAccesos()
	m.ListarSesionesUsuario = nuevoListarSesionesUsuario()
	m.CerrarSesionUsuario = nuevoCerrarSesionUsuario()
	m.CerrarSesionesUsuario = nuevoCerrarSesionesUsuario()
	m.ActividadCampo = nuevoActividadCampo()
	m.VerRol = nuevoVerRol()
	m.CrearRol = nuevoCrearRol()
	m.EditarRol = nuevoEditarRol()
	m.ActivarRol = nuevoCambiarActivoRol(true)
	m.DesactivarRol = nuevoCambiarActivoRol(false)
	m.AsignarRolUsuario = nuevoAsignarRolUsuario()
	m.QuitarRolUsuario = nuevoQuitarRolUsuario()
	return m
}

// Config devuelve la configuración (para el middleware y las cookies).
func (m *Modulo) Config() Config { return m.cfg }

// soloLecturas: las consultas no dejan fila de auditoría al terminar bien (sí al fallar).
func soloLecturas[Out any](Out) bool { return false }

// usuarioDelActor devuelve el id de usuario del actor o 401.
func usuarioDelActor(a contexto.Actor) (int64, error) {
	if !a.EsUsuario() {
		return 0, nucleo.NoAutenticado("Esta acción requiere un usuario")
	}
	return a.ID, nil
}
