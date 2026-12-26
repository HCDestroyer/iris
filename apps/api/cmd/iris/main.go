// Comando iris: servidor HTTP de la API y tareas de administración.
//
//	iris                    servidor HTTP (también `iris servir`)
//	iris migrar             migraciones goose + River y sincroniza permisos y roles base
//	iris salud [--url …] [--timeout 3s]   GET a /api/v1/salud local; sale 0 o 1 (healthcheck)
//	iris clave rotar [--simular] [--ignorar-ilegibles]   re-cifra con IRIS_CLAVE_CIFRADO lo
//	                        cifrado con IRIS_CLAVE_CIFRADO_ANTERIOR (una transacción, auditada)
//	iris admin crear --correo admin@isp.gt --nombre "Admin" [--contrasena-stdin]
//	iris user reset-password --email <correo> --password-stdin [--motivo …] [--revocar-tokens]
//	                        contraseña temporal por stdin; cierra sesiones, auditado (canal consola)
//	iris seguridad mfa-admins <encender|apagar>   exigir (o no) el MFA a los administradores
//	iris portal acceso --cliente <id> --empresa <id> [--nombre "Ana"]   URL de entrada al portal
//	iris integracion crear --sistema argosisp|horus --empresa 1,2 [--correo …] [--nombre …]
//	                        usuario de integración con su rol base y un token iris_pat_ nuevo
//	iris empresa demo --empresa <id> --confirmar "<nombre>" [--quitar]   marca una empresa de prueba
//	iris demo --empresa <id> [--semilla N] [--hoy AAAA-MM-DD] [--minimo 1000] [--reiniciar]
//	                        siembra la empresa de prueba (docs/runbooks/demo.md)
package main

import (
	"bufio"
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/riverqueue/river"

	"github.com/HCDestroyer/iris/apps/api/internal/agenda"
	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/campo"
	"github.com/HCDestroyer/iris/apps/api/internal/comercial"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/argos"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/horus"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/inventario"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/pendientes"
	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria"
	"github.com/HCDestroyer/iris/apps/api/internal/notificaciones"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/adjuntos"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/apariencia"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/config"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/legal"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/servidor"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/sistema"
	"github.com/HCDestroyer/iris/apps/api/internal/reportes"
	"github.com/HCDestroyer/iris/apps/api/internal/soporte"
	"github.com/HCDestroyer/iris/apps/api/migraciones"
)

var (
	version = "0.0.0-dev"
	// commit de la imagen (-ldflags "-X main.commit=…"); lo muestra la salud del sistema.
	commit = ""
)

func main() {
	if err := correr(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "iris:", err)
		os.Exit(1)
	}
}

func correr(args []string) error {
	ctx, cancelar := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancelar()

	// El healthcheck solo necesita el puerto: no carga ni exige el resto de la configuración.
	if len(args) > 0 && args[0] == "salud" {
		return salud(ctx, args[1:], os.Stdout)
	}

	cfg, err := config.Cargar()
	if err != nil {
		return err
	}
	cfg.Version = version
	log := cfg.Logger()
	slog.SetDefault(log)

	orden := "servir"
	if len(args) > 0 {
		orden, args = args[0], args[1:]
	}
	switch orden {
	case "servir":
		return servir(ctx, cfg, log)
	case "migrar":
		return migrar(ctx, cfg, log)
	case "admin":
		if len(args) == 0 || args[0] != "crear" {
			return errors.New("uso: iris admin crear --correo <correo> --nombre <nombre> [--contrasena-stdin]")
		}
		return crearAdmin(ctx, cfg, args[1:])
	case "seguridad":
		return ajustarSeguridad(ctx, cfg, args, os.Stdout)
	case "portal":
		if len(args) == 0 || args[0] != "acceso" {
			return errors.New(usoPortal)
		}
		return accesoPortal(ctx, cfg, args[1:])
	case "integracion":
		if len(args) == 0 || args[0] != "crear" {
			return errors.New(usoIntegracion)
		}
		return crearIntegracion(ctx, cfg, args[1:])
	case "user":
		if len(args) == 0 || args[0] != "reset-password" {
			return errors.New(usoUsuario)
		}
		return restablecerContrasena(ctx, cfg, args[1:], os.Stdin, os.Stdout)
	case "clave":
		if len(args) == 0 || args[0] != "rotar" {
			return errors.New(usoClave)
		}
		return rotarClave(ctx, cfg, args[1:], os.Stdout)
	case "demo":
		return sembrarDemo(ctx, cfg, args, os.Stdout)
	case "empresa":
		if len(args) == 0 || args[0] != "demo" {
			return errors.New(usoEmpresaDemo)
		}
		return marcarEmpresaDemo(ctx, cfg, args[1:], os.Stdout)
	case "campo":
		if len(args) == 0 || args[0] != "semilla" {
			return errors.New(usoSemillaCampo)
		}
		return semillaCampo(ctx, cfg, args[1:])
	}
	return fmt.Errorf("orden desconocida %q (servir, migrar, salud, admin crear, portal acceso, integracion crear, user reset-password, campo semilla, clave rotar)", orden)
}

func conectar(ctx context.Context, cfg config.Config) (*pgxpool.Pool, error) {
	return nucleo.AbrirPool(ctx, cfg.DBURL, cfg.DBMaxConexiones, nucleo.ConexionesAPI, cfg.Logger())
}

func cifrador(cfg config.Config) (*nucleo.Cifrador, error) {
	if cfg.ClaveCifrado == "" {
		return nil, nil
	}
	// Con IRIS_CLAVE_CIFRADO_ANTERIOR (rotación en curso) descifra con las dos claves.
	return nucleo.NuevoCifrador(cfg.ClaveCifrado, cfg.ClaveCifradoAnterior)
}

func modulo(cfg config.Config) (*identidad.Modulo, error) {
	return moduloConArgos(cfg, nil)
}

// moduloConArgos arma identidad; con el conector Argos, el portal valida en Argos los clientes
// que Iris no conoce al emitir un acceso.
func moduloConArgos(cfg config.Config, a *argos.Modulo) (*identidad.Modulo, error) {
	c, err := cifrador(cfg)
	if err != nil {
		return nil, err
	}
	icfg := identidad.Config{
		DuracionSesion: cfg.DuracionSesion, CookieSegura: cfg.CookieSegura, Cifrador: c,
		BaseURL: cfg.BaseURL, DuracionSesionPortal: cfg.DuracionSesionPortal,
		DuracionSesionSSO: cfg.DuracionSesionSSO, SSOTopeEmision: cfg.SSOTopeEmision,
		SSOAlertaExternos: cfg.SSOAlertaExternos, SSOVentanaAlerta: cfg.SSOVentanaAlerta,
		// Límites del login: la red del compose y los proxies confiables no identifican a nadie.
		IPsSinLimite: cfg.IPsSinLimite(), LoginMaxFallosIP: int32(min(cfg.LoginMaxFallosIP, 1<<30)), //nolint:gosec // acotado
		LoginMaxFallosCorreoCompartida: int32(min(cfg.LoginMaxFallosCorreoCompartida, 1<<30)), //nolint:gosec // acotado
	}
	if a != nil {
		icfg.HayDirectorio = func(ctx context.Context, t *auditoria.Tx) (bool, error) { return a.HayDirectorio(ctx, t) }
		icfg.ValidarCliente = func(ctx context.Context, clienteID int64) (identidad.ValidacionCliente, error) {
			v, err := a.ValidarCliente(ctx, clienteID)
			return identidad.ValidacionCliente{Validado: v.Validado, Existe: v.Existe, Empresas: v.Empresas, SinServicios: v.SinServicios, Motivo: v.Motivo}, err
		}
	}
	return identidad.Nuevo(icfg), nil
}

// configArgos arma la configuración del conector Argos desde el entorno.
func configArgos(cfg config.Config) (argos.Config, error) {
	c, err := cifrador(cfg)
	if err != nil {
		return argos.Config{}, err
	}
	return argos.Config{
		Cifrador: c, BaseURL: cfg.BaseURL, Timeout: cfg.ArgosTimeout, VentanaWebhook: cfg.WebhookVentana,
		PermitirHTTP: cfg.ConectoresPermitirHTTP, Version: cfg.Version, RedesPermitidas: cfg.ArgosRedesPermitidas,
		Origenes: cfg.ArgosOrigenes,
	}, nil
}

// capacidadesMensajeria: el cálculo de capacidades.mensajeria[] (contrato 0.15.0 §13.3). El simulado
// declara todos los códigos: igual que en cmd/mensajeria, nunca con una IRIS_BASE_URL https pública
// (la API no arranca).
func capacidadesMensajeria(simulado bool, baseURL string) (argos.DeclararMensajeria, error) {
	if err := mensajeria.ValidarSimulado(simulado, baseURL); err != nil {
		return nil, err
	}
	return mensajeria.DeclararMensajeria(simulado, nil), nil
}

// configHorus arma la configuración del conector Horus (se agrega al núcleo de conectores de
// Argos).
func configHorus(cfg config.Config, a *argos.Modulo) horus.Config {
	return horus.Config{Argos: a, RedesPermitidas: cfg.HorusRedesPermitidas, Timeout: cfg.HorusTimeout, Origenes: cfg.HorusOrigenes}
}

func servir(ctx context.Context, cfg config.Config, log *slog.Logger) error {
	pool, err := conectar(ctx, cfg)
	if err != nil {
		return err
	}
	defer pool.Close()
	if err := identidad.SincronizarCatalogo(ctx, pool); err != nil {
		return fmt.Errorf("sincronizar permisos (¿corriste `iris migrar`?): %w", err)
	}
	if cfg.ClaveCifrado == "" {
		log.Warn("IRIS_CLAVE_CIFRADO vacía: el MFA (TOTP) y los conectores quedan deshabilitados")
	}
	if cfg.BaseURL == "" {
		log.Warn("IRIS_BASE_URL vacía: no se pueden conectar Argos ni Horus (no hay URL para sus webhooks)")
	}
	acfg, err := configArgos(cfg)
	if err != nil {
		return err
	}
	nucleo.AvisarClaveAnterior(log, acfg.Cifrador)
	// Clientes de River de solo inserción (sin Queues: no entran en la elección de líder): river para
	// los jobs de cmd/worker y river_mensajeria para los de la cola mensajeria (hoy la API no encola
	// ninguno; si uno llega, va al schema que lo trabaja).
	cola, err := integracion.NuevoClienteInsercion(pool, migraciones.EsquemaRiver, log)
	if err != nil {
		return err
	}
	colaMensajeria, err := integracion.NuevoClienteInsercion(pool, migraciones.EsquemaRiverMensajeria, log)
	if err != nil {
		return err
	}
	encolar := integracion.EncolarPorCola(cola, map[string]*river.Client[pgx.Tx]{mensajeria.Cola: colaMensajeria})
	acfg.Encolar = encolar
	conectorArgos := argos.Nuevo(acfg)
	id, err := moduloConArgos(cfg, conectorArgos)
	if err != nil {
		return err
	}
	// Al conectar con un enlace de Argos u Horus, Iris les entrega un iris_pat_ de su usuario de
	// integración (contratos §1.2).
	conectorArgos.Nucleo().FijarTokens(id)
	ccfg, err := soporte.ConfigCorreoDesdeEntorno()
	if err != nil {
		return err
	}
	lportal, err := soporte.LimitesPortalDesdeEntorno()
	if err != nil {
		return err
	}
	// Encuestas de satisfacción: el enlace se deriva de IRIS_CLAVE_CIFRADO (sin ella, el enlace no
	// se puede volver a mostrar ni enviar por correo) y va a IRIS_BASE_URL/encuesta#<token>.
	clavesEnc, err := soporte.ClavesEncuestas(cfg.ClaveCifrado, cfg.ClaveCifradoAnterior)
	if err != nil {
		return err
	}
	almacen, err := almacenAdjuntos(cfg)
	if err != nil {
		return err
	}
	// Portal del cliente de Argos (contrato 0.9.0 §11): la sesión la resuelve el conector y los
	// adjuntos van al mismo almacenamiento.
	sop := soporte.Nuevo(soporte.Config{AsegurarArgos: conectorArgos.AsegurarInstantanea, Cifrador: acfg.Cifrador, Correo: ccfg, Portal: lportal, Encolar: encolar,
		Encuestas: soporte.ConfigEncuestas{Claves: clavesEnc, BaseURL: cfg.BaseURL, IPsSinLimite: cfg.IPsSinLimite()}, PortalArgos: conectorArgos, Almacen: almacen, Directorio: conectorArgos.LeerDirectorio})
	conectorHorus := horus.Nuevo(configHorus(cfg, conectorArgos))
	// La orden acepta adjuntos (campo decide quién ve y sube); el cierre cuenta los completos.
	campo.RegistrarAdjuntos()
	adj := adjuntos.Nuevo(configAdjuntos(cfg, almacen))
	pend := pendientes.Nuevo(pendientes.Config{Argos: conectorArgos, Encolar: encolar, Cifrador: acfg.Cifrador})
	// Inventario del técnico (contrato 0.5.0 §3.3): mi bodega, traslados y traslado.recibir del lote.
	// La firma es un adjunto de la entidad «traslado».
	inv := inventario.Nuevo(inventario.Config{Argos: conectorArgos, Encolar: encolar})
	inv.RegistrarAdjuntos()
	lpos, err := campo.LimitesPosicionesDesdeEntorno()
	if err != nil {
		return err
	}
	// Rutas del día con OSRM (IRIS_OSRM_URL; vacía = en línea recta, degradada).
	osrm, err := agenda.OSRMDesdeEntorno()
	if err != nil {
		return err
	}
	// Campo programa con su agenda (la misma registra las rutas de agenda).
	// Equipos: con un Argos ≥ 0.14.0, cambios e intentos salen al aplicarse (contrato §3.10).
	cmp := campo.Nuevo(campo.Config{Equipos: pend, AsegurarArgos: conectorArgos.AsegurarInstantanea, Inventario: campo.InventarioDeArgos(conectorArgos), Planes: conectorArgos, PlanesCambio: conectorArgos, Posiciones: lpos,
		Encuestas: sop.GenerarEncuestaOrden, Soporte: sop, Recepciones: inv,
		// Paso «Confirmar titular y plan» (contrato 0.10.0 §3.4): lo sensible va cifrado al depósito
		// de tránsito y sale a Argos por la cola de pendientes.
		Titular: campo.ConfigTitular{Cifrador: acfg.Cifrador, Conector: campo.ConectorDeArgos(conectorArgos), Encolar: encolar},
		// llamada.directa del lote: la anota la mensajería (fila y evento) en la transacción de la operación.
		LlamadasDirectas: mensajeria.LlamadasDirectas{},
		// Activación desde la orden, equipo y Wi-Fi del cliente (contrato 0.9.0 §12).
		ArgosEquipos: campo.EquiposDeArgos(conectorArgos),
		Agenda:       agenda.Nuevo(agenda.Config{Enrutador: osrm, Argos: agenda.TecnicosDeArgos(conectorArgos)})})
	// Comercial: prospectos, factibilidad, cotización y contrato con PDF (adjuntos) y ganar
	// (pendientes hacia Argos y orden de instalación en campo).
	comercial.RegistrarAdjuntos()
	// Fotos del chat interno: la conversación es adjuntable (la API atiende POST /adjuntos; la
	// mensajería valida la foto al recibir el mensaje).
	mensajeria.RegistrarAdjuntos()
	com := comercial.Nuevo(comercial.Config{Planes: comercial.PlanesDeArgos(conectorArgos), Altas: comercial.AltasDeArgos(conectorArgos),
		Documentos: comercial.DocumentosDeAdjuntos(adj), Campo: cmp, Encolar: encolar,
		Clientes: conectorArgos, URLBase: cfg.BaseURL, PortalArgos: conectorArgos})
	// La firma del contrato regenerado en la orden (orden.firmar_contrato, B20) la hace comercial.
	cmp.ConectarContratos(com)
	// Aviso en vivo a la app de campo (GET /campo/eventos): LISTEN iris_campo despierta el flujo
	// SSE del técnico cuando entra algo a su feed de cambios. También iris_despacho: el mapa del
	// despacho en vivo (GET /campo/posiciones/eventos).
	go cmp.EscucharFeed(ctx, pool, log)
	// Hash de las peticiones con Idempotency-Key: HMAC con clave derivada de IRIS_CLAVE_CIFRADO
	// (y la anterior, para comparar durante una rotación).
	clavesIdem, err := nucleo.ClavesIdempotencia(cfg.ClaveCifrado, cfg.ClaveCifradoAnterior)
	if err != nil {
		return err
	}
	if len(clavesIdem) == 0 {
		log.Warn("IRIS_CLAVE_CIFRADO vacía: la idempotencia usa una clave aleatoria del proceso (tras reiniciar, una Idempotency-Key repetida responde 422)")
	}
	// Mensajería (contrato 0.6.0 §6): su propio proceso (cmd/mensajeria); /api/v1/mensajeria se le
	// reenvía tal cual (IRIS_MENSAJERIA_URL; vacía = 503 servicio_no_disponible).
	entMsj, err := mensajeria.EntornoDesdeVariables()
	if err != nil {
		return err
	}
	// Recordatorios que entrega Iris (contrato 0.15.0 §13.3): capacidades.mensajeria[] la calcula la
	// mensajería con la base compartida.
	declarar, err := capacidadesMensajeria(entMsj.Simulado, cfg.BaseURL)
	if err != nil {
		return err
	}
	conectorArgos.FijarCapacidadesMensajeria(declarar)
	if entMsj.URL == "" {
		log.Warn("IRIS_MENSAJERIA_URL vacía: /api/v1/mensajeria responde 503 (el servicio de mensajería no está conectado)")
	}
	proxyMsj, err := servidor.ProxyHacia(entMsj.URL, "Mensajería", log)
	if err != nil {
		return fmt.Errorf("IRIS_MENSAJERIA_URL inválida: %w", err)
	}
	// Notificaciones push (contratos/push.md): la API registra dispositivos y guarda preferencias; el
	// worker manda. Aquí solo se lee la configuración para informar su estado (/salud).
	_, estPush := notificaciones.ConfigDesdeEntorno()
	notificaciones.AvisarEstado(log, estPush)
	// Correo del sistema (contratos/correo-sistema.md): la API lo configura y lo prueba; el worker
	// lo usa. IRIS_SMTP_* queda de respaldo: aquí solo se lee para decir «hoy se usa el del servidor».
	correoEntorno, err := notificaciones.CorreoDesdeEntorno(ccfg.Red)
	if err != nil {
		log.Error("correo del sistema del entorno apagado: IRIS_SMTP_* no sirve (vale el que se configure en el panel)", "motivo", err.Error())
	}
	notif := notificaciones.Nuevo(notificaciones.Config{Estado: estPush, Log: log, Correo: correoEntorno, Cifrador: acfg.Cifrador, RedCorreo: ccfg.Red})
	handler, _ := servidor.Nuevo(servidor.Deps{
		BD: pool, Log: log, Version: cfg.Version, Identidad: id, SinMFA: cfg.ClaveCifrado == "",
		NotificacionesPush: func() string { return estPush.Estado },
		Idempotencia: nucleo.OpcionesIdempotencia{Reclamo: cfg.IdempotenciaReclamo, Claves: clavesIdem, Regla: nucleo.PrimeraRegla(comercial.ReglaIdempotenciaArgos, argos.ReglaIdempotenciaPortal),
			Omitir: argos.SinIdempotenciaDirectorio},
		Modulos: []func(huma.API){
			conectorArgos.Registrar,
			conectorHorus.Registrar,
			sop.Registrar,
			adj.RegistrarRutas,
			pend.Registrar,
			inv.Registrar,
			cmp.Registrar,
			cmp.Agenda().Registrar,
			com.Registrar,
			reportes.Nuevo(reportes.Config{}).Registrar,
			notif.Registrar,
			legal.Nuevo(legal.Config{}).Registrar,
			apariencia.Nuevo(apariencia.Config{Almacen: almacen}).Registrar,
			// Salud del sistema y uso de almacenamiento (botón «Sistema» del encabezado).
			sistema.Nuevo(configSistema(cfg, pool, almacen, entMsj.URL, id.IPsDeInicioDeSesion)).Registrar,
		},
		ProxiesConfiables: cfg.ProxiesConfiables,
		// Las plantillas de WhatsApp que lee Argos (contrato 0.13.0 §6.7) también las sirve la mensajería.
		Delegados: map[string]http.Handler{mensajeria.Prefijo: proxyMsj, mensajeria.RutaPlantillasArgos: proxyMsj},
	})

	srv := &http.Server{
		Addr:              ":" + strconv.Itoa(cfg.Puerto),
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       60 * time.Second,
		WriteTimeout:      60 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
	errs := make(chan error, 1)
	go func() {
		log.Info("iris escuchando", "puerto", cfg.Puerto, "version", cfg.Version)
		errs <- srv.ListenAndServe()
	}()
	select {
	case err := <-errs:
		return err
	case <-ctx.Done():
	}
	apagar, cancelar := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancelar()
	log.Info("apagando iris")
	return srv.Shutdown(apagar)
}

// configSistema arma la salud del sistema y el cálculo del almacenamiento.
func configSistema(cfg config.Config, pool *pgxpool.Pool, almacen adjuntos.Almacen, urlMensajeria string, ips func() (time.Time, time.Time)) sistema.Config {
	return sistema.Config{
		Pool: pool, Version: cfg.Version, Commit: commit, RedisURL: cfg.RedisURL, MensajeriaURL: urlMensajeria, Almacen: almacen,
		DiscoDatos: sistema.DiscoDatos(cfg), DiscoBase: cfg.SistemaDiscoBase, EsquemaRiver: migraciones.EsquemaRiver, EsquemaRiverMensajeria: migraciones.EsquemaRiverMensajeria,
		RelayIntervalo: cfg.RelayIntervalo, IPsDeInicioDeSesion: ips,
	}
}

// configAdjuntos arma la configuración del módulo de adjuntos desde el entorno.
func configAdjuntos(cfg config.Config, almacen adjuntos.Almacen) adjuntos.Config {
	return adjuntos.Config{
		Almacen: almacen, TamanoMax: cfg.AdjuntosTamanoMax, MIMEPermitidos: cfg.AdjuntosMIME,
		MaxEnCursoUsuario: cfg.AdjuntosMaxEnCursoUsuario, MaxBytesUsuario: cfg.AdjuntosMaxBytesUsuario,
		MaxEnCursoEntidad: cfg.AdjuntosMaxEnCursoEntidad, Abandono: cfg.AdjuntosAbandono,
	}
}

// almacenAdjuntos arma el almacenamiento de adjuntos: S3 compatible (IRIS_S3_*, MinIO en dev)
// o un directorio local (IRIS_ADJUNTOS_DIR).
func almacenAdjuntos(cfg config.Config) (adjuntos.Almacen, error) {
	if cfg.AdjuntosAlmacen == "s3" {
		return adjuntos.NuevoS3(adjuntos.ConfigS3{
			Endpoint: cfg.S3Endpoint, Region: cfg.S3Region, Bucket: cfg.S3Bucket, AccessKey: cfg.S3AccessKey,
			SecretKey: cfg.S3SecretKey, EstiloRuta: cfg.S3EstiloRuta,
		})
	}
	return adjuntos.NuevoDisco(cfg.AdjuntosDir)
}

func migrar(ctx context.Context, cfg config.Config, log *slog.Logger) error {
	pool, err := conectar(ctx, cfg)
	if err != nil {
		return err
	}
	defer pool.Close()
	if err := migraciones.Migrar(ctx, pool, log); err != nil {
		return err
	}
	if err := identidad.SincronizarCatalogo(ctx, pool); err != nil {
		return err
	}
	log.Info("base al día")
	return nil
}

func crearAdmin(ctx context.Context, cfg config.Config, args []string) error {
	fs := flag.NewFlagSet("admin crear", flag.ContinueOnError)
	correo := fs.String("correo", "", "correo del administrador")
	nombre := fs.String("nombre", "", "nombre del administrador")
	desdeStdin := fs.Bool("contrasena-stdin", false, "leer la contraseña de la entrada estándar (si no, se genera una)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *correo == "" || *nombre == "" {
		return errors.New("--correo y --nombre son obligatorios")
	}
	contrasena, generada := "", false
	if *desdeStdin {
		linea, err := bufio.NewReader(os.Stdin).ReadString('\n')
		if err != nil && linea == "" {
			return fmt.Errorf("leer contraseña: %w", err)
		}
		contrasena = strings.TrimRight(linea, "\r\n")
	} else {
		s, err := identidad.NuevoSecreto()
		if err != nil {
			return err
		}
		contrasena, generada = s[:24], true
	}

	pool, err := conectar(ctx, cfg)
	if err != nil {
		return err
	}
	defer pool.Close()
	if err := identidad.SincronizarCatalogo(ctx, pool); err != nil {
		return err
	}
	id, err := modulo(cfg)
	if err != nil {
		return err
	}
	cctx := nucleo.ConBD(contexto.Sistema(ctx, contexto.CanalConsola), pool)
	u, err := id.CrearUsuario.Ejecutar(cctx, identidad.EntradaCrearUsuario{
		Nombre: *nombre, Correo: *correo, Contrasena: contrasena, Tipo: "persona",
		Roles: []identidad.AsignacionRol{{Rol: "admin"}},
	})
	if err != nil {
		return err
	}
	fmt.Printf("Administrador creado: id %d, %s\n", u.ID, u.Correo)
	if generada {
		fmt.Printf("Contraseña (no se vuelve a mostrar): %s\n", contrasena)
	}
	return nil
}

const usoSeguridad = "uso: iris seguridad mfa-admins <encender|apagar>"

// ajustarSeguridad enciende o apaga «exigir MFA a los administradores» desde la consola (por
// ejemplo, en un laboratorio o una prueba de carga que entra como admin sin MFA, o para
// recuperar una instalación). Corre como actor sistema por el mismo caso de uso (auditado y con
// su evento).
func ajustarSeguridad(ctx context.Context, cfg config.Config, args []string, salida io.Writer) error {
	if len(args) != 2 || args[0] != "mfa-admins" || (args[1] != "encender" && args[1] != "apagar") {
		return errors.New(usoSeguridad)
	}
	pool, err := conectar(ctx, cfg)
	if err != nil {
		return err
	}
	defer pool.Close()
	id, err := modulo(cfg)
	if err != nil {
		return err
	}
	cctx := nucleo.ConBD(contexto.Sistema(ctx, contexto.CanalConsola), pool)
	actual, err := id.VerAjustesSeguridad.Ejecutar(cctx, struct{}{})
	if err != nil {
		return err
	}
	a, err := id.EditarAjustesSeguridad.Ejecutar(cctx, identidad.EntradaEditarAjustesSeguridad{
		Version: actual.Version, MFAObligatorioAdmins: args[1] == "encender",
	})
	if err != nil {
		return err
	}
	estado := "apagado"
	if a.MFAObligatorioAdmins {
		estado = "encendido"
	}
	_, _ = fmt.Fprintf(salida, "Exigir MFA a los administradores: %s (administradores sin MFA: %d)\n", estado, a.AdminsSinMFA)
	return nil
}

const usoPortal = "uso: iris portal acceso --cliente <id de Argos> --empresa <id de Argos> [--nombre <nombre>]"

// accesoPortal emite la URL de entrada al portal de soporte para un cliente de Argos, como lo
// haría Argos con portal.emitir (pruebas locales sin Argos). Solo con acceso a la base: corre
// como actor sistema, por el mismo caso de uso (auditado). La empresa debe estar registrada.
func accesoPortal(ctx context.Context, cfg config.Config, args []string) error {
	fs := flag.NewFlagSet("portal acceso", flag.ContinueOnError)
	cliente := fs.Int64("cliente", 0, "id del cliente en Argos")
	empresa := fs.Int64("empresa", 0, "id de la empresa en Argos (registrada en Iris)")
	nombre := fs.String("nombre", "", "nombre a mostrar en el portal")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *cliente <= 0 || *empresa <= 0 {
		return errors.New(usoPortal)
	}
	pool, err := conectar(ctx, cfg)
	if err != nil {
		return err
	}
	defer pool.Close()
	if err := identidad.SincronizarCatalogo(ctx, pool); err != nil {
		return err
	}
	acfg, err := configArgos(cfg)
	if err != nil {
		return err
	}
	id, err := moduloConArgos(cfg, argos.Nuevo(acfg))
	if err != nil {
		return err
	}
	cctx := nucleo.ConBD(contexto.Sistema(ctx, contexto.CanalConsola), pool)
	a, err := id.EmitirAccesoPortal.Ejecutar(cctx, identidad.EntradaEmitirAccesoPortal{ClienteID: *cliente, EmpresaID: *empresa, Nombre: *nombre})
	if err != nil {
		return err
	}
	fmt.Printf("Acceso al portal (un solo uso, vence %s):\n%s\n", a.ExpiraEn.Format(time.RFC3339), a.URL)
	return nil
}

const usoIntegracion = "uso: iris integracion crear --sistema argosisp|horus [--empresa 1,2] [--correo <correo>] [--nombre <nombre>] [--expires-in <días, 1 a 365>]"

// crearIntegracion crea (o reutiliza) el usuario de tipo integración de Argos u Horus con su rol
// base (integracion_argos, integracion_horus) y sus empresas, y emite un token iris_pat_ nuevo
// para entregar al otro sistema. Solo con acceso a la base (actor sistema), sin pasar por admin.
// El token queda marcado `cli` (contrato con Argos 0.8.0 §1.5): sin vencimiento salvo --expires-in
// (días, como mucho 365) y se revoca al confirmarse un canje nuevo del mismo sistema.
func crearIntegracion(ctx context.Context, cfg config.Config, args []string) error {
	fs := flag.NewFlagSet("integracion crear", flag.ContinueOnError)
	sistema := fs.String("sistema", "", "argosisp u horus")
	empresas := fs.String("empresa", "", "ids de empresas de Argos separados por coma (obligatorio si hay empresas registradas)")
	correo := fs.String("correo", "", "correo del usuario (por defecto integracion.<sistema>@iris.local)")
	nombre := fs.String("nombre", "", "nombre del usuario")
	dias := fs.Int("expires-in", 0, "días hasta que vence el token (1 a 365; 0 = sin vencimiento)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *dias < 0 || *dias > 365 {
		return errors.New("--expires-in: entre 1 y 365 días (0 = sin vencimiento)")
	}
	var expira *time.Time
	if *dias > 0 {
		v := time.Now().Add(time.Duration(*dias) * 24 * time.Hour)
		expira = &v
	}
	if *sistema == "" {
		return errors.New(usoIntegracion)
	}
	var ids []int64
	for _, parte := range strings.Split(*empresas, ",") {
		if parte = strings.TrimSpace(parte); parte == "" {
			continue
		}
		id, err := strconv.ParseInt(parte, 10, 64)
		if err != nil || id <= 0 {
			return fmt.Errorf("--empresa: %q no es un id", parte)
		}
		ids = append(ids, id)
	}
	pool, err := conectar(ctx, cfg)
	if err != nil {
		return err
	}
	defer pool.Close()
	if err := identidad.SincronizarCatalogo(ctx, pool); err != nil {
		return err
	}
	id, err := modulo(cfg)
	if err != nil {
		return err
	}
	cctx := nucleo.ConBD(contexto.Sistema(ctx, contexto.CanalConsola), pool)
	r, err := id.PrepararIntegracion(cctx, identidad.EntradaPrepararIntegracion{Sistema: *sistema, Empresas: ids, Correo: *correo, Nombre: *nombre, ExpiraEn: expira})
	if err != nil {
		return err
	}
	estado := "existente"
	if r.Creado {
		estado = "creado"
	}
	fmt.Printf("Usuario de integración %s: id %d, %s, rol %s, empresas %v\n", estado, r.Usuario.ID, r.Usuario.Correo, identidad.RolesIntegracion[*sistema], r.Usuario.Empresas)
	fmt.Printf("Token (no se vuelve a mostrar; entrégalo a %s): %s\n", *sistema, r.Token.Valor)
	fmt.Println(textoVencimientoCLI(r.Token.Token.ExpiraEn))
	return nil
}

const usoSemillaCampo = "uso: iris campo semilla [--correo tecnico@iris.local] [--empresa <id de Argos>] [--ordenes 3]"

// semillaCampo prepara datos de desarrollo para la app de campo (I2): un técnico (rol tecnico;
// se crea si no existe, con una contraseña que se muestra una vez) y órdenes del día
// programadas para él (con ficha de agenda y turnos si no la tenía), por los casos de uso (actor sistema, canal consola, auditado). Con
// empresas registradas, --empresa es obligatoria (el técnico recibe esa empresa).
func semillaCampo(ctx context.Context, cfg config.Config, args []string) error {
	fs := flag.NewFlagSet("campo semilla", flag.ContinueOnError)
	correo := fs.String("correo", "tecnico@iris.local", "correo del técnico")
	empresa := fs.Int64("empresa", 0, "empresa de Argos (obligatoria si hay empresas registradas)")
	cuantas := fs.Int("ordenes", 3, "órdenes del día")
	if err := fs.Parse(args); err != nil {
		return err
	}
	pool, err := conectar(ctx, cfg)
	if err != nil {
		return err
	}
	defer pool.Close()
	if err := identidad.SincronizarCatalogo(ctx, pool); err != nil {
		return err
	}
	id, err := modulo(cfg)
	if err != nil {
		return err
	}
	cctx := nucleo.ConBD(contexto.Sistema(ctx, contexto.CanalConsola), pool)
	var empresaID *int64
	empresas := []int64{}
	if *empresa > 0 {
		empresaID = empresa
		empresas = append(empresas, *empresa)
	}
	var tecnicoID int64
	err = pool.QueryRow(ctx, "SELECT id FROM nucleo.usuarios WHERE lower(correo) = lower($1)", *correo).Scan(&tecnicoID)
	if errors.Is(err, pgx.ErrNoRows) {
		s, err := identidad.NuevoSecreto()
		if err != nil {
			return err
		}
		u, err := id.CrearUsuario.Ejecutar(cctx, identidad.EntradaCrearUsuario{
			Nombre: "Técnico de prueba", Correo: *correo, Contrasena: s[:24], Tipo: "persona",
			Roles: []identidad.AsignacionRol{{Rol: "tecnico"}}, Empresas: empresas,
		})
		if err != nil {
			return err
		}
		tecnicoID = u.ID
		fmt.Printf("Técnico creado: id %d, %s\nContraseña (no se vuelve a mostrar): %s\n", u.ID, u.Correo, s[:24])
	} else if err != nil {
		return err
	} else {
		fmt.Printf("Técnico existente: id %d, %s\n", tecnicoID, *correo)
	}
	ordenes, err := campo.Nuevo(campo.Config{}).SemillaDesarrollo(cctx, campo.OpcionesSemilla{
		TecnicoID: tecnicoID, EmpresaID: empresaID, Ordenes: *cuantas,
	})
	for _, o := range ordenes {
		fmt.Printf("Orden %s (%s) programada %s\n", o.Numero, o.Tipo, o.ProgramadaInicio.Format(time.RFC3339))
	}
	return err
}

// textoVencimientoCLI dice si el token de «iris integracion crear» vence y cuándo, y que se revoca al
// confirmarse un canje nuevo del sistema (contrato con Argos 0.8.0 §1.5).
func textoVencimientoCLI(expira *time.Time) string {
	revoca := "Se revoca solo al confirmarse un canje nuevo de este sistema (conectar con un paso)."
	if expira == nil {
		return "Vencimiento: no vence. " + revoca
	}
	return "Vencimiento: " + expira.UTC().Format("2006-01-02 15:04") + " UTC. " + revoca
}
