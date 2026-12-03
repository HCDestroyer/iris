package mensajeria_test

import (
	"fmt"
	"net/http"
	"strings"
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
		// Un tercero que pide una persona también cuenta (pasar de más es lo seguro).
		"mi hijo quiere hablar con alguien humano jaja":      true,
		"Mi mamá necesita hablar con un asesor":              true,
		"mi esposa quiere que la pasen con un agente":        true,
		"Mi jefe dice que quiere hablar con un humano":       true,
		"mis papás quieren hablar con una persona, inútiles": true,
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
		{"te atiende el equipo de Ventas", "", false},
		{"te atiende Atención al cliente", "", false},
		{"Iri te saluda con gusto", "Iri", false},
		{"Hola te saluda el equipo de {empresa}", "", false},
		{"Aquí te dejo nuestro horario.", "", false},
		{"te atiende Carlos de {empresa}", "", true},
		{"te atiende el licenciado Carlos", "", true},
		{"aquí Carlos para ayudarte", "", true},
		{"Carlos te saluda", "", true},
		{"Soy {asistente} y te pido respeto.", "Iri", false},
		{"Hola, soy {asistente}, tu asesora virtual", "", true},
		{"Hola, soy {asistente}, tu asesor virtual", "Iri", true},
		{"Hola, te atiende Carlos, tu asesor.", "", true},
		{"Te atiende Carlos Pérez", "", true},
		{"Soy Carla y te ayudo", "Iri", true},
		{"Gracias, soy tu asesora del equipo.", "", true},
		{"No soy un bot.", "", true},
	} {
		if got := mensajeria.PresentaComoPersona(c.texto, c.nombre, ""); got != c.persona {
			t.Errorf("presentaComoPersona(%q, %q) = %v", c.texto, c.nombre, got)
		}
	}
	// El nombre real de la empresa activa vale como {empresa}; otro nombre, no. Un área con «técnico»
	// detrás no es un rol de persona.
	for _, c := range []struct {
		texto, empresa string
		persona        bool
	}{
		{"Te saluda TurboNet", "TurboNet", false},
		{"¡Hola! Te saluda Claro Hogar", "Claro Hogar", false},
		{"Te saluda Internet Rápido", "Internet Rápido", false},
		{"Te saluda TurboNet", "Claro Hogar", true},
		{"Te saluda Internet Rápido", "", true},
		{"Te atiende Soporte Técnico", "", false},
		{"Te atiende Soporte Técnico de TurboNet", "TurboNet", false},
		{"Te atiende el técnico Carlos", "", true},
	} {
		if got := mensajeria.PresentaComoPersona(c.texto, "", c.empresa); got != c.persona {
			t.Errorf("presentaComoPersona(%q, empresa %q) = %v", c.texto, c.empresa, got)
		}
	}
}

// R4. Un tercero que pide una persona (un familiar del titular) también pasa, aunque en el mismo turno
// falte el respeto y la política sea pedir respeto y cerrar: nunca cierra.
func TestPersonalidadReverificacionTerceroPidePersona(t *testing.T) {
	x := bandejaPersonalidad(t)
	x.autonomo("siempre_primero", map[string]any{"maxTurnos": 20, "perfiles": []any{perfilEstilo(nil, map[string]any{"politica": "limite_y_cerrar", "quejas": "pasar"})}})
	num := numeroCliente()
	c := x.turno(num, "wamid.tp1", "Son unos inútiles", "Planes y precios", llama("falta_de_respeto", `{"gravedad": "leve"}`))
	conv := cid(c)
	c = x.turno(num, "wamid.tp2", "mi esposa quiere hablar con una persona, inútiles", "Planes y precios", llama("falta_de_respeto", `{"gravedad": "leve"}`))
	x.exigirPaso(c, "cliente_lo_pidio")
	if c["estado"] == "resuelta" || x.contar(`SELECT count(*) FROM integracion.outbox WHERE evento = 'asistente.conversacion_cerrada' AND payload->>'conversacion_id' = $1`, conv) != 0 {
		t.Fatal("cerró aunque un familiar pidió una persona")
	}
}

// R5. Al guardar: el nombre de la empresa activa escrito tal cual vale; otro nombre da 422 y el motivo
// dice que se use {empresa}.
func TestPersonalidadReverificacionNombreEmpresa(t *testing.T) {
	x := bandejaPersonalidad(t)
	x.autonomo("siempre_primero", nil)
	x.exigir(x.ajustes(map[string]any{"perfiles": []any{perfilEstilo(personalidadBase(map[string]any{"saludo": "¡Hola! Te saluda Empresa 1"}), nil)}}), http.StatusOK)
	x.exigir(x.ajustes(map[string]any{"perfiles": []any{perfilEstilo(personalidadBase(map[string]any{"saludo": "Te atiende Soporte Técnico"}), nil)}}), http.StatusOK)
	r := x.ajustes(map[string]any{"perfiles": []any{perfilEstilo(personalidadBase(map[string]any{"saludo": "Te saluda TurboNet"}), nil)}})
	x.exigir(r, http.StatusUnprocessableEntity)
	if e := fmt.Sprint(r.cuerpo["errors"]); !strings.Contains(e, "personalidad.saludo") || !strings.Contains(e, "Si es el nombre de la empresa, usa {empresa}") {
		t.Fatalf("422 sin el motivo: %v", r.cuerpo)
	}
}
