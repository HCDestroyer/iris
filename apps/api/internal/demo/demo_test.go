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

const totalUsuarios = 27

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

// limpiar deja la base sin nada de Argos ni del demo (las pruebas comparten la base del paquete).
func limpiar(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()
	exec(t, pool, `DELETE FROM comercial.prospectos`)
	exec(t, pool, `TRUNCATE soporte.tickets CASCADE`)
	exec(t, pool, `DELETE FROM integracion.argos_servicios`)
	exec(t, pool, `DELETE FROM demo.registro`)
	exec(t, pool, `DELETE FROM demo.corridas`)
	// Los usuarios no se borran (la auditoría los referencia): se les cambia el correo.
	exec(t, pool, `UPDATE nucleo.usuarios SET correo = 'previo' || id || '@prueba.invalid' WHERE correo LIKE '%@iris.argos-demo.invalid'`)
	exec(t, pool, `DELETE FROM integracion.argos_clientes`)
	exec(t, pool, `DELETE FROM integracion.argos_sincronizaciones`)
	exec(t, pool, `UPDATE integracion.conectores SET estado = 'apagado'`)
}

// argosSincronizado simula el resultado de la primera sincronización con el demo de Argos
// (iris demo solo lo lee): conector activo, sincronización completa, 2 empresas y n clientes.
func argosSincronizado(t *testing.T, pool *pgxpool.Pool, n int, estado string) {
	t.Helper()
	limpiar(t, pool)
	var conector int64
	if err := pool.QueryRow(context.Background(), `INSERT INTO integracion.conectores (sistema, base_url, origen, token_cifrado, secreto_webhook_cifrado, estado)
		VALUES ('argosisp', 'https://argos-demo.invalid', 'enlace_local', '\x00', '\x00', 'activo') RETURNING id`).Scan(&conector); err != nil {
		t.Fatal(err)
	}
	exec(t, pool, `INSERT INTO integracion.argos_sincronizaciones (id, conector_id, estado) VALUES (gen_random_uuid(), $1, $2)`, conector, estado)
	exec(t, pool, `INSERT INTO nucleo.empresas (id, nombre, origen) VALUES (1, 'Kingnet Demo', 'argos'), (2, 'Alta Verapaz Demo', 'argos') ON CONFLICT (id) DO NOTHING`)
	exec(t, pool, `INSERT INTO integracion.argos_clientes (id, empresa_id, nombre, sincronizado_en)
		SELECT g, CASE WHEN g % 5 = 0 THEN 2 ELSE 1 END, 'Cliente ' || g, now() FROM generate_series(1, $1) g`, n)
}

func correr(t *testing.T, pool *pgxpool.Pool, op demo.Opciones) (demo.Resumen, string, error) {
	t.Helper()
	var b bytes.Buffer
	op.Salida = &b
	if op.Semilla == 0 {
		op.Semilla = 20261203
	}
	op.Hoy = time.Date(2026, 12, 3, 0, 0, 0, 0, time.UTC)
	r, err := demo.Correr(context.Background(), demo.Dependencias{Pool: pool, Identidad: ident}, op)
	return r, b.String(), err
}

func TestSinBanderaNoTocaLaBase(t *testing.T) {
	pool := pruebas.Pool(t)
	defer modo.Fijar(false)()
	argosSincronizado(t, pool, 1200, "completa")
	if _, _, err := correr(t, pool, demo.Opciones{}); !errors.Is(err, demo.ErrSinBandera) {
		t.Fatalf("sin IRIS_DEMO=1 debe negarse, vino %v", err)
	}
	if n := contar(t, pool, `SELECT count(*) FROM demo.corridas`); n != 0 {
		t.Fatalf("sin la bandera no debe escribir nada; corridas %d", n)
	}
}

func TestExigeArgosSincronizado(t *testing.T) {
	pool := pruebas.Pool(t)
	defer modo.Fijar(true)()
	limpiar(t, pool)
	if _, _, err := correr(t, pool, demo.Opciones{}); err == nil || !strings.Contains(err.Error(), "conector de Argos") {
		t.Fatalf("sin conector debe pedirlo, vino %v", err)
	}
	argosSincronizado(t, pool, 1200, "en_curso")
	if _, _, err := correr(t, pool, demo.Opciones{}); err == nil || !strings.Contains(err.Error(), "en_curso") {
		t.Fatalf("con la sincronización en curso debe esperar, vino %v", err)
	}
	argosSincronizado(t, pool, 900, "completa")
	if _, _, err := correr(t, pool, demo.Opciones{}); err == nil || !strings.Contains(err.Error(), "900") {
		t.Fatalf("con menos de 1000 clientes debe negarse, vino %v", err)
	}
	if _, _, err := correr(t, pool, demo.Opciones{Minimo: 900}); err != nil {
		t.Fatalf("--minimo 900 debe bastar: %v", err)
	}
}

func TestSeNiegaConActividadAjena(t *testing.T) {
	pool := pruebas.Pool(t)
	defer modo.Fijar(true)()
	argosSincronizado(t, pool, 1200, "completa")
	exec(t, pool, `INSERT INTO comercial.prospectos (origen, nombre, direccion) VALUES ('panel', 'Real', 'Zona 1')`)
	if _, _, err := correr(t, pool, demo.Opciones{}); !errors.Is(err, demo.ErrActividadAjena) {
		t.Fatalf("con un prospecto ajeno debe negarse, vino %v", err)
	}
}

func TestUsuariosPorRolUnaSolaVez(t *testing.T) {
	pool := pruebas.Pool(t)
	defer modo.Fijar(true)()
	argosSincronizado(t, pool, 1200, "completa")
	r, salida, err := correr(t, pool, demo.Opciones{})
	if err != nil {
		t.Fatal(err)
	}
	if r.Clientes != 1200 || len(r.Empresas) < 2 || r.Creados["usuarios"] != totalUsuarios {
		t.Fatalf("resumen inesperado: %+v", r)
	}
	if strings.Count(salida, "@iris.argos-demo.invalid") != totalUsuarios || !strings.Contains(salida, "NO se vuelven a mostrar") {
		t.Fatalf("debe imprimir cada usuario nuevo con su contraseña una vez:\n%s", salida)
	}
	for _, rol := range []string{"admin", "supervisor", "despacho", "tecnico", "soporte", "ventas", "lectura", "caja"} {
		n := contar(t, pool, `SELECT count(*) FROM nucleo.usuarios u JOIN nucleo.usuarios_roles ur ON ur.usuario_id = u.id
			JOIN nucleo.roles ro ON ro.id = ur.rol_id WHERE ro.codigo = $1 AND u.correo LIKE '%@iris.argos-demo.invalid'`, rol)
		if n == 0 {
			t.Fatalf("falta el rol %s entre los usuarios de demo", rol)
		}
	}
	tecnicos, err := demo.Usuarios(context.Background(), pool, "tecnico")
	if err != nil || len(tecnicos) != 12 || tecnicos[0].Correo != "tecnico01@iris.argos-demo.invalid" {
		t.Fatalf("técnicos: %v %+v", err, tecnicos)
	}
	if n := contar(t, pool, `SELECT count(*) FROM auditoria.acciones WHERE accion = 'usuarios.crear'
		AND entidad_id::text IN (SELECT id::text FROM nucleo.usuarios WHERE correo LIKE '%@iris.argos-demo.invalid')`); n != totalUsuarios {
		t.Fatalf("cada usuario debe pasar por el caso de uso auditado; acciones %d", n)
	}
	contrasena := strings.Fields(strings.Split(salida, "\n")[1])[2]
	if n := contar(t, pool, `SELECT count(*) FROM auditoria.acciones WHERE strpos(entrada::text, $1) > 0 OR strpos(coalesce(resultado::text, ''), $1) > 0`, contrasena); n != 0 {
		t.Fatal("la contraseña no debe quedar en la auditoría")
	}

	// Segunda corrida: no crea ni imprime contraseñas.
	r2, salida2, err := correr(t, pool, demo.Opciones{})
	if err != nil {
		t.Fatal(err)
	}
	if r2.Creados["usuarios"] != 0 || r2.Previos["usuarios"] != totalUsuarios || strings.Contains(salida2, "contraseñas") {
		t.Fatalf("la segunda corrida no debe crear usuarios ni mostrar contraseñas: %+v\n%s", r2, salida2)
	}
	if n := contar(t, pool, `SELECT count(*) FROM nucleo.usuarios WHERE correo LIKE '%@iris.argos-demo.invalid'`); n != totalUsuarios {
		t.Fatalf("usuarios duplicados: %d", n)
	}
}

func TestOtraSemillaPideReiniciar(t *testing.T) {
	pool := pruebas.Pool(t)
	defer modo.Fijar(true)()
	argosSincronizado(t, pool, 1200, "completa")
	if _, _, err := correr(t, pool, demo.Opciones{Semilla: 1}); err != nil {
		t.Fatal(err)
	}
	// Con solo usuarios sembrados no hay actividad: otra semilla todavía se acepta.
	exec(t, pool, `INSERT INTO demo.registro (clave, entidad, entidad_id, corrida_id)
		SELECT 'demo:1:ticket:0001', 'ticket', 999999, max(id) FROM demo.corridas`)
	if _, _, err := correr(t, pool, demo.Opciones{Semilla: 2}); err == nil || !strings.Contains(err.Error(), "--reiniciar") {
		t.Fatalf("otra semilla sobre un demo sembrado debe pedir --reiniciar, vino %v", err)
	}
	if _, _, err := correr(t, pool, demo.Opciones{Semilla: 1}); err != nil {
		t.Fatalf("la misma semilla completa lo que falte: %v", err)
	}
}

const claveCifrado = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY="

// dependencias como las arma cmd/iris, sin conectores.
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

func TestAtencionTickets(t *testing.T) {
	pool := pruebas.Pool(t)
	defer modo.Fijar(true)()
	argosSincronizado(t, pool, 150, "completa")
	exec(t, pool, `INSERT INTO integracion.argos_servicios (id, empresa_id, cliente_id, estado, sincronizado_en)
		SELECT 10000 + id, empresa_id, id, CASE WHEN id % 10 = 0 THEN 'pendiente_instalacion' ELSE 'activo' END, now() FROM integracion.argos_clientes`)
	op := demo.Opciones{Semilla: 7, Minimo: 100, Salida: &bytes.Buffer{}}
	r, err := demo.Correr(context.Background(), dependencias(t, pool), op)
	if err != nil {
		t.Fatal(err)
	}
	if r.Creados["tickets"] != 300 {
		t.Fatalf("2 tickets por cliente: %+v", r)
	}
	estados := map[string]int{}
	rows, _ := pool.Query(context.Background(), `SELECT estado, count(*) FROM soporte.tickets GROUP BY estado`)
	for rows.Next() {
		var e string
		var n int
		_ = rows.Scan(&e, &n)
		estados[e] = n
	}
	if estados["cerrado"] == 0 || estados["resuelto"]+estados["cerrado"] < 150 || estados["nuevo"]+estados["abierto"]+estados["en_espera"] == 0 {
		t.Fatalf("debe haber cerrados y abiertos: %v", estados)
	}
	if n := contar(t, pool, `SELECT count(*) FROM soporte.tickets WHERE created_at < now() - interval '30 days'`); n == 0 {
		t.Fatal("la historia debe tener tickets de meses atrás")
	}
	if n := contar(t, pool, `SELECT count(*) FROM soporte.encuestas WHERE estado = 'respondida'`); n == 0 {
		t.Fatal("debe haber encuestas respondidas")
	}
	if n := contar(t, pool, `SELECT count(*) FROM auditoria.acciones WHERE accion = 'tickets.crear'`); n == 0 {
		t.Fatal("los tickets pasan por el caso de uso auditado")
	}
	if n := contar(t, pool, `SELECT count(*) FROM integracion.outbox WHERE evento = 'ticket.creado'`); n < 300 {
		t.Fatalf("cada ticket emite ticket.creado; hay %d", n)
	}
	// Repetir con la misma semilla no duplica.
	r2, err := demo.Correr(context.Background(), dependencias(t, pool), op)
	if err != nil {
		t.Fatal(err)
	}
	if r2.Creados["tickets"] != 0 || r2.Previos["tickets"] != 300 || contar(t, pool, `SELECT count(*) FROM soporte.tickets`) != 300 {
		t.Fatalf("la segunda corrida no debe crear tickets: %+v", r2)
	}

	// --reiniciar borra solo lo del demo, auditado, y conserva los usuarios.
	usuarios := contar(t, pool, `SELECT count(*) FROM nucleo.usuarios WHERE correo LIKE '%@iris.argos-demo.invalid'`)
	acciones := contar(t, pool, `SELECT count(*) FROM auditoria.acciones`)
	rr, err := demo.Reiniciar(context.Background(), dependencias(t, pool), demo.Opciones{Salida: &bytes.Buffer{}})
	if err != nil {
		t.Fatal(err)
	}
	if rr.Filas["soporte.tickets"] != 300 || contar(t, pool, `SELECT count(*) FROM soporte.tickets`) != 0 {
		t.Fatalf("debe borrar los 300 tickets: %+v", rr)
	}
	if contar(t, pool, `SELECT count(*) FROM nucleo.usuarios WHERE correo LIKE '%@iris.argos-demo.invalid'`) != usuarios {
		t.Fatal("los usuarios del demo se conservan")
	}
	if contar(t, pool, `SELECT count(*) FROM auditoria.acciones`) <= acciones || contar(t, pool, `SELECT count(*) FROM auditoria.acciones WHERE accion = 'demo.reiniciar'`) != 1 {
		t.Fatal("la auditoría se conserva y registra demo.reiniciar")
	}
	// Tras reiniciar, otra semilla se acepta.
	if _, err := demo.Correr(context.Background(), dependencias(t, pool), demo.Opciones{Semilla: 8, Minimo: 100, Escala: 0.1, Salida: &bytes.Buffer{}}); err != nil {
		t.Fatalf("tras reiniciar, otra semilla: %v", err)
	}
}
