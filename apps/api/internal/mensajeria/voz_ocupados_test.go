package mensajeria_test

import (
	"context"
	"testing"
	"time"
)

// Llamadas de WhatsApp y centralita a la vez (contratos/voz.md §3.13): a quien ya habla por la
// centralita (también por el teléfono de Iris) no le suena una de WhatsApp mientras haya alguien
// libre; si no queda nadie, sí le suena (en el panel, con «Pausar y contestar"). A quien ya habla
// por WhatsApp nunca le suena otra de WhatsApp.
func TestReceptoresExcluyenAQuienYaHabla(t *testing.T) {
	x := nuevaBandejaVoz(t)
	for _, s := range []string{
		`DELETE FROM mensajeria.conv_eventos WHERE conversacion_id IS NULL`,
		`DELETE FROM mensajeria.centralita_receptores`,
		`DELETE FROM mensajeria.llamadas WHERE origen = 'centralita'`,
		`DELETE FROM mensajeria.centralita_extensiones`,
		`DELETE FROM mensajeria.centralitas`,
	} {
		x.sql(s)
	}
	var central int64
	if err := x.bd.QueryRow(x.ctx, `INSERT INTO mensajeria.centralitas (empresa_id, nombre, host, usuario) VALUES (1, 'Oficina', '10.0.0.5', 'iris_lectura') RETURNING id`).
		Scan(&central); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = x.bd.Exec(context.Background(), `DELETE FROM mensajeria.llamadas WHERE origen = 'centralita' AND centralita_id = $1`, central)
		_, _ = x.bd.Exec(context.Background(), `DELETE FROM mensajeria.centralitas WHERE id = $1`, central)
	})
	// enCentralita: la persona habla (o marca, desde el teléfono de Iris) por la centralita.
	enCentralita := func(usuario int64, externo, estado string) string {
		var id string
		if err := x.bd.QueryRow(x.ctx, `INSERT INTO mensajeria.llamadas (id, empresa_id, origen, centralita_id, id_externo, direccion, numero, estado, usuario_id,
			extension, atendida_por, sono_en, suena_hasta, contestada_en) VALUES (gen_random_uuid(), 1, 'centralita', $1, $2, 'entrante', '+50255001122', $3, $4, '201',
			'persona', $5, $5, $5) RETURNING id::text`, central, externo, estado, usuario, x.reloj.Add(-time.Minute)).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	suena := func(llamada string, usuario int64) bool {
		return x.contar(`SELECT count(*) FROM mensajeria.conv_eventos WHERE llamada_id = $1::uuid AND tipo = 'llamada_entrante' AND usuario_id = $2`, llamada, usuario) > 0
	}
	x.recibe(x.agente, x.supervisor)

	// 1. El agente habla por la centralita y el supervisor está libre: solo le suena al supervisor.
	deAgente := enCentralita(x.agente.id, "1800.agente", "en_curso")
	num1, call1 := numeroCliente(), "wacid.ocupado1"+numeroCliente()
	x.connect(num1, call1)
	id1, _, _ := x.llamada(call1)
	if suena(id1, x.agente.id) || !suena(id1, x.supervisor.id) {
		t.Fatalf("con el supervisor libre: agente=%v supervisor=%v", suena(id1, x.agente.id), suena(id1, x.supervisor.id))
	}
	// Una saliente de la centralita que aún marca (el teléfono de Iris) también cuenta como ocupado.
	x.sql(`UPDATE mensajeria.llamadas SET estado = 'marcando', direccion = 'saliente' WHERE id = $1::uuid`, deAgente)
	num2, call2 := numeroCliente(), "wacid.ocupado2"+numeroCliente()
	x.connect(num2, call2)
	id2, _, _ := x.llamada(call2)
	if suena(id2, x.agente.id) || !suena(id2, x.supervisor.id) {
		t.Fatalf("marcando por la centralita: agente=%v supervisor=%v", suena(id2, x.agente.id), suena(id2, x.supervisor.id))
	}

	// 2. Los dos hablan por la centralita: no queda nadie libre y le suena a los dos.
	x.sql(`UPDATE mensajeria.llamadas SET estado = 'terminada', terminada_en = $2 WHERE id = ANY($1::uuid[])`, []string{id1, id2}, *x.reloj)
	x.sql(`UPDATE mensajeria.llamadas SET estado = 'en_curso', direccion = 'entrante' WHERE id = $1::uuid`, deAgente)
	enCentralita(x.supervisor.id, "1800.supervisor", "en_curso")
	num3, call3 := numeroCliente(), "wacid.ocupado3"+numeroCliente()
	x.connect(num3, call3)
	id3, _, _ := x.llamada(call3)
	if !suena(id3, x.agente.id) || !suena(id3, x.supervisor.id) {
		t.Fatalf("sin nadie libre: agente=%v supervisor=%v", suena(id3, x.agente.id), suena(id3, x.supervisor.id))
	}
	// Y la contesta sin colgar la de la centralita (el panel la pone en espera): reclamar no da 409.
	x.contestar(x.agente, id3)

	// 3. Quien ya habla por WhatsApp no recibe otra de WhatsApp, aunque no quede nadie libre.
	num4, call4 := numeroCliente(), "wacid.ocupado4"+numeroCliente()
	x.connect(num4, call4)
	id4, _, _ := x.llamada(call4)
	if suena(id4, x.agente.id) || !suena(id4, x.supervisor.id) {
		t.Fatalf("hablando por WhatsApp: agente=%v supervisor=%v", suena(id4, x.agente.id), suena(id4, x.supervisor.id))
	}
	// Terminada la de la centralita, quien solo tenía esa vuelve a ser de los libres.
	x.sql(`UPDATE mensajeria.llamadas SET estado = 'terminada', terminada_en = $1 WHERE origen = 'centralita' AND centralita_id = $2`, *x.reloj, central)
	x.sql(`UPDATE mensajeria.llamadas SET estado = 'terminada', terminada_en = $1 WHERE id = ANY($2::uuid[])`, *x.reloj, []string{id3, id4})
	num5, call5 := numeroCliente(), "wacid.ocupado5"+numeroCliente()
	x.connect(num5, call5)
	id5, _, _ := x.llamada(call5)
	if !suena(id5, x.agente.id) || !suena(id5, x.supervisor.id) {
		t.Fatalf("ya libres: agente=%v supervisor=%v", suena(id5, x.agente.id), suena(id5, x.supervisor.id))
	}
}
