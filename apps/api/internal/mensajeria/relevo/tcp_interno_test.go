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
