package argos_test

import (
	"testing"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
)

// Contrato §15: el canje de Argos trae es_demo en empresas[]. Con true, Iris marca la empresa como
// demo (origen argos) y corta sus envíos; con false o sin el campo, la empresa queda real.
func TestCanjeEmpresaDemoDeArgos(t *testing.T) {
	e := nuevoEntorno(t)
	if _, err := e.pool.Exec(t.Context(), `DELETE FROM nucleo.empresas WHERE id IN (61, 62, 63) AND NOT EXISTS (SELECT 1 FROM nucleo.usuarios_empresas ue WHERE ue.empresa_id = nucleo.empresas.id)`); err != nil {
		t.Fatal(err)
	}
	e.argos.con(func() {
		conAlcance(false, map[string]any{"id": 1, "nombre": "Cable Norte", "nit": "1234567", "es_demo": false},
			map[string]any{"id": 61, "nombre": "Fibra Demo", "nit": nil, "es_demo": true},
			map[string]any{"id": 62, "nombre": "Cable Real", "nit": nil, "es_demo": false},
			map[string]any{"id": 63, "nombre": "Sin campo", "nit": nil})(e.argos)
	})
	e.conectado()
	if n := e.contar(`SELECT count(*) FROM nucleo.empresas WHERE id = 61 AND demo AND demo_origen = 'argos'`); n != 1 {
		t.Fatal("es_demo true marca la empresa demo con origen argos")
	}
	if n := e.contar(`SELECT count(*) FROM nucleo.empresas WHERE id IN (1, 62, 63) AND demo`); n != 0 {
		t.Fatal("es_demo false o ausente: la empresa queda real")
	}
	demo.Invalidar()
	for empresa, corta := range map[int64]bool{61: true, 62: false} {
		if c, err := demo.Cortar(t.Context(), e.pool, &empresa); err != nil || c != corta {
			t.Fatalf("empresa %d: corta=%v err=%v", empresa, c, err)
		}
	}
}
