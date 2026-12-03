package notificaciones

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion"
	notificacionesbd "github.com/HCDestroyer/iris/apps/api/internal/notificaciones/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
)

// Avisos del panel (la campana de la barra superior) y correos del sistema. El primer uso es el
// tope de uso del asistente de IA (contratos/conversaciones.md §16.1 y §16.9): al 80 % y al 100 %
// se avisa a quienes tienen mensajeria.asistente_configurar en esa empresa, por la campana y por
// correo. Uno por usuario y por clave (empresa, mes y umbral): un evento repetido no avisa dos
// veces.

// Tipos de aviso.
const TipoAvisoAsistenteTope = "asistente_tope"

// Avisos del servidor de IA de la instalación (contratos/voz.md §4.12): a quienes tienen
// servidor_ia.ver y todas las empresas. Uno por episodio.
const (
	TipoAvisoServidorIACaido        = "servidor_ia_caido"
	TipoAvisoServidorIAIncompatible = "servidor_ia_incompatible"
	TipoAvisoServidorIAUmbral       = "servidor_ia_umbral"
)

// EnlaceAsistente es la pantalla de los ajustes y el uso del asistente en el panel.
const EnlaceAsistente = "/administracion/asistente"

// RetencionAvisos: cuánto se guardan los avisos y los correos del sistema (180 días).
const RetencionAvisos = 180 * 24 * time.Hour

// Motivos de un correo omitido o fallido.
const (
	CorreoSinSistema = "sin_correo_sistema" // ni ajuste activo en el panel ni IRIS_SMTP_* en el entorno
	CorreoSinCorreo  = "sin_correo"         // el usuario no tiene correo
)

// AvisoPanel es un aviso de la campana.
type AvisoPanel struct {
	ID        int64          `json:"id"`
	Tipo      string         `json:"tipo" enum:"asistente_tope,servidor_ia_caido,servidor_ia_incompatible,servidor_ia_umbral,argos_certificado,argos_clave_reutilizada,argos_carga_vinculos,posible_falla_general,verificacion_vencida,venta_revisada,paso_titular,contrato_sin_firma,conversacion_cerrada_respeto" doc:"conversacion_cerrada_respeto: el asistente cerró una conversación por faltas de respeto repetidas (§17.12); a quienes supervisan las conversaciones de la empresa (datos: conversacion_id, cola_id). verificacion_vencida: el cliente no respondió a la verificación tras cerrarse una falla general y el ticket asignado volvió a abierto (datos: ticket_id, numero). posible_falla_general: muchas caídas de servicios de la empresa en pocos minutos; Iris las agrupó en un ticket (contrato con Argos 0.13.0 §3.11; datos: ticket_id, tickets). paso_titular: un paso del titular quedó hecho en Argos con la orden ya cancelada, fallida o cerrada (datos: orden_id, pendiente_id, operacion, estado_orden); a los supervisores de la orden. contrato_sin_firma: la orden se cerró con el contrato regenerado sin firmar (datos: orden_id, contrato_id, prospecto_id, operacion, motivo cierre_sin_firma|cambio_tras_cierre); a los supervisores de la orden. venta_revisada: la instalación cambió el plan o el titular de una venta del vendedor (B20; datos: prospecto_id, orden_id, motivo plan|titular, cotizacion_id). argos_carga_vinculos: la carga inicial de vínculos con Argos está detenida porque algún vinculado agotó sus reintentos (contrato 0.14.0 §6.6; datos: conector_id y agotados; se reenvía desde la cola de webhooks). argos_clave_reutilizada: Argos respondió idempotency_key_reutilizada a una acción de Iris, que quedó sin hacer para una persona (contrato 0.14.0 §3.10; datos: pendiente_id, operacion, entidad, entidad_id, empresa_id y seguridad; peligro si es un cambio o un intento de recuperación). argos_certificado: cambió el certificado TLS de la API de Argos sin reconectar (contrato 0.8.0 §1.5; solo informa, datos: conector_id, huella_sha256, huella_anterior). asistente_tope: el asistente de IA de la empresa llegó al 80 % o al 100 % de su tope del mes. servidor_ia_caido, servidor_ia_incompatible y servidor_ia_umbral: el servidor de IA de la instalación no responde, no es compatible o pasó un umbral (contratos/voz.md §4.12; datos de servidor_ia_umbral: tipo vram|disco|temperatura|saturacion, valor y umbral)"`
	Nivel     string         `json:"nivel" enum:"info,alerta,peligro" doc:"alerta al 80 %, peligro al 100 % (el asistente se pausó)"`
	Titulo    string         `json:"titulo" doc:"Texto en español, listo para mostrar"`
	Enlace    *string        `json:"enlace" nullable:"true" doc:"Ruta del panel a la que lleva (p. ej. /administracion/asistente)"`
	Datos     map[string]any `json:"datos" doc:"Referencias del aviso; asistente_tope: porcentaje (80, 100), mes (YYYY-MM) y tope (tokens del mes cuando se avisó). Los del servidor de IA llevan además veces (entero, 1 o más): cuántos episodios de ese tipo hubo en la hora; al repetirse, el mismo aviso vuelve a no leído con creadoEn actualizado"`
	Leido     bool           `json:"leido"`
	LeidoEn   *time.Time     `json:"leidoEn" nullable:"true"`
	CreadoEn  time.Time      `json:"creadoEn"`
	EmpresaID *int64         `json:"empresaId" nullable:"true"`
}

func aAviso(f notificacionesbd.NotificacionesAviso) AvisoPanel {
	datos := map[string]any{}
	_ = json.Unmarshal(f.Datos, &datos)
	return AvisoPanel{ID: f.ID, Tipo: f.Tipo, Nivel: f.Nivel, Titulo: f.Titulo, Enlace: f.Enlace, Datos: datos, Leido: f.LeidoEn != nil,
		LeidoEn: f.LeidoEn, CreadoEn: f.CreadoEn, EmpresaID: f.EmpresaID}
}

// EntradaListarAvisos es GET /yo/avisos.
type EntradaListarAvisos struct {
	nucleo.ParamsPagina
	SoloNoLeidos bool `query:"soloNoLeidos" doc:"Solo los que no se han leído"`
}

// ResumenAvisos es GET /yo/avisos/resumen (el punto de la campana).
type ResumenAvisos struct {
	NoLeidos int32 `json:"noLeidos"`
}

// AvisosLeidos es POST /yo/avisos/leer-todos.
type AvisosLeidos struct {
	Leidos int64 `json:"leidos"`
}

// EntradaLeerAviso es POST /yo/avisos/{id}/leer.
type EntradaLeerAviso struct {
	ID int64 `json:"id"`
}

// empresaAvisos: la empresa activa de la campana. Sin empresa elegida (un admin de la instalación
// con varias empresas que todavía no eligió, o sin ninguna asignada) la campana no falla: muestra
// solo los avisos de la instalación (el servidor de IA), que no son de ninguna empresa.
func empresaAvisos(ctx context.Context) (*int64, bool, error) {
	switch contexto.EmpresasDe(ctx).Estado {
	case contexto.EmpresaPorElegir, contexto.EmpresaSinAsignar:
		return nil, true, nil
	}
	e, err := empresaDispositivo(ctx)
	return e, false, err
}

func (m *Modulo) nuevoListarAvisos() *auditoria.Caso[EntradaListarAvisos, nucleo.Pagina[AvisoPanel]] {
	return auditoria.Nuevo(auditoria.Caso[EntradaListarAvisos, nucleo.Pagina[AvisoPanel]]{
		Accion: "avisos.listar", Acceso: auditoria.Autenticado,
		AuditarExito: func(nucleo.Pagina[AvisoPanel]) bool { return false },
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaListarAvisos) (nucleo.Pagina[AvisoPanel], error) {
			a, err := persona(ctx)
			if err != nil {
				return nucleo.Pagina[AvisoPanel]{}, err
			}
			empresa, soloInstalacion, err := empresaAvisos(ctx)
			if err != nil {
				return nucleo.Pagina[AvisoPanel]{}, err
			}
			var antes int64
			if _, err := nucleo.DecodificarCursor(in.Cursor, &antes); err != nil {
				return nucleo.Pagina[AvisoPanel]{}, err
			}
			limite := in.Limite()
			fs, err := notificacionesbd.New(t).ListarAvisos(ctx, notificacionesbd.ListarAvisosParams{UsuarioID: a.ID, Empresa: empresa, SoloInstalacion: soloInstalacion,
				SoloNoLeidos: in.SoloNoLeidos, AntesDe: antes, Limite: int32(limite + 1)}) //nolint:gosec // acotado a 200
			if err != nil {
				return nucleo.Pagina[AvisoPanel]{}, err
			}
			return nucleo.Paginar(fs, limite, aAviso, func(f notificacionesbd.NotificacionesAviso) []any { return []any{f.ID} }), nil
		},
	})
}

func (m *Modulo) nuevoResumenAvisos() *auditoria.Caso[struct{}, ResumenAvisos] {
	return auditoria.Nuevo(auditoria.Caso[struct{}, ResumenAvisos]{
		Accion: "avisos.resumen", Acceso: auditoria.Autenticado,
		AuditarExito: func(ResumenAvisos) bool { return false },
		Logica: func(ctx context.Context, t *auditoria.Tx, _ struct{}) (ResumenAvisos, error) {
			a, err := persona(ctx)
			if err != nil {
				return ResumenAvisos{}, err
			}
			empresa, soloInstalacion, err := empresaAvisos(ctx)
			if err != nil {
				return ResumenAvisos{}, err
			}
			n, err := notificacionesbd.New(t).ContarAvisosNoLeidos(ctx, notificacionesbd.ContarAvisosNoLeidosParams{UsuarioID: a.ID, Empresa: empresa, SoloInstalacion: soloInstalacion})
			return ResumenAvisos{NoLeidos: n}, err
		},
	})
}

// Marcar leído es un estado personal de la campana (como abrir una notificación): no es un hecho de
// negocio, no emite evento ni deja fila de auditoría.
func (m *Modulo) nuevoLeerAviso() *auditoria.Caso[EntradaLeerAviso, AvisoPanel] {
	return auditoria.Nuevo(auditoria.Caso[EntradaLeerAviso, AvisoPanel]{
		Accion: "avisos.leer", Acceso: auditoria.Autenticado,
		AuditarExito: func(AvisoPanel) bool { return false },
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaLeerAviso) (AvisoPanel, error) {
			a, err := persona(ctx)
			if err != nil {
				return AvisoPanel{}, err
			}
			empresa, soloInstalacion, err := empresaAvisos(ctx)
			if err != nil {
				return AvisoPanel{}, err
			}
			f, err := notificacionesbd.New(t).LeerAviso(ctx, notificacionesbd.LeerAvisoParams{ID: in.ID, UsuarioID: a.ID, Empresa: empresa, SoloInstalacion: soloInstalacion, Ahora: ptr(m.ahora())})
			if esSinFilas(err) {
				return AvisoPanel{}, nucleo.NoEncontrado("No existe el aviso")
			}
			if err != nil {
				return AvisoPanel{}, err
			}
			return aAviso(f), nil
		},
	})
}

func (m *Modulo) nuevoLeerTodosLosAvisos() *auditoria.Caso[struct{}, AvisosLeidos] {
	return auditoria.Nuevo(auditoria.Caso[struct{}, AvisosLeidos]{
		Accion: "avisos.leer_todos", Acceso: auditoria.Autenticado,
		AuditarExito: func(AvisosLeidos) bool { return false },
		Logica: func(ctx context.Context, t *auditoria.Tx, _ struct{}) (AvisosLeidos, error) {
			a, err := persona(ctx)
			if err != nil {
				return AvisosLeidos{}, err
			}
			empresa, soloInstalacion, err := empresaAvisos(ctx)
			if err != nil {
				return AvisosLeidos{}, err
			}
			n, err := notificacionesbd.New(t).LeerTodosLosAvisos(ctx, notificacionesbd.LeerTodosLosAvisosParams{UsuarioID: a.ID, Empresa: empresa, SoloInstalacion: soloInstalacion, Ahora: ptr(m.ahora())})
			return AvisosLeidos{Leidos: n}, err
		},
	})
}

func ptr[T any](v T) *T { return &v }

// reMes: el mes del evento (YYYY-MM); va en la clave y en el texto del correo.
var reMes = regexp.MustCompile(`^\d{4}-(0[1-9]|1[0-2])$`)

// Tope del asistente ------------------------------------------------------------------------------

// EntradaAvisarTope es el evento asistente.tope_alcanzado (lo llama el suscriptor del worker).
type EntradaAvisarTope struct {
	EventoID   uuid.UUID `json:"-"`
	EmpresaID  *int64    `json:"empresa_id"`
	Porcentaje int       `json:"porcentaje"`
	Mes        string    `json:"mes"`
	Tokens     int64     `json:"tokens"`
	Tope       int64     `json:"tope"`
}

// ResultadoAvisarTope: cuántos avisos nuevos y cuántos correos quedaron por enviar u omitidos.
type ResultadoAvisarTope struct {
	Avisos int `json:"avisos"`
	// Reactivados: avisos que ya existían y volvieron a no leído (otro episodio dentro del enfriamiento).
	Reactivados       int `json:"reactivados,omitempty"`
	CorreosPendientes int `json:"correos_pendientes"`
	CorreosOmitidos   int `json:"correos_omitidos"`
}

// TituloTope es el texto del aviso y el asunto del correo (decisión del PM).
func TituloTope(empresa string, porcentaje int) string {
	if porcentaje >= 100 {
		return fmt.Sprintf("El asistente de IA de %s se pausó: llegó a su tope del mes", empresa)
	}
	return fmt.Sprintf("El asistente de IA de %s usó el 80 %% de su tope del mes", empresa)
}

// ClaveTope une los avisos de una empresa, un mes, un umbral y un valor del tope: una sola vez por
// umbral y por mes con ese tope. Si suben el tope dentro del mes y lo vuelven a cruzar, la clave es
// otra y se avisa de nuevo.
func ClaveTope(empresa *int64, mes string, porcentaje int, tope int64) string {
	var id int64
	if empresa != nil {
		id = *empresa
	}
	return fmt.Sprintf("asistente_tope:%d:%s:%d:%d", id, mes, porcentaje, tope)
}

func (m *Modulo) nuevoAvisarTope() *auditoria.Caso[EntradaAvisarTope, ResultadoAvisarTope] {
	return auditoria.Nuevo(auditoria.Caso[EntradaAvisarTope, ResultadoAvisarTope]{
		Accion: "avisos.asistente_tope", Acceso: auditoria.Autenticado, SinEmpresa: true,
		AuditarExito: func(r ResultadoAvisarTope) bool { return r.Avisos > 0 },
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaAvisarTope) (ResultadoAvisarTope, error) {
			if err := soloSistema(ctx); err != nil {
				return ResultadoAvisarTope{}, err
			}
			r := ResultadoAvisarTope{}
			if (in.Porcentaje != 80 && in.Porcentaje != 100) || in.Tope <= 0 || !reMes.MatchString(in.Mes) {
				return r, nil
			}
			if in.EmpresaID != nil {
				t.FijarEmpresa(*in.EmpresaID)
				t.FijarEntidad("empresa", *in.EmpresaID)
			} else {
				t.FijarEmpresa(0)
			}
			q := notificacionesbd.New(t)
			nombre := "tu empresa"
			if in.EmpresaID != nil {
				if n, err := q.NombreEmpresa(ctx, *in.EmpresaID); err == nil && n != "" {
					nombre = n
				} else if err != nil && !esSinFilas(err) {
					return r, err
				}
			}
			us, err := q.DestinatariosConPermiso(ctx, notificacionesbd.DestinatariosConPermisoParams{
				Permiso: string(nucleo.PermMensajeriaAsistenteConfigurar), Empresa: in.EmpresaID})
			if err != nil {
				return r, err
			}
			clave := ClaveTope(in.EmpresaID, in.Mes, in.Porcentaje, in.Tope)
			titulo := TituloTope(nombre, in.Porcentaje)
			nivel := "alerta"
			if in.Porcentaje >= 100 {
				nivel = "peligro"
			}
			datos, err := json.Marshal(map[string]any{"porcentaje": in.Porcentaje, "mes": in.Mes, "tope": in.Tope})
			if err != nil {
				return r, err
			}
			datosCorreo, err := json.Marshal(map[string]any{"porcentaje": in.Porcentaje, "mes": in.Mes, "tokens": in.Tokens, "tope": in.Tope, "empresa": nombre})
			if err != nil {
				return r, err
			}
			enlace := EnlaceAsistente
			evento := pgtype.UUID{Bytes: in.EventoID, Valid: in.EventoID != uuid.Nil}
			usuarios := []int64{}
			// ¿Hay por dónde mandar el correo de esta empresa? (su ajuste, el global o el entorno)
			var empresaCorreo int64
			if in.EmpresaID != nil {
				empresaCorreo = *in.EmpresaID
			}
			origen, _, err := m.origenCorreo(ctx, q, empresaCorreo)
			if err != nil {
				return r, err
			}
			hayCorreo := origen != OrigenNinguno
			for _, u := range us {
				av, err := q.InsertarAviso(ctx, notificacionesbd.InsertarAvisoParams{UsuarioID: u.ID, EmpresaID: in.EmpresaID, Tipo: TipoAvisoAsistenteTope,
					Clave: clave, Nivel: nivel, Titulo: titulo, Enlace: &enlace, Datos: datos, EventoID: evento})
				if esSinFilas(err) {
					continue // ya avisado (evento repetido)
				}
				if err != nil {
					return r, err
				}
				r.Avisos++
				usuarios = append(usuarios, u.ID)
				estado, motivo := "pendiente", (*string)(nil)
				switch {
				case !hayCorreo:
					estado, motivo = "omitido", ptr(CorreoSinSistema)
				case u.Correo == "":
					estado, motivo = "omitido", ptr(CorreoSinCorreo)
				}
				c, err := q.InsertarCorreo(ctx, notificacionesbd.InsertarCorreoParams{UsuarioID: u.ID, EmpresaID: in.EmpresaID, AvisoID: &av.ID,
					Tipo: TipoAvisoAsistenteTope, Clave: clave, Para: u.Correo, Asunto: titulo, Datos: datosCorreo, Estado: estado, Motivo: motivo})
				if esSinFilas(err) {
					continue
				}
				if err != nil {
					return r, err
				}
				if estado == "omitido" {
					r.CorreosOmitidos++
					continue
				}
				r.CorreosPendientes++
				if m.cfg.Encolar != nil {
					if err := m.cfg.Encolar(ctx, t.Tx, ArgsEnviarCorreo{CorreoID: c.ID}); err != nil {
						return r, err
					}
				}
			}
			if r.Avisos == 0 {
				return r, nil
			}
			t.Anotar(map[string]any{"clave": clave, "avisos": r.Avisos, "correos_pendientes": r.CorreosPendientes, "correos_omitidos": r.CorreosOmitidos})
			correo := "enviar"
			if !hayCorreo {
				correo = "omitido"
			}
			return r, t.Emitir("notificaciones.avisos_creados", map[string]any{"tipo": TipoAvisoAsistenteTope, "clave": clave,
				"empresa_id": in.EmpresaID, "usuarios": usuarios, "correo": correo})
		},
	})
}

// SuscribirAvisos registra el suscriptor de los avisos del panel (cmd/worker). Corre aunque el push
// esté apagado: la campana y el correo no dependen de FCM.
func (m *Modulo) SuscribirAvisos(bus *integracion.Bus, bd nucleo.BD) {
	m.suscribirServidorIA(bus, bd)
	m.suscribirArgos(bus, bd)
	m.suscribirPosibleFalla(bus, bd)
	m.suscribirVentas(bus, bd)
	m.suscribirSupervision(bus, bd)
	m.suscribirConversacionCerrada(bus, bd)
	bus.Suscribir("notificaciones.avisos", "asistente.tope_alcanzado", func(ctx context.Context, e integracion.Evento) error {
		var in EntradaAvisarTope
		if err := json.Unmarshal(e.Payload, &in); err != nil {
			return fmt.Errorf("notificaciones: payload de %s: %w", e.Evento, err)
		}
		in.EventoID = e.ID
		_, err := m.AvisarTope.Ejecutar(nucleo.ConBD(ctx, bd), in)
		return err
	})
}
