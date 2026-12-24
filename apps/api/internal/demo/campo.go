package demo

import (
	"context"
	"fmt"
	"math/rand/v2"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/agenda"
	"github.com/HCDestroyer/iris/apps/api/internal/campo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
)

// Campo y agenda del demo (docs/runbooks/demo.md §3): zonas, cuadrillas y fichas de técnicos con
// turnos; órdenes de 6 meses con su historia y la agenda de hoy y de la semana. Todo por los casos
// de uso de agenda y campo, con el reloj en la hora de cada paso.
//
// Solo se cierran visitas y mantenimientos: cerrar una instalación, un retiro o un cambio de equipo
// exige fotos y equipos (no se generan binarios) y manda escrituras a Argos (activación, comodato,
// inventario), que la historia nunca hace. Esas órdenes quedan abiertas, fallidas o canceladas.

var zonasDemo = []string{"Norte", "Sur", "Oriente", "Occidente"}

var descripcionesOrden = map[string][]string{
	"instalacion":   {"Instalación de servicio nuevo", "Instalación con tendido de acometida", "Instalación del plan contratado"},
	"visita":        {"Revisar lentitud reportada", "Cliente sin servicio: revisar ONU", "Revisar cortes intermitentes", "Revisar cableado interno"},
	"retiro":        {"Retiro de equipo por baja del servicio", "Retiro por cambio de domicilio"},
	"cambio_equipo": {"Cambio de router dañado", "Cambio de ONU por falla", "Cambio a equipo con wifi de doble banda"},
	"mantenimiento": {"Mantenimiento preventivo de la acometida", "Ordenar cableado en poste"},
}

var diagnosticos = []string{
	"Conector sucio en la roseta; se limpió y la potencia quedó en rango.",
	"Router reiniciado y canal wifi cambiado; velocidad dentro del plan.",
	"Acometida dañada por poda; se reemplazó el tramo.",
	"Equipo del cliente con virus; se explicó cómo revisarlo.",
	"Sin falla en la red; el cliente tenía el equipo apagado.",
}

// slotsDia: inicios de visita por técnico (hora local); cada visita dura 90 minutos.
var slotsDia = []int{8, 10, 13, 15, 17}

const duracionVisita = 90 * time.Minute

// equipoCampo: lo que la siembra de campo necesita del catálogo.
type equipoCampo struct {
	zonas       []int64
	cuadrillas  []int64
	tecnicos    []UsuarioDemo
	cuadrillaDe map[int64]int64 // usuario técnico → cuadrilla
	despacho    []UsuarioDemo
	sup         UsuarioDemo
}

// campoYAgenda siembra el catálogo de agenda y las órdenes.
func (s *Sembrador) campoYAgenda(ctx context.Context) error {
	if s.cmp == nil || s.ag == nil {
		return nil
	}
	eq, err := s.catalogoAgenda(ctx)
	if err != nil {
		return err
	}
	// Historia: ~1 orden por cada 2 clientes en los 180 días anteriores; agenda: hoy y 6 días más.
	historia := s.escala(len(s.clientes) / 2)
	hoy := s.escala(40)
	semana := s.escala(110)
	plan := s.planOrdenes(historia, hoy, semana, len(eq.tecnicos))
	for i, p := range plan {
		clave := fmt.Sprintf("demo:%d:%d:orden:%05d", s.op.Empresa, s.op.Semilla, i+1)
		if _, ok, err := s.registrado(ctx, clave); err != nil {
			return err
		} else if ok {
			s.res.Previos["ordenes"]++
			continue
		}
		r := s.rngDe(clave)
		f := &fechas{}
		id, err := s.unaOrden(r, f, eq, p)
		if err == nil && id > 0 {
			err = s.corregirFechas(ctx, f, tablasOrden, []int64{id})
		}
		if err != nil {
			return fmt.Errorf("%s: %w%s", clave, err, campos(err))
		}
		if id == 0 {
			continue // sin cliente para ese tipo (p. ej. ninguna instalación pendiente)
		}
		if err := s.registrar(ctx, clave, "orden", id); err != nil {
			return err
		}
		s.res.Creados["ordenes"]++
	}
	return nil
}

// visitaPlan: el día y el hueco de la agenda de una orden (sin solapes: hueco único por técnico).
type visitaPlan struct {
	dia     time.Time // día local
	tecnico int       // índice en eq.tecnicos
	slot    int
}

// planOrdenes reparte las órdenes en días y huecos de forma determinista: la k-ésima orden de un
// día va al técnico k mod T y al hueco k div T, así dos órdenes nunca se solapan.
func (s *Sembrador) planOrdenes(historia, hoy, semana, tecnicos int) []visitaPlan {
	porDia := map[int]int{} // desplazamiento del día → órdenes
	var dias []int
	for k := 0; k < historia; k++ {
		// Sesgo leve a lo reciente, sin caer en hoy.
		d := -1 - int(179*float64(k)/float64(max(1, historia)))
		dias = append(dias, d)
	}
	for k := 0; k < hoy; k++ {
		dias = append(dias, 0)
	}
	for k := 0; k < semana; k++ {
		dias = append(dias, 1+k%6)
	}
	maxDia := tecnicos * len(slotsDia)
	var plan []visitaPlan
	for _, d := range dias {
		k := porDia[d]
		if k >= maxDia {
			continue
		}
		porDia[d]++
		plan = append(plan, visitaPlan{dia: s.op.Hoy.AddDate(0, 0, d), tecnico: k % tecnicos, slot: k / tecnicos})
	}
	return plan
}

// catalogoAgenda: zonas (las de Argos de la empresa; si no hay, 4 locales), 4 cuadrillas y una
// ficha con turnos por técnico del demo. Idempotente por clave.
func (s *Sembrador) catalogoAgenda(ctx context.Context) (equipoCampo, error) {
	eq := equipoCampo{cuadrillaDe: map[int64]int64{}}
	admin, err := Usuarios(ctx, s.d.Pool, s.op.Empresa, "admin")
	if err != nil || len(admin) == 0 {
		return eq, fmt.Errorf("sin administrador del demo: %w", err)
	}
	if eq.tecnicos, err = Usuarios(ctx, s.d.Pool, s.op.Empresa, "tecnico"); err != nil || len(eq.tecnicos) == 0 {
		return eq, fmt.Errorf("sin técnicos del demo: %w", err)
	}
	if eq.despacho, err = Usuarios(ctx, s.d.Pool, s.op.Empresa, "despacho"); err != nil || len(eq.despacho) == 0 {
		return eq, fmt.Errorf("sin despacho del demo: %w", err)
	}
	sup, err := Usuarios(ctx, s.d.Pool, s.op.Empresa, "supervisor")
	if err != nil || len(sup) == 0 {
		return eq, fmt.Errorf("sin supervisor del demo: %w", err)
	}
	eq.sup = sup[0]
	// El catálogo se escribe ahora (no es historia con fecha): reloj en el límite.
	s.reloj.fijar(s.limite)
	ctxAdmin := s.comoUsuario(admin[0], s.op.Empresa, contexto.CanalPanel)
	rows, err := s.d.Pool.Query(ctx, `SELECT id FROM agenda.zonas WHERE empresa_id = $1 AND origen = 'argos' AND activa ORDER BY id`, s.op.Empresa)
	if err != nil {
		return eq, err
	}
	if eq.zonas, err = pgx.CollectRows(rows, pgx.RowTo[int64]); err != nil {
		return eq, err
	}
	if len(eq.zonas) == 0 {
		for i, nombre := range zonasDemo {
			id, err := s.catalogo(ctx, fmt.Sprintf("demo:%d:zona:%d", s.op.Empresa, i+1), "agenda.zonas", func() (int64, error) {
				z, err := s.ag.CrearZona.Ejecutar(ctxAdmin, agenda.EntradaCrearZona{Nombre: nombre})
				return z.ID, err
			})
			if err != nil {
				return eq, fmt.Errorf("zona %s: %w%s", nombre, err, campos(err))
			}
			eq.zonas = append(eq.zonas, id)
		}
	}
	for i := 0; i < 4; i++ {
		zona := []int64{eq.zonas[i%len(eq.zonas)]}
		id, err := s.catalogo(ctx, fmt.Sprintf("demo:%d:cuadrilla:%d", s.op.Empresa, i+1), "agenda.cuadrillas", func() (int64, error) {
			c, err := s.ag.CrearCuadrilla.Ejecutar(ctxAdmin, agenda.EntradaCrearCuadrilla{Nombre: fmt.Sprintf("Cuadrilla %d", i+1), ZonaIDs: zona})
			return c.ID, err
		})
		if err != nil {
			return eq, fmt.Errorf("cuadrilla %d: %w%s", i+1, err, campos(err))
		}
		eq.cuadrillas = append(eq.cuadrillas, id)
	}
	turnos := make([]agenda.Turno, 0, 7)
	for d := int16(1); d <= 7; d++ {
		turnos = append(turnos, agenda.Turno{Dia: d, Inicio: "07:00", Fin: "19:00"})
	}
	for i, u := range eq.tecnicos {
		cuadrilla := eq.cuadrillas[i%len(eq.cuadrillas)]
		eq.cuadrillaDe[u.ID] = cuadrilla
		_, err := s.catalogo(ctx, fmt.Sprintf("demo:%d:tecnico:%d", s.op.Empresa, u.ID), "agenda.tecnicos", func() (int64, error) {
			t, err := s.ag.CrearTecnico.Ejecutar(ctxAdmin, agenda.EntradaCrearTecnico{UsuarioID: u.ID, CuadrillaID: &cuadrilla,
				Habilidades: []string{"fibra"}, Telefono: fmt.Sprintf("+44 20 7946 0%03d", 500+i)})
			if err != nil {
				return 0, err
			}
			_, err = s.ag.FijarTurnos.Ejecutar(ctxAdmin, agenda.EntradaFijarTurnos{ID: t.ID, Version: t.Version, Turnos: turnos})
			return t.ID, err
		})
		if err != nil {
			return eq, fmt.Errorf("técnico %s: %w%s", u.Correo, err, campos(err))
		}
	}
	return eq, nil
}

// catalogo crea un elemento de catálogo una sola vez (registrado como «catalogo:<tabla>», que
// --reiniciar borra).
func (s *Sembrador) catalogo(ctx context.Context, clave, tabla string, crear func() (int64, error)) (int64, error) {
	if id, ok, err := s.registrado(ctx, clave); err != nil || ok {
		return id, err
	}
	id, err := crear()
	if err != nil {
		return 0, err
	}
	return id, s.registrar(ctx, clave, "catalogo:"+tabla, id)
}

// tipoOrdenAl: en la agenda de hoy y la semana, instalación 35 %, visita 40 %, mantenimiento 5 %,
// retiro 10 % y cambio de equipo 10 %. En la historia pesan más las visitas (70 %) y los
// mantenimientos (10 %), que son las que se cierran; instalación 10 %, retiro 5 % y cambio 5 %.
func tipoOrdenAl(r *rand.Rand, historia bool) string {
	corte := []int{35, 75, 80, 90}
	if historia {
		corte = []int{10, 80, 90, 95}
	}
	switch p := r.IntN(100); {
	case p < corte[0]:
		return "instalacion"
	case p < corte[1]:
		return "visita"
	case p < corte[2]:
		return "mantenimiento"
	case p < corte[3]:
		return "retiro"
	default:
		return "cambio_equipo"
	}
}

// unaOrden crea la orden del plan p con su historia y devuelve su id (0 = no hubo cliente).
func (s *Sembrador) unaOrden(r *rand.Rand, f *fechas, eq equipoCampo, p visitaPlan) (int64, error) {
	tipo := tipoOrdenAl(r, p.dia.Before(s.op.Hoy))
	var c Cliente
	if tipo == "instalacion" {
		if len(s.pendientes) == 0 {
			tipo = "visita"
		} else {
			c = s.clientes[s.pendientes[r.IntN(len(s.pendientes))]]
		}
	}
	if tipo != "instalacion" {
		c = s.clienteAl(r)
	}
	tec := eq.tecnicos[p.tecnico]
	cuadrilla := eq.cuadrillaDe[tec.ID]
	desp := elegir(r, eq.despacho)
	inicio := time.Date(p.dia.Year(), p.dia.Month(), p.dia.Day(), slotsDia[p.slot], 0, 0, 0, s.zona)
	// Se crea entre 1 y 3 días antes (las de hoy y la semana, hoy temprano o ayer).
	creada := s.horaHabil(r, p.dia.AddDate(0, 0, -1-r.IntN(3)))
	if !creada.Before(s.limite) {
		creada = s.limite.Add(-time.Duration(30+r.IntN(300)) * time.Minute)
	}
	if !creada.Before(inicio) {
		creada = inicio.Add(-time.Duration(60+r.IntN(120)) * time.Minute)
	}
	t := creada
	panel := func(u UsuarioDemo) context.Context { return s.comoUsuario(u, c.EmpresaID, contexto.CanalPanel) }
	campoCtx := func() context.Context { return s.comoUsuario(tec, c.EmpresaID, contexto.CanalCampo) }
	paso := func(cuando time.Time, fn func() error) (bool, error) {
		if !cuando.Before(s.limite) {
			return false, nil
		}
		t = cuando
		return true, f.paso(s.reloj, cuando, fn)
	}
	minutos := func(a, b int) time.Duration { return time.Duration(a+r.IntN(b-a+1)) * time.Minute }

	var o campo.Orden
	desc := elegir(r, descripcionesOrden[tipo])
	in := campo.EntradaCrearOrden{Tipo: tipo, ClienteID: &c.ID, ServicioID: c.ServicioID, ZonaID: c.ZonaID, CuadrillaID: &cuadrilla, Descripcion: desc}
	if c.ZonaID == nil {
		in.ZonaID = &eq.zonas[r.IntN(len(eq.zonas))]
	}
	if c.Direccion == "" {
		dir := fmt.Sprintf("Lote %d, Zona %d", 1+r.IntN(80), 1+r.IntN(18))
		in.Direccion = &dir
	}
	if c.Telefono != "" {
		in.Contacto = &campo.EntradaContactoOrden{Nombre: &c.Nombre, Telefono: &c.Telefono}
	}
	if _, err := paso(t, func() error {
		var err error
		o, err = s.cmp.CrearOrden.Ejecutar(panel(desp), in)
		return err
	}); err != nil {
		return 0, fmt.Errorf("crear: %w", err)
	}
	// Cancelada antes de programar (5 %).
	if r.IntN(100) < 5 {
		_, err := paso(t.Add(minutos(30, 600)), func() error {
			var err error
			o, err = s.cmp.CancelarOrden.Ejecutar(panel(desp), campo.EntradaMotivo{ID: o.ID, Version: o.Version, Motivo: "El cliente pidió cancelar la visita"})
			return err
		})
		return o.ID, err
	}
	// Queda sin programar (algunas de la semana): pendiente.
	if p.dia.After(s.op.Hoy) && r.IntN(100) < 15 {
		return o.ID, nil
	}
	fin := inicio.Add(duracionVisita)
	if _, err := paso(t.Add(minutos(5, 60)), func() error {
		var err error
		o, err = s.cmp.ProgramarOrden.Ejecutar(panel(desp), campo.EntradaProgramarOrden{ID: o.ID, Version: o.Version, TecnicoID: &tec.ID, Inicio: inicio.UTC(), Fin: ptr(fin.UTC())})
		return err
	}); err != nil {
		return o.ID, fmt.Errorf("programar: %w", err)
	}
	// En camino 30 min antes, en sitio a la hora.
	ok, err := paso(inicio.Add(-minutos(20, 40)), func() error {
		var err error
		o, err = s.cmp.IniciarCamino.Ejecutar(campoCtx(), campo.EntradaPosicion{ID: o.ID, Version: o.Version, Lat: c.Lat, Lon: c.Lon})
		return err
	})
	if !ok || err != nil {
		return o.ID, err
	}
	ok, err = paso(inicio.Add(minutos(0, 15)), func() error {
		var err error
		o, err = s.cmp.Llegar.Ejecutar(campoCtx(), campo.EntradaPosicion{ID: o.ID, Version: o.Version, Lat: c.Lat, Lon: c.Lon})
		return err
	})
	if !ok || err != nil {
		return o.ID, err
	}
	// Pausa por material o cliente ausente (8 %).
	if r.IntN(100) < 8 {
		ok, err = paso(t.Add(minutos(5, 20)), func() error {
			var err error
			o, err = s.cmp.PausarOrden.Ejecutar(campoCtx(), campo.EntradaPausar{ID: o.ID, Version: o.Version, Motivo: elegir(r, []string{"esperando_material", "cliente_ausente"})})
			return err
		})
		if !ok || err != nil {
			return o.ID, err
		}
		ok, err = paso(t.Add(minutos(10, 30)), func() error {
			var err error
			o, err = s.cmp.ReanudarOrden.Ejecutar(campoCtx(), campo.EntradaReanudar{ID: o.ID, Version: o.Version})
			return err
		})
		if !ok || err != nil {
			return o.ID, err
		}
	}
	// Fallida (8 %, y las instalaciones, retiros y cambios de la historia que no se cierran).
	cierra := tipo == "visita" || tipo == "mantenimiento"
	if r.IntN(100) < 8 || (!cierra && r.IntN(100) < 30) {
		_, err = paso(t.Add(minutos(10, 40)), func() error {
			var err error
			o, err = s.cmp.FallarOrden.Ejecutar(campoCtx(), campo.EntradaFallarOrden{ID: o.ID, Version: o.Version,
				MotivoFalla: elegir(r, []string{"cliente_ausente", "sin_acceso", "falta_material", "clima"}), Lat: c.Lat, Lon: c.Lon})
			return err
		})
		return o.ID, err
	}
	if !cierra {
		// Queda en sitio si es de hoy; en la historia, cancelada por despacho con motivo.
		if !p.dia.Before(s.op.Hoy) {
			return o.ID, nil
		}
		_, err = paso(t.Add(minutos(60, 240)), func() error {
			v, err := s.cmp.VerOrden.Ejecutar(panel(desp), campo.EntradaVerOrden{ID: o.ID})
			if err != nil {
				return err
			}
			o, err = s.cmp.CancelarOrden.Ejecutar(panel(eq.sup), campo.EntradaMotivo{ID: o.ID, Version: v.Version, Motivo: "Se reprogramó en otra orden"})
			return err
		})
		return o.ID, err
	}
	// Checklist, firma y cierre (visitas y mantenimientos).
	_, err = paso(t.Add(minutos(30, 70)), func() error { return s.cerrarOrden(r, campoCtx(), o, c) })
	return o.ID, err
}

// cerrarOrden marca los ítems obligatorios que no son fotos, firma (trazo SVG, si el formulario
// la pide) y cierra.
func (s *Sembrador) cerrarOrden(r *rand.Rand, ctx context.Context, o campo.Orden, c Cliente) error {
	d, err := s.cmp.VerOrden.Ejecutar(ctx, campo.EntradaVerOrden{ID: o.ID})
	if err != nil {
		return err
	}
	for _, it := range d.Checklist {
		if it.Valor != nil || it.Tipo == campo.ItemFoto || (!it.Obligatorio && r.IntN(2) == 0) {
			continue
		}
		var valor any
		switch it.Tipo {
		case "si_no":
			valor = true
		case "texto":
			valor = elegir(r, diagnosticos)
		case "medicion", "numero":
			valor = float64(-18 - r.IntN(8))
			if it.Unidad == "Mbps" {
				valor = float64(50 + r.IntN(150))
			}
		case "seleccion":
			if len(it.Opciones) == 0 {
				continue
			}
			valor = it.Opciones[0]
		default:
			continue
		}
		item := it.ItemID
		if _, err := s.cmp.MarcarChecklist.Ejecutar(ctx, campo.EntradaMarcarChecklist{ID: o.ID, ItemID: &item, FormularioID: &it.FormularioID, Valor: valor}); err != nil {
			return fmt.Errorf("checklist %s: %w", it.Codigo, err)
		}
	}
	if d.RequiereFirma {
		if _, err := s.cmp.CapturarFirma.Ejecutar(ctx, campo.EntradaCapturarFirma{ID: o.ID, Nombre: c.Nombre, SVG: firmaSVG(r)}); err != nil {
			return fmt.Errorf("firma: %w", err)
		}
	}
	v, err := s.cmp.VerOrden.Ejecutar(ctx, campo.EntradaVerOrden{ID: o.ID})
	if err != nil {
		return err
	}
	_, err = s.cmp.CerrarOrden.Ejecutar(ctx, campo.EntradaCerrarOrden{ID: o.ID, Version: v.Version, Lat: c.Lat, Lon: c.Lon})
	if err != nil {
		return fmt.Errorf("cerrar: %w", err)
	}
	return nil
}

// firmaSVG: un trazo de firma inventado (vector; nunca un binario).
func firmaSVG(r *rand.Rand) string {
	x, y := 10+r.IntN(20), 40+r.IntN(20)
	d := fmt.Sprintf("M %d %d", x, y)
	for i := 0; i < 6; i++ {
		x += 20 + r.IntN(25)
		d += fmt.Sprintf(" Q %d %d %d %d", x-10, 10+r.IntN(60), x, 30+r.IntN(30))
	}
	return fmt.Sprintf(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="100"><path d="%s" fill="none" stroke="black"/></svg>`, d)
}

func ptr[T any](v T) *T { return &v }

var tablasOrden = []tablaFechas{
	{"campo.ordenes", "id"}, {"campo.orden_eventos", "orden_id"}, {"campo.orden_checklist", "orden_id"},
	{"campo.orden_checklist_historial", "orden_id"}, {"campo.orden_formularios", "orden_id"}, {"campo.orden_notas", "orden_id"},
	{"campo.orden_pausas", "orden_id"}, {"campo.firmas", "orden_id"}, {"agenda.citas", "orden_id"},
}

// ModulosCampo arma agenda y campo para la siembra: con el reloj del demo, sin conectores (nada
// sale a Argos) y sin exigir adjuntos binarios al cerrar (el demo no genera fotos: los ítems de
// foto quedan sin marcar y solo se cierran visitas y mantenimientos, cuyas fotos son opcionales).
func ModulosCampo(reloj func() time.Time) (*agenda.Modulo, *campo.Modulo) {
	ag := agenda.Nuevo(agenda.Config{Reloj: reloj})
	return ag, campo.Nuevo(campo.Config{Reloj: reloj, Agenda: ag, Adjuntos: campo.SinAdjuntosObligatorios{}})
}
