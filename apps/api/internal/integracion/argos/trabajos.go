package argos

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"

	"github.com/HCDestroyer/iris/apps/api/internal/integracion"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
)

// Jobs de River del conector (corren en cmd/worker).

// ArgsProcesarEntrante procesa un webhook guardado en integracion.entrantes.
type ArgsProcesarEntrante struct {
	EntranteID int64 `json:"entrante_id"`
}

// Kind implementa river.JobArgs.
func (ArgsProcesarEntrante) Kind() string { return "integracion.argos_procesar_entrante" }

// InsertOpts: un job por entrante (único por argumentos); River reintenta con su espera
// exponencial si Argos no responde.
func (ArgsProcesarEntrante) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: integracion.ColaIntegracion, MaxAttempts: 12, UniqueOpts: river.UniqueOpts{ByArgs: true}}
}

// ArgsSincronizarCatalogos refresca las instantáneas de zonas y routers. Motivo separa la carga
// al activar el conector del periódico: el periódico corre también al arrancar el worker (con el
// conector aún apagado no hace nada) y, si la activación caía en el mismo minuto, la unicidad la
// descartaba y el catálogo quedaba vacío hasta el siguiente periódico (6 h; prueba e2e con Argos).
type ArgsSincronizarCatalogos struct {
	Motivo string `json:"motivo,omitempty"`
}

// MotivoActivacion es el de la carga que encola la activación del conector.
const MotivoActivacion = "activacion"

// Kind implementa river.JobArgs.
func (ArgsSincronizarCatalogos) Kind() string { return "integracion.argos_sincronizar_catalogos" }

// InsertOpts: único por minuto y por motivo (la activación no choca con el periódico).
func (ArgsSincronizarCatalogos) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: integracion.ColaIntegracion, MaxAttempts: 5, UniqueOpts: river.UniqueOpts{ByArgs: true, ByPeriod: time.Minute}}
}

type trabajadorEntrante struct {
	river.WorkerDefaults[ArgsProcesarEntrante]
	m  *Modulo
	bd nucleo.BD
}

func (w *trabajadorEntrante) Work(ctx context.Context, job *river.Job[ArgsProcesarEntrante]) error {
	ctx = nucleo.ConBD(contexto.Sistema(ctx, contexto.CanalWorker), w.bd)
	_, err := w.m.ProcesarEntrante.Ejecutar(ctx, job.Args.EntranteID)
	var espera *ErrEsperaEmpresaRetirada
	if errors.As(err, &espera) {
		// Empresa retirada sin relectura posible todavía: vuelve a mirar pasada la espera (sin
		// gastar intentos); nunca se descarta sin releer.
		return river.JobSnooze(espera.Espera)
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return river.JobCancel(err)
	}
	var p *nucleo.Problema
	if errors.As(err, &p) && p.Status < http.StatusInternalServerError && p.Status != http.StatusConflict {
		// Error de datos (4xx): reintentar no lo arregla.
		return river.JobCancel(err)
	}
	return err
}

func (w *trabajadorEntrante) Timeout(*river.Job[ArgsProcesarEntrante]) time.Duration {
	return 2 * time.Minute
}

type trabajadorCatalogos struct {
	river.WorkerDefaults[ArgsSincronizarCatalogos]
	m  *Modulo
	bd nucleo.BD
}

func (w *trabajadorCatalogos) Work(ctx context.Context, _ *river.Job[ArgsSincronizarCatalogos]) error {
	ctx = nucleo.ConBD(contexto.Sistema(ctx, contexto.CanalWorker), w.bd)
	_, err := w.m.SincronizarCatalogos.Ejecutar(ctx, struct{}{})
	return err
}

func (w *trabajadorCatalogos) Timeout(*river.Job[ArgsSincronizarCatalogos]) time.Duration {
	return 5 * time.Minute
}

// RegistrarWorkers agrega los workers del conector al cliente de River del worker.
func (m *Modulo) RegistrarWorkers(workers *river.Workers, bd nucleo.BD) {
	river.AddWorker(workers, &trabajadorEntrante{m: m, bd: bd})
	river.AddWorker(workers, &trabajadorVerificarIncidente{m: m, bd: bd})
	river.AddWorker(workers, &trabajadorCatalogos{m: m, bd: bd})
	river.AddWorker(workers, &trabajadorPreciosPlan{m: m, bd: bd})
	river.AddWorker(workers, &trabajadorCuentas{m: m, bd: bd})
	river.AddWorker(workers, &trabajadorContrato{m: m, bd: bd})
	river.AddWorker(workers, &trabajadorRevisarContrato{m: m, bd: bd})
	river.AddWorker(workers, &trabajadorPrimeraSincronizacion{m: m, bd: bd})
	river.AddWorker(workers, &trabajadorInformarSincronizacion{m: m, bd: bd})
	river.AddWorker(workers, &trabajadorCerrarCarga{m: m, bd: bd})
	// 0.6.3: revocar el atk_ de un canje que Iris no completó (el núcleo es de este módulo; Horus no
	// revoca canjes).
	m.nucleo.RegistrarRevocarCanje(workers)
	// 0.6.3: revocar a las 24 h el iris_pat_ de un conector reemplazado sin confirmar.
	m.nucleo.RegistrarReconexion(workers, bd)
}

// TrabajosPeriodicos: refresco de zonas y routers cada intervalo (6 h por defecto) y revisión del
// contrato informado a Argos (al arrancar y cada 6 h: el job «de una vez» para los conectores que ya
// estaban activos, y detecta una actualización de Argos a 1.6.0).
func TrabajosPeriodicos(intervalo time.Duration) []*river.PeriodicJob {
	if intervalo <= 0 {
		intervalo = 6 * time.Hour
	}
	return []*river.PeriodicJob{river.NewPeriodicJob(river.PeriodicInterval(intervalo),
		func() (river.JobArgs, *river.InsertOpts) { return ArgsSincronizarCatalogos{}, nil },
		&river.PeriodicJobOpts{RunOnStart: true}),
		river.NewPeriodicJob(river.PeriodicInterval(intervalo),
			func() (river.JobArgs, *river.InsertOpts) { return ArgsRevisarContrato{}, nil },
			&river.PeriodicJobOpts{RunOnStart: true}),
		// 0.8.0 §7.8: relectura de las cuentas bancarias (la instantánea nunca pasa de 24 h).
		river.NewPeriodicJob(river.PeriodicInterval(intervalo),
			func() (river.JobArgs, *river.InsertOpts) { return ArgsSincronizarCuentas{}, nil },
			&river.PeriodicJobOpts{RunOnStart: true}),
		// 0.14.0 §6.6: cierre de la carga de vínculos con el 2xx de todos (consulta barata sin carga).
		river.NewPeriodicJob(river.PeriodicInterval(time.Minute),
			func() (river.JobArgs, *river.InsertOpts) { return ArgsCerrarCargaVinculos{}, nil },
			&river.PeriodicJobOpts{RunOnStart: true})}
}
