package migraciones

import (
	"context"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
)

// urlPrueba: la misma regla que internal/nucleo/pruebas (que no se puede importar desde aquí).
func urlPrueba(t *testing.T) *url.URL {
	t.Helper()
	crudo := os.Getenv("IRIS_DB_URL")
	if crudo == "" {
		crudo = "postgres://iris:iris@localhost:5432/iris_test_i1?sslmode=disable"
	}
	u, err := url.Parse(crudo)
	if err != nil {
		t.Fatal(err)
	}
	return u
}

// Una base que quedó en la última migración de 0.36.0 (20261121083347) sin
// 20261121065851_mensajeria_plantillas_whatsapp, que salió en 0.37.0 con una marca anterior:
// Migrar debe aplicarla y seguir con las demás, en lugar de fallar con «missing (out-of-order)».
func TestMigrarAplicaLaMigracionFueraDeOrden(t *testing.T) {
	ctx, cancelar := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancelar()
	base := urlPrueba(t)
	admin, err := pgx.Connect(ctx, base.String())
	if err != nil {
		t.Fatalf("sin Postgres de pruebas: %v", err)
	}
	defer func() { _ = admin.Close(context.Background()) }()

	nombre := fmt.Sprintf("iris_test_migra_orden_%d", os.Getpid())
	ident := pgx.Identifier{nombre}.Sanitize()
	_, _ = admin.Exec(ctx, "DROP DATABASE IF EXISTS "+ident)
	if _, err := admin.Exec(ctx, "CREATE DATABASE "+ident); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = admin.Exec(context.Background(), "DROP DATABASE IF EXISTS "+ident+" WITH (FORCE)") })

	u := *base
	u.Path = "/" + nombre
	pool, err := pgxpool.New(ctx, u.String())
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	// Las migraciones de 0.36.0: hasta 20261121083347, sin la de plantillas.
	viejas := fstest.MapFS{}
	entradas, err := fs.ReadDir(archivos, ".")
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entradas {
		n := e.Name()
		if !strings.HasSuffix(n, ".sql") || n > "20261121083347_~" || strings.HasPrefix(n, "20261121065851_") {
			continue
		}
		b, err := fs.ReadFile(archivos, n)
		if err != nil {
			t.Fatal(err)
		}
		viejas[n] = &fstest.MapFile{Data: b}
	}
	db := stdlib.OpenDBFromPool(pool)
	defer func() { _ = db.Close() }()
	p036, err := goose.NewProvider(goose.DialectPostgres, db, viejas)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := p036.Up(ctx); err != nil {
		t.Fatalf("migraciones de 0.36.0: %v", err)
	}

	if err := Migrar(ctx, pool, nil); err != nil {
		t.Fatalf("Migrar desde 0.36.0: %v", err)
	}
	var existe bool
	if err := pool.QueryRow(ctx, `SELECT to_regclass('mensajeria.plantillas_whatsapp') IS NOT NULL`).Scan(&existe); err != nil || !existe {
		t.Fatalf("mensajeria.plantillas_whatsapp no existe (err %v)", err)
	}
	// Todas las migraciones embebidas quedan aplicadas.
	var aplicadas, total int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM goose_db_version WHERE version_id > 0 AND is_applied`).Scan(&aplicadas); err != nil {
		t.Fatal(err)
	}
	for _, e := range entradas {
		if strings.HasSuffix(e.Name(), ".sql") {
			total++
		}
	}
	if aplicadas != total {
		t.Fatalf("aplicadas %d de %d migraciones", aplicadas, total)
	}
}

func TestRevisarFueraDeOrden(t *testing.T) {
	casos := []struct {
		nombre                string
		aplicadas, pendientes []int64
		hay, falla            bool
	}{
		{"base nueva", nil, []int64{20261121065851, 20261121083347}, false, false},
		{"al día, solo nuevas", []int64{20261121083347}, []int64{20261129150523}, false, false},
		{"la permitida falta", []int64{20261121083347}, []int64{20261121065851, 20261129150523}, true, false},
		{"otra fuera de orden", []int64{20261121083347}, []int64{20261121070000}, false, true},
		{"permitida y otra", []int64{20261121083347}, []int64{20261121065851, 20261121070000}, false, true},
	}
	for _, c := range casos {
		hay, err := revisarFueraDeOrden(c.aplicadas, c.pendientes)
		if (err != nil) != c.falla || (err == nil && hay != c.hay) {
			t.Errorf("%s: hay=%v err=%v; esperaba hay=%v falla=%v", c.nombre, hay, err, c.hay, c.falla)
		}
	}
}
