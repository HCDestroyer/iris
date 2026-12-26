package argos_test

import (
	_ "embed"
	"encoding/json"
	"net/http"
	"testing"
)

// Lo que respondió un Argos real (26 dic 2026, contrato 0.20.1) conectado a otros dos, tal cual: el
// mismo cliente 5 en Sur (dos empresas) y en Este, uno sin datos, los rechazos y un servidor apagado. Los
// datos son inventados. El simulado de directorio_test.go está escrito a mano; esto fija la forma real.
//
//go:embed testdata/directorio_argos_real.json
var directorioReal []byte

func TestDirectorioConRespuestasDeArgosReal(t *testing.T) {
	var real map[string]json.RawMessage
	if err := json.Unmarshal(directorioReal, &real); err != nil {
		t.Fatal(err)
	}
	x := nuevoDirectorio(t)
	sup := x.usuario("supervisor")
	responde := func(status int, buscar, leer string) {
		x.argos.con(func() {
			x.argos.rutaDirectorio = func(w http.ResponseWriter, r *http.Request) {
				cuerpo, s := real["servidores"], http.StatusOK
				switch r.URL.Path {
				case "/api/v1/directorio/buscar":
					cuerpo = real[buscar]
				case "/api/v1/directorio/clientes/leer":
					cuerpo, s = real[leer], status
				}
				w.Header().Set("Content-Type", "application/json")
				if s >= 400 {
					w.Header().Set("Content-Type", "application/problem+json")
				}
				w.WriteHeader(s)
				_, _ = w.Write(cuerpo)
			}
		})
	}
	const este, sur = "01a2b21c-ae6f-78fa-bcdc-188f486642f0", "01a2b21c-9b56-76db-84da-73bca86024b2"
	leer := func(uid string, empresa, cliente int, nivel string) respuesta {
		return sup.pedir("POST", "/api/v1/directorio/clientes/leer", map[string]any{"servidorUid": uid, "empresaId": empresa, "clienteId": cliente, "nivel": nivel})
	}

	responde(200, "buscar", "servicios")
	r := sup.pedir("GET", "/api/v1/directorio/servidores", nil)
	if r.status != 200 || r.cuerpo["disponible"] != true || len(r.cuerpo["servidores"].([]any)) != 2 {
		t.Fatalf("servidores (sin el propio): %d %s", r.status, r.crudo)
	}
	r = sup.pedir("POST", "/api/v1/directorio/buscar", map[string]any{"q": "juan"})
	filas, _ := r.cuerpo["data"].([]any)
	if r.status != 200 || r.cuerpo["completa"] != true || len(filas) != 3 {
		t.Fatalf("buscar: %d %s", r.status, r.crudo)
	}
	grupos := 0
	for _, f := range filas {
		m := f.(map[string]any)
		for _, campo := range []string{"codigo", "nombre", "tipo", "estadoGeneral", "zona", "telefonoFinal", "coincidencia"} {
			if m[campo] == nil {
				t.Errorf("la búsqueda perdió %s: %v", campo, m)
			}
		}
		if m["grupoTipo"] == "misma_ficha" {
			grupos++
		}
		if m["servidorUid"] == este && m["municipio"] != nil {
			t.Errorf("municipio null de Este: %v", m)
		}
	}
	if grupos != 2 {
		t.Errorf("las dos filas de la misma ficha de Sur: %d", grupos)
	}

	r = leer(sur, 1, 5, "servicios")
	servicios, _ := r.cuerpo["servicios"].([]any)
	if r.status != 200 || len(servicios) != 1 {
		t.Fatalf("leer servicios: %d %s", r.status, r.crudo)
	}
	for _, campo := range []string{"telefono", "movil", "correo", "direccion", "referencia", "zona", "municipio"} {
		if r.cuerpo[campo] == nil {
			t.Errorf("la ficha perdió %s", campo)
		}
	}
	for _, campo := range []string{"codigo", "tipo", "estado", "plan", "direccion", "desde"} {
		if servicios[0].(map[string]any)[campo] == nil {
			t.Errorf("el servicio perdió %s", campo)
		}
	}
	responde(200, "buscar", "basica")
	if r = leer(sur, 2, 5, "basica"); r.status != 200 || r.cuerpo["servicios"] != nil {
		t.Errorf("leer basica: %d %s", r.status, r.crudo)
	}
	responde(200, "buscar", "sin_datos")
	if r = leer(sur, 1, 3, "servicios"); r.status != 200 || r.cuerpo["telefono"] != nil || r.cuerpo["zona"] != nil || r.cuerpo["estadoGeneral"] != "retirado" {
		t.Errorf("leer sin datos: %d %s", r.status, r.crudo)
	}

	for _, c := range []struct {
		clave  string
		argos  int
		iris   int
		codigo string
	}{
		{"no_encontrado", 404, 404, "cliente_externo_no_encontrado"},
		{"fuera_de_empresa", 404, 404, "cliente_externo_fuera_de_empresa"},
		{"nivel", 403, 403, "directorio_nivel_no_permitido"},
		{"no_disponible", 503, 503, "directorio_servidor_sin_respuesta"},
	} {
		responde(c.argos, "buscar", c.clave)
		leer(este, 1, 5, "basica").problema(t, c.iris, c.codigo)
	}
	responde(200, "buscar_con_caido", "basica")
	r = sup.pedir("POST", "/api/v1/directorio/buscar", map[string]any{"q": "juan"})
	if s := r.cuerpo["servidores"].([]any)[0].(map[string]any); r.cuerpo["completa"] != false || s["estado"] != "sin_respuesta" || s["resultados"] != nil {
		t.Errorf("con Este apagado: %s", r.crudo)
	}
}
