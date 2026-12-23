package main

import (
	"context"
	"flag"
	"fmt"
	"io"
	"time"

	"github.com/HCDestroyer/iris/apps/api/internal/demo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/config"
	modo "github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad"
)

const usoDemo = "uso: iris demo [--semilla 20261203] [--hoy AAAA-MM-DD] [--minimo 1000]"

// sembrarDemo: `iris demo` (docs/runbooks/demo.md). Se niega sin IRIS_DEMO=1 antes de tocar la base.
func sembrarDemo(ctx context.Context, cfg config.Config, args []string, salida io.Writer) error {
	fs := flag.NewFlagSet("demo", flag.ContinueOnError)
	semilla := fs.Uint64("semilla", 20261203, "semilla: misma semilla y misma fecha, mismo demo")
	hoy := fs.String("hoy", "", "fecha de referencia AAAA-MM-DD en America/Guatemala (vacía = hoy)")
	minimo := fs.Int("minimo", demo.MinimoClientes, "mínimo de clientes sincronizados de Argos")
	if err := fs.Parse(args); err != nil {
		return fmt.Errorf("%w\n%s", err, usoDemo)
	}
	if fs.NArg() > 0 {
		return fmt.Errorf("argumento de más %q\n%s", fs.Arg(0), usoDemo)
	}
	if !modo.Activo() {
		return demo.ErrSinBandera
	}
	op := demo.Opciones{Semilla: *semilla, Minimo: *minimo, Salida: salida}
	if *hoy != "" {
		t, err := time.Parse(time.DateOnly, *hoy)
		if err != nil {
			return fmt.Errorf("--hoy: usa AAAA-MM-DD: %w", err)
		}
		op.Hoy = t
	}
	pool, err := conectar(ctx, cfg)
	if err != nil {
		return err
	}
	defer pool.Close()
	if err := identidad.SincronizarCatalogo(ctx, pool); err != nil {
		return err
	}
	id, err := modulo(cfg)
	if err != nil {
		return err
	}
	_, err = demo.Correr(ctx, demo.Dependencias{Pool: pool, Identidad: id}, op)
	return err
}
