package relevo

import (
	"encoding/binary"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/netip"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/pion/logging"
	"github.com/pion/turn/v4"
)

// Opciones fijas del proceso (cmd/turn, del .env: hay que abrirlas en el firewall).
type Opciones struct {
	// Escucha: dirección donde atiende a los navegadores (0.0.0.0 de fábrica).
	Escucha string
	// Puerto: TURN por UDP y TCP (3478). 0 en pruebas: uno libre.
	Puerto int
	// PuertoMin y PuertoMax: el rango de los relevos (49160–49660).
	PuertoMin int
	PuertoMax int
	Realm     string
	Log       *slog.Logger
	// Ahora, EsLocal y Plazo: para las pruebas.
	Ahora func() time.Time
	// EsLocal: la IP es de este servidor (de fábrica, las de sus interfaces).
	EsLocal func(netip.Addr) bool
	// EnRedInterna: la IP es de una red de contenedores de este servidor (de fábrica, las redes de las
	// interfaces docker* y br-*): ahí están la base, la caché y los demás servicios de Iris.
	EnRedInterna func(netip.Addr) bool
	// PlazoTCP: cuánto puede estar una conexión TCP sin asignación (5 s; pruebas, menos).
	PlazoTCP time.Duration
	// EdadMinExpulsionTCP: una conexión sin asignación más nueva que esto no se expulsa (250 ms; pruebas).
	EdadMinExpulsionTCP time.Duration
	// PermitirLoopback: solo pruebas (la Issabel falsa escucha en 127.0.0.x). cmd/turn nunca lo pone.
	PermitirLoopback bool
}

func (o Opciones) edadMinTCP() time.Duration {
	if o.EdadMinExpulsionTCP > 0 {
		return o.EdadMinExpulsionTCP
	}
	return edadMinExpulsion
}

func (o Opciones) plazoTCP() time.Duration {
	if o.PlazoTCP > 0 {
		return o.PlazoTCP
	}
	return plazoTCPSinUso
}

// vidaViva: cuánto después de vencer su credencial una asignación viva sigue renovándose (una llamada
// larga no se corta a los 20 min; una credencial nueva nunca se acepta vencida).
const vidaViva = 4 * time.Hour

// Servidor es el relevo: aplica cada configuración sin reiniciar el proceso.
type Servidor struct {
	op Opciones

	mu sync.Mutex
	// cfg se lee en cada paquete sin el candado.
	cfg   atomic.Pointer[aplicada]
	gen   int64
	err   string
	vivo  *instancia
	bloq  atomic.Int64
	ahora func() time.Time
}

// aplicada es la configuración validada.
type aplicada struct {
	apagado  bool
	relay    netip.Addr
	secretos map[int]secretoAplicado
	empresas map[int64]empresaAplicada
	maxUsr   int
	maxTotal int
	// rechazadas: empresas cuya IP o rango de audio no se permite (se quedan sin relevo).
	rechazadas []int64
}

type secretoAplicado struct {
	valor []byte
	hasta *time.Time
}

type empresaAplicada struct {
	issabel  netip.Addr
	min, max int
	limite   int
	// usuarios: las personas con el teléfono de esa empresa (extensión del navegador activa).
	usuarios map[int64]bool
}

// permitido: la persona puede usar el relevo con esa empresa.
func (a *aplicada) permitido(empresa, usuario int64) bool {
	if a == nil || a.apagado {
		return false
	}
	e, ok := a.empresas[empresa]
	return ok && e.usuarios[usuario]
}

// Rango de audio de la Issabel: desde 10000 (nunca RADIUS 1812/1813, CoA 3799 ni SIP 5060/5061) y de
// a lo más 20001 puertos (el de fábrica de rtp.conf es 10000–20000).
const (
	MinPuertoAudio  = 10000
	MaxPuertosAudio = 20001
)

// Nuevo crea el relevo sin escuchar (escucha cuando llega una configuración completa).
func Nuevo(op Opciones) *Servidor {
	if op.Escucha == "" {
		op.Escucha = "0.0.0.0"
	}
	if op.Realm == "" {
		op.Realm = "iris"
	}
	if op.Log == nil {
		op.Log = slog.Default()
	}
	if op.EsLocal == nil {
		op.EsLocal = ipDeEsteServidor
	}
	if op.EnRedInterna == nil {
		op.EnRedInterna = ipEnRedDeContenedores
	}
	s := &Servidor{op: op, ahora: op.Ahora}
	if s.ahora == nil {
		s.ahora = time.Now
	}
	return s
}

// Aplicar valida y aplica una configuración. Una generación menor que la vigente se ignora (otra réplica
// de la mensajería con una lectura vieja).
func (s *Servidor) Aplicar(c Config) Estado {
	s.mu.Lock()
	defer s.mu.Unlock()
	if c.Generacion < s.gen {
		return s.estadoLocked()
	}
	nueva, err := s.validar(c)
	if err != nil {
		s.op.Log.Warn("relevo: configuración rechazada", "motivo", err.Error())
		s.gen, s.err = c.Generacion, ErrorConfigInvalida
		s.detenerLocked()
		s.cfg.Store(nil)
		return s.estadoLocked()
	}
	s.gen = c.Generacion
	s.cfg.Store(nueva)
	if len(nueva.rechazadas) > 0 {
		s.op.Log.Warn("relevo: empresas sin relevo (su IP o rango de audio no se permite)", "empresas", nueva.rechazadas)
	}
	escuchar := !nueva.apagado && nueva.relay.IsValid() && len(nueva.secretos) > 0 && len(nueva.empresas) > 0
	switch {
	case !escuchar:
		s.err = ""
		s.detenerLocked()
	case s.vivo != nil && s.vivo.relay == nueva.relay:
		// Lo demás (empresas, personas, límites, secretos) se aplica en caliente: cada paquete lo lee, y
		// los relevos de quien ya no puede usarlo se cierran.
		s.err = ""
		s.vivo.podar(nueva)
	default:
		s.detenerLocked()
		if !s.op.EsLocal(nueva.relay) {
			s.err = ErrorRelayNoLocal
			return s.estadoLocked()
		}
		v, err := s.arrancar(nueva.relay)
		if err != nil {
			s.op.Log.Warn("relevo: no pudo escuchar", "err", err)
			s.err = ErrorPuertoOcupado
			return s.estadoLocked()
		}
		s.vivo, s.err = v, ""
		s.op.Log.Info("relevo escuchando", "puerto", v.puerto, "relay", nueva.relay.String(), "rango", fmt.Sprintf("%d-%d", s.op.PuertoMin, s.op.PuertoMax))
	}
	return s.estadoLocked()
}

// Estado del relevo (sin secretos).
func (s *Servidor) Estado() Estado {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.estadoLocked()
}

// Cerrar deja de escuchar.
func (s *Servidor) Cerrar() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.detenerLocked()
}

func (s *Servidor) estadoLocked() Estado {
	e := Estado{Generacion: s.gen, PuertoMin: s.op.PuertoMin, PuertoMax: s.op.PuertoMax, Puerto: s.op.Puerto, Bloqueados: s.bloq.Load()}
	switch {
	case s.err != "":
		e.Estado, e.Motivo = EstadoError, s.err
	case s.cfg.Load() != nil && s.cfg.Load().apagado:
		e.Estado = EstadoApagado
	case s.vivo != nil:
		e.Estado = EstadoEscuchando
		e.Puerto = s.vivo.puerto
		e.Asignaciones = s.vivo.total()
	default:
		e.Estado = EstadoSinConfigurar
	}
	if c := s.cfg.Load(); c != nil {
		e.Empresas = len(c.empresas)
		e.Rechazadas = append([]int64(nil), c.rechazadas...)
	}
	return e
}

func (s *Servidor) validar(c Config) (*aplicada, error) {
	a := &aplicada{apagado: c.Apagado, secretos: map[int]secretoAplicado{}, empresas: map[int64]empresaAplicada{}, maxUsr: c.MaxPorUsuario, maxTotal: c.MaxTotal}
	if a.maxUsr < 1 || a.maxUsr > 20 {
		a.maxUsr = 4
	}
	if a.maxTotal < 1 || a.maxTotal > 2000 {
		a.maxTotal = 200
	}
	if c.RelayIP != "" {
		ip, err := netip.ParseAddr(c.RelayIP)
		if err != nil || !IPRelevoValida(ip) {
			return nil, errors.New("IP de relevo inválida")
		}
		a.relay = ip.Unmap()
	}
	for _, x := range c.Secretos {
		if len(x.Valor) < 16 || x.ID < 0 {
			return nil, errors.New("secreto inválido")
		}
		a.secretos[x.ID] = secretoAplicado{valor: []byte(x.Valor), hasta: x.Hasta}
	}
	// Una empresa con datos que no se permiten se queda fuera (sin relevo) y se informa; las demás siguen:
	// el administrador de una empresa no puede dejar sin teléfono a las otras.
	for _, e := range c.Empresas {
		ip, err := netip.ParseAddr(e.Issabel)
		ip = ip.Unmap()
		switch {
		// ID 0: una instalación sin empresas (la centralita sin empresa_id).
		case err != nil || e.ID < 0 || (!IPAudioValida(ip) && (!s.op.PermitirLoopback || !ip.IsLoopback())),
			// Nunca hacia el propio servidor (sus servicios), la IP del relevo ni la red de los contenedores.
			ip == a.relay || s.op.EsLocal(ip) || s.op.EnRedInterna(ip),
			e.PuertoMin < MinPuertoAudio || e.PuertoMax > 65535 || e.PuertoMin > e.PuertoMax || e.PuertoMax-e.PuertoMin+1 > MaxPuertosAudio:
			a.rechazadas = append(a.rechazadas, e.ID)
			continue
		}
		lim := e.Max
		if lim < 1 || lim > 200 {
			lim = 40
		}
		usuarios := make(map[int64]bool, len(e.Usuarios))
		for _, u := range e.Usuarios {
			usuarios[u] = true
		}
		a.empresas[e.ID] = empresaAplicada{issabel: ip, min: e.PuertoMin, max: e.PuertoMax, limite: lim, usuarios: usuarios}
	}
	return a, nil
}

// destino: la persona de la empresa puede mandar (o recibir) audio con esa dirección.
func (s *Servidor) destino(empresa, persona int64, addr net.Addr) bool {
	u, ok := addr.(*net.UDPAddr)
	if !ok || empresa < 0 {
		return false
	}
	ip, ok := netip.AddrFromSlice(u.IP)
	if !ok {
		return false
	}
	c := s.cfg.Load()
	if !c.permitido(empresa, persona) {
		return false
	}
	e := c.empresas[empresa]
	return e.issabel == ip.Unmap() && u.Port >= e.min && u.Port <= e.max
}

func (s *Servidor) ipPermitida(empresa, persona int64, peer net.IP) bool {
	ip, ok := netip.AddrFromSlice(peer)
	if !ok {
		return false
	}
	c := s.cfg.Load()
	if !c.permitido(empresa, persona) {
		return false
	}
	return c.empresas[empresa].issabel == ip.Unmap()
}

func (s *Servidor) detenerLocked() {
	if s.vivo == nil {
		return
	}
	s.vivo.cerrar()
	s.vivo = nil
	s.op.Log.Info("relevo detenido")
}

// Límites del TURN por TCP (el puerto está abierto a internet). Las conexiones que ya tienen asignación
// nunca se expulsan; las que aún no la tienen sí, de la más antigua a la más nueva, para que una ráfaga de
// conexiones ociosas (también detrás de un NAT o CGNAT, desde varias IPs) no deje entrar a nadie más:
//   - maxTCPTotal (1536): el tope global sin asignación más 512 con asignación (2,5 veces el tope de
//     asignaciones, 200), dentro de ulimits nofile 4096 junto a los 200 sockets UDP de relevo. Solo
//     rechaza cuando las conexiones con asignación lo llenan; si no, expulsa a la ociosa más antigua.
//   - maxTCPSinUsoTotal (1024): las que esperan su primera asignación en toda la instalación; llena, la
//     nueva expulsa, entre las IPs con más ociosas (si tienen más que la IP de la nueva), a la conexión
//     más antigua de todas: quien inunda desde varias IPs se expulsa a sí mismo.
//   - maxTCPSinUsoPorIP (32): una oficina detrás de un mismo NAT abriendo el teléfono a la vez; llena, la
//     nueva expulsa a la más antigua de esa IP.
//   - edadMinExpulsion (250 ms): ninguna conexión con menos de esto se expulsa (un navegador abre su
//     asignación en menos de 100 ms); si ninguna candidata la tiene, la que llega se rechaza. Así quien
//     reconecta sin parar no expulsa a un cliente legítimo antes de que hable.
//     Riesgo aceptado: para negar el TCP nuevo a un cliente de otra IP hay que llenar las 1024 y mantener
//     jóvenes (menos de 250 ms) todas las de las IPs con más ociosas: al menos 32 IPs y unas 4100
//     conexiones TCP nuevas por segundo, sin parar. Desde la misma IP o el mismo NAT que el cliente bastan
//     32 conexiones renovadas cada 250 ms (unas 130 por segundo). El UDP del relevo y las llamadas en
//     curso no se ven afectados.
const (
	maxTCPTotal       = 1536
	maxTCPSinUsoTotal = 1024
	maxTCPSinUsoPorIP = 32
	plazoTCPSinUso    = 5 * time.Second
	edadMinExpulsion  = 250 * time.Millisecond
	vidaReservaCupo   = 5 * time.Second
)

// instancia es un servidor TURN escuchando con una IP de relevo. Al cambiar esa IP se cierra y se crea
// otra (las asignaciones viejas se cierran con ella).
type instancia struct {
	s      *Servidor
	relay  netip.Addr
	puerto int
	turn   *turn.Server
	tcp    *escuchaTCP

	mu       sync.Mutex
	conns    map[int]*connRelevo
	clientes map[string]cliente
	porUsr   map[[2]int64]int
	porEmp   map[int64]int
	n        int
	// reservas: lugares tomados por `cupo` mientras pion crea la asignación (se confirman en `creada`
	// o vencen solos si la creación falla): el cupo y la cuenta van bajo el mismo candado.
	reservas map[string]reserva
}

type reserva struct {
	empresa, usuario int64
	hasta            time.Time
}

type cliente struct {
	usuario string
	empresa int64
	persona int64
	clave   int
	// conflicto: la misma dirección con asignaciones de dos empresas (no se le da permiso a ninguna).
	conflicto bool
	llave     []byte
	n         int
}

func (v *instancia) total() int {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.n
}

// escucharTCP abre el listener TCP del relevo (una variable para que las pruebas simulen un puerto
// tomado).
var escucharTCP = func(dir string) (net.Listener, error) {
	return net.Listen("tcp", dir) //nolint:noctx // el listener vive lo que viva la instancia
}

// intentosPuertoLibre: cuántos puertos prueba con `Puerto: 0` hasta dar con uno libre en UDP y TCP.
const intentosPuertoLibre = 20

// escuchar abre TURN por UDP y por TCP en el mismo número de puerto. Con un puerto fijo (3478) es un
// solo intento: si está tomado, el panel lo dice. Con `Puerto: 0` el sistema elige uno libre en UDP,
// pero ese número puede estar tomado en TCP (p. ej. por el puerto local de una conexión saliente, que
// sale del mismo rango efímero): entonces se suelta y se pide otro, hasta dar con uno libre en los dos.
func (s *Servidor) escuchar() (net.PacketConn, net.Listener, int, error) {
	intentos := 1
	if s.op.Puerto == 0 {
		intentos = intentosPuertoLibre
	}
	var ultimo error
	for range intentos {
		udp, err := net.ListenPacket("udp", net.JoinHostPort(s.op.Escucha, strconv.Itoa(s.op.Puerto))) //nolint:noctx // el listener vive lo que viva la instancia
		if err != nil {
			return nil, nil, 0, err
		}
		puerto := udp.LocalAddr().(*net.UDPAddr).Port
		l, err := escucharTCP(net.JoinHostPort(s.op.Escucha, strconv.Itoa(puerto)))
		if err == nil {
			return udp, l, puerto, nil
		}
		_ = udp.Close()
		ultimo = err
	}
	return nil, nil, 0, ultimo
}

func (s *Servidor) arrancar(relay netip.Addr) (*instancia, error) {
	udp, l, puerto, err := s.escuchar()
	if err != nil {
		return nil, err
	}
	v := &instancia{s: s, relay: relay, puerto: puerto, conns: map[int]*connRelevo{}, clientes: map[string]cliente{}, porUsr: map[[2]int64]int{},
		porEmp: map[int64]int{}, reservas: map[string]reserva{}}
	v.tcp = &escuchaTCP{Listener: l, sinUsoPorIP: map[netip.Addr]int{}, conns: map[string]*connTCP{}, plazo: s.op.plazoTCP(), edadMin: s.op.edadMinTCP()}
	gen := &generador{v: v}
	permiso := func(cli net.Addr, peer net.IP) bool { return v.permitir(cli, peer) }
	srv, err := turn.NewServer(turn.ServerConfig{
		Realm:         s.op.Realm,
		AuthHandler:   v.autenticar,
		QuotaHandler:  v.cupo,
		LoggerFactory: silencioso{},
		EventHandler: turn.EventHandler{
			OnAllocationCreated: v.creada,
			OnAllocationDeleted: v.borrada,
		},
		PacketConnConfigs: []turn.PacketConnConfig{{PacketConn: udp, RelayAddressGenerator: gen, PermissionHandler: permiso}},
		ListenerConfigs:   []turn.ListenerConfig{{Listener: v.tcp, RelayAddressGenerator: gen, PermissionHandler: permiso}},
	})
	if err != nil {
		_ = udp.Close()
		_ = l.Close()
		return nil, err
	}
	v.turn = srv
	return v, nil
}

func (v *instancia) cerrar() {
	_ = v.turn.Close()
	v.tcp.cerrarTodas()
	v.mu.Lock()
	conns := make([]*connRelevo, 0, len(v.conns))
	for _, c := range v.conns {
		conns = append(conns, c)
	}
	v.mu.Unlock()
	for _, c := range conns {
		_ = c.Close()
	}
}

// podar cierra los relevos de personas o empresas que ya no pueden usarlo (la persona se desactivó, le
// quitaron la extensión o la empresa apagó el teléfono).
func (v *instancia) podar(c *aplicada) {
	v.mu.Lock()
	var cerrar []*connRelevo
	for _, x := range v.conns {
		e, u := x.empresa.Load(), x.persona.Load()
		if e < 0 {
			continue
		}
		if !c.permitido(e, u) {
			cerrar = append(cerrar, x)
		}
	}
	v.mu.Unlock()
	for _, x := range cerrar {
		_ = x.Close()
	}
}

// claveCliente identifica al cliente por su dirección (la misma para UDP y TCP: pion informa el
// transporte del relevo, siempre UDP, y PermissionHandler recibe la dirección del cliente).
func claveCliente(a net.Addr) string {
	return a.String()
}

// autenticar: credencial vigente de una persona habilitada de una empresa con el teléfono encendido,
// firmada con una clave que sigue valiendo. Una asignación viva puede renovarse con su misma credencial
// hasta vidaViva después, mientras su clave siga vigente y la persona siga habilitada.
func (v *instancia) autenticar(usuario, realm string, src net.Addr) ([]byte, bool) {
	cred, ok := LeerUsuario(usuario)
	if !ok || realm != v.s.op.Realm {
		return nil, false
	}
	ahora := v.s.ahora()
	c := v.s.cfg.Load()
	if c == nil || c.apagado || !c.permitido(cred.Empresa, cred.Usuario) {
		return nil, false
	}
	sec, ok := c.secretos[cred.Clave]
	if !ok || (sec.hasta != nil && ahora.After(*sec.hasta)) {
		return nil, false
	}
	if ahora.After(cred.Vence) {
		v.mu.Lock()
		cl, vivo := v.clientes[claveCliente(src)]
		v.mu.Unlock()
		if !vivo || cl.usuario != usuario || ahora.After(cred.Vence.Add(vidaViva)) {
			return nil, false
		}
		return cl.llave, true
	}
	return turn.GenerateAuthKey(usuario, realm, Contrasena(sec.valor, usuario)), true
}

// cupo: por persona, por empresa y en total. Reserva el lugar bajo el mismo candado que cuenta las
// asignaciones; `creada` lo confirma y, si pion no llega a crearla, la reserva vence sola.
func (v *instancia) cupo(usuario, _ string, src net.Addr) bool {
	cred, ok := LeerUsuario(usuario)
	if !ok {
		return false
	}
	c := v.s.cfg.Load()
	if c == nil || !c.permitido(cred.Empresa, cred.Usuario) {
		return false
	}
	e := c.empresas[cred.Empresa]
	ahora := time.Now()
	v.mu.Lock()
	defer v.mu.Unlock()
	n, porEmp, porUsr := v.n, v.porEmp[cred.Empresa], v.porUsr[[2]int64{cred.Empresa, cred.Usuario}]
	for k, r := range v.reservas {
		if ahora.After(r.hasta) {
			delete(v.reservas, k)
			continue
		}
		n++
		if r.empresa == cred.Empresa {
			porEmp++
			if r.usuario == cred.Usuario {
				porUsr++
			}
		}
	}
	if n >= c.maxTotal || porEmp >= e.limite || porUsr >= c.maxUsr {
		return false
	}
	v.reservas[claveCliente(src)+"|"+usuario] = reserva{empresa: cred.Empresa, usuario: cred.Usuario, hasta: ahora.Add(vidaReservaCupo)}
	return true
}

func (v *instancia) creada(src, _ net.Addr, _, usuario, realm string, relay net.Addr, _ int) {
	cred, ok := LeerUsuario(usuario)
	if !ok {
		return
	}
	llave, _ := v.autenticar(usuario, realm, src)
	if _, tcp := src.(*net.TCPAddr); tcp {
		v.tcp.enUso(src)
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	delete(v.reservas, claveCliente(src)+"|"+usuario)
	v.n++
	v.porEmp[cred.Empresa]++
	v.porUsr[[2]int64{cred.Empresa, cred.Usuario}]++
	k := claveCliente(src)
	cl := v.clientes[k]
	if cl.n > 0 && cl.empresa != cred.Empresa {
		cl.conflicto = true
	}
	cl.empresa, cl.persona, cl.clave = cred.Empresa, cred.Usuario, cred.Clave
	cl.usuario, cl.llave = usuario, llave
	cl.n++
	v.clientes[k] = cl
	if u, ok := relay.(*net.UDPAddr); ok {
		if c := v.conns[u.Port]; c != nil {
			c.persona.Store(cred.Usuario)
			c.empresa.Store(cred.Empresa)
		}
	}
}

func (v *instancia) borrada(src, _ net.Addr, _, usuario, _ string) {
	if _, tcp := src.(*net.TCPAddr); tcp {
		v.tcp.libre(src)
	}
	cred, ok := LeerUsuario(usuario)
	if !ok {
		return
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.n > 0 {
		v.n--
	}
	if v.porEmp[cred.Empresa]--; v.porEmp[cred.Empresa] <= 0 {
		delete(v.porEmp, cred.Empresa)
	}
	ku := [2]int64{cred.Empresa, cred.Usuario}
	if v.porUsr[ku]--; v.porUsr[ku] <= 0 {
		delete(v.porUsr, ku)
	}
	k := claveCliente(src)
	if cl, ok := v.clientes[k]; ok {
		if cl.n--; cl.n <= 0 {
			delete(v.clientes, k)
		} else {
			v.clientes[k] = cl
		}
	}
}

// permitir: CreatePermission y ChannelBind solo hacia la Issabel de la empresa de la asignación.
func (v *instancia) permitir(cli net.Addr, peer net.IP) bool {
	v.mu.Lock()
	cl, ok := v.clientes[claveCliente(cli)]
	v.mu.Unlock()
	if !ok || cl.conflicto {
		return false
	}
	permitido := v.s.ipPermitida(cl.empresa, cl.persona, peer)
	if !permitido {
		v.s.bloq.Add(1)
	}
	return permitido
}

// generador abre cada relevo en la IP de relevo, dentro del rango, envuelto en connRelevo.
type generador struct{ v *instancia }

func (g *generador) Validate() error { return nil }

func (g *generador) AllocatePacketConn(network string, pedido int) (net.PacketConn, net.Addr, error) {
	op := g.v.s.op
	puertos := []int{}
	if pedido != 0 {
		if pedido < op.PuertoMin || pedido > op.PuertoMax {
			return nil, nil, errors.New("puerto fuera del rango del relevo")
		}
		puertos = append(puertos, pedido)
	} else {
		rango := op.PuertoMax - op.PuertoMin + 1
		inicio := int(time.Now().UnixNano() % int64(rango))
		for i := 0; i < rango && len(puertos) < 20; i++ {
			puertos = append(puertos, op.PuertoMin+(inicio+i*7919)%rango)
		}
	}
	for _, p := range puertos {
		conn, err := net.ListenPacket(network, net.JoinHostPort(g.v.relay.String(), strconv.Itoa(p))) //nolint:noctx // vive lo que la asignación
		if err != nil {
			continue
		}
		// Nunca difusión, ni aunque una IP de audio fuera la de difusión de una subred.
		if err := sinDifusion(conn); err != nil {
			_ = conn.Close()
			return nil, nil, err
		}
		c := &connRelevo{PacketConn: conn, v: g.v, puerto: p}
		c.empresa.Store(-1) // hasta que la asignación quede registrada, nada pasa
		g.v.mu.Lock()
		g.v.conns[p] = c
		g.v.mu.Unlock()
		return c, &net.UDPAddr{IP: g.v.relay.AsSlice(), Port: p}, nil
	}
	return nil, nil, errors.New("sin puertos libres en el rango del relevo")
}

func (g *generador) AllocateConn(string, int) (net.Conn, net.Addr, error) {
	return nil, nil, errors.New("el relevo no abre TCP")
}

// connRelevo deja pasar solo el audio con la Issabel de su empresa y su rango de puertos, mientras la
// persona siga habilitada, leyendo la configuración vigente en cada paquete (un cambio en el panel se
// aplica al instante).
type connRelevo struct {
	net.PacketConn
	v      *instancia
	puerto int
	// empresa y persona: las de la asignación (empresa -1 mientras no se sepa).
	empresa atomic.Int64
	persona atomic.Int64
	cerrado atomic.Bool
}

func (c *connRelevo) WriteTo(p []byte, addr net.Addr) (int, error) {
	if !c.v.s.destino(c.empresa.Load(), c.persona.Load(), addr) {
		c.v.s.bloq.Add(1)
		return len(p), nil
	}
	return c.PacketConn.WriteTo(p, addr)
}

func (c *connRelevo) ReadFrom(p []byte) (int, net.Addr, error) {
	for {
		n, addr, err := c.PacketConn.ReadFrom(p)
		if err != nil {
			return n, addr, err
		}
		if c.v.s.destino(c.empresa.Load(), c.persona.Load(), addr) {
			return n, addr, nil
		}
		c.v.s.bloq.Add(1)
	}
}

func (c *connRelevo) Close() error {
	if c.cerrado.Swap(true) {
		return nil
	}
	c.v.mu.Lock()
	if c.v.conns[c.puerto] == c {
		delete(c.v.conns, c.puerto)
	}
	c.v.mu.Unlock()
	return c.PacketConn.Close()
}

// escuchaTCP acota el TURN por TCP: conexiones abiertas en total, y las que aún no tienen asignación en
// total y por IP de origen (expulsando a la más antigua sin asignación); una conexión sin asignación
// tiene un plazo para abrirla (también cuando se borra la que tenía).
type escuchaTCP struct {
	net.Listener
	plazo time.Duration
	// edadMin: ver edadMinExpulsion (pruebas, menos).
	edadMin time.Duration

	mu          sync.Mutex
	total       int
	sinUso      int
	sinUsoPorIP map[netip.Addr]int
	conns       map[string]*connTCP
	// ociosas: las conexiones sin asignación, de la más antigua a la más nueva.
	ociosas []*connTCP
}

func (l *escuchaTCP) Accept() (net.Conn, error) {
	for {
		c, err := l.Listener.Accept()
		if err != nil {
			return nil, err
		}
		ip := ipDe(c.RemoteAddr())
		if !l.hacerLugar(ip) {
			_ = c.Close()
			continue
		}
		l.mu.Lock()
		l.total++
		x := &connTCP{Conn: c, l: l, ip: ip}
		l.marcarSinUsoLocked(x)
		l.conns[claveCliente(c.RemoteAddr())] = x
		l.mu.Unlock()
		return x, nil
	}
}

// hacerLugar: deja lugar para una conexión nueva desde ip expulsando ociosas (las más antiguas, de esa IP
// si su tope está lleno; de todas, si lo está el global o el total). false si no se puede.
func (l *escuchaTCP) hacerLugar(ip netip.Addr) bool {
	for intento := 0; intento < 4; intento++ {
		l.mu.Lock()
		var victima *connTCP
		switch {
		case l.sinUsoPorIP[ip] >= maxTCPSinUsoPorIP:
			victima = l.victimaLocked(func(x *connTCP) bool { return x.ip == ip })
		case l.sinUso >= maxTCPSinUsoTotal || l.total >= maxTCPTotal:
			// Pagan las IPs con más ociosas: entre las empatadas, la conexión más antigua de todas. Solo si
			// la IP de la nueva no tiene ninguna o tiene al menos 2 menos; si no, la que llega se rechaza
			// (tampoco expulsa a las suyas). Así las IPs de una ráfaga, que se emparejan, no se renuevan
			// entre sí, sus conexiones envejecen y el cliente de otra IP tiene lugar.
			n, c := l.maxOciosasPorIPLocked(), l.sinUsoPorIP[ip]
			if n > c && (c == 0 || n-c >= 2) {
				victima = l.victimaLocked(func(x *connTCP) bool { return l.sinUsoPorIP[x.ip] == n })
			}
		default:
			l.mu.Unlock()
			return true
		}
		if victima != nil {
			// Marcada bajo el candado: si justo abre su asignación, enUso ya no la cuenta.
			victima.expulsando = true
		}
		l.mu.Unlock()
		if victima == nil {
			// Ninguna candidata tiene la edad mínima, o el total lo llenan conexiones con asignación.
			return false
		}
		_ = victima.Close()
	}
	return false
}

// victimaLocked: la ociosa más antigua que cumple, si tiene al menos la edad mínima (para toda víctima:
// una conexión recién aceptada nunca se expulsa). ociosas va de la más antigua a la más nueva.
func (l *escuchaTCP) victimaLocked(cumple func(*connTCP) bool) *connTCP {
	limite := time.Now().Add(-l.edadMin)
	for _, x := range l.ociosas {
		if x.expulsando || !cumple(x) {
			continue
		}
		if x.desde.After(limite) {
			return nil
		}
		return x
	}
	return nil
}

// maxOciosasPorIPLocked: cuántas ociosas tiene la IP que más tiene.
func (l *escuchaTCP) maxOciosasPorIPLocked() int {
	n := 0
	for _, c := range l.sinUsoPorIP {
		n = max(n, c)
	}
	return n
}

// marcarSinUsoLocked: la conexión cuenta como «sin asignación» y tiene el plazo para abrir una.
func (l *escuchaTCP) marcarSinUsoLocked(x *connTCP) {
	l.sinUso++
	l.sinUsoPorIP[x.ip]++
	x.desde = time.Now()
	l.ociosas = append(l.ociosas, x)
	_ = x.SetReadDeadline(x.desde.Add(l.plazo))
}

func (l *escuchaTCP) quitarSinUsoLocked(x *connTCP) {
	l.sinUso--
	if l.sinUsoPorIP[x.ip]--; l.sinUsoPorIP[x.ip] <= 0 {
		delete(l.sinUsoPorIP, x.ip)
	}
	for i, o := range l.ociosas {
		if o == x {
			l.ociosas = append(l.ociosas[:i], l.ociosas[i+1:]...)
			break
		}
	}
}

// enUso: la conexión abrió una asignación; desde ahora vale el plazo de las asignaciones de pion.
func (l *escuchaTCP) enUso(src net.Addr) {
	if l == nil {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	x := l.conns[claveCliente(src)]
	if x == nil || x.cerrada.Load() || x.expulsando {
		return
	}
	if x.asignaciones++; x.asignaciones == 1 {
		l.quitarSinUsoLocked(x)
		_ = x.SetReadDeadline(time.Time{})
	}
}

// libre: se borró una asignación de la conexión; sin ninguna, vuelve a contar como «sin asignación» y
// recupera el plazo (no queda abierta para siempre).
func (l *escuchaTCP) libre(src net.Addr) {
	if l == nil {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	x := l.conns[claveCliente(src)]
	if x == nil || x.cerrada.Load() || x.asignaciones == 0 {
		return
	}
	if x.asignaciones--; x.asignaciones == 0 {
		l.marcarSinUsoLocked(x)
	}
}

// abiertas: conexiones TCP abiertas (pruebas).
func (l *escuchaTCP) abiertas() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.total
}

func (l *escuchaTCP) cerrarTodas() {
	l.mu.Lock()
	cs := make([]*connTCP, 0, len(l.conns))
	for _, c := range l.conns {
		cs = append(cs, c)
	}
	l.mu.Unlock()
	for _, c := range cs {
		_ = c.Close()
	}
}

type connTCP struct {
	net.Conn
	l  *escuchaTCP
	ip netip.Addr
	// desde: cuándo quedó sin asignación (bajo l.mu).
	desde time.Time
	// expulsando: elegida para expulsarla (bajo l.mu): ya no cuenta una asignación nueva.
	expulsando bool
	// asignaciones: las vivas de esta conexión (bajo l.mu).
	asignaciones int
	cerrada      atomic.Bool
	// El marco TURN en curso (solo lo toca la lectura, una a la vez): los 8 primeros bytes del marco, que
	// pueden llegar en partes, y los bytes que faltan del cuerpo.
	cabecera  [8]byte
	nCabecera int
	resta     int
}

// maxTramaTCP: el tamaño declarado más grande que se acepta para un mensaje STUN o un ChannelData por
// TCP. pion lee en un búfer de 1600 bytes (InboundMTU) y descarta lo que no cabe, así que ningún cliente
// legítimo manda más; quien declara un marco enorme (65 000 bytes) y no lo termina haría que pion lo
// junte entero en memoria, conexión por conexión. Se cierra la conexión al ver la cabecera.
const maxTramaTCP = 4096

var errTramaTCPGrande = errors.New("relevo: marco TURN por TCP más grande que el permitido")

// Read: lo que lee pion, revisando el tamaño que declara cada marco antes de que pion lo junte.
func (c *connTCP) Read(p []byte) (int, error) {
	n, err := c.Conn.Read(p)
	if n > 0 && !c.revisarMarcos(p[:n]) {
		_ = c.Close()
		return 0, errTramaTCPGrande
	}
	return n, err
}

// revisarMarcos sigue el flujo con la misma regla que pion v4.1.4 (consumeSingleTURNFrame), que mira el
// búfer acumulado desde el inicio del marco:
//   - con al menos 20 bytes y la cookie 0x2112A442 en [4:8] (stun.IsMessage), es STUN de 20 + largo, sin
//     mirar los primeros bits;
//   - si no, con al menos 9 bytes y un número de canal entre 0x4000 y 0x7FFF en [0:2], es ChannelData de
//     4 + largo redondeado a 4;
//   - si no, con 20 bytes o más, pion lo da por inválido y deja de leer.
//
// Una cabecera con canal válido y la cookie es ambigua: pion la lee como ChannelData o como STUN según
// cuántos bytes tenga juntos (menos o más de 20), y así se desincronizaría del filtro. Ningún cliente
// legítimo la manda (el propio pion la leería mal), así que se cierra. El filtro decide con los 8 primeros
// bytes, antes que pion (que necesita 9 o 20), y cierra todo lo que pion no leería como marco válido.
// false si un marco declara más de maxTramaTCP, es ambiguo o no es ninguno de los dos.
func (c *connTCP) revisarMarcos(b []byte) bool {
	for len(b) > 0 {
		if c.resta > 0 {
			k := min(c.resta, len(b))
			c.resta -= k
			b = b[k:]
			continue
		}
		k := copy(c.cabecera[c.nCabecera:], b)
		c.nCabecera += k
		b = b[k:]
		if c.nCabecera < len(c.cabecera) {
			return true
		}
		total, ok := largoMarco(c.cabecera)
		if !ok || total > maxTramaTCP {
			return false
		}
		if total >= len(c.cabecera) {
			c.nCabecera = 0
			c.resta = total - len(c.cabecera)
			continue
		}
		// Un ChannelData más corto que 8 bytes: lo que sobra de la cabecera es el marco siguiente.
		c.nCabecera = copy(c.cabecera[:], c.cabecera[total:])
	}
	return true
}

// largoMarco: el tamaño del marco que empieza con esta cabecera (ver revisarMarcos). false si es ambiguo o
// no es STUN ni ChannelData.
func largoMarco(h [8]byte) (int, bool) {
	cookie := binary.BigEndian.Uint32(h[4:8]) == 0x2112A442
	canal := binary.BigEndian.Uint16(h[0:2])
	esCanal := canal >= 0x4000 && canal <= 0x7FFF
	largo := int(binary.BigEndian.Uint16(h[2:4]))
	switch {
	case cookie && esCanal:
		return 0, false
	case cookie:
		return 20 + largo, true
	case esCanal:
		return 4 + (largo+3)&^3, true
	default:
		return 0, false
	}
}

func (c *connTCP) Close() error {
	if c.cerrada.Swap(true) {
		return nil
	}
	c.l.mu.Lock()
	c.l.total--
	if c.asignaciones == 0 {
		c.l.quitarSinUsoLocked(c)
	}
	if c.l.conns[claveCliente(c.RemoteAddr())] == c {
		delete(c.l.conns, claveCliente(c.RemoteAddr()))
	}
	c.l.mu.Unlock()
	return c.Conn.Close()
}

func ipDe(a net.Addr) netip.Addr {
	if t, ok := a.(*net.TCPAddr); ok {
		if ip, ok := netip.AddrFromSlice(t.IP); ok {
			return ip.Unmap()
		}
	}
	return netip.Addr{}
}

// ipDeEsteServidor: la IP es de una interfaz de este servidor (con la red del host, las del host).
func ipDeEsteServidor(ip netip.Addr) bool {
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		return false
	}
	for _, a := range addrs {
		if n, ok := a.(*net.IPNet); ok {
			if x, ok := netip.AddrFromSlice(n.IP); ok && x.Unmap() == ip.Unmap() {
				return true
			}
		}
	}
	return false
}

// ipEnRedDeContenedores: la IP cae en la red de una interfaz de Docker de este servidor (docker0, br-…).
func ipEnRedDeContenedores(ip netip.Addr) bool {
	ifs, err := net.Interfaces()
	if err != nil {
		return true // sin poder revisarlo, no se arriesga
	}
	for _, i := range ifs {
		if !strings.HasPrefix(i.Name, "docker") && !strings.HasPrefix(i.Name, "br-") {
			continue
		}
		addrs, err := i.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			if n, ok := a.(*net.IPNet); ok {
				if p, err := netip.ParsePrefix(n.String()); err == nil && p.Masked().Contains(ip) {
					return true
				}
			}
		}
	}
	return false
}

// silencioso: pion no escribe en los logs (sus mensajes traen usuarios TURN y direcciones de clientes).
type silencioso struct{}

func (silencioso) NewLogger(string) logging.LeveledLogger { return nadaLog{} }

type nadaLog struct{}

func (nadaLog) Trace(string)          {}
func (nadaLog) Tracef(string, ...any) {}
func (nadaLog) Debug(string)          {}
func (nadaLog) Debugf(string, ...any) {}
func (nadaLog) Info(string)           {}
func (nadaLog) Infof(string, ...any)  {}
func (nadaLog) Warn(string)           {}
func (nadaLog) Warnf(string, ...any)  {}
func (nadaLog) Error(string)          {}
func (nadaLog) Errorf(string, ...any) {}
