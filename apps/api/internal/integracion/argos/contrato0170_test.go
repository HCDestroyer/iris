package argos_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/HCDestroyer/iris/apps/api/internal/integracion/argos"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// Contrato 0.17.0 §4.3: capacidades.iptv de GET /integraciones/iris/estado se guarda en el conector y
// dice quién entrega las credenciales de TV por empresa. Una empresa sin fila o con un valor que esta
// versión no conoce cuenta como ninguno; sin la marca (Argos < 0.17.0) no hay bloque de TV.
func TestCapacidadesIPTV(t *testing.T) {
	e := nuevoEntorno(t)
	e.argos.con(func() { e.argos.version = "1.50.0" })
	_, id, _ := e.conectado()
	ctx := pruebas.ContextoSistema(e.pool)
	informar := func() {
		t.Helper()
		if _, err := e.mod.InformarContrato.Ejecutar(ctx, id); err != nil {
			t.Fatal(err)
		}
	}
	entrega := func(empresa int64) (string, bool) {
		t.Helper()
		v, con, err := e.mod.EntregaCredencialesIPTV(context.Background(), e.pool, empresa)
		if err != nil {
			t.Fatal(err)
		}
		return v, con
	}

	// Argos anterior a la 0.17.0: sin capacidades.iptv, Iris no ofrece la TV.
	informar()
	if v, con := entrega(1); con || v != "" {
		t.Fatalf("sin la marca: %q %v", v, con)
	}

	e.argos.con(func() {
		e.argos.capacidades = map[string]any{
			"aprovisionamiento": []any{map[string]any{"empresa_id": 1, "ftth": true, "wireless": false, "tr069": false}},
			"iptv": []any{
				map[string]any{"empresa_id": 1, "entrega_credenciales": "iris"},
				map[string]any{"empresa_id": 2, "entrega_credenciales": "argos"},
				map[string]any{"empresa_id": 3, "entrega_credenciales": "por_sms"},
			},
		}
	})
	informar()
	for _, c := range []struct {
		empresa int64
		quiere  string
	}{{1, argos.EntregaIPTVIris}, {2, argos.EntregaIPTVArgos}, {3, argos.EntregaIPTVNinguno}, {4, argos.EntregaIPTVNinguno}} {
		if v, con := entrega(c.empresa); !con || v != c.quiere {
			t.Errorf("empresa %d: %q %v, quiere %q", c.empresa, v, con, c.quiere)
		}
	}
	// Las otras capacidades se siguen guardando junto con la nueva.
	if n := e.contar(`SELECT count(*) FROM integracion.conectores WHERE id = $1 AND capacidades_aprovisionamiento IS NOT NULL
		AND capacidades_equipos IS NULL AND jsonb_array_length(capacidades_iptv) = 3`, id); n != 1 {
		t.Fatalf("capacidades guardadas: %d", n)
	}

	// Una lista vacía es la marca presente sin filas: todas las empresas en ninguno.
	e.argos.con(func() { e.argos.capacidades = map[string]any{"iptv": []any{}} })
	informar()
	if v, con := entrega(1); !con || v != argos.EntregaIPTVNinguno {
		t.Fatalf("lista vacía: %q %v", v, con)
	}
	// Argos vuelve a una versión sin la marca: null otra vez.
	e.argos.con(func() { e.argos.capacidades = map[string]any{"aprovisionamiento": []any{}} })
	informar()
	if _, con := entrega(1); con {
		t.Fatal("sin la marca después de tenerla: sigue ofreciendo la TV")
	}
}

// Contrato 0.17.0 §12.2: GET /aprovisionamientos/:id con el paso Nodo trae tipo, el bloque iptv (nunca
// la contraseña) y codigo_nodo solo con nodo_rechazo; el paso iptv se acepta en pasos[].
func TestAprovisionamientoPasoNodo(t *testing.T) {
	e := nuevoEntorno(t)
	e.argos.con(func() {
		e.argos.version = "1.50.0"
		e.argos.aprovs = map[string]string{
			"7001": `{"aprovisionamiento_id":7001,"servicio_id":4410,"estado":"fallido","tipo":"iptv","causa":"nodo_rechazo",
				"codigo_nodo":"iptv_usuario_ocupado","reintentable":false,"detalle":"Nodo rechazó el alta",
				"pasos":[{"paso":"ip","estado":"no_aplica"},{"paso":"activacion","estado":"no_aplica"},{"paso":"iptv","estado":"fallido"}],
				"iptv":{"usuario":"amorales","contrasena":"Secreta#2026","estado":"pendiente","equipos":[]}}`,
			"7002": `{"aprovisionamiento_id":7002,"servicio_id":4410,"estado":"fallido","tipo":"raro","causa":"nodo_no_disponible",
				"codigo_nodo":"timeout","reintentable":true,"iptv":{"usuario":"No Vale!","estado":"inventado","equipos":[{"equipo_id":1}]}}`,
			"7003": `{"aprovisionamiento_id":7003,"servicio_id":4410,"estado":"en_proceso",
				"pasos":[{"paso":"ip","estado":"hecho"},{"paso":"activacion","estado":"hecho"},{"paso":"iptv","estado":"pendiente"}]}`,
		}
	})
	e.conectado()
	ctx := pruebas.ContextoSistema(e.pool)

	a, err := e.mod.LeerAprovisionamiento(ctx, 7001)
	if err != nil {
		t.Fatal(err)
	}
	if a.Tipo == nil || *a.Tipo != "iptv" || a.Causa == nil || *a.Causa != argos.CausaNodoRechazo || a.CodigoNodo == nil ||
		*a.CodigoNodo != "iptv_usuario_ocupado" || a.IPTV == nil || a.IPTV.Usuario == nil || *a.IPTV.Usuario != "amorales" ||
		a.IPTV.Estado == nil || *a.IPTV.Estado != "pendiente" || a.IPTV.Equipos != 0 || len(a.Pasos) != 3 || a.Pasos[2].Paso != "iptv" {
		t.Fatalf("nodo_rechazo: %+v %+v", a, a.IPTV)
	}
	if crudo, _ := json.Marshal(a); strings.Contains(string(crudo), "Secreta") || strings.Contains(string(crudo), "contrasena") {
		t.Fatalf("la lectura lleva la contraseña: %s", crudo)
	}

	// nodo_no_disponible: sin codigo_nodo (solo va con nodo_rechazo); tipo, usuario y estado fuera de la
	// lista quedan en null; los equipos se cuentan.
	a, err = e.mod.LeerAprovisionamiento(ctx, 7002)
	if err != nil {
		t.Fatal(err)
	}
	if a.Tipo != nil || a.CodigoNodo != nil || *a.Causa != argos.CausaNodoNoDisponible || a.Reintentable == nil || !*a.Reintentable ||
		a.IPTV == nil || a.IPTV.Usuario != nil || a.IPTV.Estado != nil || a.IPTV.Equipos != 1 {
		t.Fatalf("nodo_no_disponible: %+v %+v", a, a.IPTV)
	}

	// En proceso con el servicio ya activo, esperando a Nodo: sin bloque iptv todavía.
	a, err = e.mod.LeerAprovisionamiento(ctx, 7003)
	if err != nil {
		t.Fatal(err)
	}
	if a.Estado != "en_proceso" || a.IPTV != nil || a.Causa != nil || len(a.Pasos) != 3 || a.Pasos[2].Estado != "pendiente" {
		t.Fatalf("en proceso esperando a Nodo: %+v", a)
	}
}

// Contrato 0.17.0: instalacion.fallida de un aprovisionamiento solo del paso Nodo (tipo iptv, el de
// reintentar-iptv o activar-instalacion con iptv) llega por el webhook real al evento interno con
// tipo, causa y codigo_nodo; sin la contraseña aunque Argos la mandara.
func TestWebhookInstalacionTipoIPTV(t *testing.T) {
	e := nuevoEntorno(t)
	_, id, secreto := e.conectado()
	ctx := pruebas.ContextoSistema(e.pool)
	e.exec(`UPDATE integracion.conectores SET contrato_remoto = '0.17.0', contrato_informado = '0.15.0', alcance_global = false,
		empresas = ARRAY[1]::bigint[] WHERE id = $1`, id)
	payload := map[string]any{"aprovisionamiento_id": 7201, "servicio_id": 4410, "empresa_id": 1, "origen_tipo": "iris_orden",
		"origen_id": "9123", "idempotency_key": "iris:aprovisionar-iptv:9123:2", "tipo": "iptv", "causa": "nodo_rechazo",
		"codigo_nodo": "iptv_usuario_ocupado", "reintentable": false, "detalle": "Usuario ocupado", "contrasena": "Secreta#2026"}
	ent := e.entranteDe(e.enviar(id, secreto, "wh-iptv-"+pruebas.Unico(), argos.EventoInstalacionFallida, payload, time.Now()))
	if r, err := e.mod.ProcesarEntrante.Ejecutar(ctx, ent); err != nil || r.Resultado != "aplicado" {
		t.Fatalf("instalacion.fallida tipo iptv: %+v %v", r, err)
	}
	if n := e.contar(`SELECT count(*) FROM integracion.outbox WHERE evento = $1 AND (payload->>'aprovisionamiento_id')::bigint = 7201
		AND payload->>'tipo' = 'iptv' AND payload->>'causa' = 'nodo_rechazo' AND payload->>'codigo_nodo' = 'iptv_usuario_ocupado'
		AND payload->>'idempotency_key' = 'iris:aprovisionar-iptv:9123:2' AND payload::text NOT LIKE '%Secreta%'`, argos.EventoInstalacionResuelta); n != 1 {
		t.Fatalf("argos.instalacion_resuelta con tipo iptv: %d", n)
	}
}
