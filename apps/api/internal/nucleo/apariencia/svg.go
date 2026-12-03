package apariencia

import (
	"bytes"
	"encoding/xml"
	"errors"
	"io"
	"regexp"
	"strings"
	"unicode/utf8"
)

// Saneado de SVG por lista permitida: se vuelve a escribir el documento solo con los elementos y
// atributos de dibujo de abajo. Todo lo demás se quita con su contenido: <script>, <foreignObject>,
// <style>, <image>, <a>, las animaciones (<set> y <animate> pueden poner un href javascript:), los
// manejadores on*, los href que no son un ancla interna (#id) y cualquier url(…) que no apunte a un
// #id del mismo documento. Sin DOCTYPE ni entidades (el decodificador estricto de Go no las expande:
// una entidad propia es un error), sin instrucciones de proceso ni comentarios. Además, el archivo se
// sirve con Content-Security-Policy sandbox y nosniff, y el panel lo muestra con <img> (donde un SVG
// nunca ejecuta nada): el saneado es la primera barrera, no la única.

const (
	nsSVG   = "http://www.w3.org/2000/svg"
	nsXLink = "http://www.w3.org/1999/xlink"
	// Límites del documento: un SVG de logo o de fondo no necesita más.
	maxProfundidadSVG = 64
	maxElementosSVG   = 20000
)

// ErrSVGInvalido: el archivo no es un SVG que se pueda sanear (no es XML, la raíz no es <svg>, trae
// entidades o se pasa de los límites).
var ErrSVGInvalido = errors.New("apariencia: SVG inválido")

var elementosSVG = map[string]bool{
	"svg": true, "g": true, "defs": true, "title": true, "desc": true, "symbol": true, "use": true,
	"path": true, "rect": true, "circle": true, "ellipse": true, "line": true, "polyline": true, "polygon": true,
	"text": true, "tspan": true, "textPath": true,
	"linearGradient": true, "radialGradient": true, "stop": true, "pattern": true, "clipPath": true, "mask": true, "marker": true,
	"filter": true, "feGaussianBlur": true, "feOffset": true, "feBlend": true, "feColorMatrix": true, "feFlood": true,
	"feComposite": true, "feMerge": true, "feMergeNode": true, "feDropShadow": true,
}

var atributosSVG = map[string]bool{
	"id": true, "class": true, "style": true, "transform": true, "viewBox": true, "preserveAspectRatio": true,
	"width": true, "height": true, "x": true, "y": true, "x1": true, "y1": true, "x2": true, "y2": true,
	"cx": true, "cy": true, "r": true, "rx": true, "ry": true, "fx": true, "fy": true, "d": true, "points": true, "pathLength": true,
	"fill": true, "fill-opacity": true, "fill-rule": true, "clip-rule": true, "clip-path": true, "clipPathUnits": true, "mask": true, "maskUnits": true, "maskContentUnits": true,
	"stroke": true, "stroke-width": true, "stroke-linecap": true, "stroke-linejoin": true, "stroke-miterlimit": true,
	"stroke-dasharray": true, "stroke-dashoffset": true, "stroke-opacity": true, "opacity": true, "color": true,
	"display": true, "visibility": true, "overflow": true, "filter": true, "vector-effect": true, "shape-rendering": true, "paint-order": true,
	"offset": true, "stop-color": true, "stop-opacity": true, "gradientUnits": true, "gradientTransform": true, "spreadMethod": true,
	"patternUnits": true, "patternContentUnits": true, "patternTransform": true,
	"markerWidth": true, "markerHeight": true, "refX": true, "refY": true, "orient": true, "markerUnits": true,
	"marker-start": true, "marker-mid": true, "marker-end": true,
	"font-family": true, "font-size": true, "font-weight": true, "font-style": true, "text-anchor": true, "dominant-baseline": true,
	"letter-spacing": true, "dx": true, "dy": true, "rotate": true, "textLength": true, "lengthAdjust": true, "startOffset": true,
	"in": true, "in2": true, "result": true, "stdDeviation": true, "mode": true, "values": true, "type": true, "operator": true,
	"k1": true, "k2": true, "k3": true, "k4": true, "flood-color": true, "flood-opacity": true, "filterUnits": true, "primitiveUnits": true,
	"href": true, "version": true,
}

var (
	anclaInterna = regexp.MustCompile(`^#[A-Za-z_][A-Za-z0-9_.:-]*$`)
	urlCSS       = regexp.MustCompile(`(?i)url\s*\(`)
	urlInterna   = regexp.MustCompile(`(?i)url\s*\(\s*(['"]?)#[A-Za-z_][A-Za-z0-9_.:-]*['"]?\s*\)`)
)

// valorSeguro: un valor de atributo (o un style) sin nada que cargue o ejecute: ni escapes CSS
// (con ellos se esconde «url» o «expression»), ni @import, ni esquemas, ni url(…) que no sea #id.
func valorSeguro(v string) bool {
	if !utf8.ValidString(v) || strings.ContainsAny(v, "\\<>\x00") {
		return false
	}
	l := strings.ToLower(v)
	for _, prohibido := range []string{"javascript:", "vbscript:", "data:", "expression", "@import", "behavior", "-moz-binding"} {
		if strings.Contains(l, prohibido) {
			return false
		}
	}
	// Todo url( debe ser una referencia interna completa.
	return len(urlCSS.FindAllStringIndex(v, -1)) == len(urlInterna.FindAllStringIndex(v, -1))
}

// SanearSVG devuelve el SVG reescrito solo con lo permitido, o ErrSVGInvalido.
func SanearSVG(entrada []byte) ([]byte, error) {
	entrada = bytes.TrimPrefix(entrada, []byte("\xef\xbb\xbf"))
	if !utf8.Valid(entrada) {
		return nil, ErrSVGInvalido
	}
	d := xml.NewDecoder(bytes.NewReader(entrada))
	d.Strict = true
	// Solo UTF-8: un encoding declarado distinto es un error (CharsetReader nil).
	var (
		salida      bytes.Buffer
		profundidad int // elementos abiertos que se escriben
		saltar      int // > 0: dentro de un elemento quitado
		elementos   int
		raiz        bool
		cerrada     bool
	)
	for {
		tok, err := d.Token()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, ErrSVGInvalido
		}
		switch x := tok.(type) {
		case xml.StartElement:
			elementos++
			if elementos > maxElementosSVG || profundidad+saltar >= maxProfundidadSVG {
				return nil, ErrSVGInvalido
			}
			if cerrada {
				return nil, ErrSVGInvalido // contenido después de la raíz
			}
			if saltar > 0 {
				saltar++
				continue
			}
			permitido := (x.Name.Space == "" || x.Name.Space == nsSVG) && elementosSVG[x.Name.Local]
			if !raiz {
				if !permitido || x.Name.Local != "svg" {
					return nil, ErrSVGInvalido
				}
				raiz = true
			}
			if !permitido {
				saltar = 1
				continue
			}
			escribirInicio(&salida, x, profundidad == 0)
			profundidad++
		case xml.EndElement:
			if saltar > 0 {
				saltar--
				continue
			}
			profundidad--
			salida.WriteString("</" + x.Name.Local + ">")
			if profundidad == 0 {
				cerrada = true
			}
		case xml.CharData:
			if saltar > 0 || profundidad == 0 {
				continue
			}
			_ = xml.EscapeText(&salida, x)
		case xml.Directive:
			// <!DOCTYPE …> o <!ENTITY …>: un logo no los necesita y con ellos llegan las entidades.
			return nil, ErrSVGInvalido
		case xml.Comment, xml.ProcInst:
			// Fuera: ni comentarios (condicionales de IE) ni instrucciones (<?xml-stylesheet?>).
		}
	}
	if !raiz || !cerrada {
		return nil, ErrSVGInvalido
	}
	return salida.Bytes(), nil
}

func escribirInicio(b *bytes.Buffer, e xml.StartElement, esRaiz bool) {
	b.WriteString("<" + e.Name.Local)
	if esRaiz {
		b.WriteString(` xmlns="` + nsSVG + `"`)
	}
	vistos := map[string]bool{}
	for _, a := range e.Attr {
		nombre := a.Name.Local
		switch a.Name.Space {
		case "":
		case nsXLink:
			if nombre != "href" {
				continue
			}
		default:
			continue // xmlns, xml:*, y atributos de otros espacios de nombres
		}
		if nombre == "xmlns" || strings.HasPrefix(strings.ToLower(nombre), "on") || !atributosSVG[nombre] || vistos[nombre] {
			continue
		}
		if nombre == "href" && !anclaInterna.MatchString(strings.TrimSpace(a.Value)) {
			continue
		}
		if !valorSeguro(a.Value) {
			continue
		}
		vistos[nombre] = true
		b.WriteString(" " + nombre + `="`)
		_ = xml.EscapeText(b, []byte(a.Value))
		b.WriteString(`"`)
	}
	b.WriteString(">")
}
