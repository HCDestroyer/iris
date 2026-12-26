package conector

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"strings"
	"testing"

	"github.com/google/uuid"
)

// Contrato Iris ↔ ArgosISP 0.19.0 §1.6: la firma v2 cubre X-Webhook-Id y, si llega, manda sobre la v1.

func TestFirmaV2Formato(t *testing.T) {
	// v2 = hex(HMAC-SHA256(secreto, id + "." + timestamp + "." + cuerpo)), calculada a mano.
	h := hmac.New(sha256.New, []byte("s3creto"))
	h.Write([]byte("wh-1.1700000000.{\"a\":1}"))
	esperada := "v2=" + hex.EncodeToString(h.Sum(nil))
	if got := FirmarWebhookV2("s3creto", "wh-1", "1700000000", []byte(`{"a":1}`)); got != esperada {
		t.Fatalf("FirmarWebhookV2 = %s, esperaba %s", got, esperada)
	}
	con := FirmarWebhookConV2("s3creto", "wh-1", "1700000000", []byte(`{"a":1}`))
	if con != FirmarWebhook("s3creto", "1700000000", []byte(`{"a":1}`))+","+esperada {
		t.Fatalf("FirmarWebhookConV2 debía ser v1=…,v2=…: %s", con)
	}
}

func TestFirmaValidaV2Regla(t *testing.T) {
	const secreto, viejo, id, ts = "nuevo-secreto", "viejo-secreto", "wh-abc_123", "1700000000"
	cuerpo := []byte(`{"id":"wh-abc_123","evento":"cliente.actualizado","payload":{}}`)
	v1 := FirmarWebhook(secreto, ts, cuerpo)
	v2 := FirmarWebhookV2(secreto, id, ts, cuerpo)
	v1Vieja := FirmarWebhook(viejo, ts, cuerpo)
	v2Vieja := FirmarWebhookV2(viejo, id, ts, cuerpo)
	v2Otro := FirmarWebhookV2(secreto, "wh-otro", ts, cuerpo)
	for _, c := range []struct {
		nombre, cabecera string
		valida           bool
	}{
		{"v2 válida sola", v2, true},
		{"v1 y v2 válidas", v1 + "," + v2, true},
		{"v2 inválida con v1 válida", v1 + ",v2=00ff", false},
		{"v2 de otro id con v1 válida", v1 + "," + v2Otro, false},
		{"v2 no hexadecimal con v1 válida", v1 + ",v2=zz", false},
		{"v2 vacía con v1 válida", v1 + ",v2=", false},
		{"rotación: v2 vieja y v2 nueva", v1Vieja + "," + v1 + "," + v2Vieja + "," + v2, true},
		{"rotación: v2 nueva y v2 vieja", v2 + "," + v2Vieja, true},
		{"rotación: solo la v2 vieja", v1 + "," + v2Vieja, false},
		{"con espacios", " " + v1 + " , " + v2 + " ", true},
		{"sin v2: v1 válida", v1, true},
		{"sin v2: rotación v1", "v1=00ff," + v1, true},
		{"sin v2: v1 inválida", "v1=00ff", false},
		{"sin v2: v1 vieja", v1Vieja, false},
		{"vacía", "", false},
		{"versión desconocida", "v3=" + strings.TrimPrefix(v2, "v2="), false},
	} {
		if got := FirmaValidaV2(secreto, c.cabecera, id, ts, cuerpo); got != c.valida {
			t.Errorf("%s: FirmaValidaV2 = %v, esperaba %v", c.nombre, got, c.valida)
		}
	}
	// La v2 cubre el id: la misma firma con otro X-Webhook-Id no vale.
	if FirmaValidaV2(secreto, v2, "wh-otro", ts, cuerpo) {
		t.Error("la v2 debía cubrir X-Webhook-Id")
	}
	// Y la hora y el cuerpo, como la v1.
	if FirmaValidaV2(secreto, v2, id, "1700000001", cuerpo) || FirmaValidaV2(secreto, v2, id, ts, append(cuerpo, ' ')) {
		t.Error("la v2 debía cubrir la hora y el cuerpo")
	}
	// FirmaValida (receptor sin v2, como Horus) no cambia: ignora las v2 y basta una v1.
	if !FirmaValida(secreto, v1+",v2=00ff", ts, cuerpo) || FirmaValida(secreto, v2, ts, cuerpo) {
		t.Error("FirmaValida debía seguir siendo solo v1")
	}
}

func TestFirmaV2IdInvalido(t *testing.T) {
	const secreto, ts = "s", "1700000000"
	cuerpo := []byte(`{}`)
	largo := strings.Repeat("a", 201)
	for _, c := range []struct{ nombre, id string }{
		{"con punto", "wh.1"},
		{"vacío", ""},
		{"201 caracteres", largo},
		{"no ASCII", "wh-ñ"},
		{"con espacio", "wh 1"},
		{"con tabulador", "wh\t1"},
		{"control", "wh\x7f"},
	} {
		if IDWebhookV2Valido(c.id) {
			t.Errorf("%s: IDWebhookV2Valido(%q) debía ser false", c.nombre, c.id)
		}
		// Aunque la firma esté bien calculada sobre ese id, la v2 nunca es válida (y la v1 no la salva).
		cabecera := FirmarWebhook(secreto, ts, cuerpo) + "," + FirmarWebhookV2(secreto, c.id, ts, cuerpo)
		if FirmaValidaV2(secreto, cabecera, c.id, ts, cuerpo) {
			t.Errorf("%s: la v2 con un id inválido no debía valer", c.nombre)
		}
	}
	for _, id := range []string{"a", strings.Repeat("z", 200), "wh-1_A~!#$%&'*+/=?^`{|}-", "12345"} {
		if !IDWebhookV2Valido(id) {
			t.Errorf("IDWebhookV2Valido(%q) debía ser true", id)
		}
		if !FirmaValidaV2(secreto, FirmarWebhookV2(secreto, id, ts, cuerpo), id, ts, cuerpo) {
			t.Errorf("la v2 con el id %q debía valer", id)
		}
	}
	// El id que genera Iris para sus webhooks (UUID) cumple el formato: no lleva ".".
	for range 100 {
		id := uuid.Must(uuid.NewV7()).String()
		if !IDWebhookV2Valido(id) || strings.Contains(id, ".") {
			t.Fatalf("el UUID %q debía servir para la v2", id)
		}
	}
}
