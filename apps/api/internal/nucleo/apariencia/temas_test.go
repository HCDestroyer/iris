package apariencia_test

import (
	"math"
	"regexp"
	"testing"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/apariencia"
)

var hex6 = regexp.MustCompile(`^#[0-9a-f]{6}$`)

// Cada tema pasa 4,5:1 (WCAG AA, texto normal) en todo lo que pinta el panel con él:
//
//   - claro: el primario contra el blanco (texto blanco sobre el botón y el primario como texto sobre
//     la tarjeta) y contra el lienzo #F8F9FA; el hover igual; el texto (hover) sobre el relleno suave
//     (primario al 10 % sobre blanco);
//   - oscuro: el primario contra #0B0F1A (texto #0B0F1A sobre el botón y el primario como texto sobre
//     el lienzo) y contra la tarjeta #121828; el hover igual; el texto (hover) sobre el relleno suave
//     (primario al 14 % sobre la tarjeta).
func TestTemasContraste(t *testing.T) {
	if len(apariencia.Temas) != 7 {
		t.Fatalf("debe haber 7 temas, hay %d", len(apariencia.Temas))
	}
	if apariencia.Temas[0].Codigo != apariencia.TemaFabrica || apariencia.Temas[0].Claro != "#4f46e5" || apariencia.Temas[0].Oscuro != "#818cf8" {
		t.Fatalf("el primero debe ser el índigo de fábrica: %+v", apariencia.Temas[0])
	}
	vistos := map[string]bool{}
	for _, tm := range apariencia.Temas {
		if vistos[tm.Codigo] {
			t.Errorf("tema repetido %s", tm.Codigo)
		}
		vistos[tm.Codigo] = true
		for _, c := range []string{tm.Claro, tm.ClaroHover, tm.Oscuro, tm.OscuroHover} {
			if !hex6.MatchString(c) {
				t.Fatalf("%s: color %q no es #rrggbb en minúsculas", tm.Codigo, c)
			}
		}
		pares := []struct {
			que  string
			a, b string
		}{
			{"claro / blanco (botón y texto sobre la tarjeta)", tm.Claro, apariencia.Blanco},
			{"claro / lienzo #f8f9fa", tm.Claro, "#f8f9fa"},
			{"claro hover / blanco", tm.ClaroHover, apariencia.Blanco},
			{"texto claro / relleno suave", tm.ClaroHover, apariencia.Mezcla(tm.Claro, apariencia.Blanco, 0.10)},
			{"oscuro / #0b0f1a (botón y texto sobre el lienzo)", tm.Oscuro, apariencia.FondoOscuro},
			{"oscuro / tarjeta #121828", tm.Oscuro, "#121828"},
			{"oscuro hover / #0b0f1a", tm.OscuroHover, apariencia.FondoOscuro},
			{"texto oscuro / relleno suave", tm.OscuroHover, apariencia.Mezcla(tm.Oscuro, "#121828", 0.14)},
		}
		for _, p := range pares {
			if c := apariencia.Contraste(p.a, p.b); c < 4.5 {
				t.Errorf("%s: %s = %.2f:1 (< 4,5:1)", tm.Codigo, p.que, c)
			}
		}
		// El blanco sobre el primario oscuro no llega: por eso el texto sobre el botón oscuro es #0b0f1a.
		if c := apariencia.Contraste(tm.Oscuro, apariencia.FondoOscuro); c < apariencia.Contraste(tm.Oscuro, apariencia.Blanco) {
			t.Errorf("%s: en oscuro el texto sobre el botón debe ser #0b0f1a", tm.Codigo)
		}
	}
}

// Ningún tema se acerca a un teal (ni al cian del acento, que es fijo): su tono queda a más de 15°
// del teal 500 (#14b8a6, 173°) y fuera de 160°–200° (teal y cian).
func TestTemasSinTeal(t *testing.T) {
	teal, _ := apariencia.Tono("#14b8a6")
	for _, tm := range apariencia.Temas {
		for _, c := range []string{tm.Claro, tm.ClaroHover, tm.Oscuro, tm.OscuroHover} {
			tono, sat := apariencia.Tono(c)
			if sat < 0.25 {
				continue // gris (pizarra): sin tono que se confunda
			}
			if tono >= 160 && tono <= 200 {
				t.Errorf("%s: %s tiene tono %.1f°, en la zona del teal y el cian", tm.Codigo, c, tono)
			}
			if math.Abs(tono-teal) < 15 {
				t.Errorf("%s: %s queda a %.1f° del teal", tm.Codigo, c, math.Abs(tono-teal))
			}
		}
	}
}

func TestContrasteConocido(t *testing.T) {
	// Valores de docs/ui/guia.md «Contraste».
	if c := apariencia.Contraste("#4f46e5", "#ffffff"); math.Abs(c-6.29) > 0.01 {
		t.Fatalf("índigo / blanco = %.2f, esperado 6,29", c)
	}
	if c := apariencia.Contraste("#818cf8", "#0b0f1a"); math.Abs(c-6.41) > 0.01 {
		t.Fatalf("índigo 400 / #0b0f1a = %.2f, esperado 6,41", c)
	}
}
