package demo_test

import (
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
)

// servidor cuenta las peticiones que de verdad llegan.
func servidor(t *testing.T) (*httptest.Server, *atomic.Int64) {
	t.Helper()
	var n atomic.Int64
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		n.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	t.Cleanup(s.Close)
	return s, &n
}

func pedir(t *testing.T, c *http.Client, metodo, url string, cabeceras map[string]string) error {
	t.Helper()
	req, err := http.NewRequest(metodo, url, strings.NewReader("{}"))
	if err != nil {
		t.Fatal(err)
	}
	for k, v := range cabeceras {
		req.Header.Set(k, v)
	}
	res, err := c.Do(req)
	if err == nil {
		_ = res.Body.Close()
	}
	return err
}

func TestBloquear(t *testing.T) {
	defer demo.Fijar(false)()
	if err := demo.Bloquear("correo"); err != nil {
		t.Fatalf("sin demo no debe cortar: %v", err)
	}
	demo.Fijar(true)
	if err := demo.Bloquear("correo"); !errors.Is(err, demo.ErrEnvio) {
		t.Fatalf("con demo debe cortar con ErrEnvio, vino %v", err)
	}
}

func TestTransporteTodoNoLlegaNada(t *testing.T) {
	defer demo.Fijar(true)()
	s, n := servidor(t)
	c := demo.Cliente(s.Client(), "meta", demo.Todo)
	for _, m := range []string{http.MethodGet, http.MethodPost} {
		if err := pedir(t, c, m, s.URL, nil); !errors.Is(err, demo.ErrEnvio) {
			t.Fatalf("%s: esperaba ErrEnvio, vino %v", m, err)
		}
	}
	if n.Load() != 0 {
		t.Fatalf("con IRIS_DEMO=1 llegaron %d peticiones; deben ser 0", n.Load())
	}
	demo.Fijar(false)
	if err := pedir(t, c, http.MethodPost, s.URL, nil); err != nil || n.Load() != 1 {
		t.Fatalf("sin demo debe llegar una: err %v, llegaron %d", err, n.Load())
	}
}

func TestTransporteEscriturasDejaLeer(t *testing.T) {
	defer demo.Fijar(true)()
	s, n := servidor(t)
	c := demo.Cliente(nil, "argos", demo.Escrituras)
	if err := pedir(t, c, http.MethodGet, s.URL, nil); err != nil {
		t.Fatalf("una lectura debe pasar: %v", err)
	}
	if err := pedir(t, c, http.MethodPost, s.URL, map[string]string{"Idempotency-Key": "k"}); !errors.Is(err, demo.ErrEnvio) {
		t.Fatalf("una escritura debe cortarse, vino %v", err)
	}
	if err := pedir(t, c, http.MethodPost, s.URL, map[string]string{"X-Webhook-Id": "w"}); !errors.Is(err, demo.ErrEnvio) {
		t.Fatalf("un webhook debe cortarse, vino %v", err)
	}
	if n.Load() != 1 {
		t.Fatalf("debió llegar solo la lectura; llegaron %d", n.Load())
	}
}

func TestClienteNoCambiaElOriginal(t *testing.T) {
	orig := &http.Client{}
	_ = demo.Cliente(orig, "x", demo.Todo)
	if orig.Transport != nil {
		t.Fatal("Cliente no debe tocar el cliente original")
	}
}

func TestControlNoAbreLaConexion(t *testing.T) {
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
	d := &net.Dialer{Control: demo.Control("servidor de voz", nil)}
	if _, err := d.Dial("tcp", l.Addr().String()); !errors.Is(err, demo.ErrEnvio) {
		t.Fatalf("con demo la conexión debe cortarse, vino %v", err)
	}
	if conexiones.Load() != 0 {
		t.Fatalf("hubo %d conexiones; deben ser 0", conexiones.Load())
	}
	demo.Fijar(false)
	c, err := d.Dial("tcp", l.Addr().String())
	if err != nil {
		t.Fatalf("sin demo debe conectar: %v", err)
	}
	_ = c.Close()
}
