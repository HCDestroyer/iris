package pendientes

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	pendientesbd "github.com/HCDestroyer/iris/apps/api/internal/integracion/pendientes/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
)

// Paso Nodo (IPTV) en la activación (contrato argosisp.md 0.17.0 §12.2, B38). Iris manda
// `iptv { usuario?, contrasena? }` en aprovisionar (la activación desde la orden), en
// activar-instalacion (el cierre en modo «al cerrar») y en reintentar-iptv («Reintentar TV»). La
// contraseña nunca va en el payload: viaja en el depósito de tránsito (`iptv.contrasena`) y se borra
// al 2xx o al rechazo, como la clave Wi-Fi.
//
// Si Argos rechaza las credenciales de un pedido que también activa Internet (422
// iptv_usuario_ocupado o credenciales_invalidas), el pedido se reenvía con `iptv: {}` (Argos las
// genera) y otra clave (<clave>:tv-generada); con 422 servicio_sin_iptv, sin `iptv` (<clave>:sin-tv).
// Internet nunca espera a la TV.

// OpReintentarIPTV: POST /aprovisionamientos/:id/reintentar-iptv (0.17.0 §12.2),
// iris:aprovisionar-iptv:<orden_id>:<intento>.
const OpReintentarIPTV = "reintentar_iptv"

// Códigos de Argos del paso Nodo (0.17.0 §12.2).
const (
	CodigoCredencialesInvalidas = "credenciales_invalidas" //nolint:gosec // código de error de Argos, no una credencial
	CodigoIPTVUsuarioOcupado    = "iptv_usuario_ocupado"
	CodigoServicioSinIPTV       = "servicio_sin_iptv"
	CodigoReintentoIPTVNoAplica = "reintento_iptv_no_aplica"
)

// Sufijos de la clave del reenvío sin credenciales de TV.
const (
	SufijoTVGenerada = ":tv-generada"
	SufijoSinTV      = ":sin-tv"
	// SufijoSinWifi: el reenvío de un aprovisionar sin el Wi-Fi (422 capacidad_no_disponible, §4.3).
	SufijoSinWifi = ":sin-wifi"
)

// CampoClaveWifi: dónde va la clave Wi-Fi en el depósito.
const CampoClaveWifi = "wifi.clave"

// ConservaContrasenaTV: la clave de un reenvío de la cola todavía lleva las credenciales de TV que
// escribió el técnico (no pasó por el reenvío sin ellas).
func ConservaContrasenaTV(clave string) bool {
	return !strings.Contains(clave, SufijoTVGenerada) && !strings.Contains(clave, SufijoSinTV)
}

// CampoContrasenaTV: dónde va la contraseña de TV en el depósito (se mezcla con el cuerpo al enviar).
const CampoContrasenaTV = "iptv.contrasena"

// ClaveReintentarIPTV: iris:aprovisionar-iptv:<orden_id>:<intento>.
func ClaveReintentarIPTV(orden int64, intento int32) string {
	return "iris:aprovisionar-iptv:" + strconv.FormatInt(orden, 10) + ":" + strconv.FormatInt(int64(intento), 10)
}

// ClaveInstalacion: iris:instalacion:<orden_id> (activar-instalacion del cierre, §3).
func ClaveInstalacion(orden int64) string { return "iris:instalacion:" + strconv.FormatInt(orden, 10) }

// conContrasenaTV: operaciones cuyo depósito puede llevar la contraseña de TV.
func conContrasenaTV(operacion string) bool {
	return operacion == OpAprovisionar || operacion == OpActivarInstalacion || operacion == OpReintentarIPTV
}

// LeerTransitoDeOrden abre un depósito de una orden por su id (fuera de un pendiente: el que guarda
// campo con las credenciales de TV que escribió el técnico). errVencido si ya se borró.
func LeerTransitoDeOrden(ctx context.Context, q pendientesbd.DBTX, cif *nucleo.Cifrador, id uuid.UUID, orden int64, empresa *int64) (Transito, error) {
	var d Transito
	f, err := pendientesbd.New(q).LeerTransito(ctx, id)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && (f.Cifrado == nil || f.LlaveCifrada == nil)) {
		return d, ErrTransitoVencido
	}
	if err != nil {
		return d, err
	}
	if cif == nil {
		return d, errors.New("sin IRIS_CLAVE_CIFRADO para abrir el depósito de tránsito")
	}
	if f.Entidad != EntidadTransitoOrden || f.OrdenID != orden {
		return d, errors.New("el depósito de tránsito no es de la orden")
	}
	ad := DatosAsociadosTransito(f.ID, orden, empresa)
	llave, err := cif.Descifrar(f.LlaveCifrada, ad)
	if err != nil {
		return d, errors.New("no se pudo abrir la llave del depósito de tránsito")
	}
	defer clear(llave)
	plano, err := abrir(llave, f.Cifrado, ad)
	if err != nil {
		return d, errors.New("no se pudo descifrar el depósito de tránsito")
	}
	defer clear(plano)
	return d, json.Unmarshal(plano, &d)
}

// ErrTransitoVencido: el depósito ya se borró (entregado, cancelado o a los 7 días).
var ErrTransitoVencido = errVencido

// BorrarTransitoID borra un depósito por su id (contenido y llave). Sin efecto si ya estaba borrado.
func BorrarTransitoID(ctx context.Context, q pendientesbd.DBTX, id uuid.UUID, motivo string, ahora time.Time) error {
	return pendientesbd.New(q).BorrarTransito(ctx, pendientesbd.BorrarTransitoParams{ID: id, Ahora: &ahora, Motivo: &motivo})
}

// tvDeCierre: lo que campo dejó para el activar-instalacion de un cierre en modo «al cerrar» con TV
// (campo.tv_intentos con la clave del cierre y campo.tv_ordenes con el depósito del técnico).
type tvDeCierre struct {
	usuario    *string
	transitoID *uuid.UUID
	estado     string
}

// MotivoTVSinActivacion: el cierre tenía un intento de TV pero su plan no lleva activar-instalacion
// (integracion.pendiente_omitido): campo lo descarta y borra la copia de la contraseña.
const MotivoTVSinActivacion = "tv_sin_activar_instalacion"

// leerTVDeCierre: el intento de TV del cierre (origen cierre) con su estado. nil = el cierre no manda
// `iptv` (sin TV o sin capacidades.iptv).
func leerTVDeCierre(ctx context.Context, q pendientesbd.DBTX, orden string) (*tvDeCierre, error) {
	id, err := strconv.ParseInt(orden, 10, 64)
	if err != nil {
		return nil, nil
	}
	var r tvDeCierre
	err = q.QueryRow(ctx, `SELECT i.usuario, o.transito_id, i.estado FROM campo.tv_intentos i
		LEFT JOIN campo.tv_ordenes o ON o.orden_id = i.orden_id
		WHERE (i.idempotency_key = $1 OR starts_with(i.idempotency_key, $1 || ':')) AND i.origen = 'cierre' ORDER BY i.intento DESC LIMIT 1`, ClaveInstalacion(id)).Scan(&r.usuario, &r.transitoID, &r.estado)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &r, nil
}

// conTVDeCierre agrega `iptv` al activar-instalacion del cierre (0.17.0 §3 y §12.2) y, si el técnico
// escribió la contraseña, la pasa del depósito de campo a uno del pendiente (el de campo se borra).
//
// El mismo suscriptor decide lo contrario: si el cierre dejó un intento de TV y el plan no lleva
// activar-instalacion, lo avisa (tvSinActivacion). Un intento que ya no está pendiente no se pierde en
// silencio: queda en el log y en la auditoría.
func (m *Modulo) conTVDeCierre(ctx context.Context, t *auditoria.Tx, o OrdenCerrada, planes []plan) error {
	tv, err := leerTVDeCierre(ctx, t, string(o.OrdenID))
	if err != nil || tv == nil {
		return err
	}
	conPlan := false
	for i := range planes {
		p := &planes[i]
		if p.operacion != OpActivarInstalacion || p.incompleto != "" {
			continue
		}
		conPlan = true
		if tv.estado == "descartada" {
			slog.WarnContext(ctx, "pendientes: el intento de TV del cierre ya se descartó; activar-instalacion sale sin iptv", "orden", o.OrdenID)
			t.Anotar(map[string]any{"tv_del_cierre": tv.estado})
			continue
		}
		if tv.estado != "pendiente" {
			continue // ya salió (orden.cerrada repetido: la cola no duplica)
		}
		iptv := map[string]any{}
		if tv.usuario != nil {
			iptv["usuario"] = *tv.usuario
		}
		p.payload["iptv"] = iptv
		if tv.transitoID == nil {
			continue
		}
		orden, _ := strconv.ParseInt(string(o.OrdenID), 10, 64)
		d, err := LeerTransitoDeOrden(ctx, t, m.cfg.Cifrador, *tv.transitoID, orden, o.EmpresaID)
		if errors.Is(err, errVencido) {
			continue // se borró (7 días): Argos usa o genera la contraseña
		}
		if err != nil {
			return err
		}
		if c, ok := d.Campos[CampoContrasenaTV]; ok {
			p.transito = &Transito{Campos: map[string]any{CampoContrasenaTV: c}}
			p.transitoOrigen = tv.transitoID
		}
	}
	if !conPlan {
		return m.tvSinActivacion(ctx, t, string(o.OrdenID))
	}
	return nil
}

// tvSinActivacion: el cierre dejó un intento de TV pendiente y la cola no manda activar-instalacion (sin
// plan, sin conector o incompleto): integracion.pendiente_omitido con MotivoTVSinActivacion. Campo lo
// consume, descarta el intento y borra la copia de la contraseña.
func (m *Modulo) tvSinActivacion(ctx context.Context, t *auditoria.Tx, orden string) error {
	tv, err := leerTVDeCierre(ctx, t, orden)
	if err != nil || tv == nil || tv.estado != "pendiente" {
		return err
	}
	return t.Emitir(EventoOmitido, eventoOmitido{OrdenID: orden, Motivo: MotivoTVSinActivacion, Operaciones: []string{OpActivarInstalacion}})
}

// adjuntarTransito guarda el depósito del plan y lo apunta desde el pendiente recién creado; borra el
// depósito de origen (el de campo).
func (m *Modulo) adjuntarTransito(ctx context.Context, t *auditoria.Tx, f pendientesbd.IntegracionPendiente, p plan, empresa *int64, ahora time.Time) error {
	if p.transito == nil {
		return nil
	}
	orden, err := strconv.ParseInt(f.EntidadID, 10, 64)
	if err != nil {
		return nil
	}
	id, err := GuardarTransito(ctx, t, m.cfg.Cifrador, empresa, orden, *p.transito, ahora)
	if err != nil {
		return err
	}
	if _, err := t.Exec(ctx, `UPDATE integracion.pendientes SET transito_id = $2 WHERE id = $1`, f.ID, id); err != nil {
		return err
	}
	if p.transitoOrigen != nil {
		return BorrarTransitoID(ctx, t, *p.transitoOrigen, "entregado", ahora)
	}
	return nil
}

// reenvioSinCredencialesTV: Argos rechazó las credenciales de TV de un pedido que también activa
// Internet (aprovisionar o activar-instalacion). Se reenvía con `iptv: {}` (o sin `iptv` con
// servicio_sin_iptv), otra clave y el depósito sin la contraseña (la clave Wi-Fi sigue).
func (m *Modulo) reenvioSinCredencialesTV(ctx context.Context, t *auditoria.Tx, f pendientesbd.IntegracionPendiente,
	ahora time.Time) (pendientesbd.IntegracionPendiente, *pendientesbd.IntegracionPendiente, error) {
	codigo := deref(f.CodigoError)
	if f.Estado != EstadoFallidoNegocio || (f.Operacion != OpAprovisionar && f.Operacion != OpActivarInstalacion) ||
		(codigo != CodigoIPTVUsuarioOcupado && codigo != CodigoCredencialesInvalidas && codigo != CodigoServicioSinIPTV) ||
		f.ReemplazadoPor != nil || !ConservaContrasenaTV(f.IdempotencyKey) {
		// Una vez: el reenvío sin Wi-Fi (<clave>:sin-wifi) sí puede seguir con este (M4).
		return f, nil, nil
	}
	var cuerpo map[string]any
	dec := json.NewDecoder(bytes.NewReader(f.Payload))
	dec.UseNumber()
	if dec.Decode(&cuerpo) != nil {
		return f, nil, nil
	}
	if _, ok := cuerpo["iptv"]; !ok {
		return f, nil, nil
	}
	sufijo := SufijoTVGenerada
	if codigo == CodigoServicioSinIPTV {
		delete(cuerpo, "iptv")
		sufijo = SufijoSinTV
	} else {
		cuerpo["iptv"] = map[string]any{}
	}
	b, err := json.Marshal(cuerpo)
	if err != nil {
		return f, nil, err
	}
	// El depósito del reenvío: el mismo sin la contraseña de TV (la clave Wi-Fi, si la hay, sigue).
	transito, err := m.transitoSin(ctx, t, f, CampoContrasenaTV)
	if err != nil {
		return f, nil, err
	}
	q := pendientesbd.New(t)
	n, err := q.InsertarPendiente(ctx, pendientesbd.InsertarPendienteParams{
		EmpresaID: f.EmpresaID, Sistema: f.Sistema, Operacion: f.Operacion, IdempotencyKey: f.IdempotencyKey + sufijo,
		Entidad: f.Entidad, EntidadID: f.EntidadID, Metodo: f.Metodo, Ruta: f.Ruta, Payload: b, DependeDe: []int64{},
		Estado: EstadoPendiente, ProximoIntento: ahora, EventoID: f.EventoID, Actor: f.Actor, TecnicoUsuarioID: f.TecnicoUsuarioID,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return f, nil, nil
	}
	if err != nil {
		return f, nil, err
	}
	if transito != nil {
		if err := m.adjuntarTransito(ctx, t, n, plan{transito: transito}, f.EmpresaID, ahora); err != nil {
			return f, nil, err
		}
	}
	if err := q.EnlazarReemplazo(ctx, pendientesbd.EnlazarReemplazoParams{De: f.ID, ID: n.ID}); err != nil {
		return f, nil, err
	}
	if err := q.MarcarReemplazado(ctx, pendientesbd.MarcarReemplazadoParams{Por: n.ID, ID: f.ID}); err != nil {
		return f, nil, err
	}
	if f, err = q.PendientePorID(ctx, f.ID); err != nil {
		return f, nil, err
	}
	t.RegistrarCambios("pendiente", n.ID, nil, map[string]any{"operacion": n.Operacion, "estado": n.Estado,
		"idempotency_key": n.IdempotencyKey, "reemplazo_de": f.ID, "credenciales_tv": codigo})
	slog.WarnContext(ctx, "pendientes: Argos rechazó las credenciales de TV; se reenvía sin ellas", "pendiente", f.ID, "reemplazo", n.ID, "codigo", codigo)
	return f, &n, nil
}

// transitoSin: el depósito de un pendiente sin un campo, para su reenvío (nil si no queda nada).
func (m *Modulo) transitoSin(ctx context.Context, t *auditoria.Tx, f pendientesbd.IntegracionPendiente, campo string) (*Transito, error) {
	if !f.TransitoID.Valid {
		return nil, nil
	}
	d, err := m.leerTransito(ctx, pendientesbd.New(t), f)
	if errors.Is(err, errVencido) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	delete(d.Campos, campo)
	if len(d.Campos) == 0 && len(d.Fotos) == 0 {
		return nil, nil
	}
	return &d, nil
}

// CierreActivaInstalacion: el cierre de una instalación exitosa manda activar-instalacion (la misma
// regla del plan de la cola: modo «al cerrar», sin un intento de activación vivo o listo). Campo la usa
// para decidir el intento de TV del cierre en el mismo lugar que el plan.
func CierreActivaInstalacion(modo, estado string) bool {
	return !(&ActivacionCerrada{Modo: modo, Estado: estado}).porAprovisionar()
}

// ContrasenaTVVencida: el pendiente (aprovisionar, activar-instalacion o reintentar-iptv) tenía depósito
// y se borró antes de mandarse (7 días, o 24 h agotado): salió sin la contraseña de TV.
func ContrasenaTVVencida(ctx context.Context, q pendientesbd.DBTX, reg Registro) (bool, error) {
	if !conContrasenaTV(reg.Operacion) {
		return false, nil
	}
	var vencida bool
	err := q.QueryRow(ctx, `SELECT coalesce(d.motivo_borrado = 'vencido', false) FROM integracion.pendientes p
		JOIN integracion.datos_transito d ON d.id = p.transito_id WHERE p.id = $1`, reg.ID).Scan(&vencida)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	return vencida, err
}

// claveWifiRequerida: el aprovisionar lleva Wi-Fi con una clave escrita por el técnico (la de su intento
// de activación, campo.activaciones.con_clave_wifi). Sin ella, un depósito vencido solo traía la
// contraseña de TV, que nunca bloquea Internet. Ante la duda (sin el intento), se exige.
func claveWifiRequerida(ctx context.Context, q pendientesbd.DBTX, f pendientesbd.IntegracionPendiente) bool {
	if f.Operacion != OpAprovisionar {
		return true
	}
	var cuerpo map[string]any
	if json.Unmarshal(f.Payload, &cuerpo) == nil {
		if w, ok := cuerpo["wifi"]; ok && w == nil {
			return false // el reenvío sin el Wi-Fi (o una activación sin él)
		}
	}
	orden, err := strconv.ParseInt(f.EntidadID, 10, 64)
	if err != nil || q == nil {
		return true
	}
	var conClave bool
	// La clave del intento sigue a los reenvíos de la cola (<clave>:sin-wifi, :tv-generada…): una es
	// prefijo de la otra.
	err = q.QueryRow(ctx, `SELECT con_clave_wifi FROM campo.activaciones WHERE orden_id = $1
		AND (starts_with($2, idempotency_key) OR starts_with(idempotency_key, $2)) ORDER BY intento DESC LIMIT 1`, orden, f.IdempotencyKey).Scan(&conClave)
	if err != nil {
		return true
	}
	return conClave
}
