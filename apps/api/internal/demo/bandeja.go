package demo

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	mrand "math/rand/v2"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
	modo "github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
	"github.com/HCDestroyer/iris/apps/api/internal/soporte"
)

// Bandeja de WhatsApp y llamadas del demo (docs/runbooks/demo.md §3): dos números de la empresa demo
// (Soporte, con llamadas, y Ventas), colas Soporte, Cobros y Ventas, etiquetas y respuestas rápidas;
// conversaciones de 6 meses con su historia y llamadas entrantes contestadas, perdidas y anotadas.
//
// Los mensajes del cliente entran por el receptor real del webhook de Meta (firmado con el secreto
// del número) y se procesan con la función del job; los del agente salen por el job de envío, que en
// una empresa demo no llama al canal. Las acciones de los agentes van por los casos de uso de la
// bandeja y de voz con su usuario de demo; el reloj del módulo marca la hora de cada paso.

var etiquetasDemo = []struct{ nombre, color string }{
	{"Sin servicio", "peligro"}, {"Lentitud", "alerta"}, {"Facturación", "info"}, {"Cambio de plan", "marca"},
	{"Instalación", "exito"}, {"Wifi", "neutro"}, {"Reconexión", "alerta"}, {"Queja", "peligro"},
}

var respuestasDemo = []struct{ cola, atajo, titulo, texto string }{
	{"", "/saludo", "Saludo", "¡Hola! Gracias por escribirnos. ¿En qué le podemos ayudar?"},
	{"Soporte", "/reinicio", "Reiniciar el módem", "Por favor desconecte el módem 30 segundos y vuelva a conectarlo. Nos confirma si regresó el servicio."},
	{"Soporte", "/visita", "Programar visita", "Le programamos una visita técnica. Le avisamos el día y la hora."},
	{"Cobros", "/pago", "Cómo pagar", "Puede pagar en agencias, por transferencia o en línea. Al pagar, envíenos la foto de la boleta por aquí."},
	{"Ventas", "/planes", "Planes", "Tenemos planes de fibra desde 50 Mbps. ¿Le comparto los precios para su zona?"},
	{"", "/gracias", "Despedida", "Gracias por comunicarse. Que tenga un buen día."},
}

// temas de conversación: lo que escribe el cliente, la etiqueta y la categoría del ticket.
type temaConv struct {
	etiqueta  string
	categoria string
	cobros    bool
	cliente   []string
	agente    []string
	respuesta string // atajo de la respuesta rápida que usa el agente
}

var temasSoporte = []temaConv{
	{"Sin servicio", "sin_servicio", false, []string{"Buenas, no tengo internet desde la mañana", "Ya reinicié el módem y nada", "La luz del módem está en rojo"},
		[]string{"Vamos a revisar su servicio desde la central.", "Veo su equipo sin señal; ¿me confirma si tiene luz roja?", "Ya hicimos un ajuste, ¿regresó el servicio?"}, "/reinicio"},
	{"Lentitud", "lentitud", false, []string{"El internet está muy lento en las noches", "No me llega la velocidad del plan", "Se traba el video"},
		[]string{"Revisamos su conexión y la potencia está bien.", "Le cambiamos el canal del wifi; ¿nota mejora?", "Pruebe conectado por cable y nos cuenta."}, "/reinicio"},
	{"Wifi", "equipo", false, []string{"Quiero cambiar la contraseña del wifi", "No me aparece la red en el teléfono", "¿Cómo le cambio el nombre a mi red?"},
		[]string{"Con gusto, ¿qué nombre le quiere poner?", "Listo, en unos minutos se aplica el cambio.", "Reinicie el teléfono y vuelva a buscar la red."}, ""},
	{"Facturación", "facturacion", true, []string{"Me llegó un cobro de más", "Ya pagué y me sigue apareciendo la deuda", "¿Me pueden enviar mi factura?"},
		[]string{"Lo pasamos con el área de cobros para revisarlo.", "Ya está aplicado su pago, gracias.", "Le enviamos la factura a su correo."}, "/pago"},
	{"Reconexión", "facturacion", true, []string{"Me cortaron el servicio y ya pagué", "¿Cuándo me reconectan?", "Les mando la boleta del pago"},
		[]string{"Recibimos su pago, en breve se reconecta.", "Ya quedó reconectado, reinicie el módem.", "Gracias por la boleta, la estamos validando."}, "/pago"},
	{"Queja", "otro", false, []string{"Es la tercera vez que me quedo sin servicio este mes", "Quiero hablar con un supervisor", "No me han resuelto nada"},
		[]string{"Lamentamos lo ocurrido; revisamos su caso con prioridad.", "Le dejamos el caso con el supervisor.", "Le damos seguimiento hoy mismo."}, ""},
}

var temasVentas = []temaConv{
	{"Cambio de plan", "otro", false, []string{"Quiero subir de plan", "¿Qué planes tienen de más velocidad?", "¿Cuánto cuesta el de 100 megas?"},
		[]string{"Claro, le comparto los planes disponibles.", "El cambio se hace sin visita, ¿le interesa?", "Queda programado el cambio para mañana."}, "/planes"},
	{"Instalación", "instalacion", false, []string{"¿Tienen cobertura en mi colonia?", "Quiero contratar internet", "¿Cuánto tarda la instalación?"},
		[]string{"¿Me comparte su dirección para revisar cobertura?", "Sí hay cobertura en su zona.", "La instalación se programa en 2 a 3 días hábiles."}, "/planes"},
}

var cierresCliente = []string{"Gracias, ya funciona", "Perfecto, muchas gracias", "Ok, quedo pendiente", "Muy amable"}

var notasConv = []string{"Cliente con caídas repetidas, revisar historial de la OLT.", "Pidió hablar con supervisión.",
	"Pendiente confirmar el pago con caja.", "Revisar si aplica descuento por los días sin servicio."}

var notasLlamada = []string{"Se guió al cliente para reiniciar el módem; quedó con servicio.", "Pide visita técnica por la tarde.",
	"Consulta de saldo; se le indicó cómo pagar.", "Cambio de contraseña del wifi aplicado.", "Llamó por error."}

var nombresProspecto = []string{"Andrea M.", "Luis Fernando", "Doña Marta", "Kevin", "Gaby", "Don Julio", "Sofía R.", "Pedro"}

// bloqueIris: el bloque de ficción de Ofcom donde Iris inventa los teléfonos de los interesados
// que no son clientes (+44 20 7946 0xxx, docs/runbooks/demo.md §1.3).
const bloqueIris = "+442079460"

type canalDemo struct {
	id                    int64
	clave, nombre, numero string
	pnid, secreto, token  string
	usos                  []string
	cola                  int64
}

type bandejaDemo struct {
	soporte, ventas                     *canalDemo
	colaSoporte, colaCobros, colaVentas int64
	etiquetas                           map[string]int64
	respuestas                          map[string]int64
	agSoporte, agCobros, agVentas       []UsuarioDemo
	sup, admin                          UsuarioDemo
	categorias                          map[string]int64
}

// itemConv es una conversación del plan: un número en un canal de la empresa demo.
type itemConv struct {
	canal   *canalDemo
	numero  string // E.164
	cliente *Cliente
	perfil  string
}

var tablasConv = []tablaFechas{
	{"mensajeria.conversaciones", "id"}, {"mensajeria.conversacion_mensajes", "conversacion_id"}, {"mensajeria.conv_eventos", "conversacion_id"},
	{"mensajeria.conversacion_etiquetas", "conversacion_id"}, {"mensajeria.conversacion_vinculos", "conversacion_id"},
	{"mensajeria.conversacion_participantes", "conversacion_id"}, {"mensajeria.llamadas", "conversacion_id"},
	{"mensajeria.llamada_devoluciones", "conversacion_id"},
}

// bandeja siembra los números, las colas y las conversaciones con sus llamadas.
func (s *Sembrador) bandeja(ctx context.Context) error {
	if s.msj == nil || s.sop == nil {
		return nil
	}
	b, err := s.catalogoBandeja(ctx)
	if err != nil {
		return err
	}
	for i, it := range s.planConversaciones(b) {
		clave := fmt.Sprintf("demo:%d:%d:conv:%05d", s.op.Empresa, s.op.Semilla, i+1)
		if _, ok, err := s.registrado(ctx, clave); err != nil {
			return err
		} else if ok {
			s.res.Previos["conversaciones"]++
			continue
		}
		f := &fechas{}
		id, tickets, err := s.unaConversacion(ctx, s.rngDe(clave), f, b, it, clave)
		if err == nil && id > 0 {
			err = s.corregirFechas(ctx, f, tablasConv, []int64{id})
		}
		if err == nil && len(tickets) > 0 {
			err = s.corregirFechas(ctx, f, tablasTicket, tickets)
		}
		if err != nil {
			return fmt.Errorf("%s: %w%s", clave, err, campos(err))
		}
		if id > 0 {
			s.res.Creados["conversaciones"]++
		}
	}
	return s.cerrarJornada(ctx, b)
}

// catalogoBandeja crea (una vez) colas, etiquetas, respuestas rápidas y los dos números, con las
// llamadas encendidas en el de Soporte. El secreto de los webhooks de cada número es nuevo en cada
// corrida (al azar, solo en memoria): si el número ya existía, se rota.
func (s *Sembrador) catalogoBandeja(ctx context.Context) (*bandejaDemo, error) {
	b := &bandejaDemo{etiquetas: map[string]int64{}, respuestas: map[string]int64{}, categorias: map[string]int64{}}
	var err error
	if b.agSoporte, err = Usuarios(ctx, s.d.Pool, s.op.Empresa, "soporte"); err != nil || len(b.agSoporte) < 2 {
		return nil, fmt.Errorf("sin usuarios de soporte del demo: %w", err)
	}
	caja, err := Usuarios(ctx, s.d.Pool, s.op.Empresa, "caja")
	if err != nil {
		return nil, err
	}
	b.agCobros = append(append([]UsuarioDemo{}, b.agSoporte[len(b.agSoporte)-2:]...), caja...)
	if b.agVentas, err = Usuarios(ctx, s.d.Pool, s.op.Empresa, "ventas"); err != nil || len(b.agVentas) == 0 {
		return nil, fmt.Errorf("sin usuarios de ventas del demo: %w", err)
	}
	sup, err := Usuarios(ctx, s.d.Pool, s.op.Empresa, "supervisor")
	if err != nil || len(sup) == 0 {
		return nil, fmt.Errorf("sin supervisor del demo: %w", err)
	}
	admin, err := Usuarios(ctx, s.d.Pool, s.op.Empresa, "admin")
	if err != nil || len(admin) == 0 {
		return nil, fmt.Errorf("sin administrador del demo: %w", err)
	}
	b.sup, b.admin = sup[0], admin[0]
	rows, err := s.d.Pool.Query(ctx, `SELECT codigo, id FROM soporte.categorias WHERE activa AND empresa_id IS NULL`)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var c string
		var id int64
		if err := rows.Scan(&c, &id); err != nil {
			rows.Close()
			return nil, err
		}
		b.categorias[c] = id
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	// El catálogo nace antes de la historia.
	s.reloj.fijar(time.Date(s.op.Hoy.Year(), s.op.Hoy.Month(), s.op.Hoy.Day()-182, 8, 0, 0, 0, s.zona))
	adm := s.comoUsuario(b.admin, s.op.Empresa, contexto.CanalPanel)
	cola := func(nombre, desc string, sla int32, miembros []UsuarioDemo) (int64, error) {
		return s.catalogo(ctx, fmt.Sprintf("demo:%d:%d:cola:%s", s.op.Empresa, s.op.Semilla, strings.ToLower(nombre)), "mensajeria.colas", func() (int64, error) {
			c, err := s.msj.Conv.CrearCola.Ejecutar(adm, mensajeria.EntradaCola{Nombre: nombre, Descripcion: desc, SLARespuestaMin: &sla})
			if err != nil {
				return 0, err
			}
			ids := make([]int64, len(miembros))
			for i, u := range miembros {
				ids[i] = u.ID
			}
			c, err = s.msj.Conv.MiembrosCola.Ejecutar(adm, mensajeria.EntradaMiembrosCola{ID: c.ID, Version: c.Version, UsuarioIDs: ids})
			if err != nil {
				return 0, err
			}
			_, err = s.msj.Conv.Supervisores.Ejecutar(adm, mensajeria.EntradaSupervisoresCola{ID: c.ID, Version: c.Version, UsuarioIDs: []int64{b.sup.ID}})
			return c.ID, err
		})
	}
	if b.colaSoporte, err = cola("Soporte", "Fallas, lentitud y wifi", 30, b.agSoporte); err != nil {
		return nil, fmt.Errorf("cola Soporte: %w%s", err, campos(err))
	}
	if b.colaCobros, err = cola("Cobros", "Pagos, facturas y reconexiones", 60, b.agCobros); err != nil {
		return nil, fmt.Errorf("cola Cobros: %w%s", err, campos(err))
	}
	if b.colaVentas, err = cola("Ventas", "Planes, cobertura e instalaciones", 60, b.agVentas); err != nil {
		return nil, fmt.Errorf("cola Ventas: %w%s", err, campos(err))
	}
	colas := map[string]*int64{"Soporte": &b.colaSoporte, "Cobros": &b.colaCobros, "Ventas": &b.colaVentas}
	for _, e := range etiquetasDemo {
		id, err := s.catalogo(ctx, fmt.Sprintf("demo:%d:%d:etiqueta:%s", s.op.Empresa, s.op.Semilla, e.nombre), "mensajeria.etiquetas", func() (int64, error) {
			x, err := s.msj.Conv.CrearEtiqueta.Ejecutar(adm, mensajeria.EntradaEtiqueta{Nombre: e.nombre, Color: e.color})
			return x.ID, err
		})
		if err != nil {
			return nil, fmt.Errorf("etiqueta %s: %w%s", e.nombre, err, campos(err))
		}
		b.etiquetas[e.nombre] = id
	}
	for _, rr := range respuestasDemo {
		id, err := s.catalogo(ctx, fmt.Sprintf("demo:%d:%d:respuesta:%s", s.op.Empresa, s.op.Semilla, rr.atajo), "mensajeria.respuestas_rapidas", func() (int64, error) {
			in := mensajeria.EntradaRespuestaRapida{Atajo: rr.atajo, Titulo: rr.titulo, Texto: rr.texto}
			if c, ok := colas[rr.cola]; ok {
				in.ColaID = c
			}
			x, err := s.msj.Conv.CrearRespuesta.Ejecutar(adm, in)
			return x.ID, err
		})
		if err != nil {
			return nil, fmt.Errorf("respuesta %s: %w%s", rr.atajo, err, campos(err))
		}
		b.respuestas[rr.atajo] = id
	}
	// Números remitentes de ficción (+44 7700 900xxx de Ofcom) con un phone_number_id que Meta nunca da.
	b.soporte = &canalDemo{clave: "soporte", nombre: "Soporte (demo)", numero: fmt.Sprintf("+4477009008%02d", s.op.Empresa%100),
		pnid: fmt.Sprintf("9900%012d1", s.op.Empresa), usos: []string{"soporte", "cobros"}, cola: b.colaSoporte}
	b.ventas = &canalDemo{clave: "ventas", nombre: "Ventas (demo)", numero: fmt.Sprintf("+4477009009%02d", s.op.Empresa%100),
		pnid: fmt.Sprintf("9900%012d2", s.op.Empresa), usos: []string{"ventas"}, cola: b.colaVentas}
	for _, c := range []*canalDemo{b.soporte, b.ventas} {
		if err := s.canalDemo(ctx, adm, c); err != nil {
			return nil, fmt.Errorf("número %s: %w%s", c.clave, err, campos(err))
		}
	}
	if err := s.llamadasCanal(ctx, adm, b); err != nil {
		return nil, fmt.Errorf("llamadas del número de soporte: %w%s", err, campos(err))
	}
	// Los agentes de soporte atienden llamadas: disponibles desde el inicio de la historia.
	for _, u := range b.agSoporte {
		if err := s.disponible(u, "disponible"); err != nil {
			return nil, fmt.Errorf("disponibilidad de %s: %w%s", u.Correo, err, campos(err))
		}
	}
	return b, nil
}

func secretoAlAzar() (string, error) {
	var b [24]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(b[:]), nil
}

// canalDemo crea el número (o rota su secreto si ya existía).
func (s *Sembrador) canalDemo(ctx context.Context, adm context.Context, c *canalDemo) error {
	var err error
	if c.secreto, err = secretoAlAzar(); err != nil {
		return err
	}
	if c.token, err = secretoAlAzar(); err != nil {
		return err
	}
	c.token = "demo-sin-envios-" + c.token
	verify, err := secretoAlAzar()
	if err != nil {
		return err
	}
	clave := fmt.Sprintf("demo:%d:%d:canal:%s", s.op.Empresa, s.op.Semilla, c.clave)
	id, ok, err := s.registrado(ctx, clave)
	if err != nil {
		return err
	}
	if ok {
		var version int32
		if err := s.d.Pool.QueryRow(ctx, `SELECT version FROM mensajeria.canales WHERE id = $1`, id).Scan(&version); err != nil {
			return err
		}
		c.id = id
		_, err = s.msj.ActualizarCanal.Ejecutar(adm, mensajeria.EntradaActualizarCanal{ID: id, Version: version, Nombre: c.nombre, Numero: c.numero,
			PhoneNumberID: c.pnid, Token: c.token, AppSecret: c.secreto, Plantillas: map[string]mensajeria.PlantillaMeta{}})
		return err
	}
	empresa := s.op.Empresa
	no := false
	x, err := s.msj.CrearCanal.Ejecutar(adm, mensajeria.EntradaCrearCanal{EmpresaID: &empresa, Nombre: c.nombre, Numero: c.numero,
		PhoneNumberID: c.pnid, Token: c.token, AppSecret: c.secreto, VerifyToken: verify, Usos: c.usos, AvisosEmpresa: &no, ColaID: &c.cola})
	if err != nil {
		return err
	}
	c.id = x.ID
	return s.registrar(ctx, clave, "catalogo:mensajeria.canales", x.ID)
}

// llamadasCanal enciende las llamadas del número de Soporte (comprobar y configurar, como en el
// panel; Meta la atiende GraphSinRed).
func (s *Sembrador) llamadasCanal(ctx context.Context, adm context.Context, b *bandejaDemo) error {
	var activas bool
	err := s.d.Pool.QueryRow(ctx, `SELECT llamadas_activas FROM mensajeria.voz_ajustes_canal WHERE canal_id = $1`, b.soporte.id).Scan(&activas)
	if err == nil && activas {
		return nil
	}
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	c, err := s.msj.ComprobarLlamadas(adm, b.soporte.id, false)
	if err != nil {
		return err
	}
	_, err = s.msj.ConfigurarLlamadas(adm, mensajeria.EntradaLlamadasCanal{ID: b.soporte.id, Version: c.Version, LlamadasActivas: true,
		ColaID: &b.colaSoporte, SegundosSonando: 30, FueraDeHorario: "rechazar_con_mensaje", IconoVisible: true, Devolucion: true,
		MensajePerdida: mensajeria.MensajePerdida{Activo: true, Texto: "No pudimos contestar tu llamada. Escríbenos por aquí y te ayudamos."}})
	return err
}

// disponible fija la disponibilidad del agente en la bandeja (como el interruptor del panel).
func (s *Sembrador) disponible(u UsuarioDemo, estado string) error {
	ctx := s.comoUsuario(u, s.op.Empresa, contexto.CanalPanel)
	d, err := s.msj.Conv.VerDisp.Ejecutar(ctx, struct{}{})
	if err != nil || d.Estado == estado {
		return err
	}
	_, err = s.msj.Conv.FijarDisp.Ejecutar(ctx, mensajeria.EntradaDisponibilidad{Estado: estado, Version: d.Version})
	return err
}

// cerrarJornada: al terminar, los agentes quedan no disponibles y con «Recibir llamadas» apagado
// (la historia no deja a nadie conectado).
func (s *Sembrador) cerrarJornada(ctx context.Context, b *bandejaDemo) error {
	s.reloj.fijar(s.limite)
	for _, u := range b.agSoporte {
		if _, err := s.msj.FijarRecibirLlamadas(s.comoUsuario(u, s.op.Empresa, contexto.CanalPanel), navegadorDe(u), false); err != nil {
			return fmt.Errorf("apagar «Recibir llamadas» de %s: %w%s", u.Correo, err, campos(err))
		}
		if err := s.disponible(u, "no_disponible"); err != nil {
			return fmt.Errorf("disponibilidad de %s: %w%s", u.Correo, err, campos(err))
		}
	}
	return nil
}

func navegadorDe(u UsuarioDemo) string { return fmt.Sprintf("demo-navegador-%d", u.ID) }

// digitos deja solo los dígitos de un teléfono.
func digitos(t string) string {
	var b strings.Builder
	for _, r := range t {
		if r >= '0' && r <= '9' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// planConversaciones: en Soporte, ~80 % de los clientes con un teléfono de ficción único; en Ventas,
// ~16 % de los clientes y ~24 % más de interesados sin cliente (números del bloque de Iris, hasta
// 1000). Con 2500 clientes, unas 3000 conversaciones. Solo teléfonos de ficción: el demo nunca
// escribe la conversación de un número real.
func (s *Sembrador) planConversaciones(b *bandejaDemo) []itemConv {
	usados := map[string]int{}
	for _, c := range s.clientes {
		if d := digitos(c.Telefono); d != "" {
			usados[d]++
		}
	}
	var elegibles []int
	for i, c := range s.clientes {
		d := digitos(c.Telefono)
		if d != "" && usados[d] == 1 && modo.TelefonoFicticio(d) {
			elegibles = append(elegibles, i)
		}
	}
	n := len(s.clientes)
	perm := mrand.New(mrand.NewPCG(uint64(s.op.Semilla), 0xba4de1a)).Perm(len(elegibles)) //nolint:gosec // G404 y G115: determinista a propósito
	var items []itemConv
	cliente := func(k int, canal *canalDemo) itemConv {
		c := s.clientes[elegibles[perm[k]]]
		nombre, _, _ := strings.Cut(c.Nombre, " ")
		return itemConv{canal: canal, numero: "+" + digitos(c.Telefono), cliente: &c, perfil: nombre}
	}
	for k := 0; k < min(len(elegibles), s.escala(n*4/5)); k++ {
		items = append(items, cliente(k, b.soporte))
	}
	for k := 0; k < min(len(elegibles), s.escala(n*4/25)); k++ {
		items = append(items, cliente(len(elegibles)-1-k, b.ventas))
	}
	prospectos := s.escala(n * 6 / 25)
	for k := 0; k < 1000 && prospectos > 0; k++ {
		num := fmt.Sprintf("%s%03d", bloqueIris, k)
		if usados[digitos(num)] > 0 {
			continue
		}
		items = append(items, itemConv{canal: b.ventas, numero: num, perfil: nombresProspecto[k%len(nombresProspecto)]})
		prospectos--
	}
	return items
}

// convDemo: lo que la siembra lee de la conversación entre un paso y otro.
type convDemo struct {
	id        int64
	version   int32
	estado    string
	asignado  *int64
	colaID    *int64
	clienteID *int64
}

func (s *Sembrador) leerConv(ctx context.Context, canal int64, numero string) (convDemo, error) {
	var c convDemo
	err := s.d.Pool.QueryRow(ctx, `SELECT id, version, estado, asignado_a, cola_id, cliente_id FROM mensajeria.conversaciones
		WHERE empresa_id = $1 AND canal_id = $2 AND numero = $3`, s.op.Empresa, canal, numero).
		Scan(&c.id, &c.version, &c.estado, &c.asignado, &c.colaID, &c.clienteID)
	return c, err
}

// conversacion lleva la historia de un número: 1 a 3 episodios en días distintos (escribe o llama).
type conversacion struct {
	s       *Sembrador
	ctx     context.Context
	r       *mrand.Rand
	f       *fechas
	b       *bandejaDemo
	it      itemConv
	clave   string
	t       time.Time
	conv    convDemo
	tickets []int64
	n       int // mensajes del cliente (wamid)
	llam    int // llamadas (call_id)
	tema    temaConv
}

// unaConversacion genera la conversación y devuelve su id (0 si su historia cae después de ahora)
// y los tickets creados desde ella.
func (s *Sembrador) unaConversacion(ctx context.Context, r *mrand.Rand, f *fechas, b *bandejaDemo, it itemConv, clave string) (int64, []int64, error) {
	x := &conversacion{s: s, ctx: ctx, r: r, f: f, b: b, it: it, clave: clave}
	episodios := 1
	if r.IntN(100) < 30 {
		episodios++
	}
	if r.IntN(100) < 8 {
		episodios++
	}
	dias := make([]int, 0, episodios)
	for range episodios {
		d := int(180 * r.Float64() * r.Float64())
		if !slices.Contains(dias, d) {
			dias = append(dias, d)
		}
	}
	sort.Sort(sort.Reverse(sort.IntSlice(dias)))
	for i, d := range dias {
		x.t = s.horaHabil(r, s.op.Hoy.AddDate(0, 0, -d))
		if !x.t.Before(s.limite) {
			x.t = s.limite.Add(-time.Duration(5+r.IntN(180)) * time.Minute)
		}
		if x.conv.id != 0 && !x.t.After(x.ultimo()) {
			continue // dos episodios el mismo día: queda uno
		}
		temas := temasSoporte
		if it.canal == b.ventas {
			temas = temasVentas
		}
		x.tema = elegir(r, temas)
		ultimo := i == len(dias)-1
		var sigue bool
		var err error
		if it.canal == b.soporte && r.IntN(100) < 50 {
			sigue, err = x.llamada(ultimo)
		} else {
			sigue, err = x.chat(ultimo)
		}
		if err != nil || !sigue {
			return x.conv.id, x.tickets, err
		}
	}
	return x.conv.id, x.tickets, nil
}

// ultimo: la hora del último paso de la conversación.
func (x *conversacion) ultimo() time.Time {
	if len(x.f.falso) == 0 {
		return time.Time{}
	}
	return x.f.falso[len(x.f.falso)-1]
}

// paso corre fn a t + despues si no pasa de ahora (false = la historia se detiene ahí).
func (x *conversacion) paso(despues time.Duration, fn func() error) (bool, error) {
	x.t = x.t.Add(despues)
	if !x.t.Before(x.s.limite) {
		return false, nil
	}
	return true, x.f.paso(x.s.reloj, x.t, fn)
}

func (x *conversacion) minutos(a, b int) time.Duration {
	return time.Duration(a+x.r.IntN(b-a+1)) * time.Minute
}

func (x *conversacion) panel(u UsuarioDemo) context.Context {
	return x.s.comoUsuario(u, x.s.op.Empresa, contexto.CanalPanel)
}

// releer actualiza la conversación (versión, estado y asignación) después de un caso de uso.
func (x *conversacion) releer() error {
	c, err := x.s.leerConv(x.ctx, x.it.canal.id, x.it.numero)
	if err != nil {
		return err
	}
	x.conv = c
	return nil
}

// webhook manda un cuerpo de Meta firmado al receptor real y procesa lo guardado (el job).
func (x *conversacion) webhook(cuerpo []byte) error {
	s := x.s
	ctx := s.comoSistema(s.op.Empresa)
	_, err := s.msj.RecibirWebhookMeta(ctx, mensajeria.EntradaMeta{CanalID: x.it.canal.id, Firma: mensajeria.FirmarMeta(x.it.canal.secreto, cuerpo), Cuerpo: cuerpo})
	return s.drenar(ctx, err)
}

type metaCambio struct {
	Field string         `json:"field"`
	Value map[string]any `json:"value"`
}

func (x *conversacion) cuerpo(campo string, valor map[string]any) []byte {
	valor["metadata"] = map[string]any{"phone_number_id": x.it.canal.pnid}
	b, _ := json.Marshal(map[string]any{"object": "whatsapp_business_account", "entry": []any{map[string]any{"changes": []metaCambio{{Field: campo, Value: valor}}}}})
	return b
}

func (x *conversacion) contacto() []any {
	return []any{map[string]any{"wa_id": strings.TrimPrefix(x.it.numero, "+"), "profile": map[string]any{"name": x.it.perfil}}}
}

// escribe: un mensaje de texto del cliente por el webhook de Meta.
func (x *conversacion) escribe(texto string) error {
	x.n++
	wamid := fmt.Sprintf("wamid.demo.%s.m%d", strings.TrimPrefix(x.clave, "demo:"), x.n)
	err := x.webhook(x.cuerpo("messages", map[string]any{"contacts": x.contacto(), "messages": []any{map[string]any{
		"from": strings.TrimPrefix(x.it.numero, "+"), "id": wamid, "timestamp": strconv.FormatInt(x.t.Unix(), 10), "type": "text",
		"text": map[string]any{"body": texto}}}}))
	if err != nil {
		return err
	}
	return x.creada()
}

// creada: la primera vez, registra la conversación (antes de seguir: un corte a la mitad la conserva).
func (x *conversacion) creada() error {
	nueva := x.conv.id == 0
	if err := x.releer(); err != nil {
		return err
	}
	if nueva {
		return x.s.registrar(x.ctx, x.clave, "conversacion", x.conv.id)
	}
	return nil
}

// leido: Meta avisa que el cliente leyó el último mensaje del agente (estado read del webhook).
func (x *conversacion) leido() error {
	var proveedor *string
	err := x.s.d.Pool.QueryRow(x.ctx, `SELECT proveedor_id FROM mensajeria.conversacion_mensajes WHERE conversacion_id = $1 AND direccion = 'saliente'
		ORDER BY seq DESC LIMIT 1`, x.conv.id).Scan(&proveedor)
	if errors.Is(err, pgx.ErrNoRows) || proveedor == nil {
		return nil
	}
	if err != nil {
		return err
	}
	return x.webhook(x.cuerpo("messages", map[string]any{"statuses": []any{map[string]any{"id": *proveedor, "status": "read",
		"timestamp": strconv.FormatInt(x.t.Unix(), 10), "recipient_id": strings.TrimPrefix(x.it.numero, "+")}}}))
}

// agenteDe: quién atiende en el canal (si ya la tiene alguien que la atiende, sigue con él).
func (x *conversacion) agenteDe(lista []UsuarioDemo) UsuarioDemo {
	if x.conv.asignado != nil {
		for _, u := range lista {
			if u.ID == *x.conv.asignado {
				return u
			}
		}
	}
	return elegir(x.r, lista)
}

// agentes: los de la cola en que está la conversación (la del número si todavía no existe).
func (x *conversacion) agentes() []UsuarioDemo {
	cola := x.it.canal.cola
	if x.conv.colaID != nil {
		cola = *x.conv.colaID
	}
	switch cola {
	case x.b.colaVentas:
		return x.b.agVentas
	case x.b.colaCobros:
		return x.b.agCobros
	}
	return x.b.agSoporte
}

// usuario: el usuario de demo con ese id, si atiende la bandeja.
func (x *conversacion) usuario(id int64) (UsuarioDemo, bool) {
	for _, lista := range [][]UsuarioDemo{x.b.agSoporte, x.b.agCobros, x.b.agVentas, {x.b.sup}} {
		for _, u := range lista {
			if u.ID == id {
				return u, true
			}
		}
	}
	return UsuarioDemo{}, false
}

// responde: el agente contesta (con la respuesta rápida del tema a veces) y el job lo «envía».
func (x *conversacion) responde(u UsuarioDemo, texto string, rapida bool) error {
	id, err := uuid.NewV7()
	if err != nil {
		return err
	}
	in := mensajeria.EntradaResponder{ConversacionID: x.conv.id, ID: id, Texto: &texto}
	if rapida && x.tema.respuesta != "" {
		if rr, ok := x.b.respuestas[x.tema.respuesta]; ok {
			t := respuestaTexto(x.tema.respuesta)
			in.Texto, in.RespuestaRapidaID = &t, &rr
		}
	}
	_, err = x.s.msj.Conv.Responder.Ejecutar(x.panel(u), in)
	if err = x.s.drenar(x.s.comoSistema(x.s.op.Empresa), err); err != nil {
		return err
	}
	return x.releer()
}

func respuestaTexto(atajo string) string {
	for _, r := range respuestasDemo {
		if r.atajo == atajo {
			return r.texto
		}
	}
	return ""
}

// toma: el agente toma la conversación (o el supervisor se la asigna).
func (x *conversacion) toma(u UsuarioDemo) error {
	if x.conv.asignado != nil && *x.conv.asignado == u.ID {
		return nil
	}
	var err error
	// Tomar solo vale sin asignar; si la tiene otro, el supervisor la reasigna.
	if x.conv.asignado == nil && x.r.IntN(100) < 70 {
		_, err = x.s.msj.Conv.Tomar.Ejecutar(x.panel(u), mensajeria.EntradaAccionConv{ID: x.conv.id, Version: x.conv.version})
	} else {
		_, err = x.s.msj.Conv.Asignar.Ejecutar(x.panel(x.b.sup), mensajeria.EntradaAsignarConv{ID: x.conv.id, Version: x.conv.version, UsuarioID: &u.ID})
	}
	if err = x.s.drenar(x.s.comoSistema(x.s.op.Empresa), err); err != nil {
		return err
	}
	return x.releer()
}

// chat: el cliente escribe; un agente la toma y contesta; ida y vuelta; etiqueta, nota, traspaso a
// Cobros o ticket; y se resuelve (casi siempre). ultimo: el episodio más reciente de la conversación.
func (x *conversacion) chat(ultimo bool) (bool, error) {
	ok, err := x.paso(0, func() error {
		for i := 0; i <= x.r.IntN(2); i++ {
			if err := x.escribe(x.tema.cliente[i%len(x.tema.cliente)]); err != nil {
				return err
			}
		}
		return nil
	})
	if !ok || err != nil {
		return ok, err
	}
	// Reciente y sin tomar (sobre todo hoy): se queda en la cola.
	if ultimo && x.s.limite.Sub(x.t) < 6*time.Hour && x.r.IntN(100) < 50 {
		return false, nil
	}
	u := x.agenteDe(x.agentes())
	espera := x.minutos(2, 40)
	if x.r.IntN(100) < 10 {
		espera = x.minutos(90, 600) // fuera del SLA de la cola
	}
	if ok, err = x.paso(espera, func() error {
		if err := x.toma(u); err != nil {
			return err
		}
		return x.responde(u, elegir(x.r, x.tema.agente), true)
	}); !ok || err != nil {
		return ok, err
	}
	for k := x.r.IntN(4); k > 0; k-- {
		if ok, err = x.paso(x.minutos(3, 90), func() error { return x.escribe(elegir(x.r, x.tema.cliente)) }); !ok || err != nil {
			return ok, err
		}
		if ok, err = x.paso(x.minutos(1, 25), func() error { return x.responde(u, elegir(x.r, x.tema.agente), false) }); !ok || err != nil {
			return ok, err
		}
	}
	if ok, err = x.paso(x.minutos(1, 10), func() error { return x.extras(u) }); !ok || err != nil {
		return ok, err
	}
	if x.tema.cobros && x.it.canal == x.b.soporte && x.r.IntN(100) < 40 {
		if ok, err = x.paso(x.minutos(2, 20), func() error { return x.aCobros() }); !ok || err != nil {
			return ok, err
		}
		u = elegir(x.r, x.b.agCobros)
		if ok, err = x.paso(x.minutos(5, 120), func() error {
			if err := x.toma(u); err != nil {
				return err
			}
			return x.responde(u, elegir(x.r, x.tema.agente), true)
		}); !ok || err != nil {
			return ok, err
		}
	}
	if ok, err = x.paso(x.minutos(2, 60), func() error {
		if err := x.leido(); err != nil {
			return err
		}
		if x.r.IntN(100) < 60 {
			return x.escribe(elegir(x.r, cierresCliente))
		}
		return nil
	}); !ok || err != nil {
		return ok, err
	}
	// Lo reciente queda a veces abierto (esperando al cliente o pendiente).
	if ultimo && x.s.limite.Sub(x.t) < 72*time.Hour && x.r.IntN(100) < 50 {
		return false, nil
	}
	return x.paso(x.minutos(5, 240), func() error { return x.resolver(u) })
}

// extras: etiqueta (70 %), nota interna con mención al supervisor (15 %) y ticket (en Soporte, 20 %
// de las de clientes).
func (x *conversacion) extras(u UsuarioDemo) error {
	ctx := x.panel(u)
	if x.r.IntN(100) < 70 {
		ids := []int64{x.b.etiquetas[x.tema.etiqueta]}
		if x.r.IntN(100) < 15 {
			if otra := x.b.etiquetas[elegir(x.r, etiquetasDemo).nombre]; otra != ids[0] {
				ids = append(ids, otra)
			}
		}
		_, err := x.s.msj.Conv.Etiquetar.Ejecutar(ctx, mensajeria.EntradaEtiquetarConv{ID: x.conv.id, Version: x.conv.version, EtiquetaIDs: ids})
		if err = x.s.drenar(x.s.comoSistema(x.s.op.Empresa), err); err != nil {
			return err
		}
		if err := x.releer(); err != nil {
			return err
		}
	}
	if x.r.IntN(100) < 15 {
		id, err := uuid.NewV7()
		if err != nil {
			return err
		}
		_, err = x.s.msj.Conv.Anotar.Ejecutar(ctx, mensajeria.EntradaNota{ConversacionID: x.conv.id, ID: id, Texto: elegir(x.r, notasConv), Menciones: []int64{x.b.sup.ID}})
		if err = x.s.drenar(x.s.comoSistema(x.s.op.Empresa), err); err != nil {
			return err
		}
		if err := x.releer(); err != nil {
			return err
		}
	}
	if x.it.canal == x.b.soporte && x.conv.clienteID != nil && x.r.IntN(100) < 20 {
		return x.ticket(u)
	}
	return nil
}

// ticket crea el ticket desde la conversación (vínculo en el hilo).
func (x *conversacion) ticket(u UsuarioDemo) error {
	in := mensajeria.EntradaTicketConv{ID: x.conv.id, Asunto: x.tema.cliente[0], Descripcion: "Reportado por WhatsApp: " + x.tema.cliente[0],
		Prioridad: prioridadAl(x.r)}
	if c, ok := x.b.categorias[x.tema.categoria]; ok {
		in.CategoriaID = &c
	}
	v, err := x.s.msj.Conv.CrearTicket.Ejecutar(x.panel(u), in)
	if err = x.s.drenar(x.s.comoSistema(x.s.op.Empresa), err); err != nil {
		return err
	}
	id, err := strconv.ParseInt(v.Vinculo.ID, 10, 64)
	if err != nil {
		return err
	}
	clave := fmt.Sprintf("%s:ticket:%d", x.clave, len(x.tickets)+1)
	if err := x.s.registrar(x.ctx, clave, "ticket", id); err != nil {
		return err
	}
	x.tickets = append(x.tickets, id)
	x.s.res.Creados["tickets_conversacion"]++
	return x.releer()
}

// aCobros: pasa la conversación a la cola de Cobros con un resumen.
func (x *conversacion) aCobros() error {
	u := x.b.sup
	if x.conv.asignado != nil {
		for _, a := range x.b.agSoporte {
			if a.ID == *x.conv.asignado {
				u = a
			}
		}
	}
	_, err := x.s.msj.Conv.Transferir.Ejecutar(x.panel(u), mensajeria.EntradaTransferirConv{ID: x.conv.id, Version: x.conv.version, ColaID: x.b.colaCobros,
		Resumen: "Cliente consulta por un pago; revisar en Argos y confirmarle."})
	if err = x.s.drenar(x.s.comoSistema(x.s.op.Empresa), err); err != nil {
		return err
	}
	return x.releer()
}

// resolver cierra el episodio y, con él, los tickets que se abrieron desde la conversación.
func (x *conversacion) resolver(u UsuarioDemo) error {
	if x.conv.estado == mensajeria.EstadoConvResuelta {
		return nil
	}
	var nota *string
	if x.r.IntN(100) < 25 {
		n := "Atendido y confirmado con el cliente."
		nota = &n
	}
	// La resuelve quien la tiene; sin asignar, el supervisor de la cola.
	quien := x.b.sup
	if x.conv.asignado != nil {
		if a, ok := x.usuario(*x.conv.asignado); ok {
			quien = a
		}
	}
	_, err := x.s.msj.Conv.Resolver.Ejecutar(x.panel(quien), mensajeria.EntradaResolverConv{ID: x.conv.id, Version: x.conv.version, Nota: nota})
	if err = x.s.drenar(x.s.comoSistema(x.s.op.Empresa), err); err != nil {
		return err
	}
	if err := x.releer(); err != nil {
		return err
	}
	// Los tickets los resuelve un agente de soporte (Cobros y Ventas no ven tickets de soporte).
	agente := x.b.sup
	if slices.Contains(x.b.agSoporte, u) {
		agente = u
	}
	for _, id := range x.tickets {
		if err := x.resolverTicket(agente, id); err != nil {
			return err
		}
	}
	return nil
}

func (x *conversacion) resolverTicket(u UsuarioDemo, id int64) error {
	tk, err := x.s.verTicket(id)
	if err != nil || tk.Estado == "resuelto" || tk.Estado == "cerrado" {
		return err
	}
	ctx := x.panel(u)
	if tk.AsignadoA == nil {
		if tk, err = x.s.sop.AsignarTicket.Ejecutar(ctx, soporte.EntradaAsignarTicket{ID: tk.ID, Version: tk.Version, UsuarioID: &u.ID}); err != nil {
			return err
		}
	}
	_, err = x.s.sop.ResolverTicket.Ejecutar(ctx, soporte.EntradaResolverTicket{ID: tk.ID, Version: tk.Version, Solucion: "Atendido por WhatsApp: " + elegir(x.r, soluciones)})
	return err
}
