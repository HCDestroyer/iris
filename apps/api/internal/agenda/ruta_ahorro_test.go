package agenda_test

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/HCDestroyer/iris/apps/api/internal/agenda"
	"github.com/HCDestroyer/iris/apps/api/internal/campo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

func (r *reloj) poner(t time.Time) { r.mu.Lock(); defer r.mu.Unlock(); r.t = t }

func posicionDe(t *testing.T, tec int64, p [2]float64, cuando time.Time) {
	t.Helper()
	if _, err := pruebas.Pool(t).Exec(context.Background(), `WITH previa AS (UPDATE campo.posiciones_ultimas
			SET lat = $2, lon = $3, registrada_en = $4, recibida_en = $4 WHERE tecnico_id = $1 RETURNING 1)
		INSERT INTO campo.posiciones_ultimas (tecnico_id, empresa_id, lat, lon, registrada_en, recibida_en)
		SELECT $1, NULL, $2, $3, $4, $4 WHERE NOT EXISTS (SELECT 1 FROM previa)`, tec, p[0], p[1], cuando); err != nil {
		t.Fatal(err)
	}
}

// El ahorro se mide contra visitar las paradas en el orden de sus citas (C 10:00, A 13:00, D 15:00):
// 20 + 10 + 20 = 50 min; la propuesta, 30.
func TestRutaAhorro(t *testing.T) {
	s := nuevoEscenarioRuta(t, nuevoOSRMFalso(t))
	r := deber(s.e.ag.ProponerRuta(s.cd, agenda.EntradaProponerRuta{TecnicoID: s.tec, Fecha: jueves}))(t)
	if r.ViajeOriginalSeg == nil || *r.ViajeOriginalSeg != 50*60 || r.DistanciaOriginalM == nil || *r.DistanciaOriginalM != 50*400 ||
		r.ViajeSeg != 30*60 || r.DistanciaM != 30*400 || r.Automatica {
		t.Fatalf("ahorro: %+v", r.Ruta)
	}
	l := deber(s.e.ag.ListarRutas.Ejecutar(s.cd, agenda.EntradaListarRutas{Fecha: jueves, TecnicoID: s.tec}))(t)
	if len(l.Data) != 1 || l.Data[0].ViajeOriginalSeg == nil || *l.Data[0].ViajeOriginalSeg != 50*60 {
		t.Fatalf("ahorro en la lista: %+v", l.Data)
	}
	// En el orden de las citas no hay ahorro.
	m := deber(s.e.ag.ProponerRuta(s.cd, agenda.EntradaProponerRuta{TecnicoID: s.tec, Fecha: jueves, OrdenIDs: []int64{s.oC.ID, s.oA.ID, s.oD.ID}}))(t)
	if m.ViajeSeg != *m.ViajeOriginalSeg || m.DistanciaM != *m.DistanciaOriginalM {
		t.Fatalf("manual igual al original: %+v", m.Ruta)
	}
}

// Una orden de prioridad alta va antes aunque se maneje un poco más, sin fallar la ventana de otra.
func TestRutaPrioridad(t *testing.T) {
	s := nuevoEscenarioRuta(t, nuevoOSRMFalso(t))
	if _, err := pruebas.Pool(t).Exec(context.Background(), "UPDATE campo.ordenes SET prioridad = 'alta' WHERE id = $1", s.oC.ID); err != nil {
		t.Fatal(err)
	}
	r := deber(s.e.ag.ProponerRuta(s.cd, agenda.EntradaProponerRuta{TecnicoID: s.tec, Fecha: jueves}))(t)
	if fmt.Sprint(ordenesDe(r)) != fmt.Sprint([]int64{s.oC.ID, s.oA.ID, s.oD.ID}) || r.FueraDeVentana != 0 ||
		r.Paradas[0].Prioridad != "alta" || r.Paradas[1].Prioridad != "normal" {
		t.Fatalf("la urgente primero: %v %+v", ordenesDe(r), r.Paradas)
	}
	// Urgente con ventana por la tarde (D, 14:30): no se va a esperar en la puerta desde la mañana.
	if _, err := pruebas.Pool(t).Exec(context.Background(), "UPDATE campo.ordenes SET prioridad = CASE WHEN id = $1 THEN 'alta' ELSE 'normal' END WHERE id IN ($1, $2)",
		s.oD.ID, s.oC.ID); err != nil {
		t.Fatal(err)
	}
	r = deber(s.e.ag.ProponerRuta(s.cd, agenda.EntradaProponerRuta{TecnicoID: s.tec, Fecha: jueves}))(t)
	if fmt.Sprint(ordenesDe(r)) != fmt.Sprint([]int64{s.oA.ID, s.oC.ID, s.oD.ID}) || !r.TerminaEn.Equal(gt(3, 15, 30)) {
		t.Fatalf("urgente con ventana tardía: %v termina %v", ordenesDe(r), r.TerminaEn)
	}
}

// Una cita que cambió de hora sin marcar el borrador (carrera con despacho) no se publica.
func TestPublicarRutaConHoraVieja(t *testing.T) {
	s := nuevoEscenarioRuta(t, nil)
	r := deber(s.e.ag.ProponerRuta(s.cd, agenda.EntradaProponerRuta{TecnicoID: s.tec, Fecha: jueves}))(t)
	if _, err := pruebas.Pool(t).Exec(context.Background(), "UPDATE agenda.citas SET inicio = inicio + interval '30 minutes', fin = fin + interval '30 minutes' WHERE orden_id = $1", s.oC.ID); err != nil {
		t.Fatal(err)
	}
	_, err := s.e.ag.Publicar.Ejecutar(s.cd, agenda.EntradaPublicarRuta{ID: r.ID, Version: r.Version})
	problema(t, err, 422, "ruta_desactualizada")
}

// Publicar y mover una orden a la vez no se interbloquean (mismo orden de candados).
func TestPublicarYMoverALaVez(t *testing.T) {
	s := nuevoEscenarioRuta(t, nil)
	r := deber(s.e.ag.ProponerRuta(s.cd, agenda.EntradaProponerRuta{TecnicoID: s.tec, Fecha: jueves}))(t)
	deber(s.e.ag.Publicar.Ejecutar(s.cd, agenda.EntradaPublicarRuta{ID: r.ID, Version: r.Version}))(t)
	oC := s.oC
	for i := range 25 {
		// Deja la publicada desactualizada y un borrador nuevo: el caso normal tras un recálculo.
		oC = deber(s.e.cmp.ReprogramarOrden.Ejecutar(s.cd, campo.EntradaProgramarOrden{ID: oC.ID, Version: oC.Version, Inicio: gt(3, 10, 2*i%60), Motivo: ptr("antes")}))(t)
		b := deber(s.e.ag.ProponerRuta(s.cd, agenda.EntradaProponerRuta{TecnicoID: s.tec, Fecha: jueves}))(t)
		errs := make(chan error, 1)
		go func() {
			_, err := s.e.ag.Publicar.Ejecutar(s.cd, agenda.EntradaPublicarRuta{ID: b.ID, Version: b.Version})
			errs <- err
		}()
		var err error
		oC, err = s.e.cmp.ReprogramarOrden.Ejecutar(s.cd, campo.EntradaProgramarOrden{ID: oC.ID, Version: oC.Version, Inicio: gt(3, 10, (2*i+1)%60), Motivo: ptr("a la vez")})
		if err != nil {
			t.Fatalf("mover, vuelta %d: %v", i, err)
		}
		if err := <-errs; err != nil {
			var p *nucleo.Problema
			if !errors.As(err, &p) || p.Codigo() == "concurrencia" {
				t.Fatalf("publicar, vuelta %d: %v", i, err)
			}
		}
	}
}

// La propuesta espera a quien está moviendo una de sus órdenes y no guarda el plan viejo.
func TestProponerRutaMientrasSeMueveUnaOrden(t *testing.T) {
	s := nuevoEscenarioRuta(t, nil)
	ctx, pool := context.Background(), pruebas.Pool(t)
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, "SELECT 1 FROM campo.ordenes WHERE id = $1 FOR UPDATE", s.oC.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, "UPDATE agenda.citas SET inicio = inicio + interval '30 minutes', fin = fin + interval '30 minutes' WHERE orden_id = $1", s.oC.ID); err != nil {
		t.Fatal(err)
	}
	fin := make(chan error, 1)
	go func() {
		_, err := s.e.ag.ProponerRuta(s.cd, agenda.EntradaProponerRuta{TecnicoID: s.tec, Fecha: jueves})
		fin <- err
	}()
	for limite := time.Now().Add(5 * time.Second); contar(t, "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'") == 0; {
		if time.Now().After(limite) {
			t.Fatal("la propuesta debía esperar el candado de la orden")
		}
		time.Sleep(20 * time.Millisecond)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	problema(t, <-fin, 409, "ordenes_cambiaron")
	if n := contar(t, "SELECT count(*) FROM agenda.rutas WHERE tecnico_id = $1", s.tec); n != 0 {
		t.Fatalf("no debía quedar un borrador viejo: %d", n)
	}
}

func TestRutaPuntoDePartida(t *testing.T) {
	s := nuevoEscenarioRuta(t, nuevoOSRMFalso(t))
	e := s.e
	proponer := func(salida string) (agenda.RutaDetalle, error) {
		return e.ag.ProponerRuta(s.cd, agenda.EntradaProponerRuta{TecnicoID: s.tec, Fecha: jueves, Salida: salida})
	}
	// Otro día: no hay «donde está».
	_, err := proponer("posicion")
	problema(t, err, 422, "sin_posicion")
	// El jueves a las 07:00, sin posición y con una vieja.
	e.reloj.poner(gt(3, 7, 0))
	_, err = proponer("posicion")
	problema(t, err, 422, "sin_posicion")
	posicionDe(t, s.tec, puntoC, gt(3, 4, 0))
	_, err = proponer("posicion")
	problema(t, err, 422, "sin_posicion")
	// Con una reciente sale de ahí, aunque todavía no empiece el turno.
	posicionDe(t, s.tec, puntoC, gt(3, 6, 55))
	r := deber(proponer("posicion"))(t)
	if r.OrigenSalida != "posicion" || r.SalidaLat == nil || *r.SalidaLat != puntoC[0] || r.Paradas[0].OrdenID != s.oC.ID || r.Paradas[0].ViajeSeg != 0 {
		t.Fatalf("desde donde está: %+v %+v", r.Ruta, r.Paradas[0])
	}
	if b := deber(proponer("base"))(t); b.OrigenSalida != "base" || *b.SalidaLat != puntoBase[0] {
		t.Fatalf("desde la base: %+v", b.Ruta)
	}
	// Sin permiso de ver posiciones no se dice ni si hay una.
	sin := conAlcance(t, s.desp, map[string][]contexto.Alcance{"rutas.ver": {{}}, "rutas.proponer": {{}}})
	_, err = e.ag.ProponerRuta(sin, agenda.EntradaProponerRuta{TecnicoID: s.tec, Fecha: jueves, Salida: "posicion"})
	problema(t, err, 403, "prohibido")

	// Con una parada en curso se sigue desde ella; ya terminada, desde donde está.
	ct := como(t, s.tec, "tecnico")
	e.reloj.poner(gt(3, 8, 5))
	a := deber(e.cmp.IniciarCamino.Ejecutar(ct, campo.EntradaPosicion{ID: s.oA.ID, Version: s.oA.Version}))(t)
	if r = deber(proponer("posicion"))(t); r.OrigenSalida != "ultima_parada" {
		t.Fatalf("en curso: %+v", r.Ruta)
	}
	e.reloj.poner(gt(3, 8, 15))
	a = deber(e.cmp.Llegar.Ejecutar(ct, campo.EntradaPosicion{ID: a.ID, Version: a.Version}))(t)
	e.reloj.poner(gt(3, 8, 50))
	deber(e.cmp.FallarOrden.Ejecutar(ct, campo.EntradaFallarOrden{ID: a.ID, Version: a.Version, MotivoFalla: "cliente_ausente"}))(t)
	e.reloj.poner(gt(3, 9, 0))
	posicionDe(t, s.tec, puntoD, gt(3, 8, 58))
	r = deber(proponer("posicion"))(t)
	if r.OrigenSalida != "posicion" || *r.SalidaLat != puntoD[0] || len(r.Paradas) != 3 || !r.Paradas[0].Fija ||
		r.Paradas[1].OrdenID != s.oC.ID || r.Paradas[1].ViajeSeg != 10*60 || !r.Paradas[1].LlegadaEstimada.Equal(gt(3, 9, 10)) {
		t.Fatalf("reanuda desde donde está: %+v %+v", r.Ruta, r.Paradas)
	}

	// Sin punto de partida en la ficha.
	if _, err := pruebas.Pool(t).Exec(context.Background(), "UPDATE agenda.tecnicos SET base_lat = NULL, base_lon = NULL WHERE usuario_id = $1", s.tec); err != nil {
		t.Fatal(err)
	}
	_, err = proponer("base")
	problema(t, err, 422, "sin_base")
}

// Al cambiar una orden, el worker propone otra ruta sola: un borrador, nunca la publicada.
func TestRecalcularRutas(t *testing.T) {
	s := nuevoEscenarioRuta(t, nuevoOSRMFalso(t))
	e, ctx, pool := s.e, context.Background(), pruebas.Pool(t)
	recalcular := func() {
		t.Helper()
		if _, err := e.ag.RecalcularRutas(ctx, pool, nil); err != nil {
			t.Fatal(err)
		}
	}
	lista := func() []agenda.Ruta {
		t.Helper()
		return deber(e.ag.ListarRutas.Ejecutar(s.cd, agenda.EntradaListarRutas{Fecha: jueves, TecnicoID: s.tec}))(t).Data
	}
	r := deber(e.ag.ProponerRuta(s.cd, agenda.EntradaProponerRuta{TecnicoID: s.tec, Fecha: jueves}))(t)
	r = deber(e.ag.Publicar.Ejecutar(s.cd, agenda.EntradaPublicarRuta{ID: r.ID, Version: r.Version}))(t)
	recalcular()
	if l := lista(); len(l) != 1 {
		t.Fatalf("vigente: no se recalcula: %+v", l)
	}
	oC := deber(e.cmp.ReprogramarOrden.Ejecutar(s.cd, campo.EntradaProgramarOrden{ID: s.oC.ID, Version: s.oC.Version, Inicio: gt(4, 10, 0), Motivo: ptr("viernes")}))(t)
	recalcular() // recién cambió: espera por si vienen más cambios
	if l := lista(); len(l) != 1 {
		t.Fatalf("sin esperar: %+v", l)
	}
	e.reloj.poner(gt(2, 9, 1))
	recalcular()
	l := lista()
	if len(l) != 2 || l[0].Estado != "borrador" || !l[0].Automatica || l[0].TotalParadas != 2 || l[0].Desactualizada || l[0].Motor != "osrm" ||
		l[1].ID != r.ID || l[1].Estado != "publicada" {
		t.Fatalf("recalculada como borrador: %+v", l)
	}
	if ev := ultimoEventoRuta(t, "ruta.propuesta", l[0].ID); ev["automatica"] != true {
		t.Fatalf("evento: %+v", ev)
	}
	version := l[0].Version
	recalcular()
	if l = lista(); l[0].Version != version {
		t.Fatal("con una propuesta vigente no se vuelve a calcular")
	}
	// Un borrador con el orden puesto a mano no se pisa.
	m := deber(e.ag.ProponerRuta(s.cd, agenda.EntradaProponerRuta{TecnicoID: s.tec, Fecha: jueves, OrdenIDs: []int64{s.oD.ID, s.oA.ID}}))(t)
	deber(e.cmp.ReprogramarOrden.Ejecutar(s.cd, campo.EntradaProgramarOrden{ID: oC.ID, Version: oC.Version, Inicio: gt(3, 11, 0), Motivo: ptr("jueves")}))(t)
	e.reloj.poner(gt(2, 9, 3))
	recalcular()
	if l = lista(); l[0].ID != m.ID || l[0].Modo != "manual" || !l[0].Desactualizada {
		t.Fatalf("manual intacta: %+v", l[0])
	}
}

// El recálculo respeta el punto de partida que pidió despacho y un cambio tardío también lo despierta.
func TestRecalcularRutasSalidaYCambioTardio(t *testing.T) {
	s := nuevoEscenarioRuta(t, nuevoOSRMFalso(t))
	e, ctx, pool := s.e, context.Background(), pruebas.Pool(t)
	e.reloj.poner(gt(3, 7, 0))
	posicionDe(t, s.tec, puntoC, gt(3, 6, 55))
	r := deber(e.ag.ProponerRuta(s.cd, agenda.EntradaProponerRuta{TecnicoID: s.tec, Fecha: jueves, Salida: "posicion"}))(t)
	r = deber(e.ag.Publicar.Ejecutar(s.cd, agenda.EntradaPublicarRuta{ID: r.ID, Version: r.Version}))(t)
	mover := func(o campo.Orden, a time.Time) campo.Orden {
		return deber(e.cmp.ReprogramarOrden.Ejecutar(s.cd, campo.EntradaProgramarOrden{ID: o.ID, Version: o.Version, Inicio: a, Motivo: ptr("cambio")}))(t)
	}
	borradores := func() []agenda.Ruta {
		t.Helper()
		return deber(e.ag.ListarRutas.Ejecutar(s.cd, agenda.EntradaListarRutas{Fecha: jueves, TecnicoID: s.tec, Estado: "borrador"}))(t).Data
	}
	// Todo a otro día: nada que proponer.
	oA := mover(s.oA, gt(4, 13, 0))
	mover(s.oC, gt(4, 10, 0))
	deber(e.cmp.ReprogramarOrden.Ejecutar(s.cd, campo.EntradaProgramarOrden{ID: s.oD.ID, Version: s.oD.Version, Inicio: gt(4, 15, 0), Motivo: ptr("cambio")}))(t)
	e.reloj.poner(gt(3, 7, 1))
	if _, err := e.ag.RecalcularRutas(ctx, pool, nil); err != nil || len(borradores()) != 0 {
		t.Fatalf("sin órdenes ese día: %v %v", err, borradores())
	}
	// Más de 2 h después vuelve una.
	e.reloj.poner(gt(3, 10, 0))
	mover(oA, gt(3, 13, 0))
	posicionDe(t, s.tec, puntoC, gt(3, 10, 0))
	e.reloj.poner(gt(3, 10, 1))
	if _, err := e.ag.RecalcularRutas(ctx, pool, nil); err != nil {
		t.Fatal(err)
	}
	b := borradores()
	if len(b) != 1 || !b[0].Automatica || b[0].Salida != "posicion" || b[0].OrigenSalida != "posicion" || b[0].TotalParadas != 1 {
		t.Fatalf("cambio tardío: %+v", b)
	}
	// Con la publicada recién hecha ya no hay nada que recalcular.
	deber(e.ag.Publicar.Ejecutar(s.cd, agenda.EntradaPublicarRuta{ID: b[0].ID, Version: b[0].Version}))(t)
	e.reloj.poner(gt(3, 10, 2))
	if _, err := e.ag.RecalcularRutas(ctx, pool, nil); err != nil || len(borradores()) != 0 {
		t.Fatalf("publicada al día: %v %v", err, borradores())
	}
}
