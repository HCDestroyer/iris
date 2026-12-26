package servidor

import (
	"mime"
	"net/http"
	"strings"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
)

// middlewareTipoContenido revisa el Content-Type de las peticiones con cuerpo antes de que lleguen
// a huma. huma (v2.35.0, api.Unmarshal) recorta el tipo con contentType[i('+')+1 : i(';')] y entra
// en pánico cuando el «+» va después del «;» (p. ej. `a;b+c` o `application/json; charset=a+b`):
// cualquiera, sin sesión, provocaba un 500 y una traza completa en el log por petición.
//
//   - Un Content-Type que no se puede leer (mime.ParseMediaType) responde 415 `tipo_no_soportado`
//     en problem+json, sin tocar el log de pánicos.
//   - Uno válido con un «+» en los parámetros (no en el tipo) se reescribe a solo el tipo: huma no
//     usa los parámetros. En multipart/* el `boundary` sí hace falta y no se puede quitar: con un
//     «+» responde 415 (los navegadores y los clientes comunes nunca lo generan así).
func middlewareTipoContenido(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ct := r.Header.Get("Content-Type")
		if ct == "" || r.ContentLength == 0 {
			next.ServeHTTP(w, r)
			return
		}
		tipo, _, err := mime.ParseMediaType(ct)
		if err != nil || !strings.Contains(tipo, "/") {
			nucleo.EscribirProblema(w, tipoNoSoportado("La cabecera Content-Type no se puede leer; usa, por ejemplo, application/json"))
			return
		}
		mas, pc := strings.IndexRune(ct, '+'), strings.IndexRune(ct, ';')
		if pc >= 0 && mas > pc {
			if strings.HasPrefix(tipo, "multipart/") {
				nucleo.EscribirProblema(w, tipoNoSoportado("El boundary de multipart no puede llevar «+»"))
				return
			}
			r = r.Clone(r.Context())
			r.Header.Set("Content-Type", tipo)
		}
		next.ServeHTTP(w, r)
	})
}

func tipoNoSoportado(detalle string) *nucleo.Problema {
	return nucleo.NuevoProblema(http.StatusUnsupportedMediaType, "tipo_no_soportado", "Content-Type no válido", detalle)
}
