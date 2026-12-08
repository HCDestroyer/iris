package sistema

import (
	"context"
	"time"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
	sistemabd "github.com/HCDestroyer/iris/apps/api/internal/nucleo/sistema/bd"
)

// EntradaActividad son los filtros de GET /actividad.
type EntradaActividad struct {
	nucleo.ParamsPagina
	SoloErrores bool `query:"soloErrores" doc:"Solo las acciones que terminaron en error"`
	ConSistema  bool `query:"conSistema" doc:"Incluye lo que hace el sistema solo (tareas programadas); por defecto, solo personas, tokens e integraciones"`
}

// ActividadReciente es una fila de la actividad reciente: qué se hizo, quién y cuándo. No lleva los datos de entrada
// ni el detalle del error: eso es de la auditoría.
type ActividadReciente struct {
	ID          int64     `json:"id"`
	ActorTipo   string    `json:"actorTipo" enum:"usuario,token,integracion,sistema,anonimo"`
	ActorNombre string    `json:"actorNombre" doc:"Quién lo hizo (vacío si no hay nombre, p. ej. alguien anónimo)"`
	Canal       string    `json:"canal"`
	Accion      string    `json:"accion" doc:"Nombre de la acción, el mismo que su permiso (p. ej. ordenes.cerrar)"`
	Entidad     *string   `json:"entidad" nullable:"true" doc:"Sobre qué (ticket, orden…); null si la acción no toca una entidad"`
	EntidadID   *string   `json:"entidadId" nullable:"true"`
	Resultado   string    `json:"resultado" enum:"ok,error"`
	CreadoEn    time.Time `json:"creadoEn"`
}

// nuevoVerActividad: lectura repetida (el Inicio la pide al abrir): no deja fila de auditoría.
func (m *Modulo) nuevoVerActividad() *auditoria.Caso[EntradaActividad, nucleo.Pagina[ActividadReciente]] {
	return auditoria.Nuevo(auditoria.Caso[EntradaActividad, nucleo.Pagina[ActividadReciente]]{
		Accion: "actividad.ver", Permiso: nucleo.PermActividadVer,
		AuditarExito: func(nucleo.Pagina[ActividadReciente]) bool { return false },
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaActividad) (nucleo.Pagina[ActividadReciente], error) {
			var antes int64
			if _, err := nucleo.DecodificarCursor(in.Cursor, &antes); err != nil {
				return nucleo.Pagina[ActividadReciente]{}, err
			}
			filas, err := sistemabd.New(t).ListarActividad(ctx, sistemabd.ListarActividadParams{
				Empresa: contexto.EmpresaDe(ctx), AntesDe: antes, SoloErrores: in.SoloErrores, ConSistema: in.ConSistema,
				Limite: int32(in.Limite() + 1), //nolint:gosec // ≤ 201
			})
			if err != nil {
				return nucleo.Pagina[ActividadReciente]{}, err
			}
			return nucleo.Paginar(filas, in.Limite(), func(f sistemabd.ListarActividadRow) ActividadReciente {
				return ActividadReciente{ID: f.ID, ActorTipo: f.ActorTipo, ActorNombre: f.ActorNombre, Canal: f.Canal, Accion: f.Accion,
					Entidad: f.Entidad, EntidadID: f.EntidadID, Resultado: f.Resultado, CreadoEn: f.CreatedAt}
			}, func(f sistemabd.ListarActividadRow) []any { return []any{f.ID} }), nil
		},
	})
}
