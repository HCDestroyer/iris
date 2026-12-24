package campo_test

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"sync/atomic"
	"testing"

	"github.com/HCDestroyer/iris/apps/api/internal/campo"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/argos"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// Cambio de tipo de servicio (contrato argosisp.md 0.15.1 §13.4, B36).

// planesCambioFalsos: GET /planes de Argos para el cambio de tipo.
type planesCambioFalsos struct{ falla bool }

func (p planesCambioFalsos) PlanesCambioTipo(context.Context, string) ([]argos.PlanCambioTipo, error) {
	if p.falla {
		return nil, errors.New("argos caído")
	}
	precio := func(s string) *argos.Decimal { d := argos.Decimal(s); return &d }
	gtq := "GTQ"
	return []argos.PlanCambioTipo{
		{ID: 30, Nombre: "TV Básica", Precio: precio("95.00"), Moneda: &gtq, TipoServicio: "cable", Componentes: []string{"cable"}},
		{ID: 31, Nombre: "TV + Internet 50", Precio: precio("275.00"), Moneda: &gtq, TipoServicio: "mixto", Componentes: []string{"internet", "cable"}},
		{ID: 32, Nombre: "Internet 30", Precio: precio("199.00"), Moneda: &gtq, TipoServicio: "internet", Componentes: []string{"internet"}},
	}, nil
}

var servicioCambio atomic.Int64

func init() { servicioCambio.Store(99300) }

type entornoCambio struct {
	*entornoTitular
	tec int64
	ct  context.Context
}

// nuevoEntornoCambio: Argos con el contrato 0.18.0, el cliente 990 y el router 77 de la empresa 1.
func nuevoEntornoCambio(t *testing.T) *entornoCambio {
	t.Helper()
	e := &entornoCambio{entornoTitular: nuevoEntornoTitular(t)}
	pool := pruebas.Pool(t)
	ctx := context.Background()
	e.m = campo.Nuevo(campo.Config{Reloj: e.reloj.ahora, Adjuntos: campo.SinAdjuntosObligatorios{}, PlanesCambio: planesCambioFalsos{},
		Titular: campo.ConfigTitular{Cifrador: cifradorDe(t, e.entornoTitular), Conector: campo.ConectorDeArgos(e.am)}})
	for _, sql := range []string{
		`UPDATE integracion.conectores SET contrato_remoto = '0.18.0', contrato_informado = '0.18.0' WHERE sistema = 'argosisp'`,
		`INSERT INTO integracion.argos_clientes (id, empresa_id, empresas, nombre, codigo, telefono, direccion, sincronizado_en)
			VALUES (990, 1, '{1}', 'Titular', 'C-990', '5512 3344', 'Zona 10', now()) ON CONFLICT (id) DO NOTHING`,
		`INSERT INTO integracion.argos_routers (id, empresa_id, nombre, activo, sincronizado_en) VALUES (77, 1, 'Router Centro', true, now()),
			(78, 2, 'Router de otra empresa', true, now()) ON CONFLICT (id) DO NOTHING`,
	} {
		if _, err := pool.Exec(ctx, sql); err != nil {
			t.Fatal(err)
		}
	}
	t.Cleanup(func() {
		for _, sql := range []string{"DELETE FROM campo.cambios_tipo", "DELETE FROM integracion.argos_routers WHERE id IN (77, 78)",
			"DELETE FROM integracion.argos_servicios WHERE id >= 99300 AND id < 99400"} {
			if _, err := pool.Exec(context.Background(), sql); err != nil {
				t.Error(err)
			}
		}
	})
	e.tec, e.ct = e.tecnicoEnEmpresa()
	return e
}

// servicio deja un servicio del cliente 990 en la instantánea.
func (e *entornoCambio) servicio(estado, tipo, componentes string, router *int64) int64 {
	e.t.Helper()
	id := servicioCambio.Add(1)
	if _, err := pruebas.Pool(e.t).Exec(context.Background(), `INSERT INTO integracion.argos_servicios (id, empresa_id, cliente_id, plan_id,
		plan_nombre, router_id, estado, tipo_servicio, componentes, direccion, sincronizado_en)
		VALUES ($1, 1, 990, 30, 'Plan actual', $2, $3, $4, $5::text[], 'Zona 10', now())`, id, router, estado, tipo, componentes); err != nil {
		e.t.Fatal(err)
	}
	return id
}

// enSitio programa la orden al técnico y lo deja en sitio.
func (e *entornoCambio) enSitio(o campo.Orden) {
	e.t.Helper()
	o.Version = e.ver(o.ID).Version
	o = deber(e.m.ProgramarOrden.Ejecutar(e.cs, campo.EntradaProgramarOrden{ID: o.ID, Version: o.Version, TecnicoID: &e.tec,
		Inicio: hoyEnGuatemala(1 + 2*(e.citas%11))}))(e.t)
	e.citas++
	esperar(e.t, e.lote(e.ct, op(campo.OpLlegar, o.ID, nil)), "aplicada")
}

func (e *entornoCambio) ver(id int64) campo.OrdenDetalle {
	e.t.Helper()
	return deber(e.m.VerOrden.Ejecutar(e.cs, campo.EntradaVerOrden{ID: id}))(e.t)
}

func codigoDe(err error) string {
	var p *nucleo.Problema
	if errors.As(err, &p) {
		return p.Codigo()
	}
	return fmt.Sprint(err)
}

// Servicio activo de cable que agrega internet: opciones con el precio, la orden con el plan destino, el
// router elegido sin señal, el cierre exige el router y la cola manda cambiar-tipo con la versión que
// leyó de Argos justo antes, auditado y con sus eventos.
func TestCambioTipoActivoAgregaInternet(t *testing.T) {
	e := nuevoEntornoCambio(t)
	s := e.servicio("activo", "cable", "{cable}", nil)

	opc := deber(e.m.OpcionesCambioTipo(e.cs, campo.EntradaOpcionesCambioTipo{ClienteID: 990, ServicioID: s}))(t)
	if !opc.Disponible || opc.Servicio == nil || opc.Servicio.TipoServicio != "cable" || len(opc.Planes) != 2 || len(opc.Routers) != 1 || opc.Routers[0].ID != 77 {
		t.Fatalf("opciones: %+v", opc)
	}
	var mixto campo.PlanCambioTipo
	for _, p := range opc.Planes {
		if p.ID == 30 {
			t.Fatal("el plan del mismo tipo no es un cambio de tipo")
		}
		if p.ID == 31 {
			mixto = p
		}
	}
	if !mixto.RequiereRouter || mixto.Precio == nil || *mixto.Precio != "275.00" || mixto.Motivos[0] != campo.MotivoAgregarInternet {
		t.Fatalf("plan mixto: %+v", mixto)
	}

	// Sin el contrato 0.15.1 acordado, no se puede pedir.
	if _, err := pruebas.Pool(t).Exec(context.Background(), `UPDATE integracion.conectores SET contrato_remoto = '0.15.0' WHERE sistema = 'argosisp'`); err != nil {
		t.Fatal(err)
	}
	if opc := deber(e.m.OpcionesCambioTipo(e.cs, campo.EntradaOpcionesCambioTipo{ClienteID: 990, ServicioID: s}))(t); opc.Disponible ||
		opc.Motivo == nil || *opc.Motivo != campo.MotivoContratoAnterior {
		t.Fatalf("opciones con Argos 0.15.0: %+v", opc)
	}
	if _, err := e.m.CrearCambioTipo(e.cs, campo.EntradaCrearCambioTipo{ClienteID: 990, ServicioID: s, PlanID: 31}); codigoDe(err) != campo.MotivoContratoAnterior {
		t.Fatalf("crear con Argos 0.15.0: %v", err)
	}
	if _, err := pruebas.Pool(t).Exec(context.Background(), `UPDATE integracion.conectores SET contrato_remoto = '0.18.0' WHERE sistema = 'argosisp'`); err != nil {
		t.Fatal(err)
	}

	// Validaciones: el mismo tipo, un router que no aplica, otro de otra empresa.
	if _, err := e.m.CrearCambioTipo(e.cs, campo.EntradaCrearCambioTipo{ClienteID: 990, ServicioID: s, PlanID: 30}); codigoDe(err) != "validacion" {
		t.Fatalf("mismo tipo: %v", err)
	}
	if _, err := e.m.CrearCambioTipo(e.cs, campo.EntradaCrearCambioTipo{ClienteID: 990, ServicioID: s, PlanID: 31, RouterID: ptr(int64(78))}); codigoDe(err) != "validacion" {
		t.Fatalf("router de otra empresa: %v", err)
	}
	if _, err := e.m.CrearCambioTipo(e.cs, campo.EntradaCrearCambioTipo{ClienteID: 990, ServicioID: s, PlanID: 99}); codigoDe(err) != "plan_no_permitido" {
		t.Fatalf("plan desconocido: %v", err)
	}

	o := deber(e.m.CrearCambioTipo(e.cs, campo.EntradaCrearCambioTipo{ClienteID: 990, ServicioID: s, PlanID: 31, ClaveIdempotencia: "cambio-" + pruebas.Unico()}))(t)
	if o.Tipo != "cambio_tipo" || o.ServicioID == nil || *o.ServicioID != s {
		t.Fatalf("orden: %+v", o)
	}
	if _, err := e.m.CrearCambioTipo(e.cs, campo.EntradaCrearCambioTipo{ClienteID: 990, ServicioID: s, PlanID: 31}); codigoDe(err) != campo.MotivoCambioAbierto {
		t.Fatalf("una segunda orden abierta: %v", err)
	}
	d := e.ver(o.ID)
	if d.CambioTipo == nil || d.CambioTipo.PlanNombre != "TV + Internet 50" || d.CambioTipo.Precio == nil || *d.CambioTipo.Precio != "275.00" ||
		!d.CambioTipo.RequiereRouter || d.CambioTipo.RouterID != nil || d.CambioTipo.Motivo != campo.MotivoAgregarInternet ||
		d.CambioTipo.Envio.Estado != campo.EnvioCambioSinEnviar || len(d.CambioTipo.Routers) != 1 {
		t.Fatalf("cambio en la orden: %+v", d.CambioTipo)
	}

	e.enSitio(o)
	// El cierre exige el router.
	r := e.lote(e.ct, op(campo.OpCerrar, o.ID, map[string]any{"resultado": "exitosa"}))
	if r.Resultados[0].Error == nil || r.Resultados[0].Error.Codigo() != "cierre_incompleto" {
		t.Fatalf("cerrar sin router: %+v", r.Resultados[0])
	}
	// El router de otra empresa no se acepta; el de la empresa sí, desde la app (sin señal).
	r = e.lote(e.ct, op(campo.OpFijarRouterCambio, o.ID, map[string]any{"routerId": 78}))
	if r.Resultados[0].Error == nil || r.Resultados[0].Error.Codigo() != "validacion" {
		t.Fatalf("router de otra empresa: %+v", r.Resultados[0])
	}
	esperar(t, e.lote(e.ct, op(campo.OpFijarRouterCambio, o.ID, map[string]any{"routerId": 77})), "aplicada")
	if d := e.ver(o.ID); d.CambioTipo.RouterID == nil || *d.CambioTipo.RouterID != 77 || d.CambioTipo.RouterNombre != "Router Centro" {
		t.Fatalf("router: %+v", d.CambioTipo)
	}

	e.falso.fijarServicio(strconv.FormatInt(s, 10), fmt.Sprintf(`{"id":%d,"estado":"activo","version":7}`, s))
	esperar(t, e.lote(e.ct, op(campo.OpCerrar, o.ID, map[string]any{"resultado": "exitosa"})), "aplicada")
	if d := e.ver(o.ID); d.CambioTipo.Envio.Estado != campo.EnvioCambioEnCola || d.CambioTipo.Envio.Operacion == nil || *d.CambioTipo.Envio.Operacion != "cambiar_tipo" {
		t.Fatalf("envío en cola: %+v", d.CambioTipo.Envio)
	}
	e.procesar()
	clave := fmt.Sprintf("iris:tipo:%d:1", o.ID)
	l := e.falso.porClave(clave)
	if l == nil || l.Ruta != fmt.Sprintf("/servicios/%d/cambiar-tipo", s) || l.Actor != "usuario:"+strconv.FormatInt(e.tec, 10) {
		t.Fatalf("cambiar-tipo: %+v", l)
	}
	if fmt.Sprint(l.JSON["plan_id"]) != "31" || fmt.Sprint(l.JSON["router_id"]) != "77" || l.JSON["motivo"] != "agregar_internet" ||
		fmt.Sprint(l.JSON["version"]) != "7" || l.JSON["origen_tipo"] != "iris_orden" || l.JSON["origen_id"] != strconv.FormatInt(o.ID, 10) ||
		len(l.JSON) != 6 {
		t.Fatalf("cuerpo de cambiar-tipo: %v", l.JSON)
	}
	if d := e.ver(o.ID); d.CambioTipo.Envio.Estado != campo.EnvioCambioHecho {
		t.Fatalf("envío hecho: %+v", d.CambioTipo.Envio)
	}
	// Auditado y con sus eventos (nunca el precio).
	if n := contar(t, `SELECT count(*) FROM auditoria.acciones WHERE accion = 'ordenes.crear_cambio_tipo' AND entidad_id = $1`, strconv.FormatInt(o.ID, 10)); n != 1 {
		t.Fatalf("auditoría de crear: %d", n)
	}
	for _, ev := range []string{campo.EventoCambioTipoPedido, campo.EventoCambioTipoRouter, campo.EventoCambioTipoEnviado} {
		if n := contar(t, `SELECT count(*) FROM integracion.outbox WHERE evento = $1 AND payload->>'orden_id' = $2 AND payload::text NOT LIKE '%275%'`,
			ev, strconv.FormatInt(o.ID, 10)); n != 1 {
			t.Fatalf("%s: %d", ev, n)
		}
	}
}

// Un 422 de Argos se muestra en la orden y no se reintenta.
func TestCambioTipoRechazoNoSeReintenta(t *testing.T) {
	e := nuevoEntornoCambio(t)
	s := e.servicio("suspendido", "internet", "{internet}", ptr(int64(77)))
	o := deber(e.m.CrearCambioTipo(e.cs, campo.EntradaCrearCambioTipo{ClienteID: 990, ServicioID: s, PlanID: 30,
		Motivo: campo.MotivoQuitarInternet}))(t)
	if d := e.ver(o.ID); d.CambioTipo.RequiereRouter || d.CambioTipo.Motivo != campo.MotivoQuitarInternet {
		t.Fatalf("cambio: %+v", d.CambioTipo)
	}
	// Un motivo que no describe el cambio, u otro sin texto.
	s2 := e.servicio("activo", "internet", "{internet}", ptr(int64(77)))
	if _, err := e.m.CrearCambioTipo(e.cs, campo.EntradaCrearCambioTipo{ClienteID: 990, ServicioID: s2, PlanID: 30, Motivo: campo.MotivoAgregarInternet}); codigoDe(err) != "validacion" {
		t.Fatalf("motivo que no aplica: %v", err)
	}
	if _, err := e.m.CrearCambioTipo(e.cs, campo.EntradaCrearCambioTipo{ClienteID: 990, ServicioID: s2, PlanID: 30, Motivo: campo.MotivoCambioOtro}); codigoDe(err) != "validacion" {
		t.Fatalf("otro sin texto: %v", err)
	}
	e.enSitio(o)
	e.falso.fijarServicio(strconv.FormatInt(s, 10), fmt.Sprintf(`{"id":%d,"estado":"suspendido","version":3}`, s))
	e.falso.rechazar("/cambiar-tipo", "servicio_no_activo")
	esperar(t, e.lote(e.ct, op(campo.OpCerrar, o.ID, map[string]any{"resultado": "exitosa"})), "aplicada")
	e.procesar()
	e.procesar()
	d := e.ver(o.ID)
	if d.CambioTipo.Envio.Estado != campo.EnvioCambioRechazado || d.CambioTipo.Envio.Codigo == nil || *d.CambioTipo.Envio.Codigo != "servicio_no_activo" {
		t.Fatalf("envío rechazado: %+v", d.CambioTipo.Envio)
	}
	n := 0
	for _, l := range e.falso.recibidas() {
		if l.Ruta == fmt.Sprintf("/servicios/%d/cambiar-tipo", s) {
			n++
		}
	}
	if n != 1 {
		t.Fatalf("cambiar-tipo se reintentó: %d llamadas", n)
	}
}

// Con el servicio pendiente_instalacion sale cambiar-plan entre tipos (sin la lectura de la versión).
func TestCambioTipoPendienteUsaCambiarPlan(t *testing.T) {
	e := nuevoEntornoCambio(t)
	s := e.servicio("pendiente_instalacion", "cable", "{cable}", nil)
	o := deber(e.m.CrearCambioTipo(e.cs, campo.EntradaCrearCambioTipo{ClienteID: 990, ServicioID: s, PlanID: 31}))(t)
	// El router lo elige un supervisor desde el panel (con la versión de la orden).
	f := e.ver(o.ID)
	deber(e.m.FijarRouterCambio.Ejecutar(e.cs, campo.EntradaFijarRouterCambio{ID: o.ID, RouterID: 77, Version: &f.Version}))(t)
	e.enSitio(o)
	lecturas := e.falso.lecturas()
	esperar(t, e.lote(e.ct, op(campo.OpCerrar, o.ID, map[string]any{"resultado": "exitosa"})), "aplicada")
	e.procesar()
	l := e.falso.porClave(fmt.Sprintf("iris:plan:%d:1", o.ID))
	if l == nil || l.Ruta != fmt.Sprintf("/servicios/%d/cambiar-plan", s) {
		t.Fatalf("cambiar-plan: %+v", l)
	}
	if fmt.Sprint(l.JSON["plan_id"]) != "31" || fmt.Sprint(l.JSON["router_id"]) != "77" || l.JSON["motivo"] != "otro" ||
		l.JSON["motivo_texto"] == nil || l.JSON["version"] != nil || l.JSON["origen_tipo"] != "iris_orden" {
		t.Fatalf("cuerpo de cambiar-plan: %v", l.JSON)
	}
	if e.falso.lecturas() != lecturas {
		t.Fatal("cambiar-plan no lee la versión del servicio")
	}
	if d := e.ver(o.ID); d.CambioTipo.Envio.Estado != campo.EnvioCambioHecho || *d.CambioTipo.Envio.Operacion != "cambiar_plan" {
		t.Fatalf("envío: %+v", d.CambioTipo.Envio)
	}
}

// Sin los planes de Argos, el panel no ofrece el cambio (ni lo crea).
func TestCambioTipoSinPlanesDeArgos(t *testing.T) {
	e := nuevoEntornoCambio(t)
	s := e.servicio("activo", "cable", "{cable}", nil)
	e.m = campo.Nuevo(campo.Config{Reloj: e.reloj.ahora, PlanesCambio: planesCambioFalsos{falla: true}})
	opc := deber(e.m.OpcionesCambioTipo(e.cs, campo.EntradaOpcionesCambioTipo{ClienteID: 990, ServicioID: s}))(t)
	if opc.Disponible || opc.Motivo == nil || *opc.Motivo != campo.MotivoArgosNoDisponible {
		t.Fatalf("opciones sin Argos: %+v", opc)
	}
	if _, err := e.m.CrearCambioTipo(e.cs, campo.EntradaCrearCambioTipo{ClienteID: 990, ServicioID: s, PlanID: 31}); codigoDe(err) != "no_disponible" {
		t.Fatalf("crear sin Argos: %v", err)
	}
}
