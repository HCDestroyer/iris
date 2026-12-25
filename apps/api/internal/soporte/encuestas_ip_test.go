package soporte_test

import (
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/servidor"
	"github.com/HCDestroyer/iris/apps/api/internal/soporte"
)

// M1: el freno de los enlaces públicos de encuesta cae sobre la IP que abusa (la real, detrás de
// un proxy confiable), no sobre todos; y un token válido entra aunque el tope global esté agotado.
func TestHTTPEncuestaPublicaLimitePorIP(t *testing.T) {
	m, _ := moduloEncuestas(t, time.Now(), func(c *soporte.ConfigEncuestas) {
		c.MaxFallidosPorIP = 3
		c.TopeFallidos = 5
	})
	h, _ := servidor.Nuevo(servidor.Deps{
		BD: pruebas.Pool(t), Identidad: ident, Version: "prueba", Log: slog.New(slog.NewTextHandler(io.Discard, nil)),
		Modulos: []func(huma.API){m.Registrar},
		// El panel hace de proxy: la conexión llega de loopback y la IP real va en X-Forwarded-For.
		ProxiesConfiables: []netip.Prefix{netip.MustParsePrefix("127.0.0.0/8"), netip.MustParsePrefix("::1/128")},
	})
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	c := &clienteHTTP{t: t, base: srv.URL, http: srv.Client()}

	ag := agente(t)
	ctx := como(t, ag, conEncuestas...)
	valido := tokenDe(t, m, ctx, encuestaDe(t, m, ctx, resolverNuevo(t, m, ctx, soporte.EntradaCrearTicket{Asunto: "Límite por IP"}).ID))
	invalido := map[string]any{"token": strings.Repeat("D", 43)}
	const abusa, otra, tercera = "203.0.113.50", "198.51.100.20", "192.0.2.77"

	// La IP que abusa: 404 hasta su máximo y después 429 con Retry-After, sin tocar la base.
	for range 3 {
		c.pedir(http.MethodPost, "/api/v1/encuestas/publica/consultar", invalido, "X-Forwarded-For", abusa).problema(t, 404, "encuesta_no_encontrada")
	}
	r := c.pedir(http.MethodPost, "/api/v1/encuestas/publica/consultar", map[string]any{"token": valido}, "X-Forwarded-For", abusa)
	r.problema(t, 429, "demasiados_intentos")
	if r.h.Get("Retry-After") == "" {
		t.Fatal("429 por IP sin Retry-After")
	}
	// Mandar otra X-Forwarded-For a la izquierda no la libera: solo cuenta el salto que agregó el proxy.
	c.pedir(http.MethodPost, "/api/v1/encuestas/publica/consultar", invalido, "X-Forwarded-For", otra+", "+abusa).problema(t, 429, "demasiados_intentos")

	// Otra IP entra con su token válido.
	r = c.pedir(http.MethodPost, "/api/v1/encuestas/publica/consultar", map[string]any{"token": valido}, "X-Forwarded-For", otra)
	if r.status != http.StatusOK || r.cuerpo["estado"] != "pendiente" {
		t.Fatalf("otra IP: %d %s", r.status, r.crudo)
	}

	// Agotar el tope global desde IPs distintas (ninguna llega a su máximo por IP).
	for i := range 6 {
		ip := fmt.Sprintf("198.51.100.%d", 101+i)
		c.pedir(http.MethodPost, "/api/v1/encuestas/publica/consultar", invalido, "X-Forwarded-For", ip)
	}
	c.pedir(http.MethodPost, "/api/v1/encuestas/publica/consultar", invalido, "X-Forwarded-For", tercera).problema(t, 429, "demasiados_intentos")
	// Con el tope global agotado, un token válido se responde igual.
	r = c.pedir(http.MethodPost, "/api/v1/encuestas/publica/responder", map[string]any{"token": valido, "calificacion": 4}, "X-Forwarded-For", tercera)
	if r.status != http.StatusOK || r.cuerpo["estado"] != "respondida" {
		t.Fatalf("token válido con el tope global agotado: %d %s", r.status, r.crudo)
	}
	// La respuesta guarda la IP real, no la del proxy.
	var n int
	if err := pruebas.Pool(t).QueryRow(t.Context(), "SELECT count(*) FROM soporte.encuestas WHERE respondida_ip = $1", tercera).Scan(&n); err != nil || n < 1 {
		t.Fatalf("IP de la respuesta: %d %v", n, err)
	}
}
