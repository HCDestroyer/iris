// Comando mensajeria: el servicio de mensajería de Iris (contrato Iris ↔ ArgosISP 0.6.0 §6), en su
// propio proceso. Atiende /api/v1/mensajeria (la API se lo reenvía con IRIS_MENSAJERIA_URL) y corre
// sus jobs de River en la cola `mensajeria`: envío de avisos (con horario de silencio y límite por
// minuto), webhooks de Meta, webhooks de entrega hacia Argos y mantenimiento. También el chat
// interno del equipo (/api/v1/mensajeria/chat, con su flujo SSE).
//
//	mensajeria              servidor HTTP en IRIS_MENSAJERIA_PUERTO (3510) y sus workers
//	mensajeria salud        GET a /api/v1/salud local; sale 0 o 1 (healthcheck de la imagen)
//
// Usa la misma base de Iris (schema `mensajeria`), la misma identidad (tokens iris_pat_, sesiones y
// ACL) y el mismo outbox y auditoría: las migraciones las aplica `iris migrar`. Sus jobs de River
// viven en su propio schema (river_mensajeria), con su propio líder; en river (el del worker) solo
// inserta.
package main

import (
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
	"syscall"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"

	"github.com/HCDestroyer/iris/apps/api/internal/agenda"
	"github.com/HCDestroyer/iris/apps/api/internal/campo"
	"github.com/HCDestroyer/iris/apps/api/internal/comercial"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/argos"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/conector"
	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/adjuntos"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/config"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/servidor"
	"github.com/HCDestroyer/iris/apps/api/internal/soporte"
	"github.com/HCDestroyer/iris/apps/api/migraciones"
)

var version = "0.0.0-dev"

func main() {
	if err := correr(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "mensajeria:", err)
		os.Exit(1)
	}
}

func correr(args []string) error {
	ctx, cancelar := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancelar()
	ent, err := mensajeria.EntornoDesdeVariables()
	if err != nil {
		return err
	}
	if len(args) > 0 && args[0] == "salud" {
		return salud(ctx, ent.Puerto, args[1:], os.Stdout)
	}
	if len(args) > 0 && args[0] != "servir" {
		return fmt.Errorf("orden desconocida %q (servir, salud)", args[0])
	}
	cfg, err := config.Cargar()
	if err != nil {
		return err
	}
	cfg.Version = version
	log := cfg.Logger().With("servicio", "mensajeria")
	slog.SetDefault(log)
	return servir(ctx, cfg, ent, log)
}

const (
	// trabajosCola: trabajos a la vez de la cola mensajeria.
	trabajosCola = 5
	// escuchas: los LISTEN fijos de EscucharChat, EscucharConversaciones y CorrerRelevo.
	escuchas = 3
	// conexionesHTTP: peticiones y tareas propias del proceso (centralitas, guardias) a la vez.
	conexionesHTTP = 10
	// conexionesPool es el máximo del pool (nucleo.AbrirPool). Con las 4 de pgxpool en 4 núcleos, los LISTEN dejaban una sola
	// conexión para los trabajos y las peticiones.
	conexionesPool = trabajosCola*integracion.ConexionesPorTrabajo + escuchas + integracion.MargenRiver + conexionesHTTP
)

func servir(ctx context.Context, cfg config.Config, ent mensajeria.Entorno, log *slog.Logger) error {
	pool, err := nucleo.AbrirPool(ctx, cfg.DBURL, cfg.DBMaxConexiones, conexionesPool, log)
	if err != nil {
		return err
	}
	defer pool.Close()
	if err := identidad.SincronizarCatalogo(ctx, pool); err != nil {
		return fmt.Errorf("sincronizar permisos (¿corriste `iris migrar`?): %w", err)
	}
	var cif *nucleo.Cifrador
	if cfg.ClaveCifrado != "" {
		if cif, err = nucleo.NuevoCifrador(cfg.ClaveCifrado, cfg.ClaveCifradoAnterior); err != nil {
			return err
		}
		nucleo.AvisarClaveAnterior(log, cif)
	} else {
		log.Warn("IRIS_CLAVE_CIFRADO vacía: no se pueden usar canales de WhatsApp ni firmar webhooks hacia Argos")
	}
	if err := mensajeria.ValidarSimulado(ent.Simulado, cfg.BaseURL); err != nil {
		return err
	}
	if ent.Simulado {
		log.Warn("IRIS_MENSAJERIA_SIMULADO=true: las empresas sin canal usan el canal simulado (nada sale a WhatsApp). Solo desarrollo y CI")
	}
	// El conector Argos de este proceso lee contactos (instantánea, §2.2) y, para la bandeja, busca por
	// teléfono y pide comprobantes y promesas (§7). No recibe webhooks.
	conectorArgos := argos.Nuevo(argos.Config{
		Cifrador: cif, BaseURL: cfg.BaseURL, Timeout: cfg.ArgosTimeout, VentanaWebhook: cfg.WebhookVentana,
		PermitirHTTP: cfg.ConectoresPermitirHTTP, Version: version, RedesPermitidas: cfg.ArgosRedesPermitidas, Origenes: cfg.ArgosOrigenes,
	})

	// El almacenamiento de adjuntos de la API: borrar la foto de un mensaje del chat eliminado.
	// Sin él (mal configurado), la foto solo queda rechazada: no se ve ni se descarga.
	almacen, err := almacenAdjuntos(cfg)
	if err != nil {
		log.Warn("mensajeria: sin almacenamiento de adjuntos; las fotos de mensajes eliminados no se borran del almacén", "err", err)
		almacen = nil
	}
	// Dos clientes de River, uno por schema (migraciones.EsquemaRiverMensajeria):
	//   - cliente trabaja la cola `mensajeria` en river_mensajeria, con sus periódicos. Solo compiten
	//     por el líder de ese schema las réplicas de la mensajería, y su líder conoce todos sus tipos:
	//     el rescatador reintenta (no descarta) un trabajo colgado.
	//   - clienteWorker solo inserta en river (sin Queues: no entra en la elección del worker). Los
	//     casos de soporte, campo y comercial que usa la bandeja encolan ahí los jobs de cmd/worker.
	// Los dos insertan en la misma transacción del caso de uso (encolar elige por la cola del job).
	if err := migraciones.RevisarColaMensajeria(mensajeria.Cola); err != nil {
		return err
	}
	var cliente *river.Client[pgx.Tx]
	clienteWorker, err := integracion.NuevoClienteInsercion(pool, migraciones.EsquemaRiver, log)
	if err != nil {
		return err
	}
	encolar := func(ctx context.Context, tx pgx.Tx, args river.JobArgs) error {
		return integracion.EncolarPorCola(clienteWorker, map[string]*river.Client[pgx.Tx]{mensajeria.Cola: cliente})(ctx, tx, args)
	}
	sop := soporte.Nuevo(soporte.Config{AsegurarArgos: conectorArgos.AsegurarInstantanea, Cifrador: cif, Encolar: encolar})
	cmp := campo.Nuevo(campo.Config{AsegurarArgos: conectorArgos.AsegurarInstantanea, Inventario: campo.InventarioDeArgos(conectorArgos), Planes: conectorArgos, Soporte: sop,
		Agenda: agenda.Nuevo(agenda.Config{Argos: agenda.TecnicosDeArgos(conectorArgos)})})
	com := comercial.Nuevo(comercial.Config{Planes: comercial.PlanesDeArgos(conectorArgos), Altas: comercial.AltasDeArgos(conectorArgos),
		Campo: cmp, Encolar: encolar})
	m := mensajeria.Nuevo(mensajeria.Config{
		Argos: conectorArgos, Soporte: sop, Campo: cmp, Comercial: com, BaseURL: cfg.BaseURL,
		Almacen: almacen, ChatSSEMax: ent.ChatSSEMax,
		Cifrador: cif, Contactos: conectorArgos, Simulado: ent.Simulado, LimiteDiario: ent.LimiteDiario, PorMinuto: ent.PorMinuto,
		Silencio: ent.Silencio, MetaURL: ent.MetaURL, HTTPArgos: conector.NuevoHTTP(cfg.ArgosRedesPermitidas), Version: version,
		Encolar: encolar, Meta: ent.Meta, PermitirLoopbackIA: ent.PermitirLoopbackIA, TURN: ent.TURN,
		RedesPermitidasIA: ent.RedesPermitidasIA, RedesInternasIA: ent.RedesInternasIA, IPsSinLimite: cfg.IPsSinLimite(),
	})
	cliente, err = clienteRiver(pool, m, log)
	if err != nil {
		return err
	}
	if err := cliente.Start(ctx); err != nil {
		return err
	}
	// Los trabajos de la cola mensajeria que un proceso de la versión anterior deje en river (durante
	// la actualización) pasan a river_mensajeria: al arrancar y cada minuto (`iris migrar` ya movió
	// los de antes).
	go moverColaVieja(ctx, pool, log)
	// Chat: LISTEN iris_chat despierta los flujos SSE (GET /chat/eventos) de este proceso.
	go m.EscucharChat(ctx, pool, log)
	// Bandeja: LISTEN iris_conversaciones despierta los flujos SSE (GET /conversaciones/eventos).
	go m.EscucharConversaciones(ctx, pool, log)
	// Centralita Issabel (E4a): una sesión AMI de solo lectura por centralita activa (con un arriendo
	// en la fila de la centralita, motor_dueno/motor_hasta, que se renueva en cada latido: con varias
	// réplicas solo una conecta cada centralita).
	if err := m.ValidarCentralitas(); err != nil {
		return err
	}
	go m.CorrerCentralitas(ctx, pool, log)
	// Teléfono de Iris (E4c): importa una vez el relevo de audio del .env de una instalación anterior y
	// genera su secreto la primera vez; después manda la configuración del panel al servicio turn por su
	// socket (sin reiniciar nada).
	if err := m.PrepararRelevo(ctx); err != nil {
		log.Warn("relevo: no se pudo preparar la configuración del teléfono", "err", err)
	}
	if ent.TURN.Apagado {
		log.Warn("IRIS_TELEFONO_APAGADO=true: el teléfono de Iris queda apagado en todas las empresas (interruptor del servidor)")
	}
	go m.CorrerRelevo(ctx, pool, log)
	// Llamadas entrantes en la app: la guardia registra la extensión de quien no tiene el teléfono abierto.
	go m.CorrerGuardias(ctx, pool, log)

	clavesIdem, err := nucleo.ClavesIdempotencia(cfg.ClaveCifrado, cfg.ClaveCifradoAnterior)
	if err != nil {
		return err
	}
	handler, _ := servidor.Nuevo(servidor.Deps{
		BD: pool, Log: log, Version: cfg.Version,
		Idempotencia:      nucleo.OpcionesIdempotencia{Reclamo: cfg.IdempotenciaReclamo, Claves: clavesIdem, Omitir: mensajeria.IdempotenciaPropia},
		Modulos:           []func(huma.API){m.Registrar},
		ProxiesConfiables: cfg.ProxiesConfiables,
		SinMFA:            cif == nil,
		// La salud del sistema (API) pregunta aquí por el relevo de audio del teléfono.
		Relevo: m.EstadoRelevo,
	})
	srv := &http.Server{
		Addr: ":" + strconv.Itoa(ent.Puerto), Handler: handler,
		ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 60 * time.Second, WriteTimeout: 60 * time.Second, IdleTimeout: 120 * time.Second,
	}
	errs := make(chan error, 1)
	go func() {
		log.Info("mensajeria escuchando", "puerto", ent.Puerto, "version", version, "silencio", ent.Silencio.String())
		errs <- srv.ListenAndServe()
	}()
	select {
	case err := <-errs:
		return err
	case <-ctx.Done():
	}
	apagar, cancelarApagado := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancelarApagado()
	log.Info("apagando mensajeria")
	errSrv := srv.Shutdown(apagar)
	return errors.Join(errSrv, cliente.Stop(apagar))
}

// clienteRiver es el cliente de River que trabaja la cola mensajeria en su schema
// (river_mensajeria), con los workers y los periódicos de la mensajería. Sin SkipUnknownJobCheck: un
// job de un tipo sin worker no se inserta.
func clienteRiver(pool *pgxpool.Pool, m *mensajeria.Modulo, log *slog.Logger) (*river.Client[pgx.Tx], error) {
	workers := river.NewWorkers()
	m.RegistrarWorkers(workers, pool)
	return river.NewClient(riverpgxv5.New(pool), &river.Config{
		Schema: migraciones.EsquemaRiverMensajeria, Logger: log,
		Queues:       map[string]river.QueueConfig{mensajeria.Cola: {MaxWorkers: trabajosCola}},
		Workers:      workers,
		PeriodicJobs: mensajeria.TrabajosPeriodicos(),
	})
}

// moverColaVieja corre migraciones.MoverColaMensajeria al arrancar y cada minuto hasta que ctx termina.
func moverColaVieja(ctx context.Context, pool *pgxpool.Pool, log *slog.Logger) {
	t := time.NewTicker(time.Minute)
	defer t.Stop()
	for {
		if _, err := migraciones.MoverColaMensajeria(ctx, pool, log); err != nil && ctx.Err() == nil {
			log.WarnContext(ctx, "mensajeria: mover los trabajos que quedaron en river", "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// salud: GET a /api/v1/salud del proceso local (healthcheck de la imagen distroless).
func salud(ctx context.Context, puerto int, args []string, salida io.Writer) error {
	fs := flag.NewFlagSet("salud", flag.ContinueOnError)
	fs.SetOutput(salida)
	plazo := fs.Duration("timeout", 3*time.Second, "tiempo máximo de la consulta")
	if err := fs.Parse(args); err != nil {
		return err
	}
	ctx, cancelar := context.WithTimeout(ctx, *plazo)
	defer cancelar()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://127.0.0.1:"+strconv.Itoa(puerto)+"/api/v1/salud", nil)
	if err != nil {
		return err
	}
	c := &http.Client{Transport: &http.Transport{Proxy: nil, DisableKeepAlives: true}}
	res, err := c.Do(req)
	if err != nil {
		return fmt.Errorf("salud: %w", err)
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("salud: respondió %d", res.StatusCode)
	}
	_, _ = fmt.Fprintln(salida, "ok")
	return nil
}

// almacenAdjuntos: el mismo almacenamiento que la API (disco o S3 compatible).
func almacenAdjuntos(cfg config.Config) (adjuntos.Almacen, error) {
	if cfg.AdjuntosAlmacen == "s3" {
		return adjuntos.NuevoS3(adjuntos.ConfigS3{
			Endpoint: cfg.S3Endpoint, Region: cfg.S3Region, Bucket: cfg.S3Bucket, AccessKey: cfg.S3AccessKey,
			SecretKey: cfg.S3SecretKey, EstiloRuta: cfg.S3EstiloRuta,
		})
	}
	return adjuntos.NuevoDisco(cfg.AdjuntosDir)
}
