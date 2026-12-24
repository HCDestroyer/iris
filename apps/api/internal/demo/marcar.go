package demo

import (
	"context"
	"errors"
	"fmt"
	"io"

	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
	modo "github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
)

// EntradaMarcarEmpresa: `iris empresa demo --empresa N --confirmar "<nombre>" [--quitar]`.
type EntradaMarcarEmpresa struct {
	EmpresaID int64  `json:"empresa_id"`
	Confirmar string `json:"confirmar"`
	Quitar    bool   `json:"quitar"`
}

// ResultadoMarcarEmpresa: cómo quedó.
type ResultadoMarcarEmpresa struct {
	EmpresaID int64   `json:"empresa_id"`
	Nombre    string  `json:"nombre"`
	Demo      bool    `json:"demo"`
	Origen    *string `json:"origen"`
	Cambio    bool    `json:"cambio"`
}

// marcarEmpresa (empresas.marcar_demo) marca o desmarca una empresa de prueba. Solo desde la consola
// (el comando de un administrador del servidor), exige el nombre exacto y no desmarca lo que marcó
// Argos. Auditado y con empresa.actualizada (campos [demo]).
var marcarEmpresa = auditoria.Nuevo(auditoria.Caso[EntradaMarcarEmpresa, ResultadoMarcarEmpresa]{
	Accion: "empresas.marcar_demo", Acceso: auditoria.Autenticado, SinEmpresa: true,
	Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaMarcarEmpresa) (ResultadoMarcarEmpresa, error) {
		if contexto.ActorDe(ctx).Tipo != contexto.ActorSistema || contexto.CanalDe(ctx) != contexto.CanalConsola {
			return ResultadoMarcarEmpresa{}, nucleo.Prohibido("Solo un administrador del servidor marca una empresa de prueba (iris empresa demo)")
		}
		r := ResultadoMarcarEmpresa{EmpresaID: in.EmpresaID}
		var demo bool
		err := t.QueryRow(ctx, `SELECT nombre, demo, demo_origen FROM nucleo.empresas WHERE id = $1 FOR UPDATE`, in.EmpresaID).Scan(&r.Nombre, &demo, &r.Origen)
		if errors.Is(err, pgx.ErrNoRows) {
			return r, nucleo.NoEncontrado("empresa")
		}
		if err != nil {
			return r, err
		}
		if in.Confirmar != r.Nombre {
			return r, nucleo.ReglaNegocio("confirmacion_incorrecta", fmt.Sprintf("Escribe el nombre exacto de la empresa %d para confirmar", in.EmpresaID))
		}
		t.FijarEntidad("empresa", in.EmpresaID)
		t.FijarEmpresa(in.EmpresaID)
		switch {
		case in.Quitar && demo && r.Origen != nil && *r.Origen == "argos":
			return r, nucleo.ReglaNegocio("demo_de_argos", "Argos marcó esta empresa como de prueba: no se puede desmarcar en Iris")
		case in.Quitar && demo:
			if _, err := t.Exec(ctx, `UPDATE nucleo.empresas SET demo = false, demo_origen = NULL, demo_marcada_en = now(),
				demo_marcada_por = NULL, version = version + 1, updated_at = now() WHERE id = $1`, in.EmpresaID); err != nil {
				return r, err
			}
			r.Demo, r.Origen, r.Cambio = false, nil, true
		case !in.Quitar && !demo:
			if _, err := t.Exec(ctx, `UPDATE nucleo.empresas SET demo = true, demo_origen = 'admin', demo_marcada_en = now(),
				version = version + 1, updated_at = now() WHERE id = $1`, in.EmpresaID); err != nil {
				return r, err
			}
			origen := "admin"
			r.Demo, r.Origen, r.Cambio = true, &origen, true
		default:
			r.Demo = demo
		}
		if r.Cambio {
			t.Anotar(map[string]any{"demo": r.Demo})
			if err := t.EmitirEnEmpresa("empresa.actualizada", &in.EmpresaID, map[string]any{"empresa_id": in.EmpresaID, "campos": []string{"demo"}}); err != nil {
				return r, err
			}
			t.AlConfirmar(func(context.Context) { modo.Invalidar() })
		}
		return r, nil
	},
})

// MarcarEmpresa corre empresas.marcar_demo desde la consola e imprime el resultado.
func MarcarEmpresa(ctx context.Context, d Dependencias, in EntradaMarcarEmpresa, salida io.Writer) (ResultadoMarcarEmpresa, error) {
	s := &Sembrador{d: d}
	r, err := marcarEmpresa.Ejecutar(s.contextoSistema(ctx), in)
	if err != nil || salida == nil {
		return r, err
	}
	switch {
	case !r.Cambio:
		_, _ = fmt.Fprintf(salida, "La empresa %d (%s) ya estaba así (demo: %v).\n", r.EmpresaID, r.Nombre, r.Demo)
	case r.Demo:
		_, _ = fmt.Fprintf(salida, "La empresa %d (%s) quedó marcada como empresa de prueba: ningún mensaje, correo, push ni llamada sale, ni escrituras a equipos.\n", r.EmpresaID, r.Nombre)
	default:
		_, _ = fmt.Fprintf(salida, "La empresa %d (%s) dejó de ser empresa de prueba.\n", r.EmpresaID, r.Nombre)
	}
	return r, nil
}
