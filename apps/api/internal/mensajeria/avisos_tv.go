package mensajeria

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"strings"

	"github.com/google/uuid"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/pendientes"
	mensajeriabd "github.com/HCDestroyer/iris/apps/api/internal/mensajeria/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
)

// Credenciales de TV al cliente (contrato argosisp.md 0.17.0 §4.3 y §12.2, B38). Con
// entrega_credenciales = iris y las credenciales escritas por el técnico, campo emite
// orden.tv_credenciales_por_enviar cuando la TV queda lista; aquí se pide el aviso credenciales_tv por
// WhatsApp con las reglas de siempre (permiso de contacto, baja, plantilla aprobada).
//
// La contraseña nunca se guarda en el aviso: su variable contrasena_tv guarda una referencia al
// depósito cifrado de la orden ("tv:<uuid>:<orden_id>"), que se abre solo al armar el envío hacia Meta
// y se borra cuando el aviso termina (enviado, fallido o bloqueado). Nunca va en eventos ni logs.

// PlantillaCredencialesTV: el aviso con el usuario y la contraseña de TV (interna: solo la pide Iris).
const PlantillaCredencialesTV = "credenciales_tv" //nolint:gosec // código de plantilla, no una credencial

// EntradaCredencialesTV es el payload de orden.tv_credenciales_por_enviar.
type EntradaCredencialesTV struct {
	OrdenID    int64     `json:"orden_id"`
	EmpresaID  *int64    `json:"empresa_id"`
	ClienteID  *int64    `json:"cliente_id"`
	ServicioID *int64    `json:"servicio_id"`
	TransitoID uuid.UUID `json:"transito_id"`
	// Usuario: el usuario de TV que confirmó Nodo (si el técnico solo escribió la contraseña).
	Usuario        *string `json:"usuario"`
	IdempotencyKey string  `json:"idempotency_key"`
}

// referenciaTV arma el valor de contrasena_tv guardado en el aviso.
func referenciaTV(transito uuid.UUID, orden int64) string {
	return "tv:" + transito.String() + ":" + strconv.FormatInt(orden, 10)
}

// leerReferenciaTV separa la referencia; ok = tiene la forma.
func leerReferenciaTV(v string) (uuid.UUID, int64, bool) {
	partes := strings.Split(v, ":")
	if len(partes) != 3 || partes[0] != "tv" {
		return uuid.Nil, 0, false
	}
	id, err := uuid.Parse(partes[1])
	if err != nil {
		return uuid.Nil, 0, false
	}
	orden, err := strconv.ParseInt(partes[2], 10, 64)
	if err != nil || orden <= 0 {
		return uuid.Nil, 0, false
	}
	return id, orden, true
}

// AvisarCredencialesTV pide el aviso (actor sistema). Una clave por orden e intento: un evento repetido
// no manda otro. Si el aviso nace bloqueado, la copia de las credenciales se borra ya.
func (m *Modulo) AvisarCredencialesTV(ctx context.Context, in EntradaCredencialesTV) error {
	if in.OrdenID <= 0 || in.EmpresaID == nil || in.ClienteID == nil || in.TransitoID == uuid.Nil || in.IdempotencyKey == "" {
		return nil
	}
	bd := nucleo.BDDe(ctx)
	ya, err := mensajeriabd.New(bd).AvisoSistemaExiste(ctx, in.IdempotencyKey)
	if err != nil || ya {
		return err
	}
	d, err := pendientes.LeerTransitoDeOrden(ctx, bd, m.cfg.Cifrador, in.TransitoID, in.OrdenID, in.EmpresaID)
	if errors.Is(err, pendientes.ErrTransitoVencido) {
		return nil // la orden se cerró antes (el técnico las entrega en persona)
	}
	if err != nil {
		return err
	}
	vars := map[string]string{}
	if u, ok := d.Campos["usuario"].(string); ok && u != "" {
		vars["usuario_tv"] = u
	} else if in.Usuario != nil && *in.Usuario != "" {
		vars["usuario_tv"] = *in.Usuario
	} else {
		// Sin el usuario no se puede mandar: el técnico las entrega en persona.
		return pendientes.BorrarTransitoID(ctx, bd, in.TransitoID, "cancelado", m.ahora())
	}
	r, err := m.EnviarAviso.Ejecutar(ctx, EntradaAviso{EmpresaID: *in.EmpresaID, ClienteID: *in.ClienteID, ServicioID: in.ServicioID,
		Plantilla: PlantillaCredencialesTV, Variables: vars, CanalPreferido: CanalWhatsApp, Prioridad: "normal", IdempotencyKey: in.IdempotencyKey,
		credencialesTV: referenciaTV(in.TransitoID, in.OrdenID)})
	var p *nucleo.Problema
	if errors.As(err, &p) && p.Status < 500 {
		// Un cliente fuera de la empresa o una plantilla sin aprobar no se arreglan reintentando.
		return pendientes.BorrarTransitoID(ctx, bd, in.TransitoID, "cancelado", m.ahora())
	}
	if err != nil {
		return err
	}
	if r.Estado != EstadoEnCola {
		return pendientes.BorrarTransitoID(ctx, bd, in.TransitoID, "cancelado", m.ahora())
	}
	return nil
}

// abrirCredencialesTV cambia la referencia de contrasena_tv por la contraseña, solo para el envío.
func (m *Modulo) abrirCredencialesTV(ctx context.Context, q mensajeriabd.DBTX, a mensajeriabd.MensajeriaAviso, vars map[string]string) error {
	id, orden, ok := leerReferenciaTV(vars["contrasena_tv"])
	if !ok {
		return pendientes.ErrTransitoVencido
	}
	empresa := a.EmpresaID
	d, err := pendientes.LeerTransitoDeOrden(ctx, q, m.cfg.Cifrador, id, orden, &empresa)
	if err != nil {
		return err
	}
	c, ok := d.Campos["contrasena"].(string)
	if !ok || c == "" {
		return pendientes.ErrTransitoVencido
	}
	vars["contrasena_tv"] = c
	if u, ok := d.Campos["usuario"].(string); ok && u != "" {
		vars["usuario_tv"] = u
	}
	return nil
}

// borrarCredencialesTV borra la copia de las credenciales cuando el aviso termina.
func (m *Modulo) borrarCredencialesTV(ctx context.Context, t *auditoria.Tx, a mensajeriabd.MensajeriaAviso) error {
	if a.Plantilla != PlantillaCredencialesTV {
		return nil
	}
	vars := map[string]string{}
	if json.Unmarshal(a.Variables, &vars) != nil {
		return nil
	}
	id, _, ok := leerReferenciaTV(vars["contrasena_tv"])
	if !ok {
		return nil
	}
	return pendientes.BorrarTransitoID(ctx, t, id, "entregado", m.ahora())
}

// SuscribirCredencialesTV: el worker pide los avisos con las credenciales de TV.
func (m *Modulo) SuscribirCredencialesTV(bus *integracion.Bus, bd nucleo.BD) {
	bus.Suscribir("mensajeria.credenciales_tv", "orden.tv_credenciales_por_enviar", func(ctx context.Context, e integracion.Evento) error {
		var in EntradaCredencialesTV
		if err := json.Unmarshal(e.Payload, &in); err != nil {
			return nil
		}
		return m.AvisarCredencialesTV(ctxSistema(ctx, bd), in)
	})
}
