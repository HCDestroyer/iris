package migraciones

import (
	"context"
	"fmt"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
)

// Personalidad y trato del asistente (§17.12, revisión de seguridad de #326): el Down de
// 20261203075331_mensajeria_asistente_trato deja las CHECK validadas, como estaban, y el Up vuelve a
// aplicar sin error.
func TestAsistenteTratoDownDejaLasCheckValidadas(t *testing.T) {
	ctx, cancelar := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancelar()
	base := urlPrueba(t)
	admin, err := pgx.Connect(ctx, base.String())
	if err != nil {
		t.Fatalf("sin Postgres de pruebas: %v", err)
	}
	defer func() { _ = admin.Close(context.Background()) }()

	nombre := fmt.Sprintf("iris_test_migra_trato_%d", os.Getpid())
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
	if err := Migrar(ctx, pool, nil); err != nil {
		t.Fatal(err)
	}
	db := stdlib.OpenDBFromPool(pool)
	defer func() { _ = db.Close() }()
	p, err := goose.NewProvider(goose.DialectPostgres, db, archivos, goose.WithAllowOutofOrder(true))
	if err != nil {
		t.Fatal(err)
	}
	const version = 20261203075331
	if _, err := p.DownTo(ctx, version-1); err != nil {
		t.Fatalf("Down: %v", err)
	}
	filas, err := pool.Query(ctx, `SELECT conname, convalidated FROM pg_constraint
		WHERE conname IN ('conversaciones_asistente_motivo_paso_check', 'conversaciones_asistente_pausa_motivo_ck', 'avisos_tipo_check')`)
	if err != nil {
		t.Fatal(err)
	}
	vistas := 0
	for filas.Next() {
		var n string
		var validada bool
		if err := filas.Scan(&n, &validada); err != nil {
			t.Fatal(err)
		}
		vistas++
		if !validada {
			t.Errorf("%s quedó sin validar tras el Down", n)
		}
	}
	filas.Close()
	if vistas != 3 {
		t.Fatalf("restricciones tras el Down: %d", vistas)
	}
	if _, err := p.Up(ctx); err != nil {
		t.Fatalf("Up de nuevo: %v", err)
	}
}
