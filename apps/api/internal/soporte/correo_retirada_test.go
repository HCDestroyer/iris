package soporte_test

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"github.com/riverqueue/river"

	integracionpkg "github.com/HCDestroyer/iris/apps/api/internal/integracion"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
	"github.com/HCDestroyer/iris/apps/api/internal/soporte"
)

// Revisión 2 de la PR #430 (punto 5): el correo de soporte de una empresa retirada no sale ni queda
// «enviado»: se pospone (River snooze) y sale al reactivarse. El de la empresa real sale normal.
func TestCorreoDeEmpresaRetiradaSePospone(t *testing.T) {
	registrarEmpresas(t, 73, 74)
	ag := agente(t)
	pool := pruebas.Pool(t)
	salientes := map[int64]int64{}
	escenarios := map[int64]escenario{}
	for _, empresa := range []int64{73, 74} {
		asignarEmpresa(t, ag, empresa)
		ctx := comoEnEmpresa(t, ag, empresa, append(permisosTickets, permisosBuzones...)...)
		e := nuevoEscenario(t, ctx)
		id := "r." + pruebas.Unico() + "@cliente"
		e.imap.agregar(t, crudo(pruebas.Correo("cliente"), "Sin servicio", id, "No tengo internet"))
		e.leerYProcesar(t)
		tk := *entranteDe(t, e.buzon.ID, id).ticketID
		r, err := e.m.ResponderTicket.Ejecutar(ctx, soporte.EntradaResponderTicket{ID: tk, Cuerpo: "Lo revisamos."})
		if err != nil {
			t.Fatal(err)
		}
		payload, _ := json.Marshal(map[string]any{"ticket_id": tk, "mensaje_id": r.Mensaje.ID})
		if err := e.m.AlResponderTicket(e.sis, integracionpkg.Evento{Evento: "ticket.respondido", Payload: payload}); err != nil {
			t.Fatal(err)
		}
		var saliente int64
		if err := pool.QueryRow(context.Background(), "SELECT max(id) FROM soporte.correos_salientes WHERE ticket_id = $1", tk).Scan(&saliente); err != nil {
			t.Fatal(err)
		}
		salientes[empresa], escenarios[empresa] = saliente, e
	}
	retirar := func(retirada bool) {
		t.Helper()
		if _, err := pool.Exec(context.Background(), `UPDATE nucleo.empresas SET activa = $1, retirada_en = CASE WHEN $1 THEN NULL ELSE now() END,
			retirada_motivo = CASE WHEN $1 THEN NULL ELSE 'inactiva_en_argos' END WHERE id = 74`, !retirada); err != nil {
			t.Fatal(err)
		}
		demo.Invalidar()
	}
	retirar(true)
	t.Cleanup(demo.Invalidar)

	real := escenarios[73]
	if err := real.m.EnviarCorreo(real.sis, salientes[73]); err != nil || len(real.smtp.recibidos()) != 1 {
		t.Fatalf("la empresa real envía: %v, %d", err, len(real.smtp.recibidos()))
	}
	ret := escenarios[74]
	err := ret.m.EnviarCorreo(ret.sis, salientes[74])
	var snooze *river.JobSnoozeError
	if !errors.As(err, &snooze) || snooze.Duration != demo.EsperaRetirada {
		t.Fatalf("la empresa retirada se pospone %v, vino %v", demo.EsperaRetirada, err)
	}
	estado := func() string {
		var s string
		if err := pool.QueryRow(context.Background(), "SELECT estado FROM soporte.correos_salientes WHERE id = $1", salientes[74]).Scan(&s); err != nil {
			t.Fatal(err)
		}
		return s
	}
	if len(ret.smtp.recibidos()) != 0 || estado() == "enviado" {
		t.Fatalf("el correo de la empresa retirada no sale ni queda enviado: %d %s", len(ret.smtp.recibidos()), estado())
	}
	retirar(false)
	if err := ret.m.EnviarCorreo(ret.sis, salientes[74]); err != nil || len(ret.smtp.recibidos()) != 1 || estado() != "enviado" {
		t.Fatalf("reactivada, sale: %v %d %s", err, len(ret.smtp.recibidos()), estado())
	}
}
