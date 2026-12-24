package notificaciones_test

import (
	"context"
	"testing"

	"github.com/HCDestroyer/iris/apps/api/internal/notificaciones"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// Correo del sistema y push: la decisión sale de la empresa del correo o del dispositivo. La real
// envía, la demo no, y sin poder leer la marca se pospone (error: River reintenta).
func TestDemoCorreoYPushPorEmpresa(t *testing.T) {
	pool := pruebas.Pool(t)
	ctx := nucleo.ConBD(context.Background(), pool)
	if _, err := pool.Exec(ctx, `INSERT INTO nucleo.empresas (id, nombre, origen) VALUES (801, 'Real', 'argos'), (802, 'Prueba', 'argos') ON CONFLICT (id) DO NOTHING`); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE nucleo.empresas SET demo = (id = 802), demo_origen = CASE WHEN id = 802 THEN 'admin' END WHERE id IN (801, 802)`); err != nil {
		t.Fatal(err)
	}
	demo.Invalidar()
	m := notificaciones.Nuevo(notificaciones.Config{})
	// La consulta real lee empresa_id de notificaciones.correos o .dispositivos por id; aquí, la empresa directa.
	const empresa = `SELECT $1::bigint`
	if corta, err := m.CortaDemo(ctx, empresa, 801); err != nil || corta {
		t.Fatalf("la empresa real envía: corta=%v err=%v", corta, err)
	}
	if corta, err := m.CortaDemo(ctx, empresa, 802); err != nil || !corta {
		t.Fatalf("la empresa demo no envía: corta=%v err=%v", corta, err)
	}
	if corta, err := m.CortaDemo(ctx, `SELECT NULL::bigint WHERE $1::bigint > 0`, 1); err != nil || corta {
		t.Fatalf("sin empresa (instalación sin conector) envía: corta=%v err=%v", corta, err)
	}
	if _, err := m.CortaDemo(context.Background(), empresa, 801); err == nil {
		t.Fatal("sin base no decide: error para posponer")
	}
}
