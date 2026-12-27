package argos_test

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"

	"github.com/HCDestroyer/iris/apps/api/internal/campo"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/argos"
	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/servidor"
	"github.com/HCDestroyer/iris/apps/api/internal/soporte"
)

// Directorio de clientes entre varios Argos (contrato 0.20.0 §16), contra un Argos simulado que responde
// §16.4, §16.5 y §16.5 bis. Los tres servidores tienen un cliente 877 en la empresa 1: tres personas.

const (
	uidPropio = "0193f5a0-1d22-7a10-8c55-0b7e6f9d2c31"
	uidNorte  = "0193f5a2-7c41-7b9e-9d3a-5e2f1c8b4a17"
	uidSur    = "0193f5a3-4e08-7f61-a2c9-3d6b8e1f0a95"
	// textoSecreto es lo que se busca: no puede quedar en ningún lado.
	textoSecreto = "Zutanejo Irrepetible"
	calleSecreta = "4a calle 3-21 zona 1"
	refSecreta   = "Portón negro junto al molino"
)

type directorioFalso struct {
	mu sync.Mutex
	// error que responde cada ruta (codigo → status); vacío = normal.
	codigo map[string]string
	status map[string]int
	// caido: servidor que no responde en la búsqueda.
	caido string
	// ajuste cambia la respuesta de una ruta antes de mandarla.
	ajuste map[string]func(map[string]any)
	// nivel máximo que deja leer.
	nivelMaximo string
	// espera (opcional) corre con la respuesta ya calculada, sin el candado, antes de mandarla.
	espera      func(ruta string)
	pedidos     []map[string]any // cuerpos de buscar y leer, con "ruta" y "actor"
	sinProblema bool             // los errores de codigo salen como application/json (un proxy)
	lista       int              // GET /directorio/servidores
	nombres     map[string]string
	telefonos   map[string]string
}

func (d *directorioFalso) con(fn func()) { d.mu.Lock(); defer d.mu.Unlock(); fn() }

func (d *directorioFalso) veces(ruta string) int {
	d.mu.Lock()
	defer d.mu.Unlock()
	n := 0
	for _, p := range d.pedidos {
		if p["ruta"] == ruta {
			n++
		}
	}
	return n
}

func servidorFalso(id int, uid, nombre string, propio bool) map[string]any {
	return map[string]any{"id": id, "servidor_uid": uid, "nombre": nombre, "propio": propio, "nivel_maximo": "servicios", "estado": "ok"}
}

func (d *directorioFalso) atender(w http.ResponseWriter, r *http.Request) {
	ruta := strings.TrimPrefix(r.URL.Path, "/api/v1/directorio/")
	grab := httptest.NewRecorder()
	d.responder(grab, r, ruta)
	d.mu.Lock()
	espera := d.espera
	d.mu.Unlock()
	if espera != nil {
		espera(ruta)
	}
	for k, v := range grab.Header() {
		w.Header()[k] = v
	}
	w.WriteHeader(grab.Code)
	_, _ = w.Write(grab.Body.Bytes())
}

func (d *directorioFalso) responder(w http.ResponseWriter, r *http.Request, ruta string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if c := d.codigo[ruta]; c != "" {
		w.Header().Set("Content-Type", "application/problem+json")
		if d.sinProblema {
			w.Header().Set("Content-Type", "application/json")
		}
		w.Header().Set("Retry-After", "17")
		w.WriteHeader(d.status[ruta])
		// El detalle trae a propósito lo que Iris nunca debe copiar ni registrar.
		_ = json.NewEncoder(w).Encode(map[string]any{"type": "urn:argosisp:problema:" + c, "code": c, "status": d.status[ruta],
			"detail": "fallo con " + textoSecreto, "extensions": map[string]any{"servidor": map[string]any{"id": 3, "servidor_uid": uidSur, "estado": "sin_acceso", "motivo": "uid_cambiado"}}})
		return
	}
	var cuerpo map[string]any
	_ = json.NewDecoder(r.Body).Decode(&cuerpo)
	if cuerpo != nil {
		cuerpo["ruta"], cuerpo["actor"] = ruta, r.Header.Get("X-Iris-Actor")
		d.pedidos = append(d.pedidos, cuerpo)
	}
	servidores := []map[string]any{servidorFalso(1, uidPropio, "Conectado", true), servidorFalso(2, uidNorte, "Norte", false), servidorFalso(3, uidSur, "Sur", false)}
	var out map[string]any
	switch ruta {
	case "servidores":
		d.lista++
		out = map[string]any{"data": servidores}
	case "buscar":
		filas, consultados, completa := []any{}, []any{}, true
		for _, s := range servidores {
			if ids, ok := cuerpo["servidores"].([]any); ok && !slices.Contains(ids, any(float64(s["id"].(int)))) {
				continue
			}
			uid := s["servidor_uid"].(string)
			if s["nombre"] == d.caido {
				s["estado"], s["motivo"], s["resultados"] = "sin_respuesta", "timeout", nil
				completa = false
			} else {
				s["resultados"], s["truncado"] = 1, false
				filas = append(filas, map[string]any{"servidor_id": s["id"], "servidor_uid": uid,
					"empresa": map[string]any{"id": 1, "nombre": "Empresa de " + s["nombre"].(string), "es_demo": false}, "cliente_id": 877,
					"codigo": "C-877", "nombre": d.nombres[uid], "tipo": "persona", "estado_general": "suspendido", "servicios_total": 1,
					"servicios_total_cliente": 1, "zona": map[string]any{"id": 4, "nombre": "Centro"}, "municipio": nil, "telefono_final": "3344",
					"coincidencia": "nombre", "grupo": nil, "grupo_tipo": nil, "campo_desconocido": "x"})
			}
			consultados = append(consultados, s)
		}
		out = map[string]any{"data": filas, "servidores": consultados, "completa": completa}
	case "clientes/leer":
		uid, _ := cuerpo["servidor_uid"].(string)
		nivel, _ := cuerpo["nivel"].(string)
		if d.nivelMaximo == "basica" && nivel == "servicios" {
			problemaDir(w, 403, "nivel_no_permitido")
			return
		}
		if d.nombres[uid] == "" || cuerpo["cliente_id"] != float64(877) || cuerpo["empresa_id"] != float64(1) {
			problemaDir(w, 404, "cliente_no_encontrado")
			return
		}
		out = map[string]any{"servidor_id": 3, "servidor_uid": uid, "empresa": map[string]any{"id": 1, "nombre": "Internet " + uid[:8], "es_demo": false},
			"nivel": nivel, "leido_en": "2026-12-26T16:04:11Z",
			"cliente": map[string]any{"id": 877, "codigo": "C-877", "nombre": d.nombres[uid], "tipo": "persona", "estado_general": "suspendido",
				"servicios_total": 1, "servicios_total_cliente": 1, "zona": map[string]any{"id": 4, "nombre": "Centro"}, "municipio": "Escuintla",
				"telefono": "+502 2233-4455", "movil": d.telefonos[uid], "email": "Persona-" + uid[24:] + "@Example.com",
				"direccion": calleSecreta, "referencia": refSecreta, "nit_cui": "1234567-8", "saldo": "999.99"}}
		if nivel == "servicios" {
			out["servicios"] = []any{map[string]any{"id": 1203, "codigo": "S-1203", "tipo_servicio": "internet", "estado": "suspendido",
				"plan": map[string]any{"id": 7, "nombre": "Hogar 20"}, "direccion": calleSecreta, "desde": "2025-03-14"}}
		}
	}
	if f := d.ajuste[ruta]; f != nil {
		f(out)
	}
	escribir(w, out)
}

func problemaDir(w http.ResponseWriter, status int, codigo string) {
	w.Header().Set("Content-Type", "application/problem+json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"type": "urn:argosisp:problema:" + codigo, "status": status})
}

type entornoDir struct {
	*entorno
	d    *directorioFalso
	sop  *soporte.Modulo
	cmp  *campo.Modulo
	log  *bufferSeguro
	con  int64
	base int64 // última acción de auditoría antes de la prueba
}

// nuevoDirectorio: Iris conectado a un Argos con el directorio encendido, con soporte y campo como cmd/iris.
func nuevoDirectorio(t *testing.T) *entornoDir {
	t.Helper()
	e := nuevoEntorno(t)
	d := &directorioFalso{codigo: map[string]string{}, status: map[string]int{}, ajuste: map[string]func(map[string]any){}, nivelMaximo: "servicios",
		nombres:   map[string]string{uidPropio: "Persona Local", uidNorte: "Juana Del Norte " + pruebas.Unico(), uidSur: "Pedro Del Sur " + pruebas.Unico()},
		telefonos: map[string]string{uidNorte: "+502 5512-0001", uidSur: "+502 5512-0002"}}
	e.argos.con(func() {
		e.argos.version, e.argos.capacidades = "1.60.0", map[string]any{"directorio_clientes": true}
		e.argos.rutaDirectorio = d.atender
	})
	e.sembrarCliente(877, "Persona Local")
	registro := &bufferSeguro{}
	anterior := slog.Default()
	l := slog.New(slog.NewTextHandler(registro, &slog.HandlerOptions{Level: slog.LevelDebug}))
	slog.SetDefault(l)
	t.Cleanup(func() { slog.SetDefault(anterior) })
	sop := soporte.Nuevo(soporte.Config{AsegurarArgos: e.mod.AsegurarInstantanea, Directorio: e.mod.LeerDirectorio})
	cmp := campo.Nuevo(campo.Config{Soporte: sop, AsegurarArgos: e.mod.AsegurarInstantanea})
	h, _ := servidor.Nuevo(servidor.Deps{BD: e.pool, Identidad: e.ident, Log: l,
		Idempotencia: nucleo.OpcionesIdempotencia{Omitir: argos.SinIdempotenciaDirectorio},
		Modulos:      []func(huma.API){e.mod.Registrar, sop.Registrar, cmp.Registrar}})
	e.api = httptest.NewServer(h)
	t.Cleanup(e.api.Close)
	x := &entornoDir{entorno: e, d: d, sop: sop, cmp: cmp, log: registro}
	_, x.con, _ = e.conectado()
	x.informar()
	x.base = int64(e.contar("SELECT coalesce(max(id), 0) FROM auditoria.acciones"))
	return x
}

func (x *entornoDir) informar() {
	x.t.Helper()
	if _, err := x.mod.InformarContrato.Ejecutar(pruebas.ContextoSistema(x.pool), x.con); err != nil {
		x.t.Fatal(err)
	}
}

func ref(uid string) map[string]any {
	return map[string]any{"servidorUid": uid, "empresaId": 1, "clienteId": 877}
}

func ticketCon(uid string) map[string]any {
	return map[string]any{"asunto": "Sin señal " + pruebas.Unico(), "clienteExterno": ref(uid)}
}

func (x *entornoDir) crear(c *clienteHTTP, uid string) (int64, map[string]any) {
	x.t.Helper()
	r := c.pedir("POST", "/api/v1/tickets", ticketCon(uid))
	if r.status != 201 {
		x.t.Fatalf("crear ticket externo: %d %s", r.status, r.crudo)
	}
	return int64(r.cuerpo["id"].(float64)), r.cuerpo
}

func (x *entornoDir) envejecer(id int64) {
	x.t.Helper()
	if _, err := x.pool.Exec(context.Background(), `UPDATE soporte.ticket_cliente_externo SET leido_en = leido_en - interval '16 minutes' WHERE ticket_id = $1`, id); err != nil {
		x.t.Fatal(err)
	}
}

func (x *entornoDir) refrescar(c *clienteHTTP, id int64) respuesta {
	x.t.Helper()
	r := c.pedir("POST", fmt.Sprintf("/api/v1/tickets/%d/refrescar-cliente-externo", id), nil)
	if r.status != 200 {
		x.t.Fatalf("refrescar: %d %s", r.status, r.crudo)
	}
	return r
}

// enTodaLaBase cuenta las filas, de todas las tablas de Iris, que contienen el texto (también en columnas
// bytea, que se ven en hexadecimal: ahí guarda la idempotencia las respuestas).
func (x *entornoDir) enTodaLaBase(texto string, menos ...string) []string {
	x.t.Helper()
	filas, err := x.pool.Query(context.Background(), `SELECT format('%I.%I', schemaname, tablename) FROM pg_tables
		WHERE schemaname IN ('nucleo','soporte','campo','agenda','comercial','integracion','auditoria','mensajeria','notificaciones') ORDER BY 1`)
	if err != nil {
		x.t.Fatal(err)
	}
	var tablas []string
	for filas.Next() {
		var s string
		if err := filas.Scan(&s); err != nil {
			x.t.Fatal(err)
		}
		tablas = append(tablas, s)
	}
	filas.Close()
	con := []string{}
	for _, tabla := range tablas {
		if !slices.Contains(menos, tabla) && x.contar("SELECT count(*) FROM "+tabla+" z WHERE strpos(z::text, $1) > 0 OR strpos(z::text, encode(convert_to($1, 'UTF8'), 'hex')) > 0", texto) > 0 {
			con = append(con, tabla)
		}
	}
	return con
}

func TestDirectorioBuscarNoCruzaServidoresNiGuardaElTexto(t *testing.T) {
	x := nuevoDirectorio(t)
	sup := x.usuario("supervisor")

	disp := sup.pedir("GET", "/api/v1/directorio/servidores", nil)
	if disp.status != 200 || disp.cuerpo["disponible"] != true || strings.Contains(string(disp.crudo), uidPropio) {
		t.Fatalf("servidores: %d %s", disp.status, disp.crudo)
	}
	// Con Idempotency-Key: ni la petición ni la respuesta se guardan.
	r := sup.pedir("POST", "/api/v1/directorio/buscar", map[string]any{"q": textoSecreto}, "Idempotency-Key", "dir-"+pruebas.Unico())
	if r.status != 200 || r.cuerpo["completa"] != true {
		t.Fatalf("buscar: %d %s", r.status, r.crudo)
	}
	data := r.cuerpo["data"].([]any)
	if len(data) != 2 {
		t.Fatalf("esperaba las dos personas de los otros servidores: %s", r.crudo)
	}
	porUID := map[string]string{}
	for _, f := range data {
		m := f.(map[string]any)
		if m["clienteId"] != float64(877) || m["empresa"].(map[string]any)["id"] != float64(1) {
			t.Fatalf("fila: %v", m)
		}
		porUID[m["servidorUid"].(string)] = m["nombre"].(string)
	}
	if porUID[uidNorte] != x.d.nombres[uidNorte] || porUID[uidSur] != x.d.nombres[uidSur] {
		t.Fatalf("se cruzaron: %v", porUID)
	}
	x.d.con(func() {
		p := x.d.pedidos[len(x.d.pedidos)-1]
		if p["q"] != textoSecreto || !strings.HasPrefix(p["actor"].(string), "usuario:") || fmt.Sprint(p["servidores"]) != "[2 3]" {
			t.Errorf("petición a Argos: %v (solo los servidores ajenos)", p)
		}
	})

	// Errores que repiten el texto en su detalle, y validaciones: tampoco lo dejan.
	x.d.con(func() { x.d.codigo["buscar"], x.d.status["buscar"] = "algo_raro", 422 })
	if e := sup.pedir("POST", "/api/v1/directorio/buscar", map[string]any{"q": textoSecreto}, "Idempotency-Key", "dir-"+pruebas.Unico()); e.status != 502 || strings.Contains(string(e.crudo), textoSecreto) {
		t.Fatalf("error de Argos: %d %s", e.status, e.crudo)
	}
	x.d.con(func() { x.d.codigo["buscar"], x.d.status["buscar"] = "limite_busquedas", 429 })
	e429 := sup.pedir("POST", "/api/v1/directorio/buscar", map[string]any{"q": textoSecreto})
	e429.problema(t, 429, "limite_busquedas")
	if e429.h.Get("Retry-After") != "17" {
		t.Errorf("Retry-After: %q", e429.h.Get("Retry-After"))
	}
	x.d.con(func() { delete(x.d.codigo, "buscar") })
	for _, malo := range []map[string]any{{"q": textoSecreto + strings.Repeat("x", 100)}, {"q": textoSecreto + "\x01"}, {"q": textoSecreto, "limite": 21},
		{"q": textoSecreto, "servidores": []int{1}}, {"q": textoSecreto, "servidores": []int{99}}, {"q": textoSecreto, "otro": 1}, {"q": "ab"}} {
		if v := sup.pedir("POST", "/api/v1/directorio/buscar", malo, "Idempotency-Key", "dir-"+pruebas.Unico()); v.status != 422 || strings.Contains(string(v.crudo), textoSecreto) {
			t.Errorf("%v: %d %s", malo, v.status, v.crudo)
		}
	}
	if con := x.enTodaLaBase(textoSecreto); len(con) > 0 {
		t.Errorf("el texto buscado quedó en %v", con)
	}
	for _, n := range []string{uidNorte, uidSur} {
		if con := x.enTodaLaBase(x.d.nombres[n]); len(con) > 0 {
			t.Errorf("un resultado de búsqueda quedó en %v", con)
		}
	}
	if strings.Contains(x.log.String(), textoSecreto) {
		t.Error("el texto buscado quedó en los registros")
	}
	// Sí queda la auditoría: servidores, estados y cuántas filas.
	if n := x.contar(`SELECT count(*) FROM auditoria.acciones WHERE id > $1 AND accion = 'clientes.buscar_directorio' AND resultado = 'ok'
		AND jsonb_array_length(entrada->'servidores') = 2 AND entrada->'servidores'->0->>'servidor_uid' = $2 AND entrada->'servidores'->0->>'resultados' = '1'`, x.base, uidNorte); n != 1 {
		t.Errorf("auditoría de la búsqueda: %d", n)
	}
}

func TestDirectorioServidorCaidoYRespuestasRaras(t *testing.T) {
	x := nuevoDirectorio(t)
	sup := x.usuario("supervisor")
	buscar := func(cuerpo map[string]any) respuesta {
		t.Helper()
		r := sup.pedir("POST", "/api/v1/directorio/buscar", cuerpo)
		if r.status != 200 {
			t.Fatalf("buscar: %d %s", r.status, r.crudo)
		}
		return r
	}
	x.d.con(func() { x.d.caido = "Sur" })
	r := buscar(map[string]any{"q": "del"})
	sur := r.cuerpo["servidores"].([]any)[1].(map[string]any)
	if r.cuerpo["completa"] != false || len(r.cuerpo["data"].([]any)) != 1 || sur["estado"] != "sin_respuesta" || sur["motivo"] != "timeout" || sur["resultados"] != nil {
		t.Fatalf("servidor caído: %s", r.crudo)
	}
	// Reintentar solo ese.
	x.d.con(func() { x.d.caido = "" })
	r = buscar(map[string]any{"q": "del", "servidores": []int{3}})
	if r.cuerpo["completa"] != true || len(r.cuerpo["data"].([]any)) != 1 || len(r.cuerpo["servidores"].([]any)) != 1 {
		t.Fatalf("reintentar: %s", r.crudo)
	}

	fila := func(o map[string]any, i int) map[string]any { return o["data"].([]any)[i].(map[string]any) }
	for nombre, c := range map[string]struct {
		ajuste func(map[string]any)
		filas  int
		compl  bool
	}{
		// Una fila de un servidor que no se pidió (el propio) o con el uid de otro no entra.
		"fila del propio":         {func(o map[string]any) { fila(o, 0)["servidor_id"], fila(o, 0)["servidor_uid"] = 1, uidPropio }, 1, false},
		"uid de otro servidor":    {func(o map[string]any) { fila(o, 0)["servidor_uid"] = uidSur }, 1, false},
		"uid inválido":            {func(o map[string]any) { fila(o, 0)["servidor_uid"] = "no-es-uuid" }, 1, false},
		"id enorme":               {func(o map[string]any) { fila(o, 0)["cliente_id"] = 1e18 }, 1, false},
		"id de texto":             {func(o map[string]any) { fila(o, 0)["cliente_id"] = "877; DROP" }, 1, false},
		"empresa de prueba":       {func(o map[string]any) { fila(o, 0)["empresa"].(map[string]any)["es_demo"] = true }, 1, true},
		"enum desconocido":        {func(o map[string]any) { fila(o, 0)["estado_general"], fila(o, 0)["tipo"] = "moroso", "robot" }, 2, true},
		"uid del servidor cambió": {func(o map[string]any) { o["servidores"].([]any)[0].(map[string]any)["servidor_uid"] = uidPropio }, 1, false},
		"estado desconocido":      {func(o map[string]any) { o["servidores"].([]any)[0].(map[string]any)["estado"] = "zzz" }, 1, false},
		"dice completa sin serlo": {func(o map[string]any) {
			o["servidores"].([]any)[0].(map[string]any)["estado"], o["data"] = "sin_respuesta", o["data"].([]any)[1:]
		}, 1, false},
		"falta un servidor": {func(o map[string]any) { o["servidores"] = o["servidores"].([]any)[1:] }, 1, false},
	} {
		x.d.con(func() { x.d.ajuste["buscar"] = c.ajuste })
		r := buscar(map[string]any{"q": "del"})
		if len(r.cuerpo["data"].([]any)) != c.filas || r.cuerpo["completa"] != c.compl || strings.Contains(string(r.crudo), "moroso") {
			t.Errorf("%s: %s", nombre, r.crudo)
		}
	}

	// Leer: si la ficha que llega no es exactamente la pedida, no se usa ni un dato.
	for nombre, f := range map[string]func(map[string]any){
		"otro servidor": func(o map[string]any) { o["servidor_uid"] = uidSur },
		"otra empresa":  func(o map[string]any) { o["empresa"].(map[string]any)["id"] = 2 },
		"otro cliente":  func(o map[string]any) { o["cliente"].(map[string]any)["id"] = 878 },
		"otro nivel":    func(o map[string]any) { o["nivel"] = "detallada" },
	} {
		x.d.con(func() { x.d.ajuste["clientes/leer"] = f })
		sup.pedir("POST", "/api/v1/directorio/clientes/leer", ref(uidNorte)).problema(t, 502, "argos_rechazo")
		if c := sup.pedir("POST", "/api/v1/tickets", ticketCon(uidNorte)); c.status != 502 {
			t.Errorf("%s: el ticket se creó: %d %s", nombre, c.status, c.crudo)
		}
	}
	x.d.con(func() {
		x.d.ajuste["clientes/leer"] = func(o map[string]any) { o["empresa"].(map[string]any)["es_demo"] = true }
	})
	sup.pedir("POST", "/api/v1/tickets", ticketCon(uidNorte)).problema(t, 422, "empresa_de_prueba")
	if n := x.contar("SELECT count(*) FROM soporte.ticket_cliente_externo WHERE created_at > now() - interval '5 minutes' AND servidor_uid = $1 AND ticket_id > (SELECT coalesce(max(id), 0) FROM soporte.tickets WHERE NOT cliente_externo)", uidPropio); n != 0 {
		t.Errorf("copias del servidor propio: %d", n)
	}
}

// Un ticket de un cliente externo no cruza nada con el cliente del mismo número en este Argos ni con el de
// otro servidor.
func TestDirectorioTicketNoSeMezcla(t *testing.T) {
	x := nuevoDirectorio(t)
	admin := x.usuario("admin")
	norte, tk := x.crear(admin, uidNorte)
	sur, _ := x.crear(admin, uidSur)
	local := admin.pedir("POST", "/api/v1/tickets", map[string]any{"asunto": "Del cliente local", "clienteId": 877, "servicioId": 8770})
	if local.status != 201 || local.cuerpo["soloAtencion"] != false {
		t.Fatalf("ticket local: %d %s", local.status, local.crudo)
	}
	idLocal := int64(local.cuerpo["id"].(float64))

	ext := tk["clienteExterno"].(map[string]any)
	contacto := tk["contacto"].(map[string]any)
	if tk["clienteId"] != nil || tk["servicioId"] != nil || tk["zonaId"] != nil || tk["soloAtencion"] != true || ext["servidorUid"] != uidNorte ||
		ext["clienteId"] != float64(877) || ext["nombre"] != x.d.nombres[uidNorte] || contacto["nombre"] != x.d.nombres[uidNorte] ||
		contacto["telefono"] != "+502 5512-0001" || contacto["correo"] != "persona-"+uidNorte[24:]+"@example.com" {
		t.Fatalf("ticket: %v", tk)
	}
	// Las listas: el filtro por cliente local no los trae, y el del externo solo trae los suyos.
	ids := func(consulta string) string {
		t.Helper()
		r := admin.pedir("GET", "/api/v1/tickets?limit=200&"+consulta, nil)
		if r.status != 200 {
			t.Fatalf("lista %s: %d %s", consulta, r.status, r.crudo)
		}
		out := []int64{}
		for _, f := range r.cuerpo["data"].([]any) {
			if id := int64(f.(map[string]any)["id"].(float64)); id >= norte {
				out = append(out, id)
			}
		}
		return fmt.Sprint(out)
	}
	for consulta, quiere := range map[string][]int64{
		"clienteId=877": {idLocal}, "cliente_id=877": {idLocal},
		"servidorUid=" + uidNorte + "&clienteExternoEmpresaId=1&clienteExternoId=877": {norte}, "servidorUid=" + uidSur + "&clienteExternoEmpresaId=1&clienteExternoId=877": {sur},
		"servidorUid=" + uidPropio + "&clienteExternoEmpresaId=1&clienteExternoId=877": {}, "": {idLocal, sur, norte},
		"servidorUid=" + uidNorte + "&clienteExternoEmpresaId=2&clienteExternoId=877": {},
	} {
		if got := ids(consulta); got != fmt.Sprint(quiere) {
			t.Errorf("lista %q: %s, quiere %v", consulta, got, quiere)
		}
	}
	for _, mala := range []string{"servidorUid=" + uidNorte, "clienteExternoId=877", "clienteExternoEmpresaId=1", "servidorUid=" + uidNorte + "&clienteExternoId=877", "servidorUid=x&clienteExternoEmpresaId=1&clienteExternoId=877", "clienteId=877&servidorUid=" + uidNorte + "&clienteExternoEmpresaId=1&clienteExternoId=877"} {
		admin.pedir("GET", "/api/v1/tickets?"+mala, nil).problema(t, 422, "validacion")
	}

	// La copia no tiene dirección ni nada de lo prohibido, en ninguna tabla.
	for _, s := range []string{calleSecreta, refSecreta, "1234567-8", "999.99"} {
		if con := x.enTodaLaBase(s); len(con) > 0 {
			t.Errorf("%q quedó en %v", s, con)
		}
	}
	// Los datos personales solo en el ticket y su copia: ni auditoría, ni eventos, ni copias de Argos.
	if con := x.enTodaLaBase(x.d.nombres[uidNorte], "soporte.tickets", "soporte.ticket_cliente_externo"); len(con) > 0 {
		t.Errorf("el nombre quedó también en %v", con)
	}
	if strings.Contains(x.log.String(), x.d.nombres[uidNorte]) {
		t.Error("el nombre quedó en los registros")
	}
	if n := x.contar("SELECT count(*) FROM integracion.argos_copias WHERE entidad = 'ticket' AND entidad_id = ANY($1)", []int64{norte, sur}); n != 0 {
		t.Errorf("copias de Argos de tickets externos: %d", n)
	}

	// Ni webhooks a Argos: responder y resolver los tres; solo sale lo del local.
	msj := mensajeria.Nuevo(mensajeria.Config{})
	bus := integracion.NuevoBus()
	msj.SuscribirWebhooks(bus, x.pool)
	for _, id := range []int64{norte, sur, idLocal} {
		r := admin.pedir("POST", fmt.Sprintf("/api/v1/tickets/%d/responder", id), map[string]any{"version": 1, "cuerpo": "Hola"})
		if r.status != 200 {
			t.Fatalf("responder: %d %s", r.status, r.crudo)
		}
	}
	if _, err := (&integracion.Relay{BD: x.pool, Bus: bus}).Ejecutar(context.Background()); err != nil {
		t.Fatal(err)
	}
	webhooks := func(id int64) int {
		return x.contar("SELECT count(*) FROM mensajeria.webhooks_salida WHERE payload->>'ticket_id' = $1", strconv.FormatInt(id, 10))
	}
	if webhooks(norte) != 0 || webhooks(sur) != 0 || webhooks(idLocal) == 0 {
		t.Errorf("webhooks a Argos: norte %d, sur %d, local %d", webhooks(norte), webhooks(sur), webhooks(idLocal))
	}
	if n := x.contar(`SELECT count(*) FROM integracion.outbox WHERE payload->>'ticket_id' = ANY($1) AND (payload->>'cliente_id' IS NOT NULL OR payload->>'servicio_id' IS NOT NULL
		OR payload::text LIKE '%877%' OR payload::text LIKE '%' || $2 || '%')`, []string{fmt.Sprint(norte), fmt.Sprint(sur)}, uidNorte); n != 0 {
		t.Errorf("eventos con el cliente de otro servidor: %d", n)
	}

	// Fusionar: ni con el local del mismo número ni con el del otro servidor.
	for _, destino := range []int64{idLocal, sur} {
		admin.pedir("POST", fmt.Sprintf("/api/v1/tickets/%d/fusionar", norte), map[string]any{"version": x.version(norte), "destinoId": destino}).problema(t, 422, "fusion_invalida")
		admin.pedir("POST", fmt.Sprintf("/api/v1/tickets/%d/fusionar", destino), map[string]any{"version": x.version(destino), "destinoId": norte}).problema(t, 422, "fusion_invalida")
	}
	// Misma persona del mismo servidor, en otra empresa: es otra ficha.
	otro, _ := x.crear(admin, uidNorte)
	if _, err := x.pool.Exec(context.Background(), "UPDATE soporte.ticket_cliente_externo SET empresa_remota_id = 2 WHERE ticket_id = $1", otro); err != nil {
		t.Fatal(err)
	}
	admin.pedir("POST", fmt.Sprintf("/api/v1/tickets/%d/fusionar", otro), map[string]any{"version": 1, "destinoId": norte}).problema(t, 422, "fusion_invalida")
	if _, err := x.pool.Exec(context.Background(), "UPDATE soporte.ticket_cliente_externo SET empresa_remota_id = 1 WHERE ticket_id = $1", otro); err != nil {
		t.Fatal(err)
	}
	if r := admin.pedir("POST", fmt.Sprintf("/api/v1/tickets/%d/fusionar", otro), map[string]any{"version": 1, "destinoId": norte}); r.status != 200 {
		t.Errorf("fusionar dos de la misma ficha: %d %s", r.status, r.crudo)
	}

	// La base lo impide aunque el código falle.
	for _, sql := range []string{
		"UPDATE soporte.tickets SET cliente_id = 877 WHERE id = $1", "UPDATE soporte.tickets SET servicio_id = 8770 WHERE id = $1",
		"UPDATE soporte.tickets SET cliente_externo = false, cliente_id = 877 WHERE id = $1",
	} {
		if _, err := x.pool.Exec(context.Background(), sql, norte); err == nil {
			t.Errorf("la base aceptó: %s", sql)
		}
	}
	if _, err := x.pool.Exec(context.Background(), `INSERT INTO soporte.ticket_cliente_externo (ticket_id, servidor_uid, empresa_remota_id, cliente_remoto_id,
		servidor_nombre, empresa_nombre, codigo, nombre, leido_en) VALUES ($1, $2, 1, 877, 'S', 'E', 'C', 'N', now())`, idLocal, uidSur); err == nil {
		t.Error("la base aceptó un cliente externo en un ticket con cliente_id")
	}
	if n := x.contar(`SELECT count(*) FROM information_schema.columns WHERE table_schema = 'soporte' AND table_name = 'ticket_cliente_externo'
		AND (column_name LIKE '%direcc%' OR column_name LIKE '%referenc%' OR column_name LIKE '%saldo%' OR column_name LIKE '%nit%' OR column_name = 'servidor_id')`); n != 0 {
		t.Errorf("la copia tiene columnas prohibidas: %d", n)
	}
}

func (x *entornoDir) version(id int64) int {
	return x.contar("SELECT version FROM soporte.tickets WHERE id = $1", id)
}

func TestDirectorioCrearTicketReglas(t *testing.T) {
	x := nuevoDirectorio(t)
	sup := x.usuario("supervisor")
	con := func(cambios map[string]any) map[string]any {
		c := ticketCon(uidSur)
		for k, v := range cambios {
			c[k] = v
		}
		return c
	}
	leidas := x.d.veces("clientes/leer")
	sup.pedir("POST", "/api/v1/tickets", con(map[string]any{"clienteId": 877})).problema(t, 422, "validacion")
	sup.pedir("POST", "/api/v1/tickets", con(map[string]any{"clienteExterno": ref(uidPropio)})).problema(t, 422, "cliente_propio")
	sup.pedir("POST", "/api/v1/tickets", con(map[string]any{"clienteExterno": ref("0193f5a3-0000-7f61-a2c9-3d6b8e1f0a95")})).problema(t, 403, "directorio_fuera_de_alcance")
	if n := x.d.veces("clientes/leer"); n != leidas {
		t.Errorf("se leyó una ficha que no se debía: %d", n-leidas)
	}
	// Argos no dice si un servidor es el propio, o el propio está excluido del alcance: falla cerrado.
	x.d.con(func() {
		x.d.ajuste["servidores"] = func(o map[string]any) {
			for _, s := range o["data"].([]map[string]any) {
				delete(s, "propio")
			}
		}
	})
	sup.pedir("POST", "/api/v1/tickets", con(nil)).problema(t, 422, "cliente_propio")
	x.d.con(func() {
		x.d.ajuste["servidores"] = func(o map[string]any) { o["data"] = o["data"].([]map[string]any)[1:] }
	})
	sup.pedir("POST", "/api/v1/tickets", con(map[string]any{"clienteExterno": ref(uidPropio)})).problema(t, 403, "directorio_fuera_de_alcance")
	x.d.con(func() { delete(x.d.ajuste, "servidores") })

	// Los datos del navegador no cuentan: un campo de más se rechaza.
	malo := ref(uidSur)
	malo["nombre"] = "Inventado"
	sup.pedir("POST", "/api/v1/tickets", con(map[string]any{"clienteExterno": malo})).problema(t, 422, "validacion")

	// Servicio: tiene que ser suyo.
	conServicio := func(id int) map[string]any { r := ref(uidSur); r["servicioId"] = id; return r }
	r := sup.pedir("POST", "/api/v1/tickets", con(map[string]any{"clienteExterno": conServicio(1203), "contacto": map[string]any{"nombre": "Su hermana"}}))
	if r.status != 201 {
		t.Fatalf("con servicio: %d %s", r.status, r.crudo)
	}
	s := r.cuerpo["clienteExterno"].(map[string]any)["servicio"].(map[string]any)
	if c := r.cuerpo["contacto"].(map[string]any); s["plan"] != "Hogar 20" || s["estado"] != "suspendido" || c["nombre"] != "Su hermana" || c["telefono"] != "+502 5512-0002" {
		t.Fatalf("servicio y contacto: %s", r.crudo)
	}
	sup.pedir("POST", "/api/v1/tickets", con(map[string]any{"clienteExterno": conServicio(999)})).problema(t, 422, "validacion")

	// Con nivel basica se crea sin servicio.
	x.d.con(func() { x.d.nivelMaximo = "basica" })
	if b := sup.pedir("POST", "/api/v1/tickets", con(nil)); b.status != 201 {
		t.Errorf("nivel basica: %d %s", b.status, b.crudo)
	}
	sup.pedir("POST", "/api/v1/tickets", con(map[string]any{"clienteExterno": conServicio(1203)})).problema(t, 422, "validacion")
	n := ref(uidSur)
	n["nivel"] = "servicios"
	sup.pedir("POST", "/api/v1/directorio/clientes/leer", n).problema(t, 403, "directorio_nivel_no_permitido")
	x.d.con(func() { x.d.nivelMaximo = "servicios" })

	// Leer da la dirección en vivo.
	if f := sup.pedir("POST", "/api/v1/directorio/clientes/leer", ref(uidSur)); f.status != 200 || f.cuerpo["direccion"] != calleSecreta ||
		strings.Contains(string(f.crudo), "1234567-8") || strings.Contains(string(f.crudo), "999.99") {
		t.Errorf("leer: %d %s", f.status, f.crudo)
	}
	if con := x.enTodaLaBase(calleSecreta); len(con) > 0 {
		t.Errorf("la dirección quedó en %v", con)
	}
}

// Quien no puede, no puede: cada comprobación por separado, con todo lo demás permitido.
func TestDirectorioPermisosUnoPorUno(t *testing.T) {
	x := nuevoDirectorio(t)
	admin := x.usuario("admin")
	crearRol := func(permisos ...nucleo.Permiso) string {
		t.Helper()
		codigo := "dir_" + strings.ToLower(strings.ReplaceAll(pruebas.Unico(), "-", "_"))
		codigo = codigo[:min(len(codigo), 40)]
		if r := admin.pedir("POST", "/api/v1/roles", map[string]any{"codigo": codigo, "nombre": codigo, "permisos": permisos}); r.status != 201 {
			t.Fatalf("crear rol: %d %s", r.status, r.crudo)
		}
		return codigo
	}
	base := []nucleo.Permiso{nucleo.PermTicketsVer, nucleo.PermTicketsCrear, nucleo.PermClientesVer}
	conPermiso := x.usuario(crearRol(append(slices.Clone(base), nucleo.PermClientesDirectorio)...))
	sin := x.usuario(crearRol(base...))
	probar := func(c *clienteHTTP) map[string]respuesta {
		return map[string]respuesta{
			"servidores": c.pedir("GET", "/api/v1/directorio/servidores", nil),
			"buscar":     c.pedir("POST", "/api/v1/directorio/buscar", map[string]any{"q": "del"}),
			"leer":       c.pedir("POST", "/api/v1/directorio/clientes/leer", ref(uidSur)),
			"ticket":     c.pedir("POST", "/api/v1/tickets", ticketCon(uidSur)),
		}
	}
	// Un rol propio con el permiso (no admin ni supervisor): puede todo.
	for que, r := range probar(conPermiso) {
		if r.status != 200 && r.status != 201 {
			t.Errorf("rol propio con el permiso, %s: %d %s", que, r.status, r.crudo)
		}
	}
	llamadas := func() int { x.d.mu.Lock(); defer x.d.mu.Unlock(); return x.d.lista + len(x.d.pedidos) }
	antes := llamadas()
	for que, r := range probar(sin) {
		if r.status != 403 {
			t.Errorf("sin el permiso, %s: %d %s", que, r.status, r.crudo)
		}
	}
	// Un token de API del admin (tiene todos los permisos) tampoco.
	tok := admin.pedir("POST", "/api/v1/tokens", map[string]any{"nombre": "todo"})
	if tok.status != 201 {
		t.Fatalf("token: %d %s", tok.status, tok.crudo)
	}
	api := x.anonimo()
	for que, r := range map[string]respuesta{
		"servidores": api.pedir("GET", "/api/v1/directorio/servidores", nil, "Authorization", "Bearer "+tok.cuerpo["valor"].(string)),
		"buscar":     api.pedir("POST", "/api/v1/directorio/buscar", map[string]any{"q": "del"}, "Authorization", "Bearer "+tok.cuerpo["valor"].(string)),
		"leer":       api.pedir("POST", "/api/v1/directorio/clientes/leer", ref(uidSur), "Authorization", "Bearer "+tok.cuerpo["valor"].(string)),
		"ticket":     api.pedir("POST", "/api/v1/tickets", ticketCon(uidSur), "Authorization", "Bearer "+tok.cuerpo["valor"].(string)),
	} {
		if r.status != 403 || r.cuerpo["type"] != "urn:iris:problema:solo_personas" {
			t.Errorf("token de API, %s: %d %s", que, r.status, r.crudo)
		}
	}
	// El asistente de IA, una integración y el sistema, con el permiso dado a propósito.
	for _, tipo := range []contexto.TipoActor{contexto.ActorAsistenteIA, contexto.ActorIntegracion, contexto.ActorToken, contexto.ActorSistema} {
		ctx := pruebas.ContextoUsuarioEnEmpresa(x.pool, 1, 1, append(slices.Clone(base), nucleo.PermClientesDirectorio)...)
		ctx = contexto.ConActor(ctx, contexto.Actor{Tipo: tipo, ID: 1, Nombre: "x"}, contexto.PermisosDe(ctx))
		_, e1 := x.mod.ServidoresDirectorio.Ejecutar(ctx)
		_, e2 := x.mod.BuscarDirectorio.Ejecutar(ctx, argos.EntradaBuscarDirectorio{Q: "del"})
		rf := argos.RefClienteExterno{ServidorUID: uidSur, EmpresaID: 1, ClienteID: 877}
		_, e3 := x.mod.LeerDirectorio.Ejecutar(ctx, argos.EntradaLeerDirectorio{RefClienteExterno: rf})
		_, e4 := x.sop.CrearTicket.Ejecutar(ctx, soporte.EntradaCrearTicket{Asunto: "Con cliente", ClienteExterno: &soporte.EntradaClienteExterno{RefClienteExterno: rf}})
		for i, err := range []error{e1, e2, e3, e4} {
			if p, _ := nucleo.AProblema(err); p == nil || p.Codigo() != "solo_personas" {
				t.Errorf("%s, operación %d: %v", tipo, i+1, err)
			}
		}
	}
	if n := llamadas(); n != antes {
		t.Errorf("se consultó Argos %d veces sin permiso", n-antes)
	}
	// El caso sin la lectura del servidor (alguien lo llama directo) no crea.
	ctx := pruebas.ContextoUsuarioEnEmpresa(x.pool, 1, 1, append(slices.Clone(base), nucleo.PermClientesDirectorio)...)
	if _, err := x.sop.CrearTicket.Caso.Ejecutar(ctx, soporte.EntradaCrearTicket{Asunto: "Sin lectura",
		ClienteExterno: &soporte.EntradaClienteExterno{RefClienteExterno: argos.RefClienteExterno{ServidorUID: uidSur, EmpresaID: 1, ClienteID: 877}}}); err == nil {
		t.Error("creó un ticket externo sin leer la ficha")
	}

	// Lo que dice Argos: cada error con qué hacer; en servidores, un motivo y 200.
	for codigo, c := range map[string]struct {
		status, iris   int
		error_, motivo string
	}{
		"actor_sin_vinculo":        {403, 409, "argos_sin_vinculo", argos.MotivoSinVinculo},
		"actor_inactivo":           {403, 403, "argos_usuario_inactivo", argos.MotivoUsuarioInactivo},
		"actor_sin_permiso":        {403, 403, "argos_sin_permiso", argos.MotivoSinPermisoArgos},
		"sin_alcance_directorio":   {403, 403, "directorio_sin_alcance", argos.MotivoSinAlcance},
		"iris_apagado":             {409, 409, "iris_apagado", argos.MotivoIrisApagado},
		"capacidad_no_disponible":  {422, 422, "directorio_no_disponible", argos.MotivoCapacidad},
		"error_interno":            {500, 502, "argos_no_disponible", argos.MotivoArgosNoResponde},
		"sin_permiso_del_conector": {403, 502, "argos_sin_permiso", argos.MotivoDirectorioRechazo},
	} {
		x.d.con(func() { x.d.codigo["servidores"], x.d.status["servidores"] = codigo, c.status })
		conPermiso.pedir("POST", "/api/v1/directorio/buscar", map[string]any{"q": "del"}).problema(t, c.iris, c.error_)
		conPermiso.pedir("POST", "/api/v1/tickets", ticketCon(uidSur)).problema(t, c.iris, c.error_)
		if r := conPermiso.pedir("GET", "/api/v1/directorio/servidores", nil); r.status != 200 || r.cuerpo["disponible"] != false || r.cuerpo["motivo"] != c.motivo || r.cuerpo["detalle"] == "" {
			t.Errorf("%s: %d %s", codigo, r.status, r.crudo)
		}
	}
	x.d.con(func() { delete(x.d.codigo, "servidores") })

	// La instalación: sin la marca, con otro contrato (de cualquiera de los dos lados) o sin conector, cerrado.
	for motivo, sqls := range map[string][]string{
		argos.MotivoCapacidad:   {"capacidad_directorio = NULL", "capacidad_directorio = false"},
		argos.MotivoContrato:    {"contrato_remoto = '0.19.0'", "contrato_informado = '0.18.0'", "contrato_informado = NULL"},
		argos.MotivoSinConector: {"estado = 'apagado'"},
	} {
		for _, sql := range sqls {
			if _, err := x.pool.Exec(context.Background(), "UPDATE integracion.conectores SET "+sql+" WHERE id = $1", x.con); err != nil {
				t.Fatal(err)
			}
			antes := llamadas()
			if r := conPermiso.pedir("GET", "/api/v1/yo", nil); r.status != 200 || r.cuerpo["directorio"] != nil {
				t.Errorf("%s: GET /yo: %d %s", sql, r.status, r.crudo)
			}
			if r := conPermiso.pedir("GET", "/api/v1/directorio/servidores", nil); r.cuerpo["motivo"] != motivo {
				t.Errorf("%s: %s", sql, r.crudo)
			}
			conPermiso.pedir("POST", "/api/v1/directorio/buscar", map[string]any{"q": "del"}).problema(t, 422, "directorio_no_disponible")
			conPermiso.pedir("POST", "/api/v1/tickets", ticketCon(uidSur)).problema(t, 422, "directorio_no_disponible")
			if llamadas() != antes {
				t.Errorf("%s: se llamó a Argos", sql)
			}
			if _, err := x.pool.Exec(context.Background(), `UPDATE integracion.conectores SET estado = 'activo', capacidad_directorio = true,
				contrato_remoto = '0.20.0', contrato_informado = '0.20.0' WHERE id = $1`, x.con); err != nil {
				t.Fatal(err)
			}
		}
	}
	// Una marca que no es booleana no rompe la lectura del estado y cuenta como apagada.
	x.argos.con(func() { x.argos.capacidades = map[string]any{"directorio_clientes": "si"} })
	x.informar()
	if n := x.contar("SELECT count(*) FROM integracion.conectores WHERE id = $1 AND capacidad_directorio IS NULL AND version_estado = 'ok'", x.con); n != 1 {
		t.Error("la marca inválida quedó guardada")
	}
}

// GET /yo dice si se muestra la entrada del Directorio: con el permiso, una persona con su sesión y la
// instalación que lo tiene. Sale de la base: nunca llama a Argos, ni siquiera si está caído.
func TestYoDiceSiHayDirectorio(t *testing.T) {
	x := nuevoDirectorio(t)
	admin, tecnico := x.usuario("admin"), x.usuario("tecnico")
	x.d.con(func() { x.d.codigo["servidores"], x.d.status["servidores"] = "error_interno", 500 })
	for nombre, c := range map[string]struct {
		quien  *clienteHTTP
		quiere bool
	}{"admin": {admin, true}, "técnico": {tecnico, false}} {
		if r := c.quien.pedir("GET", "/api/v1/yo", nil); r.status != 200 || (r.cuerpo["directorio"] == true) != c.quiere {
			t.Errorf("%s: %d %s", nombre, r.status, r.crudo)
		}
	}
	// Un token no es una persona con su sesión, aunque su usuario tenga el permiso.
	r := admin.pedir("POST", "/api/v1/tokens", map[string]any{"nombre": "dir " + pruebas.Unico(), "permisos": []string{"clientes.directorio", "tickets.ver"}})
	token, _ := r.cuerpo["valor"].(string)
	if token == "" {
		t.Fatalf("token: %d %s", r.status, r.crudo)
	}
	if r := x.anonimo().pedir("GET", "/api/v1/yo", nil, "Authorization", "Bearer "+token); r.status != 200 || r.cuerpo["directorio"] != nil {
		t.Errorf("token: %d %s", r.status, r.crudo)
	}
	x.d.con(func() {
		if x.d.lista != 0 || len(x.d.pedidos) != 0 {
			t.Errorf("GET /yo llamó al directorio de Argos: %d %v", x.d.lista, x.d.pedidos)
		}
	})
}

// La versión de fábrica de Iris y las dos siguientes: con la 0.20.0 sigue habiendo directorio; con la 0.19.0, no.
func TestContratoIrisEsLa0201(t *testing.T) {
	if argos.ContratoIris != "0.20.1" || !slices.Equal(argos.VersionesContrato[:3], []string{"0.20.1", "0.20.0", "0.19.0"}) {
		t.Fatalf("ContratoIris %s, versiones %v", argos.ContratoIris, argos.VersionesContrato[:3])
	}
}

// Una instalación conectada con una versión anterior de Iris (0.19.0) se actualiza sin volver a conectar:
// hasta que Iris informa la suya el directorio está apagado y Argos no recibe nada; la revisión de siempre
// la informa y lo enciende. El cambio de la marca queda en conector.actualizado y en la auditoría.
func TestDirectorioSeEnciendeAlActualizarIris(t *testing.T) {
	x := nuevoDirectorio(t)
	admin, ctx := x.usuario("admin"), t.Context()
	motivo := func(quiere any) {
		t.Helper()
		if r := admin.pedir("GET", "/api/v1/directorio/servidores", nil); r.status != 200 || r.cuerpo["motivo"] != quiere {
			t.Fatalf("esperaba %v: %d %s", quiere, r.status, r.crudo)
		}
	}
	avisos := func() int {
		t.Helper()
		return x.contar(`SELECT count(*) FROM integracion.outbox WHERE evento = 'conector.actualizado'
			AND (payload->>'conector_id')::bigint = $1 AND payload->'campos' ? 'capacidad_directorio'`, x.con)
	}
	if _, err := x.pool.Exec(ctx, `UPDATE integracion.conectores SET contrato_informado = '0.19.0' WHERE id = $1`, x.con); err != nil {
		t.Fatal(err)
	}
	motivo(argos.MotivoContrato)
	x.d.con(func() {
		if x.d.lista != 0 {
			t.Error("con la 0.19.0 informada se llamó al directorio")
		}
	})
	x.informar()
	motivo(nil)
	if n := x.contar("SELECT count(*) FROM integracion.conectores WHERE id = $1 AND contrato_informado = $2", x.con, argos.ContratoIris); n != 1 {
		t.Error("no quedó informada la versión de Iris")
	}

	// Argos lo apaga y lo vuelve a encender: cada cambio avisa una vez; sin cambio, ninguna.
	n := avisos()
	for _, encendido := range []bool{false, false, true} {
		x.argos.con(func() { x.argos.capacidades = map[string]any{"directorio_clientes": encendido} })
		x.informar()
	}
	motivo(nil)
	if m := avisos(); m != n+2 {
		t.Errorf("conector.actualizado con capacidad_directorio: %d, esperaba %d", m, n+2)
	}

	// Argos vuelve a una versión sin GET …/estado (404): la marca se borra y se avisa una sola vez.
	x.argos.con(func() { x.argos.version = "" })
	n = avisos()
	for range 2 {
		if r, err := x.mod.InformarContrato.Ejecutar(pruebas.ContextoSistema(x.pool), x.con); err != nil || r.Estado != argos.VersionRutaNoExiste {
			t.Fatalf("Argos sin GET …/estado: %+v %v", r, err)
		}
	}
	if m := x.contar("SELECT count(*) FROM integracion.conectores WHERE id = $1 AND capacidad_directorio IS NULL", x.con); m != 1 {
		t.Error("sin GET …/estado, capacidad_directorio debía quedar null")
	}
	if m := avisos(); m != n+1 {
		t.Errorf("sin GET …/estado, conector.actualizado con capacidad_directorio: %d, esperaba %d", m, n+1)
	}
	motivo(argos.MotivoContrato)
}

// Un Argos que solo habla la 0.19.0 sigue igual: Iris baja a esa y no llama al directorio, aunque la marca viniera.
func TestDirectorioApagadoConArgos0190(t *testing.T) {
	e := nuevoEntorno(t)
	e.argos.con(func() {
		e.argos.version, e.argos.capacidades = "1.49.0", map[string]any{"directorio_clientes": true}
		e.argos.rutaDirectorio = func(http.ResponseWriter, *http.Request) { t.Error("se llamó al directorio") }
	})
	_, id, _ := e.conectado()
	e.argos.con(func() { e.argos.contrato, e.argos.contratoMax, e.argos.noSoportaMayor = "0.19.0", "0.19.0", true })
	r, err := e.mod.InformarContrato.Ejecutar(pruebas.ContextoSistema(e.pool), id)
	if err != nil || r.ContratoInformado == nil || *r.ContratoInformado != "0.19.0" || r.Estado != argos.VersionOK {
		t.Fatalf("informar: %+v %v", r, err)
	}
	if r := e.usuario("admin").pedir("GET", "/api/v1/directorio/servidores", nil); r.status != 200 || r.cuerpo["motivo"] != argos.MotivoContrato {
		t.Fatalf("%d %s", r.status, r.crudo)
	}
}

// Con un Argos que habla la 0.20.0 (sin cliente_fuera_de_empresa), Iris baja a esa y el directorio sigue.
func TestDirectorioConArgos0200(t *testing.T) {
	x := nuevoDirectorio(t)
	x.argos.con(func() {
		x.argos.contrato, x.argos.contratoMax, x.argos.noSoportaMayor = "0.20.0", "0.20.0", true
		x.argos.rechazados = nil
	})
	x.informar()
	x.argos.con(func() {
		if !slices.Equal(x.argos.rechazados, []string{"0.20.1"}) {
			t.Errorf("rechazados: %v", x.argos.rechazados)
		}
	})
	if n := x.contar("SELECT count(*) FROM integracion.conectores WHERE id = $1 AND contrato_informado = '0.20.0' AND version_estado = 'ok'", x.con); n != 1 {
		t.Error("no quedó informada la 0.20.0")
	}
	sup := x.usuario("supervisor")
	if r := sup.pedir("GET", "/api/v1/directorio/servidores", nil); r.cuerpo["disponible"] != true {
		t.Fatalf("servidores: %s", r.crudo)
	}
	if r := sup.pedir("POST", "/api/v1/directorio/buscar", map[string]any{"q": "del"}); r.status != 200 || len(r.cuerpo["data"].([]any)) != 2 {
		t.Fatalf("buscar: %d %s", r.status, r.crudo)
	}
	x.crear(sup, uidSur)
}

// El cliente existe en su servidor, pero ya no en esa empresa (0.20.1): la copia y el contacto se quedan, y al
// leer o crear hay que buscarlo otra vez. Un 404 con ese código que no es problem+json (un proxy) no cuenta.
func TestDirectorioFueraDeEmpresa(t *testing.T) {
	x := nuevoDirectorio(t)
	sup := x.usuario("supervisor")
	id, _ := x.crear(sup, uidSur)
	x.envejecer(id)
	x.d.con(func() { x.d.codigo["clientes/leer"], x.d.status["clientes/leer"] = "cliente_fuera_de_empresa", 404 })
	r := x.refrescar(sup, id)
	if d, _ := r.cuerpo["detalle"].(string); r.cuerpo["resultado"] != "fuera_de_empresa" || !strings.Contains(d, "ya no está en esa empresa") {
		t.Fatalf("refrescar: %s", r.crudo)
	}
	tk := sup.pedir("GET", fmt.Sprintf("/api/v1/tickets/%d", id), nil).cuerpo
	e, c := tk["clienteExterno"].(map[string]any), tk["contacto"].(map[string]any)
	if e["anonimizado"] != false || e["nombre"] != x.d.nombres[uidSur] || c["nombre"] != x.d.nombres[uidSur] || c["telefono"] != x.d.telefonos[uidSur] {
		t.Fatalf("se perdió la copia: %v %v", e, c)
	}
	if n := x.contar("SELECT count(*) FROM integracion.outbox WHERE evento = 'ticket.cliente_externo_cambiado' AND payload->>'ticket_id' = $1", strconv.FormatInt(id, 10)); n != 0 {
		t.Errorf("eventos sin cambio: %d", n)
	}
	leer := sup.pedir("POST", "/api/v1/directorio/clientes/leer", ref(uidSur))
	leer.problema(t, 404, "cliente_externo_fuera_de_empresa")
	if !strings.Contains(string(leer.crudo), "búscalo otra vez") || strings.Contains(string(leer.crudo), textoSecreto) {
		t.Errorf("leer: %s", leer.crudo)
	}
	antes := x.contar("SELECT count(*) FROM soporte.tickets")
	sup.pedir("POST", "/api/v1/tickets", ticketCon(uidSur)).problema(t, 404, "cliente_externo_fuera_de_empresa")
	if n := x.contar("SELECT count(*) FROM soporte.tickets"); n != antes {
		t.Error("se creó el ticket")
	}

	// Abrir el ticket otra vez no vuelve a preguntar por 15 minutos; después sí.
	llamadas := 0
	x.d.con(func() {
		x.d.espera = func(ruta string) {
			if ruta == "clientes/leer" {
				llamadas++
			}
		}
	})
	abrir := func(quiere string, quiereLlamadas int) {
		t.Helper()
		llamadas = 0
		if r := x.refrescar(sup, id); r.cuerpo["resultado"] != quiere {
			t.Fatalf("esperaba %s: %s", quiere, r.crudo)
		}
		if llamadas != quiereLlamadas {
			t.Fatalf("%s: %d lecturas en Argos, esperaba %d", quiere, llamadas, quiereLlamadas)
		}
	}
	marca := func() int {
		return x.contar("SELECT count(*) FROM soporte.ticket_cliente_externo WHERE ticket_id = $1 AND fuera_de_empresa_en IS NOT NULL", id)
	}
	envejecerMarca := func() {
		t.Helper()
		if _, err := x.pool.Exec(t.Context(), `UPDATE soporte.ticket_cliente_externo SET fuera_de_empresa_en = fuera_de_empresa_en - interval '16 minutes' WHERE ticket_id = $1`, id); err != nil {
			t.Fatal(err)
		}
	}
	abrir("fuera_de_empresa", 0)
	envejecerMarca()
	abrir("fuera_de_empresa", 1)

	// El mismo código sin problem+json (un proxy) no cuenta: ni marca ni borra.
	envejecerMarca()
	x.d.con(func() { x.d.sinProblema = true })
	abrir("no_disponible", 1)
	abrir("no_disponible", 1)

	// Volvió a esa empresa: se actualiza y la marca se quita.
	x.d.con(func() { delete(x.d.codigo, "clientes/leer") })
	if marca() != 1 {
		t.Fatal("la marca vieja debía seguir hasta la próxima lectura buena")
	}
	abrir("actualizado", 1)
	if marca() != 0 {
		t.Error("la marca no se quitó al leer la ficha")
	}
}

func TestDirectorioRefrescar(t *testing.T) {
	x := nuevoDirectorio(t)
	sup, soporteSin := x.usuario("supervisor"), x.usuario("soporte")
	id, _ := x.crear(sup, uidSur)
	original := x.d.nombres[uidSur]
	leidas := func() int { return x.d.veces("clientes/leer") }
	ver := func(c *clienteHTTP) (nombre, contacto any, tk map[string]any) {
		t.Helper()
		r := c.pedir("GET", fmt.Sprintf("/api/v1/tickets/%d", id), nil)
		if r.status != 200 {
			t.Fatalf("ver: %d %s", r.status, r.crudo)
		}
		return r.cuerpo["clienteExterno"].(map[string]any)["nombre"], r.cuerpo["contacto"].(map[string]any)["nombre"], r.cuerpo
	}

	// Reciente: no se lee.
	n := leidas()
	if r := x.refrescar(sup, id); r.cuerpo["resultado"] != "vigente" || leidas() != n {
		t.Fatalf("vigente: %s", r.crudo)
	}
	// Vieja, pero quien mira no puede: ve la copia, sin error y sin gastar lecturas.
	x.envejecer(id)
	if r := x.refrescar(soporteSin, id); r.cuerpo["resultado"] != "sin_permiso" || leidas() != n {
		t.Fatalf("sin permiso: %s", r.crudo)
	}
	if nombre, _, _ := ver(soporteSin); nombre != original {
		t.Fatalf("la copia no se ve: %v", nombre)
	}
	// Errores que no son «ya no existe»: conservan la copia y lo dicen. Un 404 que no es el del contrato
	// (de un proxy, de otra ruta) tampoco borra.
	for codigo, status := range map[string]int{"servidor_no_disponible": 503, "error_interno": 500, "no_encontrado": 404, "limite_busquedas": 429} {
		x.d.con(func() { x.d.codigo["clientes/leer"], x.d.status["clientes/leer"] = codigo, status })
		r := x.refrescar(sup, id)
		if r.cuerpo["resultado"] != "no_disponible" || r.cuerpo["detalle"] == nil || strings.Contains(string(r.crudo), textoSecreto) {
			t.Errorf("%s: %s", codigo, r.crudo)
		}
		if codigo == "servidor_no_disponible" && !strings.Contains(string(r.crudo), "ya no es el que Iris conocía") {
			t.Errorf("uid cambiado: %s", r.crudo)
		}
		if nombre, contacto, _ := ver(sup); nombre != original || contacto != original {
			t.Errorf("%s borró la copia: %v %v", codigo, nombre, contacto)
		}
	}
	for codigo, status := range map[string]int{"fuera_de_alcance": 403, "actor_sin_vinculo": 403} {
		x.d.con(func() { x.d.codigo["clientes/leer"], x.d.status["clientes/leer"] = codigo, status })
		if r := x.refrescar(sup, id); r.cuerpo["resultado"] != "sin_permiso" || r.cuerpo["detalle"] == nil {
			t.Errorf("%s: %s", codigo, r.crudo)
		}
	}
	x.d.con(func() { delete(x.d.codigo, "clientes/leer") })

	// Cambió el nombre allá: se actualiza la copia y el contacto que se copió; se lee por su servidor_uid.
	nuevo := "Pedro Renombrado " + pruebas.Unico()
	x.d.con(func() { x.d.nombres[uidSur] = nuevo })
	r := x.refrescar(sup, id)
	nombre, contacto, _ := ver(sup)
	if r.cuerpo["resultado"] != "actualizado" || nombre != nuevo || contacto != nuevo {
		t.Fatalf("actualizado: %s", r.crudo)
	}
	x.d.con(func() {
		if p := x.d.pedidos[len(x.d.pedidos)-1]; p["servidor_uid"] != uidSur || p["servidor_id"] != nil {
			t.Errorf("la lectura no fue por servidor_uid: %v", p)
		}
	})
	if con := x.enTodaLaBase(nuevo, "soporte.tickets", "soporte.ticket_cliente_externo"); len(con) > 0 {
		t.Errorf("el nombre nuevo quedó en %v", con)
	}
	if n := x.contar("SELECT count(*) FROM integracion.outbox WHERE evento = 'ticket.cliente_externo_cambiado' AND payload->>'ticket_id' = $1 AND payload->>'cambio' = 'actualizado'", strconv.FormatInt(id, 10)); n != 1 {
		t.Errorf("eventos: %d", n)
	}
	// Un ticket sin cliente externo.
	local := sup.pedir("POST", "/api/v1/tickets", map[string]any{"asunto": "Del cliente local", "clienteId": 877})
	sup.pedir("POST", fmt.Sprintf("/api/v1/tickets/%v/refrescar-cliente-externo", local.cuerpo["id"]), nil).problema(t, 422, "ticket_sin_cliente_externo")
}

func TestDirectorioAnonimizar(t *testing.T) {
	x := nuevoDirectorio(t)
	sup := x.usuario("supervisor")
	sur, _ := x.crear(sup, uidSur)
	sur2, _ := x.crear(sup, uidSur)
	norte, _ := x.crear(sup, uidNorte)
	nombre := x.d.nombres[uidSur]
	// En el segundo, una persona cambió el teléfono a mano: ese se conserva.
	if _, err := x.pool.Exec(context.Background(), "UPDATE soporte.tickets SET contacto_telefono = '5555 1234' WHERE id = $1", sur2); err != nil {
		t.Fatal(err)
	}
	x.envejecer(sur)
	x.d.con(func() { delete(x.d.nombres, uidSur) }) // Sur responde 404 cliente_no_encontrado
	r := x.refrescar(sup, sur)
	tk := r.cuerpo["ticket"].(map[string]any)
	c, e := tk["contacto"].(map[string]any), tk["clienteExterno"].(map[string]any)
	if r.cuerpo["resultado"] != "anonimizado" || c["nombre"] != nil || c["telefono"] != nil || c["correo"] != nil || e["nombre"] != nil ||
		e["telefono"] != nil || e["codigo"] != nil || e["anonimizado"] != true || e["clienteId"] != float64(877) {
		t.Fatalf("anonimizar: %s", r.crudo)
	}
	// El otro ticket de la misma ficha también; el de Norte (mismo número) no se toca.
	otro := sup.pedir("GET", fmt.Sprintf("/api/v1/tickets/%d", sur2), nil).cuerpo
	if c := otro["contacto"].(map[string]any); c["nombre"] != nil || c["telefono"] != "5555 1234" || otro["clienteExterno"].(map[string]any)["anonimizado"] != true {
		t.Errorf("segundo ticket: %v", otro)
	}
	deNorte := sup.pedir("GET", fmt.Sprintf("/api/v1/tickets/%d", norte), nil).cuerpo
	if c := deNorte["contacto"].(map[string]any); c["nombre"] != x.d.nombres[uidNorte] || deNorte["clienteExterno"].(map[string]any)["anonimizado"] != false {
		t.Errorf("se borró el de otro servidor: %v", deNorte)
	}
	if con := x.enTodaLaBase(nombre); len(con) > 0 {
		t.Errorf("el nombre sigue en %v", con)
	}
	// El historial lo sigue encontrando y no se vuelve a leer.
	n := x.d.veces("clientes/leer")
	if r := x.refrescar(sup, sur); r.cuerpo["resultado"] != "anonimizado" || x.d.veces("clientes/leer") != n {
		t.Errorf("segunda vez: %s", r.crudo)
	}
	if h := sup.pedir("GET", "/api/v1/tickets?servidorUid="+uidSur+"&clienteExternoEmpresaId=1&clienteExternoId=877", nil); !strings.Contains(string(h.crudo), fmt.Sprintf(`"id":%d,`, sur)) {
		t.Errorf("historial: %s", h.crudo)
	}
}

// Una empresa de prueba nunca lee clientes reales de otros servidores, y sí los de prueba.
func TestDirectorioEmpresaDePrueba(t *testing.T) {
	x := nuevoDirectorio(t)
	sup := x.usuario("supervisor")
	if _, err := x.pool.Exec(context.Background(), "UPDATE nucleo.empresas SET demo = true, demo_origen = 'admin' WHERE id = 1"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := x.pool.Exec(context.Background(), "UPDATE nucleo.empresas SET demo = false, demo_origen = NULL WHERE id = 1"); err != nil {
			t.Error(err)
		}
	})
	r := sup.pedir("POST", "/api/v1/directorio/buscar", map[string]any{"q": "del"})
	if r.status != 200 || len(r.cuerpo["data"].([]any)) != 0 || r.cuerpo["servidores"].([]any)[0].(map[string]any)["resultados"] != float64(0) {
		t.Fatalf("la empresa de prueba ve clientes reales: %s", r.crudo)
	}
	sup.pedir("POST", "/api/v1/directorio/clientes/leer", ref(uidSur)).problema(t, 422, "empresa_de_prueba")
	sup.pedir("POST", "/api/v1/tickets", ticketCon(uidSur)).problema(t, 422, "empresa_de_prueba")
	x.d.con(func() {
		x.d.ajuste["clientes/leer"] = func(o map[string]any) { o["empresa"].(map[string]any)["es_demo"] = true }
	})
	if r := sup.pedir("POST", "/api/v1/directorio/clientes/leer", ref(uidSur)); r.status != 200 {
		t.Errorf("de prueba a prueba: %d %s", r.status, r.crudo)
	}
}

// La misma Idempotency-Key no crea dos tickets ni vuelve a leer la ficha.
func TestDirectorioCrearRepetido(t *testing.T) {
	x := nuevoDirectorio(t)
	x.usuario("supervisor")
	usuario := int64(x.contar("SELECT max(id) FROM nucleo.usuarios"))
	ctx := pruebas.ContextoUsuarioEnEmpresa(x.pool, usuario, 1, nucleo.PermTicketsVer, nucleo.PermTicketsCrear, nucleo.PermClientesDirectorio)
	in := soporte.EntradaCrearTicket{Asunto: "Repetido", ClaveIdempotencia: "rep-" + pruebas.Unico(),
		ClienteExterno: &soporte.EntradaClienteExterno{RefClienteExterno: argos.RefClienteExterno{ServidorUID: strings.ToUpper(uidSur), EmpresaID: 1, ClienteID: 877}}}
	a, err := x.sop.CrearTicket.Ejecutar(ctx, in)
	if err != nil {
		t.Fatal(err)
	}
	x.d.con(func() { x.d.codigo["clientes/leer"], x.d.status["clientes/leer"] = "servidor_no_disponible", 503 })
	b, err := x.sop.CrearTicket.Ejecutar(ctx, in)
	if err != nil || b.ID != a.ID || b.ClienteExterno == nil {
		t.Fatalf("repetido: %v %+v", err, b)
	}
}

// El plazo de Iris es de 4 s para toda la operación, sin reintentos.
func TestDirectorioPlazo(t *testing.T) {
	if testing.Short() {
		t.Skip("lenta")
	}
	x := nuevoDirectorio(t)
	sup := x.usuario("supervisor")
	n := 0
	x.argos.con(func() {
		x.argos.rutaDirectorio = func(w http.ResponseWriter, r *http.Request) {
			n++
			_, _ = io.Copy(io.Discard, r.Body)
			select {
			case <-r.Context().Done():
			case <-time.After(8 * time.Second):
			}
		}
	})
	inicio := time.Now()
	sup.pedir("POST", "/api/v1/directorio/buscar", map[string]any{"q": "del"}).problema(t, 502, "argos_no_disponible")
	if d := time.Since(inicio); d > 5*time.Second || n != 1 {
		t.Errorf("tardó %s con %d intentos", d, n)
	}
}

// Solo admin y supervisor lo traen de fábrica; está en el catálogo para los roles propios, y ninguna
// variante de demo ni el asistente de IA lo tienen.
func TestDirectorioPermisoDeFabrica(t *testing.T) {
	x := nuevoEntorno(t)
	con := []string{}
	for _, r := range append(slices.Clone(nucleo.RolesBase), nucleo.RolesDemo()...) {
		if slices.Contains(r.PermisosDeRol(), nucleo.PermClientesDirectorio) {
			con = append(con, r.Codigo)
		}
	}
	slices.Sort(con)
	if !slices.Equal(con, []string{"admin", "supervisor"}) {
		t.Errorf("roles de fábrica con clientes.directorio: %v", con)
	}
	if err := identidad.SincronizarCatalogo(context.Background(), x.pool); err != nil {
		t.Fatal(err)
	}
	if s := x.consultarTexto(`SELECT string_agg(r.codigo, ',' ORDER BY r.codigo) FROM nucleo.roles r JOIN nucleo.roles_permisos p ON p.rol_id = r.id
		WHERE p.permiso = 'clientes.directorio' AND r.codigo NOT LIKE 'dir\_%'`); s != "admin,supervisor" {
		t.Errorf("en la base: %s", s)
	}
	if !nucleo.EsPermiso("clientes.directorio") || nucleo.PermitidoEnDemo(nucleo.PermClientesDirectorio) ||
		slices.Contains(nucleo.PermisosAsistenteIA(), nucleo.PermClientesDirectorio) {
		t.Error("catálogo, demo o asistente")
	}
}

// En F2 un ticket externo no lleva órdenes, por ningún camino, y lo que alguien escribió al intentarlo (la
// dirección de la ficha leída) no queda en ninguna tabla.
func TestDirectorioSinOrdenes(t *testing.T) {
	x := nuevoDirectorio(t)
	admin := x.usuario("admin")
	id, _ := x.crear(admin, uidSur)
	ficha := admin.pedir("POST", "/api/v1/directorio/clientes/leer", ref(uidSur))
	direccion, _ := ficha.cuerpo["direccion"].(string)
	if direccion != calleSecreta {
		t.Fatalf("leer: %s", ficha.crudo)
	}
	nota := "Preguntar por " + x.d.nombres[uidSur]
	contacto := map[string]any{"nombre": x.d.nombres[uidSur], "telefono": "+502 5512-0002"}
	clave := func() []string { return []string{"Idempotency-Key", "ord-" + pruebas.Unico()} }
	for _, tipo := range []string{"visita", "mantenimiento", "instalacion", "retiro", "cambio_equipo"} {
		admin.pedir("POST", "/api/v1/ordenes", map[string]any{"tipo": tipo, "ticketId": id, "direccion": direccion, "lat": 14.301234, "lon": -90.785678,
			"descripcion": nota, "contacto": contacto}, clave()...).problema(t, 422, "ticket_solo_atencion")
	}
	deTicket := fmt.Sprintf("/api/v1/tickets/%d/crear-orden", id)
	tecnico := x.contar("SELECT max(id) FROM nucleo.usuarios")
	admin.pedir("POST", deTicket, map[string]any{"direccion": direccion, "descripcion": nota, "tecnicoId": tecnico}, clave()...).problema(t, 422, "ticket_solo_atencion")
	// También si la petición falla antes por otra cosa.
	admin.pedir("POST", deTicket, map[string]any{"direccion": direccion, "descripcion": nota}, clave()...).problema(t, 422, "validacion")
	admin.pedir("POST", "/api/v1/ordenes", map[string]any{"tipo": "visita", "plantillaId": 999999, "ticketId": id, "direccion": direccion,
		"descripcion": nota, "contacto": contacto}, clave()...).problema(t, 422, "validacion")

	if n := x.contar("SELECT count(*) FROM campo.ordenes WHERE ticket_id = $1", id); n != 0 {
		t.Errorf("órdenes del ticket externo: %d", n)
	}
	for _, texto := range []string{direccion, "14.301234", "Preguntar por"} {
		if con := x.enTodaLaBase(texto); len(con) > 0 {
			t.Errorf("%q quedó en %v", texto, con)
		}
	}
	if con := x.enTodaLaBase(x.d.nombres[uidSur], "soporte.tickets", "soporte.ticket_cliente_externo"); len(con) > 0 {
		t.Errorf("el nombre quedó en %v", con)
	}

	// Un ticket sin cliente, con su orden, no se junta con el externo (en ninguna dirección).
	suelto := admin.pedir("POST", "/api/v1/tickets", map[string]any{"asunto": "Sin cliente todavía"})
	idSuelto := int64(suelto.cuerpo["id"].(float64))
	if o := admin.pedir("POST", "/api/v1/ordenes", map[string]any{"tipo": "visita", "ticketId": idSuelto, "direccion": "Zona 1"}); o.status != 201 {
		t.Fatalf("orden del ticket sin cliente: %d %s", o.status, o.crudo)
	}
	// Tampoco el externo en uno normal sin órdenes: aceptaría después la visita que aquí se rechaza.
	limpio := int64(admin.pedir("POST", "/api/v1/tickets", map[string]any{"asunto": "Sin cliente ni órdenes"}).cuerpo["id"].(float64))
	for _, par := range [][2]int64{{idSuelto, id}, {id, idSuelto}, {id, limpio}} {
		admin.pedir("POST", fmt.Sprintf("/api/v1/tickets/%d/fusionar", par[0]), map[string]any{"version": x.version(par[0]), "destinoId": par[1]}).problema(t, 422, "fusion_invalida")
	}
	// Al revés sí: el normal queda cerrado, no se reabre y no acepta órdenes.
	if r := admin.pedir("POST", fmt.Sprintf("/api/v1/tickets/%d/fusionar", limpio), map[string]any{"version": x.version(limpio), "destinoId": id}); r.status != 200 {
		t.Fatalf("normal sin cliente en el externo: %d %s", r.status, r.crudo)
	}
	admin.pedir("POST", fmt.Sprintf("/api/v1/tickets/%d/reabrir", limpio), map[string]any{"version": x.version(limpio), "motivo": "Volvió"}).problema(t, 422, "transicion_invalida")
	admin.pedir("POST", "/api/v1/ordenes", map[string]any{"tipo": "visita", "ticketId": limpio, "direccion": "Zona 1"}).problema(t, 422, "ticket_cerrado")
	admin.pedir("POST", fmt.Sprintf("/api/v1/tickets/%d/crear-orden", limpio), map[string]any{"direccion": "Zona 1", "tecnicoId": tecnico}).problema(t, 422, "ticket_cerrado")
}

// Argos y Horus, con su token, no reciben los datos personales de un cliente que no es del Argos conectado.
func TestDirectorioIntegracionesSinDatos(t *testing.T) {
	x := nuevoDirectorio(t)
	sup := x.usuario("supervisor")
	id, _ := x.crear(sup, uidSur)
	ruta := fmt.Sprintf("/api/v1/tickets/%d", id)
	for _, rol := range []string{"integracion_argos", "integracion_horus"} {
		sis := pruebas.ContextoSistema(x.pool)
		u, err := x.ident.CrearUsuario.Ejecutar(sis, identidad.EntradaCrearUsuario{Nombre: rol, Correo: pruebas.Correo(rol), Tipo: "integracion", Roles: []identidad.AsignacionRol{{Rol: rol}}})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := x.ident.AsignarEmpresaUsuario.Ejecutar(sis, identidad.EntradaEmpresaUsuario{UsuarioID: u.ID, EmpresaID: 1}); err != nil {
			t.Fatal(err)
		}
		tk, err := x.ident.CrearToken.Ejecutar(sis, identidad.EntradaCrearToken{UsuarioID: u.ID, Nombre: rol})
		if err != nil {
			t.Fatal(err)
		}
		r := x.anonimo().pedir("GET", ruta, nil, "Authorization", "Bearer "+tk.Valor)
		c, _ := r.cuerpo["contacto"].(map[string]any)
		if r.status != 200 || r.cuerpo["soloAtencion"] != true || c == nil || c["nombre"] != nil || c["telefono"] != nil || c["correo"] != nil ||
			r.cuerpo["clienteExterno"] != nil || strings.Contains(string(r.crudo), x.d.nombres[uidSur]) {
			t.Errorf("%s ve al cliente externo: %d %s", rol, r.status, r.crudo)
		}
		// Los otros caminos que devuelven tickets, con todos los permisos dados a propósito.
		ctx := pruebas.ContextoUsuarioEnEmpresa(x.pool, u.ID, 1, nucleo.PermTicketsVer, nucleo.PermTicketsListarTodos, nucleo.PermTicketsNotaInterna, nucleo.PermTicketsResponder)
		ctx = contexto.ConActor(ctx, contexto.Actor{Tipo: contexto.ActorIntegracion, ID: u.ID, TokenID: 1, Nombre: rol}, contexto.PermisosDe(ctx))
		if _, err := x.pool.Exec(context.Background(), "UPDATE soporte.tickets SET riesgo_resolucion = now() - interval '9 years', vence_resolucion = now() - interval '9 years' WHERE id = $1", id); err != nil {
			t.Fatal(err)
		}
		lista, e1 := x.sop.ListarTickets.Ejecutar(ctx, soporte.EntradaListarTickets{})
		resumen, e2 := x.sop.ResumirTickets.Ejecutar(ctx, soporte.EntradaResumirTickets{})
		accion, e3 := x.sop.AgregarNotaInterna.Ejecutar(ctx, soporte.EntradaNotaInterna{ID: id, Cuerpo: "x"})
		otra, e4 := x.sop.ResponderTicket.Ejecutar(ctx, soporte.EntradaResponderTicket{ID: id, Cuerpo: "x"})
		for i, v := range []any{lista, resumen, accion, otra} {
			if err := []error{e1, e2, e3, e4}[i]; err != nil {
				t.Fatal(err)
			}
			b, _ := json.Marshal(v)
			if !strings.Contains(string(b), fmt.Sprintf(`"id":%d,`, id)) || strings.Contains(string(b), x.d.nombres[uidSur]) || strings.Contains(string(b), "5512-0002") {
				t.Errorf("%s, camino %d: %s", rol, i+1, b)
			}
		}
	}
	// Una persona sí los ve.
	if r := sup.pedir("GET", ruta, nil); !strings.Contains(string(r.crudo), x.d.nombres[uidSur]) {
		t.Errorf("la persona no lo ve: %s", r.crudo)
	}
}

// El contacto escrito a mano y las respuestas guardadas por Idempotency-Key tampoco dejan datos: solo están
// en el ticket y su copia. Repetir la clave no crea otro ticket.
func TestDirectorioContactoEIdempotencia(t *testing.T) {
	x := nuevoDirectorio(t)
	sup, sin := x.usuario("supervisor"), x.usuario("lectura")
	mano := "Hermana Escrita " + pruebas.Unico()
	cuerpo := ticketCon(uidSur)
	cuerpo["contacto"] = map[string]any{"nombre": mano, "telefono": "4444 7777", "correo": "hermana.escrita@example.com"}
	k := "ext-" + pruebas.Unico()
	a := sup.pedir("POST", "/api/v1/tickets", cuerpo, "Idempotency-Key", k)
	if a.status != 201 || a.cuerpo["contacto"].(map[string]any)["nombre"] != mano || a.cuerpo["clienteExterno"] == nil {
		t.Fatalf("crear: %d %s", a.status, a.crudo)
	}
	b := sup.pedir("POST", "/api/v1/tickets", cuerpo, "Idempotency-Key", k)
	if b.status != 201 || b.cuerpo["id"] != a.cuerpo["id"] || b.h.Get("Idempotent-Replayed") != "true" {
		t.Fatalf("repetir: %d %s", b.status, b.crudo)
	}
	if n := x.contar("SELECT count(*) FROM soporte.tickets WHERE asunto = $1", cuerpo["asunto"]); n != 1 {
		t.Errorf("tickets con la misma clave: %d", n)
	}
	otro := ticketCon(uidNorte)
	sup.pedir("POST", "/api/v1/tickets", otro, "Idempotency-Key", k).problema(t, 422, "idempotencia_reutilizada")
	id := int64(a.cuerpo["id"].(float64))
	if r := sup.pedir("POST", fmt.Sprintf("/api/v1/tickets/%d/responder", id), map[string]any{"cuerpo": "Hola"}, "Idempotency-Key", "resp-"+pruebas.Unico()); r.status != 200 ||
		!strings.Contains(string(r.crudo), mano) {
		t.Fatalf("responder: %d %s", r.status, r.crudo)
	}
	x.envejecer(id)
	sup.pedir("POST", fmt.Sprintf("/api/v1/tickets/%d/refrescar-cliente-externo", id), nil, "Idempotency-Key", "ref-"+pruebas.Unico())
	// Rechazos (sin permiso, excluyente): el contacto tampoco queda en la fila de error.
	if r := sin.pedir("POST", "/api/v1/tickets", cuerpo); r.status != 403 {
		t.Fatalf("sin permiso: %d", r.status)
	}
	cuerpo["clienteId"] = 877
	sup.pedir("POST", "/api/v1/tickets", cuerpo).problema(t, 422, "validacion")
	for _, dato := range []string{mano, "4444 7777", "hermana.escrita@example.com", x.d.nombres[uidSur], "+502 5512-0002"} {
		if con := x.enTodaLaBase(dato, "soporte.tickets", "soporte.ticket_cliente_externo"); len(con) > 0 {
			t.Errorf("%q quedó en %v", dato, con)
		}
	}
}

// Un nivel menor conserva lo que no trae: el servicio elegido, y el teléfono y el correo si no vinieron.
func TestDirectorioRefrescarConNivelMenor(t *testing.T) {
	x := nuevoDirectorio(t)
	sup := x.usuario("supervisor")
	c := ticketCon(uidSur)
	r := ref(uidSur)
	r["servicioId"] = 1203
	c["clienteExterno"] = r
	id := int64(sup.pedir("POST", "/api/v1/tickets", c).cuerpo["id"].(float64))
	leer := func() (map[string]any, map[string]any) {
		t.Helper()
		x.envejecer(id)
		r := x.refrescar(sup, id)
		if r.cuerpo["resultado"] != "actualizado" {
			t.Fatalf("refrescar: %s", r.crudo)
		}
		tk := r.cuerpo["ticket"].(map[string]any)
		return tk["clienteExterno"].(map[string]any), tk["contacto"].(map[string]any)
	}
	x.d.con(func() {
		x.d.nivelMaximo = "basica"
		x.d.ajuste["clientes/leer"] = func(o map[string]any) {
			for _, k := range []string{"telefono", "movil", "email"} {
				delete(o["cliente"].(map[string]any), k)
			}
		}
	})
	e, contacto := leer()
	s := e["servicio"].(map[string]any)
	if s["codigo"] != "S-1203" || s["plan"] != "Hogar 20" || s["estado"] != "suspendido" {
		t.Errorf("servicio: %v", s)
	}
	if e["telefono"] != "+502 5512-0002" || e["correo"] == nil || contacto["telefono"] != "+502 5512-0002" || contacto["correo"] == nil {
		t.Errorf("teléfono y correo: %v %v", e, contacto)
	}
	// En null sí dice que ya no tiene.
	x.d.con(func() {
		x.d.ajuste["clientes/leer"] = func(o map[string]any) {
			c := o["cliente"].(map[string]any)
			c["telefono"], c["movil"], c["email"] = nil, nil, nil
		}
	})
	if e, contacto = leer(); e["telefono"] != nil || e["correo"] != nil || contacto["telefono"] != nil {
		t.Errorf("en null: %v %v", e, contacto)
	}
}

// Al anonimizar se borran también las direcciones de los correos del ticket, sin tocar el historial de
// envíos; la auditoría dice los tickets de la empresa de quien refrescó y el total.
func TestDirectorioAnonimizarCorreosYAuditoria(t *testing.T) {
	x := nuevoDirectorio(t)
	sup := x.usuario("supervisor")
	bg := context.Background()
	id, tk := x.crear(sup, uidSur)
	aMano, _ := x.crear(sup, uidSur)
	ajeno, _ := x.crear(sup, uidSur)
	suyo := tk["contacto"].(map[string]any)["correo"].(string)
	uno := func(sql string, args ...any) int64 {
		t.Helper()
		var n int64
		if err := x.pool.QueryRow(bg, sql, args...).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	const viejo, otra = "direccion.anterior@example.com", "vecina.a.mano@example.com"
	if _, err := x.pool.Exec(bg, "UPDATE soporte.tickets SET contacto_correo = $2 WHERE id = $1", aMano, otra); err != nil {
		t.Fatal(err)
	}
	// Otra empresa de Iris con un ticket de la misma ficha.
	if _, err := x.pool.Exec(bg, "INSERT INTO nucleo.empresas (id, nombre) VALUES (2, 'Otra')"); err != nil {
		t.Fatal(err)
	}
	if _, err := x.pool.Exec(bg, "UPDATE soporte.tickets SET empresa_id = 2 WHERE id = $1", ajeno); err != nil {
		t.Fatal(err)
	}
	buzon := uno(`INSERT INTO soporte.buzones (nombre, correo, imap_host, imap_puerto, imap_tls, imap_usuario)
		VALUES ('B', $1, 'x', 993, 'tls', 'u') RETURNING id`, pruebas.Correo("buzon"))
	saliente := func(ticket int64, a, estado, fallo string) int64 {
		m := uno("INSERT INTO soporte.ticket_mensajes (ticket_id, publico, autor_tipo, autor_nombre, canal, cuerpo) VALUES ($1, true, 'usuario', 'Ana', 'panel', 'Hola') RETURNING id", ticket)
		return uno(`INSERT INTO soporte.correos_salientes (buzon_id, ticket_id, mensaje_id, message_id, destinatario, asunto, estado, ultimo_error)
			VALUES ($1, $2, $3, $4, $5, 'Caso', $6, nullif($7, '')) RETURNING id`, buzon, ticket, m, pruebas.Unico(), a, estado, fallo)
	}
	enviado, pendiente := saliente(id, viejo, "enviado", ""), saliente(id, suyo, "pendiente", "550 <"+suyo+"> no existe")
	conservado := saliente(aMano, otra, "enviado", "")
	msj := uno("INSERT INTO soporte.ticket_mensajes (ticket_id, publico, autor_tipo, autor_nombre, canal, cuerpo) VALUES ($1, true, 'cliente', 'Pedro Firmante', 'correo', 'Gracias') RETURNING id", id)
	uno(`INSERT INTO soporte.correos_entrantes (buzon_id, message_id, uid_validity, uid, remitente, remitente_nombre, estado, resultado, ticket_id, mensaje_id)
		VALUES ($1, $2, 1, 1, $3, 'Pedro Firmante', 'procesado', 'respuesta', $4, $5) RETURNING id`, buzon, pruebas.Unico(), viejo, id, msj)

	// Llamadas del ticket: las que salieron desde él y las de su número pierden el número; la de otra persona, no.
	centralita := uno(`INSERT INTO mensajeria.centralitas (empresa_id, nombre, host, usuario) VALUES ($1, 'PBX', 'pbx', 'iris')
		ON CONFLICT ((coalesce(empresa_id, 0))) DO UPDATE SET nombre = 'PBX' RETURNING id`, 987654)
	llamada := func(ticket int64, numero string, desde bool) {
		if _, err := x.pool.Exec(bg, `INSERT INTO mensajeria.llamadas (id, empresa_id, origen, centralita_id, id_externo, direccion, numero, coincidencias, estado, extension,
			sono_en, suena_hasta, terminada_en, ticket_id, puente, de_ticket_externo) VALUES (gen_random_uuid(), 1, 'centralita', $1, gen_random_uuid()::text, 'saliente', $2, 0, 'terminada', '201',
			now(), now(), now(), $3, true, $4)`, centralita, numero, ticket, desde); err != nil {
			t.Fatal(err)
		}
	}
	var suNumero string
	if err := x.pool.QueryRow(bg, "SELECT '+502' || right(regexp_replace(telefono, '[^0-9]', '', 'g'), 8) FROM soporte.ticket_cliente_externo WHERE ticket_id = $1", id).Scan(&suNumero); err != nil {
		t.Fatal(err)
	}
	const administrador, vecina = "+50255550001", "+50255550002"
	if _, err := x.pool.Exec(bg, "UPDATE soporte.tickets SET contacto_telefono = '5555-0002' WHERE id = $1", aMano); err != nil {
		t.Fatal(err)
	}
	llamada(id, suNumero, false)
	llamada(id, "+50255550003", true) // un número anterior de la copia
	llamada(id, administrador, false)
	llamada(aMano, vecina, true)

	x.envejecer(id)
	// La base de pruebas guarda tickets de la misma ficha de otras pruebas: también cuentan.
	const vivos = "SELECT count(*) FROM soporte.ticket_cliente_externo e JOIN soporte.tickets t ON t.id = e.ticket_id WHERE e.servidor_uid = $1 AND e.anonimizado_en IS NULL"
	total, propios := x.contar(vivos, uidSur), x.contar(vivos+" AND t.empresa_id = 1", uidSur)
	x.d.con(func() { delete(x.d.nombres, uidSur) })
	if r := x.refrescar(sup, id); r.cuerpo["resultado"] != "anonimizado" {
		t.Fatalf("anonimizar: %s", r.crudo)
	}
	for _, dato := range []string{suyo, viejo, "Pedro Firmante"} {
		if con := x.enTodaLaBase(dato); len(con) > 0 {
			t.Errorf("%q sigue en %v", dato, con)
		}
	}
	if n := x.contar("SELECT count(*) FROM soporte.correos_salientes WHERE (id = $1 AND estado = 'enviado' AND destinatario = '') OR (id = $2 AND destinatario = '' AND ultimo_error IS NULL) OR (id = $3 AND destinatario = $4)",
		enviado, pendiente, conservado, otra); n != 3 {
		t.Errorf("historial de envíos: %d", n)
	}
	if n := x.contar("SELECT count(*) FROM mensajeria.llamadas WHERE ticket_id = $1 AND numero = ''", id); n != 2 {
		t.Errorf("llamadas sin número: %d de 2", n)
	}
	if n := x.contar("SELECT count(*) FROM mensajeria.llamadas WHERE (ticket_id = $1 AND numero = $2) OR (ticket_id = $3 AND numero = $4)", id, administrador, aMano, vecina); n != 2 {
		t.Errorf("números de otras personas: %d de 2", n)
	}
	// El pendiente ya no sale (sin tocar el buzón, que ni siquiera tiene SMTP).
	if err := x.sop.EnviarCorreo(pruebas.ContextoSistema(x.pool), pendiente); err != nil {
		t.Errorf("enviar un correo sin destinatario: %v", err)
	}
	if n := x.contar(`SELECT count(*) FROM auditoria.acciones WHERE id > $1 AND accion = 'tickets.refrescar_cliente_externo' AND resultado = 'ok'
		AND entrada->'auditoria'->'anonimizados' @> to_jsonb(ARRAY[$2::bigint, $3::bigint])
		AND NOT entrada->'auditoria'->'anonimizados' @> to_jsonb($4::bigint) AND jsonb_array_length(entrada->'auditoria'->'anonimizados') = $5
		AND (entrada->'auditoria'->>'total')::int = $6`, x.base, id, aMano, ajeno, propios, total); n != 1 {
		t.Errorf("auditoría: %s", x.consultarTexto("SELECT coalesce(string_agg(entrada::text, ' '), '') FROM auditoria.acciones WHERE id > $1 AND accion = 'tickets.refrescar_cliente_externo'", x.base))
	}
	if n := x.contar("SELECT count(*) FROM soporte.ticket_cliente_externo WHERE ticket_id = $1 AND anonimizado_en IS NOT NULL", ajeno); n != 1 {
		t.Error("el ticket de la otra empresa no se anonimizó")
	}
}

// Refrescar y anonimizar a la vez: lo leído antes de saber que ya no existe no revive los datos, y un «ya no
// existe» más viejo que la última lectura no los borra.
func TestDirectorioRefrescarContraAnonimizar(t *testing.T) {
	x := nuevoDirectorio(t)
	sup := x.usuario("supervisor")
	nombre := x.d.nombres[uidSur]
	existe := func(si bool) {
		x.d.con(func() {
			if si {
				x.d.nombres[uidSur] = nombre
			} else {
				delete(x.d.nombres, uidSur)
			}
		})
	}
	// carrera: la primera lectura contesta (existe o no) y queda retenida; la segunda corre entera con lo
	// contrario; después se suelta la primera. Devuelve el resultado de las dos.
	carrera := func(id int64, primeraExiste bool) (primera, segunda respuesta) {
		t.Helper()
		x.envejecer(id)
		existe(primeraExiste)
		retenida, soltar := make(chan struct{}), make(chan struct{})
		var una atomic.Bool
		x.d.con(func() {
			x.d.espera = func(ruta string) {
				if ruta == "clientes/leer" && una.CompareAndSwap(false, true) {
					close(retenida)
					<-soltar
				}
			}
		})
		listo := make(chan respuesta, 1)
		go func() {
			listo <- sup.pedir("POST", fmt.Sprintf("/api/v1/tickets/%d/refrescar-cliente-externo", id), nil)
		}()
		<-retenida
		existe(!primeraExiste)
		segunda = x.refrescar(sup, id)
		close(soltar)
		primera = <-listo
		x.d.con(func() { x.d.espera = nil })
		return primera, segunda
	}
	id, _ := x.crear(sup, uidSur)
	p, s := carrera(id, true)
	if s.cuerpo["resultado"] != "anonimizado" || p.cuerpo["resultado"] != "anonimizado" || strings.Contains(string(p.crudo), nombre) {
		t.Errorf("la lectura vieja revivió los datos: %s", p.crudo)
	}
	if con := x.enTodaLaBase(nombre); len(con) > 0 {
		t.Errorf("el nombre volvió a %v", con)
	}
	existe(true)
	id, _ = x.crear(sup, uidSur)
	p, s = carrera(id, false)
	if s.cuerpo["resultado"] != "actualizado" || p.cuerpo["resultado"] != "actualizado" || !strings.Contains(string(p.crudo), nombre) {
		t.Errorf("un «ya no existe» viejo borró lo que se leyó después: %s", p.crudo)
	}

	// Sin orden: muchos a la vez sobre varios tickets de la misma ficha, sin interbloqueos.
	ids := []int64{id}
	for range 3 {
		existe(true)
		n, _ := x.crear(sup, uidSur)
		ids = append(ids, n)
	}
	for _, n := range ids {
		x.envejecer(n)
	}
	var wg sync.WaitGroup
	for i := range 24 {
		wg.Go(func() {
			existe(i%3 != 0)
			if r := sup.pedir("POST", fmt.Sprintf("/api/v1/tickets/%d/refrescar-cliente-externo", ids[i%len(ids)]), nil); r.status != 200 {
				t.Errorf("concurrente: %d %s", r.status, r.crudo)
			}
		})
	}
	wg.Wait()
	if n := x.contar(`SELECT count(*) FROM soporte.ticket_cliente_externo e JOIN soporte.tickets t ON t.id = e.ticket_id WHERE e.ticket_id = ANY($1)
		AND (e.anonimizado_en IS NOT NULL) <> (t.contacto_nombre IS NULL)`, ids); n != 0 {
		t.Errorf("tickets con la copia y el contacto en estados distintos: %d", n)
	}
}

// Las notas y los mensajes que nacen de un correo llevan la dirección de quien escribió: una integración no
// la ve, y al anonimizar se borra. Los correos entran por el proceso de verdad.
func TestDirectorioCorreosDelTicketExterno(t *testing.T) {
	x := nuevoDirectorio(t)
	sup := x.usuario("supervisor")
	bg, sis := context.Background(), pruebas.ContextoSistema(x.pool)
	id, tk := x.crear(sup, uidSur)
	suyo := tk["contacto"].(map[string]any)["correo"].(string)
	numero := tk["numero"].(string)
	const tercero, anterior = "administrador.edificio@example.com", "pedro.de.antes@example.com"
	var buzon int64
	if err := x.pool.QueryRow(bg, `INSERT INTO soporte.buzones (empresa_id, nombre, correo, imap_host, imap_puerto, imap_tls, imap_usuario)
		VALUES (1, 'B', $1, 'x', 993, 'tls', 'u') RETURNING id`, pruebas.Correo("buzon")).Scan(&buzon); err != nil {
		t.Fatal(err)
	}
	hilo := pruebas.Unico()
	var saliente int64
	if err := x.pool.QueryRow(bg, `INSERT INTO soporte.ticket_mensajes (ticket_id, empresa_id, publico, autor_tipo, autor_nombre, canal, cuerpo)
		VALUES ($1, 1, true, 'usuario', 'Ana', 'panel', 'Hola') RETURNING id`, id).Scan(&saliente); err != nil {
		t.Fatal(err)
	}
	if _, err := x.pool.Exec(bg, `INSERT INTO soporte.correos_salientes (buzon_id, empresa_id, ticket_id, mensaje_id, message_id, destinatario, asunto, estado)
		VALUES ($1, 1, $2, $3, $4, $5, 'Caso', 'enviado')`, buzon, id, saliente, hilo, suyo); err != nil {
		t.Fatal(err)
	}
	uid := 0
	llega := func(de, nombre string, verificado bool) {
		t.Helper()
		uid++
		if _, err := x.pool.Exec(bg, `INSERT INTO soporte.correos_entrantes (buzon_id, empresa_id, message_id, uid_validity, uid, remitente, remitente_nombre, asunto, in_reply_to, cuerpo, verificado)
			VALUES ($1, 1, $2, 1, $3, $4, $5, $6, $7, 'Sigue igual', $8)`, buzon, pruebas.Unico(), uid, de, nombre, "Re: ["+numero+"] Caso", hilo, verificado); err != nil {
			t.Fatal(err)
		}
		if _, err := x.sop.ProcesarCorreos(sis, buzon); err != nil {
			t.Fatal(err)
		}
	}
	llega(suyo, "Pedro Firmante", true)   // mensaje del cliente
	llega(suyo, "Pedro Firmante", false)  // nota: no verificado
	llega(tercero, "Administrador", true) // nota: no es el contacto
	if _, err := x.pool.Exec(bg, "UPDATE soporte.tickets SET contacto_correo = $2 WHERE id = $1", id, anterior); err != nil {
		t.Fatal(err)
	}
	llega(anterior, "Pedro Antes", false) // nota de una dirección que después cambió
	if _, err := x.pool.Exec(bg, "UPDATE soporte.tickets SET contacto_correo = $2 WHERE id = $1", id, suyo); err != nil {
		t.Fatal(err)
	}
	// Una nota de una persona con el mismo principio: no nació de un correo y no se toca.
	propia := "Correo de " + suyo + " anotado por la agente"
	if r := sup.pedir("POST", fmt.Sprintf("/api/v1/tickets/%d/nota-interna", id), map[string]any{"cuerpo": propia}); r.status != 200 {
		t.Fatalf("nota: %d %s", r.status, r.crudo)
	}

	if r := sup.pedir("GET", fmt.Sprintf("/api/v1/tickets/%d/mensajes", id), nil); strings.Count(string(r.crudo), "no verificado (el servidor") != 2 || !strings.Contains(string(r.crudo), "Pedro Firmante") || !strings.Contains(string(r.crudo), tercero) {
		t.Fatalf("la persona ve quién escribió: %s", r.crudo)
	}
	// Por HTTP, con los tokens de las dos integraciones (sin notas), y con las notas dadas a propósito.
	var u identidad.Usuario
	for _, rol := range []string{"integracion_argos", "integracion_horus"} {
		var err error
		if u, err = x.ident.CrearUsuario.Ejecutar(sis, identidad.EntradaCrearUsuario{Nombre: rol, Correo: pruebas.Correo(rol), Tipo: "integracion", Roles: []identidad.AsignacionRol{{Rol: rol}}}); err != nil {
			t.Fatal(err)
		}
		if _, err := x.ident.AsignarEmpresaUsuario.Ejecutar(sis, identidad.EntradaEmpresaUsuario{UsuarioID: u.ID, EmpresaID: 1}); err != nil {
			t.Fatal(err)
		}
		tok, err := x.ident.CrearToken.Ejecutar(sis, identidad.EntradaCrearToken{UsuarioID: u.ID, Nombre: rol})
		if err != nil {
			t.Fatal(err)
		}
		for _, sufijo := range []string{"/mensajes", "/eventos"} {
			r := x.anonimo().pedir("GET", fmt.Sprintf("/api/v1/tickets/%d%s", id, sufijo), nil, "Authorization", "Bearer "+tok.Valor)
			if r.status != 200 || strings.Contains(string(r.crudo), "example.com") || strings.Contains(string(r.crudo), "Pedro") ||
				(sufijo == "/mensajes" && !strings.Contains(string(r.crudo), `"autorNombre":"Cliente"`)) {
				t.Errorf("%s %s: %d %s", rol, sufijo, r.status, r.crudo)
			}
		}
	}
	ctx := pruebas.ContextoUsuarioEnEmpresa(x.pool, u.ID, 1, nucleo.PermTicketsVer, nucleo.PermTicketsVerNotas)
	ctx = contexto.ConActor(ctx, contexto.Actor{Tipo: contexto.ActorIntegracion, ID: u.ID, TokenID: 1, Nombre: "x"}, contexto.PermisosDe(ctx))
	p, err := x.sop.ListarMensajes.Ejecutar(ctx, soporte.EntradaListarMensajes{ID: id})
	if err != nil {
		t.Fatal(err)
	}
	notas := 0
	for _, m := range p.Data {
		if m.AutorTipo == "sistema" && m.Canal == "correo" {
			notas++
		}
		if m.Cuerpo != propia && (strings.Contains(m.Cuerpo+m.AutorNombre, "example.com") || strings.Contains(m.AutorNombre, "Pedro")) {
			t.Errorf("la integración ve la dirección: %+v", m)
		}
	}
	if notas != 3 {
		t.Errorf("notas de correo: %d", notas)
	}

	// Anonimizar.
	x.envejecer(id)
	x.d.con(func() { delete(x.d.nombres, uidSur) })
	if r := x.refrescar(sup, id); r.cuerpo["resultado"] != "anonimizado" {
		t.Fatalf("anonimizar: %s", r.crudo)
	}
	todo := x.consultarTexto("SELECT string_agg(autor_nombre || '|' || cuerpo, E'\n' ORDER BY id) FROM soporte.ticket_mensajes WHERE ticket_id = $1 AND cuerpo <> $2", id, propia)
	for _, dato := range []string{suyo, anterior, "Pedro"} {
		if strings.Contains(todo, dato) {
			t.Errorf("%q sigue en la conversación: %s", dato, todo)
		}
	}
	// Lo demás queda: la explicación y el texto, la nota de un tercero y la que escribió una persona.
	if strings.Count(todo, "Correo de una dirección que Iris no muestra no verificado (el servidor de correo") != 2 || strings.Count(todo, "Sigue igual") != 4 ||
		!strings.Contains(todo, "Correo de "+tercero+" no es el contacto") {
		t.Errorf("conversación: %s", todo)
	}
	if n := x.contar("SELECT count(*) FROM soporte.ticket_mensajes WHERE ticket_id = $1 AND cuerpo = $2", id, propia); n != 1 {
		t.Error("se tocó una nota que no nació de un correo")
	}
}

// correoDe deja un correo de un remitente en un buzón de la empresa 1 y lo procesa de verdad.
func (x *entornoDir) correoDe(buzon int64, de, nombre, asunto string, verificado bool, hilo ...string) (resultado string, ticket int64) {
	x.t.Helper()
	bg := context.Background()
	id := pruebas.Unico()
	if _, err := x.pool.Exec(bg, `INSERT INTO soporte.correos_entrantes (buzon_id, empresa_id, message_id, uid_validity, uid, remitente, remitente_nombre, asunto, cuerpo, verificado, in_reply_to)
		VALUES ($1, 1, $2, 1, (SELECT count(*) + 1 FROM soporte.correos_entrantes WHERE buzon_id = $1), $3, $4, $5, 'Volvió a fallar', $6, nullif($7, ''))`, buzon, id, de, nombre, asunto, verificado, strings.Join(hilo, "")); err != nil {
		x.t.Fatal(err)
	}
	if _, err := x.sop.ProcesarCorreos(pruebas.ContextoSistema(x.pool), buzon); err != nil {
		x.t.Fatal(err)
	}
	if err := x.pool.QueryRow(bg, "SELECT coalesce(resultado, estado || ' ' || coalesce(motivo, '')), coalesce(ticket_id, 0) FROM soporte.correos_entrantes WHERE buzon_id = $1 AND message_id = $2",
		buzon, id).Scan(&resultado, &ticket); err != nil {
		x.t.Fatal(err)
	}
	return resultado, ticket
}

func (x *entornoDir) buzon() (id int64) {
	x.t.Helper()
	if err := x.pool.QueryRow(context.Background(), `INSERT INTO soporte.buzones (empresa_id, nombre, correo, imap_host, imap_puerto, imap_tls, imap_usuario)
		VALUES (1, 'B', $1, 'x', 993, 'tls', 'u') RETURNING id`, pruebas.Correo("buzon")).Scan(&id); err != nil {
		x.t.Fatal(err)
	}
	return id
}

// La respuesta por correo a un ticket externo sigue la regla de los locales: reabre el resuelto y, con el
// cerrado (final), abre uno nuevo que lo menciona y que sigue siendo del mismo cliente del otro servidor.
func TestDirectorioRespuestaPorCorreoAlCerrado(t *testing.T) {
	x := nuevoDirectorio(t)
	sup := x.usuario("supervisor")
	buzon := x.buzon()
	id, tk := x.crear(sup, uidSur)
	suyo, nombre := tk["contacto"].(map[string]any)["correo"].(string), tk["contacto"].(map[string]any)["nombre"].(string)
	numero := tk["numero"].(string)
	asunto := "Re: [" + numero + "] Caso"
	accion := func(que string) {
		t.Helper()
		v := sup.pedir("GET", fmt.Sprintf("/api/v1/tickets/%d", id), nil).cuerpo["version"]
		cuerpo := map[string]any{"version": v}
		if que == "resolver" {
			cuerpo["solucion"] = "Se arregló"
		}
		if r := sup.pedir("POST", fmt.Sprintf("/api/v1/tickets/%d/%s", id, que), cuerpo); r.status != 200 {
			t.Fatalf("%s: %d %s", que, r.status, r.crudo)
		}
	}

	accion("resolver")
	if r, n := x.correoDe(buzon, suyo, "Pedro Firmante", asunto, true); r != "respuesta" || n != id {
		t.Fatalf("al resuelto: %s %d", r, n)
	}
	if e := sup.pedir("GET", fmt.Sprintf("/api/v1/tickets/%d", id), nil).cuerpo["estado"]; e != "abierto" {
		t.Fatalf("no se reabrió: %v", e)
	}

	accion("resolver")
	accion("cerrar")
	x.envejecer(id)
	lecturas := x.d.veces("clientes/leer")
	r, nuevo := x.correoDe(buzon, suyo, "Pedro Firmante", asunto, true)
	if r != "ticket_creado" || nuevo == id {
		t.Fatalf("al cerrado: %s %d", r, nuevo)
	}
	if n := x.contar(`SELECT count(*) FROM soporte.ticket_cliente_externo a JOIN soporte.ticket_cliente_externo b
		ON (to_jsonb(a) - 'ticket_id' - 'created_at' - 'updated_at') = (to_jsonb(b) - 'ticket_id' - 'created_at' - 'updated_at')
		JOIN soporte.tickets t ON t.id = b.ticket_id AND t.cliente_externo AND t.cliente_id IS NULL AND t.contacto_correo = $3 AND t.contacto_nombre = $4
		WHERE a.ticket_id = $1 AND b.ticket_id = $2`, id, nuevo, suyo, nombre); n != 1 {
		t.Error("el nuevo no quedó con el mismo cliente externo y su contacto")
	}
	if n := x.d.veces("clientes/leer"); n != lecturas {
		t.Errorf("el correo leyó en Argos: %d", n-lecturas)
	}
	d := sup.pedir("GET", fmt.Sprintf("/api/v1/tickets/%d", nuevo), nil).cuerpo
	if d["soloAtencion"] != true || d["origen"] != "correo" || d["clienteExterno"] == nil {
		t.Errorf("el nuevo: %v", d)
	}
	if m := string(sup.pedir("GET", fmt.Sprintf("/api/v1/tickets/%d/mensajes", nuevo), nil).crudo); !strings.Contains(m, "Seguimiento de "+numero) {
		t.Errorf("no menciona el cerrado: %s", m)
	}
	if e := sup.pedir("GET", fmt.Sprintf("/api/v1/tickets/%d", id), nil).cuerpo["estado"]; e != "cerrado" {
		t.Errorf("cerrado es final: %v", e)
	}
	// Ni la auditoría ni los eventos, que no se pueden borrar, llevan sus datos.
	for _, sql := range []string{"SELECT coalesce(string_agg(a::text, ' '), '') FROM auditoria.acciones a WHERE id > $1", "SELECT coalesce(string_agg(payload::text, ' '), '') FROM integracion.outbox WHERE $1::bigint IS NOT NULL"} {
		if todo := x.consultarTexto(sql, x.base); strings.Contains(todo, suyo) || strings.Contains(todo, "Pedro Firmante") {
			t.Errorf("datos personales en %s", sql)
		}
	}

	// Por el hilo y sin asunto: Iris no pone la dirección en el que inventa.
	hilo := pruebas.Unico()
	if _, err := x.pool.Exec(context.Background(), `WITH m AS (INSERT INTO soporte.ticket_mensajes (ticket_id, empresa_id, publico, autor_tipo, autor_nombre, canal, cuerpo)
		VALUES ($2, 1, true, 'usuario', 'Ana', 'panel', 'Hola') RETURNING id)
		INSERT INTO soporte.correos_salientes (buzon_id, empresa_id, ticket_id, mensaje_id, message_id, destinatario, asunto, estado)
		SELECT $1, 1, $2, m.id, $3, $4, 'Caso', 'enviado' FROM m`, buzon, id, hilo, suyo); err != nil {
		t.Fatal(err)
	}
	r, sinAsunto := x.correoDe(buzon, suyo, "Pedro Firmante", "", true, hilo)
	if r != "ticket_creado" || x.contar("SELECT count(*) FROM soporte.tickets WHERE id = $1 AND cliente_externo AND asunto = 'Seguimiento de ' || $2", sinAsunto, numero) != 1 {
		t.Errorf("sin asunto: %s %d", r, sinAsunto)
	}
	if todo := x.consultarTexto("SELECT coalesce(string_agg(a::text, ' '), '') FROM auditoria.acciones a WHERE id > $1", x.base); strings.Contains(todo, suyo) {
		t.Error("la dirección quedó en la auditoría")
	}

	// Sin verificar, u otra persona que pone el número: no se le cuelga la ficha de nadie.
	for _, c := range []struct {
		de         string
		verificado bool
	}{{suyo, false}, {pruebas.Correo("intruso"), true}} {
		r, n := x.correoDe(buzon, c.de, "Quien Sea", asunto, c.verificado)
		if r != "ticket_creado" || x.contar("SELECT count(*) FROM soporte.tickets WHERE id = $1 AND NOT cliente_externo", n) != 1 ||
			x.contar("SELECT count(*) FROM soporte.ticket_cliente_externo WHERE ticket_id = $1", n) != 0 {
			t.Errorf("%+v: %s %d", c, r, n)
		}
	}

	// Al anonimizar, el seguimiento también; y desde entonces no se hereda nada, aunque el contacto lo haya puesto una persona.
	x.d.con(func() { delete(x.d.nombres, uidSur) })
	if r := x.refrescar(sup, id); r.cuerpo["resultado"] != "anonimizado" {
		t.Fatalf("anonimizar: %s", r.crudo)
	}
	if n := x.contar("SELECT count(*) FROM soporte.ticket_cliente_externo e JOIN soporte.tickets t ON t.id = e.ticket_id WHERE t.id = $1 AND e.anonimizado_en IS NOT NULL AND t.contacto_nombre IS NULL AND t.contacto_correo IS NULL", nuevo); n != 1 {
		t.Error("el seguimiento no se anonimizó")
	}
	if n := x.contar("SELECT count(*) FROM soporte.tickets WHERE id = $1 AND contacto_correo IS NULL AND strpos(to_jsonb(tickets)::text, $2) = 0", sinAsunto, suyo); n != 1 {
		t.Error("la dirección sigue en el seguimiento sin asunto")
	}
	const aMano = "contacto.a.mano@example.com"
	if _, err := x.pool.Exec(context.Background(), "UPDATE soporte.tickets SET contacto_correo = $2 WHERE id = $1", id, aMano); err != nil {
		t.Fatal(err)
	}
	if r, n := x.correoDe(buzon, aMano, "Vecina", asunto, true); r != "ticket_creado" || x.contar("SELECT count(*) FROM soporte.tickets WHERE id = $1 AND NOT cliente_externo", n) != 1 {
		t.Errorf("después de anonimizar: %s %d", r, n)
	}
}

// Un seguimiento que se confirma mientras la anonimización espera el candado del cerrado también se borra.
func TestDirectorioAnonimizarContraSeguimiento(t *testing.T) {
	x := nuevoDirectorio(t)
	sup := x.usuario("supervisor")
	bg := context.Background()
	id, _ := x.crear(sup, uidSur)
	x.envejecer(id)
	tx, err := x.pool.Begin(bg)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(bg) }()
	// Lo que hace el correo: bloquea el cerrado y crea otro con su copia.
	var pid int32
	if err := tx.QueryRow(bg, "SELECT pg_backend_pid() FROM soporte.tickets WHERE id = $1 FOR UPDATE", id).Scan(&pid); err != nil {
		t.Fatal(err)
	}
	var nuevo int64
	if err := tx.QueryRow(bg, `INSERT INTO soporte.tickets (empresa_id, prioridad, origen, asunto, sla_inicio, cliente_externo, contacto_nombre, contacto_telefono, contacto_correo)
		SELECT empresa_id, prioridad, 'correo', 'Sigue', now(), true, contacto_nombre, contacto_telefono, contacto_correo FROM soporte.tickets WHERE id = $1 RETURNING id`, id).Scan(&nuevo); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(bg, `INSERT INTO soporte.ticket_cliente_externo (ticket_id, servidor_uid, empresa_remota_id, cliente_remoto_id, servidor_nombre, empresa_nombre, codigo, nombre, leido_en)
		SELECT $2, servidor_uid, empresa_remota_id, cliente_remoto_id, servidor_nombre, empresa_nombre, codigo, nombre, leido_en FROM soporte.ticket_cliente_externo WHERE ticket_id = $1`, id, nuevo); err != nil {
		t.Fatal(err)
	}
	x.d.con(func() { delete(x.d.nombres, uidSur) })
	listo := make(chan respuesta, 1)
	go func() {
		listo <- sup.pedir("POST", fmt.Sprintf("/api/v1/tickets/%d/refrescar-cliente-externo", id), nil)
	}()
	esperando := false
	for limite := time.Now().Add(10 * time.Second); !esperando && time.Now().Before(limite); time.Sleep(20 * time.Millisecond) {
		esperando = x.contar("SELECT count(*) FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))", pid) > 0
	}
	if !esperando {
		t.Fatal("la anonimización no esperó el candado")
	}
	if err := tx.Commit(bg); err != nil {
		t.Fatal(err)
	}
	if r := <-listo; r.cuerpo["resultado"] != "anonimizado" {
		t.Fatalf("anonimizar: %s", r.crudo)
	}
	if n := x.contar("SELECT count(*) FROM soporte.ticket_cliente_externo WHERE ticket_id = ANY($1) AND anonimizado_en IS NOT NULL", []int64{id, nuevo}); n != 2 {
		t.Errorf("anonimizados: %d de 2", n)
	}
}
