package apariencia_test

import (
	"bytes"
	"errors"
	"strings"
	"testing"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/apariencia"
)

const logoLimpio = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><defs><linearGradient id="g"><stop offset="0" stop-color="#4f46e5"/></linearGradient></defs><rect width="32" height="32" rx="9" fill="url(#g)"/><path d="M6 22a10 10 0 0 1 20 0" stroke="#fff"/></svg>`

// Lo que no puede sobrevivir al saneado, en ninguna forma.
var prohibidoEnSalida = []string{"script", "onload", "onerror", "onclick", "onbegin", "foreignobject", "javascript", "iframe", "<image",
	"<style", "@import", "<a ", "<set", "<animate", "http://evil", "https://evil", "//evil", "data:", "expression", "<!", "<?", "xlink", "alert"}

func revisarSalida(t *testing.T, nombre string, salida []byte) {
	t.Helper()
	l := strings.ToLower(string(salida))
	for _, p := range prohibidoEnSalida {
		if strings.Contains(l, p) {
			t.Errorf("%s: la salida conserva %q:\n%s", nombre, p, salida)
		}
	}
}

func TestSanearSVGQuitaXSS(t *testing.T) {
	casos := map[string]string{
		"script":            `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect width="1" height="1"/></svg>`,
		"script con cdata":  `<svg xmlns="http://www.w3.org/2000/svg"><script><![CDATA[alert(1)]]></script></svg>`,
		"script xlink":      `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><script xlink:href="https://evil.example/x.js"/></svg>`,
		"onload raíz":       `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect/></svg>`,
		"onload mayúsculas": `<svg xmlns="http://www.w3.org/2000/svg"><rect OnLoad="alert(1)" onError="alert(1)"/></svg>`,
		"onclick":           `<svg xmlns="http://www.w3.org/2000/svg"><g onclick="alert(1)"><circle r="2"/></g></svg>`,
		"foreignObject":     `<svg xmlns="http://www.w3.org/2000/svg"><foreignObject width="10" height="10"><body xmlns="http://www.w3.org/1999/xhtml"><iframe src="javascript:alert(1)"></iframe></body></foreignObject></svg>`,
		"style":             `<svg xmlns="http://www.w3.org/2000/svg"><style>@import url(https://evil.example/a.css); rect{fill:red}</style><rect/></svg>`,
		"image externa":     `<svg xmlns="http://www.w3.org/2000/svg"><image href="https://evil.example/x.png" width="10" height="10"/></svg>`,
		"image data":        `<svg xmlns="http://www.w3.org/2000/svg"><image href="data:image/svg+xml;base64,PHN2Zz48c2NyaXB0PmFsZXJ0KDEpPC9zY3JpcHQ+PC9zdmc+"/></svg>`,
		"enlace":            `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><a xlink:href="javascript:alert(1)"><text>clic</text></a></svg>`,
		"use externo":       `<svg xmlns="http://www.w3.org/2000/svg"><use href="https://evil.example/s.svg#x"/></svg>`,
		"use xlink externo": `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><use xlink:href="//evil.example/s.svg#x"/></svg>`,
		"use javascript":    `<svg xmlns="http://www.w3.org/2000/svg"><use href="javascript:alert(1)"/></svg>`,
		"set href":          `<svg xmlns="http://www.w3.org/2000/svg"><a><set attributeName="href" to="javascript:alert(1)"/><text>x</text></a></svg>`,
		"animate":           `<svg xmlns="http://www.w3.org/2000/svg"><rect><animate attributeName="x" onbegin="alert(1)" values="javascript:alert(1)"/></rect></svg>`,
		"fill url externa":  `<svg xmlns="http://www.w3.org/2000/svg"><rect fill="url(https://evil.example/x.svg#g)"/></svg>`,
		"style url externa": `<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:url( 'https://evil.example/x' )"/></svg>`,
		"style escape css":  `<svg xmlns="http://www.w3.org/2000/svg"><rect style="background:\75\72\6c(https://evil.example)"/></svg>`,
		"style expression":  `<svg xmlns="http://www.w3.org/2000/svg"><rect style="width:expression(alert(1))"/></svg>`,
		"iframe suelto":     `<svg xmlns="http://www.w3.org/2000/svg"><iframe src="https://evil.example"/></svg>`,
		"comentario":        `<svg xmlns="http://www.w3.org/2000/svg"><!--[if IE]><script>alert(1)</script><![endif]--><rect/></svg>`,
		"instrucción":       `<?xml-stylesheet href="https://evil.example/a.css"?><svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>`,
		"otro namespace":    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:h="http://www.w3.org/1999/xhtml"><h:script>alert(1)</h:script><rect/></svg>`,
		"atributo ajeno":    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:ev="http://www.w3.org/2001/xml-events"><rect ev:event="click" ev:handler="javascript:alert(1)"/></svg>`,
	}
	for nombre, entrada := range casos {
		t.Run(nombre, func(t *testing.T) {
			salida, err := apariencia.SanearSVG([]byte(entrada))
			if err != nil {
				t.Fatalf("debió sanear, no rechazar: %v", err)
			}
			revisarSalida(t, nombre, salida)
			if !bytes.HasPrefix(salida, []byte(`<svg xmlns="http://www.w3.org/2000/svg"`)) {
				t.Fatalf("la raíz debe ser <svg> con su namespace: %s", salida)
			}
		})
	}
}

func TestSanearSVGRechaza(t *testing.T) {
	casos := map[string]string{
		"no es xml":           `hola`,
		"raíz html":           `<html><svg/></html>`,
		"raíz foreignObject":  `<foreignObject xmlns="http://www.w3.org/2000/svg"/>`,
		"doctype":             `<!DOCTYPE svg [<!ENTITY x "y">]><svg xmlns="http://www.w3.org/2000/svg">&x;</svg>`,
		"billion laughs":      `<!DOCTYPE l [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;&a;&a;">]><svg xmlns="http://www.w3.org/2000/svg"><text>&b;</text></svg>`,
		"entidad externa":     `<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg"><text>&x;</text></svg>`,
		"sin cerrar":          `<svg xmlns="http://www.w3.org/2000/svg"><rect>`,
		"dos raíces":          `<svg xmlns="http://www.w3.org/2000/svg"/><svg xmlns="http://www.w3.org/2000/svg"/>`,
		"utf-16 declarado":    `<?xml version="1.0" encoding="UTF-16"?><svg xmlns="http://www.w3.org/2000/svg"/>`,
		"no utf-8":            "<svg xmlns=\"http://www.w3.org/2000/svg\"><text>\xff\xfe</text></svg>",
		"profundidad abusiva": strings.Repeat("<g>", 200) + strings.Repeat("</g>", 200),
	}
	casos["profundidad abusiva"] = `<svg xmlns="http://www.w3.org/2000/svg">` + casos["profundidad abusiva"] + `</svg>`
	for nombre, entrada := range casos {
		t.Run(nombre, func(t *testing.T) {
			if _, err := apariencia.SanearSVG([]byte(entrada)); !errors.Is(err, apariencia.ErrSVGInvalido) {
				t.Fatalf("debió rechazar, error %v", err)
			}
		})
	}
}

func TestSanearSVGConservaElDibujo(t *testing.T) {
	salida, err := apariencia.SanearSVG([]byte("\xef\xbb\xbf<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n" + logoLimpio))
	if err != nil {
		t.Fatal(err)
	}
	for _, debe := range []string{`viewBox="0 0 32 32"`, `<linearGradient id="g">`, `stop-color="#4f46e5"`, `fill="url(#g)"`, `d="M6 22a10 10 0 0 1 20 0"`, `</svg>`} {
		if !strings.Contains(string(salida), debe) {
			t.Errorf("se perdió %q:\n%s", debe, salida)
		}
	}
	// El href interno (#id) se conserva; xlink:href pasa a href.
	conUse, err := apariencia.SanearSVG([]byte(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><defs><path id="p" d="M0 0"/></defs><use xlink:href="#p"/><text x="1">A &amp; B &lt;3</text></svg>`))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(conUse), `<use href="#p">`) || !strings.Contains(string(conUse), `A &amp; B &lt;3`) {
		t.Fatalf("href interno o texto escapado mal: %s", conUse)
	}
	// Idempotente: sanear lo saneado no cambia nada.
	otra, err := apariencia.SanearSVG(salida)
	if err != nil || !bytes.Equal(otra, salida) {
		t.Fatalf("no es idempotente: %v\n%s\n%s", err, salida, otra)
	}
}

func TestDetectarTipoPorFirma(t *testing.T) {
	casos := map[string]string{
		"\x89PNG\r\n\x1a\nresto":           "image/png",
		"\xff\xd8\xff\xe0resto":            "image/jpeg",
		"RIFF\x00\x00\x00\x00WEBPVP8 rest": "image/webp",
		"  <?xml version=\"1.0\"?><svg/>":  "image/svg+xml",
		"<svg xmlns='x'/>":                 "image/svg+xml",
		"GIF89a":                           "",
		"<html><body>hola</body></html>":   "",
		"%PDF-1.7":                         "",
		"RIFF\x00\x00\x00\x00WAVEfmt ":     "",
	}
	for entrada, esperado := range casos {
		if got := apariencia.DetectarTipo([]byte(entrada)); got != esperado {
			t.Errorf("%q: %q, esperado %q", entrada, got, esperado)
		}
	}
}
