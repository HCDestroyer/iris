package conector

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
)

// Modo demo: ninguna escritura (Idempotency-Key) llega a Argos u Horus, también con un
// *http.Client propio; las lecturas siguen (la sincronización con Argos las necesita).
func TestDemoCortaEscriturasYDejaLeer(t *testing.T) {
	defer demo.Fijar(true)()
	var lecturas, escrituras atomic.Int64
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			lecturas.Add(1)
		} else {
			escrituras.Add(1)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{}`))
	}))
	defer srv.Close()
	r := Remoto{Codigo: "argos", Nombre: "Argos"}
	for nombre, op := range map[string]OpcionesCliente{"propio": {HTTP: srv.Client()}, "NuevoHTTP": {HTTP: NuevoHTTP(nil)}} {
		cli := NuevoCliente(r, srv.URL, "atk_x", op)
		if err := cli.Escribir(context.Background(), http.MethodPost, "/servicios/1/activar", map[string]any{}, "clave-1", nil); !errors.Is(err, demo.ErrEnvio) {
			t.Fatalf("%s: la escritura debe cortarse, vino %v", nombre, err)
		}
		if err := cli.EscribirMultipart(context.Background(), "/comprobantes", nil, Archivo{Campo: "a", Nombre: "a.png", Mime: "image/png"}, "clave-2", nil); !errors.Is(err, demo.ErrEnvio) {
			t.Fatalf("%s: la escritura multipart debe cortarse, vino %v", nombre, err)
		}
	}
	if escrituras.Load() != 0 {
		t.Fatalf("con IRIS_DEMO=1 llegaron %d escrituras; deben ser 0", escrituras.Load())
	}
	cli := NuevoCliente(r, srv.URL, "atk_x", OpcionesCliente{HTTP: srv.Client()})
	if err := cli.Pedir(context.Background(), http.MethodGet, "/clientes", nil, nil, true, nil); err != nil || lecturas.Load() != 1 {
		t.Fatalf("la lectura debe llegar: err %v, lecturas %d", err, lecturas.Load())
	}
}
