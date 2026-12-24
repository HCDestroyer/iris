package mensajeria

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/HCDestroyer/iris/apps/api/internal/integracion"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// empresasDemo: 601 real y 602 de prueba.
func empresasDemo(t *testing.T) {
	t.Helper()
	pool := pruebas.Pool(t)
	if _, err := pool.Exec(context.Background(), `INSERT INTO nucleo.empresas (id, nombre, origen) VALUES (601, 'Real', 'argos'), (602, 'Prueba', 'argos')
		ON CONFLICT (id) DO NOTHING`); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(context.Background(), `UPDATE nucleo.empresas SET demo = (id = 602), demo_origen = CASE WHEN id = 602 THEN 'admin' END WHERE id IN (601, 602)`); err != nil {
		t.Fatal(err)
	}
	demo.Invalidar()
}

func p64(v int64) *int64 { return &v }

// WhatsApp, avisos y conversaciones: la empresa real envía normal y la demo no (queda «demo:…»,
// enviado sin salir); con la marca ilegible se pospone, nunca se descarta.
func TestDemoWhatsAppPorEmpresa(t *testing.T) {
	empresasDemo(t)
	ctx := nucleo.ConBD(context.Background(), pruebas.Pool(t))
	if _, corta, espera := cortarDemo(ctx, p64(601), p64(601)); corta || espera != 0 {
		t.Fatalf("la empresa real envía normal: corta=%v espera=%v", corta, espera)
	}
	res, corta, espera := cortarDemo(ctx, p64(602), p64(601))
	if !corta || espera != 0 || !res.Entregado || !strings.HasPrefix(res.ProveedorID, "demo:") {
		t.Fatalf("la conversación de la empresa demo no sale (aunque el número sea de la real): %+v corta=%v", res, corta)
	}
	if _, corta, _ := cortarDemo(ctx, p64(601), p64(602)); !corta {
		t.Fatal("con el número de la empresa demo prestado a la real, tampoco sale")
	}
	if _, corta, espera := cortarDemo(context.Background(), p64(601)); corta || espera != EsperaMarcaDemo {
		t.Fatalf("sin poder leer la marca se pospone: corta=%v espera=%v", corta, espera)
	}
}

// Revisión 2 de la PR #430 (punto 5): una empresa retirada no es demo. Su WhatsApp no sale ni queda
// entregado con «demo:…»: se pospone demo.EsperaRetirada. La real envía y la demo gana sobre la retirada.
func TestWhatsAppEmpresaRetiradaSePospone(t *testing.T) {
	empresasDemo(t)
	pool := pruebas.Pool(t)
	ctx := nucleo.ConBD(context.Background(), pool)
	if _, err := pool.Exec(ctx, `INSERT INTO nucleo.empresas (id, nombre, origen, activa, retirada_en, retirada_motivo)
		VALUES (603, 'Retirada', 'argos', false, now(), 'inactiva_en_argos') ON CONFLICT (id) DO NOTHING`); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `UPDATE nucleo.empresas SET activa = true, retirada_en = NULL, retirada_motivo = NULL WHERE id = 603`)
		demo.Invalidar()
	})
	demo.Invalidar()
	res, corta, espera := cortarDemo(ctx, p64(603), p64(601))
	if corta || espera != demo.EsperaRetirada || res.Entregado || res.ProveedorID != "" {
		t.Fatalf("la retirada se pospone sin quedar entregada: %+v corta=%v espera=%v", res, corta, espera)
	}
	if _, corta, espera := cortarDemo(ctx, p64(601), p64(601)); corta || espera != 0 {
		t.Fatalf("la real envía: corta=%v espera=%v", corta, espera)
	}
	if res, corta, _ := cortarDemo(ctx, p64(603), p64(602)); !corta || !strings.HasPrefix(res.ProveedorID, "demo:") {
		t.Fatal("con una empresa demo entre las del envío, gana la demo")
	}
}

// Las llamadas (Meta y centralita) de la empresa demo se rechazan con empresa_demo; las de la real no.
func TestDemoLlamadasPorEmpresa(t *testing.T) {
	empresasDemo(t)
	pool := pruebas.Pool(t)
	if err := rechazarDemo(context.Background(), pool, p64(601)); err != nil {
		t.Fatalf("la empresa real llama: %v", err)
	}
	var p *nucleo.Problema
	if err := rechazarDemo(context.Background(), pool, p64(602)); !errors.As(err, &p) || p.Codigo() != "empresa_demo" {
		t.Fatalf("la empresa demo no llama, vino %v", err)
	}
}

// Un número ficticio se rechaza siempre, en cualquier empresa, sin llamar a Meta.
func TestWhatsAppNiegaDestinosFicticios(t *testing.T) {
	var llegadas atomic.Int64
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		llegadas.Add(1)
		_, _ = w.Write([]byte(`{"messages":[{"id":"wamid.1"}]}`))
	}))
	defer srv.Close()
	w := &whatsappCloud{m: Nuevo(Config{MetaURL: srv.URL, HTTPMeta: srv.Client()}), phoneNumberID: "1", token: "t"}
	texto := new(string)
	*texto = "hola"
	// Número inválido para el canal: ErrorCanal no temporal (falla de una vez, sin reintentos).
	invalido := func(err error) bool {
		var ec *ErrorCanal
		return errors.As(err, &ec) && ec.Motivo == MotivoNumeroInvalido && !ec.Temporal
	}
	if _, err := w.EnviarConversacion(context.Background(), MensajeSaliente{Destino: "+447700900123", Texto: texto}); !invalido(err) {
		t.Fatalf("un número ficticio se rechaza como número inválido, vino %v", err)
	}
	if _, err := w.EnviarPlantilla(context.Background(), Mensaje{Destino: "+442079460555"}); !invalido(err) {
		t.Fatalf("una plantilla a un número ficticio se rechaza como número inválido, vino %v", err)
	}
	if llegadas.Load() != 0 {
		t.Fatalf("a Meta no llega nada para un destino ficticio; llegaron %d", llegadas.Load())
	}
	if _, err := w.EnviarConversacion(context.Background(), MensajeSaliente{Destino: "+50255123344", Texto: texto}); err != nil || llegadas.Load() != 1 {
		t.Fatalf("un número real sale: err %v, llegadas %d", err, llegadas.Load())
	}
}

// Webhooks a Argos: la historia del demo (marca del comando en el outbox) en una empresa demo no se
// programa; en la empresa real sí, aunque traiga la marca o un RequestID con el prefijo; y lo que
// no es historia en la empresa demo (operación en vivo) también sale.
func TestWebhooksHistoriaDemo(t *testing.T) {
	empresasDemo(t)
	pool := pruebas.Pool(t)
	m := Nuevo(Config{})
	bus := integracion.NuevoBus()
	m.SuscribirWebhooks(bus, pool)
	ctx := nucleo.ConBD(context.Background(), pool)
	casos := []struct {
		nombre   string
		empresa  int64
		historia bool
		request  string
		sale     bool
	}{
		{"historia en la empresa demo", 602, true, demo.PrefijoHistoria + "x", false},
		{"en vivo en la empresa demo", 602, false, "req-en-vivo-1", true},
		{"en la empresa real con el prefijo en el RequestID", 601, false, demo.PrefijoHistoria + "falso", true},
		{"en la empresa real marcada como historia", 601, true, "req-real-1", true},
	}
	ids := make([]string, len(casos))
	for i, c := range casos {
		tx, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		cx := ctx
		if c.historia {
			cx = demo.ConHistoria(ctx)
		}
		e, err := integracion.Insertar(cx, tx, "ticket.estado_cambiado", &c.empresa, c.request, map[string]any{"ticket_id": 1, "de": "abierto", "a": "resuelto",
			"numero": "TK-1", "empresa_id": c.empresa, "cliente_id": 1, "servicio_id": nil, "origen": "panel"})
		if err != nil {
			t.Fatal(err)
		}
		if err := tx.Commit(ctx); err != nil {
			t.Fatal(err)
		}
		ids[i] = e.ID.String()
	}
	// El relay real: lee el outbox (con su marca historia_demo) y entrega al bus.
	if _, err := (&integracion.Relay{BD: pool, Bus: bus}).Ejecutar(ctx); err != nil {
		t.Fatal(err)
	}
	for i, c := range casos {
		var n int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM mensajeria.webhooks_salida WHERE id = $1::uuid`, ids[i]).Scan(&n); err != nil {
			t.Fatal(err)
		}
		if (n == 1) != c.sale {
			t.Fatalf("%s: ¿sale? esperaba %v, programados %d", c.nombre, c.sale, n)
		}
	}
}
