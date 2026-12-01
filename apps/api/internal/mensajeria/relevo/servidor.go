package relevo

import (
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
	// PermitirLoopback: solo pruebas (la Issabel falsa escucha en 127.0.0.x). cmd/turn nunca lo pone.
	PermitirLoopback bool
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
}

type secretoAplicado struct {
	valor []byte
	hasta *time.Time
}

type empresaAplicada struct {
	issabel  netip.Addr
	min, max int
	limite   int
}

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
	escuchar := !nueva.apagado && nueva.relay.IsValid() && len(nueva.secretos) > 0 && len(nueva.empresas) > 0
	switch {
	case !escuchar:
		s.err = ""
		s.detenerLocked()
	case s.vivo != nil && s.vivo.relay == nueva.relay:
		// Lo demás (empresas, límites, secretos) se aplica en caliente: cada paquete lo lee.
		s.err = ""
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
	for _, e := range c.Empresas {
		ip, err := netip.ParseAddr(e.Issabel)
		// ID 0: una instalación sin empresas (la centralita sin empresa_id).
		if err != nil || !(IPAudioValida(ip) || (s.op.PermitirLoopback && ip.IsLoopback())) || e.ID < 0 {
			return nil, fmt.Errorf("empresa %d: IP de audio inválida", e.ID)
		}
		ip = ip.Unmap()
		// Nunca hacia el propio servidor (sus servicios internos) ni hacia la IP del relevo.
		if ip == a.relay || s.op.EsLocal(ip) {
			return nil, fmt.Errorf("empresa %d: la IP de audio es de este servidor", e.ID)
		}
		if e.PuertoMin < 1024 || e.PuertoMax > 65535 || e.PuertoMin > e.PuertoMax {
			return nil, fmt.Errorf("empresa %d: rango de audio inválido", e.ID)
		}
		lim := e.Max
		if lim < 1 || lim > 200 {
			lim = 40
		}
		a.empresas[e.ID] = empresaAplicada{issabel: ip, min: e.PuertoMin, max: e.PuertoMax, limite: lim}
	}
	return a, nil
}

// destino: la empresa puede mandar (o recibir) audio con esa dirección.
func (s *Servidor) destino(empresa int64, addr net.Addr) bool {
	u, ok := addr.(*net.UDPAddr)
	if !ok || empresa < 0 {
		return false
	}
	ip, ok := netip.AddrFromSlice(u.IP)
	if !ok {
		return false
	}
	c := s.cfg.Load()
	if c == nil || c.apagado {
		return false
	}
	e, ok := c.empresas[empresa]
	return ok && e.issabel == ip.Unmap() && u.Port >= e.min && u.Port <= e.max
}

func (s *Servidor) ipPermitida(empresa int64, peer net.IP) bool {
	ip, ok := netip.AddrFromSlice(peer)
	if !ok {
		return false
	}
	c := s.cfg.Load()
	if c == nil || c.apagado {
		return false
	}
	e, ok := c.empresas[empresa]
	return ok && e.issabel == ip.Unmap()
}

func (s *Servidor) detenerLocked() {
	if s.vivo == nil {
		return
	}
	s.vivo.cerrar()
	s.vivo = nil
	s.op.Log.Info("relevo detenido")
}

// instancia es un servidor TURN escuchando con una IP de relevo. Al cambiar esa IP se cierra y se crea
// otra (las asignaciones viejas se cierran con ella).
type instancia struct {
	s      *Servidor
	relay  netip.Addr
	puerto int
	turn   *turn.Server

	mu       sync.Mutex
	conns    map[int]*connRelevo
	clientes map[string]cliente
	porUsr   map[[2]int64]int
	porEmp   map[int64]int
	n        int
}

type cliente struct {
	usuario string
	empresa int64
	// conflicto: la misma dirección con asignaciones de dos empresas (no se le da permiso a ninguna).
	conflicto bool
	clave     []byte
	n         int
}

func (v *instancia) total() int {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.n
}

func (s *Servidor) arrancar(relay netip.Addr) (*instancia, error) {
	dir := net.JoinHostPort(s.op.Escucha, strconv.Itoa(s.op.Puerto))
	udp, err := net.ListenPacket("udp", dir) //nolint:noctx // el listener vive lo que viva la instancia
	if err != nil {
		return nil, err
	}
	puerto := udp.LocalAddr().(*net.UDPAddr).Port
	tcp, err := net.Listen("tcp", net.JoinHostPort(s.op.Escucha, strconv.Itoa(puerto))) //nolint:noctx // ídem
	if err != nil {
		_ = udp.Close()
		return nil, err
	}
	v := &instancia{s: s, relay: relay, puerto: puerto, conns: map[int]*connRelevo{}, clientes: map[string]cliente{}, porUsr: map[[2]int64]int{}, porEmp: map[int64]int{}}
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
		ListenerConfigs:   []turn.ListenerConfig{{Listener: tcp, RelayAddressGenerator: gen, PermissionHandler: permiso}},
	})
	if err != nil {
		_ = udp.Close()
		_ = tcp.Close()
		return nil, err
	}
	v.turn = srv
	return v, nil
}

func (v *instancia) cerrar() {
	_ = v.turn.Close()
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

func claveCliente(protocolo string, a net.Addr) string {
	return strings.ToLower(protocolo) + "|" + a.String()
}

// autenticar: credencial vigente de una empresa con el teléfono encendido, firmada con una clave que
// sigue valiendo. Una asignación viva puede renovarse con su misma credencial hasta vidaViva después.
func (v *instancia) autenticar(usuario, realm string, src net.Addr) ([]byte, bool) {
	cred, ok := LeerUsuario(usuario)
	if !ok || realm != v.s.op.Realm {
		return nil, false
	}
	ahora := v.s.ahora()
	c := v.s.cfg.Load()
	if c == nil || c.apagado {
		return nil, false
	}
	if _, ok := c.empresas[cred.Empresa]; !ok {
		return nil, false
	}
	if ahora.After(cred.Vence) {
		v.mu.Lock()
		cl, vivo := v.clientes[claveCliente(src.Network(), src)]
		v.mu.Unlock()
		if !vivo || cl.usuario != usuario || ahora.After(cred.Vence.Add(vidaViva)) {
			return nil, false
		}
		return cl.clave, true
	}
	sec, ok := c.secretos[cred.Clave]
	if !ok || (sec.hasta != nil && ahora.After(*sec.hasta)) {
		return nil, false
	}
	return turn.GenerateAuthKey(usuario, realm, Contrasena(sec.valor, usuario)), true
}

// cupo: por persona, por empresa y en total.
func (v *instancia) cupo(usuario, _ string, _ net.Addr) bool {
	cred, ok := LeerUsuario(usuario)
	if !ok {
		return false
	}
	c := v.s.cfg.Load()
	if c == nil {
		return false
	}
	e, ok := c.empresas[cred.Empresa]
	if !ok {
		return false
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.n < c.maxTotal && v.porEmp[cred.Empresa] < e.limite && v.porUsr[[2]int64{cred.Empresa, cred.Usuario}] < c.maxUsr
}

func (v *instancia) creada(src, _ net.Addr, protocolo, usuario, realm string, relay net.Addr, _ int) {
	cred, ok := LeerUsuario(usuario)
	if !ok {
		return
	}
	clave, _ := v.autenticar(usuario, realm, src)
	v.mu.Lock()
	defer v.mu.Unlock()
	v.n++
	v.porEmp[cred.Empresa]++
	v.porUsr[[2]int64{cred.Empresa, cred.Usuario}]++
	k := claveCliente(protocolo, src)
	cl := v.clientes[k]
	if cl.n > 0 && cl.empresa != cred.Empresa {
		cl.conflicto = true
	}
	cl.empresa = cred.Empresa
	cl.usuario, cl.clave = usuario, clave
	cl.n++
	v.clientes[k] = cl
	if u, ok := relay.(*net.UDPAddr); ok {
		if c := v.conns[u.Port]; c != nil {
			c.empresa.Store(cred.Empresa)
		}
	}
}

func (v *instancia) borrada(src, _ net.Addr, protocolo, usuario, _ string) {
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
	k := claveCliente(protocolo, src)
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
	cl, ok := v.clientes[claveCliente(cli.Network(), cli)]
	v.mu.Unlock()
	if !ok || cl.conflicto {
		return false
	}
	permitido := v.s.ipPermitida(cl.empresa, peer)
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

// connRelevo deja pasar solo el audio con la Issabel de su empresa y su rango de puertos, leyendo la
// configuración vigente en cada paquete (un cambio en el panel se aplica al instante).
type connRelevo struct {
	net.PacketConn
	v      *instancia
	puerto int
	// empresa: la de la asignación (-1 mientras no se sepa).
	empresa atomic.Int64
	cerrado atomic.Bool
}

func (c *connRelevo) WriteTo(p []byte, addr net.Addr) (int, error) {
	if !c.v.s.destino(c.empresa.Load(), addr) {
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
		if c.v.s.destino(c.empresa.Load(), addr) {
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
