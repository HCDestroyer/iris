package mensajeria_test

import (
	"net/http"
	"testing"
)

// Un ticket de un cliente de otro servidor Argos (contrato 0.20.0 §16) no se junta con una llamada de un
// cliente del Argos conectado, en ninguno de los dos órdenes.
func TestCentralitaTicketDeClienteExterno(t *testing.T) {
	x := nuevoBancoCentralita(t)
	x.conectar()
	cliente := x.clienteConMovil(movilUnico(), "Cliente Local")
	llamada := func(cli *int64) string {
		var id string
		if err := x.bd.QueryRow(x.ctx, `INSERT INTO mensajeria.llamadas (id, empresa_id, origen, centralita_id, id_externo, direccion, numero, cliente_id,
			coincidencias, estado, extension, sono_en, suena_hasta, terminada_en) VALUES (gen_random_uuid(), 1, 'centralita', $1, gen_random_uuid()::text,
			'entrante', '+50255509876', $2, 0, 'terminada', '201', now(), now(), now()) RETURNING id`, x.id, cli).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	var ticket int64
	if err := x.bd.QueryRow(x.ctx, `INSERT INTO soporte.tickets (empresa_id, prioridad, origen, asunto, sla_inicio, cliente_externo)
		VALUES (1, 'media', 'panel', 'De otro servidor', now(), true) RETURNING id`).Scan(&ticket); err != nil {
		t.Fatal(err)
	}
	vincular := func(id string) respuesta {
		return x.api(x.admin, http.MethodPost, "/centralitas/llamadas/"+id+"/vincular-ticket", map[string]any{"ticketId": ticket})
	}
	con := func(r respuesta) {
		t.Helper()
		x.exigir(r, http.StatusUnprocessableEntity)
		if r.cuerpo["type"] != "urn:iris:problema:cliente_distinto" {
			t.Fatalf("esperaba cliente_distinto: %v", r.cuerpo)
		}
	}
	con(vincular(llamada(&cliente)))
	sin := llamada(nil)
	x.exigir(vincular(sin), http.StatusOK)
	con(x.api(x.admin, http.MethodPost, "/centralitas/llamadas/"+sin+"/asociar-cliente", map[string]any{"clienteId": cliente}))
	var n int
	if err := x.bd.QueryRow(x.ctx, "SELECT count(*) FROM mensajeria.llamadas WHERE ticket_id = $1 AND cliente_id IS NOT NULL", ticket).Scan(&n); err != nil || n != 0 {
		t.Fatalf("llamadas de un cliente local en el ticket externo: %d %v", n, err)
	}
}
