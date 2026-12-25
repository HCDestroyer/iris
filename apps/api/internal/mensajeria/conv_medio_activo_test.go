package mensajeria_test

import (
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/google/uuid"

	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/adjuntos"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/servidor"
)

// B4: un documento que manda el cliente por WhatsApp con contenido activo (HTML, SVG, XML) se guarda
// como application/octet-stream y se descarga siempre como archivo, nunca en el navegador.

const htmlActivo = "<!DOCTYPE html><html><body><script>fetch('/api/v1/sesion')</script></body></html>"

func init() {
	mediosFalsos["medio-html"] = []byte(htmlActivo)
	mediosFalsos["medio-svg"] = []byte(`<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`)
}

func TestMimeDeBytesNeutralizaTiposActivos(t *testing.T) {
	for _, c := range []struct {
		datos, declarado, quiere string
	}{
		{htmlActivo, "text/html", "application/octet-stream"},
		{"<html>hola</html>", "image/jpeg", "application/octet-stream"},
		{`<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>`, "image/svg+xml", "application/octet-stream"},
		{`<?xml version="1.0"?><factura/>`, "application/xml", "application/octet-stream"},
		{"\xff\xd8\xff\xe0 foto", "image/jpeg", "image/jpeg"},
		{"%PDF-1.4\n%%EOF", "application/pdf", "application/pdf"},
		{"\x00\x01\x02", "audio/ogg", "audio/ogg"},
		{"\x00\x01\x02", "video/mp4", "video/mp4"},
		// Lo declarado nunca hace pasar algo por activo ni por imagen.
		{"\x00\x01\x02", "text/html", "application/octet-stream"},
		{"\x00\x01\x02", "audio/x+xml", "application/octet-stream"},
	} {
		if got := mensajeria.MimeDeBytes([]byte(c.datos), c.declarado); got != c.quiere {
			t.Errorf("MimeDeBytes(%q, %s) = %s; quería %s", c.datos[:min(len(c.datos), 20)], c.declarado, got, c.quiere)
		}
	}
}

func TestConvMedioActivoSeGuardaComoBinario(t *testing.T) {
	var alm adjuntos.Almacen
	b := nuevaBandeja(t, func(c *mensajeria.Config) { alm = c.Almacen })
	// La API con el módulo de adjuntos, para descargar como lo hace el panel.
	adj := adjuntos.Nuevo(adjuntos.Config{Almacen: alm})
	b.h, _ = servidor.Nuevo(servidor.Deps{BD: b.bd, Log: slog.New(slog.NewTextHandler(io.Discard, nil)), Version: "prueba",
		Idempotencia: nucleo.OpcionesIdempotencia{Omitir: mensajeria.IdempotenciaPropia}, Modulos: []func(huma.API){b.m.Registrar, adj.RegistrarRutas}})
	num := numeroCliente()
	for i, medio := range []string{"medio-html", "medio-svg"} {
		mime := map[string]string{"medio-html": "text/html", "medio-svg": "image/svg+xml"}[medio]
		b.webhook(b.mensajeCliente(num, "wamid.activo"+string(rune('a'+i)),
			`"type":"document","document":{"id":"`+medio+`","mime_type":"`+mime+`","filename":"factura.html"}`))
		c := b.conv(num)
		ms := b.mensajes(b.supervisor, cid(c))
		if err := b.m.DescargarMedio(b.ctx, uuid.MustParse(ms[len(ms)-1]["id"].(string)), false); err != nil {
			t.Fatal(err)
		}
		ms = b.mensajes(b.supervisor, cid(c))
		a := ms[len(ms)-1]["adjunto"].(map[string]any)
		if a["estado"] != "completo" || a["mime"] != "application/octet-stream" {
			t.Fatalf("%s: se guardó con un tipo activo: %v", medio, a)
		}
		req := httptest.NewRequest(http.MethodGet, adjuntos.RutaDescarga(uuid.MustParse(a["id"].(string))), nil)
		if p := b.supervisor; p.cookie != "" {
			req.AddCookie(&http.Cookie{Name: identidad.CookieSesion, Value: p.cookie})
		} else {
			req.Header.Set("Authorization", "Bearer "+p.token)
		}
		req.Header.Set(identidad.CabeceraEmpresa, "1")
		w := httptest.NewRecorder()
		b.h.ServeHTTP(w, req)
		h := w.Header()
		if w.Code != http.StatusOK || h.Get("Content-Type") != "application/octet-stream" ||
			!strings.HasPrefix(h.Get("Content-Disposition"), "attachment;") || h.Get("X-Content-Type-Options") != "nosniff" ||
			h.Get("Content-Security-Policy") != "default-src 'none'; sandbox" {
			t.Fatalf("%s: descarga: %d %v %s", medio, w.Code, h, w.Body.String())
		}
		if w.Body.String() != string(mediosFalsos[medio]) {
			t.Fatalf("%s: el contenido cambió", medio)
		}
	}
}
