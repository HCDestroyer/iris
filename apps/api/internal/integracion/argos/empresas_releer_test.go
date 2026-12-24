package argos_test

import (
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"testing"

	"github.com/HCDestroyer/iris/apps/api/internal/integracion/argos"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// filaEmpresa: la fila completa de una empresa (para comprobar que no cambió en nada).
func (e *entorno) filaEmpresa(id int64) string {
	e.t.Helper()
	return e.consultarTexto(`SELECT row_to_json(x)::text FROM (SELECT * FROM nucleo.empresas WHERE id = $1) x`, id)
}

// Contrato 0.18.0 §2.5 y §15: «Releer empresas» con un Argos sin la ruta no cambia nada; con la ruta
// registra las nuevas, actualiza nombre y NIT, enciende la marca demo y, solo confirmando con los ids
// del plan, retira sin borrar las inactivas y las que dejan de venir (fuera de los selectores, solo
// lectura, sin envíos); no toca una empresa manual fuera del alcance, es idempotente y reactiva la que
// vuelve activa.
func TestReleerEmpresas(t *testing.T) {
	e := nuevoEntorno(t)
	for _, sql := range []string{
		`UPDATE nucleo.empresas SET nombre = 'Empresa 1', nit = '', origen = 'argos' WHERE id = 1`,
		`INSERT INTO nucleo.empresas (id, nombre, nit, origen) VALUES (2, 'Cable Sur', '', 'argos'), (3, 'Manual', '77', 'manual'),
			(4, 'Cable Este', '', 'argos')`,
	} {
		if _, err := e.pool.Exec(t.Context(), sql); err != nil {
			t.Fatal(err)
		}
	}
	admin, id, _ := e.conectado()
	ruta := fmt.Sprintf("/api/v1/integraciones/conectores/%d/releer-empresas", id)
	manual := e.filaEmpresa(3)

	// Argos sin la ruta (404): sigue con las empresas del canje, sin error y sin cambios.
	r := admin.pedir(http.MethodPost, ruta, nil)
	if r.status != 200 || r.cuerpo["sinRuta"] != true {
		t.Fatalf("sin la ruta: %d %s", r.status, r.crudo)
	}
	if n := e.contar(`SELECT count(*) FROM nucleo.empresas WHERE NOT activa`); n != 0 {
		t.Fatalf("sin la ruta no se retira nada: %d", n)
	}
	if n := e.contar(`SELECT count(*) FROM auditoria.acciones WHERE accion = 'integraciones.releer_empresas' AND resultado = 'ok'
		AND entrada->>'origen' = 'boton' AND entrada->>'sin_ruta' = 'true'`); n != 1 {
		t.Fatalf("el botón se audita aunque Argos no tenga la ruta: %d", n)
	}

	// Sin permiso: 403 (antes de llamar a Argos).
	lectura := e.usuario("lectura")
	if r := lectura.pedir(http.MethodPost, ruta, nil); r.status != 403 {
		t.Fatalf("sin integraciones.releer_empresas: %d %s", r.status, r.crudo)
	}

	// Un supervisor de las empresas 1 y 2 (antes de que la 2 se retire).
	u := e.usuarioEn([]int64{1, 2}, "supervisor")

	// Con la ruta.
	e.argos.con(func() {
		e.argos.empresasLectura = []map[string]any{
			empresaLeida(1, "Cable Norte", "1234567", true, false),
			empresaLeida(2, "Cable Sur", nil, false, false),
			empresaLeida(5, "Fibra Demo", nil, true, true),
			empresaLeida(6, "Inactiva nueva", nil, false, false),
			// Una empresa que registró un administrador a mano: activa: false no la retira.
			empresaLeida(3, "Manual", "77", false, false),
		}
	})
	eventosAntes := e.contar(`SELECT count(*) FROM integracion.outbox WHERE evento IN ('empresa.creada', 'empresa.actualizada')`)
	// Sin confirmar_retiro el botón no retira ni saca nada del alcance: dice cuáles saldrían (el panel
	// lo confirma en un modal).
	r = admin.pedir(http.MethodPost, ruta, nil)
	if r.status != 200 || r.cuerpo["sinRuta"] != false {
		t.Fatalf("releer: %d %s", r.status, r.crudo)
	}
	porConfirmar, _ := r.cuerpo["porConfirmar"].([]any)
	if len(porConfirmar) != 2 || porConfirmar[0].(map[string]any)["id"] != float64(2) || porConfirmar[0].(map[string]any)["motivo"] != "inactiva_en_argos" ||
		porConfirmar[1].(map[string]any)["id"] != float64(4) || porConfirmar[1].(map[string]any)["motivo"] != "fuera_de_alcance" {
		t.Fatalf("porConfirmar: %s", r.crudo)
	}
	if n := e.contar(`SELECT count(*) FROM nucleo.empresas WHERE NOT activa`); n != 0 {
		t.Fatalf("sin confirmar_retiro no se retira ninguna: %d", n)
	}
	if got := e.consultarTexto(`SELECT empresas::text FROM integracion.conectores WHERE id = $1`, id); got != "{1,5}" {
		t.Fatalf("sin confirmar, el alcance solo suma la nueva activa: %s", got)
	}
	r = admin.pedir(http.MethodPost, ruta+"?confirmar_retiro=2,4", nil)
	if r.status != 200 {
		t.Fatalf("releer confirmando: %d %s", r.status, r.crudo)
	}
	if retiradas, _ := r.cuerpo["retiradas"].([]any); len(retiradas) != 2 {
		t.Fatalf("con confirmar_retiro se retiran las dos: %s", r.crudo)
	}
	if n := e.contar(`SELECT count(*) FROM integracion.conectores WHERE id = $1 AND empresas_retiro_pendiente IS NULL`, id); n != 1 {
		t.Fatal("confirmado, el retiro pendiente se limpia")
	}
	if n := e.contar(`SELECT count(*) FROM nucleo.empresas WHERE id = 1 AND nombre = 'Cable Norte' AND nit = '1234567' AND activa`); n != 1 {
		t.Fatal("nombre y NIT de la instantánea")
	}
	if n := e.contar(`SELECT count(*) FROM nucleo.empresas WHERE id = 5 AND origen = 'argos' AND activa AND demo AND demo_origen = 'argos'`); n != 1 {
		t.Fatal("la empresa nueva del alcance se registra y es_demo enciende la marca")
	}
	if n := e.contar(`SELECT count(*) FROM nucleo.empresas WHERE id = 6`); n != 0 {
		t.Fatal("una inactiva que Iris no conocía no se registra")
	}
	if n := e.contar(`SELECT count(*) FROM nucleo.empresas WHERE id = 2 AND NOT activa AND retirada_motivo = 'inactiva_en_argos' AND retirada_en IS NOT NULL`); n != 1 {
		t.Fatal("activa: false la retira")
	}
	if n := e.contar(`SELECT count(*) FROM nucleo.empresas WHERE id = 4 AND NOT activa AND retirada_motivo = 'fuera_de_alcance'`); n != 1 {
		t.Fatal("la que deja de venir se retira")
	}
	if got := e.filaEmpresa(3); got != manual {
		t.Fatalf("la empresa manual no cambia:\nantes %s\ndespués %s", manual, got)
	}
	if got := e.consultarTexto(`SELECT empresas::text FROM integracion.conectores WHERE id = $1`, id); got != "{1,5}" {
		t.Fatalf("las activas son el alcance del conector: %s", got)
	}
	for _, c := range []struct {
		evento, empresa, campos string
	}{
		{"empresa.creada", "5", ""},
		{"empresa.actualizada", "5", `["demo"]`},
		{"empresa.actualizada", "1", `["nit", "nombre"]`},
		{"empresa.actualizada", "2", `["activa"]`},
		{"empresa.actualizada", "4", `["activa"]`},
	} {
		filtro := ""
		if c.campos != "" {
			filtro = " AND payload->'campos' = '" + c.campos + "'::jsonb"
		}
		if n := e.contar(`SELECT count(*) FROM integracion.outbox WHERE evento = $1 AND (payload->>'empresa_id') = $2 AND empresa_id::text = $2`+filtro,
			c.evento, c.empresa); n != 1 {
			t.Fatalf("%s de la empresa %s %s: %d", c.evento, c.empresa, c.campos, n)
		}
	}
	if n := e.contar(`SELECT count(*) FROM auditoria.cambios c JOIN auditoria.acciones a ON a.id = c.accion_id
		WHERE a.accion = 'integraciones.releer_empresas' AND c.entidad = 'empresa' AND c.entidad_id = '2' AND c.campo = 'activa'`); n != 1 {
		t.Fatalf("el retiro queda en auditoria.cambios: %d", n)
	}
	var sinCabeceras bool
	e.argos.con(func() { sinCabeceras = len(e.argos.cabecerasEmpresas) == 0 })
	if !sinCabeceras {
		t.Fatal("la lectura va sin cabeceras X-Iris-*")
	}

	// Idempotente: releer lo mismo no cambia nada ni emite eventos.
	eventos := e.contar(`SELECT count(*) FROM integracion.outbox WHERE evento IN ('empresa.creada', 'empresa.actualizada')`)
	if eventos-eventosAntes != 5 {
		t.Fatalf("eventos de la relectura: %d", eventos-eventosAntes)
	}
	res, err := e.mod.ReleerEmpresas.Ejecutar(pruebas.ContextoSistema(e.pool), id, argos.RelecturaRevision)
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Nuevas)+len(res.Actualizadas)+len(res.Retiradas)+len(res.Reactivadas)+len(res.Demo) != 0 {
		t.Fatalf("la segunda relectura no cambia nada: %+v", res)
	}
	if n := e.contar(`SELECT count(*) FROM integracion.outbox WHERE evento IN ('empresa.creada', 'empresa.actualizada')`); n != eventos {
		t.Fatalf("la segunda relectura no emite eventos: %d", n-eventos)
	}

	// Una empresa retirada: fuera de los selectores y de la empresa activa, sus datos solo de lectura y
	// sus envíos cortados.
	yo := u.pedir(http.MethodGet, "/api/v1/yo", nil)
	if yo.status != 200 {
		t.Fatalf("/yo: %d %s", yo.status, yo.crudo)
	}
	empresas, _ := yo.cuerpo["empresas"].([]any)
	if len(empresas) != 1 || empresas[0].(map[string]any)["id"] != float64(1) {
		t.Fatalf("el selector solo trae la empresa activa: %s", yo.crudo)
	}
	if r := u.pedir(http.MethodGet, "/api/v1/yo", nil, "X-Iris-Empresa", "2"); r.status != 200 {
		t.Fatalf("la retirada se puede leer con la cabecera: %d %s", r.status, r.crudo)
	}
	u.pedir(http.MethodPost, fmt.Sprintf("/api/v1/integraciones/conectores/%d/revisar-version", id), nil, "X-Iris-Empresa", "2").
		problema(t, 422, "empresa_retirada")
	for empresa, corta := range map[int64]bool{1: false, 2: true, 4: true} {
		if c, err := demo.Cortar(t.Context(), e.pool, &empresa); err != nil || c != corta {
			t.Fatalf("empresa %d: corta=%v err=%v", empresa, c, err)
		}
	}

	// Vuelve activa: se reactiva.
	e.argos.con(func() { e.argos.empresasLectura[1] = empresaLeida(2, "Cable Sur", nil, true, false) })
	res, err = e.mod.ReleerEmpresas.Ejecutar(pruebas.ContextoSistema(e.pool), id, argos.RelecturaRevision)
	if err != nil || len(res.Reactivadas) != 1 || res.Reactivadas[0] != 2 {
		t.Fatalf("reactivar: %+v %v", res, err)
	}
	if n := e.contar(`SELECT count(*) FROM nucleo.empresas WHERE id = 2 AND activa AND retirada_en IS NULL AND retirada_motivo IS NULL`); n != 1 {
		t.Fatal("la reactivada queda activa")
	}
	dos := int64(2)
	if c, err := demo.Cortar(t.Context(), e.pool, &dos); err != nil || c {
		t.Fatalf("la reactivada vuelve a enviar: %v %v", c, err)
	}
	if got := e.filaEmpresa(3); got != manual {
		t.Fatal("la empresa manual sigue sin cambios")
	}

	// La lista vacía no toca nada, tampoco confirmando.
	e.argos.con(func() { e.argos.empresasLectura = []map[string]any{} })
	res, err = e.mod.ReleerEmpresas.Ejecutar(pruebas.ContextoSistema(e.pool), id, argos.RelecturaRevision)
	if err != nil || !res.ListaVacia || len(res.Retiradas) != 0 {
		t.Fatalf("lista vacía: %+v %v", res, err)
	}
	alcance := e.consultarTexto(`SELECT empresas::text FROM integracion.conectores WHERE id = $1`, id)
	if r := admin.pedir(http.MethodPost, ruta+"?confirmar_retiro=1,2,5", nil); r.status != 200 || r.cuerpo["listaVacia"] != true {
		t.Fatalf("lista vacía confirmando: %d %s", r.status, r.crudo)
	}
	if got := e.consultarTexto(`SELECT empresas::text FROM integracion.conectores WHERE id = $1`, id); got != alcance || e.contar(`SELECT count(*) FROM nucleo.empresas WHERE id IN (1, 2, 5) AND activa`) != 3 {
		t.Fatalf("la lista vacía confirmando no toca nada: %s", got)
	}
}

// I1: si Argos devuelve la lista vacía o ninguna empresa activa, la relectura no deja al conector sin
// alcance (se descartarían los webhooks de las empresas reales) ni retira nada.
func TestReleerEmpresasSinActivasNoTocaElAlcance(t *testing.T) {
	e := nuevoEntorno(t)
	_, id, secreto := e.conectado()
	if _, err := e.pool.Exec(t.Context(), `UPDATE nucleo.empresas SET origen = 'argos' WHERE id = 1`); err != nil {
		t.Fatal(err)
	}
	if _, err := e.pool.Exec(t.Context(), `UPDATE integracion.conectores SET alcance_global = false, empresas = '{1}' WHERE id = $1`, id); err != nil {
		t.Fatal(err)
	}
	promesa := int64(890000) + int64(e.contar(`SELECT count(*)::int FROM integracion.outbox`))
	for _, c := range []struct {
		nombre string
		lista  []map[string]any
	}{
		{"lista vacía", []map[string]any{}},
		{"ninguna activa", []map[string]any{empresaLeida(1, "Empresa 1", nil, false, false), empresaLeida(8, "Otra", nil, false, false)}},
	} {
		e.argos.con(func() { e.argos.empresasLectura = c.lista })
		for _, origen := range []string{argos.RelecturaRevision, argos.RelecturaSincronizacion} {
			res, err := e.mod.ReleerEmpresas.Ejecutar(pruebas.ContextoSistema(e.pool), id, origen)
			if err != nil || !res.SinActivas || len(res.Retiradas) != 0 {
				t.Fatalf("%s (%s): %+v %v", c.nombre, origen, res, err)
			}
		}
		if got := e.consultarTexto(`SELECT empresas::text FROM integracion.conectores WHERE id = $1`, id); got != "{1}" {
			t.Fatalf("%s: el alcance sigue siendo {1}: %s", c.nombre, got)
		}
		if n := e.contar(`SELECT count(*) FROM nucleo.empresas WHERE id = 1 AND activa`); n != 1 {
			t.Fatalf("%s: la empresa 1 sigue activa", c.nombre)
		}
		if n := e.contar(`SELECT count(*) FROM integracion.conectores WHERE id = $1 AND empresas_releidas_en IS NOT NULL`, id); n != 1 {
			t.Fatalf("%s: la relectura queda anotada", c.nombre)
		}
		promesa++
		r := e.procesarWebhook(id, secreto, argos.EventoPromesaCreada, map[string]any{"promesa_id": promesa, "empresa_id": 1, "cliente_id": 1201,
			"servicio_id": 4410, "tipo": "promesa", "canal": "ia", "vence": "2026-12-29T06:00:00.000Z"})
		if r.Resultado != "aplicado" {
			t.Fatalf("%s: un webhook de la empresa 1 se procesa: %+v %s", c.nombre, r, e.omitidoDe(r.EntranteID))
		}
	}
}

// Revisión 2 de la PR #430: la relectura automática solo agrega y actualiza. Alcance {1, 2} con las
// dos empresas manuales y sin alcance global; Argos devuelve solo la 77 (activa y demo). Las 1 y 2
// siguen en el alcance (quedan en retiro pendiente), la 77 se agrega y un webhook de la 2 se procesa.
func TestReleerEmpresasAutomaticaNoSacaManuales(t *testing.T) {
	e := nuevoEntorno(t)
	admin, id, secreto := e.conectado()
	for _, sql := range []string{
		`UPDATE nucleo.empresas SET origen = 'manual' WHERE id = 1`,
		`INSERT INTO nucleo.empresas (id, nombre, nit, origen) VALUES (2, 'Manual Dos', '', 'manual') ON CONFLICT (id) DO UPDATE SET origen = 'manual', activa = true`,
	} {
		if _, err := e.pool.Exec(t.Context(), sql); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := e.pool.Exec(t.Context(), `UPDATE integracion.conectores SET alcance_global = false, empresas = '{1,2}' WHERE id = $1`, id); err != nil {
		t.Fatal(err)
	}
	e.argos.con(func() { e.argos.empresasLectura = []map[string]any{empresaLeida(77, "Fibra Demo", nil, true, true)} })
	for _, origen := range []string{argos.RelecturaRevision, argos.RelecturaSincronizacion, argos.RelecturaWebhook} {
		res, err := e.mod.ReleerEmpresas.Ejecutar(pruebas.ContextoSistema(e.pool), id, origen)
		if err != nil || len(res.Retiradas)+len(res.FueraDeAlcance) != 0 || len(res.RetiroPendiente) != 2 {
			t.Fatalf("%s: %+v %v", origen, res, err)
		}
	}
	if got := e.consultarTexto(`SELECT empresas::text FROM integracion.conectores WHERE id = $1`, id); got != "{1,2,77}" {
		t.Fatalf("el alcance suma la 77 y conserva las manuales: %s", got)
	}
	if got := e.consultarTexto(`SELECT empresas_retiro_pendiente::text FROM integracion.conectores WHERE id = $1`, id); got != "{1,2}" {
		t.Fatalf("1 y 2 quedan en retiro pendiente: %s", got)
	}
	if n := e.contar(`SELECT count(*) FROM nucleo.empresas WHERE id IN (1, 2) AND activa`) + e.contar(`SELECT count(*) FROM nucleo.empresas WHERE id = 77 AND activa AND demo`); n != 3 {
		t.Fatalf("ninguna se retira y la 77 queda registrada como demo: %d", n)
	}
	est := admin.pedir(http.MethodGet, "/api/v1/integraciones/argosisp/estado", nil)
	if pend, _ := est.cuerpo["retiroPendiente"].(map[string]any); est.status != 200 || pend == nil || len(pend["empresas"].([]any)) != 2 {
		t.Fatalf("el estado muestra el retiro pendiente: %d %s", est.status, est.crudo)
	}
	promesa := int64(870000) + int64(e.contar(`SELECT count(*)::int FROM integracion.outbox`))
	r := e.procesarWebhook(id, secreto, argos.EventoPromesaCreada, map[string]any{"promesa_id": promesa, "empresa_id": 2, "cliente_id": 1201,
		"servicio_id": 4410, "tipo": "promesa", "canal": "ia", "vence": "2026-12-29T06:00:00.000Z"})
	if r.Resultado != "aplicado" {
		t.Fatalf("un webhook de la empresa 2 se procesa: %+v %s", r, e.omitidoDe(r.EntranteID))
	}

	// Confirmando (administrador con alcance global y los ids del plan) las manuales salen del
	// alcance, pero no se retiran: RetirarEmpresa solo marca las de origen argos.
	ruta := fmt.Sprintf("/api/v1/integraciones/conectores/%d/releer-empresas", id)
	if r := admin.pedir(http.MethodPost, ruta, map[string]any{"confirmar_retiro": []int64{2, 1}}); r.status != 409 || r.cuerpo["type"] != "urn:iris:problema:ultima_empresa_real" {
		t.Fatalf("dejaría solo la demo: %d %s", r.status, r.crudo)
	}
	e.argos.con(func() {
		e.argos.empresasLectura = append(e.argos.empresasLectura, empresaLeida(5, "Cable Real", "99", true, false))
	})
	r2 := admin.pedir(http.MethodPost, ruta, map[string]any{"confirmar_retiro": []int64{2, 1}})
	if r2.status != 200 {
		t.Fatalf("confirmar con el cuerpo: %d %s", r2.status, r2.crudo)
	}
	if fuera, _ := r2.cuerpo["fueraDeAlcance"].([]any); len(fuera) != 2 {
		t.Fatalf("las dos salen del alcance: %s", r2.crudo)
	}
	if retiradas, _ := r2.cuerpo["retiradas"].([]any); len(retiradas) != 0 {
		t.Fatalf("una manual solo sale del alcance: %s", r2.crudo)
	}
	if got := e.consultarTexto(`SELECT empresas::text FROM integracion.conectores WHERE id = $1`, id); got != "{5,77}" {
		t.Fatalf("alcance tras confirmar: %s", got)
	}
	if n := e.contar(`SELECT count(*) FROM nucleo.empresas WHERE id IN (1, 2) AND activa AND retirada_en IS NULL`); n != 2 {
		t.Fatal("las manuales siguen activas en Iris")
	}
}

// Alcance {1 real, 77 demo}; Argos devuelve solo la 77. La relectura automática no retira la 1 (ni
// cuenta la demo como si sostuviera al conector) y el alcance sigue con la 1. Confirmar con una lista
// distinta del plan da 409 plan_cambiado (con el plan nuevo) y no cambia nada; sin alcance global, 403.
func TestReleerEmpresasNoRetiraLaRealPorLaDemo(t *testing.T) {
	e := nuevoEntorno(t)
	admin, id, _ := e.conectado()
	for _, sql := range []string{
		`UPDATE nucleo.empresas SET origen = 'argos', nit = '111', demo = false WHERE id = 1`,
		`INSERT INTO nucleo.empresas (id, nombre, nit, origen, demo, demo_origen) VALUES (77, 'Fibra Demo', '', 'argos', true, 'argos')
			ON CONFLICT (id) DO UPDATE SET demo = true, demo_origen = 'argos', activa = true`,
	} {
		if _, err := e.pool.Exec(t.Context(), sql); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := e.pool.Exec(t.Context(), `UPDATE integracion.conectores SET alcance_global = false, empresas = '{1,77}' WHERE id = $1`, id); err != nil {
		t.Fatal(err)
	}
	demo.Invalidar()
	alcance := func() string {
		return e.consultarTexto(`SELECT empresas::text FROM integracion.conectores WHERE id = $1`, id)
	}
	fila := e.filaEmpresa(1)
	e.argos.con(func() { e.argos.empresasLectura = []map[string]any{empresaLeida(77, "Fibra Demo", "", true, true)} })
	for _, origen := range []string{argos.RelecturaRevision, argos.RelecturaSincronizacion, argos.RelecturaWebhook} {
		res, err := e.mod.ReleerEmpresas.Ejecutar(pruebas.ContextoSistema(e.pool), id, origen)
		if err != nil || len(res.Retiradas) != 0 || len(res.RetiroPendiente) != 1 || res.RetiroPendiente[0].ID != 1 {
			t.Fatalf("%s: %+v %v", origen, res, err)
		}
	}
	if alcance() != "{1,77}" || e.filaEmpresa(1) != fila {
		t.Fatalf("la 1 sigue en el alcance y sin cambios: %s", alcance())
	}

	ruta := fmt.Sprintf("/api/v1/integraciones/conectores/%d/releer-empresas", id)
	// Sin confirmar: el plan.
	r := admin.pedir(http.MethodPost, ruta, nil)
	if por, _ := r.cuerpo["porConfirmar"].([]any); r.status != 200 || len(por) != 1 || por[0].(map[string]any)["id"] != float64(1) ||
		por[0].(map[string]any)["motivo"] != "fuera_de_alcance" {
		t.Fatalf("el plan: %d %s", r.status, r.crudo)
	}
	// Una lista distinta del plan: 409 con el plan nuevo; nada cambia.
	for _, lista := range []string{"1,4", "4", "77"} {
		r = admin.pedir(http.MethodPost, ruta+"?confirmar_retiro="+lista, nil)
		por, _ := r.cuerpo["porConfirmar"].([]any)
		if r.status != 409 || r.cuerpo["type"] != "urn:iris:problema:plan_cambiado" || len(por) != 1 || por[0].(map[string]any)["id"] != float64(1) {
			t.Fatalf("lista %s distinta del plan: %d %s", lista, r.status, r.crudo)
		}
	}
	if r := admin.pedir(http.MethodPost, ruta+"?confirmar_retiro=uno", nil); r.status != 422 {
		t.Fatalf("una lista que no son ids: %d %s", r.status, r.crudo)
	}
	// La lista exacta, pero dejaría al conector solo con la demo: 409 ultima_empresa_real.
	if r := admin.pedir(http.MethodPost, ruta+"?confirmar_retiro=1", nil); r.status != 409 || r.cuerpo["type"] != "urn:iris:problema:ultima_empresa_real" {
		t.Fatalf("la última real: %d %s", r.status, r.crudo)
	}
	if alcance() != "{1,77}" || e.filaEmpresa(1) != fila {
		t.Fatalf("los 409 no cambian nada: %s", alcance())
	}
	// Sin alcance global (el permiso limitado a una zona): 403, antes de llamar a Argos.
	var usuario int64
	if err := e.pool.QueryRow(t.Context(), `SELECT min(id) FROM nucleo.usuarios`).Scan(&usuario); err != nil {
		t.Fatal(err)
	}
	antes := e.argos.llamadasA("/api/v1/integraciones/iris/empresas")
	zona := map[nucleo.Permiso][]contexto.Alcance{nucleo.PermIntegracionesReleerEmpresas: {{ZonaID: 3}}, nucleo.PermEmpresasTodas: {{ZonaID: 3}}}
	_, err := e.mod.ReleerEmpresasBoton(conAlcances(e.pool, usuario, zona), argos.EntradaReleerEmpresas{ID: id, Confirmar: true, ConfirmarRetiro: []int64{1}})
	var p *nucleo.Problema
	if !errors.As(err, &p) || p.Status != 403 {
		t.Fatalf("confirmar sin alcance global: %v", err)
	}
	if e.argos.llamadasA("/api/v1/integraciones/iris/empresas") != antes || alcance() != "{1,77}" {
		t.Fatal("el 403 no llama a Argos ni cambia nada")
	}
	// Con el permiso global pero sin empresas.todas global, tampoco.
	sinTodas := map[nucleo.Permiso][]contexto.Alcance{nucleo.PermIntegracionesReleerEmpresas: nil, nucleo.PermEmpresasTodas: {{ZonaID: 3}}}
	if _, err := e.mod.ReleerEmpresasBoton(conAlcances(e.pool, usuario, sinTodas), argos.EntradaReleerEmpresas{ID: id, Confirmar: true, ConfirmarRetiro: []int64{1}}); !errors.As(err, &p) || p.Status != 403 {
		t.Fatalf("confirmar sin empresas.todas global: %v", err)
	}
	// Sin confirmar, el mismo usuario sí relee (solo agrega y actualiza).
	if _, err := e.mod.ReleerEmpresasBoton(conAlcances(e.pool, usuario, zona), argos.EntradaReleerEmpresas{ID: id}); err != nil {
		t.Fatalf("releer sin confirmar con el permiso por zona: %v", err)
	}
}

// Frenos del retiro: una lectura paginada no saca nada del alcance, ni confirmando; el NIT no se borra
// si Argos no lo manda o lo manda vacío; una empresa de Argos se retira solo confirmando y lo suyo
// que esperaba en la cola vuelve a salir al reactivarse.
func TestReleerEmpresasFrenosDelRetiro(t *testing.T) {
	e := nuevoEntorno(t)
	for _, sql := range []string{
		`UPDATE nucleo.empresas SET nombre = 'Empresa 1', nit = '111', origen = 'argos' WHERE id = 1`,
		`INSERT INTO nucleo.empresas (id, nombre, nit, origen) VALUES (2, 'Cable Sur', '222', 'argos'), (3, 'Cable Este', '', 'argos'),
			(4, 'Cable Oeste', '', 'argos'), (9, 'Manual', '', 'manual')`,
	} {
		if _, err := e.pool.Exec(t.Context(), sql); err != nil {
			t.Fatal(err)
		}
	}
	admin, id, _ := e.conectado()
	if _, err := e.pool.Exec(t.Context(), `UPDATE integracion.conectores SET alcance_global = false, empresas = '{1,2,3,4}' WHERE id = $1`, id); err != nil {
		t.Fatal(err)
	}
	ctx := pruebas.ContextoSistema(e.pool)
	releer := func(origen string) argos.ResultadoEmpresas {
		t.Helper()
		res, err := e.mod.ReleerEmpresas.Ejecutar(ctx, id, origen)
		if err != nil {
			t.Fatal(err)
		}
		return res
	}
	retiradas := func() int { return e.contar(`SELECT count(*) FROM nucleo.empresas WHERE NOT activa`) }
	alcance := func() string {
		return e.consultarTexto(`SELECT empresas::text FROM integracion.conectores WHERE id = $1`, id)
	}
	ruta := fmt.Sprintf("/api/v1/integraciones/conectores/%d/releer-empresas", id)

	// Paginada (trae nextCursor): puede estar incompleta, no retira nada ni saca nada del alcance.
	e.argos.con(func() {
		e.argos.empresasLectura = []map[string]any{empresaLeida(1, "Empresa 1", nil, true, false), empresaLeida(2, "Cable Sur", "", false, false)}
		e.argos.empresasCursor = "pagina-2"
	})
	if res := releer(argos.RelecturaRevision); !res.Paginada || len(res.Retiradas) != 0 {
		t.Fatalf("paginada: %+v", res)
	}
	if retiradas() != 0 || alcance() != "{1,2,3,4}" {
		t.Fatalf("paginada no retira nada: %d %s", retiradas(), alcance())
	}
	// N2 y nit 6: sin NIT o con "nit": "" en la lectura, el que tenía Iris se conserva.
	if n := e.contar(`SELECT count(*) FROM nucleo.empresas WHERE (id, nit) IN ((1, '111'), (2, '222'))`); n != 2 {
		t.Fatal("el NIT no se borra cuando Argos no lo manda o lo manda vacío")
	}
	// El botón tampoco retira con una paginada, ni confirmando.
	if r := admin.pedir(http.MethodPost, ruta+"?confirmar_retiro=2,3,4", nil); r.status != 200 || r.cuerpo["paginada"] != true || retiradas() != 0 || alcance() != "{1,2,3,4}" {
		t.Fatalf("botón con paginada: %d %s", r.status, r.crudo)
	}
	e.argos.con(func() { e.argos.empresasCursor = "" })

	// Automática con tres por salir (2 inactiva; 3 y 4 dejan de venir): no saca ninguna y quedan
	// pendientes de confirmar (auditado una vez; el mismo conjunto conserva su fecha).
	auditadas := func() int {
		return e.contar(`SELECT count(*) FROM auditoria.acciones WHERE accion = 'integraciones.releer_empresas' AND entrada->>'origen' = 'revision'`)
	}
	antesAudit := auditadas()
	res := releer(argos.RelecturaRevision)
	if len(res.RetiroPendiente) != 3 || len(res.Retiradas) != 0 || retiradas() != 0 || alcance() != "{1,2,3,4}" {
		t.Fatalf("automática: %+v %d %s", res, retiradas(), alcance())
	}
	if got := e.consultarTexto(`SELECT empresas_retiro_pendiente::text FROM integracion.conectores WHERE id = $1`, id); got != "{2,3,4}" {
		t.Fatalf("retiro pendiente anotado: %s", got)
	}
	if auditadas() != antesAudit+1 {
		t.Fatal("el retiro pendiente queda auditado")
	}
	desde := e.consultarTexto(`SELECT empresas_retiro_pendiente_en::text FROM integracion.conectores WHERE id = $1`, id)
	releer(argos.RelecturaWebhook)
	if got := e.consultarTexto(`SELECT empresas_retiro_pendiente_en::text FROM integracion.conectores WHERE id = $1`, id); got != desde || auditadas() != antesAudit+1 {
		t.Fatal("el mismo retiro pendiente conserva su fecha y no se vuelve a auditar")
	}

	// Una sola por salir tampoco sale sola (ya no hay «una por vez» automática).
	e.argos.con(func() {
		e.argos.empresasLectura = []map[string]any{empresaLeida(1, "Empresa 1", nil, true, false), empresaLeida(2, "Cable Sur", nil, true, false),
			empresaLeida(3, "Cable Este", nil, true, false), empresaLeida(4, "Cable Oeste", nil, false, false)}
	})
	if res := releer(argos.RelecturaRevision); len(res.Retiradas) != 0 || len(res.RetiroPendiente) != 1 || retiradas() != 0 {
		t.Fatalf("una sola: %+v", res)
	}
	// Confirmada en el botón: se retira, sale del alcance y el pendiente se limpia.
	if r := admin.pedir(http.MethodPost, ruta+"?confirmar_retiro=4", nil); r.status != 200 || retiradas() != 1 {
		t.Fatalf("confirmar la 4: %d %s", r.status, r.crudo)
	}
	if n := e.contar(`SELECT count(*) FROM nucleo.empresas WHERE id = 4 AND NOT activa AND retirada_motivo = 'inactiva_en_argos'`); n != 1 {
		t.Fatal("la 4 queda retirada")
	}
	if n := e.contar(`SELECT count(*) FROM integracion.conectores WHERE id = $1 AND empresas_retiro_pendiente IS NULL AND empresas_retiro_pendiente_en IS NULL`, id); n != 1 {
		t.Fatal("el retiro pendiente se limpia")
	}
	if got := alcance(); got != "{1,2,3}" {
		t.Fatalf("alcance sin la retirada: %s", got)
	}

	// Lo de la empresa retirada que esperaba en la cola (empresa_retirada) vuelve a salir al reactivarse,
	// también en la relectura automática.
	var pendiente int64
	if err := e.pool.QueryRow(t.Context(), `INSERT INTO integracion.pendientes (empresa_id, sistema, operacion, idempotency_key, entidad, entidad_id, metodo,
		ruta, payload, depende_de, datos_incompletos, estado, proximo_intento, codigo_error, ultimo_error)
		VALUES (4, 'argosisp', 'consumo', 'iris:prueba:retirada-4', 'orden', '1', 'POST', '/prueba', '{}', '{}', false, 'pendiente',
			now() + interval '1 hour', 'empresa_retirada', 'empresa retirada') RETURNING id`).Scan(&pendiente); err != nil {
		t.Fatal(err)
	}
	e.argos.con(func() { e.argos.empresasLectura[3] = empresaLeida(4, "Cable Oeste", nil, true, false) })
	if res := releer(argos.RelecturaRevision); len(res.Reactivadas) != 1 || alcance() != "{1,2,3,4}" {
		t.Fatalf("reactivar la 4: %+v %s", res, alcance())
	}
	if n := e.contar(`SELECT count(*) FROM integracion.pendientes WHERE id = $1 AND estado = 'pendiente' AND proximo_intento <= now() AND intentos = 0`, pendiente); n != 1 {
		t.Fatal("lo que esperaba por empresa_retirada vuelve a la cola al reactivarse")
	}

	// El botón confirma varias a la vez con la lista exacta; la manual 9 (fuera del alcance) no se toca.
	e.argos.con(func() {
		e.argos.empresasLectura = []map[string]any{empresaLeida(1, "Empresa 1", nil, true, false), empresaLeida(9, "Manual", nil, false, false)}
	})
	r := admin.pedir(http.MethodPost, ruta, nil)
	if por, _ := r.cuerpo["porConfirmar"].([]any); r.status != 200 || len(por) != 3 || retiradas() != 0 {
		t.Fatalf("el botón sin confirmar: %d %s", r.status, r.crudo)
	}
	r = admin.pedir(http.MethodPost, ruta+"?confirmar_retiro=4,3,2", nil)
	if got, _ := r.cuerpo["retiradas"].([]any); r.status != 200 || len(got) != 3 || retiradas() != 3 || alcance() != "{1}" {
		t.Fatalf("el botón confirmando retira las tres: %d %s", r.status, r.crudo)
	}
	if n := e.contar(`SELECT count(*) FROM nucleo.empresas WHERE id = 9 AND activa`); n != 1 {
		t.Fatal("activa: false no retira una empresa de origen manual")
	}
}

// 0.18.0 §2.5: un webhook de una empresa que Iris no conoce relee las empresas una vez (como mucho una
// cada pocos minutos por conector) y se procesa; si sigue fuera del alcance, se descarta con motivo.
// Una empresa retirada se descarta.
func TestReleerEmpresasPorWebhook(t *testing.T) {
	e := nuevoEntorno(t)
	admin, id, secreto := e.conectado()
	if _, err := e.pool.Exec(t.Context(), `UPDATE integracion.conectores SET alcance_global = false, empresas = '{1}' WHERE id = $1`, id); err != nil {
		t.Fatal(err)
	}
	e.argos.con(func() {
		e.argos.empresasLectura = []map[string]any{empresaLeida(1, "Empresa 1", nil, true, false), empresaLeida(7, "Cable Nuevo", "55", true, false)}
	})
	const lecturaEmpresas = "/api/v1/integraciones/iris/empresas"
	promesa := int64(880000) + int64(e.contar(`SELECT count(*)::int FROM integracion.outbox`))
	webhook := func(empresa int64) argos.ResultadoEntrante {
		promesa++
		return e.procesarWebhook(id, secreto, argos.EventoPromesaCreada, map[string]any{"promesa_id": promesa, "empresa_id": empresa, "cliente_id": 1201,
			"servicio_id": 4410, "tipo": "promesa", "canal": "ia", "vence": "2026-12-29T06:00:00.000Z"})
	}

	// Empresa desconocida que Argos sí trae: se relee, se registra y el webhook se aplica.
	if r := webhook(7); r.Resultado != "aplicado" {
		t.Fatalf("empresa nueva del alcance: %+v %s", r, e.omitidoDe(r.EntranteID))
	}
	if n := e.argos.llamadasA(lecturaEmpresas); n != 1 {
		t.Fatalf("una relectura: %d", n)
	}
	if n := e.contar(`SELECT count(*) FROM nucleo.empresas WHERE id = 7 AND nombre = 'Cable Nuevo' AND activa`); n != 1 {
		t.Fatal("la empresa nueva quedó registrada")
	}
	if n := e.contar(`SELECT count(*) FROM auditoria.acciones WHERE accion = 'integraciones.releer_empresas' AND entrada->>'origen' = 'webhook'
		AND entidad = 'conector' AND entidad_id = $1`, strconv.FormatInt(id, 10)); n != 1 {
		t.Fatalf("la relectura por webhook se audita: %d", n)
	}

	// Otra desconocida dentro de la espera: no se relee (límite) y el evento la descarta.
	r := webhook(9)
	if r.Resultado != "ignorado" || e.omitidoDe(r.EntranteID) != "empresa_fuera_de_alcance" {
		t.Fatalf("dentro de la espera: %+v %s", r, e.omitidoDe(r.EntranteID))
	}
	for range 3 {
		webhook(9)
	}
	if n := e.argos.llamadasA(lecturaEmpresas); n != 1 {
		t.Fatalf("el límite: una relectura cada %v por conector, hubo %d", argos.EsperaRelecturaWebhook, n)
	}

	// Pasada la espera: relee una vez y, si sigue fuera del alcance, la descarta con motivo.
	pasarEspera := func() {
		if _, err := e.pool.Exec(t.Context(), `UPDATE integracion.conectores SET empresas_releidas_en = now() - interval '10 minutes' WHERE id = $1`, id); err != nil {
			t.Fatal(err)
		}
	}
	pasarEspera()
	r = webhook(9)
	if r.Resultado != "ignorado" || e.omitidoDe(r.EntranteID) != "empresa_fuera_de_alcance" {
		t.Fatalf("sigue fuera del alcance: %+v %s", r, e.omitidoDe(r.EntranteID))
	}
	if n := e.argos.llamadasA(lecturaEmpresas); n != 2 {
		t.Fatalf("pasada la espera se relee: %d", n)
	}

	// M4: Argos falla al releer. El webhook sigue como antes de la 0.18.0 y la siguiente relectura por
	// webhook espera al menos EsperaTrasErrorWebhook (no se llama a Argos con cada webhook).
	pasarEspera()
	e.argos.con(func() { e.argos.empresasFalla = true })
	antesFalla := e.argos.llamadasA(lecturaEmpresas)
	webhook(9)
	trasFalla := e.argos.llamadasA(lecturaEmpresas)
	if trasFalla <= antesFalla {
		t.Fatal("pasada la espera se intenta releer")
	}
	for range 3 {
		webhook(9)
	}
	if n := e.argos.llamadasA(lecturaEmpresas); n != trasFalla {
		t.Fatalf("después de un error, la siguiente relectura por webhook espera: %d llamadas más", n-trasFalla)
	}
	if _, err := e.pool.Exec(t.Context(), `UPDATE integracion.conectores SET empresas_releer_error_en = now() - interval '61 seconds' WHERE id = $1`, id); err != nil {
		t.Fatal(err)
	}
	webhook(9)
	if n := e.argos.llamadasA(lecturaEmpresas); n <= trasFalla {
		t.Fatal("pasado el minuto se vuelve a intentar")
	}
	e.argos.con(func() { e.argos.empresasFalla = false })

	// Argos la desactiva: la relectura automática no la retira (sus webhooks se siguen procesando);
	// confirmada en el botón, se retira y el webhook se descarta.
	e.argos.con(func() { e.argos.empresasLectura[1] = empresaLeida(7, "Cable Nuevo", "55", false, false) })
	if res, err := e.mod.ReleerEmpresas.Ejecutar(pruebas.ContextoSistema(e.pool), id, argos.RelecturaRevision); err != nil || len(res.Retiradas) != 0 || len(res.RetiroPendiente) != 1 {
		t.Fatalf("la automática no retira la 7: %+v %v", res, err)
	}
	if r := webhook(7); r.Resultado != "aplicado" {
		t.Fatalf("pendiente de confirmar, la 7 sigue: %+v %s", r, e.omitidoDe(r.EntranteID))
	}
	if r := admin.pedir(http.MethodPost, fmt.Sprintf("/api/v1/integraciones/conectores/%d/releer-empresas?confirmar_retiro=7", id), nil); r.status != 200 {
		t.Fatalf("confirmar la 7: %d %s", r.status, r.crudo)
	}
	pasarEspera()
	r = webhook(7)
	if r.Resultado != "ignorado" || e.omitidoDe(r.EntranteID) != "empresa_retirada" {
		t.Fatalf("empresa retirada: %+v %s", r, e.omitidoDe(r.EntranteID))
	}
	if n := e.contar(`SELECT count(*) FROM nucleo.empresas WHERE id = 7 AND NOT activa`); n != 1 {
		t.Fatal("sigue retirada (nunca se borra)")
	}
	// La empresa conocida no relee.
	antes := e.argos.llamadasA(lecturaEmpresas)
	if r := webhook(1); r.Resultado != "aplicado" {
		t.Fatalf("empresa conocida: %+v", r)
	}
	if n := e.argos.llamadasA(lecturaEmpresas); n != antes {
		t.Fatal("una empresa conocida no relee")
	}
}
