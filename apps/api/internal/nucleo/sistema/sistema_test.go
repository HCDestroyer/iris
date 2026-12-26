package sistema_test

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/adjuntos"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/servidor"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/sistema"
)

// Salud del sistema y uso de almacenamiento, de punta a punta por HTTP contra Postgres real
// (IRIS_DB=iris_test_salud).

func TestMain(m *testing.M) { os.Exit(pruebas.Correr(m)) }

var (
	ident          = identidad.Nuevo(identidad.Config{})
	empresasUnaVez sync.Once
)

type entorno struct {
	t   *testing.T
	m   *sistema.Modulo
	bd  nucleo.BD
	ctx context.Context
	h   http.Handler
	// desfase adelanta el reloj del módulo (la espera de 2 min entre cálculos del botón).
	desfase time.Duration
}

type persona struct {
	id      int64
	cookie  string
	csrf    string
	empresa int64
}

type respuesta struct {
	status int
	cuerpo map[string]any
	crudo  string
}

func nuevoEntorno(t *testing.T, cfg sistema.Config) *entorno {
	t.Helper()
	pool := pruebas.Pool(t)
	ctx := pruebas.ContextoSistema(pool)
	empresasUnaVez.Do(func() {
		if _, err := pool.Exec(ctx, `INSERT INTO nucleo.empresas (id, nombre, origen) VALUES (1, 'Empresa 1', 'argos') ON CONFLICT DO NOTHING`); err != nil {
			t.Fatal(err)
		}
	})
	cfg.Pool = pool
	e := &entorno{t: t, bd: pool, ctx: ctx}
	if cfg.Reloj == nil {
		cfg.Reloj = func() time.Time { return time.Now().Add(e.desfase) }
	}
	if cfg.Version == "" {
		cfg.Version = "1.2.3"
	}
	m := sistema.Nuevo(cfg)
	e.m = m
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	e.h, _ = servidor.Nuevo(servidor.Deps{BD: pool, Log: log, Version: "prueba", Identidad: ident, Modulos: []func(huma.API){m.Registrar}})
	limpiar := func() {
		for _, sql := range []string{`DELETE FROM nucleo.almacenamiento_calculos`, `DELETE FROM nucleo.respaldos`, `DELETE FROM nucleo.adjuntos`,
			`DELETE FROM integracion.outbox`, `DELETE FROM river.river_job`, `DELETE FROM river.river_queue`,
			`DELETE FROM river_mensajeria.river_job`, `DELETE FROM river_mensajeria.river_queue`} {
			if _, err := pool.Exec(context.Background(), sql); err != nil {
				t.Error(err)
			}
		}
	}
	limpiar()
	t.Cleanup(limpiar)
	return e
}

func (e *entorno) persona(roles ...string) persona {
	e.t.Helper()
	correo := pruebas.Correo("salud")
	var rs []identidad.AsignacionRol
	for _, r := range roles {
		rs = append(rs, identidad.AsignacionRol{Rol: r})
	}
	u, err := ident.CrearUsuario.Ejecutar(e.ctx, identidad.EntradaCrearUsuario{Nombre: "Persona " + pruebas.Unico(), Correo: correo,
		Contrasena: "contrasena-larga-1", Roles: rs, Empresas: []int64{1}})
	if err != nil {
		e.t.Fatal(err)
	}
	s, err := ident.IniciarSesion.Ejecutar(nucleo.ConBD(context.Background(), e.bd), identidad.EntradaIniciarSesion{Correo: correo, Contrasena: "contrasena-larga-1"})
	if err != nil {
		e.t.Fatal(err)
	}
	return persona{id: u.ID, cookie: s.Token, csrf: s.CSRFToken, empresa: 1}
}

// conPermisos: una persona con un rol propio que solo da esos permisos.
func (e *entorno) conPermisos(permisos ...string) persona {
	e.t.Helper()
	codigo := "salud_" + strings.ReplaceAll(pruebas.Unico(), "-", "_")
	var rol int64
	if err := e.bd.QueryRow(e.ctx, `INSERT INTO nucleo.roles (codigo, nombre) VALUES ($1, $1) RETURNING id`, codigo).Scan(&rol); err != nil {
		e.t.Fatal(err)
	}
	for _, p := range permisos {
		if _, err := e.bd.Exec(e.ctx, `INSERT INTO nucleo.roles_permisos (rol_id, permiso) VALUES ($1, $2)`, rol, p); err != nil {
			e.t.Fatal(err)
		}
	}
	p := e.persona()
	if _, err := e.bd.Exec(e.ctx, `INSERT INTO nucleo.usuarios_roles (usuario_id, rol_id) VALUES ($1, $2)`, p.id, rol); err != nil {
		e.t.Fatal(err)
	}
	return p
}

func (e *entorno) api(p persona, metodo, ruta string) respuesta {
	e.t.Helper()
	var rd io.Reader
	if metodo == http.MethodPost {
		rd = bytes.NewReader([]byte("{}"))
	}
	req := httptest.NewRequest(metodo, ruta, rd)
	if rd != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	req.AddCookie(&http.Cookie{Name: identidad.CookieSesion, Value: p.cookie})
	req.AddCookie(&http.Cookie{Name: identidad.CookieCSRF, Value: p.csrf})
	req.Header.Set(identidad.CabeceraCSRF, p.csrf)
	req.Header.Set(identidad.CabeceraEmpresa, fmt.Sprint(p.empresa))
	w := httptest.NewRecorder()
	e.h.ServeHTTP(w, req)
	r := respuesta{status: w.Code, crudo: w.Body.String()}
	_ = json.Unmarshal(w.Body.Bytes(), &r.cuerpo)
	return r
}

func (e *entorno) esperar(r respuesta, status int) respuesta {
	e.t.Helper()
	if r.status != status {
		e.t.Fatalf("esperaba %d, llegó %d: %s", status, r.status, r.crudo)
	}
	return r
}

func (e *entorno) exec(sql string, args ...any) {
	e.t.Helper()
	if _, err := e.bd.Exec(e.ctx, sql, args...); err != nil {
		e.t.Fatal(err)
	}
}

func (e *entorno) contar(sql string, args ...any) int {
	e.t.Helper()
	var n int
	if err := e.bd.QueryRow(e.ctx, sql, args...).Scan(&n); err != nil {
		e.t.Fatal(err)
	}
	return n
}

// componentes aplana los grupos por clave.
func componentes(t *testing.T, cuerpo map[string]any) map[string]map[string]any {
	t.Helper()
	salida := map[string]map[string]any{}
	grupos, _ := cuerpo["grupos"].([]any)
	for _, g := range grupos {
		for _, c := range g.(map[string]any)["componentes"].([]any) {
			cm := c.(map[string]any)
			salida[cm["clave"].(string)] = cm
		}
	}
	return salida
}

const (
	rutaSalud      = "/api/v1/sistema/salud"
	rutaAlm        = "/api/v1/sistema/almacenamiento"
	rutaRecalcular = "/api/v1/sistema/almacenamiento/recalcular"
)

// redisFalso responde PING e INFO memory como Redis (RESP2).
func redisFalso(t *testing.T) string {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = l.Close() })
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			go func() {
				defer func() { _ = c.Close() }()
				r := bufio.NewReader(c)
				for {
					linea, err := r.ReadString('\n')
					if err != nil {
						return
					}
					var n int
					_, _ = fmt.Sscanf(linea, "*%d", &n)
					var args []string
					for range n {
						_, _ = r.ReadString('\n')
						a, _ := r.ReadString('\n')
						args = append(args, strings.TrimSpace(a))
					}
					switch {
					case len(args) > 0 && args[0] == "AUTH" && len(args) == 2 && args[1] == "clave-secreta":
						_, _ = io.WriteString(c, "+OK\r\n")
					case len(args) > 0 && args[0] == "PING":
						_, _ = io.WriteString(c, "+PONG\r\n")
					case len(args) > 0 && args[0] == "INFO":
						info := "# Memory\r\nused_memory:1048576\r\nused_memory_peak:2097152\r\nmaxmemory:0\r\n"
						_, _ = fmt.Fprintf(c, "$%d\r\n%s\r\n", len(info), info)
					default:
						_, _ = io.WriteString(c, "-ERR desconocido\r\n")
					}
				}
			}()
		}
	}()
	return "redis://:clave-secreta@" + l.Addr().String() + "/0"
}

// mensajeriaFalsa responde /api/v1/salud como cmd/mensajeria.
func mensajeriaFalsa(t *testing.T, espera time.Duration, relevo string) string {
	t.Helper()
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if espera > 0 {
			select {
			case <-time.After(espera):
			case <-r.Context().Done():
				return
			}
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]string{"estado": "ok", "version": "1.2.3", "relevo": relevo})
	}))
	t.Cleanup(s.Close)
	return s.URL
}

func TestSaludPermisosYGrupos(t *testing.T) {
	redis := redisFalso(t)
	msj := mensajeriaFalsa(t, 0, "escuchando")
	x := nuevoEntorno(t, sistema.Config{RedisURL: redis, MensajeriaURL: msj, Commit: "abcdef1234567890", DiscoDatos: t.TempDir()})
	admin := x.persona("admin")

	// Sin el permiso: 403 (el botón no aparece). lectura no lo trae.
	x.esperar(x.api(x.persona("lectura"), http.MethodGet, rutaSalud), http.StatusForbidden)
	x.esperar(x.api(x.persona("supervisor"), http.MethodGet, rutaSalud), http.StatusForbidden)
	x.esperar(x.api(x.conPermisos("sistema.ver_salud", "empresas.todas"), http.MethodGet, rutaSalud), http.StatusOK)
	// El permiso solo no basta: son datos de toda la instalación (empresas.todas).
	x.esperar(x.api(x.conPermisos("sistema.ver_salud"), http.MethodGet, rutaSalud), http.StatusForbidden)
	x.esperar(x.api(x.conPermisos("sistema.ver_almacenamiento"), http.MethodGet, rutaAlm), http.StatusForbidden)
	x.esperar(x.api(x.conPermisos("sistema.ver_almacenamiento", "sistema.recalcular_almacenamiento"), http.MethodPost, rutaRecalcular), http.StatusForbidden)

	r := x.esperar(x.api(admin, http.MethodGet, rutaSalud), http.StatusOK)
	if r.cuerpo["version"] != "1.2.3" || r.cuerpo["commit"] != "abcdef1234567890" {
		t.Fatalf("versión: %s", r.crudo)
	}
	var grupos []string
	for _, g := range r.cuerpo["grupos"].([]any) {
		grupos = append(grupos, g.(map[string]any)["clave"].(string))
	}
	if strings.Join(grupos, ",") != "nucleo,colas,servicios,procesos,host" {
		t.Fatalf("grupos: %v", grupos)
	}
	cs := componentes(t, r.cuerpo)
	for _, clave := range []string{"api", "postgres", "redis", "outbox", "worker", "mensajeria", "respaldos", "cpu", "memoria", "disco",
		"cron:soporte.revisar_sla", "cron:nucleo.almacenamiento_calcular"} {
		if cs[clave] == nil {
			t.Fatalf("falta %s: %s", clave, r.crudo)
		}
	}
	if cs["api"]["estado"] != "ok" || !strings.Contains(cs["api"]["detalle"].(string), "abcdef1") {
		t.Fatalf("api: %v", cs["api"])
	}
	if cs["postgres"]["estado"] != "ok" || cs["postgres"]["latenciaMs"] == nil {
		t.Fatalf("postgres: %v", cs["postgres"])
	}
	if cs["redis"]["estado"] != "ok" || cs["mensajeria"]["estado"] != "ok" {
		t.Fatalf("redis o mensajeria: %v %v", cs["redis"], cs["mensajeria"])
	}
	// El teléfono no está encendido en ninguna empresa: el relevo no aparece.
	if cs["turn"] != nil {
		t.Fatalf("turn sin teléfono encendido: %v", cs["turn"])
	}
	// Sin worker ni respaldos: el general queda degradado (ninguno de los tres que lo tumban cayó).
	if cs["worker"]["estado"] != "caido" || cs["respaldos"]["estado"] != "caido" || r.cuerpo["estado"] != "degradado" {
		t.Fatalf("worker, respaldos o general: %v %v %v", cs["worker"], cs["respaldos"], r.cuerpo["estado"])
	}
	// Ningún detalle lleva hosts, la contraseña de Redis ni rutas del servidor.
	host := strings.TrimPrefix(msj, "http://")
	for _, c := range cs {
		d := c["detalle"].(string)
		for _, prohibido := range []string{host, "clave-secreta", "127.0.0.1", "/tmp", t.TempDir()[:5]} {
			if strings.Contains(d, prohibido) {
				t.Fatalf("%s lleva %q: %s", c["clave"], prohibido, d)
			}
		}
	}
	// No se audita la lectura (el botón lee cada minuto).
	if n := x.contar(`SELECT count(*) FROM auditoria.acciones WHERE accion = 'sistema.ver_salud' AND resultado = 'ok'`); n != 0 {
		t.Fatalf("auditó la lectura: %d", n)
	}
}

func TestSaludUmbrales(t *testing.T) {
	x := nuevoEntorno(t, sistema.Config{DiscoDatos: t.TempDir()})
	admin := x.persona("admin")
	// Crear la persona deja sus eventos (usuario.creado) en el outbox: sin worker, quedan pendientes.
	x.exec(`DELETE FROM integracion.outbox`)

	// Respaldos: 1 h ok; 30 h degradado; 80 h caído.
	for _, c := range []struct {
		horas  int
		estado string
	}{{1, "ok"}, {30, "degradado"}, {80, "caido"}} {
		x.exec(`DELETE FROM nucleo.respaldos`)
		x.exec(`INSERT INTO nucleo.respaldos (terminado_en, archivo, tamano_bytes) VALUES (now() - make_interval(hours => $1), 'iris-20261203T000000Z.dump.age', 1048576)`, c.horas)
		cs := componentes(t, x.esperar(x.api(admin, http.MethodGet, rutaSalud), http.StatusOK).cuerpo)
		if cs["respaldos"]["estado"] != c.estado || cs["respaldos"]["desde"] == nil {
			t.Fatalf("respaldo de hace %d h: %v", c.horas, cs["respaldos"])
		}
	}

	// Outbox: el pendiente más viejo de 2 min es ámbar; de 11 min, rojo. Al día, ok.
	cs := componentes(t, x.esperar(x.api(admin, http.MethodGet, rutaSalud), http.StatusOK).cuerpo)
	if cs["outbox"]["estado"] != "ok" || cs["outbox"]["detalle"] != "Al día" {
		t.Fatalf("outbox vacío: %v", cs["outbox"])
	}
	x.exec(`INSERT INTO integracion.outbox (id, evento, payload, ocurrido_en) VALUES (gen_random_uuid(), 'prueba.evento', '{}', now() - interval '2 minutes')`)
	cs = componentes(t, x.esperar(x.api(admin, http.MethodGet, rutaSalud), http.StatusOK).cuerpo)
	if cs["outbox"]["estado"] != "degradado" {
		t.Fatalf("outbox de 2 min: %v", cs["outbox"])
	}
	x.exec(`INSERT INTO integracion.outbox (id, evento, payload, ocurrido_en) VALUES (gen_random_uuid(), 'prueba.evento', '{}', now() - interval '11 minutes')`)
	cs = componentes(t, x.esperar(x.api(admin, http.MethodGet, rutaSalud), http.StatusOK).cuerpo)
	if cs["outbox"]["estado"] != "caido" || cs["outbox"]["metricas"].(map[string]any)["pendientes"] != float64(2) {
		t.Fatalf("outbox de 11 min: %v", cs["outbox"])
	}

	// Colas: un trabajo descartado en la última hora pone la cola en ámbar; el latido del relevo
	// del outbox (hace 5 s) dice que el worker está vivo; las tareas programadas, su última corrida.
	x.exec(`INSERT INTO river.river_job (args, kind, max_attempts, queue, state, attempt, attempted_at, finalized_at, errors)
		VALUES ('{}', 'prueba.trabajo', 1, 'default', 'discarded', 1, now(), now(), ARRAY['{"error":"x","at":"2026-12-03T00:00:00Z","attempt":1}'::jsonb])`)
	x.exec(`INSERT INTO river.river_job (args, kind, max_attempts, queue, state, attempt, attempted_at, finalized_at)
		VALUES ('{}', 'integracion.relay_outbox', 1, 'relay', 'completed', 1, now() - interval '5 seconds', now() - interval '5 seconds'),
		       ('{}', 'soporte.revisar_sla', 1, 'default', 'completed', 1, now() - interval '30 seconds', now() - interval '30 seconds'),
		       ('{}', 'soporte.revisar_sla', 1, 'default', 'completed', 1, now() - interval '20 minutes', now() - interval '20 minutes')`)
	cs = componentes(t, x.esperar(x.api(admin, http.MethodGet, rutaSalud), http.StatusOK).cuerpo)
	if cs["cola:default"]["estado"] != "degradado" || cs["cola:default"]["metricas"].(map[string]any)["fallidos_hora"] != float64(1) {
		t.Fatalf("cola default: %v", cs["cola:default"])
	}
	if cs["worker"]["estado"] != "ok" || cs["cron:soporte.revisar_sla"]["estado"] != "ok" || cs["cron:nucleo.idempotencia_purga"]["estado"] != "degradado" {
		t.Fatalf("worker o crons: %v %v %v", cs["worker"], cs["cron:soporte.revisar_sla"], cs["cron:nucleo.idempotencia_purga"])
	}
	// Sin mensajería configurada, su cron no se revisa.
	if cs["cron:mensajeria.mantenimiento"] != nil || cs["mensajeria"]["estado"] != "desconocido" {
		t.Fatalf("mensajería sin configurar: %v %v", cs["cron:mensajeria.mantenimiento"], cs["mensajeria"])
	}
	// Redis sin configurar: desconocido, no lo baja a caído.
	if cs["redis"]["estado"] != "desconocido" {
		t.Fatalf("redis: %v", cs["redis"])
	}
}

func TestSaludNuncaFallaPorUnComponente(t *testing.T) {
	// Redis en un puerto cerrado y una mensajería que tarda más que el plazo.
	l, _ := net.Listen("tcp", "127.0.0.1:0")
	cerrado := l.Addr().String()
	_ = l.Close()
	msj := mensajeriaFalsa(t, 3*time.Second, "escuchando")
	x := nuevoEntorno(t, sistema.Config{RedisURL: "redis://" + cerrado, MensajeriaURL: msj, PlazoChequeo: 300 * time.Millisecond, DiscoDatos: "/no/existe/aqui"})
	admin := x.persona("admin")
	inicio := time.Now()
	r := x.esperar(x.api(admin, http.MethodGet, rutaSalud), http.StatusOK)
	if d := time.Since(inicio); d > 2*time.Second {
		t.Fatalf("tardó %s: los chequeos no respetan su plazo", d)
	}
	cs := componentes(t, r.cuerpo)
	if cs["redis"]["estado"] != "caido" || r.cuerpo["estado"] != "caido" {
		t.Fatalf("redis caído tumba la instalación: %v %v", cs["redis"], r.cuerpo["estado"])
	}
	if cs["mensajeria"]["estado"] != "caido" {
		t.Fatalf("mensajería lenta: %v", cs["mensajeria"])
	}
	if cs["disco"]["estado"] != "desconocido" || strings.Contains(cs["disco"]["detalle"].(string), "/no/existe") {
		t.Fatalf("disco ilegible: %v", cs["disco"])
	}
	if strings.Contains(r.crudo, cerrado) {
		t.Fatalf("la respuesta lleva el host de Redis: %s", r.crudo)
	}
}

// recorredorLento no termina antes del plazo: el cálculo queda parcial.
type recorredorLento struct{ adjuntos.Almacen }

func (recorredorLento) Recorrer(ctx context.Context, fn func(string, int64)) error {
	fn("e1/orden/a", 10)
	<-ctx.Done()
	return ctx.Err()
}

func TestAlmacenamientoRecalcularHistorialYCandado(t *testing.T) {
	dir := t.TempDir()
	disco, err := adjuntos.NuevoDisco(filepath.Join(dir, "adjuntos"))
	if err != nil {
		t.Fatal(err)
	}
	if err := disco.Guardar(context.Background(), "e1/orden/uno", strings.NewReader("hola mundo"), 10, "image/jpeg", ""); err != nil {
		t.Fatal(err)
	}
	x := nuevoEntorno(t, sistema.Config{RedisURL: redisFalso(t), Almacen: disco, DiscoDatos: dir})
	admin := x.persona("admin")
	x.exec(`INSERT INTO nucleo.adjuntos (id, empresa_id, entidad, entidad_id, tipo, mime, tamano, sha256, recibido, estado, almacenamiento, clave, completado_en)
		VALUES (gen_random_uuid(), 1, 'orden', '1', 'foto', 'image/jpeg', 10, repeat('a', 64), 10, 'completo', 'local', 'e1/orden/uno', now()),
		       (gen_random_uuid(), 1, 'orden', '1', 'foto', 'image/png', 4000, repeat('b', 64), 4000, 'completo', 'local', 'e1/orden/dos', now() - interval '40 days'),
		       (gen_random_uuid(), 1, 'ticket', '2', 'documento', 'application/pdf', 99, repeat('c', 64), 0, 'pendiente', 'local', 'e1/ticket/tres', null)`)

	// Permisos: ver sin recalcular; sin ninguno, 403.
	solover := x.conPermisos("sistema.ver_almacenamiento", "empresas.todas")
	x.esperar(x.api(x.persona("supervisor"), http.MethodGet, rutaAlm), http.StatusForbidden)
	x.esperar(x.api(solover, http.MethodPost, rutaRecalcular), http.StatusForbidden)

	// Sin cálculos todavía.
	v := x.esperar(x.api(solover, http.MethodGet, rutaAlm), http.StatusOK).cuerpo
	if v["calculo"] != nil || v["resultado"] != nil || v["enCurso"] != false || len(v["historial"].([]any)) != 0 {
		t.Fatalf("sin cálculos: %v", v)
	}

	r := x.esperar(x.api(admin, http.MethodPost, rutaRecalcular), http.StatusOK).cuerpo
	c := r["calculo"].(map[string]any)
	if c["estado"] != "completo" || c["origen"] != "boton" || c["limiteSeg"] != float64(15) || len(c["faltaron"].([]any)) != 0 || c["usuarioNombre"] == nil {
		t.Fatalf("cálculo: %v", c)
	}
	res := r["resultado"].(map[string]any)
	adj := res["adjuntos"].(map[string]any)
	if adj["almacen"] != "local" || adj["numero"] != float64(2) || adj["bytes"] != float64(4010) || adj["bytes30Dias"] != float64(10) {
		t.Fatalf("adjuntos: %v", adj)
	}
	cat := adj["categorias"].([]any)[0].(map[string]any)
	if cat["entidad"] != "orden" || cat["tipo"] != "foto" || cat["masGrande"].(map[string]any)["bytes"] != float64(4000) {
		t.Fatalf("categoría: %v", cat)
	}
	if rec := adj["recorrido"].(map[string]any); rec["objetos"] != float64(1) || rec["bytes"] != float64(10) || rec["completo"] != true {
		t.Fatalf("recorrido: %v", rec)
	}
	base := res["base"].(map[string]any)
	if base["bytes"].(float64) <= 0 || len(base["tablasMayores"].([]any)) != 10 || len(base["porSchema"].([]any)) == 0 {
		t.Fatalf("base: %v", base)
	}
	if rd := res["redis"].(map[string]any); rd["usadaBytes"] != float64(1048576) || rd["picoBytes"] != float64(2097152) || rd["maximoBytes"] != nil {
		t.Fatalf("redis: %v", rd)
	}
	vol := res["volumenes"].([]any)[0].(map[string]any)
	if vol["clave"] != "datos" || vol["compartido"] != true || vol["totalBytes"].(float64) <= 0 {
		t.Fatalf("volumen: %v", vol)
	}
	if strings.Contains(fmt.Sprint(r), dir) {
		t.Fatalf("la respuesta lleva la carpeta del servidor")
	}
	// Auditado y con su evento.
	if n := x.contar(`SELECT count(*) FROM auditoria.acciones WHERE accion = 'sistema.recalcular_almacenamiento' AND resultado = 'ok'`); n != 1 {
		t.Fatalf("auditoría: %d", n)
	}
	var payload map[string]any
	var crudo []byte
	if err := x.bd.QueryRow(x.ctx, `SELECT payload FROM integracion.outbox WHERE evento = 'sistema.almacenamiento_calculado'`).Scan(&crudo); err != nil {
		t.Fatal(err)
	}
	_ = json.Unmarshal(crudo, &payload)
	if payload["origen"] != "boton" || payload["estado"] != "completo" || payload["adjuntos_bytes"] != float64(4010) || payload["calculo_id"] != c["id"] {
		t.Fatalf("evento: %v", payload)
	}

	// Uno a la vez: con el candado tomado (otro cálculo), 409 y GET dice enCurso.
	conn, err := pruebas.Pool(t).Acquire(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := conn.Exec(context.Background(), `SELECT pg_advisory_lock($1)`, int64(0x49524953)); err != nil {
		t.Fatal(err)
	}
	p := x.esperar(x.api(admin, http.MethodPost, rutaRecalcular), http.StatusConflict).cuerpo
	if p["type"] != "urn:iris:problema:calculo_en_curso" {
		t.Fatalf("409: %v", p)
	}
	if v := x.esperar(x.api(solover, http.MethodGet, rutaAlm), http.StatusOK).cuerpo; v["enCurso"] != true {
		t.Fatalf("enCurso: %v", v["enCurso"])
	}
	if _, err := conn.Exec(context.Background(), `SELECT pg_advisory_unlock($1)`, int64(0x49524953)); err != nil {
		t.Fatal(err)
	}
	conn.Release()

	// Desde el botón, como mucho uno cada 2 min: antes, 429 con cuánto falta.
	pronto := x.api(admin, http.MethodPost, rutaRecalcular)
	if pronto.status != http.StatusTooManyRequests || pronto.cuerpo["type"] != "urn:iris:problema:recalculo_reciente" || !strings.Contains(pronto.crudo, "Espera ") {
		t.Fatalf("429: %d %s", pronto.status, pronto.crudo)
	}
	x.desfase = 2*time.Minute + time.Second
	x.esperar(x.api(admin, http.MethodPost, rutaRecalcular), http.StatusOK)

	// El job diario: actor sistema, sin usuario, 5 min de plazo; queda primero en el historial.
	if _, err := x.m.CalcularDiario(nucleo.ConBD(pruebas.ContextoSistema(x.bd), x.bd)); err != nil {
		t.Fatal(err)
	}
	v = x.esperar(x.api(solover, http.MethodGet, rutaAlm), http.StatusOK).cuerpo
	h := v["historial"].([]any)
	if len(h) != 3 || h[0].(map[string]any)["origen"] != "cron" || h[0].(map[string]any)["limiteSeg"] != float64(300) || h[0].(map[string]any)["usuarioId"] != nil {
		t.Fatalf("historial: %v", h)
	}
	// Nada se borró: el adjunto sigue en el almacén y en la base.
	if _, err := disco.Abrir(context.Background(), "e1/orden/uno"); err != nil {
		t.Fatalf("se borró el archivo: %v", err)
	}
	if n := x.contar(`SELECT count(*) FROM nucleo.adjuntos`); n != 3 {
		t.Fatalf("adjuntos: %d", n)
	}
}

func TestAlmacenamientoParcialPorPlazo(t *testing.T) {
	disco, err := adjuntos.NuevoDisco(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	x := nuevoEntorno(t, sistema.Config{Almacen: recorredorLento{disco}, DiscoDatos: t.TempDir(), PlazoBoton: 300 * time.Millisecond})
	admin := x.persona("admin")
	r := x.esperar(x.api(admin, http.MethodPost, rutaRecalcular), http.StatusOK).cuerpo
	c := r["calculo"].(map[string]any)
	if c["estado"] != "parcial" || fmt.Sprint(c["faltaron"]) != "[almacen]" {
		t.Fatalf("parcial: %v", c)
	}
	rec := r["resultado"].(map[string]any)["adjuntos"].(map[string]any)["recorrido"].(map[string]any)
	if rec["completo"] != false || rec["objetos"] != float64(1) {
		t.Fatalf("recorrido parcial: %v", rec)
	}
	// Sin Redis configurado no es «faltó»: no aplica.
	if r["resultado"].(map[string]any)["redis"] != nil {
		t.Fatalf("redis: %v", r["resultado"])
	}
}

func TestAlmacenamientoHistorialSePurgaEnElJobDiario(t *testing.T) {
	x := nuevoEntorno(t, sistema.Config{DiscoDatos: t.TempDir()})
	x.exec(`INSERT INTO nucleo.almacenamiento_calculos (origen, estado, iniciado_en, terminado_en, limite_seg, resultado)
		SELECT 'cron', 'completo', now() - make_interval(days => n), now() - make_interval(days => n), 300, '{"volumenes":[]}'
		FROM generate_series(1, 95) n`)
	if _, err := x.m.CalcularDiario(nucleo.ConBD(pruebas.ContextoSistema(x.bd), x.bd)); err != nil {
		t.Fatal(err)
	}
	if n := x.contar(`SELECT count(*) FROM nucleo.almacenamiento_calculos`); n != sistema.HistorialMaximo {
		t.Fatalf("historial: %d", n)
	}
	// Se borraron los más viejos: el de hoy sigue.
	if n := x.contar(`SELECT count(*) FROM nucleo.almacenamiento_calculos WHERE terminado_en > now() - interval '1 hour'`); n != 1 {
		t.Fatalf("el de hoy: %d", n)
	}
}

// discoColgado no vuelve nunca (un montaje NFS sin respuesta), hasta que la prueba termina.
type discoColgado struct {
	mu       sync.Mutex
	llamadas int
	soltar   chan struct{}
}

func (d *discoColgado) leer(string) (sistema.Disco, error) {
	d.mu.Lock()
	d.llamadas++
	d.mu.Unlock()
	<-d.soltar
	return sistema.Disco{}, fmt.Errorf("soltado")
}

func (d *discoColgado) n() int {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.llamadas
}

func TestDiscoColgadoNoBloqueaNiAcumula(t *testing.T) {
	d := &discoColgado{soltar: make(chan struct{})}
	t.Cleanup(func() { close(d.soltar) })
	x := nuevoEntorno(t, sistema.Config{LeerDisco: d.leer, PlazoChequeo: 200 * time.Millisecond, PlazoBoton: 300 * time.Millisecond})
	admin := x.persona("admin")

	for range 3 {
		inicio := time.Now()
		cs := componentes(t, x.esperar(x.api(admin, http.MethodGet, rutaSalud), http.StatusOK).cuerpo)
		if time.Since(inicio) > 2*time.Second {
			t.Fatalf("la salud esperó al disco colgado")
		}
		if cs["disco"]["estado"] != "desconocido" || cs["disco"]["detalle"] != "Sin respuesta del disco" {
			t.Fatalf("disco: %v", cs["disco"])
		}
	}
	// Recalcular no espera al disco: queda parcial y el candado se suelta (el siguiente no da 409).
	for i := range 2 {
		inicio := time.Now()
		r := x.esperar(x.api(admin, http.MethodPost, rutaRecalcular), http.StatusOK).cuerpo
		if time.Since(inicio) > 3*time.Second {
			t.Fatalf("el cálculo esperó al disco colgado")
		}
		c := r["calculo"].(map[string]any)
		if c["estado"] != "parcial" || fmt.Sprint(c["faltaron"]) != "[volumenes]" {
			t.Fatalf("cálculo %d: %v", i, c)
		}
		x.desfase += 2*time.Minute + time.Second
	}
	// Una sola lectura colgada: las demás no lanzaron otra gorrutina.
	if n := d.n(); n != 1 {
		t.Fatalf("lecturas del disco lanzadas: %d", n)
	}
}

// La cola y el mantenimiento de la mensajería viven en su propio schema de River (river_mensajeria).
// Mientras se mueven sus trabajos al actualizar, la cola tiene filas en los dos: sale una vez, sumada.
func TestSaludLeeElSchemaDeLaMensajeria(t *testing.T) {
	msj := mensajeriaFalsa(t, 0, "escuchando")
	x := nuevoEntorno(t, sistema.Config{MensajeriaURL: msj, DiscoDatos: t.TempDir()})
	admin := x.persona("admin")
	x.exec(`INSERT INTO river_mensajeria.river_queue (name, created_at, updated_at) VALUES ('mensajeria', now(), now())`)
	x.exec(`INSERT INTO river_mensajeria.river_job (args, kind, max_attempts, queue, state, attempt, attempted_at, finalized_at)
		VALUES ('{}', 'mensajeria.mantenimiento', 3, 'mensajeria', 'completed', 1, now() - interval '30 seconds', now() - interval '30 seconds')`)
	x.exec(`INSERT INTO river_mensajeria.river_job (args, kind, max_attempts, queue, state, scheduled_at)
		VALUES ('{}', 'mensajeria.enviar_aviso', 8, 'mensajeria', 'available', now() - interval '1 minute')`)
	x.exec(`INSERT INTO river.river_job (args, kind, max_attempts, queue, state, scheduled_at)
		VALUES ('{}', 'mensajeria.enviar_aviso', 8, 'mensajeria', 'available', now() - interval '2 minutes')`)
	cs := componentes(t, x.esperar(x.api(admin, http.MethodGet, rutaSalud), http.StatusOK).cuerpo)
	if cs["cron:mensajeria.mantenimiento"]["estado"] != "ok" {
		t.Fatalf("mantenimiento de la bandeja: %v", cs["cron:mensajeria.mantenimiento"])
	}
	c := cs["cola:mensajeria"]
	if c == nil || c["metricas"].(map[string]any)["esperando"] != float64(2) {
		t.Fatalf("cola de mensajería: %v", c)
	}
}

func TestLatidoDelWorker(t *testing.T) {
	x := nuevoEntorno(t, sistema.Config{DiscoDatos: t.TempDir(), RelayIntervalo: 5 * time.Second})
	admin := x.persona("admin")
	worker := func() map[string]any {
		return componentes(t, x.esperar(x.api(admin, http.MethodGet, rutaSalud), http.StatusOK).cuerpo)["worker"]
	}
	relevo := func(hace string) {
		x.exec(`DELETE FROM river.river_job`)
		x.exec(`INSERT INTO river.river_job (args, kind, max_attempts, queue, state, attempt, attempted_at, finalized_at)
			VALUES ('{}', 'integracion.relay_outbox', 1, 'relay', 'completed', 1, now() - $1::interval, now() - $1::interval)`, hace)
	}
	// El reporte de colas de River, reciente: con un relevo viejo no salva al worker.
	x.exec(`INSERT INTO river.river_queue (name, created_at, updated_at) VALUES ('relay', now(), now() - interval '1 minute')`)
	for _, c := range []struct{ hace, estado string }{{"10 seconds", "ok"}, {"3 minutes", "degradado"}, {"6 minutes", "caido"}} {
		relevo(c.hace)
		if w := worker(); w["estado"] != c.estado {
			t.Fatalf("relevo de hace %s: %v", c.hace, w)
		}
	}
	// Sin corridas del relevo guardadas: el reporte de colas es solo respaldo (a lo más «con problemas»).
	x.exec(`DELETE FROM river.river_job`)
	if w := worker(); w["estado"] != "degradado" {
		t.Fatalf("solo colas: %v", w)
	}
	x.exec(`DELETE FROM river.river_queue`)
	if w := worker(); w["estado"] != "caido" {
		t.Fatalf("sin señales: %v", w)
	}
}

// Actividad reciente (GET /actividad): de la empresa activa, sin lo del sistema por defecto, paginada
// y sin datos de entrada ni detalle de error.
func TestActividadReciente(t *testing.T) {
	x := nuevoEntorno(t, sistema.Config{})
	const empresa = 9101
	x.exec(`INSERT INTO nucleo.empresas (id, nombre, origen) VALUES ($1, 'Empresa actividad', 'argos') ON CONFLICT DO NOTHING`, empresa)
	nueva := func(rol string) persona {
		correo := pruebas.Correo("actividad")
		u, err := ident.CrearUsuario.Ejecutar(x.ctx, identidad.EntradaCrearUsuario{Nombre: "Persona " + pruebas.Unico(), Correo: correo,
			Contrasena: "contrasena-larga-1", Roles: []identidad.AsignacionRol{{Rol: rol}}, Empresas: []int64{empresa}})
		if err != nil {
			t.Fatal(err)
		}
		s, err := ident.IniciarSesion.Ejecutar(nucleo.ConBD(context.Background(), x.bd), identidad.EntradaIniciarSesion{Correo: correo, Contrasena: "contrasena-larga-1"})
		if err != nil {
			t.Fatal(err)
		}
		return persona{id: u.ID, cookie: s.Token, csrf: s.CSRFToken, empresa: empresa}
	}
	// Una marca propia por prueba: la auditoría es de solo agregar y otras pruebas la comparten.
	marca := "prueba_actividad." + strings.ReplaceAll(pruebas.Unico(), "-", "_")
	sembrar := func(empresaID any, tipo, nombre, accion, resultado string) {
		x.exec(`INSERT INTO auditoria.acciones (actor_tipo, actor_nombre, canal, accion, entidad, entidad_id, empresa_id, entrada, resultado, error, request_id)
			VALUES ($1, $2, 'api', $3, 'orden', '7', $4, '{"secreto":"no-debe-salir"}'::jsonb, $5, CASE WHEN $5 = 'error' THEN '{"detalle":"no-debe-salir"}'::jsonb END, $6)`,
			tipo, nombre, accion, empresaID, resultado, pruebas.Unico())
	}
	sembrar(empresa, "usuario", "Ana", marca+".uno", "ok")
	sembrar(empresa, "token", "Token de Argos", marca+".dos", "ok")
	sembrar(empresa, "usuario", "Luis", marca+".tres", "error")
	sembrar(empresa, "sistema", "", marca+".sistema", "ok")
	sembrar(empresa, "usuario", "Ana", marca+".cuatro", "ok")
	sembrar(1, "usuario", "Otra empresa", marca+".otra", "ok")
	sembrar(nil, "usuario", "Sin empresa", marca+".global", "ok")

	// Sin el permiso: 403. Con él (admin y supervisor de fábrica): 200.
	x.esperar(x.api(nueva("lectura"), http.MethodGet, "/api/v1/actividad"), http.StatusForbidden)
	x.esperar(x.api(nueva("supervisor"), http.MethodGet, "/api/v1/actividad"), http.StatusOK)
	admin := nueva("admin")

	acciones := func(r respuesta) []string {
		var salida []string
		for _, f := range r.cuerpo["data"].([]any) {
			salida = append(salida, f.(map[string]any)["accion"].(string))
		}
		return salida
	}
	propias := func(todas []string) []string {
		var salida []string
		for _, a := range todas {
			if strings.HasPrefix(a, marca) {
				salida = append(salida, strings.TrimPrefix(a, marca+"."))
			}
		}
		return salida
	}

	// Por defecto: solo la empresa activa, del más reciente al más antiguo y sin lo del sistema.
	r := x.esperar(x.api(admin, http.MethodGet, "/api/v1/actividad?limit=100"), http.StatusOK)
	if got := strings.Join(propias(acciones(r)), ","); got != "cuatro,tres,dos,uno" {
		t.Fatalf("por defecto: %s", got)
	}
	// Nunca los datos de entrada ni el detalle del error.
	if strings.Contains(r.crudo, "no-debe-salir") || strings.Contains(r.crudo, `"entrada":`) || strings.Contains(r.crudo, `"error":`) {
		t.Fatalf("filtró entrada o error: %s", r.crudo)
	}
	// Filtros.
	r = x.esperar(x.api(admin, http.MethodGet, "/api/v1/actividad?limit=100&soloErrores=true"), http.StatusOK)
	if got := strings.Join(propias(acciones(r)), ","); got != "tres" {
		t.Fatalf("solo errores: %s", got)
	}
	r = x.esperar(x.api(admin, http.MethodGet, "/api/v1/actividad?limit=100&conSistema=true"), http.StatusOK)
	if got := strings.Join(propias(acciones(r)), ","); got != "cuatro,sistema,tres,dos,uno" {
		t.Fatalf("con sistema: %s", got)
	}
	// Paginación por cursor: dos páginas de dos, sin repetir ni saltar filas.
	p1 := x.esperar(x.api(admin, http.MethodGet, "/api/v1/actividad?limit=2"), http.StatusOK)
	cursor, _ := p1.cuerpo["nextCursor"].(string)
	if cursor == "" || len(p1.cuerpo["data"].([]any)) != 2 {
		t.Fatalf("página 1: %s", p1.crudo)
	}
	p2 := x.esperar(x.api(admin, http.MethodGet, "/api/v1/actividad?limit=2&cursor="+cursor), http.StatusOK)
	vistos := map[any]bool{}
	for _, p := range []respuesta{p1, p2} {
		for _, f := range p.cuerpo["data"].([]any) {
			id := f.(map[string]any)["id"]
			if vistos[id] {
				t.Fatalf("fila repetida %v", id)
			}
			vistos[id] = true
		}
	}
	// Un cursor roto es 422, no un error interno.
	if r := x.api(admin, http.MethodGet, "/api/v1/actividad?cursor=basura"); r.status != http.StatusUnprocessableEntity && r.status != http.StatusBadRequest {
		t.Fatalf("cursor roto: %d %s", r.status, r.crudo)
	}
	// No se audita la lectura.
	if n := x.contar(`SELECT count(*) FROM auditoria.acciones WHERE accion = 'actividad.ver' AND resultado = 'ok'`); n != 0 {
		t.Fatalf("auditó la lectura: %d", n)
	}
}

// Auditoría de identidad (revisión de la #451): si los inicios de sesión llegan con la IP del gateway
// de Docker (el proxy del host no es confiable), la salud lo avisa con lo que hay que configurar.
func TestSaludIPDeLosClientes(t *testing.T) {
	var atribuible, noAtribuible time.Time
	x := nuevoEntorno(t, sistema.Config{DiscoDatos: t.TempDir(), IPsDeInicioDeSesion: func() (time.Time, time.Time) { return atribuible, noAtribuible }})
	admin := x.persona("admin")
	leer := func() map[string]any {
		t.Helper()
		return componentes(t, x.esperar(x.api(admin, http.MethodGet, rutaSalud), http.StatusOK).cuerpo)["ip_clientes"]
	}
	if c := leer(); c["estado"] != "desconocido" {
		t.Fatalf("sin inicios de sesión: %v", c)
	}
	atribuible = time.Now()
	if c := leer(); c["estado"] != "ok" {
		t.Fatalf("con la IP de cada persona: %v", c)
	}
	noAtribuible = time.Now().Add(-time.Hour)
	c := leer()
	if c["estado"] != "degradado" || c["desde"] == nil || !strings.Contains(fmt.Sprint(c["detalle"]), "IRIS_PROXIES_CONFIABLES e IRIS_WEB_PROXIES_CONFIABLES") {
		t.Fatalf("con la IP del gateway: %v", c)
	}
	noAtribuible = time.Now().Add(-25 * time.Hour)
	if c := leer(); c["estado"] != "ok" {
		t.Fatalf("pasadas 24 h: %v", c)
	}
}
