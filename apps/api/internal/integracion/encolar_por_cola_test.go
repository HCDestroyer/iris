package integracion_test

import (
	"context"
	"io"
	"log/slog"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"

	"github.com/HCDestroyer/iris/apps/api/internal/integracion"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
	"github.com/HCDestroyer/iris/apps/api/migraciones"
)

type argsColaPropia struct{}

func (argsColaPropia) Kind() string { return "prueba.cola_propia" }

func (argsColaPropia) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: migraciones.ColaMensajeria}
}

type argsColaDefecto struct{}

func (argsColaDefecto) Kind() string { return "prueba.cola_defecto" }

// ClientePara nunca cae en silencio en otro schema: una cola con el cliente nil o un defecto nil son
// un error, y EncolarPorCola no inserta nada.
func TestClienteParaSinClienteEsError(t *testing.T) {
	pool := pruebas.Pool(t)
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	worker, err := integracion.NuevoClienteInsercion(pool, migraciones.EsquemaRiver, log)
	if err != nil {
		t.Fatal(err)
	}
	propio, err := integracion.NuevoClienteInsercion(pool, migraciones.EsquemaRiverMensajeria, log)
	if err != nil {
		t.Fatal(err)
	}
	type mapa = map[string]*river.Client[pgx.Tx]

	// Lo normal: cada job a su cliente.
	if c, err := integracion.ClientePara(worker, mapa{migraciones.ColaMensajeria: propio}, argsColaPropia{}); err != nil || c != propio {
		t.Fatalf("cola propia: %v, %v", c == propio, err)
	}
	if c, err := integracion.ClientePara(worker, mapa{migraciones.ColaMensajeria: propio}, argsColaDefecto{}); err != nil || c != worker {
		t.Fatalf("cola por defecto: %v, %v", c == worker, err)
	}
	// La cola tiene entrada pero su cliente es nil (p. ej. aún no armado): error, no el de river.
	if c, err := integracion.ClientePara(worker, mapa{migraciones.ColaMensajeria: nil}, argsColaPropia{}); err == nil || c != nil {
		t.Fatalf("cliente nil: se esperaba error y se eligió %v", c)
	}
	// Sin defecto: error.
	if c, err := integracion.ClientePara(nil, mapa{migraciones.ColaMensajeria: propio}, argsColaDefecto{}); err == nil || c != nil {
		t.Fatalf("defecto nil: se esperaba error y se eligió %v", c)
	}

	// EncolarPorCola devuelve el error y no inserta en ningún schema.
	ctx := context.Background()
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err := integracion.EncolarPorCola(worker, mapa{migraciones.ColaMensajeria: nil})(ctx, tx, argsColaPropia{}); err == nil {
		t.Fatal("EncolarPorCola con el cliente nil no devolvió error")
	}
	var n int
	if err := tx.QueryRow(ctx, `SELECT (SELECT count(*) FROM river.river_job WHERE kind = $1)
		+ (SELECT count(*) FROM river_mensajeria.river_job WHERE kind = $1)`, argsColaPropia{}.Kind()).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Fatalf("se insertaron %d jobs con el cliente nil", n)
	}
}
