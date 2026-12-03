package migraciones_test

import (
	"context"
	"io"
	"log/slog"
	"os"
	"testing"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
	"github.com/HCDestroyer/iris/apps/api/migraciones"
)

// MoverColaMensajeria contra Postgres (IRIS_DB=iris_test_migraciones para una base propia): los
// trabajos de la cola mensajeria que quedaron en river pasan a river_mensajeria sin perderse, y
// correrlo otra vez no cambia nada.

func TestMain(m *testing.M) { os.Exit(pruebas.Correr(m)) }

func TestMoverColaMensajeria(t *testing.T) {
	pool := pruebas.Pool(t)
	ctx := context.Background()
	silencio := slog.New(slog.NewTextHandler(io.Discard, nil))
	for _, sql := range []string{`DELETE FROM river.river_job`, `DELETE FROM river_mensajeria.river_job`} {
		if _, err := pool.Exec(ctx, sql); err != nil {
			t.Fatal(err)
		}
	}
	// En river: lo que debe moverse, lo que no y un duplicado por clave única de uno que ya está en
	// river_mensajeria.
	if _, err := pool.Exec(ctx, `
		INSERT INTO river.river_job (args, kind, max_attempts, queue, state, attempt, attempted_at, scheduled_at, finalized_at, unique_key, unique_states, priority)
		VALUES
			('{"n": 1}', 'mensajeria.enviar', 8, 'mensajeria', 'available', 0, NULL, now(), NULL, NULL, NULL, 1),
			('{"n": 2}', 'mensajeria.enviar', 8, 'mensajeria', 'scheduled', 0, NULL, now() + interval '1 hour', NULL, NULL, NULL, 2),
			('{"n": 3}', 'mensajeria.enviar', 8, 'mensajeria', 'retryable', 2, now() - interval '1 minute', now() + interval '1 minute', NULL, NULL, NULL, 1),
			('{"n": 4}', 'mensajeria.enviar', 8, 'mensajeria', 'running', 1, now() - interval '2 hours', now() - interval '2 hours', NULL, NULL, NULL, 1),
			('{"n": 5}', 'mensajeria.enviar', 8, 'mensajeria', 'running', 1, now() - interval '1 minute', now() - interval '1 minute', NULL, NULL, NULL, 1),
			('{"n": 6}', 'mensajeria.enviar', 1, 'mensajeria', 'running', 1, now() - interval '2 hours', now() - interval '2 hours', NULL, NULL, NULL, 1),
			('{"n": 7}', 'mensajeria.enviar', 8, 'mensajeria', 'completed', 1, now() - interval '1 minute', now() - interval '1 minute', now(), NULL, NULL, 1),
			('{"n": 8}', 'soporte.revisar_sla', 8, 'default', 'available', 0, NULL, now(), NULL, NULL, NULL, 1),
			('{"n": 9}', 'mensajeria.mantenimiento', 3, 'mensajeria', 'available', 0, NULL, now(), NULL, 'clave-9', B'11110111', 1)`); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO river_mensajeria.river_job (args, kind, max_attempts, queue, state, scheduled_at, unique_key, unique_states)
		VALUES ('{"n": 90}', 'mensajeria.mantenimiento', 3, 'mensajeria', 'available', now(), 'clave-9', B'11110111')`); err != nil {
		t.Fatal(err)
	}

	n, err := migraciones.MoverColaMensajeria(ctx, pool, silencio)
	if err != nil {
		t.Fatal(err)
	}
	if n != 4 {
		t.Fatalf("movidos = %d; se esperaban 4 (available, scheduled, retryable y el running colgado)", n)
	}
	// Quedan en river: el running reciente, el running sin intentos, el terminado y el del worker.
	var quedan []int
	filas, err := pool.Query(ctx, `SELECT (args->>'n')::int FROM river.river_job ORDER BY 1`)
	if err != nil {
		t.Fatal(err)
	}
	for filas.Next() {
		var v int
		if err := filas.Scan(&v); err != nil {
			t.Fatal(err)
		}
		quedan = append(quedan, v)
	}
	if filas.Err() != nil {
		t.Fatal(filas.Err())
	}
	if len(quedan) != 4 || quedan[0] != 5 || quedan[1] != 6 || quedan[2] != 7 || quedan[3] != 8 {
		t.Fatalf("en river quedan %v; se esperaban [5 6 7 8]", quedan)
	}
	// En river_mensajeria, con su estado, sus intentos y su fecha; el colgado, retryable con su error.
	type fila struct {
		estado    string
		intento   int
		prioridad int
		errores   int
		futuro    bool
	}
	esperado := map[int]fila{
		1:  {"available", 0, 1, 0, false},
		2:  {"scheduled", 0, 2, 0, true},
		3:  {"retryable", 2, 1, 0, true},
		4:  {"retryable", 1, 1, 1, false},
		90: {"available", 0, 1, 0, false},
	}
	filas, err = pool.Query(ctx, `SELECT (args->>'n')::int, state::text, attempt, priority, coalesce(array_length(errors, 1), 0),
		scheduled_at > now() FROM river_mensajeria.river_job`)
	if err != nil {
		t.Fatal(err)
	}
	vistos := 0
	for filas.Next() {
		var k int
		var f fila
		if err := filas.Scan(&k, &f.estado, &f.intento, &f.prioridad, &f.errores, &f.futuro); err != nil {
			t.Fatal(err)
		}
		if e, ok := esperado[k]; !ok || e != f {
			t.Fatalf("trabajo %d en river_mensajeria: %+v; se esperaba %+v", k, f, esperado[k])
		}
		vistos++
	}
	if filas.Err() != nil {
		t.Fatal(filas.Err())
	}
	if vistos != len(esperado) {
		t.Fatalf("river_mensajeria tiene %d trabajos; se esperaban %d", vistos, len(esperado))
	}

	// Idempotente: la segunda corrida no mueve nada.
	if n, err := migraciones.MoverColaMensajeria(ctx, pool, silencio); err != nil || n != 0 {
		t.Fatalf("segunda corrida: %d, %v", n, err)
	}
}
