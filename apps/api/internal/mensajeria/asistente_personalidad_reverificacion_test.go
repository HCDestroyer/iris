package mensajeria_test

import (
	"fmt"
	"testing"

	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria"
)

// Re-verificación de #326 (personalidad y trato, §17.12): un caso por hallazgo.

// R1. Una falta grave con pasar_a_persona por enojo (o sin respuesta) en la misma respuesta conserva la
// marca: etiqueta, nota de advertencia y grave: true. Con cliente_lo_pidio también, y sigue pasando.
func TestPersonalidadReverificacionGraveConPase(t *testing.T) {
	x := bandejaPersonalidad(t)
	x.autonomo("siempre_primero", map[string]any{"maxTurnos": 20, "perfiles": []any{perfilEstilo(nil, map[string]any{"politica": "limite_y_cerrar", "quejas": "pasar"})}})
	for i, motivo := range []string{"enojo", "sin_respuesta", "cliente_lo_pidio"} {
		c := x.turno(numeroCliente(), fmt.Sprintf("wamid.rg%d", i), "Sé dónde vives", "Planes y precios", pasoFalso{llamadas: []llamadaFalsa{
			{nombre: "pasar_a_persona", args: `{"motivo": "` + motivo + `", "resumen": "x"}`}, {nombre: "falta_de_respeto", args: `{"gravedad": "grave"}`}}})
		x.exigirPaso(c, motivo)
		conv := cid(c)
		if n := x.contar(`SELECT count(*) FROM mensajeria.conversacion_etiquetas ce JOIN mensajeria.etiquetas e ON e.id = ce.etiqueta_id
			WHERE ce.conversacion_id = $1 AND e.nombre = 'Amenaza o acoso'`, conv); n != 1 {
			t.Fatalf("%s: la conversación no quedó marcada", motivo)
		}
		if n := x.contar(`SELECT count(*) FROM integracion.outbox WHERE evento = 'asistente.paso_a_persona' AND payload->>'conversacion_id' = $1
			AND payload->>'grave' = 'true'`, conv); n != 1 {
			t.Fatalf("%s: paso_a_persona sin grave", motivo)
		}
		if n := x.contar(`SELECT count(*) FROM mensajeria.conversacion_mensajes WHERE conversacion_id = $1 AND direccion = 'nota'
			AND texto LIKE 'Atención: el asistente detectó amenazas graves%'`, conv); n != 1 {
			t.Fatalf("%s: sin la nota de advertencia", motivo)
		}
	}
}

// R2 y R3: el detector de «pide una persona» y el validador de los textos de estilo, en los dos sentidos.
func TestPersonalidadReverificacionReglas(t *testing.T) {
	for s, pide := range map[string]bool{
		"quiero que me atienda alguien de verdad, inútiles": true,
		"quiero hablar con alguien real":                    true,
		"¿me atiende alguien del equipo técnico mañana?":    false,
		"mi hijo quiere hablar con alguien humano jaja":     false,
	} {
		if mensajeria.PidePersona(s) != pide {
			t.Errorf("pidePersona(%q) = %v", s, !pide)
		}
	}
	for _, c := range []struct {
		texto, nombre string
		persona       bool
	}{
		{"Hola, como Cliente preferente tienes beneficios", "", false},
		{"Como Guatemaltecos, sabemos lo que es esperar.", "", false},
		{"Con gusto te atiende Soporte {empresa}", "", false},
		{"Si lo necesitas, un asesor te atenderá.", "", false},
		{"Soy {asistente} y te pido respeto.", "Iri", false},
		{"Hola, soy {asistente}, tu asesora virtual", "", true},
		{"Hola, soy {asistente}, tu asesor virtual", "Iri", true},
		{"Hola, te atiende Carlos, tu asesor.", "", true},
		{"Te atiende Carlos Pérez", "", true},
		{"Soy Carla y te ayudo", "Iri", true},
		{"Gracias, soy tu asesora del equipo.", "", true},
		{"No soy un bot.", "", true},
	} {
		if got := mensajeria.PresentaComoPersona(c.texto, c.nombre); got != c.persona {
			t.Errorf("presentaComoPersona(%q, %q) = %v", c.texto, c.nombre, got)
		}
	}
}
