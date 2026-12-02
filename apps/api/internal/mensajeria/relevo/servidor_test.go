package relevo_test

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/pion/stun/v3"
	"github.com/pion/turn/v4"

	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria/relevo"
)

// El relevo de punta a punta, con paquetes UDP reales en loopback: el navegador (cliente TURN de pion),
// el relevo en 127.0.0.1 y la «Issabel» en 127.0.0.2. Cualquier otro destino (127.0.0.3, otro puerto
// de la Issabel, otra empresa) queda rechazado.

const (
	secreto  = "secreto-del-relevo-0123456789"
	empresa  = int64(7)
	otraEmp  = int64(8)
	relayIP  = "127.0.0.1"
	issabel  = "127.0.0.2"
	ajena    = "127.0.0.3"
	minAudio = 40000
	maxAudio = 40100
)

// personas con el teléfono en la empresa de prueba.
var personas = []int64{11, 12, 13, 21, 22, 23, 31}

type banco struct {
	t     *testing.T
	s     *relevo.Servidor
	ahora atomic.Pointer[time.Time]
	gen   int64
}

func nuevoBanco(t *testing.T) *banco {
	t.Helper()
	return nuevoBancoCon(t)
}

func nuevoBancoCon(t *testing.T, ajustes ...func(*relevo.Opciones)) *banco {
	t.Helper()
	b := &banco{t: t}
	ahora := time.Now()
	b.ahora.Store(&ahora)
	op := relevo.Opciones{Escucha: relayIP, Puerto: 0, PuertoMin: 41000, PuertoMax: 41200, Realm: "iris",
		Ahora: func() time.Time { return *b.ahora.Load() }, PermitirLoopback: true,
		EsLocal:      func(ip netip.Addr) bool { return ip.String() == relayIP },
		EnRedInterna: func(ip netip.Addr) bool { return netip.MustParsePrefix("172.28.10.0/24").Contains(ip) }}
	for _, a := range ajustes {
		a(&op)
	}
	b.s = relevo.Nuevo(op)
	t.Cleanup(b.s.Cerrar)
	return b
}

func (b *banco) config(mod ...func(*relevo.Config)) relevo.Estado {
	b.gen++
	c := relevo.Config{Generacion: b.gen, RelayIP: relayIP, Secretos: []relevo.Secreto{{ID: 1, Valor: secreto}}, MaxPorUsuario: 4, MaxTotal: 200,
		Empresas: []relevo.Empresa{{ID: empresa, Issabel: issabel, PuertoMin: minAudio, PuertoMax: maxAudio, Max: 10, Usuarios: personas}}}
	for _, m := range mod {
		m(&c)
	}
	return b.s.Aplicar(c)
}

func (b *banco) credencial(usuario, emp int64, clave int, sec string, vence time.Time) (string, string) {
	u := relevo.Usuario(vence, usuario, emp, clave)
	return u, relevo.Contrasena([]byte(sec), u)
}

// cliente es el navegador: abre una asignación con esa credencial.
func (b *banco) cliente(usuario, contrasena string) (*turn.Client, net.PacketConn, error) {
	b.t.Helper()
	e := b.s.Estado()
	conn, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		b.t.Fatal(err)
	}
	b.t.Cleanup(func() { _ = conn.Close() })
	dir := net.JoinHostPort(relayIP, itoa(e.Puerto))
	c, err := turn.NewClient(&turn.ClientConfig{STUNServerAddr: dir, TURNServerAddr: dir, Conn: conn, Username: usuario, Password: contrasena, Realm: "iris",
		RTO: 200 * time.Millisecond})
	if err != nil {
		b.t.Fatal(err)
	}
	b.t.Cleanup(c.Close)
	if err := c.Listen(); err != nil {
		b.t.Fatal(err)
	}
	r, err := c.Allocate()
	if err != nil {
		return c, nil, err
	}
	b.t.Cleanup(func() { _ = r.Close() })
	return c, r, nil
}

func itoa(n int) string { return strconv.Itoa(n) }

// destino es un socket UDP que cuenta lo que le llega.
func destino(t *testing.T, ip string, puerto int) (net.PacketConn, chan []byte) {
	t.Helper()
	c, err := net.ListenPacket("udp4", net.JoinHostPort(ip, itoa(puerto)))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close() })
	llega := make(chan []byte, 16)
	go func() {
		buf := make([]byte, 1500)
		for {
			n, _, err := c.ReadFrom(buf)
			if err != nil {
				return
			}
			llega <- append([]byte(nil), buf[:n]...)
		}
	}()
	return c, llega
}

func recibe(llega chan []byte, quiero string) bool {
	select {
	case p := <-llega:
		return string(p) == quiero
	case <-time.After(700 * time.Millisecond):
		return false
	}
}

func TestRelevoSoloHaciaLaIssabelYSuRango(t *testing.T) {
	b := nuevoBanco(t)
	if e := b.s.Estado(); e.Estado != relevo.EstadoSinConfigurar {
		t.Fatalf("sin configuración: %+v", e)
	}
	if e := b.config(); e.Estado != relevo.EstadoEscuchando || e.Empresas != 1 {
		t.Fatalf("configurado: %+v", e)
	}
	u, p := b.credencial(11, empresa, 1, secreto, time.Now().Add(10*time.Minute))
	_, relay, err := b.cliente(u, p)
	if err != nil {
		t.Fatal(err)
	}
	if ra := relay.LocalAddr().(*net.UDPAddr); ra.IP.String() != relayIP || ra.Port < 41000 || ra.Port > 41200 {
		t.Fatalf("dirección del relevo: %v", ra)
	}
	_, deIssabel := destino(t, issabel, minAudio+5)
	if _, err := relay.WriteTo([]byte("audio"), &net.UDPAddr{IP: net.ParseIP(issabel), Port: minAudio + 5}); err != nil {
		t.Fatal(err)
	}
	if !recibe(deIssabel, "audio") {
		t.Fatal("el audio no llegó a la Issabel")
	}

	// Otra IP (la red interna): la Permission se rechaza y nada sale.
	_, deAjena := destino(t, ajena, minAudio+5)
	if _, err := relay.WriteTo([]byte("escaneo"), &net.UDPAddr{IP: net.ParseIP(ajena), Port: minAudio + 5}); err == nil {
		// pion puede encolar el envío: lo que cuenta es que no llegue.
		t.Log("WriteTo a una IP ajena no devolvió error")
	}
	if recibe(deAjena, "escaneo") {
		t.Fatal("el relevo dejó pasar audio a una IP que no es la Issabel")
	}

	// La Issabel, pero fuera del rango de audio (p. ej. su SSH o su SIP): nada sale.
	_, deSIP := destino(t, issabel, maxAudio+1)
	_, _ = relay.WriteTo([]byte("sip"), &net.UDPAddr{IP: net.ParseIP(issabel), Port: maxAudio + 1})
	if recibe(deSIP, "sip") {
		t.Fatal("el relevo dejó pasar a un puerto de la Issabel fuera del rango de audio")
	}
	if b.s.Estado().Bloqueados == 0 {
		t.Fatal("los bloqueos no se cuentan")
	}

	// El audio de vuelta llega al navegador.
	conn, _ := destino(t, issabel, minAudio+6)
	if _, err := relay.WriteTo([]byte("hola"), &net.UDPAddr{IP: net.ParseIP(issabel), Port: minAudio + 6}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(100 * time.Millisecond)
	if _, err := conn.WriteTo([]byte("respuesta"), relay.LocalAddr()); err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, 100)
	_ = relay.SetReadDeadline(time.Now().Add(2 * time.Second))
	n, de, err := relay.ReadFrom(buf)
	if err != nil || string(buf[:n]) != "respuesta" || de.(*net.UDPAddr).IP.String() != issabel {
		t.Fatalf("de vuelta: %q %v %v", buf[:n], de, err)
	}

	// En caliente: la empresa cambia de Issabel (127.0.0.3) y el audio a la vieja deja de salir sin reiniciar.
	b.config(func(c *relevo.Config) { c.Empresas[0].Issabel = ajena })
	if e := b.s.Estado(); e.Estado != relevo.EstadoEscuchando || e.Asignaciones != 1 {
		t.Fatalf("el cambio de Issabel no debe cortar las asignaciones: %+v", e)
	}
	_, _ = relay.WriteTo([]byte("tarde"), &net.UDPAddr{IP: net.ParseIP(issabel), Port: minAudio + 5})
	if recibe(deIssabel, "tarde") {
		t.Fatal("después del cambio, el audio siguió saliendo a la Issabel vieja")
	}
}

func TestRelevoCredenciales(t *testing.T) {
	b := nuevoBanco(t)
	b.config()
	ahora := time.Now()
	casos := []struct {
		nombre string
		u, p   string
	}{
		{"vencida", "", ""},
		{"otra empresa sin teléfono", "", ""},
		{"clave desconocida", "", ""},
		{"contraseña de otro secreto", "", ""},
		{"usuario que no es de Iris", "1999999999:alguien", relevo.Contrasena([]byte(secreto), "1999999999:alguien")},
	}
	casos[0].u, casos[0].p = b.credencial(11, empresa, 1, secreto, ahora.Add(-time.Second))
	casos[1].u, casos[1].p = b.credencial(11, otraEmp, 1, secreto, ahora.Add(10*time.Minute))
	casos[2].u, casos[2].p = b.credencial(11, empresa, 9, secreto, ahora.Add(10*time.Minute))
	casos[3].u, casos[3].p = b.credencial(11, empresa, 1, "otro-secreto-0123456789", ahora.Add(10*time.Minute))
	for _, c := range casos {
		if _, _, err := b.cliente(c.u, c.p); err == nil {
			t.Fatalf("%s: abrió una asignación", c.nombre)
		}
	}
	// Rotación: la anterior vale hasta su fecha; después, no.
	hasta := ahora.Add(20 * time.Minute)
	b.config(func(c *relevo.Config) {
		c.Secretos = []relevo.Secreto{{ID: 2, Valor: "secreto-nuevo-0123456789"}, {ID: 1, Valor: secreto, Hasta: &hasta}}
	})
	u, p := b.credencial(12, empresa, 1, secreto, ahora.Add(10*time.Minute))
	if _, _, err := b.cliente(u, p); err != nil {
		t.Fatalf("la clave anterior aún vale: %v", err)
	}
	u, p = b.credencial(12, empresa, 2, "secreto-nuevo-0123456789", ahora.Add(10*time.Minute))
	if _, _, err := b.cliente(u, p); err != nil {
		t.Fatalf("la clave nueva: %v", err)
	}
	despues := ahora.Add(21 * time.Minute)
	b.ahora.Store(&despues)
	u, p = b.credencial(13, empresa, 1, secreto, despues.Add(10*time.Minute))
	if _, _, err := b.cliente(u, p); err == nil {
		t.Fatal("la clave anterior venció y aún abre")
	}
}

func TestRelevoLimites(t *testing.T) {
	b := nuevoBanco(t)
	b.config(func(c *relevo.Config) {
		c.MaxPorUsuario = 2
		c.Empresas[0].Max = 3
	})
	vence := time.Now().Add(10 * time.Minute)
	abrir := func(usuario int64) error {
		u, p := b.credencial(usuario, empresa, 1, secreto, vence)
		_, _, err := b.cliente(u, p)
		return err
	}
	for i := 0; i < 2; i++ {
		if err := abrir(21); err != nil {
			t.Fatal(err)
		}
	}
	if err := abrir(21); err == nil {
		t.Fatal("la persona pasó su límite de asignaciones")
	}
	if err := abrir(22); err != nil {
		t.Fatal(err)
	}
	if err := abrir(23); err == nil {
		t.Fatal("la empresa pasó su límite de asignaciones")
	}
	if e := b.s.Estado(); e.Asignaciones != 3 {
		t.Fatalf("asignaciones: %+v", e)
	}
}

func TestRelevoConfiguracionInsegura(t *testing.T) {
	b := nuevoBanco(t)
	malas := map[string]func(*relevo.Config){
		"secreto corto":         func(c *relevo.Config) { c.Secretos[0].Valor = "corto" },
		"IP de relevo inválida": func(c *relevo.Config) { c.RelayIP = "0.0.0.0" },
	}
	for nombre, m := range malas {
		if e := b.config(m); e.Estado != relevo.EstadoError || e.Motivo != relevo.ErrorConfigInvalida {
			t.Fatalf("%s: %+v", nombre, e)
		}
	}
	// Lo de una empresa que no se permite la deja a ella sin relevo; las demás siguen.
	empresaMala := map[string]func(*relevo.Empresa){
		"la Issabel es el propio servidor":     func(e *relevo.Empresa) { e.Issabel = relayIP },
		"la Issabel en la red de contenedores": func(e *relevo.Empresa) { e.Issabel = "172.28.10.5" },
		"rango con puertos privilegiados":      func(e *relevo.Empresa) { e.PuertoMin = 22 },
		"rango con RADIUS y SIP":               func(e *relevo.Empresa) { e.PuertoMin, e.PuertoMax = 1812, 5061 },
		"rango demasiado grande":               func(e *relevo.Empresa) { e.PuertoMin, e.PuertoMax = 10000, 40000 },
		"difusión dirigida":                    func(e *relevo.Empresa) { e.Issabel = "10.20.0.255" },
		"metadatos de la nube":                 func(e *relevo.Empresa) { e.Issabel = "169.254.169.254" },
	}
	for nombre, m := range empresaMala {
		e := b.config(func(c *relevo.Config) {
			mala := relevo.Empresa{ID: otraEmp, Issabel: "10.9.9.9", PuertoMin: minAudio, PuertoMax: maxAudio, Max: 5, Usuarios: personas}
			m(&mala)
			c.Empresas = append(c.Empresas, mala)
		})
		if e.Estado != relevo.EstadoEscuchando || e.Empresas != 1 || len(e.Rechazadas) != 1 || e.Rechazadas[0] != otraEmp {
			t.Fatalf("%s: %+v", nombre, e)
		}
	}
	for _, ip := range []string{"169.254.169.254", "127.0.0.1", "224.0.0.1", "0.0.0.0", "255.255.255.255", "fe80::1"} {
		if relevo.IPAudioValida(netip.MustParseAddr(ip)) {
			t.Fatalf("%s no debe ser una IP de audio", ip)
		}
	}
	if !relevo.IPAudioValida(netip.MustParseAddr("10.20.0.5")) {
		t.Fatal("una IP privada (VPN) sí es una IP de audio")
	}
	// Una IP de relevo que no es del servidor no escucha (y lo dice).
	if e := b.config(func(c *relevo.Config) { c.RelayIP = "10.99.0.1" }); e.Estado != relevo.EstadoError || e.Motivo != relevo.ErrorRelayNoLocal {
		t.Fatalf("relay ajena: %+v", e)
	}
	// Apagado (IRIS_TELEFONO=false): no escucha.
	if e := b.config(func(c *relevo.Config) { c.Apagado = true }); e.Estado != relevo.EstadoApagado {
		t.Fatalf("apagado: %+v", e)
	}
	// Sin empresas con el teléfono encendido: no escucha.
	if e := b.config(func(c *relevo.Config) { c.Empresas = nil }); e.Estado != relevo.EstadoSinConfigurar {
		t.Fatalf("sin empresas: %+v", e)
	}
	// Una generación vieja (otra réplica con una lectura atrasada) se ignora.
	b.config()
	viejo := b.gen - 1
	if e := b.s.Aplicar(relevo.Config{Generacion: viejo, Apagado: true}); e.Estado != relevo.EstadoEscuchando || e.Generacion != b.gen {
		t.Fatalf("generación vieja: %+v", e)
	}
}

func TestRelevoSocketDeControl(t *testing.T) {
	b := nuevoBanco(t)
	socket := filepath.Join(t.TempDir(), "relevo.sock")
	ctx, cancelar := context.WithCancel(context.Background())
	listo := make(chan error, 1)
	go func() { listo <- b.s.Escuchar(ctx, socket) }()
	defer func() {
		cancelar()
		if err := <-listo; err != nil && !errors.Is(err, context.Canceled) {
			t.Error(err)
		}
	}()
	var e relevo.Estado
	var err error
	for i := 0; i < 50; i++ {
		if e, err = relevo.Consultar(ctx, socket); err == nil {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if err != nil || e.Estado != relevo.EstadoSinConfigurar {
		t.Fatalf("consultar: %+v %v", e, err)
	}
	e, err = relevo.Enviar(ctx, socket, relevo.Config{Generacion: 5, RelayIP: relayIP, Secretos: []relevo.Secreto{{ID: 1, Valor: secreto}},
		Empresas: []relevo.Empresa{{ID: empresa, Issabel: issabel, PuertoMin: minAudio, PuertoMax: maxAudio, Max: 10, Usuarios: personas}}})
	if err != nil || e.Estado != relevo.EstadoEscuchando || e.Generacion != 5 {
		t.Fatalf("enviar: %+v %v", e, err)
	}
	if strings.Contains(fmtEstado(e), secreto) {
		t.Fatal("el estado trae el secreto")
	}
}

func fmtEstado(e relevo.Estado) string {
	return e.Estado + e.Motivo
}

func TestUsuarioTURN(t *testing.T) {
	v := time.Unix(1767225600, 0)
	u := relevo.Usuario(v, 12, 3, 5)
	if u != "1767225600:iris-u12-e3-k5" {
		t.Fatal(u)
	}
	c, ok := relevo.LeerUsuario(u)
	if !ok || c.Usuario != 12 || c.Empresa != 3 || c.Clave != 5 || !c.Vence.Equal(v) {
		t.Fatalf("%+v", c)
	}
	for _, malo := range []string{"1767225600:iris-12", "1767225600:iris-u012-e3-k5", "1767225600:iris-u12-e3-k5-x", "-1:iris-u1-e1-k1", "x:iris-u1-e1-k1", "1767225600:iris-u-e3-k5"} {
		if _, ok := relevo.LeerUsuario(malo); ok {
			t.Fatalf("aceptó %q", malo)
		}
	}
}

// GO-2026-6163: un Send indication con DATA y un XOR-PEER-ADDRESS de largo 0 al final del mensaje
// tumbaba el relevo (panic en una goroutine de pion sin recover; por TCP el mensaje llega en un buffer
// justo). Con pion/stun ≥ v3.1.5 se descarta y el relevo sigue vivo para todas las empresas.
func TestRelevoSendIndicationMalformada(t *testing.T) {
	b := nuevoBanco(t)
	b.config()
	m := stun.New()
	m.Type = stun.NewType(stun.MethodSend, stun.ClassIndication)
	m.TransactionID = stun.NewTransactionID()
	m.WriteHeader()
	// 48 bytes justos (20 de cabecera, DATA de 20 y el atributo vacío al final): el buffer que arma pion
	// queda sin capacidad de sobra y leer la familia de la dirección se sale del buffer.
	m.Add(stun.AttrData, []byte("audio-de-20-bytes-xx"))
	m.Add(stun.AttrXORPeerAddress, []byte{})
	m.WriteLength()
	if len(m.Raw) != 48 {
		t.Fatalf("el mensaje mide %d", len(m.Raw))
	}

	// Por TCP, con una asignación viva en esa conexión.
	u, p := b.credencial(12, empresa, 1, secreto, time.Now().Add(10*time.Minute))
	tcp, err := net.Dial("tcp", net.JoinHostPort(relayIP, itoa(b.s.Estado().Puerto)))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = tcp.Close() })
	dir := tcp.RemoteAddr().String()
	c, err := turn.NewClient(&turn.ClientConfig{STUNServerAddr: dir, TURNServerAddr: dir, Conn: turn.NewSTUNConn(tcp), Username: u, Password: p, Realm: "iris"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(c.Close)
	if err := c.Listen(); err != nil {
		t.Fatal(err)
	}
	relayTCP, err := c.Allocate()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = relayTCP.Close() })
	for i := 0; i < 3; i++ {
		if _, err := tcp.Write(m.Raw); err != nil {
			t.Fatal(err)
		}
	}
	// Y por UDP.
	u, p = b.credencial(11, empresa, 1, secreto, time.Now().Add(10*time.Minute))
	conn, relay, _, err := abrirUDP(b, u, p)
	if err != nil {
		t.Fatal(err)
	}
	servidor := &net.UDPAddr{IP: net.ParseIP(relayIP), Port: b.s.Estado().Puerto}
	for i := 0; i < 3; i++ {
		if _, err := conn.WriteTo(m.Raw, servidor); err != nil {
			t.Fatal(err)
		}
	}
	time.Sleep(300 * time.Millisecond)
	if e := b.s.Estado(); e.Estado != relevo.EstadoEscuchando || e.Asignaciones != 2 {
		t.Fatalf("el relevo no siguió vivo: %+v", e)
	}
	// Y sigue relevando.
	_, llega := destino(t, issabel, minAudio+1)
	if _, err := relay.WriteTo([]byte("sigue"), &net.UDPAddr{IP: net.ParseIP(issabel), Port: minAudio + 1}); err != nil {
		t.Fatal(err)
	}
	if !recibe(llega, "sigue") {
		t.Fatal("el relevo dejó de pasar audio")
	}
}

// abrirUDP abre una asignación sin t.Fatal (sirve desde varias goroutines).
func abrirUDP(b *banco, usuario, contrasena string) (net.PacketConn, net.PacketConn, *turn.Client, error) {
	conn, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		return nil, nil, nil, err
	}
	b.t.Cleanup(func() { _ = conn.Close() })
	dir := net.JoinHostPort(relayIP, itoa(b.s.Estado().Puerto))
	c, err := turn.NewClient(&turn.ClientConfig{STUNServerAddr: dir, TURNServerAddr: dir, Conn: conn, Username: usuario, Password: contrasena, Realm: "iris",
		RTO: 200 * time.Millisecond})
	if err != nil {
		return nil, nil, nil, err
	}
	b.t.Cleanup(c.Close)
	if err := c.Listen(); err != nil {
		return nil, nil, nil, err
	}
	r, err := c.Allocate()
	if err != nil {
		return conn, nil, c, err
	}
	b.t.Cleanup(func() { _ = r.Close() })
	return conn, r, c, nil
}

// Por TCP (el navegador detrás de un firewall que solo deja TCP): asignación, permiso y audio, con las
// mismas reglas que por UDP.
func TestRelevoPorTCP(t *testing.T) {
	b := nuevoBanco(t)
	b.config()
	u, p := b.credencial(12, empresa, 1, secreto, time.Now().Add(10*time.Minute))
	tcp, err := net.Dial("tcp", net.JoinHostPort(relayIP, itoa(b.s.Estado().Puerto)))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = tcp.Close() })
	dir := tcp.RemoteAddr().String()
	c, err := turn.NewClient(&turn.ClientConfig{STUNServerAddr: dir, TURNServerAddr: dir, Conn: turn.NewSTUNConn(tcp), Username: u, Password: p, Realm: "iris"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(c.Close)
	if err := c.Listen(); err != nil {
		t.Fatal(err)
	}
	relay, err := c.Allocate()
	if err != nil {
		t.Fatalf("asignación por TCP: %v", err)
	}
	t.Cleanup(func() { _ = relay.Close() })
	_, llega := destino(t, issabel, minAudio+2)
	if _, err := relay.WriteTo([]byte("tcp"), &net.UDPAddr{IP: net.ParseIP(issabel), Port: minAudio + 2}); err != nil {
		t.Fatal(err)
	}
	if !recibe(llega, "tcp") {
		t.Fatal("por TCP el audio no llegó a la Issabel")
	}
	_, ajenaLlega := destino(t, ajena, minAudio+2)
	_, _ = relay.WriteTo([]byte("tcp-ajena"), &net.UDPAddr{IP: net.ParseIP(ajena), Port: minAudio + 2})
	if recibe(ajenaLlega, "tcp-ajena") {
		t.Fatal("por TCP el relevo dejó pasar audio a otra IP")
	}
}

// abrirTCP abre una asignación por TCP (sin t.Fatal).
func abrirTCP(b *banco, usuario, contrasena string) (net.Conn, net.PacketConn, error) {
	return abrirTCPDesde(b, "", usuario, contrasena)
}

// abrirTCPDesde: lo mismo desde una IP de origen (127.0.0.x).
func abrirTCPDesde(b *banco, origen, usuario, contrasena string) (net.Conn, net.PacketConn, error) {
	d := net.Dialer{}
	if origen != "" {
		d.LocalAddr = &net.TCPAddr{IP: net.ParseIP(origen)}
	}
	tcp, err := d.Dial("tcp", net.JoinHostPort(relayIP, itoa(b.s.Estado().Puerto)))
	if err != nil {
		return nil, nil, err
	}
	b.t.Cleanup(func() { _ = tcp.Close() })
	dir := tcp.RemoteAddr().String()
	c, err := turn.NewClient(&turn.ClientConfig{STUNServerAddr: dir, TURNServerAddr: dir, Conn: turn.NewSTUNConn(tcp), Username: usuario, Password: contrasena,
		Realm: "iris"})
	if err != nil {
		return nil, nil, err
	}
	b.t.Cleanup(c.Close)
	if err := c.Listen(); err != nil {
		return nil, nil, err
	}
	r, err := c.Allocate()
	if err != nil {
		return tcp, nil, err
	}
	b.t.Cleanup(func() { _ = r.Close() })
	return tcp, r, nil
}

func esperarConexionesTCP(t *testing.T, b *banco, n int, plazo time.Duration) {
	t.Helper()
	hasta := time.Now().Add(plazo)
	for time.Now().Before(hasta) {
		if b.s.ConexionesTCP() == n {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatalf("conexiones TCP abiertas: %d, esperaba %d", b.s.ConexionesTCP(), n)
}

// TCP abierto a internet: por IP solo cuentan las conexiones sin asignación (tope 32), así que alguien
// sin credenciales detrás del mismo NAT no deja sin teléfono a quien ya habla; las ociosas se cierran al
// vencer el plazo y entonces entra otro de la misma IP.
func TestRelevoTCPLimites(t *testing.T) {
	b := nuevoBancoCon(t, func(o *relevo.Opciones) { o.PlazoTCP = time.Second })
	b.config()
	vence := time.Now().Add(10 * time.Minute)
	u, p := b.credencial(21, empresa, 1, secreto, vence)
	_, legitimo, err := abrirTCP(b, u, p)
	if err != nil {
		t.Fatal(err)
	}
	dir := net.JoinHostPort(relayIP, itoa(b.s.Estado().Puerto))
	var ociosas []net.Conn
	for i := 0; i < 40; i++ {
		c, err := net.Dial("tcp", dir)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = c.Close() })
		ociosas = append(ociosas, c)
	}
	cerrada := func(c net.Conn, plazo time.Duration) bool {
		_ = c.SetReadDeadline(time.Now().Add(plazo))
		_, err := c.Read(make([]byte, 1))
		var ne net.Error
		return err != nil && (!errors.As(err, &ne) || !ne.Timeout())
	}
	// Pasado el tope de 32 sin asignación desde la misma IP, las demás se cierran al aceptarlas.
	if !cerrada(ociosas[39], 500*time.Millisecond) {
		t.Fatal("la conexión 41 de la misma IP no se cerró")
	}
	// Quien ya tenía asignación desde esa IP sigue hablando.
	_, llega := destino(t, issabel, minAudio+7)
	if _, err := legitimo.WriteTo([]byte("sigo"), &net.UDPAddr{IP: net.ParseIP(issabel), Port: minAudio + 7}); err != nil {
		t.Fatal(err)
	}
	if !recibe(llega, "sigo") {
		t.Fatal("el cliente con asignación dejó de pasar audio")
	}
	// Vencido el plazo, las ociosas se cierran y entra otro de la misma IP.
	esperarConexionesTCP(t, b, 1, 4*time.Second)
	u, p = b.credencial(22, empresa, 1, secreto, vence)
	if _, _, err := abrirTCP(b, u, p); err != nil {
		t.Fatalf("otro de la misma IP no entró tras vencer las ociosas: %v", err)
	}
}

// Una conexión TCP cuya asignación se borra vuelve a tener el plazo: no queda abierta para siempre.
func TestRelevoTCPAsignacionBorrada(t *testing.T) {
	b := nuevoBancoCon(t, func(o *relevo.Opciones) { o.PlazoTCP = 500 * time.Millisecond })
	b.config()
	u, p := b.credencial(23, empresa, 1, secreto, time.Now().Add(10*time.Minute))
	_, relay, err := abrirTCP(b, u, p)
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(800 * time.Millisecond)
	if b.s.ConexionesTCP() != 1 {
		t.Fatal("con asignación, la conexión no debe cerrarse por el plazo")
	}
	// Borrar la asignación (Refresh con vida 0).
	_ = relay.Close()
	esperarConexionesTCP(t, b, 0, 4*time.Second)
}

// Renovar con una credencial vencida: solo mientras su clave siga vigente y la persona habilitada; a
// quien le quitan el teléfono se le corta el relevo.
func TestRelevoRenovacionYPersonasQuitadas(t *testing.T) {
	b := nuevoBanco(t)
	b.config()
	ahora := *b.ahora.Load()
	u, p := b.credencial(13, empresa, 1, secreto, ahora.Add(time.Minute))
	conn, relay, _, err := abrirUDP(b, u, p)
	if err != nil {
		t.Fatal(err)
	}
	src := conn.LocalAddr()
	vencida := ahora.Add(2 * time.Minute)
	b.ahora.Store(&vencida)
	if !b.s.AutenticarParaPrueba(u, src) {
		t.Fatal("una asignación viva no se pudo renovar con su credencial vencida")
	}
	// Rotan el secreto: la anterior vale 20 min; pasada la gracia, ya no renueva.
	hasta := vencida.Add(20 * time.Minute)
	b.config(func(c *relevo.Config) {
		c.Secretos = []relevo.Secreto{{ID: 2, Valor: "secreto-nuevo-0123456789"}, {ID: 1, Valor: secreto, Hasta: &hasta}}
	})
	if !b.s.AutenticarParaPrueba(u, src) {
		t.Fatal("dentro de la gracia la clave anterior aún renueva")
	}
	despues := hasta.Add(time.Second)
	b.ahora.Store(&despues)
	if b.s.AutenticarParaPrueba(u, src) {
		t.Fatal("pasada la gracia, la clave anterior todavía renueva")
	}
	b.ahora.Store(&ahora)
	b.config()
	// Le quitan el teléfono a la persona 13: su audio deja de pasar y su relevo se cierra.
	_, llega := destino(t, issabel, minAudio+3)
	b.config(func(c *relevo.Config) { c.Empresas[0].Usuarios = []int64{11, 12} })
	_, _ = relay.WriteTo([]byte("quitada"), &net.UDPAddr{IP: net.ParseIP(issabel), Port: minAudio + 3})
	if recibe(llega, "quitada") {
		t.Fatal("a una persona quitada le siguió pasando el audio")
	}
	if b.s.AutenticarParaPrueba(u, src) {
		t.Fatal("una persona quitada renueva su asignación")
	}
	if n := b.s.RelevosAbiertos(); n != 0 {
		t.Fatalf("su relevo sigue abierto (%d)", n)
	}
	// Quien no está entre las personas de la empresa no abre nada.
	u, p = b.credencial(99, empresa, 1, secreto, ahora.Add(10*time.Minute))
	if _, _, _, err := abrirUDP(b, u, p); err == nil {
		t.Fatal("una persona sin teléfono abrió una asignación")
	}
}

// El cupo y la cuenta van bajo el mismo candado: con muchas peticiones a la vez nadie pasa su límite.
func TestRelevoLimitesConcurrentes(t *testing.T) {
	b := nuevoBanco(t)
	b.config(func(c *relevo.Config) { c.MaxPorUsuario = 2 })
	u, p := b.credencial(31, empresa, 1, secreto, time.Now().Add(10*time.Minute))
	var ok atomic.Int32
	var wg sync.WaitGroup
	for i := 0; i < 10; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, _, _, err := abrirUDP(b, u, p); err == nil {
				ok.Add(1)
			}
		}()
	}
	wg.Wait()
	if ok.Load() != 2 {
		t.Fatalf("abrieron %d asignaciones con un límite de 2", ok.Load())
	}
}

func TestRelevoSinDifusion(t *testing.T) {
	b := nuevoBanco(t)
	b.config()
	u, p := b.credencial(11, empresa, 1, secreto, time.Now().Add(10*time.Minute))
	if _, _, _, err := abrirUDP(b, u, p); err != nil {
		t.Fatal(err)
	}
	if n, todos := b.s.RelevosSinDifusion(); n != 1 || !todos {
		t.Fatalf("relevos con SO_BROADCAST: %d %v", n, todos)
	}
	for _, ip := range []string{"10.20.0.255", "10.20.0.0", "192.168.1.255"} {
		if relevo.IPAudioValida(netip.MustParseAddr(ip)) {
			t.Fatalf("%s no debe ser una IP de audio (difusión o red)", ip)
		}
	}
}

// Una asignación UDP desde la misma ip:puerto que una conexión TCP no le quita el plazo a la TCP.
func TestRelevoAsignacionUDPNoTocaTCP(t *testing.T) {
	b := nuevoBancoCon(t, func(o *relevo.Opciones) { o.PlazoTCP = 500 * time.Millisecond })
	b.config()
	tcp, err := net.Dial("tcp", net.JoinHostPort(relayIP, itoa(b.s.Estado().Puerto)))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = tcp.Close() })
	local := tcp.LocalAddr().(*net.TCPAddr)
	conn, err := net.ListenPacket("udp4", net.JoinHostPort(relayIP, itoa(local.Port)))
	if err != nil {
		t.Skipf("el puerto UDP %d no está libre: %v", local.Port, err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	dir := net.JoinHostPort(relayIP, itoa(b.s.Estado().Puerto))
	u, p := b.credencial(11, empresa, 1, secreto, time.Now().Add(10*time.Minute))
	c, err := turn.NewClient(&turn.ClientConfig{STUNServerAddr: dir, TURNServerAddr: dir, Conn: conn, Username: u, Password: p, Realm: "iris", RTO: 200 * time.Millisecond})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(c.Close)
	if err := c.Listen(); err != nil {
		t.Fatal(err)
	}
	relay, err := c.Allocate()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = relay.Close() })
	// La conexión TCP (sin asignación) se cierra al vencer su plazo.
	_ = tcp.SetReadDeadline(time.Now().Add(3 * time.Second))
	_, err = tcp.Read(make([]byte, 1))
	var ne net.Error
	if err == nil || (errors.As(err, &ne) && ne.Timeout()) {
		t.Fatalf("la conexión TCP siguió abierta tras la asignación UDP de la misma ip:puerto: %v", err)
	}
}

// rafagaTCP abre, desde cada IP de origen, porIP conexiones TCP ociosas que se renuevan en cuanto las
// cierran (expulsión, rechazo o plazo), con pausa entre una y la siguiente, hasta el final de la prueba.
func rafagaTCP(t *testing.T, b *banco, origenes []net.IP, porIP int, pausa time.Duration) {
	t.Helper()
	dir := net.JoinHostPort(relayIP, itoa(b.s.Estado().Puerto))
	ctx, cancelar := context.WithCancel(context.Background())
	var wg sync.WaitGroup
	t.Cleanup(func() {
		cancelar()
		wg.Wait()
	})
	for _, ip := range origenes {
		origen := &net.TCPAddr{IP: ip}
		for j := 0; j < porIP; j++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				d := net.Dialer{LocalAddr: origen}
				for ctx.Err() == nil {
					c, err := d.DialContext(ctx, "tcp", dir)
					if err != nil {
						time.Sleep(2 * time.Millisecond)
						continue
					}
					go func() {
						<-ctx.Done()
						_ = c.Close()
					}()
					_, _ = c.Read(make([]byte, 1))
					_ = c.Close()
					if pausa > 0 {
						time.Sleep(pausa)
					}
				}
			}()
		}
	}
}

// legitimosEnRafaga: desde cada origen, un cliente abre su asignación por TCP (reintentando como el
// navegador) y pasa audio a la Issabel.
func legitimosEnRafaga(t *testing.T, b *banco, origenes []string, puerto int) {
	t.Helper()
	vence := time.Now().Add(10 * time.Minute)
	for k, origen := range origenes {
		u, p := b.credencial(int64(21+k), empresa, 1, secreto, vence)
		var relay net.PacketConn
		var err error
		for intento := 0; intento < 5 && relay == nil; intento++ {
			if intento > 0 {
				time.Sleep(300 * time.Millisecond)
			}
			_, relay, err = abrirTCPDesde(b, origen, u, p)
		}
		if relay == nil {
			t.Fatalf("desde %s no se pudo abrir la asignación en plena ráfaga: %v", origen, err)
		}
		_, llega := destino(t, issabel, puerto+k)
		if _, err := relay.WriteTo([]byte("hola"), &net.UDPAddr{IP: net.ParseIP(issabel), Port: puerto + k}); err != nil {
			t.Fatal(err)
		}
		if !recibe(llega, "hola") {
			t.Fatalf("desde %s el audio no llegó en plena ráfaga", origen)
		}
	}
}

func ipsDeRafaga(desde net.IP, n int) []net.IP {
	base := desde.To4()
	out := make([]net.IP, n)
	for i := range out {
		v := int(base[2])<<8 | int(base[3]) + i
		out[i] = net.IPv4(base[0], base[1], byte(v>>8), byte(v))
	}
	return out
}

// Una ráfaga desde varias IPs (36 × 40: más que 32 por IP y que las 1024 sin asignación en total), que se
// renueva sin parar, no deja fuera a los clientes de otras IPs: las conexiones de la ráfaga envejecen más
// allá de la edad mínima y el cliente nuevo expulsa a la más antigua de las IPs con más ociosas.
// Riesgo aceptado (runbook §9.5): desde una IP de la ráfaga (el mismo NAT) el TCP nuevo puede quedar
// negado; quien ya tenía asignación sigue (TestRelevoTCPLimites) y el UDP no se ve afectado.
func TestRelevoTCPRafagaDeVariasIPs(t *testing.T) {
	b := nuevoBanco(t) // edad mínima de fábrica (250 ms)
	b.config()
	rafagaTCP(t, b, ipsDeRafaga(net.IPv4(127, 0, 2, 0), 36), 40, 5*time.Millisecond)
	time.Sleep(1500 * time.Millisecond)
	legitimosEnRafaga(t, b, []string{"127.0.0.60", "127.0.0.61"}, minAudio+20)
}

// La ráfaga de la quinta revisión: 8 IPs × 32 conexiones que se renuevan al instante (todas con menos de
// la edad mínima). Ya no llena el tope global (1024), así que el cliente de otra IP entra sin expulsar.
func TestRelevoTCPRafagaJovenDeOchoIPs(t *testing.T) {
	b := nuevoBanco(t)
	b.config()
	rafagaTCP(t, b, ipsDeRafaga(net.IPv4(127, 0, 3, 0), 8), 32, 0)
	time.Sleep(1500 * time.Millisecond)
	legitimosEnRafaga(t, b, []string{"127.0.0.62"}, minAudio+30)
}

// Una ráfaga con una conexión por cada una de 1024 IPs (el tope global sin asignación), que se renueva en
// cuanto la cierran: la expulsión global respeta la edad mínima y toma la más antigua entre las IPs
// empatadas, así que un cliente legítimo desde otra IP entra, abre su asignación y pasa audio.
func TestRelevoTCPUnaPorIPEnMuchasIPs(t *testing.T) {
	b := nuevoBanco(t)
	b.config()
	rafagaTCP(t, b, ipsDeRafaga(net.IPv4(127, 0, 4, 0), 1024), 1, 0)
	time.Sleep(1500 * time.Millisecond)
	legitimosEnRafaga(t, b, []string{"127.0.0.60", "127.0.0.61"}, minAudio+40)
}

// Un marco STUN que declara 65 000 bytes y no se termina (quien quiere que pion lo junte en memoria,
// conexión por conexión) cierra la conexión en cuanto llega su cabecera; uno normal sigue funcionando.
func TestRelevoTCPMarcoGrandeCierra(t *testing.T) {
	b := nuevoBanco(t)
	b.config()
	tcp, err := net.Dial("tcp", net.JoinHostPort(relayIP, itoa(b.s.Estado().Puerto)))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = tcp.Close() })
	cab := []byte{0x00, 0x01, 0xfd, 0xe8, 0x21, 0x12, 0xa4, 0x42, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12}
	if _, err := tcp.Write(append(cab, make([]byte, 1000)...)); err != nil {
		t.Fatal(err)
	}
	_ = tcp.SetReadDeadline(time.Now().Add(3 * time.Second))
	_, err = tcp.Read(make([]byte, 1))
	var ne net.Error
	if err == nil || (errors.As(err, &ne) && ne.Timeout()) {
		t.Fatalf("la conexión siguió abierta con un marco de 65 000 bytes: %v", err)
	}
	// Un cliente normal por TCP abre su asignación y pasa audio.
	legitimosEnRafaga(t, b, []string{"127.0.0.63"}, minAudio+50)
}

// Regresión de la revisión de 3758674c: un ChannelData con la cookie en [4:8] para desincronizar el
// filtro de pion, una cabecera STUN de 65 000 bytes y 64 KB de cabeceras vacías. La conexión se cierra.
func TestRelevoTCPMarcoAmbiguoCierra(t *testing.T) {
	b := nuevoBanco(t)
	b.config()
	tcp, err := net.Dial("tcp", net.JoinHostPort(relayIP, itoa(b.s.Estado().Puerto)))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = tcp.Close() })
	go func() {
		_, _ = tcp.Write(relevo.AtaqueDesincronizar()) // puede fallar a medias: el relevo ya cerró
	}()
	_ = tcp.SetReadDeadline(time.Now().Add(3 * time.Second))
	_, err = tcp.Read(make([]byte, 1))
	var ne net.Error
	if err == nil || (errors.As(err, &ne) && ne.Timeout()) {
		t.Fatalf("la conexión siguió abierta con el marco ambiguo: %v", err)
	}
	legitimosEnRafaga(t, b, []string{"127.0.0.64"}, minAudio+60)
}
