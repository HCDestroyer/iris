package notificaciones_test

import (
	"testing"

	"github.com/google/uuid"

	"github.com/HCDestroyer/iris/apps/api/internal/notificaciones"
)

// §17.12 (revisión de seguridad): el asistente cerró una conversación por faltas de respeto → campana
// de quienes supervisan las conversaciones de la empresa, una vez por evento; quien no supervisa, nada.
func TestAvisoConversacionCerradaPorRespeto(t *testing.T) {
	x := nuevoEntornoAvisos(t, false)
	supervisor := x.persona([]int64{1}, "supervisor")
	agente := x.persona([]int64{1}, "soporte")
	empresa := int64(1)
	in := notificaciones.EntradaAvisarConversacionCerrada{EventoID: uuid.Must(uuid.NewV7()), ConversacionID: 9876543, EmpresaID: &empresa, Motivo: "falta_respeto"}
	for i, repetir := range []bool{false, true} {
		r, err := x.notif.AvisarConversacionCerrada.Ejecutar(x.ctx, in)
		if err != nil {
			t.Fatal(err)
		}
		if (r.Avisos == 0) != repetir {
			t.Fatalf("vuelta %d: %d avisos", i, r.Avisos)
		}
	}
	contar := func(usuario int64) int {
		var n int
		if err := x.bd.QueryRow(x.ctx, `SELECT count(*) FROM notificaciones.avisos WHERE tipo = 'conversacion_cerrada_respeto' AND usuario_id = $1
			AND enlace = '/conversaciones/9876543' AND nivel = 'alerta'`, usuario).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	if contar(supervisor.id) != 1 || contar(agente.id) != 0 {
		t.Fatalf("avisos: supervisor %d, agente %d", contar(supervisor.id), contar(agente.id))
	}
	// Otro motivo: nada.
	in.EventoID, in.Motivo = uuid.Must(uuid.NewV7()), "otro"
	if r, err := x.notif.AvisarConversacionCerrada.Ejecutar(x.ctx, in); err != nil || r.Avisos != 0 {
		t.Fatalf("otro motivo: %+v %v", r, err)
	}
}
