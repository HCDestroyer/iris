package mensajeria

import (
	"regexp"
	"strconv"
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

// Texto que Argos manda dentro de una plantilla (concepto, nombre y plan de la bienvenida): nunca un
// enlace, un separador Unicode ni, donde se pide, un número largo (teléfono o cuenta). La misma revisión para todos
// (revisiones de seguridad de #295 y #300).

// rellenos: caracteres invisibles que no son separadores para Unicode y se ven como un espacio
// (relleno Hangul U+3164 y U+1160, al que NFKC lo lleva; relleno inicial U+115F; Braille en blanco
// U+2800). Se tratan como espacio.
var rellenos = strings.NewReplacer("ㅤ", " ", "ᅠ", " ", "ᅟ", " ", "⠀", " ")

// normalizarDeArgos: NFKC (así «pago․com» con U+2024 o «ｅｖｉｌ．ｓｈｏｐ» quedan en ASCII), los
// rellenos invisibles como espacio y los puntos ideográficos («。», y «｡», que NFKC lleva a «。») como
// punto, para buscar dominios.
func normalizarDeArgos(v string) string {
	return strings.ReplaceAll(rellenos.Replace(norm.NFKC.String(v)), "。", ".")
}

const (
	numVelocidad = `(1000|1500|2000|2500|5000|[0-9]{1,3})`
	uniVelocidad = `(?:[\s\p{Z}]?(?:mbps|megas|mb|m|gbps|gb|g))?`
)

var (
	// reFormaEnlace: un esquema (://), www., un punto seguido de dos o más letras (cualquier dominio,
	// no una lista: evil.shop, bit.do, pago.online), una IPv4 o un puerto.
	reFormaEnlace = regexp.MustCompile(`(?i)(://|www\.|\.\pL{2,}|\d{1,3}(\.\d{1,3}){3}|:\d{2,5})`)
	// reBarraConLetra: una barra pegada a una letra (bit.do/x, ruta/abc); «10/5» sí pasa.
	reBarraConLetra = regexp.MustCompile(`\pL/|/\pL`)
	reEspacios4     = regexp.MustCompile(`\s{4,}`)
	// reVelocidad: una velocidad «N[unidad]/M[unidad]» («100/20», «100M/20M», «1000/1000 Mbps»): N y M
	// de 1 a 3 dígitos ASCII (tras NFKC) o uno de 1000, 1500, 2000, 2500 y 5000; la unidad (M, MB, Mb,
	// Mbps, Megas, G, GB, Gb, Gbps) es opcional, pegada o con un espacio; a cada lado, un borde (inicio o fin, un espacio
	// o «.,()+-;»). Grupos: 1 el borde izquierdo, 2 y 3 los números, 4 el borde derecho.
	reVelocidad = regexp.MustCompile(`(?i)(^|[\s\p{Z}.,()+\-;])` + numVelocidad + uniVelocidad + `/` + numVelocidad + uniVelocidad + `($|[\s\p{Z}.,()+\-;])`)
)

// separadorOFormato: caracteres Unicode de control, de formato o separadores de línea o párrafo (Cc,
// Cf, Zl, Zp: también U+0085, U+2028, U+2029 y los invisibles de dirección o de ancho cero).
func separadorOFormato(r rune) bool {
	return unicode.In(r, unicode.Cc, unicode.Cf, unicode.Zl, unicode.Zp)
}

// esDigito: un dígito de cualquier sistema, también uno compuesto («⑤», «⒌»: su NFKD empieza con un
// dígito).
func esDigito(r rune) bool {
	if unicode.IsDigit(r) {
		return true
	}
	d := []rune(norm.NFKD.String(string(r)))
	return len(d) > 0 && unicode.IsDigit(d[0])
}

// sinVelocidad quita del texto a lo más una velocidad (la primera; ver reVelocidad) y deja sus bordes.
// No es velocidad si tiene dígitos a los dos lados sin una letra en medio («Tel 55 12/34 56»).
//
// Riesgo residual aceptado (líder, revisión de #300): un teléfono escrito para parecer una velocidad
// («Tel 55 123/456») pasa, porque la velocidad no suma dígitos. Se acepta porque nombre y plan vienen
// del catálogo y de la ficha del cliente en Argos, no de quien escribe por el chat.
func sinVelocidad(v string) string {
	m := reVelocidad.FindStringSubmatchIndex(v)
	if m == nil || (digitoAntesDeLetra([]rune(v[:m[3]]), true) && digitoAntesDeLetra([]rune(v[m[8]:]), false)) {
		return v
	}
	return v[:m[3]] + " " + v[m[8]:]
}

// digitoAntesDeLetra: si, recorriendo rs hacia atrás (o hacia adelante), aparece un dígito antes que
// una letra.
func digitoAntesDeLetra(rs []rune, atras bool) bool {
	for i := range rs {
		r := rs[i]
		if atras {
			r = rs[len(rs)-1-i]
		}
		switch {
		case esDigito(r):
			return true
		case unicode.IsLetter(r):
			return false
		}
	}
	return false
}

// contarDigitos: todos los dígitos del texto (de cualquier sistema y compuestos), sin reiniciar con
// letras ni separadores.
func contarDigitos(v string) int {
	n := 0
	for _, r := range v {
		if esDigito(r) {
			n++
		}
	}
	return n
}

// reglasTexto: lo que se exige a un texto de Argos.
type reglasTexto struct {
	// max: largo de 1 a max, sobre el texto tal como llega y sobre el normalizado.
	max int
	// barraEntreNumeros: una «/» solo entre números («10/5»); sin ella, ninguna «/».
	barraEntreNumeros bool
	// maxDigitos: a lo más esta cantidad de dígitos en todo el valor, sin contar una velocidad
	// (0 = sin límite). Con 7, un teléfono (8) o una cuenta no pasan y sí «Internet 100/20 Mbps» o
	// «Plan 300 Mbps 2025». Con barraEntreNumeros, la velocidad se quita también antes de buscar enlaces.
	maxDigitos int
}

// motivoTextoInseguro dice por qué un texto de Argos no puede ir en una plantilla ("" = puede). Busca
// en el texto normalizado.
func motivoTextoInseguro(valor string, r reglasTexto) string {
	v := normalizarDeArgos(valor)
	w := v
	if r.barraEntreNumeros {
		w = sinVelocidad(v)
	}
	switch {
	case strings.TrimSpace(v) == "" || len([]rune(valor)) > r.max || len([]rune(v)) > r.max:
		return "De 1 a " + strconv.Itoa(r.max) + " caracteres"
	case strings.ContainsFunc(valor, separadorOFormato) || strings.ContainsFunc(v, separadorOFormato):
		return "Sin saltos de línea ni caracteres de control o de formato"
	case reEspacios4.MatchString(v):
		return "Sin 4 o más espacios seguidos"
	// «@», enlaces, IP y «/» sobre el texto entero (una IP no se esconde tras la velocidad: «8.8.8.8/8»);
	// sobre el texto sin la velocidad, solo la barra pegada a una letra («100M/20M» pasa).
	case strings.Contains(v, "@") || reFormaEnlace.MatchString(v) || (!r.barraEntreNumeros && strings.Contains(v, "/")) ||
		(r.barraEntreNumeros && reBarraConLetra.MatchString(w)):
		return "Sin enlaces, dominios, direcciones IP ni correos"
	case r.maxDigitos > 0 && contarDigitos(w) > r.maxDigitos:
		return "Sin números de " + strconv.Itoa(r.maxDigitos+1) + " o más dígitos (un teléfono o una cuenta)"
	}
	return ""
}
