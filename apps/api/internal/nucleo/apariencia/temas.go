package apariencia

import (
	"math"
	"strconv"
)

// TemaApariencia es uno de los colores principales que se pueden elegir. No hay color libre: cada tema trae
// su par claro y oscuro, con el contraste verificado por TestTemasContraste.
//
//   - Claro (tono 600/700): el primario del modo claro; texto blanco encima y, como texto, sobre la
//     tarjeta blanca. ClaroHover es el del botón al pasar el ratón y el texto sobre el relleno suave.
//   - Oscuro (tono 400): el primario del modo oscuro; texto #0B0F1A encima y, como texto, sobre el
//     lienzo #0B0F1A. OscuroHover es el del botón al pasar el ratón y el texto sobre el relleno suave.
//
// El cian del acento es fijo (#06B6D4, #22D3EE en oscuro) y ningún tema se acerca a un teal.
type TemaApariencia struct {
	Codigo      string `json:"codigo" enum:"indigo,azul,violeta,esmeralda,naranja,rosa,pizarra"`
	Nombre      string `json:"nombre" doc:"Nombre para la persona («Índigo»)"`
	Claro       string `json:"claro" pattern:"^#[0-9a-f]{6}$" doc:"Primario del modo claro (texto blanco encima)"`
	ClaroHover  string `json:"claroHover" pattern:"^#[0-9a-f]{6}$" doc:"Primario del modo claro al pasar el ratón; también el texto sobre el relleno suave"`
	Oscuro      string `json:"oscuro" pattern:"^#[0-9a-f]{6}$" doc:"Primario del modo oscuro (texto #0B0F1A encima)"`
	OscuroHover string `json:"oscuroHover" pattern:"^#[0-9a-f]{6}$" doc:"Primario del modo oscuro al pasar el ratón; también el texto sobre el relleno suave"`
}

// TemaFabrica es el tema de fábrica: el índigo de la marca Iris.
const TemaFabrica = "indigo"

// Temas es el catálogo, en el orden en que se muestran. El primero es el de fábrica.
var Temas = []TemaApariencia{
	{Codigo: "indigo", Nombre: "Índigo", Claro: "#4f46e5", ClaroHover: "#4338ca", Oscuro: "#818cf8", OscuroHover: "#a5b4fc"},
	{Codigo: "azul", Nombre: "Azul", Claro: "#2563eb", ClaroHover: "#1d4ed8", Oscuro: "#60a5fa", OscuroHover: "#93c5fd"},
	{Codigo: "violeta", Nombre: "Violeta", Claro: "#7c3aed", ClaroHover: "#6d28d9", Oscuro: "#a78bfa", OscuroHover: "#c4b5fd"},
	// Esmeralda más verde que la de Tailwind (tono 154° y 152°, no 163° y 158°): lejos del teal (173°).
	{Codigo: "esmeralda", Nombre: "Esmeralda", Claro: "#047a47", ClaroHover: "#065f3a", Oscuro: "#34d58a", OscuroHover: "#7ee8b0"},
	{Codigo: "naranja", Nombre: "Naranja", Claro: "#c2410c", ClaroHover: "#9a3412", Oscuro: "#fb923c", OscuroHover: "#fdba74"},
	{Codigo: "rosa", Nombre: "Rosa", Claro: "#be185d", ClaroHover: "#9d174d", Oscuro: "#f472b6", OscuroHover: "#f9a8d4"},
	{Codigo: "pizarra", Nombre: "Pizarra", Claro: "#475569", ClaroHover: "#334155", Oscuro: "#94a3b8", OscuroHover: "#cbd5e1"},
}

// TemaPorCodigo busca un tema del catálogo.
func TemaPorCodigo(codigo string) (TemaApariencia, bool) {
	for _, t := range Temas {
		if t.Codigo == codigo {
			return t, true
		}
	}
	return TemaApariencia{}, false
}

func temaOFabrica(codigo string) TemaApariencia {
	if t, ok := TemaPorCodigo(codigo); ok {
		return t
	}
	return Temas[0]
}

// Modos predeterminados: el que ve quien todavía no eligió uno en su cuenta o en su navegador.
var Modos = []string{"sistema", "claro", "oscuro"}

// Colores fijos de Iris contra los que se mide el contraste.
const (
	Blanco      = "#ffffff"
	FondoOscuro = "#0b0f1a" // lienzo del modo oscuro y texto sobre el primario oscuro
)

// --- Contraste (WCAG 2.2) -----------------------------------------------------------------------

func canal(hex string, i int) float64 {
	v, _ := strconv.ParseUint(hex[1+2*i:3+2*i], 16, 8)
	c := float64(v) / 255
	if c <= 0.04045 {
		return c / 12.92
	}
	return math.Pow((c+0.055)/1.055, 2.4)
}

// Luminancia relativa de un color #rrggbb.
func Luminancia(hex string) float64 {
	return 0.2126*canal(hex, 0) + 0.7152*canal(hex, 1) + 0.0722*canal(hex, 2)
}

// Contraste entre dos colores #rrggbb (1 a 21).
func Contraste(a, b string) float64 {
	la, lb := Luminancia(a), Luminancia(b)
	if la < lb {
		la, lb = lb, la
	}
	return (la + 0.05) / (lb + 0.05)
}

// Mezcla p (0 a 1) de a con el resto de b, canal por canal (como el relleno suave del panel).
func Mezcla(a, b string, p float64) string {
	out := []byte{'#'}
	for i := range 3 {
		va, _ := strconv.ParseUint(a[1+2*i:3+2*i], 16, 8)
		vb, _ := strconv.ParseUint(b[1+2*i:3+2*i], 16, 8)
		v := uint64(math.Round(float64(va)*p + float64(vb)*(1-p)))
		out = append(out, "0123456789abcdef"[v>>4], "0123456789abcdef"[v&15])
	}
	return string(out)
}

// Tono (0–360°) y saturación (0–1, HSV) de un color #rrggbb.
func Tono(hex string) (tono, saturacion float64) {
	r, g, b := hexA01(hex, 0), hexA01(hex, 1), hexA01(hex, 2)
	maxC, minC := math.Max(r, math.Max(g, b)), math.Min(r, math.Min(g, b))
	d := maxC - minC
	if maxC > 0 {
		saturacion = d / maxC
	}
	if d == 0 {
		return 0, saturacion
	}
	switch maxC {
	case r:
		tono = 60 * math.Mod((g-b)/d, 6)
	case g:
		tono = 60 * ((b-r)/d + 2)
	default:
		tono = 60 * ((r-g)/d + 4)
	}
	if tono < 0 {
		tono += 360
	}
	return tono, saturacion
}

func hexA01(hex string, i int) float64 {
	v, _ := strconv.ParseUint(hex[1+2*i:3+2*i], 16, 8)
	return float64(v) / 255
}
