package argos_test

import (
	"errors"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/HCDestroyer/iris/apps/api/internal/integracion/argos"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// Seguimiento de la #430 (M1): con alcance global, confirmar no puede sacar a nadie del alcance (sigue
// siendo «todas»). Una empresa manual que Argos no lista no entra al plan ni al retiro pendiente (un
// aviso imposible de resolver); solo las de origen argos, que confirmar sí retira. Confirmado, la
// siguiente relectura no vuelve a anotar nada.
func TestReleerEmpresasAlcanceGlobalNoPlaneaManuales(t *testing.T) {
	e := nuevoEntorno(t)
	admin, id, _ := e.conectado()
	e.exec(`UPDATE nucleo.empresas SET origen = 'argos' WHERE id = 1`)
	e.exec(`INSERT INTO nucleo.empresas (id, nombre, nit, origen) VALUES (2, 'Manual', '', 'manual'), (3, 'Cable Oeste', '', 'argos')`)
	e.exec(`UPDATE integracion.conectores SET alcance_global = true, empresas = '{1}' WHERE id = $1`, id)
	e.argos.con(func() { e.argos.empresasLectura = []map[string]any{empresaLeida(1, "Empresa 1", nil, true, false)} })

	// La automática solo anota la 3 (origen argos) como retiro pendiente; la manual 2 no.
	res, err := e.mod.ReleerEmpresas.Ejecutar(pruebas.ContextoSistema(e.pool), id, argos.RelecturaRevision)
	if err != nil || len(res.RetiroPendiente) != 1 || res.RetiroPendiente[0].ID != 3 {
		t.Fatalf("con alcance global solo la de origen argos queda pendiente: %+v %v", res, err)
	}
	if got := e.consultarTexto(`SELECT empresas_retiro_pendiente::text FROM integracion.conectores WHERE id = $1`, id); got != "{3}" {
		t.Fatalf("retiro pendiente: %s", got)
	}
	ruta := fmt.Sprintf("/api/v1/integraciones/conectores/%d/releer-empresas", id)
	r := admin.pedir(http.MethodPost, ruta, nil)
	if por, _ := r.cuerpo["porConfirmar"].([]any); r.status != 200 || len(por) != 1 || por[0].(map[string]any)["id"] != float64(3) {
		t.Fatalf("el plan del botón: %d %s", r.status, r.crudo)
	}
	// Confirmar la manual con la 3 no es el plan.
	if r := admin.pedir(http.MethodPost, ruta+"?confirmar_retiro=2,3", nil); r.status != 409 || r.cuerpo["type"] != "urn:iris:problema:plan_cambiado" {
		t.Fatalf("la manual no está en el plan: %d %s", r.status, r.crudo)
	}
	r = admin.pedir(http.MethodPost, ruta+"?confirmar_retiro=3", nil)
	if r.status != 200 {
		t.Fatalf("confirmar: %d %s", r.status, r.crudo)
	}
	if fuera, _ := r.cuerpo["fueraDeAlcance"].([]any); len(fuera) != 1 || fuera[0] != float64(3) {
		t.Fatalf("fueraDeAlcance solo dice la que de verdad salió: %s", r.crudo)
	}
	if n := e.contar(`SELECT count(*) FROM nucleo.empresas WHERE id = 3 AND NOT activa`) + e.contar(`SELECT count(*) FROM nucleo.empresas WHERE id = 2 AND activa`); n != 2 {
		t.Fatal("la 3 queda retirada y la manual sigue activa")
	}
	// La siguiente relectura no vuelve a anotar nada.
	res, err = e.mod.ReleerEmpresas.Ejecutar(pruebas.ContextoSistema(e.pool), id, argos.RelecturaRevision)
	if err != nil || len(res.RetiroPendiente) != 0 {
		t.Fatalf("tras confirmar no queda retiro pendiente: %+v %v", res, err)
	}
	if n := e.contar(`SELECT count(*) FROM integracion.conectores WHERE id = $1 AND empresas_retiro_pendiente IS NULL`, id); n != 1 {
		t.Fatal("el retiro pendiente sigue limpio")
	}
}

// Seguimiento de la #430 (M2): un webhook de una empresa retirada con una relectura reciente no se
// descarta (Argos puede haberla reactivado): el job reintenta pasada la espera, relee y, reactivada,
// lo aplica. Nunca queda omitido sin una relectura que la confirme retirada.
func TestWebhookEmpresaRetiradaEsperaLaRelectura(t *testing.T) {
	e := nuevoEntorno(t)
	_, id, secreto := e.conectado()
	e.exec(`INSERT INTO nucleo.empresas (id, nombre, nit, origen, activa, retirada_en, retirada_motivo)
		VALUES (7, 'Cable Nuevo', '', 'argos', false, now(), 'inactiva_en_argos')`)
	e.exec(`UPDATE integracion.conectores SET alcance_global = false, empresas = '{1}', empresas_releidas_en = now() WHERE id = $1`, id)
	// Argos ya la reactivó.
	e.argos.con(func() {
		e.argos.empresasLectura = []map[string]any{empresaLeida(1, "Empresa 1", nil, true, false), empresaLeida(7, "Cable Nuevo", nil, true, false)}
	})
	promesa := int64(890000) + int64(e.contar(`SELECT count(*)::int FROM integracion.outbox`))
	ent := e.entranteDe(e.enviar(id, secreto, "wh-430-"+pruebas.Unico(), argos.EventoPromesaCreada, map[string]any{"promesa_id": promesa,
		"empresa_id": 7, "cliente_id": 1201, "servicio_id": 4410, "tipo": "promesa", "canal": "ia", "vence": "2026-12-29T06:00:00.000Z"}, time.Now()))

	// Dentro de la espera: error temporal (el job lo pospone), sin marcar el entrante ni descartarlo.
	_, err := e.mod.ProcesarEntrante.Ejecutar(pruebas.ContextoSistema(e.pool), ent)
	var espera *argos.ErrEsperaEmpresaRetirada
	if !errors.As(err, &espera) || espera.Espera != argos.EsperaRelecturaWebhook {
		t.Fatalf("dentro de la espera, una retirada se reintenta: %v", err)
	}
	if n := e.contar(`SELECT count(*) FROM integracion.entrantes WHERE id = $1 AND procesado_en IS NULL`, ent); n != 1 {
		t.Fatal("el entrante sigue sin procesar")
	}
	if n := e.contar(`SELECT count(*) FROM auditoria.acciones WHERE accion = 'integraciones.procesar_webhook' AND entidad_id = $1`, fmt.Sprint(ent)); n != 0 {
		t.Fatalf("no se descarta: %d", n)
	}

	// Pasada la espera: relee, la reactiva y el webhook se aplica.
	e.exec(`UPDATE integracion.conectores SET empresas_releidas_en = now() - interval '10 minutes' WHERE id = $1`, id)
	r, err := e.mod.ProcesarEntrante.Ejecutar(pruebas.ContextoSistema(e.pool), ent)
	if err != nil || r.Resultado != "aplicado" {
		t.Fatalf("reactivada, el webhook se aplica: %+v %v %s", r, err, e.omitidoDe(ent))
	}
	if n := e.contar(`SELECT count(*) FROM nucleo.empresas WHERE id = 7 AND activa`); n != 1 {
		t.Fatal("la relectura la reactivó")
	}

	// Argos caído al releer una retirada: tampoco se descarta (el job reintenta con su espera).
	e.exec(`UPDATE nucleo.empresas SET activa = false, retirada_en = now(), retirada_motivo = 'inactiva_en_argos' WHERE id = 7`)
	e.exec(`UPDATE integracion.conectores SET empresas_releidas_en = now() - interval '10 minutes', empresas_releer_error_en = NULL WHERE id = $1`, id)
	e.argos.con(func() { e.argos.empresasFalla = true })
	ent2 := e.entranteDe(e.enviar(id, secreto, "wh-430-"+pruebas.Unico(), argos.EventoPromesaCreada, map[string]any{"promesa_id": promesa + 1,
		"empresa_id": 7, "cliente_id": 1201, "servicio_id": 4410, "tipo": "promesa", "canal": "ia", "vence": "2026-12-29T06:00:00.000Z"}, time.Now()))
	if _, err := e.mod.ProcesarEntrante.Ejecutar(pruebas.ContextoSistema(e.pool), ent2); err == nil {
		t.Fatal("con Argos caído, una retirada se reintenta")
	}
	if n := e.contar(`SELECT count(*) FROM integracion.entrantes WHERE id = $1 AND procesado_en IS NULL`, ent2); n != 1 {
		t.Fatal("el entrante sigue sin procesar")
	}
}

// Revisión de la #436 (I1): los webhooks de una misma empresa retirada que esperan en la misma ventana
// salen con una sola lectura a Argos: la primera relectura aplicada que empezó después de que llegaron
// los descarta a todos (también la revisión de cada hora). Y ninguno se pospone más de 24 h.
func TestWebhooksEmpresaRetiradaUnaLectura(t *testing.T) {
	e := nuevoEntorno(t)
	_, id, secreto := e.conectado()
	e.exec(`INSERT INTO nucleo.empresas (id, nombre, nit, origen, activa, retirada_en, retirada_motivo)
		VALUES (7, 'Cable Nuevo', '', 'argos', false, now(), 'inactiva_en_argos')`)
	e.exec(`UPDATE integracion.conectores SET alcance_global = false, empresas = '{1}', empresas_releidas_en = now() WHERE id = $1`, id)
	e.argos.con(func() {
		e.argos.empresasLectura = []map[string]any{empresaLeida(1, "Empresa 1", nil, true, false), empresaLeida(7, "Cable Nuevo", nil, false, false)}
	})
	const lectura = "/api/v1/integraciones/iris/empresas"
	promesa := int64(895000) + int64(e.contar(`SELECT count(*)::int FROM integracion.outbox`))
	nuevo := func() int64 {
		promesa++
		return e.entranteDe(e.enviar(id, secreto, "wh-436-"+pruebas.Unico(), argos.EventoPromesaCreada, map[string]any{"promesa_id": promesa,
			"empresa_id": 7, "cliente_id": 1201, "servicio_id": 4410, "tipo": "promesa", "canal": "ia", "vence": "2026-12-29T06:00:00.000Z"}, time.Now()))
	}
	procesar := func(ent int64) (argos.ResultadoEntrante, error) {
		return e.mod.ProcesarEntrante.Ejecutar(pruebas.ContextoSistema(e.pool), ent)
	}
	omitido := func(ent int64, motivo string) {
		t.Helper()
		r, err := procesar(ent)
		if err != nil || r.Resultado != "ignorado" || e.omitidoDe(ent) != motivo {
			t.Fatalf("entrante %d: se esperaba omitido %s: %+v %v", ent, motivo, r, err)
		}
	}
	ents := []int64{nuevo(), nuevo(), nuevo()}
	antes := e.argos.llamadasA(lectura)
	// Dentro de la espera: todos se posponen, sin leer de Argos.
	for _, ent := range ents {
		var espera *argos.ErrEsperaEmpresaRetirada
		if _, err := procesar(ent); !errors.As(err, &espera) {
			t.Fatalf("dentro de la espera se pospone: %v", err)
		}
	}
	if n := e.argos.llamadasA(lectura); n != antes {
		t.Fatalf("dentro de la espera no se lee de Argos: %d lecturas", n-antes)
	}
	// Pasada la espera: el primero relee (una lectura) y todos salen omitidos tras ella.
	e.exec(`UPDATE integracion.conectores SET empresas_releidas_en = now() - interval '10 minutes' WHERE id = $1`, id)
	for _, ent := range ents {
		omitido(ent, "empresa_retirada")
	}
	if n := e.argos.llamadasA(lectura); n != antes+1 {
		t.Fatalf("una sola lectura a Argos para toda la ventana: %d", n-antes)
	}

	// La revisión de cada hora también cuenta: los que esperaban salen sin otra lectura por webhook.
	mas := []int64{nuevo(), nuevo()}
	if res, err := e.mod.ReleerEmpresas.Ejecutar(pruebas.ContextoSistema(e.pool), id, argos.RelecturaRevision); err != nil {
		t.Fatalf("revisión: %+v %v", res, err)
	}
	antes = e.argos.llamadasA(lectura)
	for _, ent := range mas {
		omitido(ent, "empresa_retirada")
	}
	if n := e.argos.llamadasA(lectura); n != antes {
		t.Fatalf("tras la revisión no se vuelve a leer: %d", n-antes)
	}

	// Tope de 24 h: con Argos caído (o sin relectura posible) no se pospone sin fin.
	viejo := nuevo()
	e.exec(`UPDATE integracion.entrantes SET recibido_en = now() - interval '25 hours' WHERE id = $1`, viejo)
	e.exec(`UPDATE integracion.conectores SET empresas_releidas_en = now(), empresas_releidas_ok_en = now() - interval '26 hours' WHERE id = $1`, id)
	antes = e.argos.llamadasA(lectura)
	omitido(viejo, "empresa_retirada_sin_confirmar")
	if n := e.argos.llamadasA(lectura); n != antes {
		t.Fatalf("pasado el tope no se lee de Argos: %d", n-antes)
	}
}

// Re-revisión de la #436 (I2): una relectura que reactiva la empresa y fija empresas_releidas_ok_en
// justo después de que el webhook leyó la empresa no hace que se descarte: activa y la marca salen de
// la misma lectura (retirada, sin relectura posterior), así que se pospone y, al volver, se aplica.
func TestWebhookEmpresaRetiradaReactivadaEntreLecturas(t *testing.T) {
	e := nuevoEntorno(t)
	_, id, secreto := e.conectado()
	e.exec(`INSERT INTO nucleo.empresas (id, nombre, nit, origen, activa, retirada_en, retirada_motivo)
		VALUES (7, 'Cable Nuevo', '', 'argos', false, now(), 'inactiva_en_argos')`)
	e.exec(`UPDATE integracion.conectores SET alcance_global = false, empresas = '{1}', empresas_releidas_en = now(),
		empresas_releidas_ok_en = NULL WHERE id = $1`, id)
	promesa := int64(897000) + int64(e.contar(`SELECT count(*)::int FROM integracion.outbox`))
	ent := e.entranteDe(e.enviar(id, secreto, "wh-436b-"+pruebas.Unico(), argos.EventoPromesaCreada, map[string]any{"promesa_id": promesa,
		"empresa_id": 7, "cliente_id": 1201, "servicio_id": 4410, "tipo": "promesa", "canal": "ia", "vence": "2026-12-29T06:00:00.000Z"}, time.Now()))

	// Una relectura concurrente la reactiva y fija la marca justo después de la lectura del webhook.
	una := true
	quitar := argos.FijarTrasLeerEmpresaWebhook(func() {
		if !una {
			return
		}
		una = false
		e.exec(`UPDATE nucleo.empresas SET activa = true, retirada_en = NULL, retirada_motivo = NULL WHERE id = 7`)
		e.exec(`UPDATE integracion.conectores SET empresas = '{1,7}', empresas_releidas_ok_en = clock_timestamp() WHERE id = $1`, id)
	})
	defer quitar()
	_, err := e.mod.ProcesarEntrante.Ejecutar(pruebas.ContextoSistema(e.pool), ent)
	var espera *argos.ErrEsperaEmpresaRetirada
	if !errors.As(err, &espera) {
		t.Fatalf("con la lectura de retirada sin relectura posterior se pospone, no se descarta: %v", err)
	}
	if n := e.contar(`SELECT count(*) FROM integracion.entrantes WHERE id = $1 AND procesado_en IS NULL`, ent); n != 1 {
		t.Fatal("el entrante sigue sin procesar")
	}
	// Al volver, la empresa está activa: el webhook se aplica.
	r, err := e.mod.ProcesarEntrante.Ejecutar(pruebas.ContextoSistema(e.pool), ent)
	if err != nil || r.Resultado != "aplicado" {
		t.Fatalf("reactivada, el webhook se aplica: %+v %v %s", r, err, e.omitidoDe(ent))
	}
}
