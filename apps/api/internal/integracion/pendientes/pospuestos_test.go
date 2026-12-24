package pendientes_test

import (
	"context"
	"testing"
	"time"

	"github.com/HCDestroyer/iris/apps/api/internal/integracion/pendientes"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
)

// pendienteSimple encola un consumo de la empresa dada, vencido ya.
func (e *entorno) pendienteSimple(empresa int64, clave string) int64 {
	e.t.Helper()
	var id int64
	if err := e.pool.QueryRow(context.Background(), `INSERT INTO integracion.pendientes (empresa_id, sistema, operacion, idempotency_key, entidad, entidad_id, metodo,
		ruta, payload, depende_de, datos_incompletos, estado, proximo_intento)
		VALUES ($1, 'argosisp', 'consumo', $2, 'orden', '1', 'POST', '/prueba/pospuesto', '{}', '{}', false, 'pendiente', $3) RETURNING id`,
		empresa, clave, e.reloj).Scan(&id); err != nil {
		e.t.Fatal(err)
	}
	return id
}

func (e *entorno) llamadasA(ruta string) int {
	e.argos.mu.Lock()
	defer e.argos.mu.Unlock()
	n := 0
	for _, l := range e.argos.llamadas {
		if l.Ruta == ruta {
			n++
		}
	}
	return n
}

// Con la marca de empresa de prueba ilegible, el pendiente se pospone sin gastar intentos ni llamar
// a Argos (como en mensajería), y sale cuando la marca se puede leer.
func TestPendienteConMarcaIlegibleSePospone(t *testing.T) {
	e := nuevoEntorno(t)
	id := e.pendienteSimple(1, "iris:prueba:marca-ilegible")
	restaurar := pendientes.FijarLeerMarcas(func(context.Context, demo.Consultor, int64) (bool, bool, error) {
		return false, false, demo.ErrMarcaIlegible
	})
	for range 3 {
		e.procesar()
		e.reloj = e.reloj.Add(pendientes.EsperaMarcaDemo)
	}
	restaurar()
	if n := e.contar(`SELECT count(*) FROM integracion.pendientes WHERE id = $1 AND estado = 'pendiente' AND intentos = 0
		AND codigo_error = 'marca_demo_ilegible' AND tomado_en IS NULL`, id); n != 1 {
		t.Fatalf("la marca ilegible pospone sin gastar intentos: %v", e.consultarFila(id))
	}
	if n := e.llamadasA("/prueba/pospuesto"); n != 0 {
		t.Fatalf("sin la marca no se llama a Argos: %d", n)
	}
	e.procesar()
	if n := e.contar(`SELECT count(*) FROM integracion.pendientes WHERE id = $1 AND estado = 'hecho' AND intentos = 1`, id); n != 1 {
		t.Fatalf("con la marca legible sale: %v", e.consultarFila(id))
	}
}

// Contrato 0.18.0 §2.5: lo de una empresa retirada no sale ni queda terminal; se pospone con
// empresa_retirada sin gastar intentos y sale si la empresa se reactiva. Lo de una empresa demo que
// llega a equipos sigue terminal con empresa_demo.
func TestPendienteDeEmpresaRetiradaSePospone(t *testing.T) {
	e := nuevoEntorno(t)
	if _, err := e.pool.Exec(context.Background(), `UPDATE nucleo.empresas SET activa = false, retirada_en = now(), retirada_motivo = 'fuera_de_alcance' WHERE id = 2`); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = e.pool.Exec(context.Background(), `UPDATE nucleo.empresas SET activa = true, retirada_en = NULL, retirada_motivo = NULL WHERE id = 2`)
		demo.Invalidar()
	})
	demo.Invalidar()
	id := e.pendienteSimple(2, "iris:prueba:retirada")
	for range 2 {
		e.procesar()
		e.reloj = e.reloj.Add(pendientes.EsperaEmpresaRetirada + time.Minute)
	}
	if n := e.contar(`SELECT count(*) FROM integracion.pendientes WHERE id = $1 AND estado = 'pendiente' AND intentos = 0
		AND codigo_error = 'empresa_retirada'`, id); n != 1 {
		t.Fatalf("la empresa retirada pospone sin estado terminal: %v", e.consultarFila(id))
	}
	if n := e.llamadasA("/prueba/pospuesto"); n != 0 {
		t.Fatalf("lo de una empresa retirada no sale: %d", n)
	}
	// Argos la reactiva: sale.
	if _, err := e.pool.Exec(context.Background(), `UPDATE nucleo.empresas SET activa = true, retirada_en = NULL, retirada_motivo = NULL WHERE id = 2`); err != nil {
		t.Fatal(err)
	}
	demo.Invalidar()
	e.procesar()
	if n := e.contar(`SELECT count(*) FROM integracion.pendientes WHERE id = $1 AND estado = 'hecho'`, id); n != 1 {
		t.Fatalf("reactivada, sale: %v", e.consultarFila(id))
	}
	// Una empresa demo y retirada: lo que llega a equipos sigue terminal con empresa_demo.
	if _, err := e.pool.Exec(context.Background(), `UPDATE nucleo.empresas SET demo = true, demo_origen = 'admin', activa = false, retirada_en = now(),
		retirada_motivo = 'fuera_de_alcance' WHERE id = 2`); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = e.pool.Exec(context.Background(), `UPDATE nucleo.empresas SET demo = false, demo_origen = NULL WHERE id = 2`)
	})
	demo.Invalidar()
	var eq int64
	if err := e.pool.QueryRow(context.Background(), `INSERT INTO integracion.pendientes (empresa_id, sistema, operacion, idempotency_key, entidad, entidad_id, metodo,
		ruta, payload, depende_de, datos_incompletos, estado, proximo_intento)
		VALUES (2, 'argosisp', 'retiro', 'iris:prueba:demo-retiro', 'orden', '1', 'POST', '/prueba/retiro', '{}', '{}', false, 'pendiente', $1) RETURNING id`,
		e.reloj).Scan(&eq); err != nil {
		t.Fatal(err)
	}
	e.procesar()
	if n := e.contar(`SELECT count(*) FROM integracion.pendientes WHERE id = $1 AND codigo_error = 'empresa_demo' AND estado <> 'pendiente'`, eq); n != 1 {
		t.Fatalf("en la empresa demo sigue terminal: %v", e.consultarFila(eq))
	}
}

// consultarFila: el pendiente como JSON (para el mensaje de una prueba que falla).
func (e *entorno) consultarFila(id int64) string {
	var s string
	if err := e.pool.QueryRow(context.Background(), `SELECT row_to_json(p)::text FROM (SELECT estado, intentos, codigo_error, ultimo_error,
		proximo_intento FROM integracion.pendientes WHERE id = $1) p`, id).Scan(&s); err != nil {
		return err.Error()
	}
	return s
}
