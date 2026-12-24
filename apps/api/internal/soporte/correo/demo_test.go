package correo_test

import (
	"context"
	"errors"
	"net"
	"net/mail"
	"net/netip"
	"sync/atomic"
	"testing"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
	"github.com/HCDestroyer/iris/apps/api/internal/soporte/correo"
)

// Un correo ficticio (@argos-demo.invalid, .invalid, example.com) se rechaza siempre, en cualquier
// empresa, sin abrir la conexión; uno real sí la abre.
func TestCorreoFicticioSeRechazaSiempre(t *testing.T) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = l.Close() }()
	var conexiones atomic.Int64
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			conexiones.Add(1)
			_ = c.Close()
		}
	}()
	srv := correo.Servidor{Host: "127.0.0.1", Puerto: l.Addr().(*net.TCPAddr).Port, TLS: "starttls"}
	op := correo.Opciones{RedesPermitidas: nil}
	salida := func(para string) correo.Saliente {
		return correo.Saliente{De: mail.Address{Address: "iris@kns.gt"}, Para: mail.Address{Address: para}, Asunto: "x", Texto: "x"}
	}
	for _, para := range []string{"ana@argos-demo.invalid", "tecnico01.e12@iris.argos-demo.invalid", "x@example.com"} {
		if err := correo.Enviar(context.Background(), op, srv, salida(para)); !errors.Is(err, demo.ErrDestinoFicticio) {
			t.Fatalf("%s: un correo ficticio se rechaza, vino %v", para, err)
		}
	}
	if conexiones.Load() != 0 {
		t.Fatalf("a un destino ficticio no se abre la conexión; hubo %d", conexiones.Load())
	}
	_ = correo.Enviar(context.Background(), correo.Opciones{RedesPermitidas: []netip.Prefix{netip.MustParsePrefix("127.0.0.0/8")}}, srv, salida("ana@kns.gt"))
	if conexiones.Load() == 0 {
		t.Fatal("a un destino real sí se abre la conexión")
	}
}
