package nucleo_test

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"syscall"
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

// Un 5xx después de llamar a otro sistema (EfectoExterno) no libera la clave: no se sabe si se hizo.
// Repetir la clave responde 409 idempotencia_resultado_incierto sin ejecutar; un 5xx sin efecto la
// sigue liberando.
func TestIdempotencia5xxTrasEfectoExternoQuedaIncierta(t *testing.T) {
	pool := pruebas.Pool(t)
	actor := contexto.Actor{Tipo: contexto.ActorUsuario, ID: 987656}
	for _, caso := range []struct {
		nombre   string
		externo  bool
		incierta bool
	}{
		{"502 tras llamar a otro sistema", true, true},
		{"502 sin efecto", false, false},
	} {
		t.Run(caso.nombre, func(t *testing.T) {
			ejecuciones := 0
			h := nucleo.MiddlewareIdempotencia(nucleo.OpcionesIdempotencia{})(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				ejecuciones++
				if caso.externo {
					nucleo.EfectoExterno(r.Context())
				}
				if ejecuciones == 1 {
					nucleo.EscribirProblema(w, nucleo.NuevoProblema(http.StatusBadGateway, "otro_no_responde", "No respondió", "El otro sistema no contestó"))
					return
				}
				w.WriteHeader(http.StatusCreated)
			}))
			clave := "incierta-" + pruebas.Unico()
			pedir := func() *httptest.ResponseRecorder {
				r := httptest.NewRequest(http.MethodPost, "/api/v1/prueba-incierta", strings.NewReader(`{"a":1}`))
				r.Header.Set(nucleo.CabeceraIdempotencia, clave)
				w := httptest.NewRecorder()
				h.ServeHTTP(w, r.WithContext(contexto.ConActor(nucleo.ConBD(context.Background(), pool), actor, contexto.Permisos{})))
				return w
			}
			if w := pedir(); w.Code != http.StatusBadGateway {
				t.Fatalf("primero: %d %s", w.Code, w.Body)
			}
			w := pedir()
			if caso.incierta {
				if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "idempotencia_resultado_incierto") || ejecuciones != 1 {
					t.Fatalf("tras un efecto externo el reintento no se ejecuta: %d %s (ejecuciones %d)", w.Code, w.Body, ejecuciones)
				}
				return
			}
			if w.Code != http.StatusCreated || ejecuciones != 2 {
				t.Fatalf("sin efecto la clave se libera: %d %s (ejecuciones %d)", w.Code, w.Body, ejecuciones)
			}
		})
	}
}

// Un pánico después de llamar a otro sistema deja la clave 'incierta' (como un 5xx); sin efecto la
// libera. Y una llamada que no llegó a salir (conexión rechazada) no cuenta como efecto: el 502
// libera la clave.
func TestIdempotenciaPanicoYConexionRechazada(t *testing.T) {
	pool := pruebas.Pool(t)
	actor := contexto.Actor{Tipo: contexto.ActorUsuario, ID: 987657}
	// Un puerto cerrado: la conexión se rechaza antes de enviar nada.
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	cerrado := "http://" + l.Addr().String()
	_ = l.Close()

	for _, caso := range []struct {
		nombre   string
		manejar  func(w http.ResponseWriter, r *http.Request, primera bool)
		incierta bool
	}{
		{"pánico tras un efecto externo", func(w http.ResponseWriter, r *http.Request, primera bool) {
			nucleo.EfectoExterno(r.Context())
			if primera {
				panic("falla después de llamar a otro sistema")
			}
			w.WriteHeader(http.StatusCreated)
		}, true},
		{"pánico sin efecto", func(w http.ResponseWriter, r *http.Request, primera bool) {
			if primera {
				panic("falla antes de todo")
			}
			w.WriteHeader(http.StatusCreated)
		}, false},
		{"conexión rechazada", func(w http.ResponseWriter, r *http.Request, primera bool) {
			if primera {
				err := nucleo.LlamadaExterna(r.Context(), func() error {
					resp, err := http.Post(cerrado, "application/json", strings.NewReader(`{}`))
					if err == nil {
						_ = resp.Body.Close()
					}
					return err
				})
				if err == nil || !nucleo.PeticionNoEnviada(err) {
					t.Errorf("la conexión debió rechazarse antes de enviar: %v", err)
				}
				nucleo.EscribirProblema(w, nucleo.NuevoProblema(http.StatusBadGateway, "otro_no_responde", "No respondió", "Sin conexión"))
				return
			}
			w.WriteHeader(http.StatusCreated)
		}, false},
	} {
		t.Run(caso.nombre, func(t *testing.T) {
			ejecuciones := 0
			h := nucleo.MiddlewareIdempotencia(nucleo.OpcionesIdempotencia{})(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				ejecuciones++
				caso.manejar(w, r, ejecuciones == 1)
			}))
			clave := "panico-" + pruebas.Unico()
			pedir := func() *httptest.ResponseRecorder {
				r := httptest.NewRequest(http.MethodPost, "/api/v1/prueba-panico", strings.NewReader(`{"a":1}`))
				r.Header.Set(nucleo.CabeceraIdempotencia, clave)
				w := httptest.NewRecorder()
				defer func() { _ = recover() }()
				h.ServeHTTP(w, r.WithContext(contexto.ConActor(nucleo.ConBD(context.Background(), pool), actor, contexto.Permisos{})))
				return w
			}
			pedir()
			w := pedir()
			if caso.incierta {
				if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "idempotencia_resultado_incierto") || ejecuciones != 1 {
					t.Fatalf("tras un efecto la clave queda incierta: %d %s (ejecuciones %d)", w.Code, w.Body, ejecuciones)
				}
				return
			}
			if w.Code != http.StatusCreated || ejecuciones != 2 {
				t.Fatalf("sin efecto la clave se libera: %d %s (ejecuciones %d)", w.Code, w.Body, ejecuciones)
			}
		})
	}
}

func TestPeticionNoEnviada(t *testing.T) {
	for _, caso := range []struct {
		err  error
		sale bool
	}{
		{nil, false},
		{&net.DNSError{Err: "no such host", Name: "meta.invalido"}, true},
		{&url.Error{Op: "Post", URL: "http://x", Err: &net.OpError{Op: "dial", Net: "tcp", Err: syscall.ECONNREFUSED}}, true},
		{&url.Error{Op: "Post", URL: "http://x", Err: &net.OpError{Op: "read", Net: "tcp", Err: syscall.ECONNRESET}}, false},
		{context.DeadlineExceeded, false},
	} {
		if got := nucleo.PeticionNoEnviada(caso.err); got != caso.sale {
			t.Errorf("%v: %v, se esperaba %v", caso.err, got, caso.sale)
		}
	}
}
