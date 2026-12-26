package mensajeria_test

import (
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// Decisión del PM (auditoría multiempresa M2): prestar un número de WhatsApp a otra empresa, revocar
// el préstamo y pasarle conversaciones es solo de administración (canales.prestar), y como copiar la
// centralita, solo para quien opera en las dos empresas: la dueña y la que lo recibe. Las opciones
// solo listan las empresas de quien presta (contratos/conversaciones.md §15.3).
func TestPrestamoSoloAdministradoresDeLasDosEmpresas(t *testing.T) {
	p := nuevoPrestamo(t) // el admin global le prestó el número a la 2 (soporte y avisos)
	if _, err := p.bd.Exec(p.ctx, `INSERT INTO nucleo.empresas (id, nombre, origen) VALUES (3, 'Empresa 3', 'argos') ON CONFLICT DO NOTHING`); err != nil {
		t.Fatal(err)
	}
	r := p.api(p.sup2, http.MethodPost, "/colas", map[string]any{"nombre": "Soporte Tres " + pruebas.Unico()})
	p.exigir(r, http.StatusCreated)
	// La cola es de la 2: se mueve a la 3 para tener una cola de la 3 (el oráculo de colas).
	cola3 := int64(r.cuerpo["id"].(float64))
	if _, err := p.bd.Exec(p.ctx, `UPDATE mensajeria.colas SET empresa_id = 3 WHERE id = $1`, cola3); err != nil {
		t.Fatal(err)
	}
	// Un administrador de las empresas 1 y 2 (rol propio, sin empresas.todas), trabajando en la 1.
	permisos := []string{"canales.prestar", "canales.configurar", "conversaciones.ver", "conversaciones.supervisar"}
	adm12 := p.persona([]int64{1, 2}, rolPropio(p.bandeja, permisos...))
	adm12.empresa = 1
	// El mismo, solo de la 1.
	adm1 := p.persona([]int64{1}, rolPropio(p.bandeja, permisos...))
	adm1.empresa = 1

	opciones := func(quien persona) []int64 {
		t.Helper()
		o := p.api(quien, http.MethodGet, fmt.Sprintf("/canales/%d/prestamos/opciones", p.canal.ID), nil)
		p.exigir(o, http.StatusOK)
		ids := []int64{}
		for _, e := range o.cuerpo["empresas"].([]any) {
			ids = append(ids, int64(e.(map[string]any)["id"].(float64)))
		}
		return ids
	}
	prestamosA := func(empresa int64) (int, bool) {
		t.Helper()
		var n int
		var activo bool
		_ = p.bd.QueryRow(p.ctx, `SELECT count(*) OVER (), activo FROM mensajeria.canal_prestamos WHERE canal_id = $1 AND empresa_id = $2`,
			p.canal.ID, empresa).Scan(&n, &activo)
		return n, activo
	}
	version := func(empresa int64) any {
		t.Helper()
		for _, x := range p.api(adm12, http.MethodGet, fmt.Sprintf("/canales/%d/prestamos", p.canal.ID), nil).cuerpo["data"].([]any) {
			if pr := x.(map[string]any); pr["empresaId"] == float64(empresa) {
				return pr["version"]
			}
		}
		t.Fatalf("sin préstamo a la %d", empresa)
		return nil
	}

	// 1. Un supervisor de la dueña (canales.configurar, sin canales.prestar): 403 en todo.
	p.exigir(p.api(p.supervisor, http.MethodGet, fmt.Sprintf("/canales/%d/prestamos/opciones", p.canal.ID), nil), http.StatusForbidden)
	p.exigir(p.api(p.supervisor, http.MethodPost, fmt.Sprintf("/canales/%d/prestamos", p.canal.ID), map[string]any{"empresaId": 3, "usos": []string{"soporte"}}),
		http.StatusForbidden)
	p.exigir(p.api(p.supervisor, http.MethodPost, fmt.Sprintf("/canales/%d/prestamos/2/revocar", p.canal.ID), map[string]any{"version": version(2),
		"motivo": "Ya tienen su propio número"}), http.StatusForbidden)
	n := numeroCliente()
	p.texto(n, "wamid.pa1-"+pruebas.Unico(), "Hola")
	c, e, _ := p.convDe(n)
	if e != 1 {
		t.Fatalf("no fue a la dueña: %d", e)
	}
	d := p.api(p.supervisor, http.MethodGet, fmt.Sprintf("/conversaciones/%d", c), nil)
	p.exigir(p.api(p.supervisor, http.MethodPost, fmt.Sprintf("/conversaciones/%d/pasar-empresa", c), map[string]any{"version": d.cuerpo["version"], "empresaId": 2}),
		http.StatusForbidden)
	p.exigir(p.api(p.supervisor, http.MethodGet, fmt.Sprintf("/conversaciones/%d/empresas-destino", c), nil), http.StatusForbidden)
	if cuantos, _ := prestamosA(3); cuantos != 0 {
		t.Fatal("el supervisor prestó el número a la 3")
	}
	if _, e, _ := p.convDe(n); e != 1 {
		t.Fatal("el supervisor pasó la conversación")
	}

	// 2. Las opciones: solo las empresas de quien presta (ni el nombre ni las colas de la 3).
	if ids := opciones(adm12); fmt.Sprint(ids) != "[2]" {
		t.Fatalf("opciones del admin de la 1 y la 2: %v", ids)
	}
	o := p.api(adm12, http.MethodGet, fmt.Sprintf("/canales/%d/prestamos/opciones", p.canal.ID), nil)
	if s := cadena(o.cuerpo); strings.Contains(s, "Empresa 3") || strings.Contains(s, "Soporte Tres") {
		t.Fatalf("las opciones dejan ver la empresa 3: %s", s)
	}
	if ids := opciones(adm1); len(ids) != 0 {
		t.Fatalf("opciones del admin de solo la 1: %v", ids)
	}
	if ids := opciones(p.adminPrestamo()); !strings.Contains(fmt.Sprint(ids), "2") || !strings.Contains(fmt.Sprint(ids), "3") {
		t.Fatalf("opciones del admin global: %v", ids)
	}

	// 3. Un admin sin acceso a la empresa destino: 403, antes de mirar la empresa o la cola (no confirma
	// que existan: con una cola de la 3 o una empresa que no existe, la misma respuesta).
	for _, cuerpo := range []map[string]any{
		{"empresaId": 3, "usos": []string{"soporte"}},
		{"empresaId": 3, "usos": []string{"soporte"}, "colaId": cola3},
		{"empresaId": 3, "usos": []string{"soporte"}, "colaId": cola3 + 100000},
		{"empresaId": 987654, "usos": []string{"soporte"}},
	} {
		r := p.api(adm12, http.MethodPost, fmt.Sprintf("/canales/%d/prestamos", p.canal.ID), cuerpo)
		p.exigir(r, http.StatusForbidden)
		if strings.Contains(cadena(r.cuerpo), "Empresa 3") {
			t.Fatalf("el 403 nombra la empresa: %v", r.cuerpo)
		}
	}
	if cuantos, _ := prestamosA(3); cuantos != 0 {
		t.Fatal("se prestó a la 3 sin operar en ella")
	}
	// Con el préstamo a la 3 (lo hace el admin global), ese admin no le pasa conversaciones, la 3 no le
	// sale como destino y en la lista de préstamos no ve su nombre ni el de su cola (solo el id).
	p.exigir(p.api(p.adminPrestamo(), http.MethodPost, fmt.Sprintf("/canales/%d/prestamos", p.canal.ID), map[string]any{"empresaId": 3, "usos": []string{"soporte"},
		"colaId": cola3}), http.StatusOK)
	d = p.api(adm12, http.MethodGet, fmt.Sprintf("/conversaciones/%d", c), nil)
	p.exigir(p.api(adm12, http.MethodPost, fmt.Sprintf("/conversaciones/%d/pasar-empresa", c), map[string]any{"version": d.cuerpo["version"], "empresaId": 3}),
		http.StatusForbidden)
	if _, e, _ := p.convDe(n); e != 1 {
		t.Fatal("pasó la conversación a la 3 sin operar en ella")
	}
	ed := p.api(adm12, http.MethodGet, fmt.Sprintf("/conversaciones/%d/empresas-destino", c), nil)
	p.exigir(ed, http.StatusOK)
	if s := cadena(ed.cuerpo); !strings.Contains(s, `"empresaId":2`) || strings.Contains(s, `"empresaId":3`) {
		t.Fatalf("destinos del admin de la 1 y la 2: %s", s)
	}
	lista := func(quien persona) map[float64]map[string]any {
		t.Helper()
		l := p.api(quien, http.MethodGet, fmt.Sprintf("/canales/%d/prestamos", p.canal.ID), nil)
		p.exigir(l, http.StatusOK)
		por := map[float64]map[string]any{}
		for _, x := range l.cuerpo["data"].([]any) {
			pr := x.(map[string]any)
			por[pr["empresaId"].(float64)] = pr
		}
		return por
	}
	for _, quien := range []persona{adm12, p.supervisor} {
		l := lista(quien)
		if l[3] == nil || l[3]["empresaNombre"] != "Otra empresa" || l[3]["colaNombre"] != nil || l[3]["colaId"] != float64(cola3) {
			t.Fatalf("préstamo a la 3 visto sin operar en ella: %v", l[3])
		}
		if s := fmt.Sprint(l); strings.Contains(s, "Empresa 3") || strings.Contains(s, "Soporte Tres") {
			t.Fatalf("la lista deja ver la empresa 3: %s", s)
		}
	}
	if l := lista(adm12); l[2]["empresaNombre"] != "Empresa 2" || l[2]["colaNombre"] == nil {
		t.Fatalf("préstamo a la 2 (opera en ella): %v", l[2])
	}
	if l := lista(p.adminPrestamo()); l[3]["empresaNombre"] != "Empresa 3" || l[3]["colaNombre"] == nil {
		t.Fatalf("préstamo a la 3 visto por el admin global: %v", l[3])
	}
	// Revocar protege a la dueña: basta canales.prestar en ella, aunque no opere en la 3 (y la respuesta
	// tampoco dice su nombre).
	r = p.api(adm12, http.MethodPost, fmt.Sprintf("/canales/%d/prestamos/3/revocar", p.canal.ID), map[string]any{"version": version(3),
		"motivo": "Ya tienen su propio número"})
	p.exigir(r, http.StatusOK, "estado", "revocado", "empresaNombre", "Otra empresa")
	if _, activo := prestamosA(3); activo {
		t.Fatal("el préstamo a la 3 sigue activo")
	}

	// 4. Con acceso a las dos: cambia el préstamo, pasa la conversación y revoca.
	p.exigir(p.api(adm12, http.MethodPost, fmt.Sprintf("/canales/%d/prestamos", p.canal.ID), map[string]any{"empresaId": 2, "usos": []string{"soporte"},
		"colaId": p.cola2, "version": version(2)}), http.StatusOK, "estado", "activo")
	d = p.api(adm12, http.MethodGet, fmt.Sprintf("/conversaciones/%d", c), nil)
	p.exigir(p.api(adm12, http.MethodPost, fmt.Sprintf("/conversaciones/%d/pasar-empresa", c), map[string]any{"version": d.cuerpo["version"], "empresaId": 2}),
		http.StatusOK)
	if _, e, _ := p.convDe(n); e != 2 {
		t.Fatalf("la conversación no pasó a la 2: %d", e)
	}
	p.exigir(p.api(adm12, http.MethodPost, fmt.Sprintf("/canales/%d/prestamos/2/revocar", p.canal.ID), map[string]any{"version": version(2),
		"motivo": "Ya tienen su propio número"}), http.StatusOK, "estado", "revocado")
}
