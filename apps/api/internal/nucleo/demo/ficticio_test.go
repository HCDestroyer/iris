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

func TestRechazarFicticioSiempre(t *testing.T) {
	if err := demo.RechazarFicticio("whatsapp", "+447700900123"); !errors.Is(err, demo.ErrDestinoFicticio) {
		t.Fatalf("un teléfono ficticio se rechaza siempre, vino %v", err)
	}
	if err := demo.RechazarFicticio("correo", "ana@argos-demo.invalid"); !errors.Is(err, demo.ErrDestinoFicticio) {
		t.Fatalf("un correo ficticio se rechaza siempre, vino %v", err)
	}
	if err := demo.RechazarFicticio("whatsapp", "+50255123344"); err != nil {
		t.Fatalf("un destino real pasa: %v", err)
	}
}
