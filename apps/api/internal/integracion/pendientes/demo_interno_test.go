package pendientes

import (
	"context"
	"strings"
	"testing"

	pendientesbd "github.com/HCDestroyer/iris/apps/api/internal/integracion/pendientes/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// Escrituras en Argos que llegan a equipos (activación, ACS, Nodo, retiro, cambio) o a personas
// (bienvenida): en la empresa demo quedan como error de negocio empresa_demo sin llamar a Argos; en
// la real siguen su camino (aquí, sin conector configurado, el intento normal).
func TestDemoPendientesDeEquiposPorEmpresa(t *testing.T) {
	pool := pruebas.Pool(t)
	ctx := nucleo.ConBD(context.Background(), pool)
	if _, err := pool.Exec(ctx, `INSERT INTO nucleo.empresas (id, nombre, origen) VALUES (701, 'Real', 'argos'), (702, 'Prueba', 'argos') ON CONFLICT (id) DO NOTHING`); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE nucleo.empresas SET demo = (id = 702), demo_origen = CASE WHEN id = 702 THEN 'admin' END WHERE id IN (701, 702)`); err != nil {
		t.Fatal(err)
	}
	demo.Invalidar()
	m := Nuevo(Config{})
	real, prueba := int64(701), int64(702)
	for op := range OperacionesEquipos {
		r := m.intentar(ctx, pendientesbd.IntegracionPendiente{ID: 1, EmpresaID: &prueba, Operacion: op, Payload: []byte(`{}`)})
		if !r.Negocio || r.Codigo != "empresa_demo" {
			t.Fatalf("%s en la empresa demo: debe quedar empresa_demo sin salir, vino %+v", op, r)
		}
		r = m.intentar(ctx, pendientesbd.IntegracionPendiente{ID: 1, EmpresaID: &real, Operacion: op, Payload: []byte(`{}`)})
		if r.Codigo == "empresa_demo" || !strings.Contains(r.Error, "conector Argos") {
			t.Fatalf("%s en la empresa real sigue el intento normal, vino %+v", op, r)
		}
	}
	// Lo que no llega a equipos (p. ej. consumo de material) sigue también en la empresa demo.
	r := m.intentar(ctx, pendientesbd.IntegracionPendiente{ID: 1, EmpresaID: &prueba, Operacion: OpConsumo, Payload: []byte(`{}`)})
	if r.Codigo == "empresa_demo" {
		t.Fatalf("el consumo de material de la empresa demo sí habla con Argos, vino %+v", r)
	}
}
