package campo_test

import (
	"bufio"
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"

	"github.com/HCDestroyer/iris/apps/api/internal/campo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/servidor"
)

// GET /campo/posiciones/eventos: avisa al abrir, al moverse un técnico y al cambiar una ruta
// (despertado por el NOTIFY de la base), solo en la empresa del flujo y nunca con datos.
func TestEventosPosicionesSSE(t *testing.T) {
	cmp := campo.Nuevo(campo.Config{Vivo: campo.ConfigVivo{Latido: 200 * time.Millisecond, EntreAvisos: 50 * time.Millisecond, RetrasoTodos: 10 * time.Millisecond}})
	h, _ := servidor.Nuevo(servidor.Deps{
		BD: pruebas.Pool(t), Identidad: ident, Version: "prueba", Log: slog.New(slog.NewTextHandler(io.Discard, nil)),
		Modulos: []func(huma.API){cmp.Registrar, cmp.Agenda().Registrar},
	})
	srv := httptest.NewUnstartedServer(h)
	srv.Config.WriteTimeout, srv.Config.ReadTimeout = time.Second, time.Second
	srv.Start()
	defer srv.Close()
	ctx, cancelar := context.WithCancel(context.Background())
	defer cancelar()
	go cmp.EscucharFeed(ctx, pruebas.Pool(t), nil)

	d, tec := entrar(t, srv.URL, "despacho"), entrar(t, srv.URL, "tecnico")
	abrir := func(c *clienteHTTP) (<-chan string, int) {
		t.Helper()
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/api/v1/campo/posiciones/eventos", nil)
		res, err := c.http.Do(req) //nolint:bodyclose // lo cierra la goroutine que lee el flujo (o el estado de error)
		if err != nil {
			t.Fatal(err)
		}
		lineas := make(chan string, 200)
		if res.StatusCode != http.StatusOK {
			_ = res.Body.Close()
			close(lineas)
			return lineas, res.StatusCode
		}
		go func() {
			defer close(lineas)
			defer func() { _ = res.Body.Close() }()
			s := bufio.NewScanner(res.Body)
			for s.Scan() {
				lineas <- s.Text()
			}
		}()
		return lineas, res.StatusCode
	}
	// juntar: los eventos que llegan en ese tiempo; el flujo sigue abierto y ninguno lleva datos.
	juntar := func(lineas <-chan string, espera time.Duration) map[string]int {
		t.Helper()
		vistos := map[string]int{}
		limite := time.After(espera)
		for {
			select {
			case l, ok := <-lineas:
				if !ok {
					t.Fatal("el flujo se cerró")
				}
				if n, es := strings.CutPrefix(l, "event: "); es {
					vistos[n]++
				}
				if strings.HasPrefix(l, "data: ") && l != "data: {}" {
					t.Fatalf("el aviso no lleva datos: %q", l)
				}
			case <-limite:
				return vistos
			}
		}
	}
	ejecutar := func(sql string, args ...any) {
		t.Helper()
		if _, err := pruebas.Pool(t).Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}

	if _, status := abrir(tec); status != http.StatusForbidden {
		t.Fatalf("técnico sin campo.ver_posiciones: %d", status)
	}
	lineas, status := abrir(d)
	if status != http.StatusOK {
		t.Fatalf("abrir: %d", status)
	}
	if v := juntar(lineas, 1200*time.Millisecond); v["posiciones"] == 0 || v["rutas"] == 0 {
		t.Fatalf("al abrir se pone al día: %v", v)
	}
	ejecutar("INSERT INTO campo.posiciones_ultimas (tecnico_id, empresa_id, lat, lon, registrada_en, recibida_en) VALUES ($1, NULL, 14.6, -90.5, now(), now())", tec.id)
	if v := juntar(lineas, 700*time.Millisecond); v["posiciones"] != 1 || v["rutas"] != 0 {
		t.Fatalf("se movió un técnico: %v", v)
	}
	ejecutar(`INSERT INTO agenda.rutas (tecnico_id, fecha, estado, modo, motor, origen_salida, sale_en) VALUES ($1, '2026-10-29', 'borrador', 'optimizada', 'osrm', 'base', now())`, tec.id)
	if v := juntar(lineas, 700*time.Millisecond); v["rutas"] != 1 || v["posiciones"] != 0 {
		t.Fatalf("cambió una ruta: %v", v)
	}
	// Otra empresa: nada.
	ejecutar("INSERT INTO campo.posiciones_ultimas (tecnico_id, empresa_id, lat, lon, registrada_en, recibida_en) VALUES ($1, 61, 14.6, -90.5, now(), now())", tec.id)
	ejecutar(`INSERT INTO agenda.rutas (empresa_id, tecnico_id, fecha, estado, modo, motor, origen_salida, sale_en) VALUES (61, $1, '2026-10-29', 'borrador', 'optimizada', 'osrm', 'base', now())`, tec.id)
	if v := juntar(lineas, 500*time.Millisecond); len(v) != 0 {
		t.Fatalf("de otra empresa: %v", v)
	}
	// Tope por usuario.
	for i := range 4 {
		if _, s := abrir(d); s != http.StatusOK {
			t.Fatalf("flujo %d: %d", i+2, s)
		}
	}
	if _, s := abrir(d); s != http.StatusTooManyRequests {
		t.Fatalf("sexto flujo: %d", s)
	}
	// Cerrar la sesión corta el flujo.
	if r := d.pedir(http.MethodDelete, "/api/v1/sesion", nil); r.status >= 300 {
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
