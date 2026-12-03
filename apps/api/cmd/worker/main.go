// Comando worker: workers de River. El relay del outbox (integracion.outbox → suscriptores
// internos), que corre por NOTIFY y cada IRIS_RELAY_INTERVALO, los jobs del conector Argos
// (webhooks entrantes y refresco periódico de zonas y routers), los del conector Horus
// (webhooks entrantes → eventos internos horus.*), el cron de SLA de soporte (cada minuto) y el
// correo de soporte (lectura de buzones IMAP cada minuto, proceso de correos y envío de
// respuestas por SMTP), los tickets que abre Horus (suscriptor de los eventos horus.*) y la cola
// de pendientes hacia Argos (suscriptor de orden.cerrada y su job, cada minuto) y la purga de
// subidas de adjuntos abandonadas (cada hora), la orden de retiro automática (suscriptor de
// argos.servicio_retirado), el mantenimiento de las particiones de posiciones (cada 6 h) y el
// espejo de zonas de Argos en la agenda (cada 10 min) y el alta en Argos de los prospectos
// ganados (suscriptor de integracion.pendiente_hecho y barrido cada 5 min) y los webhooks de la
// mensajería hacia Argos (suscriptor de aviso.entregado, aviso.fallido y contacto.baja; los entrega
// cmd/mensajeria) y las notificaciones push por FCM (suscriptor de chat, menciones, bandeja y
// órdenes, un job por envío y la purga de cada hora).
package main

import (
	"context"
	"fmt"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/riverqueue/river"

	"github.com/HCDestroyer/iris/apps/api/internal/agenda"
	"github.com/HCDestroyer/iris/apps/api/internal/campo"
	"github.com/HCDestroyer/iris/apps/api/internal/comercial"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/argos"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/conector"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/equipos"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/horus"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/inventario"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/pendientes"
	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria"
	"github.com/HCDestroyer/iris/apps/api/internal/notificaciones"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/adjuntos"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/config"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/sistema"
	"github.com/HCDestroyer/iris/apps/api/internal/soporte"
	"github.com/HCDestroyer/iris/apps/api/migraciones"
)

var version = "0.0.0-dev"

func main() {
	if err := correr(); err != nil {
		fmt.Fprintln(os.Stderr, "worker:", err)
		os.Exit(1)
	}
}

func correr() error {
	ctx, cancelar := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancelar()

	cfg, err := config.Cargar()
	if err != nil {
		return err
	}
	log := cfg.Logger()
	pool, err := pgxpool.New(ctx, cfg.DBURL)
	if err != nil {
		return err
	}
	defer pool.Close()

	bus := integracion.NuevoBus()
	// Suscriptores internos de cada módulo: bus.Suscribir("soporte.x", "orden.cerrada", fn).
	bus.Suscribir("registro", "*", func(ctx context.Context, e integracion.Evento) error {
		log.DebugContext(ctx, "evento publicado", "evento", e.Evento, "id", e.ID, "request_id", e.RequestID)
		return nil
	})
	relay := &integracion.Relay{BD: pool, Bus: bus, Log: log}

	// Conector Argos: procesa los webhooks entrantes y refresca zonas y routers.
	acfg := argos.Config{
		BaseURL: cfg.BaseURL, Timeout: cfg.ArgosTimeout, PermitirHTTP: cfg.ConectoresPermitirHTTP, Version: version,
		RedesPermitidas: cfg.ArgosRedesPermitidas,
	}
	if cfg.ClaveCifrado != "" {
		if acfg.Cifrador, err = nucleo.NuevoCifrador(cfg.ClaveCifrado, cfg.ClaveCifradoAnterior); err != nil {
			return err
		}
		nucleo.AvisarClaveAnterior(log, acfg.Cifrador)
	} else {
		log.Warn("IRIS_CLAVE_CIFRADO vacía: los webhooks de Argos no se podrán procesar")
	}
	conectorArgos := argos.Nuevo(acfg)
	// El worker también revoca iris_pat_ (confirmar o vencer una reconexión, 0.6.3).
	conectorArgos.Nucleo().FijarTokens(identidad.Nuevo(identidad.Config{}))
	// Conector Horus: procesa sus webhooks (eventos internos horus.*; resuelve IPs con Argos).
	conectorHorus := horus.Nuevo(horus.Config{Argos: conectorArgos, RedesPermitidas: cfg.HorusRedesPermitidas, Timeout: cfg.HorusTimeout})
	ccfg, err := soporte.ConfigCorreoDesdeEntorno()
	if err != nil {
		return err
	}
	// Encolar se resuelve al llamar: el cliente de River se arma después (lo necesita el módulo).
	var cliente *river.Client[pgx.Tx]
	// Encuestas: el worker de correo deriva el enlace con la misma clave que la API.
	clavesEnc, err := soporte.ClavesEncuestas(cfg.ClaveCifrado, cfg.ClaveCifradoAnterior)
	if err != nil {
		return err
	}
	sop := soporte.Nuevo(soporte.Config{AsegurarArgos: conectorArgos.AsegurarInstantanea, Cifrador: acfg.Cifrador, Correo: ccfg,
		Encuestas: soporte.ConfigEncuestas{Claves: clavesEnc, BaseURL: cfg.BaseURL},
		// Conciliación de clientes de los tickets del portal de Argos (contrato 0.9.0 §11.2).
		PortalArgos: conectorArgos,
		Encolar: func(ctx context.Context, tx pgx.Tx, args river.JobArgs) error {
			return integracion.Encolar(cliente)(ctx, tx, args)
		}})
	registrarSoporte := sop.RegistrarTrabajos(pool)
	// Salida por correo: respuestas de agentes en tickets de origen correo.
	sop.SuscribirCorreo(bus, pool)
	// Tickets desde Horus: incidentes maestros por router o servicio de infraestructura y
	// tickets por hallazgo (eventos internos horus.* del conector).
	sop.SuscribirHorus(bus, pool)
	// Caídas repetidas y falla general de Argos (contrato 0.13.0 §3.11): eventos internos argos.* del conector.
	sop.SuscribirArgosRed(bus, pool)
	// Acciones en Argos al cerrar una orden (contrato §3): suscriptor de orden.cerrada y cola de
	// pendientes con reintentos (1 min, 5 min, 30 min, 2 h, 12 h).
	// Cifrador: abre el depósito de tránsito del paso del titular (contrato 0.10.0 §3.4.8).
	pend := pendientes.Nuevo(pendientes.Config{Argos: conectorArgos, Cifrador: acfg.Cifrador,
		Encolar: func(ctx context.Context, tx pgx.Tx, args river.JobArgs) error {
			return integracion.Encolar(cliente)(ctx, tx, args)
		}})
	pend.Suscribir(bus)
	// Recepción de traslados (contrato 0.5.0 §3.3): arma el cuerpo con la firma PNG cuando termina de
	// subir (adjunto.completado, el job de la operación y un barrido cada 5 min). Lee la firma del
	// almacenamiento de adjuntos.
	almacen, err := almacenAdjuntos(cfg)
	if err != nil {
		// El almacenamiento (IRIS_ADJUNTOS_ALMACEN / IRIS_ADJUNTOS_DIR, con valor por defecto) no abre:
		// el worker no arranca, como la API. Si no, las recepciones esperarían la firma para siempre
		// sin que nadie lo note.
		return fmt.Errorf("adjuntos: el almacenamiento no abre en el worker: %w", err)
	}
	inv := inventario.Nuevo(inventario.Config{Argos: conectorArgos, Almacen: almacen,
		Encolar: func(ctx context.Context, tx pgx.Tx, args river.JobArgs) error {
			return integracion.Encolar(cliente)(ctx, tx, args)
		}})
	inv.RegistrarAdjuntos()
	inv.Suscribir(bus, pool)
	// Adjuntos: purga de subidas abandonadas (IRIS_ADJUNTOS_ABANDONO) cada hora. No necesita el
	// almacenamiento: solo marca y borra las partes en la base.
	adj := adjuntos.Nuevo(adjuntos.Config{Abandono: cfg.AdjuntosAbandono})
	// La orden y la conversación del chat como entidades adjuntables (mismo registro que la API).
	campo.RegistrarAdjuntos()
	mensajeria.RegistrarAdjuntos()
	// Campo: orden de retiro automática desde argos.servicio_retirado (si el servicio tiene equipos
	// en comodato según Argos) y mantenimiento de las particiones de posiciones (retención). Su
	// agenda refresca el espejo de zonas desde el catálogo de Argos.
	lpos, err := campo.LimitesPosicionesDesdeEntorno()
	if err != nil {
		return err
	}
	cmp := campo.Nuevo(campo.Config{Equipos: pend, AsegurarArgos: conectorArgos.AsegurarInstantanea, Inventario: campo.InventarioDeArgos(conectorArgos), Planes: conectorArgos, Posiciones: lpos,
		Encuestas: sop.GenerarEncuestaOrden, Soporte: sop, ArgosEquipos: campo.EquiposDeArgos(conectorArgos)})
	cmp.SuscribirRetiros(bus, pool, log)
	// Corte manual del cable pedido por Argos (contrato 0.15.0 §13.2, B34).
	cmp.SuscribirCortes(bus, pool, log)
	// Activación desde la orden (contrato 0.9.0 §12.2): el 202 de aprovisionar o su rechazo (cola de
	// pendientes) y los webhooks instalacion.* (argos.instalacion_resuelta) resuelven el intento; los
	// que siguen en proceso a los 10 min se consultan (campo.consultar_activaciones).
	cmp.SuscribirActivaciones(bus, pool, log)
	// Cobro de la instalación (0.9.0 §3, B15): el 2xx del cargo y factura.* / pago.* de Argos.
	cmp.SuscribirCobros(bus, pool)
	// Bienvenida (0.9.0 §12.5, B16): servicio.bienvenida_cambiada actualiza el bloque de la orden.
	cmp.SuscribirBienvenidas(bus, pool)
	// Cambios de Wi-Fi (§12.4): el 202 o el rechazo de la cola y equipo.wifi_resuelto.
	equipos.Nuevo().Suscribir(bus, pool, log)
	// «Dato de Argos cambió» (contrato 0.5.0): argos.datos_cambiados marca las órdenes abiertas.
	cmp.SuscribirDatosArgos(bus, pool, log)
	cmp.SuscribirTitularArgos(bus, pool, log)
	// Bodega de cuadrilla (contrato 0.11.0 §3.9): un usuario desactivado o con otra empresa cambia
	// los miembros que van a Argos en cuadrilla.actualizada.
	cmp.Agenda().SuscribirCuadrillas(bus, pool, log)
	// 0.14.0 §6.6: la carga inicial de vínculos la emite agenda (creada después del conector).
	conectorArgos.UsarVinculos(cmp.Agenda().CargarVinculos)
	// Comercial: al quedar hechos los pendientes del alta de un prospecto ganado (POST /clientes,
	// POST /servicios), encola el servicio y crea la orden de instalación; barrido cada 5 min.
	comercial.RegistrarAdjuntos()
	com := comercial.Nuevo(comercial.Config{Altas: comercial.AltasDeArgos(conectorArgos), Campo: cmp,
		Encolar: func(ctx context.Context, tx pgx.Tx, args river.JobArgs) error {
			return integracion.Encolar(cliente)(ctx, tx, args)
		}})
	com.SuscribirAltas(bus, pool, log)
	// Solicitudes del portal de Argos (0.9.0 §11.7): completada al cerrarse su orden.
	com.SuscribirSolicitudes(bus, pool)
	com.SuscribirActivacion(bus, pool, log)
	com.SuscribirRevisionVenta(bus, pool, log)
	// Mensajería (contrato 0.6.0 §6.6): aviso.entregado, aviso.fallido y contacto.baja → webhooks hacia
	// Argos (mensajeria.webhooks_salida); los entrega el proceso de mensajería.
	msj := mensajeria.Nuevo(mensajeria.Config{})
	msj.SuscribirWebhooks(bus, pool)
	// Boletas (contrato 0.7.0 §7.7): comprobante.aprobado / comprobante.rechazado de Argos →
	// argos.comprobante_resuelto → la resolución queda en la boleta; el proceso de mensajería la
	// aplica (mensaje de sistema y aviso al cliente, una sola vez).
	msj.SuscribirComprobantes(bus, pool)
	msj.SuscribirContactos(bus, pool)
	// Reconexión temporal (contrato 0.8.0 §7.3): promesa.* de Argos → argos.promesa_cambiada → la
	// reconexión de la conversación guarda cómo terminó y con qué motivo la guardó Argos.
	msj.SuscribirPromesas(bus, pool)
	// Falla general de Argos (contrato 0.13.0 §3.11): soporte.aviso_falla → aviso por WhatsApp con las
	// reglas de §6.5 (permiso, baja, límite diario, silencio y plantilla). Lo crea aquí y lo manda el
	// proceso de mensajería (su cola).
	entMsj, err := mensajeria.EntornoDesdeVariables()
	if err != nil {
		return err
	}
	msjAvisos := mensajeria.Nuevo(mensajeria.Config{Cifrador: acfg.Cifrador, Contactos: conectorArgos, Simulado: entMsj.Simulado,
		LimiteDiario: entMsj.LimiteDiario, PorMinuto: entMsj.PorMinuto, Silencio: entMsj.Silencio, MetaURL: entMsj.MetaURL,
		Encolar: func(ctx context.Context, tx pgx.Tx, args river.JobArgs) error {
			return integracion.Encolar(cliente)(ctx, tx, args)
		}})
	msjAvisos.SuscribirAvisosFalla(bus, pool)
	// Notificaciones push por FCM (contratos/push.md): suscriptor de chat, menciones, bandeja y
	// órdenes; un job por envío y la purga de cada hora. Sin IRIS_FCM_* no manda nada.
	fcm, estPush := notificaciones.ConfigDesdeEntorno()
	notificaciones.AvisarEstado(log, estPush)
	// Correo saliente del sistema: avisos a usuarios de Iris. Se configura en el panel
	// (Configuración › Correo del sistema) y se lee en cada envío; IRIS_SMTP_* queda de respaldo.
	// Los dos con la protección de red de los buzones.
	correoSistema, err := notificaciones.CorreoDesdeEntorno(ccfg.Red)
	if err != nil {
		log.Error("correo del sistema del entorno apagado: IRIS_SMTP_* no sirve (vale el que se configure en el panel)", "motivo", err.Error())
	} else if correoSistema == nil {
		log.Info("correo del sistema sin respaldo en el entorno (IRIS_SMTP_HOST e IRIS_SMTP_REMITENTE vacías): vale el que se configure en el panel")
	}
	notif := notificaciones.Nuevo(notificaciones.Config{FCM: fcm, Estado: estPush, Log: log, Correo: correoSistema, BaseURL: cfg.BaseURL,
		Cifrador: acfg.Cifrador, RedCorreo: ccfg.Red,
		Encolar: func(ctx context.Context, tx pgx.Tx, args river.JobArgs) error {
			return integracion.Encolar(cliente)(ctx, tx, args)
		}})
	notif.Suscribir(bus, pool)
	// Avisos del panel (la campana) y su correo: el tope del asistente de IA al 80 % y al 100 %.
	notif.SuscribirAvisos(bus, pool)

	// Uso de almacenamiento (nucleo/sistema): el cálculo diario (5 min), el mismo que el botón «Recalcular».
	sis := sistema.Nuevo(sistema.Config{Pool: pool, Version: version, RedisURL: cfg.RedisURL, Almacen: almacen,
		DiscoDatos: sistema.DiscoDatos(cfg), DiscoBase: cfg.SistemaDiscoBase, EsquemaRiver: migraciones.EsquemaRiver})

	cliente, err = integracion.NuevoClienteRiver(pool, relay, integracion.OpcionesWorker{
		Esquema: migraciones.EsquemaRiver, RelayIntervalo: cfg.RelayIntervalo, Log: log,
		Registrar: func(w *river.Workers) {
			conectorArgos.RegistrarWorkers(w, pool)
			conectorHorus.RegistrarWorkers(w, pool)
			registrarSoporte(w)
			pend.RegistrarWorkers(w, pool)
			inv.RegistrarWorkers(w, pool)
			adj.RegistrarWorkers(w, pool)
			nucleo.RegistrarPurgaIdempotencia(w, pool)
			// Ventana y bloqueo por defecto (cmd/iris tampoco los cambia); la purga nunca baja de
			// 24 h, aunque la API suba LoginVentana sin avisar al worker.
			identidad.RegistrarPurgaIntentos(w, pool, 0, 0)
			identidad.RegistrarPurgaPortal(w, pool)
			identidad.RegistrarPurgaAccesos(w, pool, cfg.AccesosRetencion)
			// Reintento de revocar un iris_pat_ entregado en un canje (si la revocación inmediata falló).
			conector.RegistrarRevocador(w, pool, identidad.Nuevo(identidad.Config{}))
			// code_verifier de autorizaciones «Conectar con Argos» abandonadas.
			conector.RegistrarPurgaAutorizaciones(w, pool)
			cmp.RegistrarTrabajos(pool)(w)
			cmp.Agenda().RegistrarTrabajos(pool)(w)
			com.RegistrarTrabajos(pool)(w)
			notif.RegistrarTrabajos(pool)(w)
			sis.RegistrarTrabajos(w)
		},
		Periodicos: append(argos.TrabajosPeriodicos(0), soporte.TrabajoPeriodicoSLA(time.Minute), soporte.TrabajoPeriodicoConciliar(),
			soporte.TrabajoPeriodicoBuzones(time.Minute), pendientes.TrabajoPeriodico(time.Minute), pendientes.TrabajoPurgaTransito(),
			campo.TrabajoPeriodicoActivaciones(2*time.Minute), inventario.TrabajoPeriodico(5*time.Minute),
			adjuntos.TrabajoPeriodico(time.Hour), campo.TrabajoPeriodicoPosiciones(6*time.Hour),
			agenda.TrabajoPeriodicoZonas(10*time.Minute),
			// Claves de Idempotency-Key vencidas (y las de SHA-256 plano de antes del HMAC).
			nucleo.TrabajoPeriodicoPurgaIdempotencia(time.Hour),
			// Autorizaciones de «Conectar con Argos» vencidas: sin code_verifier y, al día, borradas.
			conector.TrabajoPeriodicoPurgaAutorizaciones(10*time.Minute),
			// Intentos de login vencidos (la tabla crece con cada correo de una fuerza bruta).
			identidad.TrabajoPeriodicoPurgaIntentos(time.Hour),
			// Sesiones y tickets del portal vencidos hace más de 30 días.
			identidad.TrabajoPeriodicoPurgaPortal(time.Hour), comercial.TrabajoPeriodicoAltas(5*time.Minute),
			// Historial de accesos más viejo que IRIS_ACCESOS_RETENCION_DIAS.
			identidad.TrabajoPeriodicoPurgaAccesos(time.Hour),
			// Dispositivos de push con la sesión o el token vencidos y envíos de más de 30 días.
			notificaciones.TrabajoPeriodicoPurga(time.Hour),
			// Uso de almacenamiento: una vez al día y al arrancar.
			sistema.TrabajoPeriodicoAlmacenamiento()),
	})
	if err != nil {
		return err
	}
	if err := cliente.Start(ctx); err != nil {
		return err
	}
	go integracion.EscucharOutbox(ctx, pool, cliente, migraciones.EsquemaRiver, log)
	log.Info("worker en marcha", "version", version)

	<-ctx.Done()
	parar, cancelarParada := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancelarParada()
	log.Info("apagando worker")
	return cliente.Stop(parar)
}

// almacenAdjuntos: el mismo almacenamiento que la API (disco o S3 compatible), para leer la firma de
// una recepción de traslado.
func almacenAdjuntos(cfg config.Config) (adjuntos.Almacen, error) {
	if cfg.AdjuntosAlmacen == "s3" {
		return adjuntos.NuevoS3(adjuntos.ConfigS3{
			Endpoint: cfg.S3Endpoint, Region: cfg.S3Region, Bucket: cfg.S3Bucket, AccessKey: cfg.S3AccessKey,
			SecretKey: cfg.S3SecretKey, EstiloRuta: cfg.S3EstiloRuta,
		})
	}
	return adjuntos.NuevoDisco(cfg.AdjuntosDir)
}
