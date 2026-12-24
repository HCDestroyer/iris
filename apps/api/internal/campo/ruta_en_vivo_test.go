package campo_test

import (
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
)

// Publicar una ruta despierta el flujo del técnico, un borrador no; y GET /campo/cambios manda el
// trazo solo si el teléfono dice qué ruta tiene y es otra.
func TestRutaPublicadaEnVivo(t *testing.T) {
	cmp := campo.Nuevo(campo.Config{Vivo: campo.ConfigVivo{Latido: 200 * time.Millisecond, EntreAvisos: 50 * time.Millisecond, RetrasoTodos: 10 * time.Millisecond}})
	h, _ := servidor.Nuevo(servidor.Deps{BD: pruebas.Pool(t), Identidad: ident, Version: "prueba", Log: slog.New(slog.NewTextHandler(io.Discard, nil)),
		Modulos: []func(huma.API){cmp.Registrar, cmp.Agenda().Registrar}})
	srv := httptest.NewServer(h)
	defer srv.Close()
	ctx, cancelar := context.WithCancel(context.Background())
	defer cancelar()
	go cmp.EscucharFeed(ctx, pruebas.Pool(t), nil)
	pool := pruebas.Pool(t)
	tec := entrar(t, srv.URL, "tecnico")

	var ordenID, rutaID int64
	if err := pool.QueryRow(ctx, `INSERT INTO campo.ordenes (tipo_id, tecnico_id, direccion, estado, programada_inicio, programada_fin)
		SELECT id, $1, 'Zona 1', 'programada', now(), now() + interval '1 hour' FROM campo.tipos_orden WHERE codigo = 'visita' RETURNING id`, tec.id).Scan(&ordenID); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(ctx, `INSERT INTO agenda.rutas (tecnico_id, fecha, estado, modo, motor, origen_salida, sale_en, geometria)
		VALUES ($1, (now() AT TIME ZONE 'America/Guatemala')::date, 'borrador', 'optimizada', 'osrm', 'base', now(),
		'{"type":"LineString","coordinates":[[-90.5123456,14.6],[-90.52,14.61]]}') RETURNING id`, tec.id).Scan(&rutaID); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO agenda.ruta_paradas (ruta_id, posicion, orden_id, duracion_min, llegada_estimada, salida_estimada)
		VALUES ($1, 1, $2, 30, now(), now())`, rutaID, ordenID); err != nil {
		t.Fatal(err)
	}

	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/api/v1/campo/eventos", nil)
	res, err := tec.http.Do(req)
	if err != nil || res.StatusCode != http.StatusOK {
		t.Fatalf("abrir: %v", err)
	}
	defer func() { _ = res.Body.Close() }()
	avisos := make(chan struct{}, 10)
	go func() {
		b := make([]byte, 4096)
		for {
			n, err := res.Body.Read(b)
			for range strings.Count(string(b[:n]), "event: cambios") {
				avisos <- struct{}{}
			}
			if err != nil {
				return
			}
		}
	}()
	esperar := func(que string) {
		t.Helper()
		select {
		case <-avisos:
		case <-time.After(5 * time.Second):
			t.Fatalf("no avisó: %s", que)
		}
	}
	esperar("al abrir")
	if _, err := pool.Exec(ctx, "UPDATE agenda.rutas SET version = version + 1 WHERE id = $1", rutaID); err != nil {
		t.Fatal(err)
	}
	select {
	case <-avisos:
		t.Fatal("un borrador no avisa al técnico")
	case <-time.After(400 * time.Millisecond):
	}
	if _, err := pool.Exec(ctx, "UPDATE agenda.rutas SET estado = 'publicada', publicada_en = now(), version = version + 1 WHERE id = $1", rutaID); err != nil {
		t.Fatal(err)
	}
	esperar("al publicar")

	trazo := func(consulta string) (any, bool) {
		t.Helper()
		r := tec.pedir(http.MethodGet, "/api/v1/campo/cambios"+consulta, nil)
		ruta, ok := r.cuerpo["ruta"].(map[string]any)
		if r.status != http.StatusOK || !ok || int64(ruta["id"].(float64)) != rutaID {
			t.Fatalf("cambios%s: %d %s", consulta, r.status, r.crudo)
		}
		tr, hay := ruta["trazo"]
		return tr, hay
	}
	if _, hay := trazo(""); hay {
		t.Fatal("a una app que no dice qué ruta tiene no se le manda el trazo")
	}
	if tr, hay := trazo("?ruta=0"); !hay || tr.([]any)[0].([]any)[0] != -90.51235 {
		t.Fatalf("sin ruta en el teléfono, con trazo a 5 decimales: %v", tr)
	}
	if _, hay := trazo("?ruta=" + strconv.FormatInt(rutaID, 10)); hay {
		t.Fatal("la misma ruta no repite el trazo")
	}

	// Desactualizada también avisa.
	for len(avisos) > 0 {
		<-avisos
	}
	ejecutar := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	ejecutar("UPDATE agenda.rutas SET desactualizada = true, desactualizada_en = now(), version = version + 1 WHERE id = $1", rutaID)
	esperar("al desactualizarse")

	// Al terminar su única orden, la ruta sigue con esa parada y su recorrido.
	ejecutar("UPDATE campo.ordenes SET estado = 'fallida', resultado = 'fallida', motivo_falla = 'clima', en_sitio_en = now(), finalizada_en = now() WHERE id = $1", ordenID)
	r := tec.pedir(http.MethodGet, "/api/v1/campo/cambios?ruta=0", nil)
	ruta, _ := r.cuerpo["ruta"].(map[string]any)
	if ruta == nil || len(ruta["ordenIds"].([]any)) != 1 || ruta["trazo"] == nil || r.cuerpo["fecha"] == nil {
		t.Fatalf("con la orden terminada: %s", r.crudo)
	}
	if p := ruta["paradas"].([]any)[0].(map[string]any); p["distanciaM"] != 0.0 || p["viajeSeg"] != 0.0 {
		t.Fatalf("un tramo de 0 viaja como 0: %+v", p)
	}

	// Una parada pasa a otro técnico: ni la parada ni el recorrido que pasa por su casa.
	otro := entrar(t, srv.URL, "tecnico")
	var ajena int64
	if err := pool.QueryRow(ctx, `INSERT INTO campo.ordenes (tipo_id, tecnico_id, direccion, estado, programada_inicio, programada_fin)
		SELECT id, $1, 'Zona 2', 'programada', now(), now() + interval '1 hour' FROM campo.tipos_orden WHERE codigo = 'visita' RETURNING id`, otro.id).Scan(&ajena); err != nil {
		t.Fatal(err)
	}
	ejecutar(`INSERT INTO agenda.ruta_paradas (ruta_id, posicion, orden_id, duracion_min, llegada_estimada, salida_estimada)
		VALUES ($1, 2, $2, 30, now(), now())`, rutaID, ajena)
	r = tec.pedir(http.MethodGet, "/api/v1/campo/cambios?ruta=0", nil)
	ruta, _ = r.cuerpo["ruta"].(map[string]any)
	if ruta == nil || len(ruta["ordenIds"].([]any)) != 1 || ruta["trazo"] != nil || ruta["trazoRetirado"] != true {
		t.Fatalf("con una parada reasignada: %s", r.crudo)
	}
}
