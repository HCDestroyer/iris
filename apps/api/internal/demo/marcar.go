package demo

import (
	"context"
	"errors"
	"fmt"
	"io"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
	modo "github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad"
)

// EntradaMarcarEmpresa: `iris empresa demo --empresa N --confirmar "<nombre>" [--quitar [--forzar
// --motivo "<por qué>"]]`.
type EntradaMarcarEmpresa struct {
	EmpresaID int64  `json:"empresa_id"`
	Confirmar string `json:"confirmar"`
	Quitar    bool   `json:"quitar"`
	// Forzar: con Quitar, quita también una marca que puso Argos (es_demo). Exige Motivo. Desde
	// entonces es_demo de Argos ya no la vuelve a encender (demo_quitada_en).
	Forzar bool   `json:"forzar,omitempty"`
	Motivo string `json:"motivo,omitempty"`
}

// ResultadoMarcarEmpresa: cómo quedó.
type ResultadoMarcarEmpresa struct {
	EmpresaID int64   `json:"empresa_id"`
	Nombre    string  `json:"nombre"`
	Demo      bool    `json:"demo"`
	Origen    *string `json:"origen"`
	Cambio    bool    `json:"cambio"`
	// Forzado: se quitó una marca que puso Argos (--forzar).
	Forzado bool `json:"forzado,omitempty"`
	// UsuariosDesactivados: con --quitar, los usuarios de demo de la empresa que se desactivaron.
	UsuariosDesactivados int `json:"usuarios_desactivados,omitempty"`
}

// rolesDemo: los códigos de los roles de demo (nucleo.RolDemo de cada rol base con variante).
func rolesDemo() []string {
	r := make([]string, 0, len(nucleo.RolesConDemo))
	for _, rol := range nucleo.RolesConDemo {
		r = append(r, nucleo.RolDemo(rol))
	}
	return r
}

// desactivarUsuariosDemo desactiva los usuarios de demo activos de la empresa (los del registro del
// demo) por el caso de uso usuarios.desactivar: auditado, con sus sesiones cerradas y con
// usuario.desactivado. Idempotente: los ya inactivos no se tocan. Devuelve cuántos desactivó.
func desactivarUsuariosDemo(ctx context.Context, d Dependencias, empresa int64) (int, error) {
	if d.Identidad == nil {
		return 0, errors.New("demo: falta el módulo de identidad")
	}
	// Solo los usuarios de demo de verdad: del registro del demo, con el correo del dominio de demo y
	// sin ningún rol que no sea de demo (un usuario real que quedó en el registro no se toca).
	rows, err := d.Pool.Query(ctx, `SELECT u.id, u.version FROM demo.registro r JOIN nucleo.usuarios u ON u.id = r.entidad_id
		WHERE r.entidad = 'usuario' AND r.empresa_id = $1 AND u.activo AND lower(u.correo) LIKE '%@' || $2
		  AND NOT EXISTS (SELECT 1 FROM nucleo.usuarios_roles ur JOIN nucleo.roles ro ON ro.id = ur.rol_id
		                  WHERE ur.usuario_id = u.id AND NOT (ro.codigo = ANY($3::text[])))
		ORDER BY u.id`, empresa, DominioCorreo, rolesDemo())
	if err != nil {
		return 0, err
	}
	type usuario struct {
		ID      int64
		Version int32
	}
	usuarios, err := pgx.CollectRows(rows, pgx.RowToStructByPos[usuario])
	if err != nil {
		return 0, err
	}
	cx := nucleo.ConBD(contexto.Sistema(ctx, contexto.CanalConsola), d.Pool)
	motivo := fmt.Sprintf("La empresa %d dejó de ser empresa de prueba (iris empresa demo --quitar)", empresa)
	n := 0
	for _, u := range usuarios {
		if _, err := d.Identidad.DesactivarUsuario.Ejecutar(cx, identidad.EntradaDesactivarUsuario{ID: u.ID, Version: u.Version, Motivo: motivo}); err != nil {
			return n, fmt.Errorf("desactivar el usuario %d: %w", u.ID, err)
		}
		n++
	}
	return n, nil
}

// marcarEmpresa (empresas.marcar_demo) marca o desmarca una empresa de prueba. Solo desde la consola
// (el comando de un administrador del servidor) y con el nombre exacto. Lo que marcó Argos solo se
// desmarca con --forzar y un motivo (una marca de Argos por error en una empresa real no puede quedar
// sin vuelta atrás: cortaría todos sus envíos); desde Argos la marca nunca se apaga. Auditado y con
// empresa.actualizada (campos [demo]).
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
		motivo := strings.TrimSpace(in.Motivo)
		if in.Forzar && !in.Quitar {
			return r, nucleo.ReglaNegocio("forzar_sin_quitar", "--forzar solo va con --quitar")
		}
		if in.Forzar && (utf8.RuneCountInString(motivo) < 5 || utf8.RuneCountInString(motivo) > 500) {
			return r, nucleo.Validacion(nucleo.ErrorCampo{Field: "motivo", Message: "Con --forzar escribe el motivo (--motivo, de 5 a 500 caracteres)", Rule: "requerido"})
		}
		deArgos := demo && r.Origen != nil && *r.Origen == "argos"
		t.FijarEntidad("empresa", in.EmpresaID)
		t.FijarEmpresa(in.EmpresaID)
		switch {
		case in.Quitar && deArgos && !in.Forzar:
			return r, nucleo.ReglaNegocio("demo_de_argos", "Argos marcó esta empresa como de prueba: solo se desmarca con --forzar y --motivo")
		case in.Quitar && deArgos:
			// Desde ahora es_demo de Argos ya no la vuelve a marcar (demo_quitada_en).
			if _, err := t.Exec(ctx, `UPDATE nucleo.empresas SET demo = false, demo_origen = NULL, demo_marcada_en = now(),
				demo_marcada_por = NULL, demo_quitada_en = now(), version = version + 1, updated_at = now() WHERE id = $1`, in.EmpresaID); err != nil {
				return r, err
			}
			r.Demo, r.Origen, r.Cambio, r.Forzado = false, nil, true, true
		case in.Quitar && demo:
			if _, err := t.Exec(ctx, `UPDATE nucleo.empresas SET demo = false, demo_origen = NULL, demo_marcada_en = now(),
				demo_marcada_por = NULL, version = version + 1, updated_at = now() WHERE id = $1`, in.EmpresaID); err != nil {
				return r, err
			}
			r.Demo, r.Origen, r.Cambio = false, nil, true
		case !in.Quitar && !demo:
			if _, err := t.Exec(ctx, `UPDATE nucleo.empresas SET demo = true, demo_origen = 'admin', demo_marcada_en = now(),
				demo_quitada_en = NULL, version = version + 1, updated_at = now() WHERE id = $1`, in.EmpresaID); err != nil {
				return r, err
			}
			origen := "admin"
			r.Demo, r.Origen, r.Cambio = true, &origen, true
		default:
			r.Demo = demo
		}
		if r.Cambio {
			nota := map[string]any{"demo": r.Demo}
			if r.Forzado {
				nota["forzado"], nota["origen_anterior"] = true, "argos"
			}
			t.Anotar(nota)
			if err := t.EmitirEnEmpresa("empresa.actualizada", &in.EmpresaID, map[string]any{"empresa_id": in.EmpresaID, "campos": []string{"demo"}}); err != nil {
				return r, err
			}
			t.AlConfirmar(func(context.Context) { modo.Invalidar() })
		}
		return r, nil
	},
})

// MarcarEmpresa corre empresas.marcar_demo desde la consola e imprime el resultado. Con --quitar,
// además desactiva los usuarios de demo de la empresa (desactivarUsuariosDemo): una empresa que dejó
// de ser de prueba no puede quedar con usuarios de contraseña conocida entrando a ella.
func MarcarEmpresa(ctx context.Context, d Dependencias, in EntradaMarcarEmpresa, salida io.Writer) (ResultadoMarcarEmpresa, error) {
	s := &Sembrador{d: d}
	r, err := marcarEmpresa.Ejecutar(s.contextoSistema(ctx), in)
	if err != nil {
		return r, err
	}
	if in.Quitar && !r.Demo {
		// También si ya estaba desmarcada: repetir --quitar termina lo que una corrida cortada dejó.
		n, err := desactivarUsuariosDemo(ctx, d, in.EmpresaID)
		r.UsuariosDesactivados = n
		if err != nil {
			return r, fmt.Errorf("la empresa %d quedó desmarcada, pero no se pudieron desactivar sus usuarios de demo (repite --quitar): %w", in.EmpresaID, err)
		}
	}
	if salida == nil {
		return r, nil
	}
	defer func() {
		if r.UsuariosDesactivados > 0 {
			_, _ = fmt.Fprintf(salida, "Usuarios de demo de la empresa %d desactivados: %d (ya no pueden entrar).\n", r.EmpresaID, r.UsuariosDesactivados)
		}
	}()
	switch {
	case !r.Cambio:
		_, _ = fmt.Fprintf(salida, "La empresa %d (%s) ya estaba así (demo: %v).\n", r.EmpresaID, r.Nombre, r.Demo)
	case r.Demo:
		_, _ = fmt.Fprintf(salida, "La empresa %d (%s) quedó marcada como empresa de prueba: ningún mensaje, correo, push ni llamada sale, ni escrituras a equipos.\n", r.EmpresaID, r.Nombre)
	case r.Forzado:
		_, _ = fmt.Fprintf(salida, "La empresa %d (%s) dejó de ser empresa de prueba (marca de Argos quitada a la fuerza; es_demo de Argos ya no la vuelve a marcar).\n", r.EmpresaID, r.Nombre)
	default:
		_, _ = fmt.Fprintf(salida, "La empresa %d (%s) dejó de ser empresa de prueba.\n", r.EmpresaID, r.Nombre)
	}
	return r, nil
}
