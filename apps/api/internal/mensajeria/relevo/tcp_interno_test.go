package relevo

import (
	"net"
	"net/netip"
	"testing"
	"time"
)

// La víctima elegida para expulsarla queda marcada bajo el candado: si justo abre su asignación (enUso
// entre la elección y el cierre), no se cuenta como conexión con asignación ni pierde el plazo.
func TestExpulsionGanaAEnUso(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	l := &escuchaTCP{Listener: ln, plazo: time.Minute, edadMin: time.Millisecond, sinUsoPorIP: map[netip.Addr]int{}, conns: map[string]*connTCP{}}
	t.Cleanup(func() { _ = l.Close() })
	cli, err := net.Dial("tcp", ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cli.Close() })
	c, err := l.Accept()
	if err != nil {
		t.Fatal(err)
	}
	x := c.(*connTCP)
	time.Sleep(5 * time.Millisecond)

	l.mu.Lock()
	v := l.victimaLocked(func(*connTCP) bool { return true })
	if v != x {
		l.mu.Unlock()
		t.Fatal("no eligió a la conexión ociosa")
	}
	v.expulsando = true
	l.mu.Unlock()

	// enUso llega entre la elección y el cierre.
	l.enUso(c.RemoteAddr())
	l.mu.Lock()
	asignaciones, sinUso := x.asignaciones, l.sinUso
	l.mu.Unlock()
	if asignaciones != 0 || sinUso != 1 {
		t.Fatalf("enUso contó una víctima marcada: asignaciones=%d sinUso=%d", asignaciones, sinUso)
	}
	_ = v.Close()
	if l.abiertas() != 0 || l.sinUso != 0 {
		t.Fatalf("tras cerrarla: abiertas=%d sinUso=%d", l.abiertas(), l.sinUso)
	}
	// Una víctima marcada no se vuelve a elegir.
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.victimaLocked(func(*connTCP) bool { return true }) != nil {
		t.Fatal("eligió otra vez una conexión ya cerrada")
	}
}

// revisarMarcos sigue los marcos aunque lleguen partidos en cualquier punto, y corta en la cabecera de
// uno que declara más de maxTramaTCP.
func TestRevisarMarcos(t *testing.T) {
	stun := func(largo int) []byte {
		b := make([]byte, 20+largo)
		b[1] = 0x01 // Binding request
		b[2], b[3] = byte(largo>>8), byte(largo)
		b[4], b[5], b[6], b[7] = 0x21, 0x12, 0xa4, 0x42
		return b
	}
	canal := func(largo int) []byte {
		b := make([]byte, 4+(largo+3)&^3)
		b[0], b[1] = 0x40, 0x00
		b[2], b[3] = byte(largo>>8), byte(largo)
		return b
	}
	var flujo []byte
	flujo = append(flujo, stun(8)...)
	flujo = append(flujo, canal(161)...) // con relleno
	flujo = append(flujo, stun(maxTramaTCP-20)...)
	flujo = append(flujo, canal(1200)...)
	for _, trozo := range []int{1, 3, 7, 64, len(flujo)} {
		c := &connTCP{}
		for i := 0; i < len(flujo); i += trozo {
			if !c.revisarMarcos(flujo[i:min(i+trozo, len(flujo))]) {
				t.Fatalf("trozos de %d: cortó un flujo válido en %d", trozo, i)
			}
		}
		if c.resta != 0 || c.nCabecera != 0 {
			t.Fatalf("trozos de %d: quedó a medio marco (%d, %d)", trozo, c.resta, c.nCabecera)
		}
	}
	for nombre, malo := range map[string][]byte{
		"STUN de 65 000":         stun(65000)[:30],
		"STUN justo de más":      stun(maxTramaTCP - 19)[:24],
		"ChannelData de 5000":    canal(5000)[:8],
		"ni STUN ni ChannelData": {0x80, 0, 0, 4, 1, 2, 3, 4},
	} {
		c := &connTCP{}
		ok := c.revisarMarcos(append(append([]byte{}, stun(8)...), malo[:2]...)) && c.revisarMarcos(malo[2:])
		if ok {
			t.Fatalf("%s: no lo cortó", nombre)
		}
	}
}
