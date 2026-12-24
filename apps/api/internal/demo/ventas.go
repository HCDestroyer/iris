package demo

import (
	"context"
	"fmt"
	"math/rand/v2"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/HCDestroyer/iris/apps/api/internal/campo"
	"github.com/HCDestroyer/iris/apps/api/internal/comercial"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
)

// Ventas del demo (docs/runbooks/demo.md §3): prospectos en todo el embudo, con actividades,
// factibilidad, cotización y contrato en borrador, y perdidos con motivo. Por los casos de uso de
// comercial con el reloj de la siembra. Nunca gana un prospecto: ganar da de alta al cliente en
// Argos (escritura), que la historia no hace.

var origenesProspecto = []string{"panel", "web", "referido", "otro"}

var motivosPerdida = []string{"Precio: le pareció caro", "Sin cobertura en su sector", "Se quedó con la competencia", "No respondió más", "Pospuso la decisión"}

var notasActividad = []string{
	"Llamó para preguntar por los planes de fibra.", "Se le explicó la promoción del mes.", "Pidió que lo llamaran por la tarde.",
	"Visita a la casa para ver la ruta de la acometida.", "Envió por WhatsApp la foto del frente de su casa.",
}

// PlanesInstantanea lee los planes activos de la instantánea de Argos (lector de planes de la
// siembra: no pide a Argos por cada cotización). La instantánea no trae el precio: va en la línea.
type PlanesInstantanea struct{ Pool *pgxpool.Pool }

// Planes implementa comercial.LectorPlanes.
func (p PlanesInstantanea) Planes(ctx context.Context, _ *int64, _ string) ([]comercial.PlanComercial, error) {
	rows, err := p.Pool.Query(ctx, `SELECT id, nombre FROM integracion.argos_planes WHERE activo ORDER BY id`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (comercial.PlanComercial, error) {
		pl := comercial.PlanComercial{Activo: true}
		err := r.Scan(&pl.ID, &pl.Nombre)
		return pl, err
	})
}

type planDemo struct {
	ID     int64
	Nombre string
}

// ventas siembra ~1 prospecto por cada 5 clientes en los 180 días anteriores.
func (s *Sembrador) ventas(ctx context.Context) error {
	if s.com == nil {
		return nil
	}
	vendedores, err := Usuarios(ctx, s.d.Pool, s.op.Empresa, "ventas")
	if err != nil || len(vendedores) == 0 {
		return fmt.Errorf("sin vendedores del demo: %w", err)
	}
	rows, err := s.d.Pool.Query(ctx, `SELECT id, nombre FROM integracion.argos_planes WHERE activo ORDER BY id LIMIT 6`)
	if err != nil {
		return err
	}
	planes, err := pgx.CollectRows(rows, pgx.RowToStructByPos[planDemo])
	if err != nil {
		return err
	}
	total := s.escala(len(s.clientes) / 5)
	for i := 1; i <= total; i++ {
		clave := fmt.Sprintf("demo:%d:%d:prospecto:%05d", s.op.Empresa, s.op.Semilla, i)
		if _, ok, err := s.registrado(ctx, clave); err != nil {
			return err
		} else if ok {
			s.res.Previos["prospectos"]++
			continue
		}
		r := s.rngDe(clave)
		f := &fechas{}
		id, err := s.unProspecto(r, f, i, vendedores, planes)
		if err == nil && id > 0 {
			err = s.corregirFechas(ctx, f, tablasProspecto, []int64{id})
		}
		if err != nil {
			return fmt.Errorf("%s: %w%s", clave, err, campos(err))
		}
		if err := s.registrar(ctx, clave, "prospecto", id); err != nil {
			return err
		}
		s.res.Creados["prospectos"]++
	}
	return nil
}

// etapaMeta: hasta dónde llega un prospecto (nuevo, contactado, factibilidad, cotizado, contrato o
// perdido en algún punto).
func etapaMeta(r *rand.Rand) (meta string, pierde bool) {
	switch p := r.IntN(100); {
	case p < 15:
		return comercial.EstadoNuevo, false
	case p < 35:
		return comercial.EstadoContactado, false
	case p < 50:
		return comercial.EstadoFactibilidad, false
	case p < 65:
		return comercial.EstadoCotizado, false
	case p < 75:
		return comercial.EstadoContrato, false
	default:
		return []string{comercial.EstadoContactado, comercial.EstadoFactibilidad, comercial.EstadoCotizado}[r.IntN(3)], true
	}
}

func (s *Sembrador) unProspecto(r *rand.Rand, f *fechas, n int, vendedores []UsuarioDemo, planes []planDemo) (int64, error) {
	meta, pierde := etapaMeta(r)
	// Los que llegan a contrato son clientes pendientes de instalación en Argos.
	var c Cliente
	if meta == comercial.EstadoContrato && len(s.pendientes) > 0 {
		c = s.clientes[s.pendientes[r.IntN(len(s.pendientes))]]
	} else {
		c = s.clienteAl(r)
	}
	vend := elegir(r, vendedores)
	dias := int(180 * r.Float64() * r.Float64())
	t := s.horaHabil(r, s.op.Hoy.AddDate(0, 0, -dias))
	if !t.Before(s.limite) {
		t = s.limite.Add(-time.Duration(1+r.IntN(240)) * time.Minute)
	}
	ctx := func() context.Context { return s.comoUsuario(vend, c.EmpresaID, contexto.CanalPanel) }
	paso := func(despues time.Duration, fn func() error) (bool, error) {
		t = t.Add(despues)
		if !t.Before(s.limite) {
			return false, nil
		}
		return true, f.paso(s.reloj, t, fn)
	}
	horas := func(a, b int) time.Duration { return time.Duration(a+r.IntN(b-a+1)) * time.Hour }
	tel := fmt.Sprintf("+44 20 7946 0%03d", r.IntN(1000))
	correo := fmt.Sprintf("prospecto%05d.e%d@%s", n, s.op.Empresa, DominioCorreo)
	dir := c.Direccion
	if dir == "" {
		dir = fmt.Sprintf("Lote %d, Zona %d", 1+r.IntN(80), 1+r.IntN(18))
	}
	in := comercial.EntradaCrearProspecto{Origen: elegir(r, origenesProspecto), Nombre: c.Nombre, Telefono: &tel, Correo: &correo,
		Direccion: dir, Lat: c.Lat, Lon: c.Lon, ZonaID: c.ZonaID, VendedorID: &vend.ID}
	if len(planes) > 0 {
		pl := elegir(r, planes)
		in.PlanInteresID, in.PlanInteresNombre = &pl.ID, &pl.Nombre
	}
	var p comercial.Prospecto
	if err := f.paso(s.reloj, t, func() error {
		var err error
		p, err = s.com.CrearProspecto.Ejecutar(ctx(), in)
		return err
	}); err != nil {
		return 0, fmt.Errorf("crear: %w", err)
	}
	version := func() (int32, error) {
		d, err := s.com.VerProspecto.Ejecutar(ctx(), comercial.EntradaVerProspecto{ID: p.ID})
		return d.Version, err
	}
	perder := func() error {
		_, err := paso(horas(24, 240), func() error {
			v, err := version()
			if err == nil {
				_, err = s.com.Perder.Ejecutar(ctx(), comercial.EntradaPerder{ID: p.ID, Version: v, Motivo: elegir(r, motivosPerdida)})
			}
			return err
		})
		return err
	}
	if meta == comercial.EstadoNuevo {
		return p.ID, nil
	}
	// Contacto con una o dos actividades.
	ok, err := paso(horas(1, 48), func() error {
		for k := 1 + r.IntN(2); k > 0; k-- {
			res := elegir(r, []string{"Contestó", "Interesado", "Pidió más información"})
			if _, err := s.com.RegistrarActividad.Ejecutar(ctx(), comercial.EntradaActividad{ProspectoID: p.ID,
				Tipo: elegir(r, []string{"llamada", "mensaje", "visita", "nota"}), Descripcion: elegir(r, notasActividad), Resultado: &res}); err != nil {
				return err
			}
		}
		v, err := version()
		if err == nil {
			_, err = s.com.Contactar.Ejecutar(ctx(), comercial.EntradaTransicion{ID: p.ID, Version: v})
		}
		return err
	})
	if !ok || err != nil {
		return p.ID, err
	}
	if meta == comercial.EstadoContactado {
		if pierde {
			return p.ID, perder()
		}
		return p.ID, nil
	}
	// Factibilidad: por distancia a la planta de Argos; sin dato, una visita la confirma a mano.
	ok, err = paso(horas(2, 72), func() error {
		v, err := version()
		if err != nil {
			return err
		}
		fa, err := s.com.EvaluarFactibilidad(ctx(), comercial.EntradaFactibilidad{ProspectoID: p.ID, Version: v})
		if err != nil || fa.Resultado != comercial.FactibleIndeterminado {
			return err
		}
		if v, err = version(); err != nil {
			return err
		}
		_, err = s.com.FactibilidadManual.Ejecutar(ctx(), comercial.EntradaFactibilidadManual{ProspectoID: p.ID, Version: v,
			Resultado: "viable", Notas: "Visita al sector: hay poste con caja cerca de la casa del cliente."})
		return err
	})
	if !ok || err != nil {
		return p.ID, err
	}
	if meta == comercial.EstadoFactibilidad || len(planes) == 0 {
		if pierde {
			return p.ID, perder()
		}
		return p.ID, nil
	}
	pl := elegir(r, planes)
	if in.PlanInteresID != nil {
		pl = planDemo{ID: *in.PlanInteresID}
	}
	precio := elegir(r, []string{"199.00", "249.00", "299.00", "399.00"})
	instalacion, descInst := "150.00", "Instalación"
	var cot comercial.Cotizacion
	ok, err = paso(horas(1, 48), func() error {
		v, err := version()
		if err == nil {
			cot, err = s.com.CrearCotizacion(ctx(), comercial.EntradaCrearCotizacion{ProspectoID: p.ID, Version: v, Lineas: []comercial.EntradaLinea{
				{Tipo: "plan", PlanID: &pl.ID, PrecioUnitario: &precio},
				{Tipo: "instalacion", Descripcion: &descInst, PrecioUnitario: &instalacion},
			}})
		}
		return err
	})
	if !ok || err != nil {
		return p.ID, err
	}
	if meta == comercial.EstadoCotizado {
		if pierde {
			return p.ID, perder()
		}
		return p.ID, nil
	}
	ok, err = paso(horas(2, 96), func() error {
		var err error
		cot, err = s.com.AceptarCotizacion.Ejecutar(ctx(), comercial.EntradaAceptarCotizacion{ID: cot.ID, Version: cot.Version})
		return err
	})
	if !ok || err != nil {
		return p.ID, err
	}
	_, err = paso(horas(1, 24), func() error {
		v, err := version()
		if err == nil {
			_, err = s.com.CrearContrato(ctx(), comercial.EntradaCrearContrato{ProspectoID: p.ID, Version: v})
		}
		return err
	})
	return p.ID, err
}

var tablasProspecto = []tablaFechas{
	{"comercial.prospectos", "id"}, {"comercial.prospecto_eventos", "prospecto_id"}, {"comercial.actividades", "prospecto_id"},
	{"comercial.factibilidades", "prospecto_id"}, {"comercial.cotizaciones", "prospecto_id"}, {"comercial.contratos", "prospecto_id"},
}

// ModuloComercial arma comercial para la siembra: reloj del demo, planes de la instantánea y la
// factibilidad por distancia a la planta de Argos; sin conector de altas ni documentos (los PDF de
// cotización y contrato se generan al pedirlos desde el panel).
func ModuloComercial(pool *pgxpool.Pool) func(reloj func() time.Time, cmp *campo.Modulo) *comercial.Modulo {
	return func(reloj func() time.Time, cmp *campo.Modulo) *comercial.Modulo {
		return comercial.Nuevo(comercial.Config{Reloj: reloj, Planes: PlanesInstantanea{Pool: pool}, Campo: cmp})
	}
}
