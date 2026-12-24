package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/HCDestroyer/iris/apps/api/internal/demo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/config"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad"
	"github.com/HCDestroyer/iris/apps/api/internal/soporte"
)

const (
	usoDemo        = "uso: iris demo --empresa <id de Argos> [--semilla 20261203] [--hoy AAAA-MM-DD] [--minimo 1000] [--reiniciar]"
	usoEmpresaDemo = `uso: iris empresa demo --empresa <id de Argos> --confirmar "<nombre exacto>" [--quitar [--forzar --motivo "<por qué>"]]`
)

// dependenciasDemo arma lo que usa el demo como lo arma el servidor (mismas claves de encuestas y de
// cifrado), sin conectores ni colas: el demo solo escribe en la base de Iris (la mensajería, sin red
// hacia Meta: demo.ModuloMensajeria).
func dependenciasDemo(ctx context.Context, cfg config.Config) (demo.Dependencias, *pgxpool.Pool, error) {
	pool, err := conectar(ctx, cfg)
	if err != nil {
		return demo.Dependencias{}, nil, err
	}
	if err := identidad.SincronizarCatalogo(ctx, pool); err != nil {
		pool.Close()
		return demo.Dependencias{}, nil, err
	}
	id, err := modulo(cfg)
	if err != nil {
		pool.Close()
		return demo.Dependencias{}, nil, err
	}
	clavesEnc, err := soporte.ClavesEncuestas(cfg.ClaveCifrado, cfg.ClaveCifradoAnterior)
	if err != nil {
		pool.Close()
		return demo.Dependencias{}, nil, err
	}
	// Las credenciales del número demo se guardan cifradas, como las de cualquier número.
	cif, err := nucleo.NuevoCifrador(cfg.ClaveCifrado, cfg.ClaveCifradoAnterior)
	if err != nil {
		pool.Close()
		return demo.Dependencias{}, nil, err
	}
	return demo.Dependencias{Pool: pool, Identidad: id,
		Soporte: func(reloj func() time.Time) *soporte.Modulo {
			return soporte.Nuevo(soporte.Config{Reloj: reloj, Portal: demo.TopesPortal,
				Encuestas: soporte.ConfigEncuestas{Claves: clavesEnc, BaseURL: cfg.BaseURL}})
		},
		Campo:      demo.ModulosCampo,
		Comercial:  demo.ModuloComercial(pool),
		Mensajeria: demo.ModuloMensajeria(cif),
	}, pool, nil
}

// sembrarDemo: `iris demo --empresa N` (docs/runbooks/demo.md). Solo en una empresa marcada demo;
// nunca toca otra.
func sembrarDemo(ctx context.Context, cfg config.Config, args []string, salida io.Writer) error {
	fs := flag.NewFlagSet("demo", flag.ContinueOnError)
	empresa := fs.Int64("empresa", 0, "empresa de prueba (id de Argos)")
	semilla := fs.Int64("semilla", 20261203, "semilla: misma semilla y misma fecha, mismo demo")
	hoy := fs.String("hoy", "", "fecha de referencia AAAA-MM-DD en America/Guatemala (vacía = hoy)")
	minimo := fs.Int("minimo", demo.MinimoClientes, "mínimo de clientes sincronizados de Argos en la empresa")
	reiniciar := fs.Bool("reiniciar", false, "borra solo lo del demo de esa empresa; con --semilla, vuelve a sembrar")
	if err := fs.Parse(args); err != nil {
		return fmt.Errorf("%w\n%s", err, usoDemo)
	}
	if fs.NArg() > 0 || *empresa <= 0 {
		return errors.New(usoDemo)
	}
	op := demo.Opciones{Empresa: *empresa, Semilla: *semilla, Minimo: *minimo, Salida: salida}
	if *hoy != "" {
		t, err := time.Parse(time.DateOnly, *hoy)
		if err != nil {
			return fmt.Errorf("--hoy: usa AAAA-MM-DD: %w", err)
		}
		op.Hoy = t
	}
	dep, pool, err := dependenciasDemo(ctx, cfg)
	if err != nil {
		return err
	}
	defer pool.Close()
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

// marcarEmpresaDemo: `iris empresa demo --empresa N --confirmar "<nombre>" [--quitar [--forzar --motivo "…"]]`.
func marcarEmpresaDemo(ctx context.Context, cfg config.Config, args []string, salida io.Writer) error {
	fs := flag.NewFlagSet("empresa demo", flag.ContinueOnError)
	empresa := fs.Int64("empresa", 0, "empresa (id de Argos)")
	confirmar := fs.String("confirmar", "", "nombre exacto de la empresa, para confirmar")
	quitar := fs.Bool("quitar", false, "quita la marca (la que puso Argos solo con --forzar) y desactiva los usuarios de demo de la empresa")
	forzar := fs.Bool("forzar", false, "con --quitar: quita también la marca que puso Argos (exige --motivo)")
	motivo := fs.String("motivo", "", "con --forzar: por qué se quita la marca de Argos (queda en la auditoría)")
	if err := fs.Parse(args); err != nil {
		return fmt.Errorf("%w\n%s", err, usoEmpresaDemo)
	}
	if fs.NArg() > 0 || *empresa <= 0 || *confirmar == "" {
		return errors.New(usoEmpresaDemo)
	}
	dep, pool, err := dependenciasDemo(ctx, cfg)
	if err != nil {
		return err
	}
	defer pool.Close()
	_, err = demo.MarcarEmpresa(ctx, dep, demo.EntradaMarcarEmpresa{EmpresaID: *empresa, Confirmar: *confirmar, Quitar: *quitar, Forzar: *forzar, Motivo: *motivo}, salida)
	return err
}
