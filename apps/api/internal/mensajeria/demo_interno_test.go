package mensajeria

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
)

// Modo demo: un número ficticio (bloques de Ofcom para ficción) se niega como tal antes del
// apagado general, y uno real se corta en el cliente de Meta. A Meta no llega nada.
func TestDemoWhatsAppNiegaDestinosFicticios(t *testing.T) {
	defer demo.Fijar(true)()
	var llegadas atomic.Int64
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		llegadas.Add(1)
		_, _ = w.Write([]byte(`{"messages":[{"id":"wamid.1"}]}`))
	}))
	defer srv.Close()
	w := &whatsappCloud{m: Nuevo(Config{MetaURL: srv.URL, HTTPMeta: srv.Client()}), phoneNumberID: "1", token: "t"}
	texto := new(string)
	*texto = "hola"
	if _, err := w.EnviarConversacion(context.Background(), MensajeSaliente{Destino: "+447700900123", Texto: texto}); !errors.Is(err, demo.ErrDestinoFicticio) {
		t.Fatalf("un número ficticio debe negarse como tal, vino %v", err)
	}
	if _, err := w.EnviarPlantilla(context.Background(), Mensaje{Destino: "+442079460555"}); !errors.Is(err, demo.ErrDestinoFicticio) {
		t.Fatalf("una plantilla a un número ficticio debe negarse, vino %v", err)
	}
	if _, err := w.EnviarConversacion(context.Background(), MensajeSaliente{Destino: "+50255123344", Texto: texto}); !errors.Is(err, demo.ErrEnvio) {
		t.Fatalf("un número real se corta por el apagado general, vino %v", err)
	}
	if llegadas.Load() != 0 {
		t.Fatalf("con IRIS_DEMO=1 llegaron %d peticiones a Meta; deben ser 0", llegadas.Load())
	}
}
