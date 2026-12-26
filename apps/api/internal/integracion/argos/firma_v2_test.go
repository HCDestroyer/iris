package argos_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/HCDestroyer/iris/apps/api/internal/integracion/argos"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/conector"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// Contrato 0.19.0 §1.6: firma v2 de los webhooks Argos → Iris. Si llega al menos una v2, al menos una
// v2 tiene que ser válida y las v1 ya no cuentan (401 firma_invalida); sin v2, rige v1.

// enviarFirmado manda un webhook con la cabecera X-Webhook-Signature que arma firmar (cabecera id = id).
func (e *entorno) enviarFirmado(conectorID int64, id string, firmar func(ts string, cuerpo []byte) string) respuesta {
	e.t.Helper()
	cuerpo, _ := json.Marshal(map[string]any{"id": id, "evento": "cliente.actualizado", "ocurrido_en": time.Now().UTC(),
		"payload": map[string]any{"empresa_id": 1, "cliente_id": 5}})
	ts := strconv.FormatInt(time.Now().Unix(), 10)
	return e.anonimo().pedir(http.MethodPost, fmt.Sprintf("/api/v1/integraciones/argosisp/webhook/%d", conectorID), cuerpo,
		"X-Webhook-Id", id, "X-Webhook-Timestamp", ts, "X-Webhook-Signature", firmar(ts, cuerpo))
}

func TestWebhookFirmaV2(t *testing.T) {
	e := nuevoEntorno(t)
	_, id, secreto := e.conectado()
	unico := pruebas.Unico()
	v1 := func(s, _ string) func(string, []byte) string {
		return func(ts string, cuerpo []byte) string { return conector.FirmarWebhook(s, ts, cuerpo) }
	}
	v2 := func(s, wid string) func(string, []byte) string {
		return func(ts string, cuerpo []byte) string { return conector.FirmarWebhookV2(s, wid, ts, cuerpo) }
	}
	ambas := func(s, wid string) func(string, []byte) string {
		return func(ts string, cuerpo []byte) string { return conector.FirmarWebhookConV2(s, wid, ts, cuerpo) }
	}
	guardado := func(wid string) int {
		return e.contar(`SELECT count(*) FROM integracion.entrantes WHERE webhook_id = $1`, wid)
	}

	// v2 válida (sola y con la v1): se guarda; el reintento con el mismo id es duplicado.
	wid := "wh-v2-" + unico
	if r := e.enviarFirmado(id, wid, v2(secreto, wid)); r.status != http.StatusOK || r.cuerpo["duplicado"] != false {
		t.Fatalf("v2 válida: %d %s", r.status, r.crudo)
	}
	if r := e.enviarFirmado(id, wid, ambas(secreto, wid)); r.status != http.StatusOK || r.cuerpo["duplicado"] != true {
		t.Fatalf("v1 + v2 válidas (reintento): %d %s", r.status, r.crudo)
	}
	if guardado(wid) != 1 {
		t.Fatal("la v2 válida debía guardarse una vez")
	}

	// v2 inválida con v1 válida: 401, la v1 ya no cuenta.
	mala := "wh-v2-mala-" + unico
	e.enviarFirmado(id, mala, func(ts string, cuerpo []byte) string {
		return conector.FirmarWebhook(secreto, ts, cuerpo) + ",v2=00ff"
	}).problema(t, http.StatusUnauthorized, "firma_invalida")
	// v2 firmada con otro id (la cabecera cambió después de firmar): 401 aunque la v1 sea válida.
	e.enviarFirmado(id, mala, func(ts string, cuerpo []byte) string {
		return conector.FirmarWebhook(secreto, ts, cuerpo) + "," + conector.FirmarWebhookV2(secreto, "wh-otro", ts, cuerpo)
	}).problema(t, http.StatusUnauthorized, "firma_invalida")
	// v2 con otro secreto: 401.
	e.enviarFirmado(id, mala, ambas("otro-secreto", mala)).problema(t, http.StatusUnauthorized, "firma_invalida")
	if guardado(mala) != 0 {
		t.Fatal("un webhook con la v2 inválida no debía guardarse")
	}

	// Rotación del secreto: dos v2, una vieja y otra nueva (en los dos órdenes) → OK.
	rot := "wh-v2-rot-" + unico
	if r := e.enviarFirmado(id, rot, func(ts string, cuerpo []byte) string {
		return conector.FirmarWebhookConV2("secreto-viejo", rot, ts, cuerpo) + "," + conector.FirmarWebhookConV2(secreto, rot, ts, cuerpo)
	}); r.status != http.StatusOK {
		t.Fatalf("rotación v2 vieja + nueva: %d %s", r.status, r.crudo)
	}
	rot2 := "wh-v2-rot2-" + unico
	if r := e.enviarFirmado(id, rot2, func(ts string, cuerpo []byte) string {
		return conector.FirmarWebhookV2(secreto, rot2, ts, cuerpo) + "," + conector.FirmarWebhookV2("secreto-viejo", rot2, ts, cuerpo)
	}); r.status != http.StatusOK {
		t.Fatalf("rotación v2 nueva + vieja: %d %s", r.status, r.crudo)
	}

	// Id con ".", de 201 caracteres o no ASCII: la v2 nunca es válida, aunque esté bien calculada y la
	// v1 también.
	for _, c := range []struct{ nombre, wid string }{
		{"con punto", "wh.v2." + unico},
		{"201 caracteres", "wh-" + strings.Repeat("x", 198)},
		{"no ASCII", "wh-ñ-" + unico},
	} {
		e.enviarFirmado(id, c.wid, ambas(secreto, c.wid)).problema(t, http.StatusUnauthorized, "firma_invalida")
		if guardado(c.wid) != 0 {
			t.Fatalf("%s: no debía guardarse", c.nombre)
		}
	}
	// Id vacío: la cabecera X-Webhook-Id falta y la v2 no vale (mismo 401 de siempre).
	cuerpo := []byte(`{"id":"","evento":"cliente.actualizado","payload":{}}`)
	ts := strconv.FormatInt(time.Now().Unix(), 10)
	e.anonimo().pedir(http.MethodPost, fmt.Sprintf("/api/v1/integraciones/argosisp/webhook/%d", id), cuerpo,
		"X-Webhook-Timestamp", ts, "X-Webhook-Signature", conector.FirmarWebhookConV2(secreto, "", ts, cuerpo)).
		problema(t, http.StatusUnauthorized, "firma_invalida")

	// Sin v2: rige v1 como antes (válida, rotación e inválida).
	solo := "wh-v1-" + unico
	if r := e.enviarFirmado(id, solo, v1(secreto, solo)); r.status != http.StatusOK || r.cuerpo["duplicado"] != false {
		t.Fatalf("solo v1: %d %s", r.status, r.crudo)
	}
	soloRot := "wh-v1-rot-" + unico
	if r := e.enviarFirmado(id, soloRot, func(ts string, cuerpo []byte) string {
		return "v1=00ff," + conector.FirmarWebhook(secreto, ts, cuerpo)
	}); r.status != http.StatusOK {
		t.Fatalf("solo v1 con rotación: %d %s", r.status, r.crudo)
	}
	e.enviarFirmado(id, "wh-v1-mala-"+unico, v1("otro-secreto", "")).problema(t, http.StatusUnauthorized, "firma_invalida")

	// La deduplicación sigue por el id del cuerpo, igual a X-Webhook-Id: con la v2 bien firmada sobre
	// la cabecera pero otro id en el cuerpo, 422.
	cab := "wh-v2-cab-" + unico
	cuerpo, _ = json.Marshal(map[string]any{"id": "wh-v2-cuerpo-" + unico, "evento": "cliente.actualizado", "payload": map[string]any{}})
	r := e.anonimo().pedir(http.MethodPost, fmt.Sprintf("/api/v1/integraciones/argosisp/webhook/%d", id), cuerpo,
		"X-Webhook-Id", cab, "X-Webhook-Timestamp", ts, "X-Webhook-Signature", conector.FirmarWebhookConV2(secreto, cab, ts, cuerpo))
	if r.status != http.StatusUnprocessableEntity {
		t.Fatalf("id del cuerpo distinto de X-Webhook-Id: %d %s", r.status, r.crudo)
	}
	e.sinSecretos(secreto)
}

// Iris declara firma_v2 en GET …/argosisp/capacidades (§4.3), con cualquier contrato acordado.
func TestCapacidadesDeIrisDeclaranFirmaV2(t *testing.T) {
	if !argos.CapacidadesDeIris(argos.ContratoIris).FirmaV2 || !argos.CapacidadesDeIris("0.8.1").FirmaV2 {
		t.Fatal("firma_v2 debía ir siempre en true")
	}
}

// Iris 0.19.0 frente a los Argos reales: Argos 1.48 acepta hasta la 0.18.0 (422 a la 0.19.0: Iris baja
// a la 0.18.0) y Argos con la firma v2 (argos-isp#525) acepta la 0.19.0. La marca capacidades.firma_v2
// de GET …/estado queda guardada en el conector (la lee el emisor de mensajería).
func TestContratoIrisEsLa0190(t *testing.T) {
	if argos.ContratoIris != "0.19.0" || argos.VersionesContrato[0] != argos.ContratoIris || argos.VersionesContrato[1] != "0.18.0" {
		t.Fatalf("ContratoIris %s, versiones %v", argos.ContratoIris, argos.VersionesContrato[:2])
	}
	firmaV2 := func(e *entorno, id int64) *bool {
		t.Helper()
		var v *bool
		if err := e.pool.QueryRow(t.Context(), `SELECT capacidades_firma_v2 FROM integracion.conectores WHERE id = $1`, id).Scan(&v); err != nil {
			t.Fatal(err)
		}
		return v
	}

	t.Run("Argos 1.48 acepta hasta la 0.18.0", func(t *testing.T) {
		e := nuevoEntorno(t)
		e.argos.con(func() { e.argos.version = "1.48.0" })
		_, id, _ := e.conectado()
		ctx := pruebas.ContextoSistema(e.pool)
		e.argos.con(func() {
			e.argos.contrato, e.argos.contratoMax, e.argos.noSoportaMayor = "0.18.0", "0.18.0", true
			e.argos.capacidades = map[string]any{"aprovisionamiento": []any{}}
			e.argos.rechazados, e.argos.informados = nil, nil
		})
		r, err := e.mod.InformarContrato.Ejecutar(ctx, id)
		if err != nil || r.Estado != argos.VersionOK || r.ContratoInformado == nil || *r.ContratoInformado != "0.18.0" ||
			r.ContratoRemoto == nil || *r.ContratoRemoto != "0.18.0" {
			t.Fatalf("informar a Argos 1.48: %+v %v", r, err)
		}
		var rechazados []string
		e.argos.con(func() { rechazados = append(rechazados, e.argos.rechazados...) })
		if !slices.Equal(rechazados, []string{"0.19.0"}) {
			t.Fatalf("rechazados %v", rechazados)
		}
		if v := firmaV2(e, id); v != nil {
			t.Fatalf("sin la marca, capacidades_firma_v2 debía quedar null: %v", *v)
		}
	})

	t.Run("Argos con la firma v2 acepta la 0.19.0", func(t *testing.T) {
		e := nuevoEntorno(t)
		e.argos.con(func() { e.argos.version = "1.49.0" })
		_, id, _ := e.conectado()
		ctx := pruebas.ContextoSistema(e.pool)
		e.argos.con(func() {
			e.argos.contrato, e.argos.contratoMax, e.argos.noSoportaMayor = "0.19.0", "0.19.0", true
			e.argos.capacidades = map[string]any{"aprovisionamiento": []any{}, "firma_v2": true}
			e.argos.rechazados, e.argos.informados = nil, nil
		})
		r, err := e.mod.InformarContrato.Ejecutar(ctx, id)
		if err != nil || r.Estado != argos.VersionOK || r.ContratoInformado == nil || *r.ContratoInformado != "0.19.0" ||
			r.ContratoRemoto == nil || *r.ContratoRemoto != "0.19.0" {
			t.Fatalf("informar a Argos con #525: %+v %v", r, err)
		}
		var rechazados []string
		e.argos.con(func() { rechazados = append(rechazados, e.argos.rechazados...) })
		if len(rechazados) != 0 {
			t.Fatalf("rechazados %v", rechazados)
		}
		if v := firmaV2(e, id); v == nil || !*v {
			t.Fatalf("capacidades_firma_v2 debía quedar en true: %v", v)
		}
		if n := e.contar(`SELECT count(*) FROM integracion.outbox WHERE evento = 'conector.actualizado'
			AND (payload->>'conector_id')::bigint = $1 AND payload->'campos' ? 'capacidades_firma_v2'`, id); n != 1 {
			t.Fatalf("conector.actualizado con capacidades_firma_v2: %d", n)
		}
		// Argos vuelve atrás y deja de declararla: vuelve a null (Iris manda solo v1).
		e.argos.con(func() { e.argos.capacidades = map[string]any{"aprovisionamiento": []any{}} })
		if _, err := e.mod.InformarContrato.Ejecutar(ctx, id); err != nil {
			t.Fatal(err)
		}
		if v := firmaV2(e, id); v != nil {
			t.Fatalf("sin la marca, capacidades_firma_v2 debía volver a null: %v", *v)
		}
		// Argos vuelve a declararla y después a una versión sin GET …/estado (404): también null.
		e.argos.con(func() { e.argos.capacidades = map[string]any{"aprovisionamiento": []any{}, "firma_v2": true} })
		if _, err := e.mod.InformarContrato.Ejecutar(ctx, id); err != nil {
			t.Fatal(err)
		}
		if v := firmaV2(e, id); v == nil || !*v {
			t.Fatalf("capacidades_firma_v2 debía volver a true: %v", v)
		}
		e.argos.con(func() { e.argos.version = "" })
		if r, err := e.mod.InformarContrato.Ejecutar(ctx, id); err != nil || r.Estado != argos.VersionRutaNoExiste {
			t.Fatalf("Argos sin GET …/estado: %+v %v", r, err)
		}
		if v := firmaV2(e, id); v != nil {
			t.Fatalf("sin GET …/estado, capacidades_firma_v2 debía quedar null: %v", *v)
		}
	})
}
