package mensajeria_test

import (
	"fmt"
	"net/http"
	"testing"
	"time"
)

// El historial de la centralita (pantalla «Historial de llamadas»): todas las de la empresa, con
// filtros, cursor y permisos.
func TestCentralitaHistorialDeLlamadas(t *testing.T) {
	x := nuevoBancoCentralita(t)
	x.conectar()
	x.asignar(x.agente, "201")
	cliente := x.clienteConMovil(movilUnico(), "Marta Historial Solís")
	ins := func(ext, direccion, numero, estado string, hace time.Duration, cli *int64, seg *int32) string {
		var id string
		err := x.bd.QueryRow(x.ctx, `INSERT INTO mensajeria.llamadas (id, empresa_id, origen, centralita_id, id_externo, direccion, numero, cliente_id, coincidencias,
			estado, extension, sono_en, suena_hasta, terminada_en, duracion_seg, motivo_fin)
			VALUES (gen_random_uuid(), 1, 'centralita', $1, gen_random_uuid()::text, $2, $3, $4, 0, $5, $6, now() - $7::interval, now(), now(), $8,
			CASE WHEN $5 = 'perdida' THEN 'nadie_contesto' END) RETURNING id`,
			x.id, direccion, numero, cli, estado, ext, fmt.Sprintf("%d seconds", int(hace.Seconds())), seg).Scan(&id)
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	seg := int32(95)
	nueva := ins("201", "entrante", "+50255501111", "terminada", time.Hour, &cliente, &seg)
	perdida := ins("202", "entrante", "+50255502222", "perdida", 2*time.Hour, nil, nil)
	saliente := ins("201", "saliente", "+50255503333", "terminada", 3*time.Hour, &cliente, &seg)
	vieja := ins("201", "entrante", "+50255504444", "terminada", 72*time.Hour, nil, &seg)
	ids := func(q string) []string {
		t.Helper()
		r := x.api(x.admin, http.MethodGet, "/centralitas/llamadas?todas=true"+q, nil)
		x.exigir(r, http.StatusOK)
		var out []string
		for _, f := range r.cuerpo["data"].([]any) {
			out = append(out, f.(map[string]any)["id"].(string))
		}
		return out
	}
	igual := func(q string, quiero ...string) {
		t.Helper()
		if got := ids(q); fmt.Sprint(got) != fmt.Sprint(quiero) {
			t.Fatalf("%s: %v, quería %v", q, got, quiero)
		}
	}
	igual("", nueva, perdida, saliente, vieja)
	igual("&direccion=saliente", saliente)
	igual("&estado=perdida", perdida)
	igual("&estado=terminada&direccion=entrante", nueva, vieja)
	igual("&estado=en_curso")
	igual("&extension=202", perdida)
	igual("&buscar=5550333", saliente)
	igual("&buscar=%2B502%205550-2222", perdida)
	igual("&buscar=historial", nueva, saliente) // por el nombre del cliente (el admin ve clientes)
	gt, err := time.LoadLocation("America/Guatemala")
	if err != nil {
		t.Fatal(err)
	}
	ayer := time.Now().In(gt).AddDate(0, 0, -1).Format(time.DateOnly)
	igual("&hasta="+time.Now().In(gt).AddDate(0, 0, -2).Format(time.DateOnly), vieja)
	if got := ids("&desde=" + ayer); len(got) < 1 || got[len(got)-1] == vieja {
		t.Fatalf("desde ayer no debe traer la de hace 3 días: %v", got)
	}
	// Cursor: de a dos, sin repetir ni saltar.
	r := x.api(x.admin, http.MethodGet, "/centralitas/llamadas?todas=true&limit=2", nil)
	x.exigir(r, http.StatusOK)
	if r.cuerpo["nextCursor"] == nil || len(r.cuerpo["data"].([]any)) != 2 {
		t.Fatalf("primera página: %v", r.cuerpo)
	}
	r = x.api(x.admin, http.MethodGet, "/centralitas/llamadas?todas=true&limit=2&cursor="+r.cuerpo["nextCursor"].(string), nil)
	x.exigir(r, http.StatusOK)
	if d := r.cuerpo["data"].([]any); len(d) != 2 || d[0].(map[string]any)["id"] != saliente || d[1].(map[string]any)["id"] != vieja || r.cuerpo["nextCursor"] != nil {
		t.Fatalf("segunda página: %v", r.cuerpo)
	}
	// Entradas malas: 422. Quien solo atiende llamadas (sin administrar la centralita): 403.
	x.exigir(x.api(x.admin, http.MethodGet, "/centralitas/llamadas?todas=true&buscar=12", nil), http.StatusUnprocessableEntity)
	x.exigir(x.api(x.admin, http.MethodGet, "/centralitas/llamadas?todas=true&desde=2026-12-10&hasta=2026-12-01", nil), http.StatusUnprocessableEntity)
	x.exigir(x.api(x.admin, http.MethodGet, "/centralitas/llamadas?todas=true&direccion=interna", nil), http.StatusUnprocessableEntity)
	x.exigir(x.api(x.agente, http.MethodGet, "/centralitas/llamadas?todas=true", nil), http.StatusForbidden)

	// La búsqueda por nombre solo encuentra clientes de la empresa: el de otra empresa (el clienteId de
	// la llamada quedó de antes) no sirve de oráculo. Un cliente sin servicios (sin empresa) sí.
	otro := x.clienteConMovil(movilUnico(), "Oraculo Otra Empresa")
	x.sql(`UPDATE integracion.argos_clientes SET empresa_id = 2, empresas = '{2}' WHERE id = $1`, otro)
	oraculo := ins("203", "entrante", "+50255505555", "terminada", 96*time.Hour, &otro, &seg)
	igual("&buscar=oraculo")
	x.sql(`UPDATE integracion.argos_clientes SET empresa_id = 0, empresas = '{}', sin_servicios = true WHERE id = $1`, otro)
	igual("&buscar=oraculo", oraculo)
}
