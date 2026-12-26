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

// Redes de la prueba: el panel (proxy confiable) en loopback y la red del compose, cuyo gateway es la
// IP con la que llega todo el mundo cuando el proxy del host no está en IRIS_PROXIES_CONFIABLES.
var (
	proxiesPrueba = []netip.Prefix{netip.MustParsePrefix("127.0.0.0/8"), netip.MustParsePrefix("::1/128")}
	composePrueba = netip.MustParsePrefix("172.28.10.0/24")
)

// servidorEncuestas levanta la API real con el módulo dado detrás de un proxy confiable (loopback).
func servidorEncuestas(t *testing.T, m *soporte.Modulo) *clienteHTTP {
	t.Helper()
	h, _ := servidor.Nuevo(servidor.Deps{
		BD: pruebas.Pool(t), Identidad: ident, Version: "prueba", Log: slog.New(slog.NewTextHandler(io.Discard, nil)),
		Modulos: []func(huma.API){m.Registrar}, ProxiesConfiables: proxiesPrueba,
	})
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	return &clienteHTTP{t: t, base: srv.URL, http: srv.Client()}
}

func moduloEncuestasIP(t *testing.T, tope int64) *soporte.Modulo {
	t.Helper()
	m, _ := moduloEncuestas(t, time.Now(), func(c *soporte.ConfigEncuestas) {
		c.MaxFallidosPorIP = 3
		c.TopeFallidos = tope
		c.IPsSinLimite = append([]netip.Prefix{composePrueba}, proxiesPrueba...)
	})
	return m
}

func tokenNuevo(t *testing.T, m *soporte.Modulo, asunto string) string {
	t.Helper()
	ctx := como(t, agente(t), conEncuestas...)
	return tokenDe(t, m, ctx, encuestaDe(t, m, ctx, resolverNuevo(t, m, ctx, soporte.EntradaCrearTicket{Asunto: asunto}).ID))
}

const (
	rutaConsultar = "/api/v1/encuestas/publica/consultar"
	rutaResponder = "/api/v1/encuestas/publica/responder"
)

// M1: el freno cae sobre la IP que abusa (la real, detrás de un proxy confiable), solo cambia la
// respuesta de sus tokens inválidos, y un token válido entra siempre: con su IP excedida y con el
// tope global agotado.
func TestHTTPEncuestaPublicaLimitePorIP(t *testing.T) {
	m := moduloEncuestasIP(t, 9)
	c := servidorEncuestas(t, m)
	valido := tokenNuevo(t, m, "Límite por IP")
	invalido := map[string]any{"token": strings.Repeat("D", 43)}
	const abusa, otra, tercera = "203.0.113.50", "198.51.100.20", "192.0.2.77"

	// La IP que abusa: 404 hasta su máximo y después 429 con Retry-After.
	for range 3 {
		c.pedir(http.MethodPost, rutaConsultar, invalido, "X-Forwarded-For", abusa).problema(t, 404, "encuesta_no_encontrada")
	}
	r := c.pedir(http.MethodPost, rutaConsultar, invalido, "X-Forwarded-For", abusa)
	r.problema(t, 429, "demasiados_intentos")
	if r.h.Get("Retry-After") == "" {
		t.Fatal("429 por IP sin Retry-After")
	}
	// Un token sin forma de token desde la IP excedida: 429 sin abrir la transacción.
	c.pedir(http.MethodPost, rutaConsultar, map[string]any{"token": "corto"}, "X-Forwarded-For", abusa).problema(t, 429, "demasiados_intentos")
	// Mandar otra X-Forwarded-For a la izquierda no la libera: solo cuenta el salto que agregó el proxy.
	c.pedir(http.MethodPost, rutaConsultar, invalido, "X-Forwarded-For", otra+", "+abusa).problema(t, 429, "demasiados_intentos")
	// Con la IP excedida, un token válido entra igual.
	r = c.pedir(http.MethodPost, rutaConsultar, map[string]any{"token": valido}, "X-Forwarded-For", abusa)
	if r.status != http.StatusOK || r.cuerpo["estado"] != "pendiente" {
		t.Fatalf("token válido con la IP excedida: %d %s", r.status, r.crudo)
	}
	// Otra IP no paga lo de la primera: su inválido es 404.
	c.pedir(http.MethodPost, rutaConsultar, invalido, "X-Forwarded-For", otra).problema(t, 404, "encuesta_no_encontrada")

	// Agotar el tope global desde IPs distintas (ninguna llega a su máximo por IP).
	for i := range 6 {
		c.pedir(http.MethodPost, rutaConsultar, invalido, "X-Forwarded-For", fmt.Sprintf("198.51.100.%d", 101+i))
	}
	c.pedir(http.MethodPost, rutaConsultar, invalido, "X-Forwarded-For", tercera).problema(t, 429, "demasiados_intentos")
	// Con el tope global agotado, un token válido se responde igual.
	r = c.pedir(http.MethodPost, rutaResponder, map[string]any{"token": valido, "calificacion": 4}, "X-Forwarded-For", tercera)
	if r.status != http.StatusOK || r.cuerpo["estado"] != "respondida" {
		t.Fatalf("token válido con el tope global agotado: %d %s", r.status, r.crudo)
	}
	// La respuesta guarda la IP real, no la del proxy.
	var n int
	if err := pruebas.Pool(t).QueryRow(t.Context(), "SELECT count(*) FROM soporte.encuestas WHERE respondida_ip = $1", tercera).Scan(&n); err != nil || n < 1 {
		t.Fatalf("IP de la respuesta: %d %v", n, err)
	}
}

// Instalación con el proxy del host fuera de IRIS_PROXIES_CONFIABLES: el panel agrega el gateway del
// compose y esa es la IP que ve la API para todos. No identifica a nadie: no se cuenta ni corta, y
// ningún cliente detrás de ella queda bloqueado por lo que hagan los demás.
func TestHTTPEncuestaPublicaGatewayDelComposeNoSeLimita(t *testing.T) {
	m := moduloEncuestasIP(t, 1000)
	c := servidorEncuestas(t, m)
	valido := tokenNuevo(t, m, "Detrás del gateway")
	invalido := map[string]any{"token": strings.Repeat("E", 43)}
	const tras = "203.0.113.77, 172.28.10.1"
	for range 10 {
		c.pedir(http.MethodPost, rutaConsultar, invalido, "X-Forwarded-For", tras).problema(t, 404, "encuesta_no_encontrada")
	}
	c.pedir(http.MethodPost, rutaConsultar, map[string]any{"token": "corto"}, "X-Forwarded-For", tras).problema(t, 404, "encuesta_no_encontrada")
	r := c.pedir(http.MethodPost, rutaResponder, map[string]any{"token": valido, "calificacion": 5}, "X-Forwarded-For", "198.51.100.9, 172.28.10.1")
	if r.status != http.StatusOK || r.cuerpo["estado"] != "respondida" {
		t.Fatalf("cliente detrás del gateway: %d %s", r.status, r.crudo)
	}
}
