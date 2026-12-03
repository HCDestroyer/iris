package periodicos_test

import (
	"context"
	"io"
	"log/slog"
	"os"
	"strings"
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

// Los líderes de River, los periódicos y el rescatador (contra Postgres; IRIS_DB=iris_test_periodicos
// para una base propia): el worker trabaja
// sus colas en river y la mensajería la suya en river_mensajeria, cada uno con su líder. Así el líder
// de cada schema conoce todos sus tipos: el rescatador reintenta un trabajo colgado (no lo descarta)
// y los periódicos de cada proceso corren siempre.

func TestMain(m *testing.M) { os.Exit(pruebas.Correr(m)) }

const idMensajeria = "mensajeria-prueba"

var silencio = slog.New(slog.NewTextHandler(io.Discard, nil))

// argsWorker es un trabajo de una cola del worker (default).
type argsWorker struct {
	N int `json:"n"`
}

func (argsWorker) Kind() string { return "prueba.worker" }

type trabajadorWorker struct {
	river.WorkerDefaults[argsWorker]
}

func (trabajadorWorker) Work(context.Context, *river.Job[argsWorker]) error { return nil }

// argsMensajeria es un trabajo de la cola de la mensajería.
type argsMensajeria struct {
	N int `json:"n"`
}

func (argsMensajeria) Kind() string { return "prueba.mensajeria" }

func (argsMensajeria) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: migraciones.ColaMensajeria}
}

type trabajadorMensajeria struct {
	river.WorkerDefaults[argsMensajeria]
}

func (trabajadorMensajeria) Work(context.Context, *river.Job[argsMensajeria]) error { return nil }

// clienteWorker es el del worker (integracion.NuevoClienteRiver, con el relevo del outbox), con la
// lista real de periódicos.
func clienteWorker(t *testing.T, pool *pgxpool.Pool) *river.Client[pgx.Tx] {
	t.Helper()
	relay := &integracion.Relay{BD: pool, Bus: integracion.NuevoBus(), Log: silencio}
	c, err := integracion.NuevoClienteRiver(pool, relay, integracion.OpcionesWorker{
		Esquema: migraciones.EsquemaRiver, RelayIntervalo: 300 * time.Millisecond, Log: silencio, Periodicos: periodicos.DelWorker(),
		Registrar: func(w *river.Workers) { river.AddWorker(w, trabajadorWorker{}) },
	})
	if err != nil {
		t.Fatal(err)
	}
	return c
}

// clienteMensajeria es como el de cmd/mensajeria: trabaja solo su cola en su schema, con sus
// periódicos (aquí uno de prueba cada 300 ms).
func clienteMensajeria(t *testing.T, pool *pgxpool.Pool, esquema string) *river.Client[pgx.Tx] {
	t.Helper()
	cfg := &river.Config{
		ID: idMensajeria, Schema: esquema, Logger: silencio,
		Queues:  map[string]river.QueueConfig{migraciones.ColaMensajeria: {MaxWorkers: 1}},
		Workers: river.NewWorkers(),
		PeriodicJobs: []*river.PeriodicJob{river.NewPeriodicJob(river.PeriodicInterval(300*time.Millisecond),
			func() (river.JobArgs, *river.InsertOpts) { return argsMensajeria{N: -1}, nil }, &river.PeriodicJobOpts{RunOnStart: true})},
	}
	river.AddWorker(cfg.Workers, trabajadorMensajeria{})
	c, err := river.NewClient(riverpgxv5.New(pool), cfg)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func insercion(t *testing.T, pool *pgxpool.Pool, esquema string) *river.Client[pgx.Tx] {
	t.Helper()
	c, err := integracion.NuevoClienteInsercion(pool, esquema, silencio)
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

func tabla(esquema, nombre string) string { return pgx.Identifier{esquema, nombre}.Sanitize() }

func limpiar(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()
	for _, e := range []string{migraciones.EsquemaRiver, migraciones.EsquemaRiverMensajeria} {
		for _, n := range []string{"river_job", "river_leader"} {
			if _, err := pool.Exec(context.Background(), `DELETE FROM `+tabla(e, n)); err != nil {
				t.Fatal(err)
			}
		}
	}
}

func lider(t *testing.T, pool *pgxpool.Pool, esquema string) string {
	t.Helper()
	var id string
	err := pool.QueryRow(context.Background(), `SELECT leader_id FROM `+tabla(esquema, "river_leader")+` WHERE expires_at > now()`).Scan(&id)
	if err != nil && err != pgx.ErrNoRows {
		t.Fatal(err)
	}
	return id
}

func esperarLider(t *testing.T, pool *pgxpool.Pool, esquema string, quien func(string) bool) string {
	t.Helper()
	limite := time.Now().Add(20 * time.Second)
	for time.Now().Before(limite) {
		if id := lider(t, pool, esquema); id != "" && quien(id) {
			return id
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatalf("no hubo el líder esperado en %s (ahora: %q)", esquema, lider(t, pool, esquema))
	return ""
}

func contar(t *testing.T, pool *pgxpool.Pool, esquema, kind, estado string, desde time.Time) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(context.Background(), `SELECT count(*) FROM `+tabla(esquema, "river_job")+`
		WHERE kind = $1 AND ($2 = '' OR state::text = $2) AND created_at >= $3`, kind, estado, desde).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func esperarTerminado(t *testing.T, pool *pgxpool.Pool, esquema, kind string, desde time.Time) {
	t.Helper()
	limite := time.Now().Add(15 * time.Second)
	for time.Now().Before(limite) {
		if contar(t, pool, esquema, kind, "completed", desde) > 0 {
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatalf("%s no corrió en %s (encolados desde el arranque: %d)", kind, esquema, contar(t, pool, esquema, kind, "", desde))
}

// colgado inserta un trabajo en running desde hace 2 h (más que RescueStuckJobsAfter, 1 h), con
// intentos de sobra: el rescatador debe dejarlo retryable.
func colgado(t *testing.T, pool *pgxpool.Pool, esquema, kind, cola string) int64 {
	t.Helper()
	var id int64
	if err := pool.QueryRow(context.Background(), `INSERT INTO `+tabla(esquema, "river_job")+`
		(args, kind, max_attempts, queue, state, attempt, attempted_at, attempted_by, scheduled_at)
		VALUES ('{"n": 1}', $1, 5, $2, 'running', 1, now() - interval '2 hours', '{muerto}', now() - interval '2 hours')
		RETURNING id`, kind, cola).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

// esperarRescate espera a que el rescatador toque el trabajo (deja su error) y devuelve el estado.
func esperarRescate(t *testing.T, pool *pgxpool.Pool, esquema string, id int64) string {
	t.Helper()
	limite := time.Now().Add(20 * time.Second)
	for time.Now().Before(limite) {
		var estado string
		var errores []string
		if err := pool.QueryRow(context.Background(), `SELECT state::text, coalesce(array(SELECT e->>'error' FROM unnest(errors) e), '{}')
			FROM `+tabla(esquema, "river_job")+` WHERE id = $1`, id).Scan(&estado, &errores); err != nil {
			t.Fatal(err)
		}
		if len(errores) > 0 {
			if !strings.Contains(errores[0], "Stuck job rescued") {
				t.Fatalf("el trabajo %d tiene otro error: %v", id, errores)
			}
			return estado
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatalf("el rescatador de %s no tocó el trabajo %d", esquema, id)
	return ""
}

// Cada schema tiene su líder, aunque la mensajería arranque primero, y los periódicos de los dos
// corren: el relevo del outbox (worker) y el de prueba de la mensajería.
func TestCadaSchemaTieneSuLiderYSusPeriodicos(t *testing.T) {
	pool := pruebas.Pool(t)
	limpiar(t, pool)
	desde := time.Now().Add(-time.Second)
	arrancar(t, clienteMensajeria(t, pool, migraciones.EsquemaRiverMensajeria))
	// El cliente de solo inserción de la mensajería en river (sin Queues) no entra en la elección.
	_ = insercion(t, pool, migraciones.EsquemaRiver)
	esperarLider(t, pool, migraciones.EsquemaRiverMensajeria, func(id string) bool { return id == idMensajeria })
	arrancar(t, clienteWorker(t, pool))
	esperarLider(t, pool, migraciones.EsquemaRiver, func(id string) bool { return id != idMensajeria })
	esperarTerminado(t, pool, migraciones.EsquemaRiver, integracion.ArgsRelay{}.Kind(), desde)
	esperarTerminado(t, pool, migraciones.EsquemaRiverMensajeria, argsMensajeria{}.Kind(), desde)
	if id := lider(t, pool, migraciones.EsquemaRiver); id == idMensajeria {
		t.Fatal("la mensajería no debe ser líder de river")
	}
	// Ningún periódico del worker en el schema de la mensajería, ni al revés.
	if n := contar(t, pool, migraciones.EsquemaRiverMensajeria, integracion.ArgsRelay{}.Kind(), "", desde); n != 0 {
		t.Fatalf("%d relevos en river_mensajeria", n)
	}
	if n := contar(t, pool, migraciones.EsquemaRiver, argsMensajeria{}.Kind(), "", desde); n != 0 {
		t.Fatalf("%d trabajos de la mensajería en river", n)
	}
}

// Un trabajo del worker colgado más de 1 h queda retryable, no discarded, con los dos procesos
// levantados y la mensajería arrancada primero (con un solo schema podía quedar de líder).
func TestRescatadorReintentaElTrabajoDelWorker(t *testing.T) {
	pool := pruebas.Pool(t)
	limpiar(t, pool)
	id := colgado(t, pool, migraciones.EsquemaRiver, argsWorker{}.Kind(), river.QueueDefault)
	arrancar(t, clienteMensajeria(t, pool, migraciones.EsquemaRiverMensajeria))
	esperarLider(t, pool, migraciones.EsquemaRiverMensajeria, func(id string) bool { return id == idMensajeria })
	arrancar(t, clienteWorker(t, pool))
	if estado := esperarRescate(t, pool, migraciones.EsquemaRiver, id); estado == "discarded" {
		t.Fatalf("el trabajo del worker quedó %s", estado)
	}
}

// Lo mismo para uno de la mensajería, con el worker arrancado primero.
func TestRescatadorReintentaElTrabajoDeLaMensajeria(t *testing.T) {
	pool := pruebas.Pool(t)
	limpiar(t, pool)
	id := colgado(t, pool, migraciones.EsquemaRiverMensajeria, argsMensajeria{}.Kind(), migraciones.ColaMensajeria)
	arrancar(t, clienteWorker(t, pool))
	esperarLider(t, pool, migraciones.EsquemaRiver, func(id string) bool { return id != idMensajeria })
	arrancar(t, clienteMensajeria(t, pool, migraciones.EsquemaRiverMensajeria))
	if estado := esperarRescate(t, pool, migraciones.EsquemaRiverMensajeria, id); estado == "discarded" {
		t.Fatalf("el trabajo de la mensajería quedó %s", estado)
	}
}

// El defecto que corrige la separación: con la mensajería de líder en el mismo schema que el worker,
// su rescatador descarta el trabajo colgado del worker porque no conoce su tipo.
func TestConUnSoloSchemaElRescatadorDescarta(t *testing.T) {
	pool := pruebas.Pool(t)
	limpiar(t, pool)
	id := colgado(t, pool, migraciones.EsquemaRiver, argsWorker{}.Kind(), river.QueueDefault)
	arrancar(t, clienteMensajeria(t, pool, migraciones.EsquemaRiver))
	esperarLider(t, pool, migraciones.EsquemaRiver, func(id string) bool { return id == idMensajeria })
	if estado := esperarRescate(t, pool, migraciones.EsquemaRiver, id); estado != "discarded" {
		t.Fatalf("la prueba ya no muestra el defecto: el trabajo quedó %s", estado)
	}
}

// La mensajería encola en la transacción del caso de uso un job del worker (river) y uno suyo
// (river_mensajeria): los dos se ven solo con el COMMIT y ninguno con el ROLLBACK.
func TestEncolarDesdeLaMensajeriaEnLaTransaccion(t *testing.T) {
	pool := pruebas.Pool(t)
	limpiar(t, pool)
	ctx := context.Background()
	propio := clienteMensajeria(t, pool, migraciones.EsquemaRiverMensajeria)
	encolar := integracion.EncolarPorCola(insercion(t, pool, migraciones.EsquemaRiver),
		map[string]*river.Client[pgx.Tx]{migraciones.ColaMensajeria: propio})
	desde := time.Now().Add(-time.Second)

	enTx := func(confirmar bool, n int) {
		tx, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = tx.Rollback(ctx) }()
		if _, err := tx.Exec(ctx, `SELECT 1`); err != nil {
			t.Fatal(err)
		}
		if err := encolar(ctx, tx, argsWorker{N: n}); err != nil {
			t.Fatal(err)
		}
		if err := encolar(ctx, tx, argsMensajeria{N: n}); err != nil {
			t.Fatal(err)
		}
		// Fuera de la transacción todavía no están.
		if contar(t, pool, migraciones.EsquemaRiver, argsWorker{}.Kind(), "", desde) != 0 {
			t.Fatal("el job del worker se ve antes del COMMIT")
		}
		if confirmar {
			if err := tx.Commit(ctx); err != nil {
				t.Fatal(err)
			}
		}
	}
	enTx(false, 1)
	if contar(t, pool, migraciones.EsquemaRiver, argsWorker{}.Kind(), "", desde) != 0 ||
		contar(t, pool, migraciones.EsquemaRiverMensajeria, argsMensajeria{}.Kind(), "", desde) != 0 {
		t.Fatal("quedaron jobs tras el ROLLBACK")
	}
	enTx(true, 2)
	if contar(t, pool, migraciones.EsquemaRiver, argsWorker{}.Kind(), "available", desde) != 1 {
		t.Fatal("el job del worker no quedó en river")
	}
	if contar(t, pool, migraciones.EsquemaRiverMensajeria, argsMensajeria{}.Kind(), "available", desde) != 1 {
		t.Fatal("el job de la mensajería no quedó en river_mensajeria")
	}
	if contar(t, pool, migraciones.EsquemaRiver, argsMensajeria{}.Kind(), "", desde) != 0 ||
		contar(t, pool, migraciones.EsquemaRiverMensajeria, argsWorker{}.Kind(), "", desde) != 0 {
		t.Fatal("un job quedó en el schema equivocado")
	}
}
