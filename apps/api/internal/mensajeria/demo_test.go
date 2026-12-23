package mensajeria_test

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
)

// Modo demo (IRIS_DEMO=1, docs/runbooks/demo.md §1): nada llega a Meta (mensajes, plantillas,
// llamadas) ni a Argos como webhook o escritura, también con clientes HTTP inyectados.
func TestDemoNadaSaleAMetaNiWebhooksAArgos(t *testing.T) {
	defer demo.Fijar(true)()
	var llegadas atomic.Int64
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		llegadas.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()
	m := mensajeria.Nuevo(mensajeria.Config{MetaURL: srv.URL, HTTPMeta: srv.Client(), HTTPArgos: srv.Client()})
	meta, argos := m.ClientesSalida()
	pedir := func(c *http.Client, metodo string, cab map[string]string) error {
		req, _ := http.NewRequest(metodo, srv.URL+"/123/messages", strings.NewReader(`{}`))
		for k, v := range cab {
			req.Header.Set(k, v)
		}
		res, err := c.Do(req)
		if err == nil {
			_ = res.Body.Close()
		}
		return err
	}
	if err := pedir(meta, http.MethodPost, nil); !errors.Is(err, demo.ErrEnvio) {
		t.Fatalf("un mensaje a Meta debe cortarse, vino %v", err)
	}
	if err := pedir(meta, http.MethodGet, nil); !errors.Is(err, demo.ErrEnvio) {
		t.Fatalf("toda petición a Meta debe cortarse, vino %v", err)
	}
	if err := pedir(argos, http.MethodPost, map[string]string{"X-Webhook-Id": "w1"}); !errors.Is(err, demo.ErrEnvio) {
		t.Fatalf("un webhook a Argos debe cortarse, vino %v", err)
	}
	if err := pedir(argos, http.MethodPost, map[string]string{"Idempotency-Key": "k1"}); !errors.Is(err, demo.ErrEnvio) {
		t.Fatalf("una escritura en Argos debe cortarse, vino %v", err)
	}
	if n := llegadas.Load(); n != 0 {
		t.Fatalf("con IRIS_DEMO=1 llegaron %d peticiones; deben ser 0", n)
	}
	demo.Fijar(false)
	if err := pedir(meta, http.MethodPost, nil); err != nil || llegadas.Load() != 1 {
		t.Fatalf("sin demo el mensaje sale: err %v, llegadas %d", err, llegadas.Load())
	}
}
