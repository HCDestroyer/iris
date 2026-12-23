package notificaciones_test

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/HCDestroyer/iris/apps/api/internal/notificaciones"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
)

// Modo demo: ningún push llega a FCM (ni el pedido del token de acceso), también con un
// *http.Client inyectado.
func TestDemoNingunPush(t *testing.T) {
	defer demo.Fijar(true)()
	var llegadas atomic.Int64
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		llegadas.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"access_token":"a","expires_in":3600,"name":"projects/p/messages/1"}`))
	}))
	defer srv.Close()
	clave, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	c := notificaciones.NuevoClienteFCM(notificaciones.OpcionesFCM{
		Proyecto: "p", Cuenta: notificaciones.CuentaServicio{Correo: "iris@p.iam", ClaveID: "k"}, Clave: clave,
		URL: srv.URL, URLToken: srv.URL + "/token", HTTP: srv.Client(),
	})
	if _, err := c.Enviar(context.Background(), notificaciones.MensajeFCM{Token: "t"}); !errors.Is(err, demo.ErrEnvio) {
		t.Fatalf("el push debe cortarse, vino %v", err)
	}
	if llegadas.Load() != 0 {
		t.Fatalf("con IRIS_DEMO=1 llegaron %d peticiones a FCM; deben ser 0", llegadas.Load())
	}
	demo.Fijar(false)
	if _, err := c.Enviar(context.Background(), notificaciones.MensajeFCM{Token: "t"}); err != nil || llegadas.Load() == 0 {
		t.Fatalf("sin demo el push sale: err %v, llegadas %d", err, llegadas.Load())
	}
}
