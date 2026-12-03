package apariencia

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"image"
	_ "image/jpeg" // DecodeConfig de JPEG
	_ "image/png"  // DecodeConfig de PNG
	"strings"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
)

// Uso de un archivo de la apariencia: qué es, qué tipos acepta y hasta qué tamaño.
type Uso struct {
	// Codigo: «logo-login» o «fondo-login» (prefijo del nombre público y de la clave en el almacén).
	Codigo string
	// Campo: el nombre en la auditoría y en el evento (logo_login, fondo_login).
	Campo   string
	Maximo  int64
	Tipos   []string
	Nombre  string // para los mensajes: «El logo», «El fondo»
	Permite string // para los mensajes: «PNG o SVG»
}

// Límites del contrato: logo hasta 512 KB, fondo hasta 1,5 MB.
const (
	MaxLogo  = 512 << 10
	MaxFondo = 1536 << 10
	// Lado máximo de una imagen de mapa de bits (se lee del encabezado, sin decodificarla).
	maxLado = 8192
)

var (
	UsoLogo  = Uso{Codigo: "logo-login", Campo: "logo_login", Maximo: MaxLogo, Tipos: []string{"image/png", "image/svg+xml"}, Nombre: "El logo", Permite: "PNG o SVG"}
	UsoFondo = Uso{Codigo: "fondo-login", Campo: "fondo_login", Maximo: MaxFondo,
		Tipos: []string{"image/png", "image/jpeg", "image/webp", "image/svg+xml"}, Nombre: "El fondo", Permite: "PNG, JPEG, WebP o SVG"}
)

var extensiones = map[string]string{"image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/svg+xml": "svg"}

// DetectarTipo decide el tipo por la firma del contenido (nunca por el nombre ni por lo que diga
// el navegador). "" si no es ninguno de los admitidos.
func DetectarTipo(b []byte) string {
	switch {
	case bytes.HasPrefix(b, []byte("\x89PNG\r\n\x1a\n")):
		return "image/png"
	case bytes.HasPrefix(b, []byte("\xff\xd8\xff")):
		return "image/jpeg"
	case len(b) >= 16 && bytes.Equal(b[:4], []byte("RIFF")) && bytes.Equal(b[8:12], []byte("WEBP")) &&
		(bytes.Equal(b[12:16], []byte("VP8 ")) || bytes.Equal(b[12:16], []byte("VP8L")) || bytes.Equal(b[12:16], []byte("VP8X"))):
		return "image/webp"
	}
	t := bytes.TrimLeft(bytes.TrimPrefix(b, []byte("\xef\xbb\xbf")), " \t\r\n")
	if bytes.HasPrefix(t, []byte("<")) && bytes.Contains(b, []byte("<svg")) {
		return "image/svg+xml"
	}
	return ""
}

// ArchivoListo es un archivo comprobado (y saneado si es SVG), listo para el almacén.
type ArchivoListo struct {
	Mime      string
	Contenido []byte
	Sha256    string
	Nombre    string // logo-login-<16 hex del sha256>-<8 hex al azar>.<ext>
}

// claveAlmacen: la clave en el almacén de adjuntos sale del nombre, que es único por subida (lleva
// 8 hex al azar además de la huella). Así una clave nunca se reutiliza: el borrado de un archivo
// reemplazado o quitado (después del COMMIT) no puede alcanzar al de una subida que, con el mismo
// contenido, acaba de quedar vigente.
func claveAlmacen(nombre string) string {
	return "apariencia/" + strings.ReplaceAll(nombre, ".", "-")
}

// nombreUnico: <uso>-<16 hex del sha256>-<8 hex al azar>.<ext>.
func nombreUnico(uso Uso, sha, mime string) string {
	var r [4]byte
	_, _ = rand.Read(r[:])
	return uso.Codigo + "-" + sha[:16] + "-" + hex.EncodeToString(r[:]) + "." + extensiones[mime]
}

// PrepararArchivo comprueba el tipo por la firma, el tamaño y, si es SVG, lo sanea.
func PrepararArchivo(uso Uso, crudo []byte) (ArchivoListo, error) {
	if len(crudo) == 0 {
		return ArchivoListo{}, nucleo.Validacion(nucleo.ErrorCampo{Field: "archivo", Message: "Elige un archivo", Rule: "required"})
	}
	if int64(len(crudo)) > uso.Maximo {
		return ArchivoListo{}, demasiadoGrande(uso)
	}
	mime := DetectarTipo(crudo)
	permitido := false
	for _, t := range uso.Tipos {
		permitido = permitido || t == mime
	}
	if !permitido {
		return ArchivoListo{}, nucleo.ReglaNegocio("tipo_no_permitido", uso.Nombre+" debe ser "+uso.Permite)
	}
	contenido := crudo
	switch mime {
	case "image/svg+xml":
		limpio, err := SanearSVG(crudo)
		if err != nil {
			return ArchivoListo{}, nucleo.ReglaNegocio("svg_invalido", "El SVG no se pudo leer: guárdalo de nuevo como SVG simple (sin scripts ni imágenes incrustadas)")
		}
		contenido = limpio
	case "image/webp":
		ancho, alto, ok := ladosWebP(crudo)
		if !ok {
			return ArchivoListo{}, nucleo.ReglaNegocio("imagen_invalida", "La imagen está dañada o no se pudo leer")
		}
		if ancho > maxLado || alto > maxLado {
			return ArchivoListo{}, nucleo.ReglaNegocio("imagen_demasiado_grande", "La imagen mide más de 8192 píxeles de lado: redúcela")
		}
	case "image/png", "image/jpeg":
		c, _, err := image.DecodeConfig(bytes.NewReader(crudo))
		if err != nil || c.Width <= 0 || c.Height <= 0 {
			return ArchivoListo{}, nucleo.ReglaNegocio("imagen_invalida", "La imagen está dañada o no se pudo leer")
		}
		if c.Width > maxLado || c.Height > maxLado {
			return ArchivoListo{}, nucleo.ReglaNegocio("imagen_demasiado_grande", "La imagen mide más de 8192 píxeles de lado: redúcela")
		}
	}
	if int64(len(contenido)) > uso.Maximo {
		return ArchivoListo{}, demasiadoGrande(uso)
	}
	suma := sha256.Sum256(contenido)
	sha := hex.EncodeToString(suma[:])
	return ArchivoListo{Mime: mime, Contenido: contenido, Sha256: sha, Nombre: nombreUnico(uso, sha, mime)}, nil
}

// ladosWebP lee el ancho y el alto del encabezado del primer bloque (VP8, VP8L o VP8X), sin
// decodificar la imagen. ok = false si el encabezado no es válido.
func ladosWebP(b []byte) (ancho, alto int, ok bool) {
	if len(b) < 30 {
		return 0, 0, false
	}
	d := b[20:] // después de RIFF<tamaño>WEBP y el encabezado del bloque (FourCC + tamaño)
	switch string(b[12:16]) {
	case "VP8 ": // con pérdida: etiqueta de 3 bytes, código de inicio 9d 01 2a y lados de 14 bits
		if d[3] != 0x9d || d[4] != 0x01 || d[5] != 0x2a {
			return 0, 0, false
		}
		ancho = int(binary.LittleEndian.Uint16(d[6:8]) & 0x3fff)
		alto = int(binary.LittleEndian.Uint16(d[8:10]) & 0x3fff)
	case "VP8L": // sin pérdida: firma 0x2f y lados - 1 en 14 bits cada uno
		if d[0] != 0x2f {
			return 0, 0, false
		}
		v := binary.LittleEndian.Uint32(d[1:5])
		ancho = int(v&0x3fff) + 1
		alto = int((v>>14)&0x3fff) + 1
	case "VP8X": // extendido: 4 bytes de banderas y lienzo - 1 en 24 bits cada lado
		ancho = int(uint32(d[4])|uint32(d[5])<<8|uint32(d[6])<<16) + 1
		alto = int(uint32(d[7])|uint32(d[8])<<8|uint32(d[9])<<16) + 1
	default:
		return 0, 0, false
	}
	return ancho, alto, ancho > 0 && alto > 0
}

func demasiadoGrande(uso Uso) error {
	limite := "512 KB"
	if uso.Maximo == MaxFondo {
		limite = "1,5 MB"
	}
	return nucleo.NuevoProblema(413, "tamano_excedido", "Archivo demasiado grande", uso.Nombre+" puede pesar hasta "+limite)
}
