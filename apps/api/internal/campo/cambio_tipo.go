package campo

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/danielgtaylor/huma/v2"
	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	campobd "github.com/HCDestroyer/iris/apps/api/internal/campo/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/argos"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/pendientes"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
)

// Cambio de tipo de servicio (contrato argosisp.md 0.15.1 §13.4, A56 / B36). «Cambiar tipo de
// servicio» en la ficha del cliente o del servicio (permiso ordenes.crear_cambio_tipo) abre una orden
// cambio_tipo con el plan destino y su precio a la vista de quien lo pide (los da Argos: Iris no calcula montos; el precio nuevo se factura desde el
// siguiente periodo, sin prorrateo; el técnico nunca ve el precio). Si el cambio agrega internet o IPTV
// que el servicio no tenía, el cuerpo lleva router_id: el que elige el técnico en la visita
// (orden.fijar_router_cambio, también sin señal) o, si no, el actual del servicio. Al cerrar la orden
// con éxito, la cola lee el servicio (GET /servicios/:id) y, según el estado que da Argos, llama:
//
//   - servicio activo (o en cualquier estado que no sea pendiente): POST /servicios/:id/cambiar-tipo
//     con Idempotency-Key iris:tipo:<orden_id>:<cambio_id>. Su `version` es la del servicio, leída de
//     la lectura recién hecha (nunca una vieja ni adivinada). Otro estado que activo responde 422 servicio_no_activo y se muestra;
//   - servicio pendiente_instalacion: POST /servicios/:id/cambiar-plan entre tipos (§3.4.5), con
//     iris:plan:<orden_id>:<cambio_id> y motivo otro.
//
// Los 422 (router_requerido, servicio_no_activo, plan_no_permitido…) y el 409 conflicto_version son de
// negocio: no se reintentan solos, quedan en la orden y en la cola para el supervisor. «Reintentar» un
// cambiar-tipo rechazado no repite el cuerpo viejo: lee otra vez el servicio y manda un cambiar-tipo
// nuevo con la version actual y el <cambio_id> siguiente (pendientes.reenviarCambioTipo). El cable lo enciende o
// lo corta Argos por SmartOLT; si no puede, pide la orden de corte manual de §13.2 (corte_manual.go).
// Todo depende del contrato acordado ≥ 0.15.1: con uno anterior, el cambio lo hace una persona en Argos.

// tipoCambioTipo es el código del tipo de orden.
const tipoCambioTipo = "cambio_tipo"

// OpFijarRouterCambio es la operación del lote con la que el técnico elige el router.
const OpFijarRouterCambio = "orden.fijar_router_cambio"

// Eventos del cambio de tipo (contratos/eventos.md). Nunca el precio ni datos del cliente.
const (
	EventoCambioTipoPedido  = "orden.cambio_tipo_pedido"
	EventoCambioTipoRouter  = "orden.cambio_tipo_router_fijado"
	EventoCambioTipoEnviado = "orden.cambio_tipo_enviado"
)

// Motivos de cambiar-tipo (§13.4).
const (
	MotivoAgregarInternet = "agregar_internet"
	MotivoAgregarCable    = "agregar_cable"
	MotivoQuitarInternet  = "quitar_internet"
	MotivoQuitarCable     = "quitar_cable"
	MotivoCambioOtro      = "otro"
)

// Motivos por los que no se puede pedir el cambio (opciones).
const (
	MotivoContratoAnterior    = "contrato_anterior"
	MotivoServicioDesconocido = "servicio_desconocido"
	MotivoServicioRetirado    = "servicio_retirado"
	MotivoCambioAbierto       = "cambio_abierto"
)

// Estados del envío a Argos que muestra la orden.
const (
	EnvioCambioSinEnviar = "sin_enviar"
	EnvioCambioEnCola    = "en_cola"
	EnvioCambioHecho     = "hecho"
	EnvioCambioRechazado = "rechazado"
	EnvioCambioResuelto  = "resuelto_manual"
)

// PlanesCambioTipo lee de Argos los planes para el cambio de tipo (argos.Modulo.PlanesCambioTipo).
type PlanesCambioTipo interface {
	PlanesCambioTipo(ctx context.Context, tipo string) ([]argos.PlanCambioTipo, error)
}

var (
	rePrecioArgos = regexp.MustCompile(`^-?[0-9]{1,12}(\.[0-9]{1,6})?$`)
	reMoneda      = regexp.MustCompile(`^[A-Z]{3}$`)
)

// --- Componentes y motivos -------------------------------------------------------------------

// componentesDe: los componentes de un servicio o plan (§13.1). Sin componentes, los del tipo: cable,
// iptv o internet; mixto, internet y cable; un tipo ausente o desconocido cuenta como internet (A1).
func componentesDe(tipo *string, componentes []string) []string {
	if len(componentes) > 0 {
		return componentes
	}
	if tipo == nil {
		return []string{argos.TipoInternet}
	}
	switch *tipo {
	case argos.TipoCable, argos.TipoIPTV, argos.TipoInternet:
		return []string{*tipo}
	case argos.TipoMixto:
		return []string{argos.TipoInternet, argos.TipoCable}
	}
	return []string{argos.TipoInternet}
}

func mismosComponentes(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for _, x := range a {
		if !slices.Contains(b, x) {
			return false
		}
	}
	return true
}

// motivosCambio: los motivos de cambiar-tipo que describen el cambio (el primero es el sugerido) y
// siempre «otro» al final. Agregar IPTV no tiene motivo propio en §13.4: va como otro.
func motivosCambio(actual, destino []string) []string {
	m := []string{}
	agrega := func(c string) bool { return slices.Contains(destino, c) && !slices.Contains(actual, c) }
	quita := func(c string) bool { return slices.Contains(actual, c) && !slices.Contains(destino, c) }
	if agrega(argos.TipoInternet) {
		m = append(m, MotivoAgregarInternet)
	}
	if agrega(argos.TipoCable) {
		m = append(m, MotivoAgregarCable)
	}
	if quita(argos.TipoInternet) {
		m = append(m, MotivoQuitarInternet)
	}
	if quita(argos.TipoCable) {
		m = append(m, MotivoQuitarCable)
	}
	return append(m, MotivoCambioOtro)
}

// requiereRouter: el destino agrega internet o IPTV que el servicio no tenía (§13.4 y §3.4.5: entonces
// el cuerpo lleva router_id), aunque el servicio ya tenga red (p. ej. de internet a internet e IPTV). Va
// el router elegido o, si no, el actual del servicio; sin ninguno, lo elige el técnico.
func requiereRouter(actual, destino []string) bool {
	agrega := func(c string) bool { return slices.Contains(destino, c) && !slices.Contains(actual, c) }
	return agrega(argos.TipoInternet) || agrega(argos.TipoIPTV)
}

// --- Salidas ---------------------------------------------------------------------------------

// ServicioCambioTipo es el servicio tal como lo tiene Iris en la instantánea de Argos.
type ServicioCambioTipo struct {
	ID           int64    `json:"id"`
	ClienteID    int64    `json:"clienteId"`
	Estado       string   `json:"estado" doc:"Estado en Argos (activo, pendiente_instalacion, suspendido…): activo usa cambiar-tipo; pendiente_instalacion, cambiar-plan"`
	TipoServicio string   `json:"tipoServicio" enum:"internet,cable,iptv,mixto,otro," doc:"Vacío si Argos no lo informó (cuenta como internet)"`
	Componentes  []string `json:"componentes"`
	PlanID       *int64   `json:"planId" nullable:"true"`
	PlanNombre   string   `json:"planNombre"`
	RouterID     *int64   `json:"routerId" nullable:"true"`
	RouterNombre string   `json:"routerNombre"`
}

// PlanCambioTipo es un plan destino posible.
type PlanCambioTipo struct {
	ID             int64    `json:"id"`
	Nombre         string   `json:"nombre"`
	Precio         *string  `json:"precio" nullable:"true" doc:"Precio mensual como lo da Argos (texto decimal, con IVA). Se factura desde el siguiente periodo, sin prorrateo"`
	Moneda         *string  `json:"moneda" nullable:"true"`
	TipoServicio   string   `json:"tipoServicio" enum:"internet,cable,iptv,mixto,otro,"`
	Componentes    []string `json:"componentes"`
	RequiereRouter bool     `json:"requiereRouter" doc:"Agrega internet o IPTV a un servicio que no lo tenía: el técnico elige el router en la visita"`
	Motivos        []string `json:"motivos" doc:"Motivos de cambiar-tipo que describen el cambio (el primero es el sugerido); otro siempre al final"`
}

// RouterCambioTipo es un router de la instantánea que se puede elegir.
type RouterCambioTipo struct {
	ID     int64  `json:"id"`
	Nombre string `json:"nombre"`
	DeZona bool   `json:"deZona" doc:"Es de la zona del servicio (van primero)"`
}

// OrdenAbiertaCambio: la orden cambio_tipo que el servicio ya tiene abierta.
type OrdenAbiertaCambio struct {
	ID     int64  `json:"id"`
	Numero string `json:"numero"`
}

// OpcionesCambioTipo es lo que el panel necesita para pedir el cambio.
type OpcionesCambioTipo struct {
	Disponible   bool                `json:"disponible"`
	Motivo       *string             `json:"motivo" nullable:"true" enum:"contrato_anterior,sin_conector,argos_no_disponible,servicio_desconocido,servicio_retirado,cambio_abierto" doc:"Por qué no se puede pedir: contrato_anterior (Argos o Iris en una versión anterior a la 0.15.1: el cambio lo hace una persona en Argos), sin_conector, argos_no_disponible (no se pudieron leer los planes), servicio_desconocido, servicio_retirado o cambio_abierto (ya hay una orden de cambio de tipo abierta)"`
	Servicio     *ServicioCambioTipo `json:"servicio,omitempty"`
	OrdenAbierta *OrdenAbiertaCambio `json:"ordenAbierta,omitempty"`
	Planes       []PlanCambioTipo    `json:"planes" doc:"Planes activos de Argos de otro tipo que el actual"`
	Routers      []RouterCambioTipo  `json:"routers" doc:"Routers de la empresa (y compartidos) para un plan que requiere router"`
}

// EnvioCambioTipo es el estado del envío a Argos.
type EnvioCambioTipo struct {
	Estado      string  `json:"estado" enum:"sin_enviar,en_cola,hecho,rechazado,resuelto_manual" doc:"sin_enviar (la orden no se ha cerrado con éxito), en_cola (en la cola de pendientes, también reintentando), hecho, rechazado (Argos lo rechazó: no se reintenta solo) o resuelto_manual"`
	Operacion   *string `json:"operacion" nullable:"true" enum:"cambiar_tipo,cambiar_plan"`
	PendienteID *int64  `json:"pendienteId" nullable:"true" doc:"El pendiente en Integraciones → Pendientes"`
	Codigo      *string `json:"codigo" nullable:"true" doc:"Código del error de Argos (router_requerido, servicio_no_activo, plan_no_permitido, conflicto_version…)"`
	Detalle     *string `json:"detalle" nullable:"true" doc:"El detail de Argos o el resumen del último fallo"`
}

// CambioTipoOrden es el cambio pedido en una orden cambio_tipo.
type CambioTipoOrden struct {
	ServicioID          int64              `json:"servicioId"`
	TipoActual          string             `json:"tipoActual" enum:"internet,cable,iptv,mixto,otro,"`
	ComponentesActuales []string           `json:"componentesActuales"`
	PlanActualNombre    string             `json:"planActualNombre"`
	PlanID              int64              `json:"planId"`
	PlanNombre          string             `json:"planNombre"`
	Precio              *string            `json:"precio" nullable:"true" doc:"El precio que dio Argos al pedirlo; Argos lo factura desde el siguiente periodo, sin prorrateo. Solo en GET /ordenes/{id} con ordenes.crear_cambio_tipo: nunca al técnico ni en el paquete de campo"`
	Moneda              *string            `json:"moneda" nullable:"true"`
	TipoDestino         string             `json:"tipoDestino" enum:"internet,cable,iptv,mixto,otro,"`
	ComponentesDestino  []string           `json:"componentesDestino"`
	Motivo              string             `json:"motivo" enum:"agregar_internet,agregar_cable,quitar_internet,quitar_cable,otro"`
	MotivoTexto         *string            `json:"motivoTexto" nullable:"true"`
	RequiereRouter      bool               `json:"requiereRouter"`
	RouterID            *int64             `json:"routerId" nullable:"true"`
	RouterNombre        string             `json:"routerNombre"`
	RouterActualID      *int64             `json:"routerActualId" nullable:"true" doc:"Solo si el cambio requiere router: el router actual del servicio, que se manda si no se elige otro"`
	RouterActualNombre  string             `json:"routerActualNombre"`
	Routers             []RouterCambioTipo `json:"routers" doc:"Solo si requiere router y la orden sigue abierta: los que el técnico puede elegir (también sin señal)"`
	Envio               EnvioCambioTipo    `json:"envio"`
	Version             int32              `json:"version" doc:"Versión del cambio (sube al fijar el router y al enviarlo)"`
}

// --- Entradas --------------------------------------------------------------------------------

// EntradaOpcionesCambioTipo: GET /ordenes/cambio-tipo/opciones.
type EntradaOpcionesCambioTipo struct {
	ClienteID  int64 `query:"clienteId" minimum:"1" required:"true"`
	ServicioID int64 `query:"servicioId" minimum:"1" required:"true"`
}

// EntradaCrearCambioTipo: POST /ordenes/cambio-tipo.
type EntradaCrearCambioTipo struct {
	ClienteID   int64   `json:"clienteId" minimum:"1"`
	ServicioID  int64   `json:"servicioId" minimum:"1"`
	PlanID      int64   `json:"planId" minimum:"1" doc:"Plan destino de Argos (de opciones.planes)"`
	Motivo      string  `json:"motivo,omitempty" enum:"agregar_internet,agregar_cable,quitar_internet,quitar_cable,otro" doc:"Por defecto, el sugerido del plan"`
	MotivoTexto *string `json:"motivoTexto,omitempty" minLength:"3" maxLength:"500" doc:"Obligatorio con otro"`
	RouterID    *int64  `json:"routerId,omitempty" minimum:"1" doc:"Solo si el plan requiere router; si no, lo elige el técnico en la visita"`
	Descripcion string  `json:"descripcion,omitempty" maxLength:"2000" doc:"Notas para el técnico"`
	// ClaveIdempotencia la pone el handler.
	ClaveIdempotencia string `json:"-"`
	// plan: el plan destino leído de Argos antes de la transacción.
	plan *argos.PlanCambioTipo
}

// EntradaFijarRouterCambio: orden.fijar_router_cambio y POST /ordenes/{id}/cambio-tipo/router.
type EntradaFijarRouterCambio struct {
	ID       int64   `json:"-"`
	RouterID int64   `json:"routerId" minimum:"1" doc:"Router de la instantánea de Argos (cambioTipo.routers)"`
	Version  *int32  `json:"version,omitempty" minimum:"1" doc:"Versión de la orden (panel); el lote usa la de la operación"`
	Sync     *OpSync `json:"-"`
}

func (e EntradaFijarRouterCambio) ordenID() int64 { return e.ID }

// --- Opciones --------------------------------------------------------------------------------

// asegurarServicio deja el cliente y el servicio en la instantánea (fuera de la transacción), como al
// crear una orden.
func (m *Modulo) asegurarServicio(ctx context.Context, cliente, servicio int64) error {
	if !contexto.PermisosDe(ctx).Tiene(string(nucleo.PermOrdenesCrearCambioTipo)) {
		// Sin el permiso no se consulta a Argos (ni la instantánea ni los planes).
		return nucleo.Prohibido("")
	}
	if m.cfg.AsegurarArgos == nil || !contexto.ActorDe(ctx).EsUsuario() {
		return nil
	}
	return m.cfg.AsegurarArgos(ctx, cliente, &servicio)
}

// OpcionesCambioTipo: el servicio, si se puede pedir el cambio y los planes destino con su precio.
func (m *Modulo) OpcionesCambioTipo(ctx context.Context, in EntradaOpcionesCambioTipo) (OpcionesCambioTipo, error) {
	if err := m.asegurarServicio(ctx, in.ClienteID, in.ServicioID); err != nil {
		return OpcionesCambioTipo{}, err
	}
	r, err := m.opcionesCambio.Ejecutar(ctx, in)
	if err != nil || !r.Disponible {
		return r, err
	}
	if m.cfg.PlanesCambio == nil {
		r.Disponible, r.Motivo = false, ptr(MotivoSinConector)
		return r, nil
	}
	ps, err := m.cfg.PlanesCambio.PlanesCambioTipo(ctx, "")
	if err != nil {
		r.Disponible, r.Motivo = false, ptr(MotivoArgosNoDisponible)
		if errors.Is(err, argos.ErrInventarioNoDisponible) {
			r.Motivo = ptr(MotivoSinConector)
		}
		return r, nil
	}
	actual := r.Servicio.Componentes
	for _, p := range ps {
		tipo, comps := argos.NormalizarTipo(p.TipoServicio, p.Componentes)
		destino := componentesDe(tipo, comps)
		if mismosComponentes(actual, destino) {
			continue // el mismo tipo: eso es un cambio de plan, no de tipo
		}
		r.Planes = append(r.Planes, PlanCambioTipo{ID: p.ID, Nombre: p.Nombre, Precio: p.Precio.Texto(), Moneda: p.Moneda,
			TipoServicio: argos.TipoVisible(tipo), Componentes: destino, RequiereRouter: requiereRouter(actual, destino),
			Motivos: motivosCambio(actual, destino)})
	}
	return r, nil
}

func (m *Modulo) nuevoOpcionesCambio() *auditoria.Caso[EntradaOpcionesCambioTipo, OpcionesCambioTipo] {
	return auditoria.Nuevo(auditoria.Caso[EntradaOpcionesCambioTipo, OpcionesCambioTipo]{
		Accion: "ordenes.cambio_tipo_opciones", Permiso: nucleo.PermOrdenesCrearCambioTipo, AuditarExito: soloLecturas[OpcionesCambioTipo],
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaOpcionesCambioTipo) (OpcionesCambioTipo, error) {
			r := OpcionesCambioTipo{Planes: []PlanCambioTipo{}, Routers: []RouterCambioTipo{}}
			q := campobd.New(t)
			empresa, err := empresaDeLaOrden(ctx, q, nil)
			if err != nil {
				return r, err
			}
			t.FijarEmpresa(deref(empresa))
			if err := argos.ValidarClienteEnEmpresa(ctx, t, in.ClienteID, &in.ServicioID, empresa); err != nil {
				return r, err
			}
			s, err := servicioCambio(ctx, q, in.ClienteID, in.ServicioID)
			if err != nil {
				var p *nucleo.Problema
				if errors.As(err, &p) && p.Codigo() == MotivoServicioDesconocido {
					r.Motivo = ptr(MotivoServicioDesconocido)
					return r, nil
				}
				return r, err
			}
			r.Servicio = &s
			disponible, err := argos.CambioTipoDisponible(ctx, t)
			if err != nil {
				return r, err
			}
			switch {
			case !disponible:
				r.Motivo = ptr(MotivoContratoAnterior)
			case s.Estado == "retirado":
				r.Motivo = ptr(MotivoServicioRetirado)
			}
			abierta, err := q.CambioTipoAbiertoDeServicio(ctx, in.ServicioID)
			if err == nil {
				r.OrdenAbierta = &OrdenAbiertaCambio{ID: abierta.ID, Numero: abierta.Numero}
				if r.Motivo == nil {
					r.Motivo = ptr(MotivoCambioAbierto)
				}
			} else if !errors.Is(err, pgx.ErrNoRows) {
				return r, err
			}
			if r.Routers, err = routersCambio(ctx, q, empresa, s.ID); err != nil {
				return r, err
			}
			r.Disponible = r.Motivo == nil
			return r, nil
		},
	})
}

// servicioCambio lee el servicio de la instantánea (del cliente indicado).
func servicioCambio(ctx context.Context, q *campobd.Queries, cliente, servicio int64) (ServicioCambioTipo, error) {
	s, err := q.ServicioArgos(ctx, servicio)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && s.ClienteID != cliente) {
		return ServicioCambioTipo{}, nucleo.ReglaNegocio(MotivoServicioDesconocido, "Iris no tiene ese servicio de ese cliente en la instantánea de Argos")
	}
	if err != nil {
		return ServicioCambioTipo{}, err
	}
	tipo, comps := argos.NormalizarTipo(deref0(s.TipoServicio), s.Componentes)
	return ServicioCambioTipo{ID: s.ID, ClienteID: s.ClienteID, Estado: s.Estado, TipoServicio: argos.TipoVisible(tipo),
		Componentes: componentesDe(tipo, comps), PlanID: s.PlanID, PlanNombre: s.PlanNombre, RouterID: s.RouterID, RouterNombre: s.RouterNombre}, nil
}

func deref0(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

// routersCambio: los routers activos de la empresa (y compartidos), primero los de la zona del servicio.
func routersCambio(ctx context.Context, q *campobd.Queries, empresa *int64, servicio int64) ([]RouterCambioTipo, error) {
	filas, err := q.RoutersArgosDeEmpresa(ctx, empresa)
	if err != nil {
		return nil, err
	}
	var zona *int64
	if s, err := q.ServicioArgos(ctx, servicio); err == nil {
		zona = s.ZonaID
	}
	salida := make([]RouterCambioTipo, 0, len(filas))
	for _, f := range filas {
		salida = append(salida, RouterCambioTipo{ID: f.ID, Nombre: f.Nombre, DeZona: zona != nil && f.ZonaID != nil && *zona == *f.ZonaID})
	}
	slices.SortStableFunc(salida, func(a, b RouterCambioTipo) int {
		switch {
		case a.DeZona == b.DeZona:
			return 0
		case a.DeZona:
			return -1
		}
		return 1
	})
	return salida, nil
}

// routerElegible: el router está en la instantánea, activo y es de la empresa o compartido.
func routerElegible(ctx context.Context, q *campobd.Queries, empresa *int64, router int64) (campobd.IntegracionArgosRouter, error) {
	r, err := q.RouterArgos(ctx, router)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && (!r.Activo || (r.EmpresaID != nil && !mismoID(r.EmpresaID, empresa)))) {
		return r, campoInvalido("routerId", "El router no existe, está inactivo o es de otra empresa", "router")
	}
	return r, err
}

// --- Crear -----------------------------------------------------------------------------------

// CrearCambioTipo lee el plan destino de Argos (fuera de la transacción) y abre la orden.
func (m *Modulo) CrearCambioTipo(ctx context.Context, in EntradaCrearCambioTipo) (Orden, error) {
	if !contexto.PermisosDe(ctx).Tiene(string(nucleo.PermOrdenesCrearCambioTipo)) {
		return Orden{}, nucleo.Prohibido("")
	}
	if err := sinNulos(in); err != nil {
		return Orden{}, err
	}
	if err := m.asegurarServicio(ctx, in.ClienteID, in.ServicioID); err != nil {
		return Orden{}, err
	}
	if m.cfg.PlanesCambio == nil {
		return Orden{}, nucleo.ReglaNegocio(MotivoSinConector, "Sin conector con Argos no se puede cambiar el tipo del servicio")
	}
	ps, err := m.cfg.PlanesCambio.PlanesCambioTipo(ctx, "")
	if errors.Is(err, argos.ErrInventarioNoDisponible) {
		return Orden{}, nucleo.ReglaNegocio(MotivoSinConector, "Sin conector con Argos no se puede cambiar el tipo del servicio")
	}
	if err != nil {
		return Orden{}, nucleo.NoDisponible("No se pudieron leer los planes de Argos: reintenta en un momento")
	}
	for i := range ps {
		if ps[i].ID == in.PlanID {
			in.plan = &ps[i]
		}
	}
	if in.plan == nil {
		return Orden{}, nucleo.NuevoProblema(http.StatusUnprocessableEntity, "plan_no_permitido", "Plan no disponible",
			"El plan no está entre los planes activos de Argos", nucleo.ErrorCampo{Field: "planId", Message: "Plan no disponible", Rule: "plan"})
	}
	return m.crearCambio.Ejecutar(ctx, in)
}

func (m *Modulo) nuevoCrearCambio() *auditoria.Caso[EntradaCrearCambioTipo, Orden] {
	return auditoria.Nuevo(auditoria.Caso[EntradaCrearCambioTipo, Orden]{
		Accion: "ordenes.crear_cambio_tipo", Permiso: nucleo.PermOrdenesCrearCambioTipo,
		Logica: sinDeadlockEn(func(ctx context.Context, t *auditoria.Tx, in EntradaCrearCambioTipo) (Orden, error) {
			q := campobd.New(t)
			if in.plan == nil {
				return Orden{}, errors.New("campo.crearCambio: sin plan leído de Argos")
			}
			// La misma petición repetida devuelve su orden (antes de validar lo que pudo cambiar).
			if idem := conIdempotencia(ctx, in.ClaveIdempotencia); idem != nil {
				if previa, err := q.OrdenPorIdempotencia(ctx, idem); err == nil {
					// La clave ya abrió otra cosa (una orden que no es cambio_tipo): no se devuelve como si
					// fuera el cambio pedido.
					tipo, err := tipoDe(ctx, q, previa)
					if err != nil {
						return Orden{}, err
					}
					if tipo.Codigo != tipoCambioTipo {
						return Orden{}, nucleo.ReglaNegocio("idempotency_key_reutilizada",
							"Esta Idempotency-Key ya se usó para otra orden (no un cambio de tipo): genera una clave nueva")
					}
					return m.crearOrdenCambio.Ejecutar(ctx, EntradaCrearOrden{Tipo: tipoCambioTipo, ClaveIdempotencia: in.ClaveIdempotencia,
						ClienteID: previa.ClienteID, ServicioID: previa.ServicioID})
				} else if !errors.Is(err, pgx.ErrNoRows) {
					return Orden{}, err
				}
			}
			disponible, err := argos.CambioTipoDisponible(ctx, t)
			if err != nil {
				return Orden{}, err
			}
			if !disponible {
				return Orden{}, nucleo.ReglaNegocio(MotivoContratoAnterior,
					"Argos todavía no acepta el cambio de tipo desde Iris (contrato anterior a la 0.15.1): hazlo en Argos")
			}
			empresa, err := empresaDeLaOrden(ctx, q, nil)
			if err != nil {
				return Orden{}, err
			}
			t.FijarEmpresa(deref(empresa))
			if err := argos.ValidarClienteEnEmpresa(ctx, t, in.ClienteID, &in.ServicioID, empresa); err != nil {
				return Orden{}, err
			}
			s, err := servicioCambio(ctx, q, in.ClienteID, in.ServicioID)
			if err != nil {
				return Orden{}, err
			}
			if s.Estado == "retirado" {
				return Orden{}, nucleo.ReglaNegocio(MotivoServicioRetirado, "El servicio está retirado en Argos")
			}
			// Una orden de cambio abierta por servicio: dos pedidos a la vez del mismo servicio se ponen en fila.
			if _, err := t.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('campo.cambio_tipo:' || $1::bigint, 0))`, s.ID); err != nil {
				return Orden{}, err
			}
			if abierta, err := q.CambioTipoAbiertoDeServicio(ctx, s.ID); err == nil {
				return Orden{}, nucleo.ReglaNegocio(MotivoCambioAbierto, "El servicio ya tiene la orden de cambio de tipo "+abierta.Numero+" abierta")
			} else if !errors.Is(err, pgx.ErrNoRows) {
				return Orden{}, err
			}
			tipoDestino, comps := argos.NormalizarTipo(in.plan.TipoServicio, in.plan.Componentes)
			destino := componentesDe(tipoDestino, comps)
			if mismosComponentes(s.Componentes, destino) {
				return Orden{}, campoInvalido("planId", "El plan es del mismo tipo que el servicio: eso es un cambio de plan, no de tipo", "mismo_tipo")
			}
			motivos := motivosCambio(s.Componentes, destino)
			motivo := in.Motivo
			if motivo == "" {
				motivo = motivos[0]
			}
			if !slices.Contains(motivos, motivo) {
				return Orden{}, campoInvalido("motivo", "El motivo no describe este cambio (válidos: "+strings.Join(motivos, ", ")+")", "motivo")
			}
			motivoTexto, err := textoOpcional("motivoTexto", in.MotivoTexto, 500)
			if err != nil {
				return Orden{}, err
			}
			if motivo == MotivoCambioOtro && (motivoTexto == nil || len([]rune(*motivoTexto)) < 3) {
				return Orden{}, campoObligatorio("motivoTexto")
			}
			requiere := requiereRouter(s.Componentes, destino)
			var router *campobd.IntegracionArgosRouter
			if in.RouterID != nil {
				if !requiere {
					return Orden{}, campoInvalido("routerId", "Este cambio no agrega internet ni IPTV: no lleva router", "router_no_aplica")
				}
				r, err := routerElegible(ctx, q, empresa, *in.RouterID)
				if err != nil {
					return Orden{}, err
				}
				router = &r
			}
			precio, moneda := in.plan.Precio.Texto(), in.plan.Moneda
			if precio != nil && !rePrecioArgos.MatchString(*precio) {
				precio = nil
			}
			if moneda != nil && !reMoneda.MatchString(*moneda) {
				moneda = nil
			}
			nombre := strings.TrimSpace(in.plan.Nombre)
			if nombre == "" {
				nombre = "Plan " + strconv.FormatInt(in.plan.ID, 10)
			}
			descripcion := descripcionCambio(s.Componentes, destino, nombre, requiere, strings.TrimSpace(in.Descripcion))
			o, err := m.crearOrdenCambio.Ejecutar(ctx, EntradaCrearOrden{Tipo: tipoCambioTipo, ClienteID: &in.ClienteID, ServicioID: &in.ServicioID,
				Descripcion: descripcion, ClaveIdempotencia: in.ClaveIdempotencia})
			if err != nil {
				return Orden{}, err
			}
			t.FijarEntidad("orden", o.ID)
			p := campobd.CrearCambioTipoParams{OrdenID: o.ID, EmpresaID: empresa, ServicioID: s.ID, TipoActual: vacioANil(s.TipoServicio),
				ComponentesActuales: s.Componentes, PlanActualID: s.PlanID, PlanActualNombre: recortarTexto(s.PlanNombre, 200),
				PlanID: in.plan.ID, PlanNombre: recortarTexto(nombre, 200), Precio: precio, Moneda: moneda, TipoDestino: tipoDestino,
				ComponentesDestino: destino, Motivo: motivo, MotivoTexto: motivoTexto, RequiereRouter: requiere}
			if router != nil {
				ahora := m.ahora()
				p.RouterID, p.RouterNombre, p.RouterPor, p.RouterEn = &router.ID, recortarTexto(router.Nombre, 200), actorUsuario(t), &ahora
			}
			c, err := q.CrearCambioTipo(ctx, p)
			if err != nil {
				return Orden{}, err
			}
			t.RegistrarCambios("orden_cambio_tipo", o.ID, nil, map[string]any{"plan_id": c.PlanID, "motivo": c.Motivo,
				"requiere_router": c.RequiereRouter, "router_id": c.RouterID})
			return o, t.Emitir(EventoCambioTipoPedido, map[string]any{"orden_id": o.ID, "empresa_id": empresa, "servicio_id": s.ID,
				"plan_id": c.PlanID, "tipo_destino": tipoDestino, "componentes": destino, "motivo": c.Motivo,
				"requiere_router": c.RequiereRouter, "router_id": c.RouterID})
		}),
	})
}

func vacioANil(s string) *string {
	if s == "" || s == argos.TipoOtro {
		return nil
	}
	return &s
}

func recortarTexto(s string, n int) string {
	if r := []rune(s); len(r) > n {
		return string(r[:n])
	}
	return s
}

// nombresComponente: cómo se lee cada componente en la descripción.
var nombresComponente = map[string]string{argos.TipoInternet: "internet", argos.TipoCable: "cable (TV)", argos.TipoIPTV: "IPTV"}

// textoComponentes: «internet y cable (TV)», «internet, cable (TV) e IPTV».
func textoComponentes(cs []string) string {
	partes := []string{}
	for _, c := range cs {
		if n, ok := nombresComponente[c]; ok {
			partes = append(partes, n)
		}
	}
	switch len(partes) {
	case 0:
		return "internet"
	case 1:
		return partes[0]
	}
	ultimo := partes[len(partes)-1]
	conector := " y "
	if strings.HasPrefix(strings.ToLower(ultimo), "i") {
		conector = " e "
	}
	return strings.Join(partes[:len(partes)-1], ", ") + conector + ultimo
}

// descripcionCambio: lo que lee el técnico. Sin precios (el técnico no factura; el precio lo ve en el
// panel quien pide el cambio), sin nombres de sistemas ni datos del cliente.
func descripcionCambio(actual, destino []string, plan string, requiere bool, notas string) string {
	b := strings.Builder{}
	fmt.Fprintf(&b, "Cambiar el servicio de %s a %s: plan «%s».", textoComponentes(actual), textoComponentes(destino), plan)
	if requiere {
		b.WriteString(" Configura el equipo y revisa el router en la orden antes de cerrar.")
	}
	if notas != "" {
		b.WriteString(" ")
		b.WriteString(notas)
	}
	return b.String()
}

// --- Router ----------------------------------------------------------------------------------

func (m *Modulo) nuevoFijarRouterCambio() *auditoria.Caso[EntradaFijarRouterCambio, Orden] {
	return accionOrden("ordenes.fijar_router_cambio", nucleo.PermOrdenesRegistrar, func(e EntradaFijarRouterCambio) *OpSync { return e.Sync },
		func(ctx context.Context, t *auditoria.Tx, q *campobd.Queries, in EntradaFijarRouterCambio) (campobd.CampoOrden, string, error) {
			f, err := tomar(ctx, t, q, in.ID, nucleo.PermOrdenesRegistrar, versionPanel(in.Sync, in.Version), in.Sync)
			if err != nil {
				return f, "", err
			}
			tipo, err := tipoDe(ctx, q, f)
			if err != nil {
				return f, "", err
			}
			if tipo.Codigo != tipoCambioTipo {
				return f, "", nucleo.ReglaNegocio("no_es_cambio_tipo", "La orden no es un cambio de tipo de servicio")
			}
			if err := exigirEstado(f, "elegir el router", EstadoPendiente, EstadoProgramada, EstadoEnCamino, EstadoEnSitio, EstadoPausada); err != nil {
				return f, "", err
			}
			c, err := q.CambioTipoParaActualizar(ctx, f.ID)
			if err != nil {
				return f, "", err
			}
			if !c.RequiereRouter {
				return f, "", nucleo.ReglaNegocio("router_no_aplica", "Este cambio no agrega internet ni IPTV: no lleva router")
			}
			r, err := routerElegible(ctx, q, f.EmpresaID, in.RouterID)
			if err != nil {
				return f, "", err
			}
			if c.RouterID != nil && *c.RouterID == r.ID {
				return f, "", nil // el mismo: nada cambia
			}
			cuando := m.cuandoEn(in.Sync, f)
			despues, err := q.FijarRouterCambioTipo(ctx, campobd.FijarRouterCambioTipoParams{OrdenID: f.ID, RouterID: &r.ID,
				RouterNombre: recortarTexto(r.Nombre, 200), RouterPor: actorUsuario(t), RouterEn: &cuando})
			if err != nil {
				return f, "", err
			}
			t.RegistrarCambios("orden_cambio_tipo", f.ID, map[string]any{"router_id": c.RouterID}, map[string]any{"router_id": despues.RouterID})
			g, err := guardar(ctx, t, q, f, f)
			if err != nil {
				return g, "", err
			}
			return g, "", t.Emitir(EventoCambioTipoRouter, map[string]any{"orden_id": f.ID, "empresa_id": f.EmpresaID,
				"servicio_id": c.ServicioID, "router_id": r.ID, "anterior_id": c.RouterID})
		})
}

// --- Cierre ----------------------------------------------------------------------------------

// routerDelCambio: el router que lleva el cuerpo: el elegido o, si no, el actual del servicio en la
// instantánea (§13.4: router_id cuando se agrega internet o IPTV). nil si no hay ninguno.
func routerDelCambio(ctx context.Context, q *campobd.Queries, c campobd.CampoCambiosTipo) (*int64, error) {
	if c.RouterID != nil {
		return c.RouterID, nil
	}
	s, err := q.ServicioArgos(ctx, c.ServicioID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return s.RouterID, nil
}

// exigirCambioTipo: un cambio que agrega internet o IPTV no cierra con éxito sin router (ni elegido ni
// el actual del servicio).
func exigirCambioTipo(ctx context.Context, q *campobd.Queries, f campobd.CampoOrden, tipo, resultado string) error {
	if tipo != tipoCambioTipo || resultado != "exitosa" {
		return nil
	}
	c, err := q.CambioTipoDeOrden(ctx, f.ID)
	if err != nil {
		return err
	}
	if !c.RequiereRouter {
		return nil
	}
	router, err := routerDelCambio(ctx, q, c)
	if err != nil {
		return err
	}
	if router == nil {
		return cierreIncompleto([]nucleo.ErrorCampo{{Field: "cambioTipo.router", Message: "Elige el router: el cambio agrega internet o IPTV", Rule: "router"}})
	}
	return nil
}

// operacionesCambio: las de la cola de una orden cambio_tipo.
var operacionesCambio = []string{pendientes.OpLeerServicio, pendientes.OpCambiarTipo, pendientes.OpCambiarPlan}

// pendientesCambio: los pendientes del cambio de la orden, del más nuevo al más viejo, y el mayor
// <cambio_id> de sus claves (el siguiente envío usa uno más: una clave nunca se repite).
func pendientesCambio(ctx context.Context, t *auditoria.Tx, orden int64) ([]pendientes.Pendiente, int32, error) {
	todos, err := pendientes.DeEntidad(ctx, t, "orden", strconv.FormatInt(orden, 10))
	if err != nil {
		return nil, 0, err
	}
	salida := []pendientes.Pendiente{}
	var mayor int32
	for _, p := range todos {
		if !slices.Contains(operacionesCambio, p.Operacion) {
			continue
		}
		salida = append(salida, p)
		if n := envioDeClave(p.IdempotencyKey); n > mayor {
			mayor = n
		}
	}
	slices.SortFunc(salida, func(a, b pendientes.Pendiente) int { return int(b.ID - a.ID) })
	return salida, mayor, nil
}

// envioDeClave: el <cambio_id> del final de iris:<tipo>:<orden>:<n> (0 si no tiene forma).
func envioDeClave(clave string) int32 {
	i := strings.LastIndex(clave, ":")
	if i < 0 {
		return 0
	}
	n, err := strconv.ParseInt(clave[i+1:], 10, 32)
	if err != nil || n < 0 {
		return 0
	}
	return int32(n)
}

// cambioTipoAlCerrar encola, al cerrar con éxito y en la transacción del cierre, la lectura del servicio
// en Argos (GET /servicios/:id). Con su respuesta (SuscribirCambioTipo) sale cambiar-tipo, con la version
// leída, o cambiar-plan si Argos dice que el servicio sigue pendiente_instalacion (§13.4). Si un envío
// anterior sigue en la cola, se hizo, quedó agotado o se resolvió a mano (la orden se reabrió y se cerró
// otra vez), no repite: solo tras un rechazo de negocio.
func (m *Modulo) cambioTipoAlCerrar(ctx context.Context, t *auditoria.Tx, q *campobd.Queries, f campobd.CampoOrden, tipo, resultado string) error {
	if tipo != tipoCambioTipo {
		return nil
	}
	c, err := q.CambioTipoParaActualizar(ctx, f.ID)
	if err != nil {
		return err
	}
	if resultado != "exitosa" {
		t.Anotar(map[string]any{"cambio_tipo": "sin_enviar_cierre_parcial"})
		return nil
	}
	previos, mayor, err := pendientesCambio(ctx, t, f.ID)
	if err != nil {
		return err
	}
	// Solo tras un rechazo de negocio (un 4xx: Argos no guardó la clave) sale otro envío con el n
	// siguiente. Agotado (Argos pudo guardarlo: se reintenta con su clave), resuelto a mano (alguien ya
	// lo hizo) o vivo: no se repite.
	if len(previos) > 0 && previos[0].Estado != pendientes.EstadoFallidoNegocio {
		t.Anotar(map[string]any{"cambio_tipo": "ya_enviado", "pendiente_id": previos[0].ID, "estado": previos[0].Estado})
		return nil
	}
	disponible, err := argos.CambioTipoDisponible(ctx, t)
	if err != nil {
		return err
	}
	if !disponible {
		// Argos bajó de versión después de pedirlo: no se manda nada; lo hace una persona en Argos.
		t.Anotar(map[string]any{"cambio_tipo": "contrato_anterior"})
		return nil
	}
	actor := ""
	if a := contexto.ActorDe(ctx); a.EsUsuario() {
		actor = pendientes.ActorUsuario(a.ID)
	}
	n := mayor + 1
	lectura, err := encolarCambio(ctx, t, m, f, pendientes.Accion{Operacion: pendientes.OpLeerServicio, Metodo: http.MethodGet,
		IdempotencyKey: pendientes.ClaveLeerServicio(f.ID, n), Ruta: "/servicios/" + strconv.FormatInt(c.ServicioID, 10), Actor: actor}, nil)
	if err != nil {
		return err
	}
	despues, err := q.EnvioCambioTipo(ctx, campobd.EnvioCambioTipoParams{OrdenID: f.ID, Envios: n, PendienteID: &lectura.ID})
	if err != nil {
		return err
	}
	t.RegistrarCambios("orden_cambio_tipo", f.ID, map[string]any{"envios": c.Envios, "pendiente_id": c.PendienteID},
		map[string]any{"envios": despues.Envios, "pendiente_id": despues.PendienteID})
	t.Anotar(map[string]any{"cambio_tipo": "lectura_encolada", "pendiente_id": lectura.ID, "envio": n})
	return nil
}

// EntradaEnviarCambio: la lectura del servicio terminó (integracion.pendiente_hecho de leer_servicio).
type EntradaEnviarCambio struct {
	OrdenID   int64 `json:"orden_id"`
	LecturaID int64 `json:"lectura_id"`
}

// nuevoEnviarCambio: con la respuesta de la lectura, encola cambiar-tipo (con la version leída) o, si
// Argos dice pendiente_instalacion, cambiar-plan entre tipos. Idempotente por la clave del envío (un
// evento repetido no duplica). Solo el sistema (worker).
func (m *Modulo) nuevoEnviarCambio() *auditoria.Caso[EntradaEnviarCambio, bool] {
	return auditoria.Nuevo(auditoria.Caso[EntradaEnviarCambio, bool]{
		Accion: "ordenes.enviar_cambio_tipo", Acceso: auditoria.Autenticado,
		AuditarExito: func(nuevo bool) bool { return nuevo },
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaEnviarCambio) (bool, error) {
			if contexto.ActorDe(ctx).Tipo != contexto.ActorSistema {
				return false, nucleo.Prohibido("Solo el sistema manda el cambio de tipo a Argos")
			}
			q := campobd.New(t)
			f, err := q.OrdenPorIDParaActualizar(ctx, in.OrdenID)
			if errors.Is(err, pgx.ErrNoRows) {
				return false, nil
			}
			if err != nil {
				return false, err
			}
			t.FijarEntidad("orden", f.ID)
			t.FijarEmpresa(deref(f.EmpresaID))
			c, err := q.CambioTipoParaActualizar(ctx, f.ID)
			if errors.Is(err, pgx.ErrNoRows) {
				return false, nil
			}
			if err != nil {
				return false, err
			}
			lectura, err := pendientes.PorID(ctx, t, in.LecturaID)
			if err != nil {
				return false, err
			}
			if lectura.Operacion != pendientes.OpLeerServicio || lectura.EntidadID != strconv.FormatInt(f.ID, 10) || lectura.Estado != "hecho" {
				return false, nil
			}
			n := envioDeClave(lectura.IdempotencyKey)
			estado := ""
			if v, ok := pendientes.CampoDeRespuesta(lectura.Respuesta, "estado"); ok {
				_ = json.Unmarshal(v, &estado)
			}
			router, err := routerDelCambio(ctx, q, c)
			if err != nil {
				return false, err
			}
			orden := strconv.FormatInt(f.ID, 10)
			cuerpo := map[string]any{"plan_id": c.PlanID}
			if c.RequiereRouter && router != nil {
				cuerpo["router_id"] = *router
			}
			actor := ""
			if lectura.Actor != nil {
				actor = *lectura.Actor
			}
			ruta := "/servicios/" + strconv.FormatInt(c.ServicioID, 10)
			accion := pendientes.Accion{Actor: actor}
			if estado == "pendiente_instalacion" {
				// §13.4: con el servicio pendiente, cambiar-plan entre tipos (§3.4.5), sin factura ni version.
				accion.Operacion, accion.IdempotencyKey, accion.Ruta = pendientes.OpCambiarPlan, pendientes.ClavePlan(f.ID, n), ruta+"/cambiar-plan"
				cuerpo["motivo"], cuerpo["motivo_texto"] = MotivoCambioOtro, textoCambioPlan(c, f.Numero)
			} else {
				// Activo (u otro estado: Argos responde 422 servicio_no_activo). La version es la que Argos
				// dio en la lectura recién hecha (§13.4); sin ella, Argos lo rechaza y «Reintentar» lee otra.
				accion.Operacion, accion.IdempotencyKey, accion.Ruta = pendientes.OpCambiarTipo, pendientes.ClaveTipo(f.ID, n), ruta+"/cambiar-tipo"
				cuerpo["motivo"] = c.Motivo
				if c.MotivoTexto != nil {
					cuerpo["motivo_texto"] = *c.MotivoTexto
				}
				if v, ok := pendientes.CampoDeRespuesta(lectura.Respuesta, "version"); ok {
					cuerpo["version"] = v
				}
			}
			cuerpo["origen_tipo"], cuerpo["origen_id"] = "iris_orden", orden
			_, err = pendientes.PorClave(ctx, t, accion.IdempotencyKey)
			switch {
			case err == nil:
				return false, nil // el evento llegó dos veces
			case !errors.Is(err, pgx.ErrNoRows):
				return false, err
			}
			reg, err := encolarCambio(ctx, t, m, f, accion, cuerpo)
			if err != nil {
				return false, err
			}
			despues, err := q.EnvioCambioTipo(ctx, campobd.EnvioCambioTipoParams{OrdenID: f.ID, Envios: n, Operacion: &accion.Operacion, PendienteID: &reg.ID})
			if err != nil {
				return false, err
			}
			t.RegistrarCambios("orden_cambio_tipo", f.ID, map[string]any{"pendiente_id": c.PendienteID, "operacion": c.Operacion},
				map[string]any{"pendiente_id": despues.PendienteID, "operacion": despues.Operacion})
			return true, t.Emitir(EventoCambioTipoEnviado, map[string]any{"orden_id": f.ID, "empresa_id": f.EmpresaID, "servicio_id": c.ServicioID,
				"operacion": accion.Operacion, "pendiente_id": reg.ID, "envio": n, "plan_id": c.PlanID, "router_id": cuerpo["router_id"]})
		},
	})
}

// eventoLectura: lo que usa campo de integracion.pendiente_hecho.
type eventoLectura struct {
	PendienteID int64  `json:"pendiente_id"`
	Operacion   string `json:"operacion"`
	Entidad     string `json:"entidad"`
	EntidadID   string `json:"entidad_id"`
}

// SuscribirCambioTipo: al terminar la lectura del servicio, sale el cambio hacia Argos (cmd/worker).
func (m *Modulo) SuscribirCambioTipo(bus *integracion.Bus, bd nucleo.BD, log *slog.Logger) {
	bus.Suscribir("campo.cambio_tipo_lectura", pendientes.EventoHecho, func(ctx context.Context, e integracion.Evento) error {
		var p eventoLectura
		if err := json.Unmarshal(e.Payload, &p); err != nil || p.Operacion != pendientes.OpLeerServicio || p.Entidad != "orden" {
			return nil
		}
		orden, err := strconv.ParseInt(p.EntidadID, 10, 64)
		if err != nil || orden <= 0 {
			return nil
		}
		_, err = m.EnviarCambio.Ejecutar(nucleo.ConBD(ctx, bd), EntradaEnviarCambio{OrdenID: orden, LecturaID: p.PendienteID})
		if err != nil {
			log.WarnContext(ctx, "campo: no se pudo mandar el cambio de tipo tras la lectura", "orden", orden, "err", err)
		}
		return err
	})
}

// textoCambioPlan: motivo_texto de cambiar-plan entre tipos (sin datos del cliente).
func textoCambioPlan(c campobd.CampoCambiosTipo, numero string) string {
	s := "Cambio de tipo de servicio (" + c.Motivo + ") desde la orden " + numero
	if c.MotivoTexto != nil {
		s += ": " + *c.MotivoTexto
	}
	return recortarTexto(s, 500)
}

// encolarCambio encola una llamada del cambio (nueva por clave: el contador del cambio nunca repite).
func encolarCambio(ctx context.Context, t *auditoria.Tx, m *Modulo, f campobd.CampoOrden, a pendientes.Accion, cuerpo map[string]any) (pendientes.Registro, error) {
	a.EmpresaID, a.Entidad, a.EntidadID, a.Desde = f.EmpresaID, "orden", strconv.FormatInt(f.ID, 10), m.ahora()
	a.Cuerpo = []byte("{}")
	if cuerpo != nil {
		b, err := json.Marshal(cuerpo)
		if err != nil {
			return pendientes.Registro{}, err
		}
		a.Cuerpo = b
	}
	r, creado, err := pendientes.Encolar(ctx, t, a, m.cfg.Titular.Encolar)
	if err != nil {
		return r, err
	}
	if !creado {
		return r, fmt.Errorf("campo.encolarCambio: la clave %s ya existía", a.IdempotencyKey)
	}
	return r, nil
}

// --- Detalle ---------------------------------------------------------------------------------

// completarCambioTipo agrega a las órdenes cambio_tipo el cambio pedido y el estado del envío. El precio
// solo va con conPrecio (quien puede pedir el cambio, en el panel): nunca al técnico ni al paquete.
func completarCambioTipo(ctx context.Context, t *auditoria.Tx, q *campobd.Queries, ds []OrdenDetalle, conPrecio bool) error {
	ids := []int64{}
	for _, d := range ds {
		if d.Tipo == tipoCambioTipo {
			ids = append(ids, d.ID)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	filas, err := q.CambiosTipoDeOrdenes(ctx, ids)
	if err != nil {
		return err
	}
	porOrden := map[int64]campobd.CampoCambiosTipo{}
	for _, f := range filas {
		porOrden[f.OrdenID] = f
	}
	for i := range ds {
		d := &ds[i]
		c, ok := porOrden[d.ID]
		if !ok {
			continue
		}
		o := CambioTipoOrden{ServicioID: c.ServicioID, TipoActual: argos.TipoVisible(c.TipoActual), ComponentesActuales: c.ComponentesActuales,
			PlanActualNombre: c.PlanActualNombre, PlanID: c.PlanID, PlanNombre: c.PlanNombre,
			TipoDestino: argos.TipoVisible(c.TipoDestino), ComponentesDestino: c.ComponentesDestino, Motivo: c.Motivo,
			MotivoTexto: c.MotivoTexto, RequiereRouter: c.RequiereRouter, RouterID: c.RouterID, RouterNombre: c.RouterNombre,
			Routers: []RouterCambioTipo{}, Envio: EnvioCambioTipo{Estado: EnvioCambioSinEnviar}, Version: c.Version}
		if conPrecio {
			o.Precio, o.Moneda = c.Precio, c.Moneda
		}
		if o.ComponentesActuales == nil {
			o.ComponentesActuales = []string{}
		}
		if o.ComponentesDestino == nil {
			o.ComponentesDestino = []string{}
		}
		if c.RequiereRouter {
			if s, err := q.ServicioArgos(ctx, c.ServicioID); err == nil && s.RouterID != nil {
				o.RouterActualID, o.RouterActualNombre = s.RouterID, s.RouterNombre
			} else if err != nil && !errors.Is(err, pgx.ErrNoRows) {
				return err
			}
		}
		abierta := !slices.Contains([]string{EstadoCerrada, EstadoFallida, EstadoCancelada}, d.Estado)
		if c.RequiereRouter && abierta {
			if o.Routers, err = routersCambio(ctx, q, d.EmpresaID, c.ServicioID); err != nil {
				return err
			}
		}
		if c.Envios > 0 {
			if o.Envio, err = envioCambio(ctx, t, d.ID); err != nil {
				return err
			}
		}
		d.CambioTipo = &o
	}
	return nil
}

// envioCambio: el estado del envío según el pendiente más nuevo del cambio. Una lectura hecha cuyo
// cambio todavía no se encoló cuenta como en cola.
func envioCambio(ctx context.Context, t *auditoria.Tx, orden int64) (EnvioCambioTipo, error) {
	ps, _, err := pendientesCambio(ctx, t, orden)
	if err != nil || len(ps) == 0 {
		return EnvioCambioTipo{Estado: EnvioCambioSinEnviar}, err
	}
	p := ps[0]
	e := EnvioCambioTipo{PendienteID: &p.ID}
	if p.Operacion != pendientes.OpLeerServicio {
		op := p.Operacion
		e.Operacion = &op
	}
	switch p.Estado {
	case "hecho":
		e.Estado = EnvioCambioHecho
		if p.Operacion == pendientes.OpLeerServicio {
			e.Estado = EnvioCambioEnCola
		}
	case "resuelto_manual":
		e.Estado = EnvioCambioResuelto
	case "fallido_negocio", "agotado":
		e.Estado = EnvioCambioRechazado
	default:
		e.Estado = EnvioCambioEnCola
	}
	if e.Estado == EnvioCambioRechazado || e.Estado == EnvioCambioEnCola {
		e.Codigo, e.Detalle = codigoCorto(p.CodigoError), p.UltimoError
	}
	return e, nil
}

// codigoCorto: el código de Argos sin el prefijo de la URN (router_requerido, servicio_no_activo…).
func codigoCorto(c *string) *string {
	if c == nil {
		return nil
	}
	s := strings.TrimPrefix(*c, pendientes.PrefijoProblema)
	return &s
}

// --- Rutas -----------------------------------------------------------------------------------

func (m *Modulo) registrarCambioTipo(api huma.API) {
	op := operacion("opcionesCambioTipo", http.MethodGet, "/api/v1/ordenes/cambio-tipo/opciones",
		"Opciones para cambiar el tipo de un servicio", nucleo.PermOrdenesCrearCambioTipo, http.StatusOK)
	op.Description += " Contrato con ArgosISP 0.15.1 §13.4 (B36): el servicio de la instantánea, si se puede pedir el cambio " +
		"(contrato acordado ≥ 0.15.1, servicio no retirado y sin otra orden de cambio de tipo abierta), los planes activos de Argos " +
		"de otro tipo con su precio (Argos factura el nuevo desde el siguiente periodo, sin prorrateo; Iris no calcula montos) y los " +
		"routers para un plan que agrega internet o IPTV. Permiso propio `ordenes.crear_cambio_tipo` (admin y supervisor): sin él, 403 " +
		"sin llamar a Argos."
	huma.Register(api, op, func(ctx context.Context, in *EntradaOpcionesCambioTipo) (*cuerpo[OpcionesCambioTipo], error) {
		return responder(m.OpcionesCambioTipo(ctx, *in))
	})

	crear := operacion("crearCambioTipo", http.MethodPost, "/api/v1/ordenes/cambio-tipo",
		"Pedir el cambio de tipo de un servicio (abre una orden cambio_tipo)", nucleo.PermOrdenesCrearCambioTipo, http.StatusCreated, http.StatusServiceUnavailable)
	crear.Description += " Contrato con ArgosISP 0.15.1 §13.4 (B36). Lee el plan de Argos y abre una orden `cambio_tipo` con el plan " +
		"destino y su precio (el precio solo lo ve quien tiene `ordenes.crear_cambio_tipo`; nunca el técnico ni la app de campo). Si el " +
		"cambio agrega internet o IPTV, el router se elige aquí (`routerId`), en la visita o, si no, va el actual del servicio. Al cerrar " +
		"la orden con éxito, la cola lee el servicio en Argos (GET) y, según su `estado`, llama a `cambiar-tipo` con la `version` leída " +
		"(servicio activo) o a `cambiar-plan` (pendiente_instalacion). 403 sin el permiso, sin llamar a Argos; 422 `contrato_anterior`, " +
		"`servicio_retirado`, `cambio_abierto`, `plan_no_permitido`, `mismo_tipo`, `router_no_aplica` o `idempotency_key_reutilizada` (la clave ya abrió otra orden); 503 si no se pudieron leer los " +
		"planes. Emite `orden.creada` y `orden.cambio_tipo_pedido`."
	huma.Register(api, crear, func(ctx context.Context, in *conClave[EntradaCrearCambioTipo]) (*cuerpo[Orden], error) {
		e := in.Body
		e.ClaveIdempotencia = in.IdempotencyKey
		return responder(m.CrearCambioTipo(ctx, e))
	})

	registrarAccion(api, accion("fijarRouterCambioTipo", "cambio-tipo/router", "Elegir el router de un cambio de tipo",
		"Contrato con ArgosISP 0.15.1 §13.4: solo en una orden `cambio_tipo` abierta cuyo cambio agrega internet o IPTV (422 "+
			"`router_no_aplica`), con un router activo de la empresa (o compartido) de la instantánea. Igual que `orden.fijar_router_cambio` "+
			"del lote. Emite `orden.cambio_tipo_router_fijado`.", nucleo.PermOrdenesRegistrar),
		m.FijarRouterCambio.Ejecutar, func(e *EntradaFijarRouterCambio, id int64) { e.ID, e.Sync = id, nil })
}
