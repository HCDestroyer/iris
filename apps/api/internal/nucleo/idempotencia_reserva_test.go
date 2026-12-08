package nucleo_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// Revisión de seguridad de #344 (hallazgo 2). A tarda más que Reclamo; B retoma la misma clave y
// ejecuta; A termina con un 503 (o un 429) y libera la clave. Antes, ese DELETE borraba la reserva
// de B, y una C con la misma clave corría en paralelo con B: la acción se ejecutaba tres veces. Con
// el token de reserva, A ya no libera ni completa la reserva de B: C recibe 409
// idempotencia_en_proceso, y al terminar B su respuesta queda guardada y se repite.
func TestIdempotenciaReservaRetomadaNoLaLiberaQuienLaPerdio(t *testing.T) {
	pool := pruebas.Pool(t)
	actor := contexto.Actor{Tipo: contexto.ActorUsuario, ID: 987655}
	// Reclamo largo y la reserva de A envejecida a mano (como TestIdempotenciaRetomaClaveAbandonada):
	// la prueba no depende de cuánto tarde el CI. B retoma porque la fila de A parece abandonada; C
	// llega con la reserva de B recién renovada, muy dentro del Reclamo.
	const reclamo = time.Minute

	var mu sync.Mutex
	ejecuciones := map[string]int{}
	sueltaA, sueltaB := make(chan struct{}), make(chan struct{})
	var soltarB sync.Once
	// Si la prueba falla antes de tiempo, B no queda colgado.
	t.Cleanup(func() { soltarB.Do(func() { close(sueltaB) }) })
	entroA, entroB := make(chan struct{}), make(chan struct{})
	h := nucleo.MiddlewareIdempotencia(nucleo.OpcionesIdempotencia{Reclamo: reclamo})(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		quien := r.Header.Get("X-Prueba")
		mu.Lock()
		ejecuciones[quien]++
		mu.Unlock()
		switch quien {
		case "A":
			close(entroA)
			<-sueltaA
			nucleo.EscribirProblema(w, nucleo.NuevoProblema(http.StatusServiceUnavailable, "no_disponible", "No disponible", "A falló"))
		case "B":
			close(entroB)
			<-sueltaB
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(`{"hecho":"B"}`))
		default:
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(`{"hecho":"` + quien + `"}`))
		}
	}))
	clave := "reserva-" + pruebas.Unico()
	pedir := func(quien string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodPost, "/api/v1/prueba-reserva", strings.NewReader(`{"a":1}`))
		r.Header.Set(nucleo.CabeceraIdempotencia, clave)
		r.Header.Set("X-Prueba", quien)
		ctx := contexto.ConActor(nucleo.ConBD(context.Background(), pool), actor, contexto.Permisos{})
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r.WithContext(ctx))
		return w
	}

	respuestas := map[string]*httptest.ResponseRecorder{}
	var wg sync.WaitGroup
	lanzar := func(quien string) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			w := pedir(quien)
			mu.Lock()
			respuestas[quien] = w
			mu.Unlock()
		}()
	}

	lanzar("A")
	<-entroA
	// A sigue en curso «más allá de Reclamo»: B (la misma petición) retoma la clave y ejecuta.
	if _, err := pool.Exec(context.Background(), `UPDATE nucleo.idempotencia SET updated_at = now() - interval '5 minutes'
		WHERE actor = $1 AND clave = $2`, "usuario:987655", clave); err != nil {
		t.Fatal(err)
	}
	lanzar("B")
	<-entroB
	// A termina con un 503: libera la clave, pero ya no es suya.
	close(sueltaA)
	for {
		mu.Lock()
		listoA := respuestas["A"] != nil
		mu.Unlock()
		if listoA {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	// C llega mientras B sigue: la reserva es de B y está viva.
	c := pedir("C")
	if c.Code != http.StatusConflict || !strings.Contains(c.Body.String(), "idempotencia_en_proceso") {
		t.Fatalf("C debe recibir 409 idempotencia_en_proceso mientras B ejecuta; recibió %d %s", c.Code, c.Body)
	}
	soltarB.Do(func() { close(sueltaB) })
	wg.Wait()

	mu.Lock()
	defer mu.Unlock()
	if ejecuciones["C"] != 0 {
		t.Fatalf("C se ejecutó en paralelo con B: %v", ejecuciones)
	}
	if respuestas["B"].Code != http.StatusCreated {
		t.Fatalf("B: %d %s", respuestas["B"].Code, respuestas["B"].Body)
	}
	// La respuesta de B quedó guardada: repetir la clave la devuelve sin ejecutar.
	mu.Unlock()
	d := pedir("D")
	mu.Lock()
	if d.Code != http.StatusCreated || d.Header().Get(nucleo.CabeceraRepetida) != "true" || d.Body.String() != `{"hecho":"B"}` || ejecuciones["D"] != 0 {
		t.Fatalf("D repite la respuesta de B: %d %s (ejecuciones %v)", d.Code, d.Body, ejecuciones)
	}
}
