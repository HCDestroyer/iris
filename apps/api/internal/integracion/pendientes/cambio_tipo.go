package pendientes

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	pendientesbd "github.com/HCDestroyer/iris/apps/api/internal/integracion/pendientes/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
)

// reenviarCambioTipo: «Reintentar» un cambiar_tipo que Argos rechazó (409 conflicto_version, o un 422
// ya corregido en Argos). Como un 4xx no guarda la clave en Argos (§3.1) pero el cuerpo lleva una
// version que ya no vale (la de la lectura anterior), no se repite: el pendiente queda resuelto a mano
// (reemplazado) y sale una lectura nueva del servicio con el cambio_id siguiente; con su respuesta, campo
// encola otro cambiar-tipo con clave nueva (iris:tipo:<orden>:<n+1>) y la version actual. Lo agotado
// (sin respuesta: Argos pudo guardarlo) se reintenta con su clave y su cuerpo, como siempre.
func (m *Modulo) reenviarCambioTipo(ctx context.Context, t *auditoria.Tx, q *pendientesbd.Queries, f pendientesbd.IntegracionPendiente) (Pendiente, error) {
	orden, n, ok := partesClaveTipo(f.IdempotencyKey)
	ruta, okRuta := strings.CutSuffix(f.Ruta, "/cambiar-tipo")
	if !ok || !okRuta {
		return Pendiente{}, nucleo.ReglaNegocio("pendiente_no_reintentable", "La clave del cambio de tipo no tiene la forma del contrato: resuélvelo a mano")
	}
	var usuario *int64
	if a := contexto.ActorDe(ctx); a.EsUsuario() {
		usuario = &a.ID
	}
	motivo := "Se reenvía con una lectura nueva de la versión del servicio"
	viejo, err := q.ReemplazarPendiente(ctx, pendientesbd.ReemplazarPendienteParams{Motivo: motivo, ResueltoPor: usuario, Como: ComoReemplazado, Ahora: m.ahora(), ID: f.ID})
	if err != nil {
		return Pendiente{}, errReemplazo(err, f.ID)
	}
	t.RegistrarCambios("pendiente", f.ID, map[string]any{"estado": f.Estado}, map[string]any{"estado": viejo.Estado, "resuelto_motivo": motivo})
	actor := ""
	if f.Actor != nil {
		actor = *f.Actor
	}
	lectura, creado, err := Encolar(ctx, t, Accion{EmpresaID: f.EmpresaID, Operacion: OpLeerServicio, Metodo: http.MethodGet,
		IdempotencyKey: ClaveLeerServicio(orden, n+1), Entidad: f.Entidad, EntidadID: f.EntidadID, Ruta: ruta, Desde: m.ahora(), Actor: actor}, nil)
	if err != nil {
		return Pendiente{}, err
	}
	if !creado {
		return Pendiente{}, nucleo.ReglaNegocio("pendiente_no_reintentable", "Ya hay un reenvío de este cambio en la cola")
	}
	t.Anotar(map[string]any{"reenvio_lectura_id": lectura.ID})
	if err := t.Emitir(EventoResueltoManual, eventoResueltoManual{PendienteID: viejo.ID, Operacion: viejo.Operacion, Entidad: viejo.Entidad,
		EntidadID: viejo.EntidadID, IdempotencyKey: viejo.IdempotencyKey, De: f.Estado, Motivo: motivo, UsuarioID: usuario}); err != nil {
		return Pendiente{}, err
	}
	if err := t.Emitir(EventoReintentado, eventoReintentado{PendienteID: f.ID, Operacion: f.Operacion, Entidad: f.Entidad,
		EntidadID: f.EntidadID, De: f.Estado}); err != nil {
		return Pendiente{}, err
	}
	return aPendiente(viejo), m.avisarCola(ctx, t.Tx)
}

// partesClaveTipo: la orden y el cambio_id de iris:tipo:<orden>:<cambio_id>.
func partesClaveTipo(clave string) (int64, int32, bool) {
	resto, ok := strings.CutPrefix(clave, "iris:tipo:")
	if !ok {
		return 0, 0, false
	}
	o, c, ok := strings.Cut(resto, ":")
	orden, err1 := strconv.ParseInt(o, 10, 64)
	n, err2 := strconv.ParseInt(c, 10, 32)
	if !ok || err1 != nil || err2 != nil || orden <= 0 || n < 0 {
		return 0, 0, false
	}
	return orden, int32(n), true
}

// errReemplazo: el pendiente ya no estaba en fallido_negocio al reemplazarlo (otra persona lo reintentó
// o lo resolvió a la vez): 409 conflicto_version, no un 500.
func errReemplazo(err error, id int64) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return nucleo.ConflictoVersion("pendiente", id)
	}
	return err
}
