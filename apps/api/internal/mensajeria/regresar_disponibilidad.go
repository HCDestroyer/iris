package mensajeria

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	mensajeriabd "github.com/HCDestroyer/iris/apps/api/internal/mensajeria/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
)

// Volver a disponible al regresar (contratos/conversaciones.md §14.5): quien quedó no_disponible
// por inactividad vuelve sola a disponible con su primera actividad real en el panel (teclado,
// ratón, toque o foco de la pestaña; nunca un latido automático). El panel solo la pide; la regla
// se valida aquí con la fila bloqueada:
//
//   - el último cambio fue por inactividad (nunca manual, horario ni cierre de sesión) y su version
//     es la que vio el panel (si eligió otro estado mientras tanto, 409 o 422);
//   - el ajuste de la empresa (volverAlRegresar) está encendido;
//   - está dentro de su horario (fuera de él no vuelve sola: 422 fuera_de_horario).
//
// Idempotente: si ya está disponible, solo anota la actividad y responde lo actual (sin auditar ni
// emitir). Carrera con el mantenimiento: los dos bloquean la misma fila (FOR UPDATE) y el regreso
// anota ultima_actividad = ahora, así un barrido que leyó la lista antes no la vuelve a vencer
// (MotivoVencerDisponibilidad recalcula con la fila bloqueada).

// EntradaRegresoDisponibilidad es POST /conversaciones/disponibilidad/regresar.
type EntradaRegresoDisponibilidad struct {
	Version int32 `json:"version" minimum:"1" doc:"La de tu disponibilidad no_disponible por inactividad (GET /conversaciones/disponibilidad)"`
}

// regresoDisponibilidad: el resultado (cambio = false si ya estaba disponible; no se audita).
type regresoDisponibilidad struct {
	MiDisponibilidad
	cambio bool
}

func regresoNoAplica(detalle string) *nucleo.Problema {
	return reglaConv("regreso_no_aplica", detalle)
}

func nuevoRegresarDisponibilidad(m *Modulo) *auditoria.Caso[EntradaRegresoDisponibilidad, regresoDisponibilidad] {
	return auditoria.Nuevo(auditoria.Caso[EntradaRegresoDisponibilidad, regresoDisponibilidad]{
		Accion: "conversaciones.regresar_disponibilidad", Permiso: nucleo.PermConversacionesVer,
		AuditarExito: func(r regresoDisponibilidad) bool { return r.cambio },
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaRegresoDisponibilidad) (regresoDisponibilidad, error) {
			a, err := alcanceConvDe(ctx)
			if err != nil {
				return regresoDisponibilidad{}, err
			}
			t.FijarEmpresa(a.empresa)
			q := mensajeriabd.New(t)
			ahora := m.ahora()
			f, err := q.DisponibilidadParaActualizar(ctx, mensajeriabd.DisponibilidadParaActualizarParams{UsuarioID: a.usuario, Empresa: a.empresa})
			if errors.Is(err, pgx.ErrNoRows) {
				return regresoDisponibilidad{}, regresoNoAplica("No quedaste No disponible por inactividad")
			}
			if err != nil {
				return regresoDisponibilidad{}, err
			}
			t.FijarEntidad("disponibilidad", f.ID)
			if f.Estado == Disponible {
				// Ya está disponible (otra pestaña, una repetición o el barrido aún no la vencía):
				// cuenta como actividad y responde lo actual.
				p := mensajeriabd.LatidoDisponibilidadParams{ID: f.ID, Ahora: ahora, SesionID: sesionDe(ctx)}
				if p.HorarioHasta, p.ConHorario, err = m.horarioHastaDe(ctx, q, a.empresa, a.usuario); err != nil {
					return regresoDisponibilidad{}, err
				}
				if f, err = q.LatidoDisponibilidad(ctx, p); err != nil {
					return regresoDisponibilidad{}, err
				}
				d, err := m.miDisponibilidad(ctx, q, a, &f)
				return regresoDisponibilidad{MiDisponibilidad: d}, err
			}
			if f.Version != in.Version {
				return regresoDisponibilidad{}, nucleo.ConflictoVersion("disponibilidad", a.usuario)
			}
			if f.Origen != OrigenDispInactividad {
				return regresoDisponibilidad{}, regresoNoAplica("Solo vuelves sola a Disponible si quedaste No disponible por inactividad")
			}
			aj, err := m.ajustesVigentes(ctx, q, a.empresa)
			if err != nil {
				return regresoDisponibilidad{}, err
			}
			if !aj.VolverAlRegresar {
				return regresoDisponibilidad{}, reglaConv("regreso_apagado", "Tu empresa no tiene encendido «Volver a disponible al regresar»")
			}
			hasta, enHorario, err := m.horarioHastaDe(ctx, q, a.empresa, a.usuario)
			if err != nil {
				return regresoDisponibilidad{}, err
			}
			if !enHorario {
				return regresoDisponibilidad{}, reglaConv("fuera_de_horario", "Estás fuera de tu horario: ponte Disponible a mano si quieres atender")
			}
			antes := f
			if f, err = q.FijarDisponibilidad(ctx, mensajeriabd.FijarDisponibilidadParams{ID: f.ID, Estado: Disponible, Origen: OrigenDispRegreso, Desde: ahora,
				UltimaActividad: ahora, SesionID: sesionDe(ctx), HorarioHasta: hasta}); err != nil {
				return regresoDisponibilidad{}, err
			}
			t.RegistrarCambios("disponibilidad", f.ID, map[string]any{"estado": antes.Estado, "origen": antes.Origen}, map[string]any{"estado": f.Estado, "origen": f.Origen})
			if err := emitirDisponibilidad(t, f, antes.Estado); err != nil {
				return regresoDisponibilidad{}, err
			}
			d, err := m.miDisponibilidad(ctx, q, a, &f)
			return regresoDisponibilidad{MiDisponibilidad: d, cambio: true}, err
		},
	})
}
