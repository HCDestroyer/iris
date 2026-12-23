package correo_test

import (
	"context"
	"errors"
	"net"
	"net/mail"
	"sync/atomic"
	"testing"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
	"github.com/HCDestroyer/iris/apps/api/internal/soporte/correo"
)

// Modo demo: ni el envío ni la prueba SMTP abren la conexión.
func TestDemoNoAbreSMTP(t *testing.T) {
	defer demo.Fijar(true)()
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
	puerto := l.Addr().(*net.TCPAddr).Port
	op := correo.Opciones{RedesPermitidas: nil}
	srv := correo.Servidor{Host: "127.0.0.1", Puerto: puerto, TLS: "starttls"}
	s := correo.Saliente{De: mail.Address{Address: "iris@kns.gt"}, Para: mail.Address{Address: "ana@kns.gt"}, Asunto: "x", Texto: "x"}
	if err := correo.Enviar(context.Background(), op, srv, s); !errors.Is(err, demo.ErrEnvio) {
		t.Fatalf("el envío debe cortarse, vino %v", err)
	}
	if err := correo.ProbarSMTP(context.Background(), op, srv); !errors.Is(err, demo.ErrEnvio) {
		t.Fatalf("la prueba SMTP debe cortarse, vino %v", err)
	}
	if conexiones.Load() != 0 {
		t.Fatalf("con IRIS_DEMO=1 hubo %d conexiones; deben ser 0", conexiones.Load())
	}
}

// Modo demo: un correo ficticio (@argos-demo.invalid, .invalid, example.com) se niega como tal.
func TestDemoNiegaCorreosFicticios(t *testing.T) {
	defer demo.Fijar(true)()
	s := correo.Saliente{De: mail.Address{Address: "iris@kns.gt"}, Para: mail.Address{Address: "ana@argos-demo.invalid"}, Asunto: "x", Texto: "x"}
	if err := correo.Enviar(context.Background(), correo.Opciones{}, correo.Servidor{Host: "127.0.0.1", Puerto: 1, TLS: "tls"}, s); !errors.Is(err, demo.ErrDestinoFicticio) {
		t.Fatalf("un correo ficticio debe negarse como tal, vino %v", err)
	}
}
