package agenda

import (
	"context"
	"errors"
	"log/slog"
	"time"

	"github.com/riverqueue/river"

	agendabd "github.com/HCDestroyer/iris/apps/api/internal/agenda/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
)

// Recálculo de rutas: cuando una orden cambia de técnico o de hora, la ruta queda desactualizada
// (marcarRutas) y el worker propone una nueva sola. Es siempre un borrador (`automatica`): la
// publicada sigue siendo la del técnico hasta que despacho publique la nueva.

const (
	// juntaRecalculo: se espera a que pasen los cambios seguidos (mover tres órdenes = un recálculo).
	juntaRecalculo = 20 * time.Second
	// ventanaRecalculo: pasado este tiempo desde que se desactualizó ya no se reintenta sola.
	ventanaRecalculo = 2 * time.Hour
)

// RecalcularRutas propone de nuevo las rutas desactualizadas de hoy en adelante. Una que falla no
// detiene a las demás; devuelve cuántas propuso.
func (m *Modulo) RecalcularRutas(ctx context.Context, bd nucleo.BD, log *slog.Logger) (int, error) {
	if log == nil {
		log = slog.Default()
	}
	// Una corrida a la vez (con OSRM lento puede durar más de un minuto). El candado vive en una
	// transacción aparte: si el worker muere, Postgres lo suelta.
	guarda, err := bd.Begin(ctx)
	if err != nil {
		return 0, err
	}
	defer func() { _ = guarda.Rollback(context.WithoutCancel(ctx)) }()
	if libre, err := agendabd.New(guarda).CandadoRecalculo(ctx); err != nil || !libre {
		return 0, err
	}
	ahora := m.ahora()
	filas, err := agendabd.New(bd).RutasPorRecalcular(ctx, agendabd.RutasPorRecalcularParams{
		Hoy: fechaDe(ahora, m.cfg.ZonaHoraria), Zona: m.cfg.ZonaHoraria.String(), AntesDe: ptr(ahora.Add(-juntaRecalculo)), NoAntesDe: ptr(ahora.Add(-ventanaRecalculo))})
	if err != nil {
		return 0, err
	}
	hechas := 0
	var errs []error
	for _, f := range filas {
		if ctx.Err() != nil {
			return hechas, errors.Join(append(errs, ctx.Err())...)
		}
		// Cada ruta en su empresa, como si estuviera activa: nunca mezcla órdenes de otra.
		rctx := nucleo.ConBD(contexto.Sistema(ctx, contexto.CanalCron), bd)
		if f.EmpresaID == nil {
			rctx = contexto.ConEmpresas(rctx, contexto.Empresas{Estado: contexto.EmpresaSinConector})
		} else {
			rctx = contexto.ConEmpresas(rctx, contexto.Empresas{Estado: contexto.EmpresaActiva, Activa: *f.EmpresaID, Disponibles: []int64{*f.EmpresaID}})
		}
		in := EntradaProponerRuta{TecnicoID: f.TecnicoID, Fecha: fechaTexto(f.Fecha), Version: f.BorradorVersion, Salida: f.SalidaPedida, automatica: true}
		_, err := m.ProponerRuta(rctx, in)
		var p *nucleo.Problema
		if errors.As(err, &p) && (p.Codigo() == "sin_posicion" || p.Codigo() == "sin_base") {
			// Ya no se puede salir de donde pidió despacho: que decida Iris.
			in.Salida = "auto"
			_, err = m.ProponerRuta(rctx, in)
		}
		switch {
		case err == nil:
			hechas++
		case errors.As(err, &p) && p.Status < 500:
			// Alguien la propuso mientras tanto, o ya no tiene paradas: no es una falla del job.
			log.InfoContext(ctx, "agenda: ruta sin recalcular", "tecnico_id", f.TecnicoID, "fecha", fechaTexto(f.Fecha), "motivo", p.Detail)
		default:
			errs = append(errs, err)
		}
	}
	return hechas, errors.Join(errs...)
}

// ArgsRecalcularRutas es el job que vuelve a proponer las rutas desactualizadas.
type ArgsRecalcularRutas struct{}

// Kind implementa river.JobArgs.
func (ArgsRecalcularRutas) Kind() string { return "agenda.recalcular_rutas" }

// InsertOpts: único por minuto; que no se encimen lo cuida RecalcularRutas.
func (ArgsRecalcularRutas) InsertOpts() river.InsertOpts {
	return river.InsertOpts{MaxAttempts: 1, UniqueOpts: river.UniqueOpts{ByPeriod: time.Minute}}
}

// TrabajadorRecalcularRutas corre el recálculo como actor sistema (canal cron).
type TrabajadorRecalcularRutas struct {
	river.WorkerDefaults[ArgsRecalcularRutas]
	BD     nucleo.BD
	Modulo *Modulo
}

// Timeout implementa river.Worker: 200 rutas con OSRM lento no caben en el minuto por defecto.
func (w *TrabajadorRecalcularRutas) Timeout(*river.Job[ArgsRecalcularRutas]) time.Duration {
	return 5 * time.Minute
}

// Work implementa river.Worker.
func (w *TrabajadorRecalcularRutas) Work(ctx context.Context, _ *river.Job[ArgsRecalcularRutas]) error {
	_, err := w.Modulo.RecalcularRutas(ctx, w.BD, nil)
	return err
}

// TrabajoPeriodicoRutas agenda el recálculo cada intervalo (1 min por defecto).
func TrabajoPeriodicoRutas(intervalo time.Duration) *river.PeriodicJob {
	if intervalo <= 0 {
		intervalo = time.Minute
	}
	return river.NewPeriodicJob(river.PeriodicInterval(intervalo),
		func() (river.JobArgs, *river.InsertOpts) { return ArgsRecalcularRutas{}, nil }, nil)
}
