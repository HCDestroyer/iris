// Package migraciones lleva las migraciones goose (SQL embebido) y prepara el esquema de River.
//
// Crear una migración: `goose -dir migraciones create <nombre> sql` (marca de tiempo real).
// Aplicarlas: `go run ./cmd/iris migrar` (o `make migrar`).
package migraciones

import (
	"context"
	"embed"
	"fmt"
	"log/slog"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
	"github.com/pressly/goose/v3/lock"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"
	"github.com/riverqueue/river/rivermigrate"
)

//go:embed *.sql
var archivos embed.FS

// EsquemaRiver es el schema de River del worker (cmd/worker): sus colas default, integracion y relay,
// sus periódicos y su líder. La API y la mensajería solo insertan en él.
const EsquemaRiver = "river"

// EsquemaRiverMensajeria es el schema de River de la mensajería (cmd/mensajeria): su cola
// ColaMensajeria, sus periódicos y su propio líder. River elige un líder por schema entre los
// clientes que trabajan colas, y solo el líder rescata los trabajos colgados y descarta los de tipos
// que no conoce; con un schema por proceso, cada líder conoce todos los tipos de su schema. El worker
// y la API solo insertan en él.
const EsquemaRiverMensajeria = "river_mensajeria"

// ColaMensajeria es la cola de la mensajería (mensajeria.Cola), la única de EsquemaRiverMensajeria.
const ColaMensajeria = "mensajeria"

// Migrar aplica las migraciones goose pendientes, luego las de River (en los schemas river y
// river_mensajeria) y por último mueve a river_mensajeria los trabajos de la cola mensajeria que
// quedaron en river (MoverColaMensajeria).
// Usa advisory locks: dos procesos no migran a la vez.
func Migrar(ctx context.Context, pool *pgxpool.Pool, log *slog.Logger) error {
	if log == nil {
		log = slog.Default()
	}
	db := stdlib.OpenDBFromPool(pool)
	defer func() { _ = db.Close() }()

	candado, err := lock.NewPostgresSessionLocker()
	if err != nil {
		return err
	}
	// Una migración con marca anterior a la última aplicada solo se aplica fuera de orden si está
	// en fueraDeOrdenPermitidas; cualquier otra detiene la actualización (como siempre en goose).
	revisor, err := goose.NewProvider(goose.DialectPostgres, db, archivos, goose.WithSessionLocker(candado))
	if err != nil {
		return fmt.Errorf("goose: %w", err)
	}
	estados, err := revisor.Status(ctx)
	if err != nil {
		return fmt.Errorf("goose status: %w", err)
	}
	var aplicadas, pendientes []int64
	for _, e := range estados {
		if e.State == goose.StateApplied {
			aplicadas = append(aplicadas, e.Source.Version)
		} else {
			pendientes = append(pendientes, e.Source.Version)
		}
	}
	fueraDeOrden, err := revisarFueraDeOrden(aplicadas, pendientes)
	if err != nil {
		return err
	}
	proveedor, err := goose.NewProvider(goose.DialectPostgres, db, archivos,
		goose.WithSessionLocker(candado), goose.WithAllowOutofOrder(fueraDeOrden))
	if err != nil {
		return fmt.Errorf("goose: %w", err)
	}
	resultados, err := proveedor.Up(ctx)
	if err != nil {
		return fmt.Errorf("goose up: %w", err)
	}
	for _, r := range resultados {
		log.InfoContext(ctx, "migración aplicada", "archivo", r.Source.Path, "duracion", r.Duration)
	}

	for _, esquema := range []string{EsquemaRiver, EsquemaRiverMensajeria} {
		if err := migrarRiver(ctx, pool, esquema, log); err != nil {
			return err
		}
	}
	if _, err := MoverColaMensajeria(ctx, pool, log); err != nil {
		return fmt.Errorf("river: mover la cola mensajeria: %w", err)
	}
	return nil
}

// migrarRiver crea el schema y le aplica las migraciones de River.
func migrarRiver(ctx context.Context, pool *pgxpool.Pool, esquema string, log *slog.Logger) error {
	if _, err := pool.Exec(ctx, "CREATE SCHEMA IF NOT EXISTS "+pgx.Identifier{esquema}.Sanitize()); err != nil {
		return fmt.Errorf("river: crear schema %s: %w", esquema, err)
	}
	migrador, err := rivermigrate.New(riverpgxv5.New(pool), &rivermigrate.Config{Schema: esquema, Logger: log})
	if err != nil {
		return fmt.Errorf("river (%s): %w", esquema, err)
	}
	res, err := migrador.Migrate(ctx, rivermigrate.DirectionUp, nil)
	if err != nil {
		return fmt.Errorf("river migrate (%s): %w", esquema, err)
	}
	for _, v := range res.Versions {
		log.InfoContext(ctx, "migración de River aplicada", "schema", esquema, "version", v.Version)
	}
	return nil
}

// fueraDeOrdenPermitidas: migraciones publicadas con una marca anterior a la última de una versión
// previa. 20261121065851_mensajeria_plantillas_whatsapp salió en 0.37.0 con una marca anterior a
// la última de 0.36.0 (20261121083347): sin esta lista, toda base que venía de 0.36.0 no podía
// migrar. Solo crea tablas nuevas y no depende de las de 0.36.0. Las migraciones nuevas van
// siempre después de la última publicada (goose create); no se agregan versiones aquí sin revisar
// que el orden no cambie el resultado.
var fueraDeOrdenPermitidas = map[int64]bool{20261121065851: true}

// revisarFueraDeOrden dice si hay que aplicar migraciones fuera de orden. Falla si alguna pendiente
// es anterior a la última aplicada y no está en fueraDeOrdenPermitidas.
func revisarFueraDeOrden(aplicadas, pendientes []int64) (bool, error) {
	var maxima int64
	for _, v := range aplicadas {
		if v > maxima {
			maxima = v
		}
	}
	hay := false
	for _, v := range pendientes {
		if v >= maxima {
			continue
		}
		if !fueraDeOrdenPermitidas[v] {
			return false, fmt.Errorf("goose up: migración %d fuera de orden (anterior a la última aplicada %d) y no está permitida", v, maxima)
		}
		hay = true
	}
	return hay, nil
}
