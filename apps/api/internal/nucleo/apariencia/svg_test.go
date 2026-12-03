package apariencia_test

import (
	"bytes"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/apariencia"
)

const logoLimpio = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><defs><linearGradient id="g"><stop offset="0" stop-color="#4f46e5"/></linearGradient></defs><rect width="32" height="32" rx="9" fill="url(#g)"/><path d="M6 22a10 10 0 0 1 20 0" stroke="#fff"/></svg>`

// Lo que no puede sobrevivir al saneado, en ninguna forma.
var prohibidoEnSalida = []string{"script", "onload", "onerror", "onclick", "onbegin", "foreignobject", "javascript", "iframe", "<image",
	"<style", "@import", "<a ", "<set", "<animate", "http://evil", "https://evil", "//evil", "data:", "expression", "<!", "<?", "xlink", "alert",
	"image-set", "cross-fade", "image(", "src(", "element(", "paint(", "attr("}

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
		// Funciones CSS que cargan algo: fuera por lista permitida (no por lista prohibida).
		"image-set":         `<svg xmlns="http://www.w3.org/2000/svg"><rect style="background:image-set('https://evil.example/x.png' 1x)"/></svg>`,
		"webkit-image-set":  `<svg xmlns="http://www.w3.org/2000/svg"><rect style="background:-webkit-image-set(url(#a) 1x, 'https://evil.example/x.png' 2x)"/></svg>`,
		"cross-fade":        `<svg xmlns="http://www.w3.org/2000/svg"><rect style="background:cross-fade('https://evil.example/a.png', 'https://evil.example/b.png', 50%)"/></svg>`,
		"image()":           `<svg xmlns="http://www.w3.org/2000/svg"><rect style="background:image('https://evil.example/x.png')"/></svg>`,
		"src()":             `<svg xmlns="http://www.w3.org/2000/svg"><rect style="background:src('https://evil.example/x.png')"/></svg>`,
		"element()":         `<svg xmlns="http://www.w3.org/2000/svg"><rect style="background:element(#x)"/></svg>`,
		"función en fill":   `<svg xmlns="http://www.w3.org/2000/svg"><rect fill="image-set('https://evil.example/x.png' 1x)"/></svg>`,
		"función futura":    `<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:paint(x); stroke:attr(href)"/></svg>`,
		"url con espacios":  `<svg xmlns="http://www.w3.org/2000/svg"><rect fill="url (https://evil.example/x)" style="fill: URL( 'https://evil.example/y' )"/></svg>`,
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
	// Las funciones permitidas se conservan: colores, cálculos, variables y transformaciones.
	conFunciones, err := apariencia.SanearSVG([]byte(`<svg xmlns="http://www.w3.org/2000/svg"><g transform="translate(10 20) rotate(45) scale(2)"><rect fill="rgb(79, 70, 229)" style="stroke:rgba(0,0,0,.5);stroke-width:calc(1px + 2px);fill:url(#g)"/></g></svg>`))
	if err != nil {
		t.Fatal(err)
	}
	for _, debe := range []string{`transform="translate(10 20) rotate(45) scale(2)"`, `fill="rgb(79, 70, 229)"`, `style="stroke:rgba(0,0,0,.5);stroke-width:calc(1px + 2px);fill:url(#g)"`} {
		if !strings.Contains(string(conFunciones), debe) {
			t.Errorf("se perdió %q:\n%s", debe, conFunciones)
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

// bombaDeUse arma «niveles» de grupos, cada uno con «porNivel» <use> al anterior: porNivel^niveles
// figuras (10^12 con 12 niveles de 10), en unos pocos KB.
func bombaDeUse(niveles, porNivel int) string {
	var b strings.Builder
	b.WriteString(`<svg xmlns="http://www.w3.org/2000/svg"><defs><path id="l0" d="M0 0h1v1z"/>`)
	for n := 1; n <= niveles; n++ {
		fmt.Fprintf(&b, `<g id="l%d">`, n)
		for range porNivel {
			fmt.Fprintf(&b, `<use href="#l%d"/>`, n-1)
		}
		b.WriteString(`</g>`)
	}
	fmt.Fprintf(&b, `</defs><use href="#l%d"/></svg>`, niveles)
	return b.String()
}

func TestSanearSVGCortaLaBombaDeUse(t *testing.T) {
	casos := map[string]string{
		// 10^12 figuras: 121 <use> y anidados.
		"10^12": bombaDeUse(12, 10),
		// Bajo el tope de 64 <use> (60), pero 10^6 por la anidación.
		"anidados bajo el tope": bombaDeUse(6, 10),
		// Un solo nivel de anidación ya basta para rechazar.
		"use a un grupo con use": `<svg xmlns="http://www.w3.org/2000/svg"><defs><rect id="a" width="1" height="1"/><g id="b"><use href="#a"/></g></defs><use href="#b"/></svg>`,
		// Apuntar a otro <use>.
		"use a un use": `<svg xmlns="http://www.w3.org/2000/svg"><defs><rect id="a" width="1" height="1"/><use id="b" href="#a"/></defs><use href="#b"/></svg>`,
		// Indirecto: el grupo pinta con un patrón que tiene <use> dentro.
		"use a un patrón con use": `<svg xmlns="http://www.w3.org/2000/svg"><defs><rect id="a" width="1" height="1"/><pattern id="p" width="2" height="2"><use href="#a"/><use href="#a"/></pattern><g id="b"><rect width="9" height="9" fill="url(#p)"/></g></defs><use href="#b"/></svg>`,
		// Un ciclo (que se apunta a sí mismo).
		"ciclo": `<svg xmlns="http://www.w3.org/2000/svg"><g id="a"><use href="#a"/></g></svg>`,
		// Más de 64 <use> planos.
		"65 use": `<svg xmlns="http://www.w3.org/2000/svg"><defs><rect id="a" width="1" height="1"/></defs>` + strings.Repeat(`<use href="#a"/>`, 65) + `</svg>`,
	}
	for nombre, entrada := range casos {
		t.Run(nombre, func(t *testing.T) {
			if _, err := apariencia.SanearSVG([]byte(entrada)); !errors.Is(err, apariencia.ErrSVGInvalido) {
				t.Fatalf("debió rechazar (%d bytes), error %v", len(entrada), err)
			}
		})
	}
	if n := len(bombaDeUse(12, 10)); n > 3000 {
		t.Fatalf("la bomba de la revisión pesa unos 2,3 KB; esta %d", n)
	}
	// Lo normal sigue pasando: hasta 64 <use> a figuras sin <use>, y un patrón sin <use>.
	bien := `<svg xmlns="http://www.w3.org/2000/svg"><defs><path id="a" d="M0 0h1v1z"/><pattern id="p" width="2" height="2"><use href="#a"/></pattern><g id="b"><rect fill="url(#p)"/></g></defs>` +
		strings.Repeat(`<use href="#a"/>`, 62) + `<use href="#nadie"/></svg>`
	if _, err := apariencia.SanearSVG([]byte(bien)); err != nil {
		t.Fatalf("64 <use> simples: %v", err)
	}
}

// Ids repetidos: el navegador resuelve #x al primero; la revisión de <use> miraba el último. Con 7
// niveles de 9 <use> (63) y luego 7 <g> vacíos con los mismos ids, 64 <use> daban 9^7 figuras.
func TestSanearSVGRechazaIdsRepetidos(t *testing.T) {
	var b strings.Builder
	b.WriteString(`<svg xmlns="http://www.w3.org/2000/svg"><defs><path id="l0" d="M0 0h1v1z"/>`)
	for n := 1; n <= 7; n++ {
		fmt.Fprintf(&b, `<g id="l%d">`, n)
		for range 9 {
			fmt.Fprintf(&b, `<use href="#l%d"/>`, n-1)
		}
		b.WriteString(`</g>`)
	}
	for n := 1; n <= 7; n++ {
		fmt.Fprintf(&b, `<g id="l%d"/>`, n)
	}
	b.WriteString(`</defs><use href="#l7"/></svg>`)
	casos := map[string]string{
		"bomba con ids repetidos (9^7)": b.String(),
		"repetidos sin <use>":           `<svg xmlns="http://www.w3.org/2000/svg"><rect id="a"/><circle id="a" r="1"/></svg>`,
		"repetido con espacios":         `<svg xmlns="http://www.w3.org/2000/svg"><rect id="a"/><circle id=" a " r="1"/></svg>`,
		"repetido como xml:id":          `<svg xmlns="http://www.w3.org/2000/svg"><rect id="a"/><circle xml:id="a" r="1"/></svg>`,
		"xml:id e id en dos elementos":  `<svg xmlns="http://www.w3.org/2000/svg"><g xml:id="b"><rect/></g><g id="b"/></svg>`,
	}
	for nombre, entrada := range casos {
		t.Run(nombre, func(t *testing.T) {
			if _, err := apariencia.SanearSVG([]byte(entrada)); !errors.Is(err, apariencia.ErrSVGInvalido) {
				t.Fatalf("debió rechazar: %v", err)
			}
		})
	}
	// Un id repetido dentro de algo que se quita (un <script>) no cuenta: no llega al archivo.
	if _, err := apariencia.SanearSVG([]byte(`<svg xmlns="http://www.w3.org/2000/svg"><rect id="a"/><foreignObject><div xmlns="http://www.w3.org/1999/xhtml" id="a"/></foreignObject></svg>`)); err != nil {
		t.Fatalf("un id dentro de lo quitado: %v", err)
	}
	// Y como archivo subido, el error es svg_invalido.
	if _, err := apariencia.PrepararArchivo(apariencia.UsoLogo, []byte(casos["repetidos sin <use>"])); codigoDe(err) != "svg_invalido" {
		t.Fatalf("al subir: %v", err)
	}
}

// webp arma un encabezado WebP del bloque dado con los bytes de datos del bloque.
func webp(bloque string, datos []byte) []byte {
	b := append([]byte("RIFF\x00\x00\x00\x00WEBP"+bloque+"\x00\x00\x00\x00"), datos...)
	return append(b, make([]byte, 32)...)
}

func codigoDe(err error) string {
	var p *nucleo.Problema
	if errors.As(err, &p) {
		return p.Codigo()
	}
	return fmt.Sprint(err)
}

func TestWebPTopeDeLado(t *testing.T) {
	lados := func(ancho, alto int) []byte { // VP8X: banderas y lienzo - 1 en 24 bits
		a, h := ancho-1, alto-1
		return []byte{0, 0, 0, 0, byte(a), byte(a >> 8), byte(a >> 16), byte(h), byte(h >> 8), byte(h >> 16)}
	}
	vp8l := func(ancho, alto int) []byte {
		v := uint32(ancho-1) | uint32(alto-1)<<14
		return []byte{0x2f, byte(v), byte(v >> 8), byte(v >> 16), byte(v >> 24)}
	}
	vp8 := func(ancho, alto int) []byte {
		return []byte{0, 0, 0, 0x9d, 0x01, 0x2a, byte(ancho), byte(ancho >> 8), byte(alto), byte(alto >> 8)}
	}
	casos := []struct {
		nombre string
		datos  []byte
		codigo string
	}{
		{"VP8X 16383×16383", webp("VP8X", lados(16383, 16383)), "imagen_demasiado_grande"},
		{"VP8X 8193×10", webp("VP8X", lados(8193, 10)), "imagen_demasiado_grande"},
		{"VP8L 9000×20", webp("VP8L", vp8l(9000, 20)), "imagen_demasiado_grande"},
		{"VP8 20×16383", webp("VP8 ", vp8(20, 16383)), "imagen_demasiado_grande"},
		{"VP8L sin firma", webp("VP8L", []byte{0, 1, 2, 3, 4}), "imagen_invalida"},
		{"VP8 sin código de inicio", webp("VP8 ", []byte{0, 0, 0, 1, 2, 3, 10, 0, 10, 0}), "imagen_invalida"},
	}
	for _, c := range casos {
		if _, err := apariencia.PrepararArchivo(apariencia.UsoFondo, c.datos); codigoDe(err) != c.codigo {
			t.Errorf("%s: %v, esperado %s", c.nombre, err, c.codigo)
		}
	}
	for _, bien := range [][]byte{webp("VP8X", lados(8192, 8192)), webp("VP8L", vp8l(64, 64)), webp("VP8 ", vp8(1920, 1080))} {
		if a, err := apariencia.PrepararArchivo(apariencia.UsoFondo, bien); err != nil || a.Mime != "image/webp" {
			t.Errorf("%q: %v", bien[12:16], err)
		}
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
