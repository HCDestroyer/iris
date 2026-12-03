package main

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"os"
	"testing"

	"github.com/riverqueue/river"

	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
	"github.com/HCDestroyer/iris/apps/api/migraciones"
)

// El cliente de River real de cmd/mensajeria contra Postgres (IRIS_DB=iris_test_cmd_mensajeria para
// una base propia).

func TestMain(m *testing.M) { os.Exit(pruebas.Correr(m)) }

type argsSinWorker struct{}

func (argsSinWorker) Kind() string { return "prueba.sin_worker" }

func (argsSinWorker) InsertOpts() river.InsertOpts { return river.InsertOpts{Queue: mensajeria.Cola} }

// Cada periódico real de la mensajería tiene su worker registrado en el cliente (sin
// SkipUnknownJobCheck, insertar un tipo sin worker falla), va a la cola mensajeria y queda en el
// schema river_mensajeria, nunca en river.
func TestClienteRiverPeriodicosConWorkerYSchema(t *testing.T) {
	pool := pruebas.Pool(t)
	ctx := context.Background()
	if err := migraciones.RevisarColaMensajeria(mensajeria.Cola); err != nil {
		t.Fatal(err)
	}
	cliente, err := clienteRiver(pool, mensajeria.Nuevo(mensajeria.Config{}), slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	ps := mensajeria.Periodicos()
	if len(ps) == 0 || len(mensajeria.TrabajosPeriodicos()) != len(ps) {
		t.Fatalf("periódicos: %d en la lista, %d trabajos", len(ps), len(mensajeria.TrabajosPeriodicos()))
	}
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	for _, p := range ps {
		kind := p.Args.Kind()
		if p.Cada <= 0 {
			t.Fatalf("%s: intervalo %s", kind, p.Cada)
		}
		a, ok := p.Args.(river.JobArgsWithInsertOpts)
		if !ok || a.InsertOpts().Queue != mensajeria.Cola {
			t.Fatalf("%s no va a la cola %s", kind, mensajeria.Cola)
		}
		if _, err := cliente.InsertTx(ctx, tx, p.Args, nil); err != nil {
			t.Fatalf("%s: el cliente no lo inserta (¿sin worker?): %v", kind, err)
		}
		var propio, ajeno int
		if err := tx.QueryRow(ctx, `SELECT (SELECT count(*) FROM river_mensajeria.river_job WHERE kind = $1 AND queue = $2),
			(SELECT count(*) FROM river.river_job WHERE kind = $1)`, kind, mensajeria.Cola).Scan(&propio, &ajeno); err != nil {
			t.Fatal(err)
		}
		if propio != 1 || ajeno != 0 {
			t.Fatalf("%s: %d en river_mensajeria y %d en river", kind, propio, ajeno)
		}
	}
	// El chequeo de tipos está activo: uno sin worker no entra.
	var desconocido *river.UnknownJobKindError
	if _, err := cliente.InsertTx(ctx, tx, argsSinWorker{}, nil); !errors.As(err, &desconocido) {
		t.Fatalf("un tipo sin worker: %v", err)
	}
}
