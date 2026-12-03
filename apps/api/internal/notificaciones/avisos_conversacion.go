package notificaciones

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion"
	notificacionesbd "github.com/HCDestroyer/iris/apps/api/internal/notificaciones/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
)

// Conversación cerrada por faltas de respeto (contratos/conversaciones.md §17.12): con la política
// «pedir respeto y cerrar», el asistente cierra la conversación sin pasarla a una persona. Para que
// nadie quede sin revisarla, asistente.conversacion_cerrada pone un aviso en la campana de quienes
// supervisan las conversaciones de la empresa (conversaciones.supervisar). Uno por conversación y
// evento (la clave lleva el evento: la misma conversación puede volver a cerrarse en otro periodo).

// TipoAvisoConversacionCerradaRespeto: el asistente cerró una conversación por faltas de respeto.
const TipoAvisoConversacionCerradaRespeto = "conversacion_cerrada_respeto"

// EntradaAvisarConversacionCerrada es el payload de asistente.conversacion_cerrada.
type EntradaAvisarConversacionCerrada struct {
	EventoID       uuid.UUID `json:"-"`
	ConversacionID int64     `json:"conversacion_id"`
	EmpresaID      *int64    `json:"empresa_id"`
	ColaID         *int64    `json:"cola_id"`
	Motivo         string    `json:"motivo"`
}

func (m *Modulo) nuevoAvisarConversacionCerrada() *auditoria.Caso[EntradaAvisarConversacionCerrada, ResultadoAvisarTope] {
	return auditoria.Nuevo(auditoria.Caso[EntradaAvisarConversacionCerrada, ResultadoAvisarTope]{
		Accion: "avisos.conversacion_cerrada_respeto", Acceso: auditoria.Autenticado, SinEmpresa: true,
		AuditarExito: func(r ResultadoAvisarTope) bool { return r.Avisos > 0 },
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaAvisarConversacionCerrada) (ResultadoAvisarTope, error) {
			r := ResultadoAvisarTope{}
			if err := soloSistema(ctx); err != nil {
				return r, err
			}
			if in.ConversacionID <= 0 || in.Motivo != "falta_respeto" {
				return r, nil
			}
			if in.EmpresaID != nil {
				t.FijarEmpresa(*in.EmpresaID)
			} else {
				t.FijarEmpresa(0)
			}
			t.FijarEntidad("conversacion", in.ConversacionID)
			q := notificacionesbd.New(t)
			us, err := q.DestinatariosConPermiso(ctx, notificacionesbd.DestinatariosConPermisoParams{
				Permiso: string(nucleo.PermConversacionesSupervisar), Empresa: in.EmpresaID})
			if err != nil {
				return r, err
			}
			clave := fmt.Sprintf("%s:%d:%s", TipoAvisoConversacionCerradaRespeto, in.ConversacionID, in.EventoID)
			datos, err := json.Marshal(map[string]any{"conversacion_id": in.ConversacionID, "cola_id": in.ColaID})
			if err != nil {
				return r, err
			}
			enlace := "/conversaciones/" + strconv.FormatInt(in.ConversacionID, 10)
			usuarios := []int64{}
			for _, u := range us {
				_, err := q.InsertarAviso(ctx, notificacionesbd.InsertarAvisoParams{UsuarioID: u.ID, EmpresaID: in.EmpresaID,
					Tipo: TipoAvisoConversacionCerradaRespeto, Clave: clave, Nivel: "alerta",
					Titulo: "El asistente cerró una conversación por faltas de respeto: revísala", Enlace: &enlace, Datos: datos,
					EventoID: pgtype.UUID{Bytes: in.EventoID, Valid: in.EventoID != uuid.Nil}})
				if esSinFilas(err) {
					continue
				}
				if err != nil {
					return r, err
				}
				r.Avisos++
				usuarios = append(usuarios, u.ID)
			}
			if r.Avisos == 0 {
				return r, nil
			}
			t.Anotar(map[string]any{"clave": clave, "avisos": r.Avisos})
			return r, t.Emitir("notificaciones.avisos_creados", map[string]any{"tipo": TipoAvisoConversacionCerradaRespeto, "clave": clave,
				"empresa_id": in.EmpresaID, "usuarios": usuarios, "correo": "omitido"})
		},
	})
}

func (m *Modulo) suscribirConversacionCerrada(bus *integracion.Bus, bd nucleo.BD) {
	bus.Suscribir("notificaciones.avisos", "asistente.conversacion_cerrada", func(ctx context.Context, e integracion.Evento) error {
		var in EntradaAvisarConversacionCerrada
		if err := json.Unmarshal(e.Payload, &in); err != nil {
			return fmt.Errorf("notificaciones: payload de %s: %w", e.Evento, err)
		}
		in.EventoID = e.ID
		_, err := m.AvisarConversacionCerrada.Ejecutar(nucleo.ConBD(ctx, bd), in)
		return err
	})
}
