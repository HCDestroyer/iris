package campo_test

import (
	"bufio"
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"

	"github.com/HCDestroyer/iris/apps/api/internal/campo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/servidor"
	"github.com/HCDestroyer/iris/apps/api/internal/soporte"
)

// Pedido del PM: «si sincronizo el cliente de Argos, Iris también lo debe actualizar en tiempo real
// en la app». Un cambio en la instantánea (de cualquier origen: webhook, refrescar, primera
// sincronización) entra al feed de cambios del técnico de cada orden abierta que lo muestra.
func TestDatosArgosEnVivo(t *testing.T) {
	e := nuevoEntorno()
	d, t1, t2 := despacho(t), tecnico(t), tecnico(t)
	cd, c1, c2 := como(t, d, "despacho"), como(t, t1, "tecnico"), como(t, t2, "tecnico")
	pool := pruebas.Pool(t)
	ctx := context.Background()
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	enCola := func(entidad string, id int64) int {
		t.Helper()
		return contar(t, "SELECT count(*) FROM campo.instantaneas_por_avisar WHERE entidad = $1 AND entidad_id = $2", entidad, id)
	}
	avisar := func() {
		t.Helper()
		if _, err := e.m.AvisarPendientes(pruebas.ContextoSistema(pool), pool, 100); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO integracion.argos_clientes (id, empresa_id, empresas, nombre, codigo, telefono, direccion, sincronizado_en, version_datos)
		VALUES (96751, 0, '{}', 'Rosa Ajú', 'C-96751', '2233-4455', 'Zona 3', now(), 2)`)
	exec(`INSERT INTO integracion.argos_servicios (id, empresa_id, cliente_id, plan_nombre, direccion, estado, sincronizado_en)
		VALUES (967510, 0, 96751, 'Fibra 50', 'Lote 9', 'activo', now())`)
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, "DELETE FROM integracion.argos_servicios WHERE cliente_id = 96751")
		_, _ = pool.Exec(ctx, "DELETE FROM integracion.argos_clientes WHERE id IN (96751, 96752)")
		_, _ = pool.Exec(ctx, "DELETE FROM integracion.argos_clientes WHERE id BETWEEN 800000 AND 800299")
	})
	// Sin órdenes abiertas, nada entra a la cola.
	if enCola("cliente", 96751)+enCola("servicio", 967510) != 0 {
		t.Fatal("sin órdenes no se encola")
	}

	asegurarZona(t, 3)
	nueva := func(tec int64, horas int) campo.Orden {
		o := deber(e.m.CrearOrden.Ejecutar(cd, campo.EntradaCrearOrden{Tipo: "visita", Direccion: ptr("Zona 3"), ZonaID: ptr(int64(3)),
			ClienteID: ptr(int64(96751)), ServicioID: ptr(int64(967510))}))(t)
		return deber(e.m.ProgramarOrden.Ejecutar(cd, campo.EntradaProgramarOrden{ID: o.ID, Version: o.Version, TecnicoID: &tec,
			Inicio: inicio.Add(time.Duration(horas) * time.Hour)}))(t)
	}
	o1, o2 := nueva(t1, 1), nueva(t2, 1)
	p1 := deber(e.m.Paquete(c1, campo.EntradaPaquete{}))(t)
	p2 := deber(e.m.Paquete(c2, campo.EntradaPaquete{}))(t)
	if len(p1.Ordenes) != 1 || p1.Ordenes[0].Cliente == nil || p1.Ordenes[0].Cliente.Nombre != "Rosa Ajú" {
		t.Fatalf("paquete: %+v", p1.Ordenes)
	}

	// Cambiar solo sincronizado_en (una relectura sin cambios) no avisa.
	exec("UPDATE integracion.argos_clientes SET sincronizado_en = now() + interval '1 minute', version_datos = 3 WHERE id = 96751")
	if enCola("cliente", 96751) != 0 {
		t.Fatal("una relectura sin cambios no se avisa")
	}
	// Argos cambia el nombre y el teléfono: una fila en la cola, aunque cambie dos veces.
	exec("UPDATE integracion.argos_clientes SET nombre = 'Rosa Ajú de León' WHERE id = 96751")
	exec("UPDATE integracion.argos_clientes SET telefono = '5512-3344' WHERE id = 96751")
	if enCola("cliente", 96751) != 1 {
		t.Fatal("el cambio del cliente debía quedar en la cola una vez")
	}
	avisar()
	if enCola("cliente", 96751) != 0 {
		t.Fatal("la cola se vacía al avisar")
	}
	c := deber(e.m.Cambios(c1, campo.EntradaCambios{Cursor: p1.Cursor}))(t)
	if len(c.Cambios) != 1 || c.Cambios[0].OrdenID != o1.ID || c.Cambios[0].Tipo != "actualizada" || c.Cambios[0].Orden == nil ||
		c.Cambios[0].Orden.Cliente.Nombre != "Rosa Ajú de León" || c.Cambios[0].Orden.Cliente.Telefono != "5512-3344" {
		t.Fatalf("cambios del técnico 1: %+v", c.Cambios)
	}
	// Cada técnico ve solo su orden.
	cc2 := deber(e.m.Cambios(c2, campo.EntradaCambios{Cursor: p2.Cursor}))(t)
	if len(cc2.Cambios) != 1 || cc2.Cambios[0].OrdenID != o2.ID {
		t.Fatalf("cambios del técnico 2: %+v", cc2.Cambios)
	}
	// Auditado, y un evento por orden (sin datos del cliente).
	if n := contar(t, "SELECT count(*) FROM auditoria.acciones WHERE accion = 'campo.avisar_datos_argos' AND entrada -> 'auditoria' -> 'ordenes' @> to_jsonb(ARRAY[$1::bigint])", o1.ID); n != 1 {
		t.Fatalf("auditoría: %d", n)
	}
	ev := ultimo(t, eventosDe(t, o1.ID), "orden.datos_argos_refrescados")
	if ev["tecnico_id"] != float64(t1) || len(ev["entidades"].([]any)) != 1 || ev["entidades"].([]any)[0] != "cliente" ||
		strings.Contains(strings.ToLower(ev["numero"].(string)), "rosa") {
		t.Fatalf("evento: %v", ev)
	}
	// Idempotente: avisar otra vez no repite.
	avisar()
	if fin := deber(e.m.Cambios(c1, campo.EntradaCambios{Cursor: c.Cursor}))(t); len(fin.Cambios) != 0 {
		t.Fatalf("sin cola no hay más cambios: %+v", fin.Cambios)
	}

	// El plan del servicio (lo cambia el conector al recibir servicio.config_cambiada).
	exec("UPDATE integracion.argos_servicios SET plan_nombre = 'Fibra 100' WHERE id = 967510")
	if enCola("servicio", 967510) != 1 {
		t.Fatal("el cambio del servicio debía quedar en la cola")
	}
	avisar()
	c = deber(e.m.Cambios(c1, campo.EntradaCambios{Cursor: c.Cursor}))(t)
	if len(c.Cambios) != 1 || c.Cambios[0].Orden.Servicio == nil || c.Cambios[0].Orden.Servicio.Plan != "Fibra 100" {
		t.Fatalf("plan nuevo: %+v", c.Cambios)
	}

	// Una sincronización masiva de clientes sin órdenes no llena la cola.
	exec(`INSERT INTO integracion.argos_clientes (id, empresa_id, empresas, nombre, codigo, sincronizado_en, version_datos)
		SELECT g, 0, '{}', 'Cliente ' || g, 'C-' || g, now(), 2 FROM generate_series(800000, 800299) g`)
	exec("UPDATE integracion.argos_clientes SET nombre = nombre || ' (sync)' WHERE id BETWEEN 800000 AND 800299")
	if n := contar(t, "SELECT count(*) FROM campo.instantaneas_por_avisar WHERE entidad = 'cliente' AND entidad_id BETWEEN 800000 AND 800299"); n != 0 {
		t.Fatalf("clientes sin órdenes en la cola: %d", n)
	}

	// Una orden cerrada o cancelada ya no se avisa.
	deber(e.m.CancelarOrden.Ejecutar(cd, campo.EntradaMotivo{ID: o1.ID, Version: o1.Version, Motivo: "Desistió"}))(t)
	deber(e.m.CancelarOrden.Ejecutar(cd, campo.EntradaMotivo{ID: o2.ID, Version: o2.Version, Motivo: "Desistió"}))(t)
	exec("UPDATE integracion.argos_clientes SET nombre = 'Otra' WHERE id = 96751")
	if enCola("cliente", 96751) != 0 {
		t.Fatal("una orden cancelada no se avisa")
	}

	// Solo el worker (sistema) avisa.
	_, err := e.m.AvisarDatosArgos.Ejecutar(c1, campo.EntradaAvisarDatosArgos{})
	problema(t, err, 403, "prohibido")
}

// El servicio que Argos borra (servicio.eliminado) también avisa: la orden lo muestra «eliminado».
func TestDatosArgosEnVivoServicioBorrado(t *testing.T) {
	e := nuevoEntorno()
	d, t1 := despacho(t), tecnico(t)
	cd := como(t, d, "despacho")
	pool := pruebas.Pool(t)
	ctx := context.Background()
	if _, err := pool.Exec(ctx, `INSERT INTO integracion.argos_clientes (id, empresa_id, empresas, nombre, codigo, sincronizado_en, version_datos)
		VALUES (96752, 0, '{}', 'Luis', 'C-96752', now(), 2)`); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(ctx, "DELETE FROM integracion.argos_clientes WHERE id = 96752") })
	if _, err := pool.Exec(ctx, `INSERT INTO integracion.argos_servicios (id, empresa_id, cliente_id, plan_nombre, estado, sincronizado_en)
		VALUES (967520, 0, 96752, 'Fibra 20', 'activo', now())`); err != nil {
		t.Fatal(err)
	}
	asegurarZona(t, 3)
	o := deber(e.m.CrearOrden.Ejecutar(cd, campo.EntradaCrearOrden{Tipo: "visita", Direccion: ptr("Zona 3"), ZonaID: ptr(int64(3)),
		ClienteID: ptr(int64(96752)), ServicioID: ptr(int64(967520))}))(t)
	deber(e.m.ProgramarOrden.Ejecutar(cd, campo.EntradaProgramarOrden{ID: o.ID, Version: o.Version, TecnicoID: &t1, Inicio: inicio.Add(time.Hour)}))(t)
	if _, err := pool.Exec(ctx, "DELETE FROM integracion.argos_servicios WHERE id = 967520"); err != nil {
		t.Fatal(err)
	}
	if n := contar(t, "SELECT count(*) FROM campo.instantaneas_por_avisar WHERE entidad = 'servicio' AND entidad_id = 967520"); n != 1 {
		t.Fatalf("borrado en la cola: %d", n)
	}
	// El worker (LISTEN iris_campo_instantanea) la toma solo, sin esperar el barrido.
	wctx, parar := context.WithCancel(ctx)
	defer parar()
	go e.m.EscucharInstantaneas(wctx, pool, nil)
	limite := time.Now().Add(5 * time.Second)
	for contar(t, "SELECT count(*) FROM campo.orden_cambios WHERE orden_id = $1 AND tecnico_id = $2 AND tipo = 'actualizada'", o.ID, t1) == 0 {
		if time.Now().After(limite) {
			t.Fatal("el worker no avisó")
		}
		time.Sleep(50 * time.Millisecond)
	}
	if n := contar(t, "SELECT count(*) FROM campo.instantaneas_por_avisar WHERE entidad = 'servicio' AND entidad_id = 967520"); n != 0 {
		t.Fatalf("la cola debía vaciarse: %d", n)
	}
}

// GET /campo/eventos: avisa al abrir y cuando entra algo al feed del técnico (despertado por el
// NOTIFY de la base), nunca con datos, y solo al técnico de la orden.
func TestEventosCampoSSE(t *testing.T) {
	cmp := campo.Nuevo(campo.Config{Vivo: campo.ConfigVivo{Latido: 200 * time.Millisecond, EntreAvisos: 50 * time.Millisecond}})
	h, _ := servidor.Nuevo(servidor.Deps{
		BD: pruebas.Pool(t), Identidad: ident, Version: "prueba", Log: slog.New(slog.NewTextHandler(io.Discard, nil)),
		Modulos: []func(huma.API){soporte.Nuevo(soporte.Config{}).Registrar, cmp.Registrar, cmp.Agenda().Registrar},
	})
	// Como la API: WriteTimeout y ReadTimeout cortos; el flujo debe sobrevivirlos.
	srv := httptest.NewUnstartedServer(h)
	srv.Config.WriteTimeout, srv.Config.ReadTimeout = time.Second, time.Second
	srv.Start()
	defer srv.Close()
	ctx, cancelar := context.WithCancel(context.Background())
	defer cancelar()
	go cmp.EscucharFeed(ctx, pruebas.Pool(t), nil)

	d := entrar(t, srv.URL, "despacho")
	tec := entrar(t, srv.URL, "tecnico")
	otro := entrar(t, srv.URL, "tecnico")
	lec := entrar(t, srv.URL, "lectura")

	// abrir devuelve las líneas del flujo, el estado y el Content-Type (el cuerpo lo cierra la lectura).
	abrir := func(c *clienteHTTP) (<-chan string, int, string) {
		t.Helper()
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/api/v1/campo/eventos", nil)
		req.Header.Set("Accept", "text/event-stream")
		res, err := c.http.Do(req) //nolint:bodyclose // lo cierra la goroutine que lee el flujo (o el error de abajo)
		if err != nil {
			t.Fatal(err)
		}
		lineas := make(chan string, 100)
		if res.StatusCode != http.StatusOK {
			_ = res.Body.Close()
			close(lineas)
			return lineas, res.StatusCode, ""
		}
		go func() {
			defer close(lineas)
			defer func() { _ = res.Body.Close() }()
			s := bufio.NewScanner(res.Body)
			for s.Scan() {
				lineas <- s.Text()
			}
		}()
		return lineas, res.StatusCode, res.Header.Get("Content-Type")
	}
	// esperarCambios: el siguiente evento `cambios` (los latidos se saltan); devuelve su id.
	esperarCambios := func(lineas <-chan string) string {
		t.Helper()
		limite := time.After(5 * time.Second)
		id := ""
		for {
			select {
			case l, ok := <-lineas:
				if !ok {
					t.Fatal("el flujo se cerró")
				}
				switch {
				case strings.HasPrefix(l, "id: "):
					id = strings.TrimPrefix(l, "id: ")
				case l == "event: cambios":
				case strings.HasPrefix(l, "data: "):
					if l != "data: {}" {
						t.Fatalf("el aviso no lleva datos: %q", l)
					}
					return id
				}
			case <-limite:
				t.Fatal("no llegó el aviso")
			}
		}
	}
	nada := func(lineas <-chan string, espera time.Duration) {
		t.Helper()
		limite := time.After(espera)
		for {
			select {
			case l := <-lineas:
				if strings.HasPrefix(l, "event: ") {
					t.Fatalf("no debía avisar: %q", l)
				}
			case <-limite:
				return
			}
		}
	}

	// Sin campo.sincronizar: 403.
	if _, status, _ := abrir(lec); status != http.StatusForbidden {
		t.Fatalf("lectura: %d", status)
	}
	lineas, status, tipo := abrir(tec)
	if status != http.StatusOK || !strings.HasPrefix(tipo, "text/event-stream") {
		t.Fatalf("abrir: %d %s", status, tipo)
	}
	inicial := esperarCambios(lineas)
	lineasOtro, _, _ := abrir(otro)
	esperarCambios(lineasOtro)

	// Despacho le programa una orden: el flujo avisa con la cabeza nueva del feed.
	r := d.pedir(http.MethodPost, "/api/v1/ordenes", map[string]any{"tipo": "visita", "direccion": "Zona 1", "zonaId": 3},
		"Idempotency-Key", "orden-"+pruebas.Unico())
	id := int64(r.cuerpo["id"].(float64))
	r = d.pedir(http.MethodPost, "/api/v1/ordenes/"+itoa(id)+"/programar", map[string]any{"version": r.cuerpo["version"], "tecnicoId": tec.id,
		"inicio": "2026-10-28T16:00:00Z"})
	if r.status != http.StatusOK {
		t.Fatalf("programar: %d %s", r.status, r.crudo)
	}
	if siguiente := esperarCambios(lineas); siguiente == inicial {
		t.Fatalf("la cabeza debía avanzar: %s", siguiente)
	}
	// El otro técnico no se entera, y sobrevive al WriteTimeout con latidos.
	nada(lineasOtro, 1500*time.Millisecond)

	// Un 4.º flujo del mismo técnico: 429.
	_, r2, _ := abrir(tec)
	_, r3, _ := abrir(tec)
	if _, r4, _ := abrir(tec); r4 != http.StatusTooManyRequests || r2 != http.StatusOK || r3 != http.StatusOK {
		t.Fatalf("tope por técnico: %d %d %d", r2, r3, r4)
	}

	// Cerrar la sesión corta el flujo en el siguiente latido.
	if r := tec.pedir(http.MethodDelete, "/api/v1/sesion", nil); r.status >= 300 {
		t.Fatalf("cerrar sesión: %d", r.status)
	}
	limite := time.After(5 * time.Second)
	for {
		select {
		case _, ok := <-lineas:
			if !ok {
				return
			}
		case <-limite:
			t.Fatal("el flujo debía cerrarse sin sesión")
		}
	}
}

func itoa(n int64) string { return strconv.FormatInt(n, 10) }
