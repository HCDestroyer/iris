package servidor

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
)

// La cabecera X-Request-Id nunca puede traer el prefijo de la historia del demo (lo pone solo
// `iris demo`); uno válido cualquiera sí se respeta.
func TestRequestIDSinPrefijoDeLaHistoriaDelDemo(t *testing.T) {
	var visto string
	h := middlewareRequestID(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { visto = contexto.RequestIDDe(r.Context()) }))
	for _, id := range []string{demo.PrefijoHistoria + "12345678", "DEMO-HISTORIA:abcdefgh"} {
		req := httptest.NewRequest(http.MethodGet, "/", nil)
		req.Header.Set(CabeceraRequestID, id)
		h.ServeHTTP(httptest.NewRecorder(), req)
		if strings.HasPrefix(strings.ToLower(visto), demo.PrefijoHistoria) {
			t.Fatalf("la cabecera %q no puede fijar el RequestID; vino %q", id, visto)
		}
	}
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req.Header.Set(CabeceraRequestID, "cliente-12345678")
	h.ServeHTTP(httptest.NewRecorder(), req)
	if visto != "cliente-12345678" {
		t.Fatalf("un RequestID válido se respeta; vino %q", visto)
	}
}
