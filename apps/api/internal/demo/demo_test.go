package demo_test

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/HCDestroyer/iris/apps/api/internal/demo"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/conector"
	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	modo "github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad"
	identidadbd "github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad/bd"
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

// llegadasMeta cuenta lo que llega a la Graph API falsa de las pruebas: la siembra nunca debe
// llamar a Meta (los mensajes del agente los corta la empresa demo; las llamadas, GraphSinRed).
var llegadasMeta atomic.Int64

var metaFalsa = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
	llegadasMeta.Add(1)
	_, _ = w.Write([]byte(`{"messages":[{"id":"wamid.real"}]}`))
}))

func dependencias(t *testing.T, pool *pgxpool.Pool) demo.Dependencias {
	t.Helper()
	claves, err := soporte.ClavesEncuestas(claveCifrado, "")
	if err != nil {
		t.Fatal(err)
	}
	cif, err := nucleo.NuevoCifrador(claveCifrado)
	if err != nil {
		t.Fatal(err)
	}
	return demo.Dependencias{Pool: pool, Identidad: ident,
		Soporte: func(reloj func() time.Time) *soporte.Modulo {
			return soporte.Nuevo(soporte.Config{Reloj: reloj, Portal: demo.TopesPortal, Encuestas: soporte.ConfigEncuestas{Claves: claves, BaseURL: "https://iris.invalid"}})
		},
		Campo:     demo.ModulosCampo,
		Comercial: demo.ModuloComercial(pool),
		// Como demo.ModuloMensajeria, pero con la Graph API en un servidor falso que cuenta lo que le llega.
		Mensajeria: func(reloj func() time.Time, sop *soporte.Modulo, encolar conector.Encolador) *mensajeria.Modulo {
			return mensajeria.Nuevo(mensajeria.Config{Cifrador: cif, Ahora: reloj, Soporte: sop, Encolar: encolar,
				MetaURL: metaFalsa.URL, HTTPMeta: metaFalsa.Client(), Llamadas: demo.GraphSinRed{}})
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
	exec(t, pool, `TRUNCATE soporte.tickets, comercial.prospectos, campo.ordenes, agenda.tecnicos, agenda.cuadrillas CASCADE`)
	exec(t, pool, `TRUNCATE mensajeria.conversaciones, mensajeria.canales, mensajeria.colas, mensajeria.etiquetas, mensajeria.respuestas_rapidas CASCADE`)
	exec(t, pool, `DELETE FROM agenda.zonas WHERE origen = 'local'`)
	exec(t, pool, `INSERT INTO integracion.argos_planes (id, nombre, activo, sincronizado_en) VALUES (501, 'Fibra 50', true, now()), (502, 'Fibra 100', true, now())
		ON CONFLICT (id) DO NOTHING`)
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
	// Teléfonos de los bloques de ficción de Ofcom, como los del demo de Argos (argos-isp#491).
	exec(t, pool, `INSERT INTO integracion.argos_clientes (id, empresa_id, nombre, telefono, sincronizado_en)
		SELECT g, $1, 'Cliente real ' || g, '+441214960' || lpad(g::text, 3, '0'), now() FROM generate_series(1, 60) g`, real)
	exec(t, pool, `INSERT INTO integracion.argos_clientes (id, empresa_id, nombre, telefono, sincronizado_en)
		SELECT 1000 + g, $1, 'Cliente demo ' || g, '+44' || (ARRAY['1134960', '1144960', '1154960'])[g / 1000 + 1] || lpad((g % 1000)::text, 3, '0'), now()
		FROM generate_series(1, $2) g`, prueba, n)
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
		(SELECT count(*) FROM campo.ordenes WHERE empresa_id = $1),
		(SELECT count(*) FROM agenda.cuadrillas WHERE empresa_id = $1),
		(SELECT count(*) FROM mensajeria.conversaciones WHERE empresa_id = $1),
		(SELECT count(*) FROM mensajeria.llamadas WHERE empresa_id = $1),
		(SELECT count(*) FROM mensajeria.canales WHERE empresa_id = $1),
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
		t.Fatalf("una empresa demo de Argos no se desmarca en Iris sin --forzar, vino %v", err)
	}
	// --forzar: exige un motivo, solo desde la consola, auditado y con empresa.actualizada; después
	// es_demo de Argos ya no la vuelve a marcar (la marca nunca cambia desde Argos).
	forzar := demo.EntradaMarcarEmpresa{EmpresaID: prueba, Confirmar: "Fibra Demo", Quitar: true, Forzar: true}
	var prob *nucleo.Problema
	if _, err := demo.MarcarEmpresa(ctx, d, forzar, nil); !errors.As(err, &prob) || len(prob.Errors) != 1 || prob.Errors[0].Field != "motivo" {
		t.Fatalf("--forzar sin motivo se rechaza, vino %v", err)
	}
	forzar.Motivo = "Argos la marcó por error: es la empresa real de Fibra Sur"
	cx := pruebas.ContextoUsuario(pool, 1, nucleo.PermEmpresasEditar)
	if _, err := demo.MarcarEmpresaCon(cx, forzar); err == nil {
		t.Fatal("--forzar solo desde la consola")
	}
	eventos := contar(t, pool, `SELECT count(*) FROM integracion.outbox WHERE evento = 'empresa.actualizada' AND empresa_id = $1`, prueba)
	r, err = demo.MarcarEmpresa(ctx, d, forzar, nil)
	if err != nil || r.Demo || !r.Forzado {
		t.Fatalf("--forzar con motivo quita la marca de Argos: %+v %v", r, err)
	}
	if contar(t, pool, `SELECT count(*) FROM nucleo.empresas WHERE id = $1 AND NOT demo AND demo_origen IS NULL AND demo_quitada_en IS NOT NULL`, prueba) != 1 {
		t.Fatal("la marca queda quitada y anotada")
	}
	if contar(t, pool, `SELECT count(*) FROM auditoria.acciones WHERE accion = 'empresas.marcar_demo' AND error IS NULL
		AND entrada->>'forzar' = 'true' AND entrada->>'motivo' = $1`, forzar.Motivo) != 1 {
		t.Fatal("--forzar queda auditado con su motivo")
	}
	if contar(t, pool, `SELECT count(*) FROM integracion.outbox WHERE evento = 'empresa.actualizada' AND empresa_id = $1 AND payload->'campos' = '["demo"]'`, prueba) != eventos+1 {
		t.Fatal("--forzar emite empresa.actualizada")
	}
	tx, err = pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if cambio, err := modo.AplicarMarcaArgos(ctx, tx, prueba, true); err != nil || cambio {
		t.Fatalf("después de --forzar, es_demo de Argos no vuelve a marcarla: %v %v", cambio, err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	// Marcarla a mano otra vez limpia la marca de --forzar.
	if r, err := demo.MarcarEmpresa(ctx, d, demo.EntradaMarcarEmpresa{EmpresaID: prueba, Confirmar: "Fibra Demo"}, nil); err != nil || !r.Demo {
		t.Fatalf("se vuelve a marcar a mano: %+v %v", r, err)
	}
	if contar(t, pool, `SELECT count(*) FROM nucleo.empresas WHERE id = $1 AND demo AND demo_origen = 'admin' AND demo_quitada_en IS NULL`, prueba) != 1 {
		t.Fatal("marcar a mano limpia demo_quitada_en")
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
			JOIN nucleo.roles ro ON ro.id = ur.rol_id WHERE ro.codigo = $1 AND u.correo LIKE '%@iris.argos-demo.invalid'`, nucleo.RolDemo(rol)); n == 0 {
			t.Fatalf("falta el rol %s", nucleo.RolDemo(rol))
		}
	}
	permisosSeguros(t, pool)
	tickets := 300 + r.Creados["tickets_conversacion"] // los del demo y los creados desde una conversación
	if n := contar(t, pool, `SELECT count(*) FROM soporte.tickets WHERE empresa_id = $1`, prueba); n != tickets {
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
	if contar(t, pool, `SELECT count(*) FROM integracion.outbox WHERE evento = 'ticket.creado' AND empresa_id = $1 AND historia_demo`, prueba) != tickets {
		t.Fatal("cada ticket emite ticket.creado marcado como historia del demo")
	}
	if contar(t, pool, `SELECT count(*) FROM integracion.outbox WHERE empresa_id = $1 AND NOT historia_demo AND evento LIKE 'ticket.%'`, prueba) != 0 {
		t.Fatal("ningún evento de la historia queda sin marca")
	}
	if contar(t, pool, `SELECT count(*) FROM auditoria.acciones WHERE accion = 'tickets.crear' AND request_id LIKE 'demo-historia:%'`) == 0 {
		t.Fatal("la auditoría de la historia lleva el RequestID demo-historia:")
	}
	// Campo y agenda: catálogo, órdenes en varios estados (cerradas solo visitas y mantenimientos)
	// con su cita, la agenda de hoy y de la semana, y la historia marcada.
	if contar(t, pool, `SELECT count(*) FROM agenda.cuadrillas WHERE empresa_id = $1`, prueba) != 4 ||
		contar(t, pool, `SELECT count(*) FROM agenda.tecnicos k JOIN nucleo.usuarios u ON u.id = k.usuario_id WHERE u.correo LIKE 'tecnico%@iris.argos-demo.invalid'`) != 12 {
		t.Fatal("4 cuadrillas y 12 fichas de técnicos")
	}
	ordenes := contar(t, pool, `SELECT count(*) FROM campo.ordenes WHERE empresa_id = $1`, prueba)
	if ordenes != r.Creados["ordenes"] || ordenes < 100 {
		t.Fatalf("órdenes: %d (resumen %d)", ordenes, r.Creados["ordenes"])
	}
	if n := contar(t, pool, `SELECT count(DISTINCT estado) FROM campo.ordenes WHERE empresa_id = $1`, prueba); n < 5 {
		t.Fatalf("órdenes en varios estados: %d", n)
	}
	if contar(t, pool, `SELECT count(*) FROM campo.ordenes o JOIN campo.tipos_orden k ON k.id = o.tipo_id WHERE o.empresa_id = $1 AND o.estado = 'cerrada'
		AND k.codigo NOT IN ('visita', 'mantenimiento')`, prueba) != 0 ||
		contar(t, pool, `SELECT count(*) FROM campo.ordenes WHERE empresa_id = $1 AND estado = 'cerrada'`, prueba) == 0 {
		t.Fatal("se cierran visitas y mantenimientos, y solo esos")
	}
	if contar(t, pool, `SELECT count(*) FROM agenda.citas c JOIN campo.ordenes o ON o.id = c.orden_id WHERE o.empresa_id = $1
		AND (c.inicio AT TIME ZONE 'America/Guatemala')::date = '2026-12-03'`, prueba) == 0 {
		t.Fatal("agenda de hoy")
	}
	if contar(t, pool, `SELECT count(*) FROM campo.ordenes WHERE empresa_id = $1 AND created_at < now() - interval '30 days'`, prueba) == 0 {
		t.Fatal("órdenes de meses atrás")
	}
	if contar(t, pool, `SELECT count(*) FROM integracion.outbox WHERE empresa_id = $1 AND NOT historia_demo AND (evento LIKE 'orden.%' OR evento LIKE 'prospecto.%')`, prueba) != 0 {
		t.Fatal("los eventos de campo y ventas de la historia van marcados")
	}
	// Ventas: embudo con perdidos, cotizaciones y contratos en borrador.
	prospectos := contar(t, pool, `SELECT count(*) FROM comercial.prospectos WHERE empresa_id = $1`, prueba)
	if prospectos != r.Creados["prospectos"] || prospectos < 20 {
		t.Fatalf("prospectos: %d (resumen %d)", prospectos, r.Creados["prospectos"])
	}
	if n := contar(t, pool, `SELECT count(DISTINCT estado) FROM comercial.prospectos WHERE empresa_id = $1`, prueba); n < 5 {
		t.Fatalf("prospectos en todo el embudo: %d estados", n)
	}
	if contar(t, pool, `SELECT count(*) FROM comercial.contratos c JOIN comercial.prospectos p ON p.id = c.prospecto_id WHERE p.empresa_id = $1`, prueba) == 0 ||
		contar(t, pool, `SELECT count(*) FROM comercial.prospectos WHERE empresa_id = $1 AND estado = 'ganado'`, prueba) != 0 {
		t.Fatal("hay contratos y ningún prospecto ganado (ganar escribe en Argos)")
	}
	bandeja(t, pool, r)
	// Repetir no duplica.
	r2, salida2, err := correr(t, pool, demo.Opciones{})
	if err != nil {
		t.Fatal(err)
	}
	if r2.Creados["tickets"] != 0 || r2.Creados["usuarios"] != 0 || r2.Creados["ordenes"] != 0 || r2.Creados["prospectos"] != 0 ||
		r2.Creados["conversaciones"] != 0 || r2.Creados["llamadas"] != 0 || strings.Contains(salida2, "contraseñas") {
		t.Fatalf("la segunda corrida no crea nada: %+v", r2)
	}
	// Una instalación sembrada antes de los roles de demo: sus usuarios tenían el rol base (admin, con
	// empresas.todas). Volver a correr iris demo se los quita (auditado, usuario.rol_quitado).
	// La instalación tiene su administrador real (el guardia de «último administrador» no deja quitar
	// el rol admin si no hubiera otro).
	if contar(t, pool, `SELECT count(*) FROM nucleo.usuarios WHERE correo = 'admin-real@prueba.invalid'`) == 0 {
		if _, err := ident.CrearUsuario.Ejecutar(pruebas.ContextoSistema(pool), identidad.EntradaCrearUsuario{Nombre: "Admin real", Correo: "admin-real@prueba.invalid",
			Contrasena: "una-clave-larga-de-prueba-123", Tipo: "persona", Roles: []identidad.AsignacionRol{{Rol: "admin"}}}); err != nil {
			t.Fatal(err)
		}
	}
	heredados := func() {
		t.Helper()
		for _, rol := range []string{"admin", "supervisor", "soporte"} {
			exec(t, pool, `INSERT INTO nucleo.usuarios_roles (usuario_id, rol_id) SELECT u.id, ro.id FROM nucleo.usuarios u, nucleo.roles ro
				WHERE u.correo = $1 AND ro.codigo = $2`, demo.CorreoDemo(rol, 1, prueba), rol)
		}
		// Una instalación sembrada antes del saneo: un usuario de demo con acceso a la empresa real.
		exec(t, pool, `INSERT INTO nucleo.usuarios_empresas (usuario_id, empresa_id) SELECT u.id, $2 FROM nucleo.usuarios u WHERE u.correo = $1
			ON CONFLICT DO NOTHING`, demo.CorreoDemo("tecnico", 1, prueba), real)
	}
	empresasAjenas := func() {
		t.Helper()
		if n := contar(t, pool, `SELECT count(*) FROM nucleo.usuarios_empresas ue JOIN nucleo.usuarios u ON u.id = ue.usuario_id
			WHERE u.correo LIKE '%@iris.argos-demo.invalid' AND ue.empresa_id <> $1`, prueba); n != 0 {
			t.Fatalf("los usuarios de demo solo quedan en la empresa demo: %d accesos a otras", n)
		}
		eventos := contar(t, pool, `SELECT count(*) FROM integracion.outbox WHERE evento = 'usuario.empresa_quitada' AND (payload->>'empresa_id')::bigint = $1`, real)
		auditadas := contar(t, pool, `SELECT count(*) FROM auditoria.acciones WHERE accion = 'usuarios.quitar_empresa' AND error IS NULL AND (entrada->>'empresaId')::bigint = $1`, real)
		if eventos == 0 || eventos != auditadas {
			t.Fatalf("quitar la empresa real se audita y emite usuario.empresa_quitada: %d eventos, %d acciones", eventos, auditadas)
		}
	}
	quitados := func() int {
		t.Helper()
		eventos := contar(t, pool, `SELECT count(*) FROM integracion.outbox WHERE evento = 'usuario.rol_quitado' AND payload->>'rol' IN ('admin', 'supervisor', 'soporte')`)
		auditadas := contar(t, pool, `SELECT count(*) FROM auditoria.acciones WHERE accion = 'usuarios.quitar_rol' AND error IS NULL
			AND entrada->>'rol' IN ('admin', 'supervisor', 'soporte')`)
		if eventos != auditadas {
			t.Fatalf("cada rol quitado se audita y emite usuario.rol_quitado: %d eventos, %d acciones", eventos, auditadas)
		}
		return eventos
	}
	heredados()
	if _, _, err := correr(t, pool, demo.Opciones{}); err != nil {
		t.Fatal(err)
	}
	permisosSeguros(t, pool)
	empresasAjenas()
	if n := quitados(); n != 3 {
		t.Fatalf("iris demo quita los roles base heredados, auditado y con usuario.rol_quitado: %d", n)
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
	if rr.Filas["soporte.tickets"] != int64(tickets) || contar(t, pool, `SELECT count(*) FROM soporte.tickets WHERE empresa_id = $1`, prueba) != 0 {
		t.Fatalf("borra los tickets del demo: %+v", rr)
	}
	if fotoReal(t, pool) != antes {
		t.Fatal("reiniciar no toca la empresa real")
	}
	if contar(t, pool, `SELECT count(*) FROM campo.ordenes WHERE empresa_id = $1`, prueba)+contar(t, pool, `SELECT count(*) FROM comercial.prospectos WHERE empresa_id = $1`, prueba)+
		contar(t, pool, `SELECT count(*) FROM agenda.cuadrillas WHERE empresa_id = $1`, prueba) != 0 {
		t.Fatal("reiniciar borra órdenes, prospectos y el catálogo de agenda del demo")
	}
	for _, tabla := range []string{"conversaciones", "llamadas", "canales", "colas", "etiquetas", "respuestas_rapidas"} {
		if n := contar(t, pool, `SELECT count(*) FROM mensajeria.`+tabla+` WHERE empresa_id = $1`, prueba); n != 0 {
			t.Fatalf("reiniciar borra la bandeja del demo: quedan %d en mensajeria.%s", n, tabla)
		}
	}
	if contar(t, pool, `SELECT count(*) FROM auditoria.acciones`) <= acciones || contar(t, pool, `SELECT count(*) FROM auditoria.acciones WHERE accion = 'demo.reiniciar'`) != 1 {
		t.Fatal("la auditoría se conserva y registra demo.reiniciar")
	}
	if contar(t, pool, `SELECT count(*) FROM nucleo.usuarios WHERE correo LIKE '%@iris.argos-demo.invalid'`) != totalUsuarios {
		t.Fatal("los usuarios del demo se conservan")
	}
	// --reiniciar también quita los roles prohibidos a los usuarios que conserva.
	heredados()
	if _, err := demo.Reiniciar(context.Background(), dependencias(t, pool), demo.Opciones{Empresa: prueba}); err != nil {
		t.Fatal(err)
	}
	permisosSeguros(t, pool)
	empresasAjenas()
	if n := quitados(); n != 6 {
		t.Fatalf("--reiniciar quita los roles base heredados: %d", n)
	}
	if _, err := demo.Reiniciar(context.Background(), dependencias(t, pool), demo.Opciones{Empresa: real}); !errors.Is(err, demo.ErrNoEsDemo) {
		t.Fatalf("--reiniciar en la empresa real se rechaza, vino %v", err)
	}
}

// permisosSeguros recorre todos los usuarios sembrados en la empresa de prueba y mira sus permisos
// efectivos (los mismos que arma el inicio de sesión): ninguno tiene empresas.todas, un permiso
// sensible ni administración de usuarios, roles, empresas, integraciones, tokens o conectores, y cada
// uno conserva su rol de demo.
func permisosSeguros(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()
	ctx := context.Background()
	rows, err := pool.Query(ctx, `SELECT u.id, u.correo FROM demo.registro r JOIN nucleo.usuarios u ON u.id = r.entidad_id
		WHERE r.entidad = 'usuario' AND r.empresa_id = $1 ORDER BY u.id`, prueba)
	if err != nil {
		t.Fatal(err)
	}
	type usuario struct {
		ID     int64
		Correo string
	}
	usuarios, err := pgx.CollectRows(rows, pgx.RowToStructByPos[usuario])
	if err != nil {
		t.Fatal(err)
	}
	if len(usuarios) != totalUsuarios {
		t.Fatalf("usuarios sembrados: %d", len(usuarios))
	}
	q := identidadbd.New(pool)
	for _, u := range usuarios {
		filas, err := q.PermisosDeUsuario(ctx, u.ID)
		if err != nil {
			t.Fatal(err)
		}
		if len(filas) == 0 {
			t.Fatalf("%s quedó sin permisos", u.Correo)
		}
		for _, f := range filas {
			p := nucleo.Permiso(f.Permiso)
			prohibido := p == nucleo.PermEmpresasTodas || nucleo.EsSensible(p)
			for _, pre := range []string{"empresas.", "usuarios.", "roles.", "integraciones.", "tokens.", "conectores."} {
				prohibido = prohibido || strings.HasPrefix(f.Permiso, pre)
			}
			if prohibido {
				t.Fatalf("el usuario de demo %s tiene %s", u.Correo, f.Permiso)
			}
		}
		if contar(t, pool, `SELECT count(*) FROM nucleo.usuarios_roles ur JOIN nucleo.roles ro ON ro.id = ur.rol_id
			WHERE ur.usuario_id = $1 AND ro.codigo LIKE '%\_demo'`, u.ID) != 1 {
			t.Fatalf("%s conserva su rol de demo", u.Correo)
		}
	}
}

// bandeja: conversaciones y llamadas de la empresa demo por el camino real, sin que nada salga.
func bandeja(t *testing.T, pool *pgxpool.Pool, r demo.Resumen) {
	t.Helper()
	convs := contar(t, pool, `SELECT count(*) FROM mensajeria.conversaciones WHERE empresa_id = $1`, prueba)
	// 150 clientes: 120 en Soporte, 24 en Ventas y 36 interesados sin cliente.
	if convs != r.Creados["conversaciones"] || convs < 150 {
		t.Fatalf("conversaciones: %d (resumen %d)", convs, r.Creados["conversaciones"])
	}
	if n := contar(t, pool, `SELECT count(DISTINCT canal_id) FROM mensajeria.conversaciones WHERE empresa_id = $1`, prueba); n != 2 {
		t.Fatalf("conversaciones en los dos números: %d", n)
	}
	resueltas := contar(t, pool, `SELECT count(*) FROM mensajeria.conversaciones WHERE empresa_id = $1 AND estado = 'resuelta'`, prueba)
	if resueltas < convs/2 || resueltas == convs {
		t.Fatalf("la mayoría resueltas y algunas abiertas: %d de %d", resueltas, convs)
	}
	if contar(t, pool, `SELECT count(*) FROM mensajeria.conversaciones WHERE empresa_id = $1 AND cliente_id IS NOT NULL AND asociacion = 'automatica'`, prueba) == 0 {
		t.Fatal("las de clientes se asocian solas por el teléfono de la instantánea")
	}
	for _, q := range []string{
		`SELECT count(*) FROM mensajeria.conversacion_mensajes m JOIN mensajeria.conversaciones c ON c.id = m.conversacion_id WHERE c.empresa_id = $1 AND m.direccion = 'entrante'`,
		`SELECT count(*) FROM mensajeria.conversacion_mensajes m JOIN mensajeria.conversaciones c ON c.id = m.conversacion_id WHERE c.empresa_id = $1 AND m.direccion = 'nota'`,
		`SELECT count(*) FROM mensajeria.conversacion_etiquetas e JOIN mensajeria.conversaciones c ON c.id = e.conversacion_id WHERE c.empresa_id = $1`,
		`SELECT count(*) FROM mensajeria.conversacion_vinculos v JOIN mensajeria.conversaciones c ON c.id = v.conversacion_id WHERE c.empresa_id = $1 AND v.tipo = 'ticket'`,
		`SELECT count(*) FROM integracion.outbox WHERE empresa_id = $1 AND evento = 'conversacion.transferida'`,
		`SELECT count(*) FROM mensajeria.conversaciones WHERE empresa_id = $1 AND created_at < now() - interval '30 days'`,
	} {
		if contar(t, pool, q, prueba) == 0 {
			t.Fatalf("la historia de la bandeja tiene de todo; vacío: %s", q)
		}
	}
	// Nada sale: cada mensaje del agente o automático queda enviado con id «demo:…» y la Graph API
	// falsa no recibe nada.
	salientes := contar(t, pool, `SELECT count(*) FROM mensajeria.conversacion_mensajes m JOIN mensajeria.conversaciones c ON c.id = m.conversacion_id
		WHERE c.empresa_id = $1 AND m.direccion = 'saliente'`, prueba)
	if salientes == 0 || contar(t, pool, `SELECT count(*) FROM mensajeria.conversacion_mensajes m JOIN mensajeria.conversaciones c ON c.id = m.conversacion_id
		WHERE c.empresa_id = $1 AND m.direccion = 'saliente' AND m.proveedor_id LIKE 'demo:%' AND m.estado_entrega IN ('entregado', 'leido')`, prueba) != salientes {
		t.Fatalf("los %d mensajes salientes quedan entregados con id demo:", salientes)
	}
	if contar(t, pool, `SELECT count(*) FROM mensajeria.conversacion_mensajes m JOIN mensajeria.conversaciones c ON c.id = m.conversacion_id
		WHERE c.empresa_id = $1 AND m.estado_entrega = 'leido'`, prueba) == 0 {
		t.Fatal("el estado read del webhook marca leídos")
	}
	if n := llegadasMeta.Load(); n != 0 {
		t.Fatalf("la siembra no llama a Meta; llegaron %d peticiones", n)
	}
	// Llamadas: contestadas y terminadas, perdidas con su devolución, anotadas; ninguna viva ni con
	// una acción con Meta pendiente (el proceso de mensajería la mandaría a Meta).
	llamadas := contar(t, pool, `SELECT count(*) FROM mensajeria.llamadas WHERE empresa_id = $1`, prueba)
	if llamadas != r.Creados["llamadas"] || llamadas < 30 {
		t.Fatalf("llamadas: %d (resumen %d)", llamadas, r.Creados["llamadas"])
	}
	for _, q := range []string{
		`SELECT count(*) FROM mensajeria.llamadas WHERE empresa_id = $1 AND estado = 'terminada' AND contestada_en IS NOT NULL AND usuario_id IS NOT NULL`,
		`SELECT count(*) FROM mensajeria.llamadas WHERE empresa_id = $1 AND estado = 'perdida'`,
		`SELECT count(*) FROM mensajeria.llamadas WHERE empresa_id = $1 AND resultado IS NOT NULL`,
		`SELECT count(*) FROM mensajeria.llamada_devoluciones WHERE empresa_id = $1 AND estado = 'descartada'`,
	} {
		if contar(t, pool, q, prueba) == 0 {
			t.Fatalf("las llamadas tienen de todo; vacío: %s", q)
		}
	}
	if n := contar(t, pool, `SELECT count(*) FROM mensajeria.llamadas WHERE empresa_id = $1 AND (estado NOT IN ('terminada', 'perdida', 'rechazada', 'fuera_de_horario', 'fallida')
		OR accion_meta_estado = 'pendiente')`, prueba); n != 0 {
		t.Fatalf("ninguna llamada queda viva ni con una acción con Meta pendiente: %d", n)
	}
	if n := contar(t, pool, `SELECT count(*) FROM mensajeria.llamadas_huerfanas h JOIN mensajeria.canales c ON c.id = h.canal_id WHERE c.empresa_id = $1`, prueba) +
		contar(t, pool, `SELECT count(*) FROM mensajeria.voz_ajustes_canal a JOIN mensajeria.canales c ON c.id = a.canal_id WHERE c.empresa_id = $1 AND a.meta_estado <> 'aplicado'`, prueba); n != 0 {
		t.Fatalf("nada queda pendiente de mandar a Meta: %d", n)
	}
	if n := contar(t, pool, `SELECT count(*) FROM mensajeria.disponibilidad WHERE empresa_id = $1 AND estado = 'disponible'`, prueba) +
		contar(t, pool, `SELECT count(*) FROM mensajeria.llamada_receptores WHERE empresa_id = $1 AND recibe`, prueba); n != 0 {
		t.Fatalf("al terminar nadie queda disponible ni recibiendo llamadas: %d", n)
	}
	// Todo lo de la historia va marcado (no sale a Argos); la marca de la empresa no es historia.
	if n := contar(t, pool, `SELECT count(*) FROM integracion.outbox WHERE empresa_id = $1 AND NOT historia_demo AND evento <> 'empresa.actualizada'`, prueba); n != 0 {
		t.Fatalf("%d eventos de la historia sin la marca", n)
	}
}
