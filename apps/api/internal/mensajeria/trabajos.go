package mensajeria

import (
	"context"
	"log/slog"
	"time"

	"github.com/riverqueue/river"

	mensajeriabd "github.com/HCDestroyer/iris/apps/api/internal/mensajeria/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
)

// ctxSistema prepara el contexto de un job: actor sistema, canal worker y la base.
func ctxSistema(ctx context.Context, bd nucleo.BD) context.Context {
	return nucleo.ConBD(contexto.Sistema(ctx, contexto.CanalWorker), bd)
}

// RegistrarWorkers suma los workers de la mensajería (cola Cola) al cliente de River del proceso.
func (m *Modulo) RegistrarWorkers(w *river.Workers, bd nucleo.BD) {
	river.AddWorker(w, &trabajadorEnvio{m: m, bd: bd})
	river.AddWorker(w, &trabajadorEntrante{m: m, bd: bd})
	river.AddWorker(w, &trabajadorDespacho{m: m, bd: bd})
	river.AddWorker(w, &trabajadorMantenimiento{m: m, bd: bd})
	river.AddWorker(w, &trabajadorMantenimientoVoz{m: m, bd: bd})
	river.AddWorker(w, &trabajadorMetaVoz{m: m, bd: bd})
	river.AddWorker(w, &trabajadorServidorIA{m: m, bd: bd})
	river.AddWorker(w, &trabajadorMensaje{m: m, bd: bd})
	river.AddWorker(w, &trabajadorMedio{m: m, bd: bd})
	river.AddWorker(w, &trabajadorAsistenteSugerir{m: m, bd: bd})
	river.AddWorker(w, &trabajadorAsistenteGenerar{m: m, bd: bd})
	river.AddWorker(w, &trabajadorSincronizarPlantillas{m: m, bd: bd})
}

// ArgsMantenimiento: avisos sin acuse (agotado), webhooks de Meta que quedaron sin procesar y la
// purga del feed del chat (ChatRetencion) y de las fotos del chat nunca enviadas
// (ChatFotosSinEnviar).
type ArgsMantenimiento struct{}

// Kind implementa river.JobArgs.
func (ArgsMantenimiento) Kind() string { return "mensajeria.mantenimiento" }

// InsertOpts: uno por minuto.
func (ArgsMantenimiento) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: Cola, MaxAttempts: 3, UniqueOpts: river.UniqueOpts{ByPeriod: time.Minute}}
}

type trabajadorMantenimiento struct {
	river.WorkerDefaults[ArgsMantenimiento]
	m  *Modulo
	bd nucleo.BD
}

func (w *trabajadorMantenimiento) Work(ctx context.Context, _ *river.Job[ArgsMantenimiento]) error {
	ctx = ctxSistema(ctx, w.bd)
	if _, err := w.m.vencerAvisos.Ejecutar(ctx, struct{}{}); err != nil {
		return err
	}
	if err := w.m.purgarFeedChat(ctx, w.bd); err != nil {
		return err
	}
	if err := w.m.purgarFotosSinEnviar(ctx, w.bd); err != nil {
		return err
	}
	if err := w.m.purgarFeedConv(ctx, w.bd); err != nil {
		return err
	}
	if err := w.m.purgarRegistrosQR(ctx, w.bd); err != nil {
		return err
	}
	if _, err := w.m.vencerSLA.Ejecutar(ctx, struct{}{}); err != nil {
		return err
	}
	// Bandeja 1.1: disponibilidad (sesión, horario, inactividad) y temporizadores del bot. Un caso
	// por fila: un error en una queda en el log y no corta el mantenimiento.
	_, _ = w.m.vencerDisponibilidades(ctx, w.bd) // los errores ya quedaron en el log
	_, _ = w.m.dispararBots(ctx, w.bd)
	// Asistente de IA: atascadas, reservas huérfanas y pedidos viejos (errores al log).
	if err := w.m.mantenerAsistente(ctx, w.bd, slog.Default()); err != nil {
		slog.Default().WarnContext(ctx, "mensajeria: mantenimiento del asistente", "err", err)
	}
	// Plantillas de WhatsApp: la relectura de cada noche (un job único por cuenta).
	if err := w.m.programarSincronizaciones(ctx, w.bd); err != nil {
		slog.Default().WarnContext(ctx, "mensajeria: programar la sincronización de plantillas", "err", err)
	}
	ids, err := mensajeriabd.New(w.bd).EntrantesPendientes(ctx, w.m.ahora().Add(-5*time.Minute))
	if err != nil {
		return err
	}
	for _, id := range ids {
		if _, err := w.m.procesarMeta.Ejecutar(ctx, id); err != nil {
			return err
		}
	}
	return nil
}

// TrabajosPeriodicos: el despacho de webhooks y el latido del servidor de IA (cada 10 s), el
// mantenimiento (cada minuto) y la revisión de las llamadas vivas (cada 5 s, contratos/voz.md §3.3).
// Los declara el cliente de River de cmd/mensajeria, en su propio schema (river_mensajeria): el líder
// de ese schema es siempre una réplica de la mensajería, que conoce estos tipos. Cada uno es único
// por su periodo (InsertOpts), así que un cambio de líder no lo duplica.
func TrabajosPeriodicos() []*river.PeriodicJob {
	cada := func(d time.Duration, args river.JobArgs, alArrancar bool) *river.PeriodicJob {
		return river.NewPeriodicJob(river.PeriodicInterval(d), func() (river.JobArgs, *river.InsertOpts) { return args, nil },
			&river.PeriodicJobOpts{RunOnStart: alArrancar})
	}
	return []*river.PeriodicJob{
		cada(10*time.Second, ArgsDespacharWebhooks{}, true),
		cada(10*time.Second, ArgsServidorIA{}, false),
		cada(time.Minute, ArgsMantenimiento{}, true),
		cada(5*time.Second, ArgsMantenimientoVoz{}, false),
		cada(5*time.Second, ArgsMetaVoz{}, false),
	}
}
