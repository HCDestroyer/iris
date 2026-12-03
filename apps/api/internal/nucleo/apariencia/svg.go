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
	nsXML   = "http://www.w3.org/XML/1998/namespace"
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
	urlInterna   = regexp.MustCompile(`(?i)^url\s*\(\s*(['"]?)#([A-Za-z_][A-Za-z0-9_.:-]*)['"]?\s*\)`)
)

// funcionesPermitidas: las únicas funciones que puede llevar un valor (un style o un atributo de
// presentación): colores, cálculos, variables, las transformaciones de SVG y url(#id) interno.
// Todo lo demás —image-set, -webkit-image-set, cross-fade, image, src, element, paint, attr y lo que
// los navegadores agreguen después— queda fuera: lista permitida, no prohibida.
var funcionesPermitidas = map[string]bool{
	"rgb": true, "rgba": true, "hsl": true, "hsla": true, "calc": true, "var": true, "min": true, "max": true, "clamp": true,
	"matrix": true, "translate": true, "translatex": true, "translatey": true, "scale": true, "scalex": true, "scaley": true,
	"rotate": true, "skewx": true, "skewy": true, "url": true,
}

func esLetraFuncion(c byte) bool {
	return c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == '_'
}

// MaxUseSVG: cuántos <use> puede tener el documento.
const MaxUseSVG = 64

// valorSeguro: un valor de atributo (o un style) sin nada que cargue o ejecute: ni escapes CSS
// (con ellos se esconde una función), ni @import, ni esquemas, y cada «(» de una función permitida;
// url(…) solo como referencia interna #id. Devuelve también los #id a los que apunta.
func valorSeguro(v string) (bool, []string) {
	if !utf8.ValidString(v) || strings.ContainsAny(v, "\\<>\x00") {
		return false, nil
	}
	l := strings.ToLower(v)
	for _, prohibido := range []string{"javascript:", "vbscript:", "data:", "expression", "@import", "behavior", "-moz-binding"} {
		if strings.Contains(l, prohibido) {
			return false, nil
		}
	}
	var refs []string
	for i := 0; i < len(v); i++ {
		if v[i] != '(' {
			continue
		}
		// El nombre pegado (o con espacios) al «(», leído hacia atrás: lineal en el largo del valor.
		fin := i
		for fin > 0 && (v[fin-1] == ' ' || v[fin-1] == '\t' || v[fin-1] == '\n' || v[fin-1] == '\r') {
			fin--
		}
		inicio := fin
		for inicio > 0 && esLetraFuncion(v[inicio-1]) {
			inicio--
		}
		nombre := strings.ToLower(v[inicio:fin])
		if !funcionesPermitidas[nombre] {
			return false, nil
		}
		if nombre == "url" {
			u := urlInterna.FindStringSubmatch(v[inicio:])
			if u == nil {
				return false, nil
			}
			refs = append(refs, u[2])
		}
	}
	return true, refs
}

// nodoSVG: lo que importa de un elemento con id para cortar la expansión de <use>.
type nodoSVG struct {
	conUse bool     // es un <use> o tiene uno dentro
	refs   []string // #id a los que apunta él o algo de su interior (href y url(#id))
}

// abierto: un elemento escrito que todavía no se cerró.
type abierto struct {
	id string
	nodoSVG
}

// SanearSVG devuelve el SVG reescrito solo con lo permitido, o ErrSVGInvalido.
//
// Además corta la expansión de <use> (la «bomba» de 10 <use> por nivel): un <use> no puede apuntar
// a un elemento que contenga otro <use>, ni directamente ni a través de lo que ese elemento
// referencia (otro href o un url(#id), p. ej. un patrón con <use> dentro); y no puede haber más de
// MaxUseSVG en el documento.
func SanearSVG(entrada []byte) ([]byte, error) {
	entrada = bytes.TrimPrefix(entrada, []byte("\xef\xbb\xbf"))
	if !utf8.Valid(entrada) {
		return nil, ErrSVGInvalido
	}
	d := xml.NewDecoder(bytes.NewReader(entrada))
	d.Strict = true
	// Solo UTF-8: un encoding declarado distinto es un error (CharsetReader nil).
	var (
		salida    bytes.Buffer
		pila      []abierto // elementos escritos abiertos
		saltar    int       // > 0: dentro de un elemento quitado
		elementos int
		raiz      bool
		cerrada   bool
		nodos     = map[string]nodoSVG{}
		ids       = map[string]bool{} // todos los id y xml:id, normalizados
		destinos  []string            // a qué apunta cada <use>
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
			if elementos > maxElementosSVG || len(pila)+saltar >= maxProfundidadSVG {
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
			// Un id repetido se rechaza: el navegador resuelve #x al primero y la revisión de <use> de
			// abajo vería otro (así se saltaba la bomba). Cuentan id y xml:id, sin espacios a los lados.
			for _, at := range x.Attr {
				if at.Name.Local == "id" && (at.Name.Space == "" || at.Name.Space == nsXML || at.Name.Space == "xml") {
					v := strings.TrimSpace(at.Value)
					if v == "" {
						continue
					}
					if ids[v] {
						return nil, ErrSVGInvalido
					}
					ids[v] = true
				}
			}
			id, href, refs := escribirInicio(&salida, x, len(pila) == 0)
			a := abierto{id: id, nodoSVG: nodoSVG{refs: refs}}
			if x.Name.Local == "use" {
				a.conUse = true
				if href != "" {
					destinos = append(destinos, href)
				}
				if len(destinos) > MaxUseSVG {
					return nil, ErrSVGInvalido
				}
			}
			pila = append(pila, a)
		case xml.EndElement:
			if saltar > 0 {
				saltar--
				continue
			}
			a := pila[len(pila)-1]
			pila = pila[:len(pila)-1]
			if a.id != "" {
				nodos[a.id] = a.nodoSVG
			}
			if len(pila) > 0 {
				padre := &pila[len(pila)-1]
				padre.conUse = padre.conUse || a.conUse
				padre.refs = append(padre.refs, a.refs...)
			}
			salida.WriteString("</" + x.Name.Local + ">")
			if len(pila) == 0 {
				cerrada = true
			}
		case xml.CharData:
			if saltar > 0 || len(pila) == 0 {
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
	estado := map[string]int{} // 1: revisando (un ciclo cuenta como expansivo), 2: expansivo, 3: no
	var expansivo func(id string) bool
	expansivo = func(id string) bool {
		switch estado[id] {
		case 1, 2:
			return true
		case 3:
			return false
		}
		n, ok := nodos[id]
		if !ok {
			return false // un #id que no existe no dibuja nada
		}
		estado[id] = 1
		r := n.conUse
		for _, ref := range n.refs {
			r = r || expansivo(ref)
		}
		estado[id] = 3
		if r {
			estado[id] = 2
		}
		return r
	}
	for _, destino := range destinos {
		if expansivo(destino) {
			return nil, ErrSVGInvalido
		}
	}
	return salida.Bytes(), nil
}

// escribirInicio escribe la etiqueta con sus atributos permitidos y devuelve su id, el #id de su
// href (sin «#») y los #id a los que apunta con url(…).
func escribirInicio(b *bytes.Buffer, e xml.StartElement, esRaiz bool) (id, href string, refs []string) {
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
		valor := a.Value
		if nombre == "href" {
			valor = strings.TrimSpace(valor)
			if !anclaInterna.MatchString(valor) {
				continue
			}
		}
		ok, suyas := valorSeguro(valor)
		if !ok {
			continue
		}
		vistos[nombre] = true
		switch nombre {
		case "id":
			id = strings.TrimSpace(valor)
		case "href":
			href = valor[1:]
			refs = append(refs, href)
		}
		refs = append(refs, suyas...)
		b.WriteString(" " + nombre + `="`)
		_ = xml.EscapeText(b, []byte(valor))
		b.WriteString(`"`)
	}
	b.WriteString(">")
	return id, href, refs
}
