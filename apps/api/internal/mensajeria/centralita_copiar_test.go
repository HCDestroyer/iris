package mensajeria_test

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
)

// Copiar la conexión de la centralita de otra empresa (varias empresas con la misma Issabel): el
// servidor crea la de la empresa activa con host, puerto, usuario, huella y la contraseña vuelta a
// cifrar; la contraseña no sale en ninguna respuesta, auditoría ni evento, y la de origen no cambia.
func TestCentralitaCopiarConexionDeOtraEmpresa(t *testing.T) {
	x := nuevoBancoCentralita(t)
	x.conectar() // la de la empresa 1
	x.sql(`INSERT INTO nucleo.empresas (id, nombre, origen) VALUES (3, 'Empresa 3', 'argos') ON CONFLICT DO NOTHING`)
	origenAntes := x.fotoCentralita(1)

	// Una persona que opera en las tres empresas y trabaja en la 2.
	dos := x.persona([]int64{1, 2, 3}, rolPropio(x.bandeja, "centralita.configurar", "centralita.asignar_extension"))
	dos.empresa = 2
	// Quien solo opera en la 2 no puede copiar de la 1 (y ni la ve como opción).
	soloDos := x.persona([]int64{2}, rolPropio(x.bandeja, "centralita.configurar"))
	soloDos.empresa = 2
	// El admin global (empresas.todas) opera en todas las registradas aunque solo tenga la 2 asignada.
	global := x.persona([]int64{2}, rolBase("admin"))
	global.empresa = 2
	// Quien opera en las dos pero no configura la centralita.
	ventas := x.persona([]int64{1, 2}, rolBase("ventas"))
	ventas.empresa = 2

	// Las opciones: la de la empresa 1, sin contraseña ni huella.
	r := x.api(dos, http.MethodGet, "/centralitas/copiables", nil)
	x.exigir(r, http.StatusOK)
	datos, _ := r.cuerpo["data"].([]any)
	if len(datos) != 1 {
		t.Fatalf("copiables: %v", r.cuerpo)
	}
	o := datos[0].(map[string]any)
	if o["empresaId"] != float64(1) || o["host"] != "127.0.0.1" || o["usuario"] != "iris_lectura" || o["empresaNombre"] != "Empresa 1" {
		t.Fatalf("opción de copia: %v", o)
	}
	if strings.Contains(fmt.Sprint(r.cuerpo), secretoAMI) || strings.Contains(fmt.Sprint(r.cuerpo), x.ami.Huella()) {
		t.Fatal("las opciones de copia traen la contraseña o la huella")
	}
	r = x.api(soloDos, http.MethodGet, "/centralitas/copiables", nil)
	x.exigir(r, http.StatusOK)
	if d, _ := r.cuerpo["data"].([]any); len(d) != 0 {
		t.Fatalf("quien no opera en la empresa 1 la ve como opción: %v", r.cuerpo)
	}
	x.exigir(x.api(ventas, http.MethodGet, "/centralitas/copiables", nil), http.StatusForbidden)
	r = x.api(global, http.MethodGet, "/centralitas/copiables", nil)
	x.exigir(r, http.StatusOK)
	if d, _ := r.cuerpo["data"].([]any); len(d) != 1 {
		t.Fatalf("el admin global no ve la de la empresa 1: %v", r.cuerpo)
	}

	// Permisos: sin operar en la de origen, 403; sin centralita.configurar, 403; la misma empresa, 422.
	x.exigir(x.api(soloDos, http.MethodPost, "/centralitas/copiar-desde/1", map[string]any{}), http.StatusForbidden)
	x.exigir(x.api(ventas, http.MethodPost, "/centralitas/copiar-desde/1", map[string]any{}), http.StatusForbidden)
	x.exigirProblema(x.api(dos, http.MethodPost, "/centralitas/copiar-desde/2", map[string]any{}), http.StatusUnprocessableEntity, "copia_misma_empresa")
	// La empresa de origen sin centralita: 404 (y no crea nada).
	x.exigir(x.api(dos, http.MethodPost, "/centralitas/copiar-desde/3", map[string]any{}), http.StatusNotFound)
	if n := x.centralitasDe(2); n != 0 {
		t.Fatalf("un intento rechazado creó %d centralitas", n)
	}

	// La copia.
	r = x.api(dos, http.MethodPost, "/centralitas/copiar-desde/1", map[string]any{"nombre": "Oficina de la empresa 2"})
	x.exigir(r, http.StatusCreated)
	nueva := int64(r.cuerpo["id"].(float64))
	if nueva == x.id || r.cuerpo["nombre"] != "Oficina de la empresa 2" || r.cuerpo["host"] != "127.0.0.1" || r.cuerpo["usuario"] != "iris_lectura" ||
		r.cuerpo["huellaTls"] != x.ami.Huella() || r.cuerpo["activa"] != false || r.cuerpo["estado"] != "desactivada" || r.cuerpo["secretoGuardadoEn"] == nil || r.cuerpo["probadaEn"] != nil {
		t.Fatalf("copia: %v", r.cuerpo)
	}
	if strings.Contains(fmt.Sprint(r.cuerpo), secretoAMI) {
		t.Fatal("la respuesta trae la contraseña")
	}
	if n := x.centralitasDe(2); n != 1 {
		t.Fatalf("la empresa 2 tiene %d centralitas", n)
	}
	// Una segunda copia: 409.
	x.exigirProblema(x.api(dos, http.MethodPost, "/centralitas/copiar-desde/1", map[string]any{}), http.StatusConflict, "centralita_existente")
	// Se lee desde la empresa 2 y no se mezcla con la de la 1.
	r = x.api(dos, http.MethodGet, "/centralita", nil)
	x.exigir(r, http.StatusOK)
	if c, _ := r.cuerpo["centralita"].(map[string]any); c == nil || int64(c["id"].(float64)) != nueva {
		t.Fatalf("la centralita de la empresa 2: %v", r.cuerpo)
	}
	// Ya no es opción copiar a donde ya hay: la lista de la empresa 1 no ofrece la propia ni la recién copiada a sí misma.
	soloUno := x.persona([]int64{1}, rolPropio(x.bandeja, "centralita.configurar"))
	soloUno.empresa = 1
	r = x.api(soloUno, http.MethodGet, "/centralitas/copiables", nil)
	x.exigir(r, http.StatusOK)
	if d, _ := r.cuerpo["data"].([]any); len(d) != 0 {
		t.Fatalf("quien solo opera en la empresa 1 no tiene de dónde copiar: %v", r.cuerpo)
	}

	// La contraseña se copió bien: la centralita nueva entra al AMI con ella (descifra con su propia fila).
	var cif, cifOrigen []byte
	if err := x.bd.QueryRow(x.ctx, `SELECT secreto_cifrado FROM mensajeria.centralitas WHERE id = $1`, nueva).Scan(&cif); err != nil || strings.Contains(string(cif), secretoAMI) {
		t.Fatalf("el secreto de la copia no está cifrado: %v", err)
	}
	if err := x.bd.QueryRow(x.ctx, `SELECT secreto_cifrado FROM mensajeria.centralitas WHERE id = $1`, x.id).Scan(&cifOrigen); err != nil || string(cif) == string(cifOrigen) {
		t.Fatal("la copia reutiliza el mismo cifrado que la de origen (no está atado a su fila)")
	}
	r = x.api(dos, http.MethodPost, fmt.Sprintf("/centralitas/%d/probar", nueva), map[string]any{})
	x.exigir(r, http.StatusOK)
	if r.cuerpo["estado"] != "ok" {
		t.Fatalf("probar la copia: %v", r.cuerpo)
	}

	// La de origen queda igual.
	if despues := x.fotoCentralita(1); despues != origenAntes {
		t.Fatalf("la centralita de origen cambió:\nantes   %s\ndespués %s", origenAntes, despues)
	}

	// Auditada, con su evento, y la contraseña no sale en ninguna parte.
	var n int
	if err := x.bd.QueryRow(x.ctx, `SELECT count(*) FROM auditoria.acciones WHERE accion = 'centralita.copiar' AND resultado = 'ok' AND empresa_id = 2
		AND entidad_id = $1 AND entrada->'auditoria'->>'copiada_de_empresa_id' = '1'`, fmt.Sprint(nueva)).Scan(&n); err != nil || n != 1 {
		t.Fatalf("auditoría de la copia: %d %v", n, err)
	}
	var origen string
	if err := x.bd.QueryRow(x.ctx, `SELECT payload->>'origen' || ':' || (payload->>'origen_empresa_id') FROM integracion.outbox
		WHERE evento = 'centralita.creada' AND (payload->>'centralita_id')::bigint = $1`, nueva).Scan(&origen); err != nil || origen != "copia:1" {
		t.Fatalf("evento de la copia: %q %v", origen, err)
	}
	for _, q := range []string{`SELECT count(*) FROM auditoria.acciones WHERE entrada::text LIKE '%' || $1 || '%' OR error::text LIKE '%' || $1 || '%'`,
		`SELECT count(*) FROM auditoria.cambios WHERE antes::text LIKE '%' || $1 || '%' OR despues::text LIKE '%' || $1 || '%'`,
		`SELECT count(*) FROM integracion.outbox WHERE payload::text LIKE '%' || $1 || '%'`} {
		if err := x.bd.QueryRow(x.ctx, q, secretoAMI).Scan(&n); err != nil || n != 0 {
			t.Fatalf("el secreto apareció (%d) en %s: %v", n, q, err)
		}
	}
}

// fotoCentralita resume la fila de la empresa (para comprobar que no cambió).
func (x *bancoCentralita) fotoCentralita(empresa int64) string {
	x.t.Helper()
	var s string
	if err := x.bd.QueryRow(x.ctx, `SELECT row_to_json(c)::text FROM mensajeria.centralitas c WHERE empresa_id = $1`, empresa).Scan(&s); err != nil {
		x.t.Fatal(err)
	}
	return s
}

func (x *bancoCentralita) centralitasDe(empresa int64) int {
	x.t.Helper()
	var n int
	if err := x.bd.QueryRow(x.ctx, `SELECT count(*) FROM mensajeria.centralitas WHERE empresa_id = $1`, empresa).Scan(&n); err != nil {
		x.t.Fatal(err)
	}
	return n
}
