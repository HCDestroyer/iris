package relevo

import (
	"bytes"
	"encoding/binary"
	"net"
	"net/netip"
	"strconv"
	"testing"
	"time"
)

// Con `Puerto: 0` el número que el sistema da a UDP puede estar tomado en TCP (el puerto local de una
// conexión saliente sale del mismo rango efímero): el relevo pide otro en lugar de quedarse sin escuchar.
// Aquí el primer número se toma de verdad en TCP justo antes de que el relevo lo pida.
func TestPuertoLibreEnUDPYTCP(t *testing.T) {
	original := escucharTCP
	t.Cleanup(func() { escucharTCP = original })
	var tomados []int
	escucharTCP = func(dir string) (net.Listener, error) {
		if len(tomados) == 0 {
			ocupa, err := net.Listen("tcp", dir)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = ocupa.Close() })
			_, p, _ := net.SplitHostPort(dir)
			n, _ := strconv.Atoi(p)
			tomados = append(tomados, n)
		}
		return original(dir)
	}
	s := &Servidor{op: Opciones{Escucha: "127.0.0.1"}}
	udp, l, puerto, err := s.escuchar()
	if err != nil {
		t.Fatalf("no encontró un puerto libre en UDP y TCP: %v", err)
	}
	if len(tomados) != 1 || puerto == tomados[0] {
		t.Fatalf("puerto %d, tomados %v", puerto, tomados)
	}
	if udp.LocalAddr().(*net.UDPAddr).Port != puerto || l.Addr().(*net.TCPAddr).Port != puerto {
		t.Fatalf("UDP %s y TCP %s no comparten el puerto %d", udp.LocalAddr(), l.Addr(), puerto)
	}
	_ = udp.Close()
	_ = l.Close()

	// Con un puerto fijo es un solo intento: con el UDP libre y el TCP tomado, escucharTCP se llama una
	// vez, falla (el panel muestra «puerto_ocupado») y el UDP abierto en ese intento se suelta.
	ocupa, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(puerto)))
	if err != nil {
		t.Fatalf("no se pudo tomar el TCP %d para la prueba: %v", puerto, err)
	}
	t.Cleanup(func() { _ = ocupa.Close() })
	llamadas := 0
	escucharTCP = func(dir string) (net.Listener, error) {
		llamadas++
		return original(dir)
	}
	fijo := &Servidor{op: Opciones{Escucha: "127.0.0.1", Puerto: puerto}}
	if _, _, _, err := fijo.escuchar(); err == nil {
		t.Fatal("abrió un puerto fijo cuyo TCP ya estaba tomado")
	}
	if llamadas != 1 {
		t.Fatalf("con puerto fijo pidió el TCP %d veces; debe ser 1", llamadas)
	}
	libre, err := net.ListenPacket("udp", net.JoinHostPort("127.0.0.1", strconv.Itoa(puerto)))
	if err != nil {
		t.Fatalf("el UDP %d quedó abierto tras el intento fallido: %v", puerto, err)
	}
	_ = libre.Close()
}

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

// ataqueDesincronizar: la secuencia de la revisión de 3758674c. Un ChannelData de 16 bytes con la
// cookie en [4:8]: un filtro que mira solo los primeros bits lo lee como ChannelData de 20 bytes, y pion,
// con 20 bytes juntos, como STUN de 36. Desde ahí cada uno ve marcos distintos: en el byte 20 el filtro ve
// un ChannelData de 32 bytes, y en el 36 pion ve una cabecera STUN de 65 000 bytes que para el filtro es
// cuerpo. Luego, 64 KB de cabeceras ChannelData vacías: para el filtro, marcos de 4 bytes; para pion, el
// cuerpo que junta en memoria.
func ataqueDesincronizar() []byte {
	var b []byte
	b = append(b, 0x40, 0x00, 0x00, 0x10, 0x21, 0x12, 0xa4, 0x42) // [0:20]
	b = append(b, make([]byte, 12)...)
	b = append(b, 0x40, 0x00, 0x00, 0x1c) // [20:36] para pion, cuerpo del STUN
	b = append(b, make([]byte, 12)...)
	b = append(b, 0x00, 0x01, 0xfd, 0xe8, 0x21, 0x12, 0xa4, 0x42) // [36:56]: STUN de 65 000 para pion
	b = append(b, make([]byte, 8)...)
	b = append(b, bytes.Repeat([]byte{0x40, 0x00, 0x00, 0x00}, 16*1024+1)...)
	return b
}

// lectorPion replica la lectura de pion v4.1.4 por TCP (STUNConn.ReadFrom y consumeSingleTURNFrame, con su
// aritmética de uint16): junta lo que llega y entrega marco por marco.
type lectorPion struct {
	buff     []byte
	invalido bool
}

// marcoPion: consumeSingleTURNFrame tal cual. ok=false con invalido=false es «incompleto».
func marcoPion(b []byte) (n int, ok, invalido bool) {
	if len(b) < 9 {
		return 0, false, false
	}
	var tam uint16
	canal := binary.BigEndian.Uint16(b[0:2])
	switch {
	case len(b) >= 20 && binary.BigEndian.Uint32(b[4:8]) == 0x2112A442:
		tam = binary.BigEndian.Uint16(b[2:4]) + 20
	case canal >= 0x4000 && canal <= 0x7FFF:
		tam = binary.BigEndian.Uint16(b[2:4])
		if relleno := (tam + 4) % 4; relleno != 0 {
			tam = (tam + 4) - relleno
		}
		tam += 4
	case len(b) < 20:
		return 0, false, false
	default:
		return 0, false, true
	}
	if len(b) < int(tam) {
		return 0, false, false
	}
	return int(tam), true, false
}

// leer junta el trozo y consume los marcos completos. Devuelve el marco completo más grande y si alguno
// salió vacío (pion se quedaría dando vueltas con él).
func (l *lectorPion) leer(trozo []byte) (mayor int, vacio bool) {
	l.buff = append(l.buff, trozo...)
	for !l.invalido {
		n, ok, invalido := marcoPion(l.buff)
		if invalido {
			l.invalido = true
			break
		}
		if !ok {
			break
		}
		if n == 0 {
			return mayor, true
		}
		mayor = max(mayor, n)
		l.buff = l.buff[n:]
	}
	return mayor, false
}

// FuzzMarcosComoPion compara el filtro con la réplica de pion: mientras el filtro deja pasar los bytes,
// pion nunca junta más de maxTramaTCP para un marco ni entrega uno más grande o vacío. Los trozos en que
// llegan los bytes salen de corte. En CI corre solo con las semillas.
func FuzzMarcosComoPion(f *testing.F) {
	stun := func(largo int, cuerpo byte) []byte {
		b := make([]byte, 20+largo)
		b[1] = 0x01
		b[2], b[3] = byte(largo>>8), byte(largo)
		b[4], b[5], b[6], b[7] = 0x21, 0x12, 0xa4, 0x42
		for i := 20; i < len(b); i++ {
			b[i] = cuerpo
		}
		return b
	}
	canal := func(n uint16, largo int) []byte {
		b := make([]byte, 4+(largo+3)&^3)
		binary.BigEndian.PutUint16(b[0:2], n)
		binary.BigEndian.PutUint16(b[2:4], uint16(largo))
		for i := 4; i < 4+largo; i++ {
			b[i] = byte(i)
		}
		return b
	}
	f.Add(ataqueDesincronizar(), uint64(0))
	f.Add(ataqueDesincronizar(), uint64(7))
	f.Add(append(append(stun(8, 0), canal(0x4000, 161)...), stun(maxTramaTCP-20, 0x40)...), uint64(3))
	f.Add(append(append(canal(0x4001, 0), canal(0x7fff, 3)...), stun(4, 0)...), uint64(1))
	f.Add(append(canal(0x4000, 0), 0x21, 0x12, 0xa4, 0x42, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0), uint64(5))
	f.Add(stun(65000, 0)[:2000], uint64(11))
	f.Add([]byte{0x00, 0x01, 0xff, 0xec, 0x21, 0x12, 0xa4, 0x42, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0}, uint64(2))
	f.Fuzz(func(t *testing.T, datos []byte, corte uint64) {
		c := &connTCP{}
		p := &lectorPion{}
		estado := corte | 1
		for len(datos) > 0 && !p.invalido {
			estado = estado*6364136223846793005 + 1442695040888963407
			k := min(len(datos), 1+int(estado>>58)) // trozos de 1 a 64 bytes
			trozo := datos[:k]
			datos = datos[k:]
			if !c.revisarMarcos(trozo) {
				return // la conexión se cierra: pion no ve estos bytes
			}
			mayor, vacio := p.leer(trozo)
			if vacio {
				t.Fatal("el filtro dejó pasar un marco que pion lee como vacío")
			}
			if mayor > maxTramaTCP {
				t.Fatalf("el filtro dejó pasar un marco de %d bytes", mayor)
			}
			if len(p.buff) > maxTramaTCP {
				t.Fatalf("pion junta %d bytes de un marco y el filtro no cortó", len(p.buff))
			}
		}
	})
}
