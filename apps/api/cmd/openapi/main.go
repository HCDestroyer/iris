// Comando openapi: escribe el OpenAPI 3.1 de la API (generado por huma desde el código) en
// packages/contratos/openapi.json. No necesita base de datos.
//
//	go run ./cmd/openapi                 # desde apps/api
//	go run ./cmd/openapi -salida -       # a la salida estándar
package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"

	"github.com/danielgtaylor/huma/v2"

	"github.com/HCDestroyer/iris/apps/api/internal/campo"
	"github.com/HCDestroyer/iris/apps/api/internal/comercial"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/argos"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/horus"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/inventario"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/pendientes"
	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria"
	"github.com/HCDestroyer/iris/apps/api/internal/notificaciones"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/adjuntos"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/apariencia"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/legal"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/servidor"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/sistema"
	"github.com/HCDestroyer/iris/apps/api/internal/reportes"
	"github.com/HCDestroyer/iris/apps/api/internal/soporte"
)

// versionContrato es la versión del contrato publicada en info.version.
const versionContrato = "0.1.0"

func main() {
	salida := flag.String("salida", "../../packages/contratos/openapi.json", "archivo de salida (- = stdout)")
	flag.Parse()
	if err := escribir(*salida); err != nil {
		fmt.Fprintln(os.Stderr, "openapi:", err)
		os.Exit(1)
	}
}

func escribir(salida string) error {
	conectorArgos := argos.Nuevo(argos.Config{})
	cmp := campo.Nuevo(campo.Config{Inventario: campo.InventarioDeArgos(conectorArgos)})
	_, api := servidor.Nuevo(servidor.Deps{
		Log:       slog.New(slog.NewTextHandler(io.Discard, nil)),
		Version:   versionContrato,
		Identidad: identidad.Nuevo(identidad.Config{}),
		Modulos: []func(huma.API){
			conectorArgos.Registrar,
			horus.Nuevo(horus.Config{Argos: conectorArgos}).Registrar,
			soporte.Nuevo(soporte.Config{}).Registrar,
			adjuntos.Nuevo(adjuntos.Config{}).RegistrarRutas,
			pendientes.Nuevo(pendientes.Config{}).Registrar,
			inventario.Nuevo(inventario.Config{}).Registrar,
			cmp.Registrar,
			cmp.Agenda().Registrar,
			comercial.Nuevo(comercial.Config{}).Registrar,
			reportes.Nuevo(reportes.Config{}).Registrar,
			// Lo sirve cmd/mensajeria; la API lo reenvía (mismo origen, /api/v1/mensajeria).
			mensajeria.Nuevo(mensajeria.Config{}).Registrar,
			notificaciones.Nuevo(notificaciones.Config{}).Registrar,
			legal.Nuevo(legal.Config{}).Registrar,
			apariencia.Nuevo(apariencia.Config{}).Registrar,
			sistema.Nuevo(sistema.Config{}).Registrar,
		},
	})
	crudo, err := api.OpenAPI().MarshalJSON()
	if err != nil {
		return err
	}
	var b bytes.Buffer
	if err := json.Indent(&b, crudo, "", "  "); err != nil {
		return err
	}
	b.WriteByte('\n')
	if salida == "-" {
		_, err := os.Stdout.Write(b.Bytes())
		return err
	}
	if err := os.MkdirAll(filepath.Dir(salida), 0o750); err != nil {
		return err
	}
	return os.WriteFile(salida, b.Bytes(), 0o644) //nolint:gosec // el contrato es público
}
