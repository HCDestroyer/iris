package campo_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/HCDestroyer/iris/apps/api/internal/campo"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/argos"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/pendientes"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// Cambio de tipo de servicio (contrato argosisp.md 0.15.1 §13.4, B36).

// planesCambioFalsos: GET /planes de Argos para el cambio de tipo.
type planesCambioFalsos struct {
	falla bool
	n     *atomic.Int32 // llamadas (nil: no se cuentan)
}

// horaOUUID: una fecha con hora o un UUID, como valor de un JSON.
var horaOUUID = regexp.MustCompile(`"(\d{4}-\d{2}-\d{2}T[0-9:.]+Z|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})"`)

func (p planesCambioFalsos) PlanesCambioTipo(context.Context, string) ([]argos.PlanCambioTipo, error) {
	if p.n != nil {
		p.n.Add(1)
	}
	if p.falla {
		return nil, errors.New("argos caído")
	}
	precio := func(s string) *argos.Decimal { d := argos.Decimal(s); return &d }
	gtq := "GTQ"
	return []argos.PlanCambioTipo{
		{ID: 30, Nombre: "TV Básica", Precio: precio("95.00"), Moneda: &gtq, TipoServicio: "cable", Componentes: []string{"cable"}},
		{ID: 31, Nombre: "TV + Internet 50", Precio: precio("275.00"), Moneda: &gtq, TipoServicio: "mixto", Componentes: []string{"internet", "cable"}},
		{ID: 32, Nombre: "Internet 30", Precio: precio("199.00"), Moneda: &gtq, TipoServicio: "internet", Componentes: []string{"internet"}},
		{ID: 33, Nombre: "Internet + IPTV", Precio: precio("315.00"), Moneda: &gtq, TipoServicio: "mixto", Componentes: []string{"internet", "iptv"}},
	}, nil
}

var servicioCambio atomic.Int64

func init() { servicioCambio.Store(99300) }

type entornoCambio struct {
	*entornoTitular
	tec    int64
	ct     context.Context
	planes *atomic.Int32
}

// nuevoEntornoCambio: Argos con el contrato 0.18.0, el cliente 990 y el router 77 de la empresa 1.
func nuevoEntornoCambio(t *testing.T) *entornoCambio {
	t.Helper()
	e := &entornoCambio{entornoTitular: nuevoEntornoTitular(t), planes: &atomic.Int32{}}
	pool := pruebas.Pool(t)
	ctx := context.Background()
	e.m = campo.Nuevo(campo.Config{Reloj: e.reloj.ahora, Adjuntos: campo.SinAdjuntosObligatorios{}, PlanesCambio: planesCambioFalsos{n: e.planes},
		Titular: campo.ConfigTitular{Cifrador: cifradorDe(t, e.entornoTitular), Conector: campo.ConectorDeArgos(e.am)}})
	// La respuesta de la lectura del servicio (pendiente_hecho) encola cambiar-tipo o cambiar-plan.
	e.m.SuscribirCambioTipo(e.bus, pool, slog.New(slog.NewTextHandler(io.Discard, nil)))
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

// mandar corre la cola hasta el envío: la lectura del servicio, su evento (que encola el cambio) y el
// cambio hacia Argos.
func (e *entornoCambio) mandar() {
	e.t.Helper()
	e.procesar()
	e.relay()
	e.procesar()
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
	if !opc.Disponible || opc.Servicio == nil || opc.Servicio.TipoServicio != "cable" || len(opc.Planes) != 3 || len(opc.Routers) != 1 || opc.Routers[0].ID != 77 {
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

	// El técnico (sin ordenes.crear_cambio_tipo) no ve el precio: ni en la orden, ni en su descripción, ni
	// en el paquete de campo.
	// El mismo texto que usan los fixtures de las pruebas de la PWA y de la app nativa.
	if o.Descripcion != "Cambiar el servicio de cable (TV) a internet y cable (TV): plan «TV + Internet 50». Configura el equipo y revisa el router en la orden antes de cerrar." {
		t.Fatalf("descripción: %q", o.Descripcion)
	}
	e.enSitio(o)
	paq := deber(e.m.Paquete(e.ct, campo.EntradaPaquete{}))(t)
	var oc *campo.OrdenCampo
	for i := range paq.Ordenes {
		if paq.Ordenes[i].ID == o.ID {
			oc = &paq.Ordenes[i]
		}
	}
	if oc == nil || oc.CambioTipo == nil || oc.CambioTipo.Precio != nil || oc.CambioTipo.Moneda != nil {
		t.Fatalf("el técnico ve el precio en el paquete: %+v", oc)
	}
	b, err := json.Marshal(oc)
	if err != nil {
		t.Fatal(err)
	}
	// Sin las horas ni los UUID: sus dígitos pueden traer un 275 por casualidad («…:51.275174Z»).
	if b = horaOUUID.ReplaceAll(b, []byte(`""`)); strings.Contains(string(b), "275") || strings.Contains(string(b), "GTQ") {
		t.Fatalf("el precio va en el paquete de campo: %s", b)
	}
	if n := contar(t, `SELECT count(*) FROM campo.ordenes WHERE id = $1 AND descripcion LIKE '%275%'`, o.ID); n != 0 {
		t.Fatal("el precio quedó en la descripción de la orden")
	}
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
	// Al cerrar solo se encola la lectura del servicio; la operación sale con su respuesta.
	if d := e.ver(o.ID); d.CambioTipo.Envio.Estado != campo.EnvioCambioEnCola || d.CambioTipo.Envio.Operacion != nil {
		t.Fatalf("envío en cola: %+v", d.CambioTipo.Envio)
	}
	e.mandar()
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
	if d := e.ver(o.ID); d.CambioTipo.Envio.Estado != campo.EnvioCambioHecho || d.CambioTipo.Envio.Operacion == nil ||
		*d.CambioTipo.Envio.Operacion != "cambiar_tipo" {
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
	e.mandar()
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

// M3: decide el estado que da Argos en la lectura, no el de la instantánea. Aquí la instantánea dice
// activo pero Argos responde pendiente_instalacion: sale cambiar-plan entre tipos (sin version).
func TestCambioTipoPendienteUsaCambiarPlan(t *testing.T) {
	e := nuevoEntornoCambio(t)
	s := e.servicio("activo", "cable", "{cable}", nil)
	o := deber(e.m.CrearCambioTipo(e.cs, campo.EntradaCrearCambioTipo{ClienteID: 990, ServicioID: s, PlanID: 31}))(t)
	// El router lo elige un supervisor desde el panel (con la versión de la orden).
	f := e.ver(o.ID)
	deber(e.m.FijarRouterCambio.Ejecutar(e.cs, campo.EntradaFijarRouterCambio{ID: o.ID, RouterID: 77, Version: &f.Version}))(t)
	e.enSitio(o)
	e.falso.fijarServicio(strconv.FormatInt(s, 10), fmt.Sprintf(`{"id":%d,"estado":"pendiente_instalacion","version":4}`, s))
	lecturas := e.falso.lecturas()
	esperar(t, e.lote(e.ct, op(campo.OpCerrar, o.ID, map[string]any{"resultado": "exitosa"})), "aplicada")
	e.mandar()
	if e.falso.lecturas() != lecturas+1 {
		t.Fatalf("lecturas del servicio: %d", e.falso.lecturas()-lecturas)
	}
	if l := e.falso.porClave(fmt.Sprintf("iris:tipo:%d:1", o.ID)); l != nil {
		t.Fatalf("con pendiente_instalacion no va cambiar-tipo: %+v", l)
	}
	l := e.falso.porClave(fmt.Sprintf("iris:plan:%d:1", o.ID))
	if l == nil || l.Ruta != fmt.Sprintf("/servicios/%d/cambiar-plan", s) {
		t.Fatalf("cambiar-plan: %+v", l)
	}
	if fmt.Sprint(l.JSON["plan_id"]) != "31" || fmt.Sprint(l.JSON["router_id"]) != "77" || l.JSON["motivo"] != "otro" ||
		l.JSON["motivo_texto"] == nil || l.JSON["version"] != nil || l.JSON["origen_tipo"] != "iris_orden" {
		t.Fatalf("cuerpo de cambiar-plan: %v", l.JSON)
	}
	if d := e.ver(o.ID); d.CambioTipo.Envio.Estado != campo.EnvioCambioHecho || *d.CambioTipo.Envio.Operacion != "cambiar_plan" {
		t.Fatalf("envío: %+v", d.CambioTipo.Envio)
	}
}

// I2: un 409 conflicto_version no se repite con la version vieja. «Reintentar» resuelve el pendiente
// (reemplazado) y lee otra vez el servicio; sale un cambiar-tipo nuevo, con la clave siguiente y la
// version actual, y Argos lo acepta.
func TestCambioTipoConflictoVersionReintentarLeeOtraVez(t *testing.T) {
	e := nuevoEntornoCambio(t)
	s := e.servicio("activo", "internet", "{internet}", ptr(int64(77)))
	o := deber(e.m.CrearCambioTipo(e.cs, campo.EntradaCrearCambioTipo{ClienteID: 990, ServicioID: s, PlanID: 30, Motivo: campo.MotivoQuitarInternet}))(t)
	e.enSitio(o)
	e.falso.fijarServicio(strconv.FormatInt(s, 10), fmt.Sprintf(`{"id":%d,"estado":"activo","version":7}`, s))
	e.falso.rechazar("/cambiar-tipo", "409:conflicto_version")
	esperar(t, e.lote(e.ct, op(campo.OpCerrar, o.ID, map[string]any{"resultado": "exitosa"})), "aplicada")
	e.mandar()
	clave1 := fmt.Sprintf("iris:tipo:%d:1", o.ID)
	if l := e.falso.porClave(clave1); l == nil || fmt.Sprint(l.JSON["version"]) != "7" {
		t.Fatalf("primer cambiar-tipo: %+v", l)
	}
	d := e.ver(o.ID)
	if d.CambioTipo.Envio.Estado != campo.EnvioCambioRechazado || d.CambioTipo.Envio.Codigo == nil || *d.CambioTipo.Envio.Codigo != "conflicto_version" {
		t.Fatalf("envío rechazado: %+v", d.CambioTipo.Envio)
	}
	// Solo no se reintenta.
	e.mandar()
	if n := e.llamadasCon(clave1); n != 1 {
		t.Fatalf("el 409 se reintentó solo: %d", n)
	}

	// Otra persona cambió el servicio en Argos: ahora va en la versión 8.
	e.falso.fijarServicio(strconv.FormatInt(s, 10), fmt.Sprintf(`{"id":%d,"estado":"activo","version":8}`, s))
	p := deber(pendientes.PorClave(context.Background(), pruebas.Pool(t), clave1))(t)
	deber(e.pend.Reintentar.Ejecutar(e.cs, pendientes.EntradaReintentar{ID: p.ID, Version: p.Version}))(t)
	if f := e.pendiente(clave1); f.Estado != pendientes.EstadoResueltoManual {
		t.Fatalf("el pendiente viejo: %+v", f)
	}
	if e.resueltoComo(clave1) != pendientes.ComoReemplazado {
		t.Fatalf("resuelto como %q", e.resueltoComo(clave1))
	}
	if d := e.ver(o.ID); d.CambioTipo.Envio.Estado != campo.EnvioCambioEnCola {
		t.Fatalf("envío tras reintentar: %+v", d.CambioTipo.Envio)
	}
	e.mandar()
	if n := e.llamadasCon(clave1); n != 1 {
		t.Fatalf("la clave vieja se repitió: %d", n)
	}
	l := e.falso.porClave(fmt.Sprintf("iris:tipo:%d:2", o.ID))
	if l == nil || fmt.Sprint(l.JSON["version"]) != "8" || fmt.Sprint(l.JSON["plan_id"]) != "30" || l.JSON["motivo"] != "quitar_internet" {
		t.Fatalf("cambiar-tipo nuevo: %+v", l)
	}
	if d := e.ver(o.ID); d.CambioTipo.Envio.Estado != campo.EnvioCambioHecho {
		t.Fatalf("envío: %+v", d.CambioTipo.Envio)
	}
	if n := contar(t, `SELECT count(*) FROM integracion.outbox WHERE evento = $1 AND payload->>'orden_id' = $2`,
		campo.EventoCambioTipoEnviado, strconv.FormatInt(o.ID, 10)); n != 2 {
		t.Fatalf("%s: %d", campo.EventoCambioTipoEnviado, n)
	}
	// Reintentar otra vez el viejo ya no hace nada.
	p = deber(pendientes.PorClave(context.Background(), pruebas.Pool(t), clave1))(t)
	if _, err := e.pend.Reintentar.Ejecutar(e.cs, pendientes.EntradaReintentar{ID: p.ID, Version: p.Version}); err == nil {
		t.Fatal("reintentar un pendiente reemplazado")
	}
}

// I3: agregar IPTV a un servicio de internet (que ya tiene red) también lleva router_id; sin elegir
// otro, va el actual del servicio.
func TestCambioTipoAgregaIPTVUsaElRouterActual(t *testing.T) {
	e := nuevoEntornoCambio(t)
	s := e.servicio("activo", "internet", "{internet}", ptr(int64(77)))
	opc := deber(e.m.OpcionesCambioTipo(e.cs, campo.EntradaOpcionesCambioTipo{ClienteID: 990, ServicioID: s}))(t)
	var iptv *campo.PlanCambioTipo
	for i := range opc.Planes {
		if opc.Planes[i].ID == 33 {
			iptv = &opc.Planes[i]
		}
	}
	if iptv == nil || !iptv.RequiereRouter {
		t.Fatalf("internet → internet + IPTV requiere router: %+v", opc.Planes)
	}
	o := deber(e.m.CrearCambioTipo(e.cs, campo.EntradaCrearCambioTipo{ClienteID: 990, ServicioID: s, PlanID: 33,
		Motivo: campo.MotivoCambioOtro, MotivoTexto: ptr("Agrega IPTV")}))(t)
	d := e.ver(o.ID)
	if !d.CambioTipo.RequiereRouter || d.CambioTipo.RouterID != nil || d.CambioTipo.RouterActualID == nil || *d.CambioTipo.RouterActualID != 77 {
		t.Fatalf("cambio: %+v", d.CambioTipo)
	}
	e.enSitio(o)
	e.falso.fijarServicio(strconv.FormatInt(s, 10), fmt.Sprintf(`{"id":%d,"estado":"activo","version":2}`, s))
	// Cierra sin elegir router: va el actual.
	esperar(t, e.lote(e.ct, op(campo.OpCerrar, o.ID, map[string]any{"resultado": "exitosa"})), "aplicada")
	e.mandar()
	l := e.falso.porClave(fmt.Sprintf("iris:tipo:%d:1", o.ID))
	if l == nil || fmt.Sprint(l.JSON["router_id"]) != "77" || fmt.Sprint(l.JSON["plan_id"]) != "33" || l.JSON["motivo"] != "otro" ||
		l.JSON["motivo_texto"] != "Agrega IPTV" {
		t.Fatalf("cambiar-tipo: %+v", l)
	}
}

// I3: de IPTV a internet e IPTV: sin router en el servicio, el cierre lo pide y va el que eligió el
// técnico.
func TestCambioTipoIPTVAgregaInternetPideRouter(t *testing.T) {
	e := nuevoEntornoCambio(t)
	s := e.servicio("activo", "iptv", "{iptv}", nil)
	o := deber(e.m.CrearCambioTipo(e.cs, campo.EntradaCrearCambioTipo{ClienteID: 990, ServicioID: s, PlanID: 33}))(t)
	if d := e.ver(o.ID); !d.CambioTipo.RequiereRouter || d.CambioTipo.Motivo != campo.MotivoAgregarInternet || d.CambioTipo.RouterActualID != nil {
		t.Fatalf("cambio: %+v", d.CambioTipo)
	}
	e.enSitio(o)
	r := e.lote(e.ct, op(campo.OpCerrar, o.ID, map[string]any{"resultado": "exitosa"}))
	if r.Resultados[0].Error == nil || r.Resultados[0].Error.Codigo() != "cierre_incompleto" {
		t.Fatalf("cerrar sin router: %+v", r.Resultados[0])
	}
	esperar(t, e.lote(e.ct, op(campo.OpFijarRouterCambio, o.ID, map[string]any{"routerId": 77})), "aplicada")
	e.falso.fijarServicio(strconv.FormatInt(s, 10), fmt.Sprintf(`{"id":%d,"estado":"activo","version":5}`, s))
	esperar(t, e.lote(e.ct, op(campo.OpCerrar, o.ID, map[string]any{"resultado": "exitosa"})), "aplicada")
	e.mandar()
	l := e.falso.porClave(fmt.Sprintf("iris:tipo:%d:1", o.ID))
	if l == nil || fmt.Sprint(l.JSON["router_id"]) != "77" || l.JSON["motivo"] != "agregar_internet" || fmt.Sprint(l.JSON["version"]) != "5" {
		t.Fatalf("cambiar-tipo: %+v", l)
	}
}

// M1: sin ordenes.crear_cambio_tipo (un técnico, o despacho con ordenes.crear), 403 y no se llama a Argos
// (ni la instantánea ni los planes).
func TestCambioTipoSinPermisoNoLlamaAArgos(t *testing.T) {
	e := nuevoEntornoCambio(t)
	s := e.servicio("activo", "cable", "{cable}", nil)
	var aseguradas atomic.Int32
	e.m = campo.Nuevo(campo.Config{Reloj: e.reloj.ahora, PlanesCambio: planesCambioFalsos{n: e.planes},
		AsegurarArgos: func(context.Context, int64, *int64) error { aseguradas.Add(1); return nil }})
	despacho := pruebas.ContextoUsuarioEnEmpresa(pruebas.Pool(t), e.sup, 1, permisosDe("despacho")...)
	for nombre, ctx := range map[string]context.Context{"técnico": e.ct, "despacho": despacho} {
		if _, err := e.m.OpcionesCambioTipo(ctx, campo.EntradaOpcionesCambioTipo{ClienteID: 990, ServicioID: s}); codigoDe(err) != "prohibido" {
			t.Fatalf("opciones como %s: %v", nombre, err)
		}
		if _, err := e.m.CrearCambioTipo(ctx, campo.EntradaCrearCambioTipo{ClienteID: 990, ServicioID: s, PlanID: 31}); codigoDe(err) != "prohibido" {
			t.Fatalf("crear como %s: %v", nombre, err)
		}
	}
	if e.planes.Load() != 0 || aseguradas.Load() != 0 {
		t.Fatalf("llamó a Argos sin permiso: planes %d, instantánea %d", e.planes.Load(), aseguradas.Load())
	}
	for _, rol := range []string{"admin", "supervisor"} {
		if !slices.Contains(permisosDe(rol), nucleo.PermOrdenesCrearCambioTipo) {
			t.Fatalf("%s sin ordenes.crear_cambio_tipo", rol)
		}
	}
	for _, rol := range []string{"despacho", "tecnico", "soporte", "ventas", "lectura"} {
		if slices.Contains(permisosDe(rol), nucleo.PermOrdenesCrearCambioTipo) {
			t.Fatalf("%s con ordenes.crear_cambio_tipo", rol)
		}
	}
	// Con el permiso, sí.
	deber(e.m.OpcionesCambioTipo(e.cs, campo.EntradaOpcionesCambioTipo{ClienteID: 990, ServicioID: s}))(t)
	if e.planes.Load() != 1 || aseguradas.Load() != 1 {
		t.Fatalf("con permiso: planes %d, instantánea %d", e.planes.Load(), aseguradas.Load())
	}
}

// M2: una orden cerrada cuyo envío sigue en la cola (la lectura o el cambio sin terminar) cuenta como
// cambio abierto; al quedar hecho, se puede pedir otro.
func TestCambioTipoAbiertoMientrasSigueEnLaCola(t *testing.T) {
	e := nuevoEntornoCambio(t)
	s := e.servicio("activo", "internet", "{internet}", ptr(int64(77)))
	o := deber(e.m.CrearCambioTipo(e.cs, campo.EntradaCrearCambioTipo{ClienteID: 990, ServicioID: s, PlanID: 30, Motivo: campo.MotivoQuitarInternet}))(t)
	e.enSitio(o)
	e.falso.fijarServicio(strconv.FormatInt(s, 10), "503")
	esperar(t, e.lote(e.ct, op(campo.OpCerrar, o.ID, map[string]any{"resultado": "exitosa"})), "aplicada")
	abierto := func(paso string) {
		t.Helper()
		if _, err := e.m.CrearCambioTipo(e.cs, campo.EntradaCrearCambioTipo{ClienteID: 990, ServicioID: s, PlanID: 31,
			Motivo: campo.MotivoAgregarCable}); codigoDe(err) != campo.MotivoCambioAbierto {
			t.Fatalf("%s: %v", paso, err)
		}
		if opc := deber(e.m.OpcionesCambioTipo(e.cs, campo.EntradaOpcionesCambioTipo{ClienteID: 990, ServicioID: s}))(t); opc.Disponible ||
			opc.Motivo == nil || *opc.Motivo != campo.MotivoCambioAbierto {
			t.Fatalf("opciones %s: %+v", paso, opc)
		}
	}
	abierto("lectura en la cola")
	e.procesar() // Argos no responde: la lectura sigue viva
	abierto("lectura reintentando")
	e.falso.fijarServicio(strconv.FormatInt(s, 10), fmt.Sprintf(`{"id":%d,"estado":"activo","version":3}`, s))
	e.falso.rechazar("/cambiar-tipo", "503")
	e.reloj.avanzar(time.Hour)
	e.mandar() // la lectura queda hecha; el cambio, reintentando
	abierto("cambio en la cola")
	e.reloj.avanzar(time.Hour)
	e.procesar()
	if d := e.ver(o.ID); d.CambioTipo.Envio.Estado != campo.EnvioCambioHecho {
		t.Fatalf("envío: %+v", d.CambioTipo.Envio)
	}
	deber(e.m.CrearCambioTipo(e.cs, campo.EntradaCrearCambioTipo{ClienteID: 990, ServicioID: s, PlanID: 31, Motivo: campo.MotivoAgregarCable}))(t)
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

// Una lectura del servicio que nadie pudo hacer (Argos respondió 4xx) y que alguien resuelve a mano no
// deja el servicio con cambio_abierto para siempre.
func TestCambioTipoLecturaResueltaAMano(t *testing.T) {
	e := nuevoEntornoCambio(t)
	s := e.servicio("activo", "internet", "{internet}", ptr(int64(77)))
	o := deber(e.m.CrearCambioTipo(e.cs, campo.EntradaCrearCambioTipo{ClienteID: 990, ServicioID: s, PlanID: 30, Motivo: campo.MotivoQuitarInternet}))(t)
	e.enSitio(o)
	// Sin el servicio en Argos, la lectura responde 404.
	esperar(t, e.lote(e.ct, op(campo.OpCerrar, o.ID, map[string]any{"resultado": "exitosa"})), "aplicada")
	e.mandar()
	clave := fmt.Sprintf("iris:leer_servicio:%d:1", o.ID)
	if f := e.pendiente(clave); f.Estado != pendientes.EstadoFallidoNegocio {
		t.Fatalf("lectura: %+v", f)
	}
	crear := func() error {
		_, err := e.m.CrearCambioTipo(e.cs, campo.EntradaCrearCambioTipo{ClienteID: 990, ServicioID: s, PlanID: 30, Motivo: campo.MotivoQuitarInternet})
		return err
	}
	if err := crear(); codigoDe(err) != campo.MotivoCambioAbierto {
		t.Fatalf("con la lectura rechazada sigue abierto: %v", err)
	}
	p := deber(pendientes.PorClave(context.Background(), pruebas.Pool(t), clave))(t)
	deber(e.pend.ResolverManual.Ejecutar(e.cs, pendientes.EntradaResolverManual{ID: p.ID, Version: p.Version, Motivo: "Cambiado a mano en Argos"}))(t)

	if d := e.ver(o.ID); d.CambioTipo.Envio.Estado != campo.EnvioCambioResuelto {
		t.Fatalf("envío: %+v", d.CambioTipo.Envio)
	}
	if err := crear(); err != nil {
		t.Fatalf("con la lectura resuelta a mano se puede pedir otro: %v", err)
	}
}

// Dos personas pulsan «Reintentar» a la vez sobre el mismo cambiar_tipo rechazado: una lo reenvía y la
// otra recibe 409 (nunca un 500 ni dos lecturas).
func TestCambioTipoReintentarALaVez(t *testing.T) {
	e := nuevoEntornoCambio(t)
	s := e.servicio("activo", "internet", "{internet}", ptr(int64(77)))
	o := deber(e.m.CrearCambioTipo(e.cs, campo.EntradaCrearCambioTipo{ClienteID: 990, ServicioID: s, PlanID: 30, Motivo: campo.MotivoQuitarInternet}))(t)
	e.enSitio(o)
	e.falso.fijarServicio(strconv.FormatInt(s, 10), fmt.Sprintf(`{"id":%d,"estado":"activo","version":7}`, s))
	e.falso.rechazar("/cambiar-tipo", "409:conflicto_version")
	esperar(t, e.lote(e.ct, op(campo.OpCerrar, o.ID, map[string]any{"resultado": "exitosa"})), "aplicada")
	e.mandar()
	p := deber(pendientes.PorClave(context.Background(), pruebas.Pool(t), fmt.Sprintf("iris:tipo:%d:1", o.ID)))(t)
	errs := make(chan error, 2)
	for range 2 {
		go func() {
			_, err := e.pend.Reintentar.Ejecutar(e.cs, pendientes.EntradaReintentar{ID: p.ID, Version: p.Version})
			errs <- err
		}()
	}
	var ok, conflicto int
	for range 2 {
		switch err := <-errs; {
		case err == nil:
			ok++
		case codigoDe(err) == "conflicto_version":
			conflicto++
		default:
			t.Fatalf("el segundo reintento: %v", err)
		}
	}
	if ok != 1 || conflicto != 1 {
		t.Fatalf("reintentos a la vez: %d bien, %d con 409", ok, conflicto)
	}
	if n := contar(t, `SELECT count(*) FROM integracion.pendientes WHERE idempotency_key = $1`, fmt.Sprintf("iris:leer_servicio:%d:2", o.ID)); n != 1 {
		t.Fatalf("lecturas nuevas: %d", n)
	}
}

// Un rol propio con solo ordenes.crear_cambio_tipo (sin ordenes.crear) abre la orden de cambio de
// tipo; la auditoría guarda las dos acciones.
func TestCambioTipoSoloConSuPermiso(t *testing.T) {
	e := nuevoEntornoCambio(t)
	s := e.servicio("activo", "cable", "{cable}", nil)
	ctx := pruebas.ContextoUsuarioEnEmpresa(pruebas.Pool(t), e.sup, 1, nucleo.PermOrdenesCrearCambioTipo, nucleo.PermOrdenesVer)
	deber(e.m.OpcionesCambioTipo(ctx, campo.EntradaOpcionesCambioTipo{ClienteID: 990, ServicioID: s}))(t)
	o := deber(e.m.CrearCambioTipo(ctx, campo.EntradaCrearCambioTipo{ClienteID: 990, ServicioID: s, PlanID: 31, ClaveIdempotencia: "solo-" + pruebas.Unico()}))(t)
	for _, accion := range []string{"ordenes.crear", "ordenes.crear_cambio_tipo"} {
		if n := contar(t, `SELECT count(*) FROM auditoria.acciones WHERE accion = $1 AND entidad_id = $2 AND resultado = 'ok'`, accion, strconv.FormatInt(o.ID, 10)); n != 1 {
			t.Fatalf("auditoría %s: %d", accion, n)
		}
	}
	// ordenes.crear solo no abre un cambio de tipo.
	sinPropio := pruebas.ContextoUsuarioEnEmpresa(pruebas.Pool(t), e.sup, 1, nucleo.PermOrdenesCrear)
	if _, err := e.m.CrearCambioTipo(sinPropio, campo.EntradaCrearCambioTipo{ClienteID: 990, ServicioID: s, PlanID: 31}); codigoDe(err) != "prohibido" {
		t.Fatalf("solo ordenes.crear: %v", err)
	}
}

// Una Idempotency-Key que ya abrió otra orden (no un cambio de tipo) no devuelve esa orden como si fuera
// el cambio pedido: 422 idempotency_key_reutilizada. La misma clave del mismo cambio sí la devuelve.
func TestCambioTipoClaveDeOtraOrden(t *testing.T) {
	e := nuevoEntornoCambio(t)
	s := e.servicio("activo", "cable", "{cable}", nil)
	clave := "reusada-" + pruebas.Unico()
	visita := deber(e.m.CrearOrden.Ejecutar(e.cs, campo.EntradaCrearOrden{Tipo: "visita", Direccion: ptr("Zona 10"),
		ClienteID: ptr(int64(990)), ServicioID: &s, ClaveIdempotencia: clave}))(t)
	_, err := e.m.CrearCambioTipo(e.cs, campo.EntradaCrearCambioTipo{ClienteID: 990, ServicioID: s, PlanID: 31, ClaveIdempotencia: clave})
	var p *nucleo.Problema
	if !errors.As(err, &p) || p.Status != 422 || p.Codigo() != "idempotency_key_reutilizada" {
		t.Fatalf("clave de la visita %d: %v", visita.ID, err)
	}
	if n := contar(t, `SELECT count(*) FROM campo.cambios_tipo WHERE servicio_id = $1`, s); n != 0 {
		t.Fatalf("se guardó un cambio con la clave de otra orden: %d", n)
	}
	// El mismo cambio repetido con su clave devuelve su orden (sin abrir otra).
	otra := "cambio-" + pruebas.Unico()
	o := deber(e.m.CrearCambioTipo(e.cs, campo.EntradaCrearCambioTipo{ClienteID: 990, ServicioID: s, PlanID: 31, ClaveIdempotencia: otra}))(t)
	if r := deber(e.m.CrearCambioTipo(e.cs, campo.EntradaCrearCambioTipo{ClienteID: 990, ServicioID: s, PlanID: 31, ClaveIdempotencia: otra}))(t); r.ID != o.ID || r.Tipo != "cambio_tipo" {
		t.Fatalf("repetición: %+v", r)
	}
}
