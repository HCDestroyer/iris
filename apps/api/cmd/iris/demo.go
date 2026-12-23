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
	"github.com/HCDestroyer/iris/apps/api/internal/soporte"
)

const usoDemo = "uso: iris demo [--semilla 20261203] [--hoy AAAA-MM-DD] [--minimo 1000] [--reiniciar]"

// sembrarDemo: `iris demo` (docs/runbooks/demo.md). Se niega sin IRIS_DEMO=1 antes de tocar la base.
func sembrarDemo(ctx context.Context, cfg config.Config, args []string, salida io.Writer) error {
	fs := flag.NewFlagSet("demo", flag.ContinueOnError)
	semilla := fs.Int64("semilla", 20261203, "semilla: misma semilla y misma fecha, mismo demo")
	hoy := fs.String("hoy", "", "fecha de referencia AAAA-MM-DD en America/Guatemala (vacía = hoy)")
	minimo := fs.Int("minimo", demo.MinimoClientes, "mínimo de clientes sincronizados de Argos")
	reiniciar := fs.Bool("reiniciar", false, "borra solo lo del demo; con --semilla, vuelve a sembrar")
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
	// Encuestas: mismas claves y URL que el servidor, para que el panel pueda volver a mostrar sus
	// enlaces. Sin conectores ni colas: el demo solo escribe en la base de Iris.
	clavesEnc, err := soporte.ClavesEncuestas(cfg.ClaveCifrado, cfg.ClaveCifradoAnterior)
	if err != nil {
		return err
	}
	dep := demo.Dependencias{Pool: pool, Identidad: id,
		Soporte: func(reloj func() time.Time) *soporte.Modulo {
			return soporte.Nuevo(soporte.Config{Reloj: reloj, Portal: demo.TopesPortal,
				Encuestas: soporte.ConfigEncuestas{Claves: clavesEnc, BaseURL: cfg.BaseURL}})
		},
	}
	if *reiniciar {
		if _, err := demo.Reiniciar(ctx, dep, op); err != nil {
			return err
		}
		conSemilla := false
		fs.Visit(func(f *flag.Flag) { conSemilla = conSemilla || f.Name == "semilla" })
		if !conSemilla {
			return nil
		}
	}
	_, err = demo.Correr(ctx, dep, op)
	return err
}
