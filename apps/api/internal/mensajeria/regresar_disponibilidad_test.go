package mensajeria_test

import (
	"fmt"
	"net/http"
	"slices"
	"sync"
	"testing"
	"time"
)

// Volver a disponible al regresar (contratos/conversaciones.md §14.5).

const rutaRegresar = "/conversaciones/disponibilidad/regresar"

// inactiva deja al agente no_disponible por inactividad (16 min sin actividad) y devuelve su version.
func (b *bandeja) inactiva(p persona) any {
	b.t.Helper()
	b.disponible(p, "disponible")
	*b.reloj = b.reloj.Add(16 * time.Minute)
	b.m.VencerDisponibilidad(b.ctx, b.bd)
	g := b.api(p, http.MethodGet, "/conversaciones/disponibilidad", nil)
	b.exigir(g, http.StatusOK, "estado", "no_disponible", "origen", "inactividad")
	return g.cuerpo["version"]
}

func (b *bandeja) eventosDisp(p persona, origen string) int {
	b.t.Helper()
	return b.contar(`SELECT count(*) FROM integracion.outbox WHERE evento = 'agente.disponibilidad_cambiada' AND payload->>'usuario_id' = $1 AND payload->>'origen' = $2`,
		fmt.Sprint(p.id), origen)
}

// restaurarAjustes deja los ajustes de la empresa 1 como de fábrica al terminar.
func restaurarAjustes(b *bandeja) {
	b.t.Cleanup(func() {
		_, _ = b.bd.Exec(b.ctx, `UPDATE mensajeria.ajustes_bandeja SET minutos_inactividad = 15, volver_al_regresar = true WHERE empresa_id = 1`)
	})
}

func TestDisponibilidadRegreso(t *testing.T) {
	b := nuevaBandeja(t, nil)
	restaurarAjustes(b)
	_, _ = b.bd.Exec(b.ctx, `UPDATE mensajeria.ajustes_bandeja SET minutos_inactividad = 15, volver_al_regresar = true WHERE empresa_id = 1`)
	g := b.api(b.agente, http.MethodGet, "/conversaciones/disponibilidad", nil)
	b.exigir(g, http.StatusOK, "volverAlRegresar", "true")
	// Sin fila (nunca se puso disponible): no aplica.
	b.exigirProblema(b.api(b.agente, http.MethodPost, rutaRegresar, map[string]any{"version": 1}), http.StatusUnprocessableEntity, "regreso_no_aplica")

	v := b.inactiva(b.agente)
	// Una version vieja: 409.
	b.exigir(b.api(b.agente, http.MethodPost, rutaRegresar, map[string]any{"version": v.(float64) - 1}), http.StatusConflict)
	r := b.apiClave(b.agente, http.MethodPost, rutaRegresar, "regreso-1", map[string]any{"version": v})
	b.exigir(r, http.StatusOK, "estado", "disponible", "origen", "regreso")
	if b.eventosDisp(b.agente, "regreso") != 1 {
		t.Fatal("agente.disponibilidad_cambiada regreso")
	}
	auditadas := func() int {
		return b.contar(`SELECT count(*) FROM auditoria.acciones WHERE accion = 'conversaciones.regresar_disponibilidad' AND resultado = 'ok' AND actor_id = $1`, b.agente.id)
	}
	if auditadas() != 1 {
		t.Fatalf("el regreso se audita una vez: %d", auditadas())
	}
	// Idempotente: la misma clave repite la respuesta; sin clave y ya disponible, solo anota la actividad.
	b.exigir(b.apiClave(b.agente, http.MethodPost, rutaRegresar, "regreso-1", map[string]any{"version": v}), http.StatusOK, "estado", "disponible", "origen", "regreso")
	b.exigir(b.api(b.agente, http.MethodPost, rutaRegresar, map[string]any{"version": v}), http.StatusOK, "estado", "disponible", "origen", "regreso")
	if b.eventosDisp(b.agente, "regreso") != 1 || auditadas() != 1 {
		t.Fatalf("repetir no emite ni audita: eventos %d, auditoría %d", b.eventosDisp(b.agente, "regreso"), auditadas())
	}
	// Volvió con actividad: el barrido no la vence otra vez; a los 16 min sin actividad, sí.
	b.m.VencerDisponibilidad(b.ctx, b.bd)
	b.exigir(b.api(b.agente, http.MethodGet, "/conversaciones/disponibilidad", nil), http.StatusOK, "estado", "disponible")
	*b.reloj = b.reloj.Add(16 * time.Minute)
	b.m.VencerDisponibilidad(b.ctx, b.bd)
	b.exigir(b.api(b.agente, http.MethodGet, "/conversaciones/disponibilidad", nil), http.StatusOK, "estado", "no_disponible", "origen", "inactividad")

	// Nunca vuelve sola si no quedó así por inactividad: manual, horario o cierre de sesión.
	b.disponible(b.agente, "disponible")
	d := b.disponible(b.agente, "no_disponible")
	b.exigirProblema(b.api(b.agente, http.MethodPost, rutaRegresar, map[string]any{"version": d["version"]}), http.StatusUnprocessableEntity, "regreso_no_aplica")
	for _, origen := range []string{"horario", "cierre_sesion"} {
		if _, err := b.bd.Exec(b.ctx, `UPDATE mensajeria.disponibilidad SET origen = $2 WHERE id = $1`, dispID(b, b.agente), origen); err != nil {
			t.Fatal(err)
		}
		b.exigirProblema(b.api(b.agente, http.MethodPost, rutaRegresar, map[string]any{"version": d["version"]}), http.StatusUnprocessableEntity, "regreso_no_aplica")
	}
	// Eligió otro estado mientras tanto (aquí, disponible y no disponible a mano): la version vieja da 409.
	v = b.inactiva(b.agente)
	b.disponible(b.agente, "disponible")
	b.disponible(b.agente, "no_disponible")
	b.exigir(b.api(b.agente, http.MethodPost, rutaRegresar, map[string]any{"version": v}), http.StatusConflict)

	// La empresa lo apaga: 422 y el evento de ajustes lo dice.
	v = b.inactiva(b.agente)
	aj := b.api(b.supervisor, http.MethodGet, "/conversaciones/ajustes", nil)
	b.exigir(aj, http.StatusOK, "volverAlRegresar", "true")
	b.exigir(b.api(b.agente, http.MethodPost, "/conversaciones/ajustes", map[string]any{"version": aj.cuerpo["version"], "minutosInactividad": 15, "volverAlRegresar": false}),
		http.StatusForbidden)
	r = b.api(b.supervisor, http.MethodPost, "/conversaciones/ajustes", map[string]any{"version": aj.cuerpo["version"], "minutosInactividad": 15, "volverAlRegresar": false})
	b.exigir(r, http.StatusOK, "volverAlRegresar", "false")
	var campos []string
	var volver bool
	if err := b.bd.QueryRow(b.ctx, `SELECT ARRAY(SELECT jsonb_array_elements_text(payload->'campos')), (payload->>'volver_al_regresar')::boolean FROM integracion.outbox
		WHERE evento = 'conversaciones.ajustes_cambiados' AND payload->>'empresa_id' = '1' ORDER BY id DESC LIMIT 1`).Scan(&campos, &volver); err != nil {
		t.Fatal(err)
	}
	if volver || !slices.Contains(campos, "volver_al_regresar") {
		t.Fatalf("conversaciones.ajustes_cambiados: campos %v, volver_al_regresar %v", campos, volver)
	}
	b.exigir(b.api(b.agente, http.MethodGet, "/conversaciones/disponibilidad", nil), http.StatusOK, "volverAlRegresar", "false")
	b.exigirProblema(b.api(b.agente, http.MethodPost, rutaRegresar, map[string]any{"version": v}), http.StatusUnprocessableEntity, "regreso_apagado")
	// Sin el campo, el ajuste queda como estaba.
	r = b.api(b.supervisor, http.MethodPost, "/conversaciones/ajustes", map[string]any{"version": r.cuerpo["version"], "minutosInactividad": 20})
	b.exigir(r, http.StatusOK, "volverAlRegresar", "false", "minutosInactividad", "20")
	r = b.api(b.supervisor, http.MethodPost, "/conversaciones/ajustes", map[string]any{"version": r.cuerpo["version"], "minutosInactividad": 15, "volverAlRegresar": true})
	b.exigir(r, http.StatusOK, "volverAlRegresar", "true")
	b.exigir(b.api(b.agente, http.MethodPost, rutaRegresar, map[string]any{"version": v}), http.StatusOK, "estado", "disponible", "origen", "regreso")
}

func TestDisponibilidadRegresoFueraDeHorario(t *testing.T) {
	b := nuevaBandeja(t, nil)
	restaurarAjustes(b)
	_, _ = b.bd.Exec(b.ctx, `UPDATE mensajeria.ajustes_bandeja SET minutos_inactividad = 15, volver_al_regresar = true WHERE empresa_id = 1`)
	// Horario de su cola: 12:00–13:00 Guatemala.
	h := b.horario(todosLosDias("12:00", "13:00"), nil)
	cola := b.colaActual(b.cola)
	b.exigir(b.api(b.supervisor, http.MethodPost, fmt.Sprintf("/colas/%d/actualizar", b.cola), map[string]any{"version": cola["version"], "nombre": cola["nombre"],
		"slaRespuestaMin": 60, "horarioId": h["id"]}), http.StatusOK)
	*b.reloj = time.Date(2026, 11, 5, 18, 30, 0, 0, time.UTC)
	v := b.inactiva(b.agente) // 12:46: inactividad, aún en horario
	*b.reloj = time.Date(2026, 11, 5, 19, 5, 0, 0, time.UTC)
	b.exigirProblema(b.api(b.agente, http.MethodPost, rutaRegresar, map[string]any{"version": v}), http.StatusUnprocessableEntity, "fuera_de_horario")
	// Dentro del horario sí vuelve, con el cierre de su franja.
	*b.reloj = time.Date(2026, 11, 6, 18, 10, 0, 0, time.UTC)
	r := b.api(b.agente, http.MethodPost, rutaRegresar, map[string]any{"version": v})
	b.exigir(r, http.StatusOK, "estado", "disponible", "origen", "regreso")
	if r.cuerpo["horarioHasta"] != "2026-11-06T19:00:00Z" {
		t.Fatalf("horarioHasta: %v", r.cuerpo)
	}
}

// Carrera con el mantenimiento: el barrido leyó la lista (agente disponible y vencido) y antes de
// bloquear la fila llega su actividad por el regreso; con la fila bloqueada ya no la vence.
func TestDisponibilidadRegresoCarreraConBarrido(t *testing.T) {
	b := nuevaBandeja(t, nil)
	restaurarAjustes(b)
	_, _ = b.bd.Exec(b.ctx, `UPDATE mensajeria.ajustes_bandeja SET minutos_inactividad = 15, volver_al_regresar = true WHERE empresa_id = 1`)
	b.disponible(b.agente, "disponible")
	*b.reloj = b.reloj.Add(20 * time.Minute)
	id := dispID(b, b.agente)
	var una sync.Once
	b.m.FijarFallarFila(func(fila int64) error {
		if fila == id {
			una.Do(func() {
				b.exigir(b.api(b.agente, http.MethodPost, rutaRegresar, map[string]any{"version": 1}), http.StatusOK, "estado", "disponible")
			})
		}
		return nil
	})
	b.m.VencerDisponibilidad(b.ctx, b.bd)
	b.m.FijarFallarFila(nil)
	b.exigir(b.api(b.agente, http.MethodGet, "/conversaciones/disponibilidad", nil), http.StatusOK, "estado", "disponible")
	if n := b.eventosDisp(b.agente, "inactividad"); n != 0 {
		t.Fatalf("el barrido la venció tras la actividad: %d", n)
	}

	// Regreso y barrido a la vez sobre una fila en inactividad: termina disponible, con un solo regreso.
	*b.reloj = b.reloj.Add(20 * time.Minute)
	b.m.VencerDisponibilidad(b.ctx, b.bd)
	g := b.api(b.agente, http.MethodGet, "/conversaciones/disponibilidad", nil)
	b.exigir(g, http.StatusOK, "origen", "inactividad")
	var wg sync.WaitGroup
	for i := range 6 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if i%2 == 0 {
				b.m.VencerDisponibilidad(b.ctx, b.bd)
				return
			}
			r := b.api(b.agente, http.MethodPost, rutaRegresar, map[string]any{"version": g.cuerpo["version"]})
			if r.status != http.StatusOK {
				t.Errorf("regreso en paralelo: %d %v", r.status, r.cuerpo)
			}
		}()
	}
	wg.Wait()
	b.exigir(b.api(b.agente, http.MethodGet, "/conversaciones/disponibilidad", nil), http.StatusOK, "estado", "disponible", "origen", "regreso")
	if n := b.eventosDisp(b.agente, "regreso"); n != 1 {
		t.Fatalf("regresos: %d", n)
	}
}
