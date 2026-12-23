package sippuente_test

import (
	"context"
	"errors"
	"net"
	"sync/atomic"
	"testing"

	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria/sippuente"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
)

// Modo demo: no se abre la conexión SIP con la centralita (ni llamadas ni registro).
func TestDemoSinConexionSIP(t *testing.T) {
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
	a := l.Addr().(*net.TCPAddr)
	if _, _, err := sippuente.Conectar(context.Background(), sippuente.OpcionesWSS{Host: "127.0.0.1", Puerto: a.Port, Ruta: "/ws"}); !errors.Is(err, demo.ErrEnvio) {
		t.Fatalf("la conexión SIP debe cortarse, vino %v", err)
	}
	if conexiones.Load() != 0 {
		t.Fatalf("con IRIS_DEMO=1 hubo %d conexiones; deben ser 0", conexiones.Load())
	}
}
