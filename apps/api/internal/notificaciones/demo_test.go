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

// Revisión 2 de la PR #430 (punto 5): una empresa retirada no es demo. Su correo y su push no salen
// ni quedan como enviados («demo:…»): el envío se pospone (CorteRetirada) y sale al reactivarse. La
// empresa real sigue enviando.
func TestCorreoYPushDeEmpresaRetirada(t *testing.T) {
	pool := pruebas.Pool(t)
	ctx := nucleo.ConBD(context.Background(), pool)
	if _, err := pool.Exec(ctx, `INSERT INTO nucleo.empresas (id, nombre, origen) VALUES (805, 'Real', 'argos'), (806, 'Retirada', 'argos') ON CONFLICT (id) DO NOTHING`); err != nil {
		t.Fatal(err)
	}
	retirar := func(retirada bool) {
		t.Helper()
		if _, err := pool.Exec(ctx, `UPDATE nucleo.empresas SET activa = $1, retirada_en = CASE WHEN $1 THEN NULL ELSE now() END,
			retirada_motivo = CASE WHEN $1 THEN NULL ELSE 'fuera_de_alcance' END WHERE id = 806`, !retirada); err != nil {
			t.Fatal(err)
		}
		demo.Invalidar()
	}
	retirar(true)
	t.Cleanup(func() { retirar(false) })
	m := notificaciones.Nuevo(notificaciones.Config{})
	const empresa = `SELECT $1::bigint`
	if c, err := m.DecidirDemo(ctx, empresa, 805); err != nil || c != demo.Sale {
		t.Fatalf("la empresa real envía: %v %v", c, err)
	}
	if c, err := m.DecidirDemo(ctx, empresa, 806); err != nil || c != demo.CorteRetirada {
		t.Fatalf("la retirada se pospone (no es demo): %v %v", c, err)
	}
	retirar(false)
	if c, err := m.DecidirDemo(ctx, empresa, 806); err != nil || c != demo.Sale {
		t.Fatalf("reactivada, envía: %v %v", c, err)
	}
}

// Con filas reales: la empresa sale del correo encolado y del dispositivo registrado (las mismas
// consultas que usan el envío de correo y el push). La real envía; la demo no.
func TestDemoCorteConFilasReales(t *testing.T) {
	e := nuevoEntorno(t, true)
	ctx := nucleo.ConBD(context.Background(), e.bd)
	if _, err := e.bd.Exec(ctx, `INSERT INTO nucleo.empresas (id, nombre, origen) VALUES (803, 'Real', 'argos'), (804, 'Prueba', 'argos') ON CONFLICT (id) DO NOTHING`); err != nil {
		t.Fatal(err)
	}
	if _, err := e.bd.Exec(ctx, `UPDATE nucleo.empresas SET demo = (id = 804), demo_origen = CASE WHEN id = 804 THEN 'admin' END WHERE id IN (803, 804)`); err != nil {
		t.Fatal(err)
	}
	demo.Invalidar()
	m := notificaciones.Nuevo(notificaciones.Config{})
	for _, c := range []struct {
		empresa int64
		corta   bool
	}{{803, false}, {804, true}} {
		p := e.persona([]int64{c.empresa}, "tecnico")
		var correo int64
		if err := e.bd.QueryRow(ctx, `INSERT INTO notificaciones.correos (usuario_id, empresa_id, tipo, clave, para, asunto, estado)
			VALUES ($1, $2, 'asistente_tope', $3, 'alguien@example.com', 'Aviso', 'pendiente') RETURNING id`, p.id, c.empresa, pruebas.Unico()).Scan(&correo); err != nil {
			t.Fatal(err)
		}
		if corta, err := m.CortaDemo(ctx, notificaciones.ConsultaEmpresaCorreo, correo); err != nil || corta != c.corta {
			t.Fatalf("correo de la empresa %d: corta=%v err=%v", c.empresa, corta, err)
		}
		r := e.esperar(e.api(p, "POST", "/api/v1/dispositivos", map[string]any{"token": tokenFCM() + pruebas.Unico()[:6], "plataforma": "android", "appVersion": "1.0.0"}), 201)
		dispositivo := int64(r.cuerpo["id"].(float64))
		if e.contar(`SELECT count(*) FROM notificaciones.dispositivos WHERE id = $1 AND empresa_id = $2`, dispositivo, c.empresa) != 1 {
			t.Fatalf("el dispositivo queda en la empresa activa %d", c.empresa)
		}
		if corta, err := m.CortaDemo(ctx, notificaciones.ConsultaEmpresaDispositivo, dispositivo); err != nil || corta != c.corta {
			t.Fatalf("push de la empresa %d: corta=%v err=%v", c.empresa, corta, err)
		}
	}
	if _, err := m.CortaDemo(ctx, notificaciones.ConsultaEmpresaCorreo, -1); err == nil {
		t.Fatal("un correo que no existe no se decide (error)")
	}
}
