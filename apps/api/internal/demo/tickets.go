package demo

import (
	"context"
	"errors"
	"fmt"
	"math/rand/v2"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
	"github.com/HCDestroyer/iris/apps/api/internal/soporte"
)

// Textos de los tickets por categoría (código de la categoría de fábrica; las demás usan «otro»).
var asuntos = map[string][]string{
	"sin_servicio":  {"Sin internet desde la mañana", "No tengo servicio", "Se fue el internet", "Luz roja en el módem"},
	"lentitud":      {"El internet está muy lento", "Lentitud por las noches", "No llega la velocidad contratada", "Se corta el video"},
	"intermitencia": {"El internet se corta a cada rato", "Se desconecta el wifi", "Cortes intermitentes desde ayer"},
	"facturacion":   {"Me cobraron de más", "No me aparece mi pago", "Quiero mi factura del mes", "Duda con el recibo"},
	"equipo":        {"Cambiar contraseña del wifi", "El router no enciende", "Quiero cambiar el nombre de mi red"},
	"instalacion":   {"¿Cuándo vienen a instalar?", "Reprogramar la instalación", "Falta terminar la instalación"},
	"otro":          {"Consulta sobre mi servicio", "Quiero cambiar de plan", "Información de promociones", "Traslado de servicio"},
}

var descripciones = []string{
	"Buenas, desde hoy temprano tengo este problema. Ya reinicié el módem y sigue igual.",
	"Hola, les escribo porque el servicio no está funcionando bien. ¿Me pueden ayudar?",
	"Buen día, por favor revisen mi servicio, lo necesito para trabajar.",
	"Ya es la segunda vez esta semana. Agradezco su pronta ayuda.",
	"Les dejo el reporte para que lo revisen cuando puedan.",
}

var respuestasAgente = []string{
	"Hola, gracias por escribirnos. Ya estamos revisando su servicio.",
	"Buen día. Vemos su equipo en línea; ¿puede reiniciarlo y nos confirma?",
	"Gracias por la espera. Hicimos un ajuste desde la central; ¿ya le funciona?",
	"Con gusto le ayudamos. Le estaremos informando en breve.",
	"Revisamos su cuenta y ya quedó aplicado el cambio.",
}

var respuestasCliente = []string{
	"Ya reinicié y sigue igual.", "Gracias, ya funciona.", "¿A qué hora vienen?", "Sigue lento por las noches.",
	"Perfecto, muchas gracias.", "Les mando foto del módem.",
}

var soluciones = []string{
	"Se reinició el puerto en la OLT y el servicio quedó estable.",
	"Se aplicó el pago y el servicio está activo.",
	"Se cambió el canal del wifi; el cliente confirma mejora.",
	"Se programó y realizó visita técnica; quedó resuelto.",
	"Se explicó el cobro y se envió la factura.",
}

var comentariosEncuesta = []string{"Muy buena atención", "Rápido y amable", "Tardaron un poco", "Excelente servicio", "Todo bien"}

type categoriaDemo struct {
	ID     int64
	Codigo string
	Portal bool
}

// tickets: ~2 por cliente en los 180 días antes de hoy, cada uno con su historia por los casos de
// uso de soporte (crear, asignar, responder, mensajes del cliente, escalar, en espera, resolver,
// cerrar y encuesta), con el reloj en la hora de cada paso. Lo que caería después de ahora queda
// pendiente: así hay abiertos en plazo, en riesgo y vencidos (el cron de SLA del worker los alerta).
func (s *Sembrador) tickets(ctx context.Context) error {
	if s.sop == nil {
		return nil // sin el módulo de soporte (pruebas de usuarios)
	}
	rows, err := s.d.Pool.Query(ctx, `SELECT id, codigo, visible_portal FROM soporte.categorias WHERE activa AND empresa_id IS NULL ORDER BY id`)
	if err != nil {
		return err
	}
	cats, err := pgx.CollectRows(rows, pgx.RowToStructByPos[categoriaDemo])
	if err != nil {
		return err
	}
	if len(cats) == 0 {
		return errors.New("no hay categorías de tickets (¿corriste iris migrar?)")
	}
	agentes, err := Usuarios(ctx, s.d.Pool, s.op.Empresa, "soporte")
	if err != nil || len(agentes) == 0 {
		return fmt.Errorf("sin usuarios de soporte del demo: %w", err)
	}
	sup, err := Usuarios(ctx, s.d.Pool, s.op.Empresa, "supervisor")
	if err != nil || len(sup) == 0 {
		return fmt.Errorf("sin supervisor del demo: %w", err)
	}
	total := s.escala(2 * len(s.clientes))
	// Tickets ya sembrados por cliente: un duplicado se fusiona en uno del mismo cliente.
	porCliente := map[int64][]int64{}
	prev, err := s.d.Pool.Query(ctx, `SELECT t.cliente_id, t.id FROM soporte.tickets t
		JOIN demo.registro r ON r.entidad = 'ticket' AND r.entidad_id = t.id AND r.empresa_id = $1 WHERE t.cliente_id IS NOT NULL ORDER BY t.id`, s.op.Empresa)
	if err != nil {
		return err
	}
	for prev.Next() {
		var c, id int64
		if err := prev.Scan(&c, &id); err != nil {
			return err
		}
		porCliente[c] = append(porCliente[c], id)
	}
	if err := prev.Err(); err != nil {
		return err
	}
	for i := 1; i <= total; i++ {
		clave := fmt.Sprintf("demo:%d:%d:ticket:%05d", s.op.Empresa, s.op.Semilla, i)
		if id, ok, err := s.registrado(ctx, clave); err != nil {
			return err
		} else if ok {
			_ = id
			s.res.Previos["tickets"]++
			continue
		}
		r := s.rngDe(clave)
		id, cliente, err := s.unTicket(r, cats, agentes, sup[0], porCliente)
		if err != nil {
			return fmt.Errorf("%s: %w%s", clave, err, campos(err))
		}
		if err := s.registrar(ctx, clave, "ticket", id); err != nil {
			return err
		}
		porCliente[cliente] = append(porCliente[cliente], id)
		s.res.Creados["tickets"]++
	}
	return nil
}

func elegir[T any](r *rand.Rand, xs []T) T { return xs[r.IntN(len(xs))] }

// prioridadAl: baja 30 %, media 45 %, alta 20 %, crítica 5 %.
func prioridadAl(r *rand.Rand) string {
	switch p := r.IntN(100); {
	case p < 30:
		return "baja"
	case p < 75:
		return "media"
	case p < 95:
		return "alta"
	default:
		return "critica"
	}
}

// horaHabil lleva t a un horario creíble (7:00–20:00 en Guatemala).
func (s *Sembrador) horaHabil(r *rand.Rand, dia time.Time) time.Time {
	d := dia.In(s.zona)
	return time.Date(d.Year(), d.Month(), d.Day(), 7+r.IntN(13), r.IntN(60), r.IntN(60), 0, s.zona)
}

// unTicket genera un ticket con su historia y devuelve su id.
func (s *Sembrador) unTicket(r *rand.Rand, cats []categoriaDemo, agentes []UsuarioDemo, sup UsuarioDemo, porCliente map[int64][]int64) (int64, int64, error) {
	c := s.clienteAl(r)
	f := &fechas{}
	id, err := s.historiaTicket(r, f, c, cats, agentes, sup, porCliente[c.ID])
	if err == nil {
		err = s.corregirFechas(context.Background(), f, tablasTicket, append([]int64{id}, porCliente[c.ID]...))
	}
	return id, c.ID, err
}

// historiaTicket crea el ticket del cliente c y recorre su historia.
func (s *Sembrador) historiaTicket(r *rand.Rand, f *fechas, c Cliente, cats []categoriaDemo, agentes []UsuarioDemo, sup UsuarioDemo, anteriores []int64) (int64, error) {
	cat := elegir(r, cats)
	textos, hay := asuntos[cat.Codigo]
	if !hay {
		textos = asuntos["otro"]
	}
	// Hace cuánto: sesgado a lo reciente (más tickets en las últimas semanas) y unos pocos de hoy.
	dias := int(180 * r.Float64() * r.Float64())
	t := s.horaHabil(r, s.op.Hoy.AddDate(0, 0, -dias))
	if !t.Before(s.limite) {
		t = s.limite.Add(-time.Duration(1+r.IntN(240)) * time.Minute)
	}
	agente := elegir(r, agentes)
	prioridad := prioridadAl(r)
	in := soporte.EntradaCrearTicket{
		EmpresaID: &c.EmpresaID, ClienteID: &c.ID, ServicioID: c.ServicioID, ZonaID: c.ZonaID, CategoriaID: &cat.ID,
		Prioridad: prioridad, Asunto: elegir(r, textos), Descripcion: elegir(r, descripciones),
	}
	if c.Telefono != "" {
		in.Contacto = &soporte.EntradaContacto{Nombre: &c.Nombre, Telefono: &c.Telefono}
	}
	var ctxCrear context.Context
	switch o := r.IntN(100); {
	case o < 45:
		in.Origen = "panel"
		ctxCrear = s.comoUsuario(agente, c.EmpresaID, contexto.CanalPanel)
	case o < 65 && cat.Portal:
		in.Origen = "portal"
		ctxCrear = s.comoCliente(c)
	case o < 80:
		in.Origen = "correo"
		ctxCrear = s.comoSistema(c.EmpresaID)
	case o < 95:
		in.Origen = "argos"
		ctxCrear = s.comoSistema(c.EmpresaID)
	default:
		in.Origen = "horus"
		ctxCrear = s.comoSistema(c.EmpresaID)
	}
	var tk soporte.Ticket
	err := f.paso(s.reloj, t, func() error {
		var err error
		if in.Origen == "portal" {
			var tp soporte.TicketPortal
			tp, err = s.sop.CrearTicketPortal.Ejecutar(ctxCrear, soporte.EntradaCrearTicketPortal{
				ServicioID: c.ServicioID, CategoriaID: &cat.ID, Asunto: in.Asunto, Descripcion: in.Descripcion,
			})
			if err == nil {
				tk, err = s.verTicket(tp.ID)
			}
		} else {
			tk, err = s.sop.CrearTicket.Ejecutar(ctxCrear, in)
		}
		return err
	})
	if err != nil {
		return 0, fmt.Errorf("crear: %w", err)
	}
	panel := func() context.Context { return s.comoUsuario(agente, c.EmpresaID, contexto.CanalPanel) }
	// paso corre f a la hora t si no pasa de ahora; false = la historia se detiene ahí.
	paso := func(despues time.Duration, fn func() error) (bool, error) {
		t = t.Add(despues)
		if !t.Before(s.limite) {
			return false, nil
		}
		return true, f.paso(s.reloj, t, fn)
	}
	minutos := func(a, b int) time.Duration { return time.Duration(a+r.IntN(b-a+1)) * time.Minute }

	// Duplicado (3 %): se fusiona en un ticket anterior y termina ahí.
	if len(anteriores) > 0 && r.IntN(100) < 3 {
		destino := anteriores[len(anteriores)-1-r.IntN(min(len(anteriores), 20))]
		fusionado := true
		hecho, err := paso(minutos(5, 90), func() error {
			motivo := "Duplicado del mismo reporte"
			_, err := s.sop.FusionarTickets.Ejecutar(panel(), soporte.EntradaFusionarTickets{ID: tk.ID, Version: tk.Version, DestinoID: destino, Motivo: &motivo})
			var p *nucleo.Problema
			if errors.As(err, &p) && p.Status == http.StatusUnprocessableEntity {
				fusionado = false // el destino ya estaba cerrado: queda como ticket nuevo sin historia
				return nil
			}
			return err
		})
		if err == nil && hecho && fusionado {
			s.res.Creados["tickets_fusionados"]++
		}
		return tk.ID, err
	}

	ok, err := paso(minutos(2, 60), func() error {
		var e error
		tk, e = s.sop.AsignarTicket.Ejecutar(panel(), soporte.EntradaAsignarTicket{ID: tk.ID, Version: tk.Version, UsuarioID: &agente.ID})
		return e
	})
	if !ok || err != nil {
		return tk.ID, err
	}
	// Primera respuesta: casi siempre dentro del SLA; ~12 % tarde (horas).
	espera := minutos(5, 90)
	if r.IntN(100) < 12 {
		espera = minutos(240, 1800)
	}
	ok, err = paso(espera, func() error {
		v, e := s.sop.ResponderTicket.Ejecutar(panel(), soporte.EntradaResponderTicket{ID: tk.ID, Cuerpo: elegir(r, respuestasAgente)})
		tk = v.Ticket
		return e
	})
	if !ok || err != nil {
		return tk.ID, err
	}
	// Conversación: 0–3 idas y vueltas con el cliente (portal) y notas internas.
	for n := r.IntN(4); n > 0; n-- {
		ok, err = paso(minutos(20, 600), func() error {
			_, e := s.sop.ResponderTicketPortal.Ejecutar(s.comoCliente(c), soporte.EntradaResponderTicketPortal{ID: tk.ID, Cuerpo: elegir(r, respuestasCliente)})
			if e != nil {
				return e
			}
			if r.IntN(3) == 0 {
				_, e = s.sop.AgregarNotaInterna.Ejecutar(panel(), soporte.EntradaNotaInterna{ID: tk.ID, Cuerpo: "Revisar historial de caídas del cliente en la OLT."})
				if e != nil {
					return e
				}
			}
			v, e := s.sop.ResponderTicket.Ejecutar(panel(), soporte.EntradaResponderTicket{ID: tk.ID, Cuerpo: elegir(r, respuestasAgente)})
			tk = v.Ticket
			return e
		})
		if !ok || err != nil {
			return tk.ID, err
		}
	}
	// Escalado (8 %): sube la prioridad y pasa al supervisor.
	if r.IntN(100) < 8 && tk.Prioridad != "critica" {
		nueva := map[string]string{"baja": "media", "media": "alta", "alta": "critica"}[tk.Prioridad]
		ok, err = paso(minutos(30, 480), func() error {
			v, e := s.sop.EscalarTicket.Ejecutar(panel(), soporte.EntradaEscalarTicket{ID: tk.ID, Version: tk.Version, Prioridad: &nueva, Motivo: "El cliente reporta que el problema sigue"})
			if e != nil {
				return e
			}
			tk, e = s.sop.AsignarTicket.Ejecutar(panel(), soporte.EntradaAsignarTicket{ID: v.ID, Version: v.Version, UsuarioID: &sup.ID})
			return e
		})
		if !ok || err != nil {
			return tk.ID, err
		}
		s.res.Creados["tickets_escalados"]++
	}
	// En espera del cliente (15 %) y reanudación.
	if r.IntN(100) < 15 {
		ok, err = paso(minutos(10, 240), func() error {
			var e error
			tk, e = s.sop.PonerTicketEnEspera.Ejecutar(panel(), soporte.EntradaPonerEnEspera{ID: tk.ID, Version: tk.Version, Motivo: "Esperando confirmación del cliente"})
			return e
		})
		if !ok || err != nil {
			return tk.ID, err
		}
		ok, err = paso(minutos(120, 2880), func() error {
			var e error
			tk, e = s.sop.ReanudarTicket.Ejecutar(panel(), soporte.EntradaReanudarTicket{ID: tk.ID, Version: tk.Version})
			return e
		})
		if !ok || err != nil {
			return tk.ID, err
		}
	}
	// Resolución: la mayoría en horas; ~15 % pasa del plazo (días).
	plazo := minutos(30, 600)
	if r.IntN(100) < 15 {
		plazo = minutos(1440, 7200)
	}
	ok, err = paso(plazo, func() error {
		var e error
		tk, e = s.sop.ResolverTicket.Ejecutar(panel(), soporte.EntradaResolverTicket{ID: tk.ID, Version: tk.Version, Solucion: elegir(r, soluciones)})
		return e
	})
	if !ok || err != nil {
		return tk.ID, err
	}
	// Encuesta (≈60 % responde; sesgo a 4–5, ~6 % ≤ 2).
	if r.IntN(100) < 60 {
		if _, err := paso(minutos(10, 1440), func() error { return s.responderEncuesta(r, tk.ID) }); err != nil {
			return tk.ID, err
		}
	}
	// Cierre a los ~2 días.
	_, err = paso(minutos(1440, 4320), func() error {
		v, e := s.verTicket(tk.ID)
		if e != nil || v.Estado != "resuelto" {
			return e
		}
		_, e = s.sop.CerrarTicket.Ejecutar(panel(), soporte.EntradaCerrarTicket{ID: v.ID, Version: v.Version})
		return e
	})
	return tk.ID, err
}

func (s *Sembrador) verTicket(id int64) (soporte.Ticket, error) {
	return s.sop.VerTicket.Ejecutar(s.ctx, soporte.EntradaVerTicket{ID: id})
}

func (s *Sembrador) responderEncuesta(r *rand.Rand, ticketID int64) error {
	var encuesta int64
	err := s.d.Pool.QueryRow(context.Background(), `SELECT id FROM soporte.encuestas WHERE ticket_id = $1 AND estado = 'pendiente'`, ticketID).Scan(&encuesta)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	enlace, err := s.sop.CompartirEncuesta.Ejecutar(s.ctx, soporte.EntradaCompartirEncuesta{ID: encuesta})
	if err != nil {
		return err
	}
	_, token, _ := strings.Cut(enlace.Enlace, "#")
	calif := 5
	switch p := r.IntN(100); {
	case p < 3:
		calif = 1
	case p < 6:
		calif = 2
	case p < 14:
		calif = 3
	case p < 45:
		calif = 4
	}
	in := soporte.EntradaResponderEncuesta{Token: token, Calificacion: calif, IP: "198.51.100.10", UserAgent: "iris-demo"}
	if r.IntN(3) == 0 {
		cm := elegir(r, comentariosEncuesta)
		in.Comentario = &cm
	}
	if _, err := s.sop.ResponderEncuesta.Ejecutar(s.ctx, in); err != nil {
		return err
	}
	s.res.Creados["encuestas"]++
	return nil
}
