package conector

import (
	"context"
	"testing"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	conectorbd "github.com/HCDestroyer/iris/apps/api/internal/integracion/conector/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// Contrato §15: es_demo del canje enciende la marca demo de Iris; una empresa sin es_demo queda
// real, y un canje posterior sin es_demo nunca la apaga.
func TestCanjeConEsDemo(t *testing.T) {
	pool := pruebas.Pool(t)
	registrar := auditoria.Nuevo(auditoria.Caso[EmpresaCanje, struct{}]{
		Accion: "prueba.registrar_empresa", Acceso: auditoria.Autenticado, SinEmpresa: true,
		Logica: func(ctx context.Context, t *auditoria.Tx, e EmpresaCanje) (struct{}, error) {
			return struct{}{}, registrarEmpresaCanje(ctx, t, conectorbd.New(t), e)
		},
	})
	ctx := pruebas.ContextoSistema(pool)
	verdadero := true
	for _, e := range []EmpresaCanje{{ID: 901, Nombre: "Real"}, {ID: 902, Nombre: "Fibra Demo", EsDemo: &verdadero}, {ID: 902, Nombre: "Fibra Demo"}} {
		if _, err := registrar.Ejecutar(ctx, e); err != nil {
			t.Fatal(err)
		}
	}
	var real, prueba bool
	var origen *string
	if err := pool.QueryRow(ctx, `SELECT (SELECT demo FROM nucleo.empresas WHERE id = 901), demo, demo_origen FROM nucleo.empresas WHERE id = 902`).Scan(&real, &prueba, &origen); err != nil {
		t.Fatal(err)
	}
	if real || !prueba || origen == nil || *origen != "argos" {
		t.Fatalf("901 real y 902 demo de Argos: real=%v demo=%v origen=%v", real, prueba, origen)
	}
	demo.Invalidar()
	if es, err := demo.EsDemo(ctx, pool, 902); err != nil || !es {
		t.Fatalf("los envíos de la 902 se cortan: %v %v", es, err)
	}
	var eventos int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM integracion.outbox WHERE evento = 'empresa.actualizada' AND empresa_id = 902 AND payload->'campos' ? 'demo'`).Scan(&eventos); err != nil || eventos != 1 {
		t.Fatalf("un solo empresa.actualizada con campos [demo]: %d %v", eventos, err)
	}
}
