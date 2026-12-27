package mensajeria_test

import (
	"fmt"
	"net/http"
	"testing"
	"time"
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

// Llamar desde un ticket externo: el número lo pone el servidor (el de la copia) y la llamada queda en ese
// ticket y sin cliente, aunque un cliente del Argos conectado tenga el mismo número.
func TestTelefonoLlamarDesdeTicketExterno(t *testing.T) {
	b := nuevoBancoTelefono(t)
	b.clienteConMovil("44447777", "Cliente Local")
	ticket := func(telefono, contacto any) (id int64) {
		if err := b.bd.QueryRow(b.ctx, `INSERT INTO soporte.tickets (empresa_id, prioridad, origen, asunto, sla_inicio, cliente_externo, contacto_telefono)
			VALUES (1, 'media', 'panel', 'De otro servidor', now(), true, $1) RETURNING id`, contacto).Scan(&id); err != nil {
			t.Fatal(err)
		}
		b.sql(`INSERT INTO soporte.ticket_cliente_externo (ticket_id, servidor_uid, empresa_remota_id, cliente_remoto_id, servidor_nombre, empresa_nombre, codigo, nombre, telefono, leido_en)
			VALUES ($1, gen_random_uuid(), 1, 877, 'Sur', 'Cable Sur', 'C-877', 'Pedro', $2, now())`, id, telefono)
		return id
	}
	llamar := func(id int64, telefono string) respuesta {
		c := map[string]any{"ticketId": id}
		if telefono != "" {
			c["telefono"] = telefono
		}
		return b.api(b.agente, http.MethodPost, "/telefono/llamar", c)
	}
	id := ticket("4444 7777 / 2222-3333", "5555-8888")
	for telefono, numero := range map[string]string{"": "+50244447777", "principal": "+50244447777", "movil": "+50244447777", "contacto": "+50255558888"} {
		r := llamar(id, telefono)
		b.exigir(r, http.StatusCreated)
		l := r.cuerpo["llamada"].(map[string]any)
		if l["numero"] != numero || l["ticketId"] != float64(id) || l["contacto"].(map[string]any)["clienteId"] != nil {
			t.Errorf("%q: %v", telefono, l)
		}
		if p := b.outbox("llamada.saliente_iniciada", l["id"].(string)); p["ticket_id"] != float64(id) {
			t.Errorf("evento: %v", p)
		}
	}
	r := b.api(b.agente, http.MethodGet, fmt.Sprintf("/centralitas/llamadas?ticketId=%d", id), nil)
	b.exigir(r, http.StatusOK)
	if n := len(r.cuerpo["data"].([]any)); n != 4 {
		t.Errorf("llamadas del ticket: %d", n)
	}
	// Sin teléfono en la copia, el del contacto; sin ninguno, o si se pidió el que no hay, no se llama.
	b.exigir(llamar(ticket(nil, "5555-8888"), ""), http.StatusCreated)
	b.exigirProblema(llamar(ticket(nil, "5555-8888"), "principal"), http.StatusUnprocessableEntity, "sin_contacto")
	b.exigirProblema(llamar(ticket(nil, nil), ""), http.StatusUnprocessableEntity, "sin_contacto")
	b.exigirProblema(llamar(ticket("+1 555 123 4567", nil), ""), http.StatusUnprocessableEntity, "destino_no_permitido")
	// De otra empresa: no existe.
	otro := ticket("4444-7777", nil)
	b.sql(`UPDATE soporte.tickets SET empresa_id = 2 WHERE id = $1`, otro)
	b.exigir(llamar(otro, ""), http.StatusNotFound)
}

// Si el aviso de la centralita llega cuando la llamada del ticket externo ya se cerró, o se anonimizó, no se
// crea otra fila: por el número quedaría a nombre de un cliente del Argos conectado.
func TestTelefonoTicketExternoAvisoTardio(t *testing.T) {
	b := nuevoBancoTelefono(t)
	b.arrancar()
	movil := movilUnico()
	b.clienteConMovil(movil, "Cliente Local")
	var id int64
	if err := b.bd.QueryRow(b.ctx, `INSERT INTO soporte.tickets (empresa_id, prioridad, origen, asunto, sla_inicio, cliente_externo, contacto_telefono)
		VALUES (1, 'media', 'panel', 'De otro servidor', now(), true, $1) RETURNING id`, movil).Scan(&id); err != nil {
		t.Fatal(err)
	}
	marca := func(linkedid, numero string) {
		b.ami.Emitir("Event", "DialBegin", "Channel", "PJSIP/201-1", "DestChannel", "PJSIP/troncal-2", "DestExten", "9"+numero, "Linkedid", linkedid)
	}
	for i, cambio := range []string{"estado = 'perdida', terminada_en = now()", "numero = ''"} {
		r := b.api(b.agente, http.MethodPost, "/telefono/llamar", map[string]any{"ticketId": id})
		b.exigir(r, http.StatusCreated)
		b.sql(`UPDATE mensajeria.llamadas SET `+cambio+` WHERE id = $1`, r.cuerpo["llamada"].(map[string]any)["id"])
		tardio, testigo := fmt.Sprintf("1900.%d1", i), fmt.Sprintf("1900.%d2", i)
		marca(tardio, movil)
		// El testigo entra después: cuando ya está, el tardío se procesó.
		otro := movilUnico()
		b.clienteConMovil(otro, "Testigo")
		if i == 1 {
			// Con el número ya borrado, durante 2 minutos no se sabe cuál era: lo de esa extensión no se registra.
			time.Sleep(300 * time.Millisecond)
		} else {
			marca(testigo, otro)
			b.hasta(func() bool { return b.cuantas(testigo) == 1 }, "el testigo no llegó")
		}
		if n := b.cuantas(tardio); n != 0 {
			t.Errorf("%s: se creó otra fila", cambio)
		}
	}
}

func (b *bancoTelefono) cuantas(linkedid string) (n int) {
	b.t.Helper()
	if err := b.bd.QueryRow(b.ctx, "SELECT count(*) FROM mensajeria.llamadas WHERE centralita_id = $1 AND id_externo = $2", b.id, linkedid).Scan(&n); err != nil {
		b.t.Fatal(err)
	}
	return n
}
