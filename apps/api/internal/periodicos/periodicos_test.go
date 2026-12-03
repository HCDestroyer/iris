package periodicos_test

import (
	"context"
	"io"
	"log/slog"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"

	"github.com/HCDestroyer/iris/apps/api/internal/integracion"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
	"github.com/HCDestroyer/iris/apps/api/internal/periodicos"
	"github.com/HCDestroyer/iris/apps/api/migraciones"
)

// El líder de River y los periódicos (IRIS_DB=iris_test_periodicos): el worker y la mensajería
// trabajan colas en el mismo schema, así que River elige un líder entre los dos y solo el líder
// encola los periódicos. Gane quien gane, el relevo del outbox se encola y lo trabaja el worker.

func TestMain(m *testing.M) { os.Exit(pruebas.Correr(m)) }

const idMensajeria = "mensajeria-prueba"

var silencio = slog.New(slog.NewTextHandler(io.Discard, nil))

// clienteWorker es el del worker (integracion.NuevoClienteRiver, con el relevo del outbox), con la
// lista real de periódicos.
func clienteWorker(t *testing.T, pool *pgxpool.Pool) *river.Client[pgx.Tx] {
	t.Helper()
	relay := &integracion.Relay{BD: pool, Bus: integracion.NuevoBus(), Log: silencio}
	c, err := integracion.NuevoClienteRiver(pool, relay, integracion.OpcionesWorker{
		Esquema: migraciones.EsquemaRiver, RelayIntervalo: 300 * time.Millisecond, Log: silencio, Periodicos: periodicos.DelWorker(),
	})
	if err != nil {
		t.Fatal(err)
	}
	return c
}

// argsMensajeria es un trabajo de la cola de la mensajería (River exige al menos un worker).
type argsMensajeria struct{}

func (argsMensajeria) Kind() string { return "prueba.mensajeria" }

type trabajadorMensajeria struct {
	river.WorkerDefaults[argsMensajeria]
}

func (trabajadorMensajeria) Work(context.Context, *river.Job[argsMensajeria]) error { return nil }

// clienteMensajeria es como el de cmd/mensajeria: trabaja solo su cola, con o sin los periódicos.
func clienteMensajeria(t *testing.T, pool *pgxpool.Pool, conPeriodicos bool) *river.Client[pgx.Tx] {
	t.Helper()
	cfg := &river.Config{
		ID: idMensajeria, Schema: migraciones.EsquemaRiver, Logger: silencio,
		Queues:              map[string]river.QueueConfig{"mensajeria": {MaxWorkers: 1}},
		Workers:             river.NewWorkers(),
		SkipUnknownJobCheck: true,
	}
	river.AddWorker(cfg.Workers, trabajadorMensajeria{})
	if conPeriodicos {
		cfg.PeriodicJobs = periodicos.Todos(pool, migraciones.EsquemaRiver, 300*time.Millisecond)
	}
	c, err := river.NewClient(riverpgxv5.New(pool), cfg)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func arrancar(t *testing.T, c *river.Client[pgx.Tx]) {
	t.Helper()
	if err := c.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancelar := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancelar()
		_ = c.Stop(ctx)
	})
}

func limpiar(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()
	for _, sql := range []string{`DELETE FROM river.river_job`, `DELETE FROM river.river_leader`} {
		if _, err := pool.Exec(context.Background(), sql); err != nil {
			t.Fatal(err)
		}
	}
}

func lider(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	var id string
	err := pool.QueryRow(context.Background(), `SELECT leader_id FROM river.river_leader WHERE expires_at > now()`).Scan(&id)
	if err != nil && err != pgx.ErrNoRows {
		t.Fatal(err)
	}
	return id
}

func esperarLider(t *testing.T, pool *pgxpool.Pool, quien func(string) bool) string {
	t.Helper()
	limite := time.Now().Add(20 * time.Second)
	for time.Now().Before(limite) {
		if id := lider(t, pool); id != "" && quien(id) {
			return id
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatalf("no hubo el líder esperado (ahora: %q)", lider(t, pool))
	return ""
}

func relevos(t *testing.T, pool *pgxpool.Pool, estado string, desde time.Time) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(context.Background(), `SELECT count(*) FROM river.river_job WHERE kind = $1 AND ($2 = '' OR state::text = $2) AND created_at >= $3`,
		integracion.ArgsRelay{}.Kind(), estado, desde).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func esperarRelevoTerminado(t *testing.T, pool *pgxpool.Pool, desde time.Time) {
	t.Helper()
	limite := time.Now().Add(15 * time.Second)
	for time.Now().Before(limite) {
		if relevos(t, pool, "completed", desde) > 0 {
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatalf("el relevo del outbox no corrió (encolados desde el arranque: %d)", relevos(t, pool, "", desde))
}

func TestElRelevoCorreGaneQuienGane(t *testing.T) {
	pool := pruebas.Pool(t)

	t.Run("lider la mensajería", func(t *testing.T) {
		limpiar(t, pool)
		arrancar(t, clienteMensajeria(t, pool, true))
		esperarLider(t, pool, func(id string) bool { return id == idMensajeria })
		desde := time.Now().Add(-time.Second)
		arrancar(t, clienteWorker(t, pool))
		esperarRelevoTerminado(t, pool, desde)
		if id := lider(t, pool); id != idMensajeria {
			t.Fatalf("la prueba debía correr con la mensajería de líder; el líder es %q", id)
		}
	})

	t.Run("lider el worker", func(t *testing.T) {
		limpiar(t, pool)
		arrancar(t, clienteWorker(t, pool))
		esperarLider(t, pool, func(id string) bool { return id != idMensajeria })
		desde := time.Now().Add(-time.Second)
		arrancar(t, clienteMensajeria(t, pool, true))
		esperarRelevoTerminado(t, pool, desde)
	})
}

// El defecto que corrige la lista común: con la mensajería de líder y sin los periódicos, nadie
// encola el relevo (ni el SLA, ni las purgas) aunque el worker esté vivo.
func TestSinLaListaComunElLiderNoEncolaElRelevo(t *testing.T) {
	pool := pruebas.Pool(t)
	limpiar(t, pool)
	arrancar(t, clienteMensajeria(t, pool, false))
	esperarLider(t, pool, func(id string) bool { return id == idMensajeria })
	desde := time.Now().Add(-time.Second)
	arrancar(t, clienteWorker(t, pool))
	time.Sleep(3 * time.Second)
	if id := lider(t, pool); id != idMensajeria {
		t.Fatalf("la prueba debía correr con la mensajería de líder; el líder es %q", id)
	}
	if n := relevos(t, pool, "", desde); n != 0 {
		t.Fatalf("sin la lista común se encolaron %d relevos: la prueba ya no muestra el defecto", n)
	}
}
