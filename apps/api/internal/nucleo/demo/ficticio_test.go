package demo_test

import (
	"errors"
	"testing"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
)

func TestDatosFicticios(t *testing.T) {
	for _, c := range []struct {
		dato string
		f    func(string) bool
		es   bool
	}{
		{"+44 7700 900123", demo.TelefonoFicticio, true},
		{"+447700900999", demo.TelefonoFicticio, true},
		{"+44 20 7946 0000", demo.TelefonoFicticio, true},
		{"0044 121 496 0555", demo.TelefonoFicticio, true},
		{"+447700901000", demo.TelefonoFicticio, false},  // fuera del bloque
		{"+4477009001234", demo.TelefonoFicticio, false}, // un dígito de más
		{"+502 5512 3344", demo.TelefonoFicticio, false},
		{"ana@argos-demo.invalid", demo.CorreoFicticio, true},
		{"Ana <tecnico01@iris.argos-demo.invalid>", demo.CorreoFicticio, true},
		{"x@example.com", demo.CorreoFicticio, true},
		{"ana@kns.gt", demo.CorreoFicticio, false},
		{"ana@invalid.gt", demo.CorreoFicticio, false},
		{"9912345-6", demo.NITFicticio, true},
		{"1234567-9", demo.NITFicticio, false},
		{"1234 56789 0199", demo.CUIFicticio, true},
		{"1234 56789 0101", demo.CUIFicticio, false},
	} {
		if got := c.f(c.dato); got != c.es {
			t.Errorf("%q: ficticio = %v, esperaba %v", c.dato, got, c.es)
		}
	}
}

func TestBloquearDestino(t *testing.T) {
	defer demo.Fijar(false)()
	if err := demo.BloquearDestino("whatsapp", "+447700900123"); !errors.Is(err, demo.ErrDestinoFicticio) {
		t.Fatalf("un destino ficticio se rechaza siempre, también sin marca de demo: %v", err)
	}
	if err := demo.BloquearDestino("whatsapp", "+50255123344"); err != nil {
		t.Fatalf("sin marca, un destino real pasa: %v", err)
	}
	demo.Fijar(true)
	if err := demo.BloquearDestino("whatsapp", "+447700900123"); !errors.Is(err, demo.ErrDestinoFicticio) {
		t.Fatalf("un teléfono ficticio se niega como tal, vino %v", err)
	}
	if err := demo.BloquearDestino("correo", "ana@argos-demo.invalid"); !errors.Is(err, demo.ErrDestinoFicticio) {
		t.Fatalf("un correo ficticio se niega como tal, vino %v", err)
	}
	if err := demo.BloquearDestino("whatsapp", "+50255123344"); !errors.Is(err, demo.ErrEnvio) {
		t.Fatalf("un destino real se corta por el apagado general, vino %v", err)
	}
}
