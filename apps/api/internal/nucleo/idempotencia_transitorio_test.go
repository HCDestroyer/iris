package nucleo_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// Un 408 o un 429 (un tope, como demasiados_tickets) no es el resultado de la operación: la clave se
// libera y la misma petición, con la misma clave, se ejecuta al repetirla. Es la regla que siguen el
// panel y el kit (claveTrasErrorPorOmision): con 408 y 429 reintentan con la misma clave. Un 4xx
// definitivo (422) sí se guarda y se repite.
func TestIdempotenciaLiberaClaveCon408Y429(t *testing.T) {
	pool := pruebas.Pool(t)
	// Las claves son por actor y cada caso lleva la suya: no hace falta un usuario real.
	actor := contexto.Actor{Tipo: contexto.ActorUsuario, ID: 987654}

	for _, caso := range []struct {
		nombre  string
		primero int
		libera  bool
	}{
		{"408", http.StatusRequestTimeout, true},
		{"429", http.StatusTooManyRequests, true},
		{"503", http.StatusServiceUnavailable, true},
		{"422", http.StatusUnprocessableEntity, false},
	} {
		t.Run(caso.nombre, func(t *testing.T) {
			ejecuciones := 0
			manejador := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				ejecuciones++
				if ejecuciones == 1 {
					nucleo.EscribirProblema(w, nucleo.NuevoProblema(caso.primero, "prueba", "Prueba", "Primer intento"))
					return
				}
				w.WriteHeader(http.StatusCreated)
				_, _ = w.Write([]byte(`{"id":1}`))
			})
			h := nucleo.MiddlewareIdempotencia(nucleo.OpcionesIdempotencia{})(manejador)
			clave := "transitorio-" + caso.nombre + "-" + pruebas.Unico()
			pedir := func() *httptest.ResponseRecorder {
				r := httptest.NewRequest(http.MethodPost, "/api/v1/prueba", strings.NewReader(`{"a":1}`))
				r.Header.Set(nucleo.CabeceraIdempotencia, clave)
				ctx := contexto.ConActor(nucleo.ConBD(context.Background(), pool), actor, contexto.Permisos{})
				w := httptest.NewRecorder()
				h.ServeHTTP(w, r.WithContext(ctx))
				return w
			}
			if w := pedir(); w.Code != caso.primero {
				t.Fatalf("primer intento: %d %s", w.Code, w.Body)
			}
			w := pedir()
			if caso.libera {
				if w.Code != http.StatusCreated || ejecuciones != 2 || w.Header().Get(nucleo.CabeceraRepetida) != "" {
					t.Fatalf("con %d la clave se libera y la misma petición se ejecuta: %d %s (ejecuciones %d)", caso.primero, w.Code, w.Body, ejecuciones)
				}
				return
			}
			if w.Code != caso.primero || ejecuciones != 1 || w.Header().Get(nucleo.CabeceraRepetida) != "true" {
				t.Fatalf("con %d la respuesta se guarda y se repite: %d %s (ejecuciones %d)", caso.primero, w.Code, w.Body, ejecuciones)
			}
		})
	}
}
