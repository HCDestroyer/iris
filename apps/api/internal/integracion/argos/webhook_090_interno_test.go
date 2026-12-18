package argos

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/HCDestroyer/iris/apps/api/internal/integracion/conector"
	conectorbd "github.com/HCDestroyer/iris/apps/api/internal/integracion/conector/bd"
)

// Webhooks de la 0.9.0 (§12): solo la lista blanca llega al evento interno (nunca el SSID, la clave
// ni credenciales), y una empresa fuera del alcance del conector se ignora.
func TestWebhooks090ListaBlanca(t *testing.T) {
	con := conectorbd.IntegracionConectore{Empresas: []int64{1}}
	entrante := func(evento, payload string) conector.Entrante {
		return conector.Entrante{ID: 9, Evento: evento, Payload: []byte(payload)}
	}
	ev, omit := de090(entrante(EventoInstalacionAprovisionada, `{"aprovisionamiento_id":7001,"servicio_id":"4410","empresa_id":1,"cliente_id":990,
		"origen_tipo":"iris_orden","origen_id":"9123","idempotency_key":"iris:aprovisionar:9123:1","servicio_estado":"activo",
		"equipo":{"tipo":"ont","serie":"ZTEG","mac":null,"unidad_id":5},"wifi":{"ssid":"Casa","clave":"secreta-123"},"senal":{"rx_dbm":-19}}`), con)
	if omit != "" || ev.evento != EventoInstalacionResuelta || ev.payload["estado"] != "listo" || ev.payload["aprovisionamiento_id"] != int64(7001) {
		t.Fatalf("aprovisionada: %+v %s", ev, omit)
	}
	crudo, _ := json.Marshal(ev.payload)
	for _, prohibido := range []string{"secreta", "Casa", "ZTEG", "ssid", "clave"} {
		if strings.Contains(string(crudo), prohibido) {
			t.Fatalf("el evento interno lleva %q: %s", prohibido, crudo)
		}
	}
	ev, _ = de090(entrante(EventoInstalacionFallida, `{"aprovisionamiento_id":7002,"servicio_id":4410,"empresa_id":1,"causa":"Rara Causa!",
		"reintentable":true,"detalle":"La ONT\nno aparece"}`), con)
	if ev.payload["causa"].(*string) == nil || *ev.payload["causa"].(*string) != "otro" || strings.Contains(*ev.payload["detalle"].(*string), "\n") {
		t.Fatalf("fallida: %+v", ev.payload)
	}
	if _, omit := de090(entrante(EventoInstalacionFallida, `{"aprovisionamiento_id":7003,"servicio_id":4410,"empresa_id":2}`), con); omit != "empresa_fuera_de_alcance" {
		t.Fatalf("empresa fuera del alcance: %s", omit)
	}
	if _, omit := de090(entrante(EventoWifiResuelto, `{"solicitud_id":8001,"servicio_id":4410,"empresa_id":1,"estado":"raro"}`), con); omit != "payload_invalido" {
		t.Fatalf("wifi con estado desconocido: %s", omit)
	}
	ev, _ = de090(entrante(EventoBienvenidaCambiada, `{"servicio_id":4410,"empresa_id":1,"canales":[{"canal":"whatsapp","estado":"enviada"},
		{"canal":"sms","estado":"enviada"},{"canal":"correo","estado":"x"}],"texto":"Hola, paga en la cuenta 123456"}`), con)
	if c := ev.payload["canales"].([]map[string]any); len(c) != 1 || c[0]["canal"] != "whatsapp" {
		t.Fatalf("canales: %+v", ev.payload["canales"])
	}
	if crudo, _ := json.Marshal(ev.payload); strings.Contains(string(crudo), "123456") {
		t.Fatalf("la bienvenida lleva el texto: %s", crudo)
	}
	if _, omit := de090(entrante(EventoFacturaEmitida, `{"factura_id":555,"empresa_id":1,"origen_tipo":"otro","origen_id":"9"}`), con); omit != "payload_invalido" {
		t.Fatalf("factura que no es de una orden de Iris: %s", omit)
	}
}

// Paso Nodo (0.17.0 §12.2): instalacion.aprovisionada pasa el bloque iptv al evento interno (usuario,
// estado y cuántos equipos; nunca la contraseña aunque Argos la mandara por error) e
// instalacion.fallida pasa codigo_nodo solo con nodo_rechazo.
func TestWebhooks090PasoNodo(t *testing.T) {
	con := conectorbd.IntegracionConectore{Empresas: []int64{1}}
	entrante := func(evento, payload string) conector.Entrante {
		return conector.Entrante{ID: 9, Evento: evento, Payload: []byte(payload)}
	}
	ev, omit := de090(entrante(EventoInstalacionAprovisionada, `{"aprovisionamiento_id":7101,"servicio_id":4410,"empresa_id":1,
		"origen_tipo":"iris_orden","origen_id":"9123","idempotency_key":"iris:aprovisionar-iptv:9123:1","servicio_estado":"activo","tipo":"iptv",
		"iptv":{"usuario":"amorales","contrasena":"Secreta#2026","estado":"activo","equipos":[{"equipo_id":3,"mac":"AA:BB:CC:00:11:22",
		"serie":"STB-99","modo":"stb","tipo":"decodificador"}]}}`), con)
	if omit != "" || ev.payload["estado"] != "listo" {
		t.Fatalf("aprovisionada con TV: %+v %s", ev, omit)
	}
	tv, _ := ev.payload["iptv"].(map[string]any)
	if u, _ := tv["usuario"].(*string); u == nil || *u != "amorales" || tv["equipos"] != 1 {
		t.Fatalf("bloque iptv: %+v", tv)
	}
	if e, _ := tv["estado"].(*string); e == nil || *e != "activo" {
		t.Fatalf("estado del abonado: %+v", tv)
	}
	if tipo, _ := ev.payload["tipo"].(*string); tipo == nil || *tipo != "iptv" {
		t.Fatalf("tipo del aprovisionamiento: %+v", ev.payload["tipo"])
	}
	if clave, _ := ev.payload["idempotency_key"].(*string); clave == nil || *clave != "iris:aprovisionar-iptv:9123:1" {
		t.Fatalf("la clave del reintento de la TV se conserva: %+v", ev.payload["idempotency_key"])
	}
	crudo, _ := json.Marshal(ev.payload)
	for _, prohibido := range []string{"Secreta", "contrasena", "STB-99", "AA:BB"} {
		if strings.Contains(string(crudo), prohibido) {
			t.Fatalf("el evento interno lleva %q: %s", prohibido, crudo)
		}
	}
	// Sin paso Nodo, no hay bloque iptv (igual que en la 0.16.2).
	ev, _ = de090(entrante(EventoInstalacionAprovisionada, `{"aprovisionamiento_id":7102,"servicio_id":4410,"empresa_id":1}`), con)
	if _, hay := ev.payload["iptv"]; hay {
		t.Fatalf("sin paso Nodo lleva iptv: %+v", ev.payload)
	}
	// Sin tipo (Argos < 0.17.0) o con uno desconocido: null.
	if tipo, _ := ev.payload["tipo"].(*string); tipo != nil {
		t.Fatalf("sin tipo: %v", *tipo)
	}
	ev, _ = de090(entrante(EventoInstalacionFallida, `{"aprovisionamiento_id":7106,"servicio_id":4410,"empresa_id":1,"tipo":"otro","causa":"otro"}`), con)
	if tipo, _ := ev.payload["tipo"].(*string); tipo != nil {
		t.Fatalf("tipo desconocido: %v", *tipo)
	}

	ev, _ = de090(entrante(EventoInstalacionFallida, `{"aprovisionamiento_id":7103,"servicio_id":4410,"empresa_id":1,
		"causa":"nodo_rechazo","codigo_nodo":"iptv_usuario_ocupado","reintentable":false}`), con)
	if c, _ := ev.payload["causa"].(*string); c == nil || *c != CausaNodoRechazo {
		t.Fatalf("causa nodo_rechazo: %+v", ev.payload)
	}
	if c, _ := ev.payload["codigo_nodo"].(*string); c == nil || *c != "iptv_usuario_ocupado" {
		t.Fatalf("codigo_nodo: %+v", ev.payload)
	}
	for _, p := range []string{
		`{"aprovisionamiento_id":7104,"servicio_id":4410,"empresa_id":1,"causa":"nodo_no_disponible","codigo_nodo":"timeout","reintentable":true}`,
		`{"aprovisionamiento_id":7105,"servicio_id":4410,"empresa_id":1,"causa":"nodo_rechazo","codigo_nodo":"Código Raro!"}`,
	} {
		ev, _ = de090(entrante(EventoInstalacionFallida, p), con)
		if _, hay := ev.payload["codigo_nodo"]; hay {
			t.Fatalf("codigo_nodo fuera de nodo_rechazo o con otra forma: %+v", ev.payload)
		}
	}
}
