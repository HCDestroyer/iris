package campo_test

import (
	"context"
	"encoding/json"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/HCDestroyer/iris/apps/api/internal/campo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// enCuadrilla pone la ficha de agenda del técnico en la cuadrilla.
func enCuadrilla(t *testing.T, tecnico int64, cuadrilla *int64) {
	t.Helper()
	if _, err := pruebas.Pool(t).Exec(context.Background(), "UPDATE agenda.tecnicos SET cuadrilla_id = $2 WHERE usuario_id = $1", tecnico, cuadrilla); err != nil {
		t.Fatal(err)
	}
}

func citasDe(t *testing.T, ordenID int64) int {
	t.Helper()
	return contar(t, "SELECT count(*) FROM agenda.citas WHERE orden_id = $1", ordenID)
}

// Quitar el técnico, cancelar o reabrir dejan la orden sin hora ni cita (horas fantasma).
func TestSinTecnicoNoQuedaHora(t *testing.T) {
	e := nuevoEntorno()
	d, tec := despacho(t), tecnico(t)
	cd := como(t, d, "despacho")

	// Programada con ventana → quitar el técnico: pendiente, sin hora, sin cita y sin ventana.
	o := crearOrden(t, e, cd, "visita")
	o = deber(e.m.ProgramarOrden.Ejecutar(cd, campo.EntradaProgramarOrden{ID: o.ID, Version: o.Version, TecnicoID: &tec,
		Inicio: inicio.Add(time.Hour), VentanaInicio: ptr(inicio), VentanaFin: ptr(inicio.Add(3 * time.Hour))}))(t)
	if o.Situacion != nil || citasDe(t, o.ID) != 1 {
		t.Fatalf("programada: %+v", o)
	}
	o = deber(e.m.AsignarOrden.Ejecutar(cd, campo.EntradaAsignarOrden{ID: o.ID, Version: o.Version}))(t)
	if o.Estado != "pendiente" || o.TecnicoID != nil || o.ProgramadaInicio != nil || o.ProgramadaFin != nil ||
		o.Situacion == nil || *o.Situacion != campo.SituacionSinTecnico {
		t.Fatalf("sin técnico queda sin hora: %+v", o)
	}
	if citasDe(t, o.ID) != 0 {
		t.Fatal("la cita (con su ventana) debe liberarse")
	}
	det := deber(e.m.VerOrden.Ejecutar(cd, campo.EntradaVerOrden{ID: o.ID}))(t)
	if det.ProgramadaInicio != nil || det.Cita != nil {
		t.Fatalf("la ficha no muestra una cita que no existe: %+v", det.Orden)
	}
	es := eventosDe(t, o.ID)
	if a := ultimo(t, es, "orden.asignada"); a["tecnico_id"] != nil || a["tecnico_anterior_id"] != float64(tec) {
		t.Fatalf("orden.asignada: %v", a)
	}
	if c := ultimo(t, es, "orden.estado_cambiada"); c["a"] != "pendiente" {
		t.Fatalf("orden.estado_cambiada: %v", c)
	}
	if n := contar(t, `SELECT count(*) FROM auditoria.cambios WHERE entidad = 'orden' AND entidad_id = $1 AND campo = 'programada_inicio'
		AND (despues IS NULL OR despues = 'null'::jsonb)`, itoa(o.ID)); n == 0 {
		t.Fatal("la auditoría registra que se borró la hora")
	}

	// Una hora vieja en una pendiente (dato anterior a la corrección) también se borra al asignar sin técnico.
	viejo := crearOrden(t, e, cd, "visita")
	if _, err := pruebas.Pool(t).Exec(context.Background(), "UPDATE campo.ordenes SET programada_inicio = $2, programada_fin = $3, tecnico_id = $4 WHERE id = $1",
		viejo.ID, inicio, inicio.Add(time.Hour), tec); err != nil {
		t.Fatal(err)
	}
	viejo = deber(e.m.AsignarOrden.Ejecutar(cd, campo.EntradaAsignarOrden{ID: viejo.ID, Version: viejo.Version}))(t)
	if viejo.ProgramadaInicio != nil || viejo.ProgramadaFin != nil {
		t.Fatalf("pendiente con hora vieja: %+v", viejo)
	}

	// Cancelar y reabrir: tampoco queda hora.
	c := programada(t, e, cd, "visita", tec)
	c = deber(e.m.CancelarOrden.Ejecutar(cd, campo.EntradaMotivo{ID: c.ID, Version: c.Version, Motivo: "Cliente desistió"}))(t)
	if c.ProgramadaInicio != nil || c.ProgramadaFin != nil || citasDe(t, c.ID) != 0 {
		t.Fatalf("cancelada sin hora: %+v", c)
	}
	c = deber(e.m.ReabrirOrden.Ejecutar(cd, campo.EntradaMotivo{ID: c.ID, Version: c.Version, Motivo: "Volvió a llamar"}))(t)
	if c.Estado != "pendiente" || c.ProgramadaInicio != nil || c.TecnicoID == nil || c.Situacion == nil || *c.Situacion != campo.SituacionAsignadaSinFecha {
		t.Fatalf("reabierta: asignada sin fecha, sin hora: %+v", c)
	}
	f := programada(t, e, cd, "visita", tec)
	f = deber(e.m.Llegar.Ejecutar(como(t, tec, "tecnico"), campo.EntradaPosicion{ID: f.ID, Version: f.Version}))(t)
	f = deber(e.m.FallarOrden.Ejecutar(como(t, tec, "tecnico"), campo.EntradaFallarOrden{ID: f.ID, Version: f.Version, MotivoFalla: "cliente_ausente", Detalle: "Nadie"}))(t)
	if f.ProgramadaInicio == nil {
		t.Fatal("una fallida conserva la hora de la visita que sí ocurrió")
	}
	f = deber(e.m.ReabrirOrden.Ejecutar(cd, campo.EntradaMotivo{ID: f.ID, Version: f.Version, Motivo: "Otra vez"}))(t)
	if f.ProgramadaInicio != nil || citasDe(t, f.ID) != 0 {
		t.Fatalf("reabierta desde fallida sin hora: %+v", f)
	}
}

// cuadrillaId: ausente = la del técnico destino (o se conserva); null = ninguna.
func TestCuadrillaAusenteContraNula(t *testing.T) {
	e := nuevoEntorno()
	d := despacho(t)
	cd := como(t, d, "despacho")
	c1, c2 := nuevaCuadrilla(t), nuevaCuadrilla(t)
	ana, beto, sinCuadrilla := tecnico(t), tecnico(t), tecnico(t)
	enCuadrilla(t, ana, &c1)
	enCuadrilla(t, beto, &c2)

	o := crearOrden(t, e, cd, "visita")
	// Ausente con técnico nuevo: la de su ficha.
	o = deber(e.m.AsignarOrden.Ejecutar(cd, campo.EntradaAsignarOrden{ID: o.ID, Version: o.Version, TecnicoID: &ana}))(t)
	if o.CuadrillaID == nil || *o.CuadrillaID != c1 {
		t.Fatalf("la cuadrilla de Ana: %+v", o.CuadrillaID)
	}
	// Ausente con un técnico sin cuadrilla: se conserva.
	o = deber(e.m.AsignarOrden.Ejecutar(cd, campo.EntradaAsignarOrden{ID: o.ID, Version: o.Version, TecnicoID: &sinCuadrilla}))(t)
	if o.CuadrillaID == nil || *o.CuadrillaID != c1 {
		t.Fatalf("técnico sin cuadrilla: se conserva la actual: %+v", o.CuadrillaID)
	}
	// Ausente sin técnico: se conserva (antes la borraba).
	o = deber(e.m.AsignarOrden.Ejecutar(cd, campo.EntradaAsignarOrden{ID: o.ID, Version: o.Version}))(t)
	if o.CuadrillaID == nil || *o.CuadrillaID != c1 || o.TecnicoID != nil {
		t.Fatalf("sin técnico y sin cuadrilla en la entrada: se conserva: %+v", o)
	}
	// Desde JSON: null explícito la quita; la clave ausente no.
	var in campo.EntradaAsignarOrden
	if err := json.Unmarshal([]byte(`{"version":1,"tecnicoId":`+itoa(ana)+`}`), &in); err != nil || in.QuitarCuadrilla {
		t.Fatalf("ausente: %+v %v", in, err)
	}
	if err := json.Unmarshal([]byte(`{"version":1,"cuadrillaId":null}`), &in); err != nil || !in.QuitarCuadrilla || in.CuadrillaID != nil {
		t.Fatalf("null: %+v %v", in, err)
	}
	in.ID, in.Version = o.ID, o.Version
	o = deber(e.m.AsignarOrden.Ejecutar(cd, in))(t)
	if o.CuadrillaID != nil {
		t.Fatalf("null explícito quita la cuadrilla: %+v", o.CuadrillaID)
	}
	// Explícita: esa, aunque el técnico sea de otra.
	o = deber(e.m.AsignarOrden.Ejecutar(cd, campo.EntradaAsignarOrden{ID: o.ID, Version: o.Version, TecnicoID: &ana, CuadrillaID: &c2}))(t)
	if o.CuadrillaID == nil || *o.CuadrillaID != c2 {
		t.Fatalf("explícita: %+v", o.CuadrillaID)
	}
	if a := ultimo(t, eventosDe(t, o.ID), "orden.asignada"); a["cuadrilla_id"] != float64(c2) {
		t.Fatalf("orden.asignada con la cuadrilla: %v", a)
	}

	// Programar con otro técnico y sin cuadrilla: la de su ficha; reprogramar al mismo, se conserva.
	o = deber(e.m.ProgramarOrden.Ejecutar(cd, campo.EntradaProgramarOrden{ID: o.ID, Version: o.Version, TecnicoID: &beto, Inicio: inicio.Add(time.Hour)}))(t)
	if o.CuadrillaID == nil || *o.CuadrillaID != c2 || *o.TecnicoID != beto {
		t.Fatalf("programar con Beto: %+v", o)
	}
	enCuadrilla(t, beto, &c1)
	o = deber(e.m.ReprogramarOrden.Ejecutar(cd, campo.EntradaProgramarOrden{ID: o.ID, Version: o.Version, Inicio: inicio.Add(2 * time.Hour), Motivo: ptr("Más tarde")}))(t)
	if o.CuadrillaID == nil || *o.CuadrillaID != c2 {
		t.Fatalf("mismo técnico: la cuadrilla no cambia sola: %+v", o.CuadrillaID)
	}
	var re campo.EntradaProgramarOrden
	if err := json.Unmarshal([]byte(`{"version":1,"inicio":"2026-10-28T18:00:00Z","motivo":"x","cuadrillaId":null}`), &re); err != nil || !re.QuitarCuadrilla {
		t.Fatalf("null al programar: %+v %v", re, err)
	}
	re.ID, re.Version = o.ID, o.Version
	o = deber(e.m.ReprogramarOrden.Ejecutar(cd, re))(t)
	if o.CuadrillaID != nil {
		t.Fatalf("reprogramar con null quita la cuadrilla: %+v", o.CuadrillaID)
	}
	if p := ultimo(t, eventosDe(t, o.ID), "orden.programada"); p["cuadrilla_id"] != nil {
		t.Fatalf("orden.programada con la cuadrilla nueva: %v", p)
	}
}

// situacion: el mismo criterio de «falta hacer algo» en el filtro y en cada orden.
func TestSituacionDeLaOrden(t *testing.T) {
	e := nuevoEntorno()
	d, tec := despacho(t), tecnico(t)
	cd := como(t, d, "despacho")
	sinTecnico := crearOrden(t, e, cd, "visita")
	sinFecha := crearOrden(t, e, cd, "visita")
	sinFecha = deber(e.m.AsignarOrden.Ejecutar(cd, campo.EntradaAsignarOrden{ID: sinFecha.ID, Version: sinFecha.Version, TecnicoID: &tec}))(t)
	conCita := programada(t, e, cd, "visita", tec)
	if sinTecnico.Situacion == nil || *sinTecnico.Situacion != "sin_tecnico" || sinFecha.Situacion == nil ||
		*sinFecha.Situacion != "asignada_sin_fecha" || conCita.Situacion != nil {
		t.Fatalf("situación: %v %v %v", sinTecnico.Situacion, sinFecha.Situacion, conCita.Situacion)
	}
	ids := func(situacion string) []int64 {
		t.Helper()
		p := deber(e.m.ListarOrdenes.Ejecutar(cd, campo.EntradaListarOrdenes{Situacion: situacion, TecnicoID: 0}))(t)
		salida := []int64{}
		for _, o := range p.Data {
			if o.ID == sinTecnico.ID || o.ID == sinFecha.ID || o.ID == conCita.ID {
				salida = append(salida, o.ID)
			}
			if o.Situacion == nil || *o.Situacion != situacion {
				t.Fatalf("%s trae otra situación: %+v", situacion, o)
			}
		}
		return salida
	}
	if got := ids("sin_tecnico"); !slices.Equal(got, []int64{sinTecnico.ID}) {
		t.Fatalf("sin_tecnico: %v", got)
	}
	if got := ids("asignada_sin_fecha"); !slices.Equal(got, []int64{sinFecha.ID}) {
		t.Fatalf("asignada_sin_fecha: %v", got)
	}
}

// Migración de las horas fantasma: limpia las pendientes con hora sin técnico o sin cita, y nada más.
func TestMigracionHorasFantasma(t *testing.T) {
	crudo, err := os.ReadFile("../../migraciones/20261224174420_campo_horas_fantasma.sql")
	if err != nil {
		t.Fatal(err)
	}
	up := strings.TrimPrefix(strings.SplitN(string(crudo), "-- +goose Down", 2)[0], "-- +goose Up")
	e := nuevoEntorno()
	d, tec := despacho(t), tecnico(t)
	cd := como(t, d, "despacho")
	ctx := context.Background()
	pool := pruebas.Pool(t)

	sinTecnico := crearOrden(t, e, cd, "visita")
	sinCita := crearOrden(t, e, cd, "visita")
	conCita := programada(t, e, cd, "visita", tec)
	for _, x := range []struct {
		id  int64
		tec *int64
	}{{sinTecnico.ID, nil}, {sinCita.ID, &tec}} {
		if _, err := pool.Exec(ctx, "UPDATE campo.ordenes SET programada_inicio = $2, programada_fin = $3, tecnico_id = $4 WHERE id = $1",
			x.id, inicio, inicio.Add(time.Hour), x.tec); err != nil {
			t.Fatal(err)
		}
	}
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, up); err != nil {
		t.Fatalf("up: %v", err)
	}
	hora := func(id int64) (*time.Time, int32) {
		var h *time.Time
		var v int32
		if err := tx.QueryRow(ctx, "SELECT programada_inicio, version FROM campo.ordenes WHERE id = $1", id).Scan(&h, &v); err != nil {
			t.Fatal(err)
		}
		return h, v
	}
	if h, v := hora(sinTecnico.ID); h != nil || v != sinTecnico.Version+1 {
		t.Fatalf("pendiente sin técnico: %v v%d", h, v)
	}
	if h, _ := hora(sinCita.ID); h != nil {
		t.Fatalf("pendiente con técnico y sin cita: %v", h)
	}
	if h, v := hora(conCita.ID); h == nil || v != conCita.Version {
		t.Fatalf("la programada no se toca: %v v%d", h, v)
	}
	var feed int
	if err := tx.QueryRow(ctx, "SELECT count(*) FROM campo.orden_cambios WHERE orden_id = $1 AND tecnico_id = $2 AND tipo = 'reprogramada'",
		sinCita.ID, tec).Scan(&feed); err != nil || feed != 1 {
		t.Fatalf("el teléfono del técnico se entera: %d %v", feed, err)
	}
}

// Programar cambiando solo la cuadrilla revalida al técnico: si ve las órdenes por cuadrilla, no
// puede quedarse con una de otra cuadrilla. El historial registra la cuadrilla nueva y la anterior.
func TestProgramarOtraCuadrillaRevalidaAlTecnico(t *testing.T) {
	e := nuevoEntorno()
	d := despacho(t)
	cd := como(t, d, "despacho")
	c1, c2 := nuevaCuadrilla(t), nuevaCuadrilla(t)
	tec := usuarioCon(t, identidad.AsignacionRol{Rol: "lectura", CuadrillaID: &c1})
	conAgenda(t, tec)
	enCuadrilla(t, tec, &c1)

	o := crearOrden(t, e, cd, "visita")
	o = deber(e.m.ProgramarOrden.Ejecutar(cd, campo.EntradaProgramarOrden{ID: o.ID, Version: o.Version, TecnicoID: &tec, Inicio: inicio.Add(time.Hour)}))(t)
	if o.CuadrillaID == nil || *o.CuadrillaID != c1 {
		t.Fatalf("toma la cuadrilla del técnico: %+v", o.CuadrillaID)
	}
	_, err := e.m.ReprogramarOrden.Ejecutar(cd, campo.EntradaProgramarOrden{ID: o.ID, Version: o.Version, CuadrillaID: &c2,
		Inicio: inicio.Add(2 * time.Hour), Motivo: ptr("Otra cuadrilla")})
	if campos := problema(t, err, 422, "validacion"); len(campos) == 0 || campos[0].Field != "tecnicoId" {
		t.Fatalf("el técnico ya no vería la orden: %+v", campos)
	}

	// Con un técnico que ve todo, el cambio de cuadrilla pasa y queda en el historial.
	otro := tecnico(t)
	o = deber(e.m.ReprogramarOrden.Ejecutar(cd, campo.EntradaProgramarOrden{ID: o.ID, Version: o.Version, TecnicoID: &otro,
		Inicio: inicio.Add(2 * time.Hour), Motivo: ptr("Cambio de técnico")}))(t)
	o = deber(e.m.ReprogramarOrden.Ejecutar(cd, campo.EntradaProgramarOrden{ID: o.ID, Version: o.Version, CuadrillaID: &c2,
		Inicio: inicio.Add(3 * time.Hour), Motivo: ptr("Otra cuadrilla")}))(t)
	hist := deber(e.m.ListarEventos.Ejecutar(cd, campo.EntradaListarEventos{ID: o.ID}))(t)
	var ultima map[string]any
	for _, h := range hist.Data {
		if h.Tipo == "programada" {
			ultima = h.Datos
		}
	}
	if ultima["cuadrilla_id"] != float64(c2) || ultima["cuadrilla_anterior"] != float64(c1) {
		t.Fatalf("historial de programada con la cuadrilla: %v", ultima)
	}
}
