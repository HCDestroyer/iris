package auditoria_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// Un 408 o un 429 solo se responde antes de cualquier efecto. Si un caso de la petición ya confirmó
// con efectos (auditó o emitió eventos), la clave no se libera: el reintento con la misma clave
// repite la respuesta guardada y no vuelve a ejecutar lo hecho. Sin efectos (un caso de lectura con
// AuditarExito=false, como el paso «leer» de las plantillas de WhatsApp antes de un meta_limite), la
// clave se libera y la misma petición se ejecuta de nuevo.
func TestIdempotencia429TrasEfectosNoLiberaLaClave(t *testing.T) {
	pool := pruebas.Pool(t)
	sinEfectos := auditoria.Nuevo(auditoria.Caso[entradaPrueba, string]{
		Accion:       "usuarios.ver",
		AuditarExito: func(string) bool { return false },
		Logica:       func(context.Context, *auditoria.Tx, entradaPrueba) (string, error) { return "ok", nil },
	})
	conEvento := auditoria.Nuevo(auditoria.Caso[entradaPrueba, string]{
		Accion:       "usuarios.ver",
		AuditarExito: func(string) bool { return false },
		Logica: func(_ context.Context, t *auditoria.Tx, _ entradaPrueba) (string, error) {
			return "ok", t.Emitir("prueba.efecto", map[string]any{})
		},
	})
	auditado := casoPrueba(nil)
	// Un caso que no audita ni emite pero deja trabajo para después del COMMIT: también es un efecto.
	conGancho := auditoria.Nuevo(auditoria.Caso[entradaPrueba, string]{
		Accion:       "usuarios.ver",
		AuditarExito: func(string) bool { return false },
		Logica: func(_ context.Context, t *auditoria.Tx, _ entradaPrueba) (string, error) {
			t.AlConfirmar(func(context.Context) {})
			return "ok", nil
		},
	})
	// Un externo sin efectos propios con un caso anidado que audita: cuenta el del anidado.
	anidado := auditoria.Nuevo(auditoria.Caso[entradaPrueba, string]{
		Accion:       "usuarios.ver",
		AuditarExito: func(string) bool { return false },
		Logica: func(ctx context.Context, _ *auditoria.Tx, in entradaPrueba) (string, error) {
			return auditado.Ejecutar(ctx, in)
		},
	})

	// La regla de una ruta (como ReglaIdempotenciaPortal o la de registrar en Argos) marca como
	// transitorios un 429 y un 409 conector_apagado: tampoco liberan la clave después de un efecto.
	regla := func(*http.Request) *nucleo.ReglaIdempotencia {
		return &nucleo.ReglaIdempotencia{Transitorio: func(status int, codigo string) bool {
			return status == http.StatusTooManyRequests || (status == http.StatusConflict && codigo == "conector_apagado")
		}}
	}
	for _, caso := range []struct {
		nombre string
		correr func(context.Context) error
		status int
		libera bool
		codigo string
		regla  func(*http.Request) *nucleo.ReglaIdempotencia
	}{
		{"429 sin efectos", func(ctx context.Context) error { _, err := sinEfectos.Ejecutar(ctx, entradaPrueba{}); return err }, http.StatusTooManyRequests, true, "", nil},
		{"408 sin efectos", func(ctx context.Context) error { _, err := sinEfectos.Ejecutar(ctx, entradaPrueba{}); return err }, http.StatusRequestTimeout, true, "", nil},
		{"429 tras auditar", func(ctx context.Context) error {
			_, err := auditado.Ejecutar(ctx, entradaPrueba{Nombre: "x"})
			return err
		}, http.StatusTooManyRequests, false, "", nil},
		{"429 tras emitir", func(ctx context.Context) error { _, err := conEvento.Ejecutar(ctx, entradaPrueba{}); return err }, http.StatusTooManyRequests, false, "", nil},
		{"408 tras un caso anidado que auditó", func(ctx context.Context) error {
			_, err := anidado.Ejecutar(ctx, entradaPrueba{Nombre: "y"})
			return err
		}, http.StatusRequestTimeout, false, "", nil},
		{"429 tras un caso con gancho AlConfirmar", func(ctx context.Context) error {
			_, err := conGancho.Ejecutar(ctx, entradaPrueba{})
			return err
		}, http.StatusTooManyRequests, false, "", nil},
		{"regla: 429 sin efectos", func(ctx context.Context) error { _, err := sinEfectos.Ejecutar(ctx, entradaPrueba{}); return err }, http.StatusTooManyRequests, true, "", regla},
		{"regla: 429 tras auditar", func(ctx context.Context) error {
			_, err := auditado.Ejecutar(ctx, entradaPrueba{Nombre: "r1"})
			return err
		}, http.StatusTooManyRequests, false, "", regla},
		{"regla: 409 conector_apagado sin efectos", func(ctx context.Context) error {
			_, err := sinEfectos.Ejecutar(ctx, entradaPrueba{})
			return err
		}, http.StatusConflict, true, "conector_apagado", regla},
		{"regla: 409 conector_apagado tras auditar", func(ctx context.Context) error {
			_, err := auditado.Ejecutar(ctx, entradaPrueba{Nombre: "r2"})
			return err
		}, http.StatusConflict, false, "conector_apagado", regla},
	} {
		t.Run(caso.nombre, func(t *testing.T) {
			ejecuciones := 0
			h := nucleo.MiddlewareIdempotencia(nucleo.OpcionesIdempotencia{Regla: caso.regla})(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				ejecuciones++
				if err := caso.correr(r.Context()); err != nil {
					t.Errorf("el caso falló: %v", err)
					w.WriteHeader(http.StatusInternalServerError)
					return
				}
				if ejecuciones == 1 {
					codigo := caso.codigo
					if codigo == "" {
						codigo = "tope"
					}
					nucleo.EscribirProblema(w, nucleo.NuevoProblema(caso.status, codigo, "Tope", "Espera"))
					return
				}
				w.WriteHeader(http.StatusCreated)
			}))
			clave := "efectos-" + pruebas.Unico()
			pedir := func() *httptest.ResponseRecorder {
				ctx := pruebas.ContextoUsuario(pool, 12, nucleo.PermUsuariosVer, nucleo.PermUsuariosCrear)
				r := httptest.NewRequest(http.MethodPost, "/api/v1/prueba-efectos", strings.NewReader(`{}`)).WithContext(ctx)
				r.Header.Set(nucleo.CabeceraIdempotencia, clave)
				w := httptest.NewRecorder()
				h.ServeHTTP(w, r)
				return w
			}
			if w := pedir(); w.Code != caso.status {
				t.Fatalf("primero: %d %s", w.Code, w.Body)
			}
			w := pedir()
			if caso.libera {
				if w.Code != http.StatusCreated || ejecuciones != 2 {
					t.Fatalf("sin efectos la clave se libera y se ejecuta de nuevo: %d (ejecuciones %d)", w.Code, ejecuciones)
				}
				return
			}
			if w.Code != caso.status || ejecuciones != 1 || w.Header().Get(nucleo.CabeceraRepetida) != "true" {
				t.Fatalf("con efectos se guarda y se repite sin ejecutar: %d %s (ejecuciones %d)", w.Code, w.Body, ejecuciones)
			}
		})
	}
}

// Un 5xx después de que un caso confirmó con efectos tampoco libera la clave: queda incierta.
func TestIdempotencia5xxTrasEfectosQuedaIncierta(t *testing.T) {
	pool := pruebas.Pool(t)
	auditado := casoPrueba(nil)
	ejecuciones := 0
	h := nucleo.MiddlewareIdempotencia(nucleo.OpcionesIdempotencia{})(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ejecuciones++
		if _, err := auditado.Ejecutar(r.Context(), entradaPrueba{Nombre: "z"}); err != nil {
			t.Errorf("el caso falló: %v", err)
		}
		nucleo.EscribirProblema(w, nucleo.NuevoProblema(http.StatusInternalServerError, "error_interno", "Error", "Falló después"))
	}))
	clave := "incierta-efectos-" + pruebas.Unico()
	pedir := func() *httptest.ResponseRecorder {
		ctx := pruebas.ContextoUsuario(pool, 13, nucleo.PermUsuariosCrear)
		r := httptest.NewRequest(http.MethodPost, "/api/v1/prueba-incierta", strings.NewReader(`{}`)).WithContext(ctx)
		r.Header.Set(nucleo.CabeceraIdempotencia, clave)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	if w := pedir(); w.Code != http.StatusInternalServerError {
		t.Fatalf("primero: %d", w.Code)
	}
	if w := pedir(); w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "idempotencia_resultado_incierto") || ejecuciones != 1 {
		t.Fatalf("con efectos, un 5xx deja la clave incierta: %d %s (ejecuciones %d)", w.Code, w.Body, ejecuciones)
	}
}
