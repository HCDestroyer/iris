package demo_test

import (
	"bytes"
	"context"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/HCDestroyer/iris/apps/api/internal/demo"
	modo "github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
	"github.com/HCDestroyer/iris/apps/api/internal/soporte"
)

func TestMain(m *testing.M) { os.Exit(pruebas.Correr(m)) }

var ident = identidad.Nuevo(identidad.Config{})

const (
	real          = int64(11) // empresa real: nada del demo la toca
	prueba        = int64(12) // empresa de prueba
	totalUsuarios = 27
	claveCifrado  = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY="
)

func exec(t *testing.T, pool *pgxpool.Pool, sql string, args ...any) {
	t.Helper()
	if _, err := pool.Exec(context.Background(), sql, args...); err != nil {
		t.Fatalf("%s: %v", sql, err)
	}
}

func contar(t *testing.T, pool *pgxpool.Pool, sql string, args ...any) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(context.Background(), sql, args...).Scan(&n); err != nil {
		t.Fatalf("%s: %v", sql, err)
	}
	return n
}

func dependencias(t *testing.T, pool *pgxpool.Pool) demo.Dependencias {
	t.Helper()
	claves, err := soporte.ClavesEncuestas(claveCifrado, "")
	if err != nil {
		t.Fatal(err)
	}
	return demo.Dependencias{Pool: pool, Identidad: ident,
		Soporte: func(reloj func() time.Time) *soporte.Modulo {
			return soporte.Nuevo(soporte.Config{Reloj: reloj, Portal: demo.TopesPortal, Encuestas: soporte.ConfigEncuestas{Claves: claves, BaseURL: "https://iris.invalid"}})
		},
	}
}

// preparar deja dos empresas sincronizadas de Argos: la real con 60 clientes y actividad propia (un
// ticket y un prospecto), y la de prueba con n clientes (marcada demo si marcar). Las pruebas del
// paquete comparten la base: se empieza limpio.
func preparar(t *testing.T, pool *pgxpool.Pool, n int, marcar bool) {
	t.Helper()
	exec(t, pool, `DELETE FROM demo.registro`)
	exec(t, pool, `DELETE FROM demo.corridas`)
	exec(t, pool, `TRUNCATE soporte.tickets, comercial.prospectos CASCADE`)
	exec(t, pool, `DELETE FROM integracion.argos_servicios`)
	exec(t, pool, `DELETE FROM integracion.argos_clientes`)
	exec(t, pool, `DELETE FROM integracion.argos_sincronizaciones`)
	exec(t, pool, `UPDATE integracion.conectores SET estado = 'apagado'`)
	// Los usuarios no se borran (la auditoría los referencia): se les cambia el correo.
	exec(t, pool, `UPDATE nucleo.usuarios SET correo = 'previo' || id || '@prueba.invalid' WHERE correo LIKE '%@iris.argos-demo.invalid'`)
	var conector int64
	if err := pool.QueryRow(context.Background(), `INSERT INTO integracion.conectores (sistema, base_url, origen, token_cifrado, secreto_webhook_cifrado, estado)
		VALUES ('argosisp', 'https://argos.invalid', 'enlace_local', '\x00', '\x00', 'activo') RETURNING id`).Scan(&conector); err != nil {
		t.Fatal(err)
	}
	exec(t, pool, `INSERT INTO integracion.argos_sincronizaciones (id, conector_id, estado) VALUES (gen_random_uuid(), $1, 'completa')`, conector)
	exec(t, pool, `INSERT INTO nucleo.empresas (id, nombre, origen) VALUES ($1, 'ISP Real', 'argos'), ($2, 'Fibra Demo', 'argos') ON CONFLICT (id) DO NOTHING`, real, prueba)
	exec(t, pool, `UPDATE nucleo.empresas SET demo = false, demo_origen = NULL WHERE id IN ($1, $2)`, real, prueba)
	modo.Invalidar()
	exec(t, pool, `INSERT INTO integracion.argos_clientes (id, empresa_id, nombre, sincronizado_en)
		SELECT g, $1, 'Cliente real ' || g, now() FROM generate_series(1, 60) g`, real)
	exec(t, pool, `INSERT INTO integracion.argos_clientes (id, empresa_id, nombre, sincronizado_en)
		SELECT 1000 + g, $1, 'Cliente demo ' || g, now() FROM generate_series(1, $2) g`, prueba, n)
	exec(t, pool, `INSERT INTO integracion.argos_servicios (id, empresa_id, cliente_id, estado, sincronizado_en)
		SELECT 10000 + id, empresa_id, id, CASE WHEN id % 10 = 0 THEN 'pendiente_instalacion' ELSE 'activo' END, now() FROM integracion.argos_clientes`)
	exec(t, pool, `INSERT INTO comercial.prospectos (empresa_id, origen, nombre, direccion) VALUES ($1, 'panel', 'Prospecto real', 'Zona 1')`, real)
	if marcar {
		if _, err := demo.MarcarEmpresa(context.Background(), dependencias(t, pool), demo.EntradaMarcarEmpresa{EmpresaID: prueba, Confirmar: "Fibra Demo"}, nil); err != nil {
			t.Fatal(err)
		}
	}
}

// fotoReal: lo que hay de la empresa real, para comprobar que el demo no la toca.
func fotoReal(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	var s string
	if err := pool.QueryRow(context.Background(), `SELECT concat_ws('|',
		(SELECT count(*) FROM soporte.tickets WHERE empresa_id = $1),
		(SELECT count(*) FROM comercial.prospectos WHERE empresa_id = $1),
		(SELECT count(*) FROM nucleo.usuarios_empresas WHERE empresa_id = $1),
		(SELECT md5(string_agg(id || nombre, ',' ORDER BY id)) FROM integracion.argos_clientes WHERE empresa_id = $1),
		(SELECT demo FROM nucleo.empresas WHERE id = $1))`, real).Scan(&s); err != nil {
		t.Fatal(err)
	}
	return s
}

func correr(t *testing.T, pool *pgxpool.Pool, op demo.Opciones) (demo.Resumen, string, error) {
	t.Helper()
	var b bytes.Buffer
	op.Salida = &b
	if op.Empresa == 0 {
		op.Empresa = prueba
	}
	if op.Semilla == 0 {
		op.Semilla = 20261203
	}
	if op.Minimo == 0 {
		op.Minimo = 100
	}
	op.Hoy = time.Date(2026, 12, 3, 0, 0, 0, 0, time.UTC)
	r, err := demo.Correr(context.Background(), dependencias(t, pool), op)
	return r, b.String(), err
}

func TestMarcarEmpresaDemo(t *testing.T) {
	pool := pruebas.Pool(t)
	preparar(t, pool, 150, false)
	d := dependencias(t, pool)
	ctx := context.Background()
	if _, err := demo.MarcarEmpresa(ctx, d, demo.EntradaMarcarEmpresa{EmpresaID: prueba, Confirmar: "fibra demo"}, nil); err == nil {
		t.Fatal("sin el nombre exacto no marca")
	}
	r, err := demo.MarcarEmpresa(ctx, d, demo.EntradaMarcarEmpresa{EmpresaID: prueba, Confirmar: "Fibra Demo"}, nil)
	if err != nil || !r.Demo || !r.Cambio {
		t.Fatalf("marca con el nombre exacto: %+v %v", r, err)
	}
	if contar(t, pool, `SELECT count(*) FROM auditoria.acciones WHERE accion = 'empresas.marcar_demo' AND resultado IS NOT NULL AND error IS NULL`) == 0 {
		t.Fatal("marcar queda auditado")
	}
	if contar(t, pool, `SELECT count(*) FROM integracion.outbox WHERE evento = 'empresa.actualizada' AND empresa_id = $1`, prueba) == 0 {
		t.Fatal("marcar emite empresa.actualizada")
	}
	if r, err := demo.MarcarEmpresa(ctx, d, demo.EntradaMarcarEmpresa{EmpresaID: prueba, Confirmar: "Fibra Demo", Quitar: true}, nil); err != nil || r.Demo {
		t.Fatalf("la marca del admin se quita: %+v %v", r, err)
	}
	// Marcada por Argos (es_demo de la sincronización): no se puede quitar en Iris.
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if cambio, err := modo.AplicarMarcaArgos(ctx, tx, prueba, true); err != nil || !cambio {
		t.Fatalf("es_demo de Argos marca: %v %v", cambio, err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := demo.MarcarEmpresa(ctx, d, demo.EntradaMarcarEmpresa{EmpresaID: prueba, Confirmar: "Fibra Demo", Quitar: true}, nil); err == nil || !strings.Contains(err.Error(), "Argos") {
		t.Fatalf("una empresa demo de Argos no se desmarca en Iris, vino %v", err)
	}
	if fotoReal(t, pool) == "" || contar(t, pool, `SELECT count(*) FROM nucleo.empresas WHERE id = $1 AND demo`, real) != 0 {
		t.Fatal("la empresa real no se marca")
	}
}

func TestSeNiega(t *testing.T) {
	pool := pruebas.Pool(t)
	preparar(t, pool, 150, false)
	if _, _, err := correr(t, pool, demo.Opciones{}); !errors.Is(err, demo.ErrNoEsDemo) {
		t.Fatalf("una empresa sin marca de demo se rechaza, vino %v", err)
	}
	if _, _, err := correr(t, pool, demo.Opciones{Empresa: real}); !errors.Is(err, demo.ErrNoEsDemo) {
		t.Fatalf("la empresa real se rechaza, vino %v", err)
	}
	preparar(t, pool, 150, true)
	if _, _, err := correr(t, pool, demo.Opciones{Minimo: 1000}); err == nil || !strings.Contains(err.Error(), "150") {
		t.Fatalf("con menos clientes que el mínimo se rechaza, vino %v", err)
	}
	exec(t, pool, `INSERT INTO comercial.prospectos (empresa_id, origen, nombre, direccion) VALUES ($1, 'panel', 'Ajeno', 'Zona 1')`, prueba)
	if _, _, err := correr(t, pool, demo.Opciones{}); !errors.Is(err, demo.ErrActividadAjena) {
		t.Fatalf("con actividad ajena en la empresa demo se rechaza, vino %v", err)
	}
	if n := contar(t, pool, `SELECT count(*) FROM demo.corridas`); n != 0 {
		t.Fatalf("al negarse no escribe nada; corridas %d", n)
	}
}

// Dos empresas: la real no cambia en nada (ni al sembrar ni al reiniciar); la de prueba recibe sus
// usuarios (solo en ella), sus tickets con historia (marcada para no salir a Argos) y se reinicia.
func TestDemoEnUnaEmpresaSinTocarLaReal(t *testing.T) {
	pool := pruebas.Pool(t)
	preparar(t, pool, 150, true)
	antes := fotoReal(t, pool)
	r, salida, err := correr(t, pool, demo.Opciones{})
	if err != nil {
		t.Fatal(err)
	}
	if r.Clientes != 150 || r.Creados["usuarios"] != totalUsuarios || r.Creados["tickets"] != 300 {
		t.Fatalf("resumen: %+v", r)
	}
	if strings.Count(salida, "@iris.argos-demo.invalid") != totalUsuarios || !strings.Contains(salida, "NO se vuelven a mostrar") {
		t.Fatalf("imprime cada usuario nuevo con su contraseña una vez:\n%s", salida)
	}
	if fotoReal(t, pool) != antes {
		t.Fatal("la empresa real no debe cambiar")
	}
	if n := contar(t, pool, `SELECT count(*) FROM nucleo.usuarios u JOIN nucleo.usuarios_empresas ue ON ue.usuario_id = u.id
		WHERE u.correo LIKE '%@iris.argos-demo.invalid' AND ue.empresa_id <> $1`, prueba); n != 0 {
		t.Fatalf("los usuarios del demo quedan solo en la empresa de prueba; %d asignaciones a otra", n)
	}
	for _, rol := range []string{"admin", "supervisor", "despacho", "tecnico", "soporte", "ventas", "lectura", "caja"} {
		if n := contar(t, pool, `SELECT count(*) FROM nucleo.usuarios u JOIN nucleo.usuarios_roles ur ON ur.usuario_id = u.id
			JOIN nucleo.roles ro ON ro.id = ur.rol_id WHERE ro.codigo = $1 AND u.correo LIKE '%@iris.argos-demo.invalid'`, rol); n == 0 {
			t.Fatalf("falta el rol %s", rol)
		}
	}
	if n := contar(t, pool, `SELECT count(*) FROM soporte.tickets WHERE empresa_id = $1`, prueba); n != 300 {
		t.Fatalf("tickets de la empresa demo: %d", n)
	}
	estados := contar(t, pool, `SELECT count(DISTINCT estado) FROM soporte.tickets WHERE empresa_id = $1`, prueba)
	if estados < 3 || contar(t, pool, `SELECT count(*) FROM soporte.encuestas WHERE estado = 'respondida' AND empresa_id = $1`, prueba) == 0 {
		t.Fatal("historia con varios estados y encuestas respondidas")
	}
	if contar(t, pool, `SELECT count(*) FROM soporte.tickets WHERE empresa_id = $1 AND created_at < now() - interval '30 days'`, prueba) == 0 {
		t.Fatal("la historia tiene tickets de meses atrás")
	}
	// La historia emite sus eventos (auditoría y outbox) marcados: no salen como webhooks a Argos.
	if contar(t, pool, `SELECT count(*) FROM integracion.outbox WHERE evento = 'ticket.creado' AND empresa_id = $1 AND historia_demo`, prueba) != 300 {
		t.Fatal("cada ticket emite ticket.creado marcado como historia del demo")
	}
	if contar(t, pool, `SELECT count(*) FROM integracion.outbox WHERE empresa_id = $1 AND NOT historia_demo AND evento LIKE 'ticket.%'`, prueba) != 0 {
		t.Fatal("ningún evento de la historia queda sin marca")
	}
	if contar(t, pool, `SELECT count(*) FROM auditoria.acciones WHERE accion = 'tickets.crear' AND request_id LIKE 'demo-historia:%'`) == 0 {
		t.Fatal("la auditoría de la historia lleva el RequestID demo-historia:")
	}
	// Repetir no duplica.
	r2, salida2, err := correr(t, pool, demo.Opciones{})
	if err != nil {
		t.Fatal(err)
	}
	if r2.Creados["tickets"] != 0 || r2.Creados["usuarios"] != 0 || strings.Contains(salida2, "contraseñas") {
		t.Fatalf("la segunda corrida no crea nada: %+v", r2)
	}
	if _, _, err := correr(t, pool, demo.Opciones{Semilla: 99}); err == nil || !strings.Contains(err.Error(), "--reiniciar") {
		t.Fatalf("otra semilla pide --reiniciar, vino %v", err)
	}
	// --reiniciar: solo la empresa de prueba; la auditoría queda.
	acciones := contar(t, pool, `SELECT count(*) FROM auditoria.acciones`)
	rr, err := demo.Reiniciar(context.Background(), dependencias(t, pool), demo.Opciones{Empresa: prueba, Salida: &bytes.Buffer{}})
	if err != nil {
		t.Fatal(err)
	}
	if rr.Filas["soporte.tickets"] != 300 || contar(t, pool, `SELECT count(*) FROM soporte.tickets WHERE empresa_id = $1`, prueba) != 0 {
		t.Fatalf("borra los tickets del demo: %+v", rr)
	}
	if fotoReal(t, pool) != antes {
		t.Fatal("reiniciar no toca la empresa real")
	}
	if contar(t, pool, `SELECT count(*) FROM auditoria.acciones`) <= acciones || contar(t, pool, `SELECT count(*) FROM auditoria.acciones WHERE accion = 'demo.reiniciar'`) != 1 {
		t.Fatal("la auditoría se conserva y registra demo.reiniciar")
	}
	if contar(t, pool, `SELECT count(*) FROM nucleo.usuarios WHERE correo LIKE '%@iris.argos-demo.invalid'`) != totalUsuarios {
		t.Fatal("los usuarios del demo se conservan")
	}
	if _, err := demo.Reiniciar(context.Background(), dependencias(t, pool), demo.Opciones{Empresa: real}); !errors.Is(err, demo.ErrNoEsDemo) {
		t.Fatalf("--reiniciar en la empresa real se rechaza, vino %v", err)
	}
}
