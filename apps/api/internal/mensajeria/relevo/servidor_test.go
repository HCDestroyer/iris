package relevo_test

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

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

type banco struct {
	t     *testing.T
	s     *relevo.Servidor
	ahora atomic.Pointer[time.Time]
	gen   int64
}

func nuevoBanco(t *testing.T) *banco {
	t.Helper()
	b := &banco{t: t}
	ahora := time.Now()
	b.ahora.Store(&ahora)
	b.s = relevo.Nuevo(relevo.Opciones{Escucha: relayIP, Puerto: 0, PuertoMin: 41000, PuertoMax: 41200, Realm: "iris",
		Ahora: func() time.Time { return *b.ahora.Load() }, PermitirLoopback: true,
		EsLocal:      func(ip netip.Addr) bool { return ip.String() == relayIP },
		EnRedInterna: func(ip netip.Addr) bool { return netip.MustParsePrefix("172.28.10.0/24").Contains(ip) }})
	t.Cleanup(b.s.Cerrar)
	return b
}

func (b *banco) config(mod ...func(*relevo.Config)) relevo.Estado {
	b.gen++
	c := relevo.Config{Generacion: b.gen, RelayIP: relayIP, Secretos: []relevo.Secreto{{ID: 1, Valor: secreto}}, MaxPorUsuario: 4, MaxTotal: 200,
		Empresas: []relevo.Empresa{{ID: empresa, Issabel: issabel, PuertoMin: minAudio, PuertoMax: maxAudio, Max: 10}}}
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
		"metadatos de la nube":                 func(e *relevo.Empresa) { e.Issabel = "169.254.169.254" },
	}
	for nombre, m := range empresaMala {
		e := b.config(func(c *relevo.Config) {
			mala := relevo.Empresa{ID: otraEmp, Issabel: "10.9.9.9", PuertoMin: minAudio, PuertoMax: maxAudio, Max: 5}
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
		Empresas: []relevo.Empresa{{ID: empresa, Issabel: issabel, PuertoMin: minAudio, PuertoMax: maxAudio, Max: 10}}})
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
