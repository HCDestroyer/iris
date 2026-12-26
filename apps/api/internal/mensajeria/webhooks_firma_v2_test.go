package mensajeria_test

import (
	"fmt"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/HCDestroyer/iris/apps/api/internal/integracion/conector"
	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria"
)

// Contrato 0.19.0 §1.6 y §6.6: Iris manda v1=…,v2=… solo si Argos declara capacidades.firma_v2 (guardada
// al leer GET /integraciones/iris/estado); sin la marca, solo v1. Nunca deja de mandar la v1.
func TestWebhooksFirmaV2SegunCapacidad(t *testing.T) {
	e := nuevoEntorno(t, nil)
	// prospecto.estado_cambiado (0.10.0 §6.6): un webhook hacia Argos que no depende de los canales.
	e.usarContrato("0.10.0")
	t.Cleanup(func() {
		_, _ = e.bd.Exec(e.ctx, `UPDATE integracion.conectores SET capacidades_firma_v2 = NULL WHERE id = $1`, e.conector)
	})
	partes := func(cabecera string) (v1, v2 int) {
		for _, p := range strings.Split(cabecera, ",") {
			switch {
			case strings.HasPrefix(p, "v1="):
				v1++
			case strings.HasPrefix(p, "v2="):
				v2++
			}
		}
		return v1, v2
	}
	for i, c := range []struct {
		nombre string
		marca  any // capacidades_firma_v2: nil (Argos sin la marca), false o true
		v2     bool
	}{
		{"sin la marca", nil, false},
		{"marca en false", false, false},
		{"marca en true", true, true},
	} {
		t.Run(c.nombre, func(t *testing.T) {
			if _, err := e.bd.Exec(e.ctx, `UPDATE integracion.conectores SET capacidades_firma_v2 = $2 WHERE id = $1`, e.conector, c.marca); err != nil {
				t.Fatal(err)
			}
			prospecto := 91900 + i
			if _, err := e.bd.Exec(e.ctx, `INSERT INTO integracion.outbox (id, evento, empresa_id, payload) VALUES ($1, 'prospecto.estado_cambiado', 1, $2)`,
				uuid.Must(uuid.NewV7()), fmt.Sprintf(`{"prospecto_id": %d, "empresa_id": 1, "de": "nuevo", "a": "contactado", "motivo": null, "origen": "argos_panel"}`,
					prospecto)); err != nil {
				t.Fatal(err)
			}
			// Relay y despacho, con este webhook primero (en la suite completa, los pendientes de otras
			// pruebas pueden llenar el lote de 50 del despacho).
			if _, err := e.relay.Ejecutar(e.ctx); err != nil {
				t.Fatal(err)
			}
			if _, err := e.bd.Exec(e.ctx, `UPDATE mensajeria.webhooks_salida SET proximo_intento = '2000-01-01T00:00:00Z'
				WHERE evento = 'prospecto.estado_cambiado' AND estado = 'pendiente' AND (payload->>'prospecto_id')::bigint = $1`, prospecto); err != nil {
				t.Fatal(err)
			}
			if err := e.m.DespacharWebhooks(e.ctx, e.bd); err != nil {
				t.Fatal(err)
			}
			ws := e.receptor.de("prospecto.estado_cambiado", "prospecto_id", prospecto)
			if len(ws) != 1 {
				t.Fatalf("prospecto.estado_cambiado hacia Argos: %d", len(ws))
			}
			w := ws[0]
			v1, v2 := partes(w.Cabecera)
			// La v1 siempre va y es válida (un Argos anterior a la 0.19.0 la sigue leyendo).
			if v1 != 1 || !w.Firma {
				t.Fatalf("v1: %d, válida %v (%s)", v1, w.Firma, w.Cabecera)
			}
			if (v2 == 1) != c.v2 || v2 > 1 {
				t.Fatalf("v2: %d, esperaba %v (%s)", v2, c.v2, w.Cabecera)
			}
			// El id es un UUID: sin "." (§1.6), y la firma que manda Iris pasa la regla del receptor.
			if !conector.IDWebhookV2Valido(w.ID) || strings.Contains(w.ID, ".") {
				t.Fatalf("X-Webhook-Id %q no sirve para la v2", w.ID)
			}
			if !conector.FirmaValidaV2(e.receptor.secreto, w.Cabecera, w.ID, w.Marca, w.Crudo) {
				t.Fatalf("la firma que manda Iris no pasa la regla de la 0.19.0: %s", w.Cabecera)
			}
			if c.v2 && conector.FirmaValidaV2(e.receptor.secreto, w.Cabecera, "otro-id", w.Marca, w.Crudo) {
				t.Fatal("la v2 debía cubrir X-Webhook-Id")
			}
		})
	}
}

// FirmaWebhookArgos: con la marca, v1 y v2; sin ella, exactamente la v1 de siempre.
func TestFirmaWebhookArgos(t *testing.T) {
	cuerpo := []byte(`{"id":"0194f3a2-7c3e-7b1a-9f00-0123456789ab"}`)
	const id, ts = "0194f3a2-7c3e-7b1a-9f00-0123456789ab", "1700000000"
	if got := mensajeria.FirmaWebhookArgos("s", id, ts, cuerpo, false); got != conector.FirmarWebhook("s", ts, cuerpo) {
		t.Fatalf("sin la marca: %s", got)
	}
	if got := mensajeria.FirmaWebhookArgos("s", id, ts, cuerpo, true); got != conector.FirmarWebhook("s", ts, cuerpo)+","+conector.FirmarWebhookV2("s", id, ts, cuerpo) {
		t.Fatalf("con la marca: %s", got)
	}
}
