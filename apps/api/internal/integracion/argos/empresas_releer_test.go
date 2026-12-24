package argos_test

import (
	"fmt"
	"net/http"
	"testing"

	"github.com/HCDestroyer/iris/apps/api/internal/integracion/argos"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// filaEmpresa: la fila completa de una empresa (para comprobar que no cambió en nada).
func (e *entorno) filaEmpresa(id int64) string {
	e.t.Helper()
	return e.consultarTexto(`SELECT row_to_json(x)::text FROM (SELECT * FROM nucleo.empresas WHERE id = $1) x`, id)
}

// Contrato 0.18.0 §2.5 y §15: «Releer empresas» con un Argos sin la ruta no cambia nada; con la ruta
// registra las nuevas, actualiza nombre y NIT, enciende la marca demo, retira sin borrar las inactivas
// y las que dejan de venir (fuera de los selectores, solo lectura, sin envíos), no toca una empresa
// manual, es idempotente y reactiva la que vuelve activa.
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
		}
	})
	eventosAntes := e.contar(`SELECT count(*) FROM integracion.outbox WHERE evento IN ('empresa.creada', 'empresa.actualizada')`)
	r = admin.pedir(http.MethodPost, ruta, nil)
	if r.status != 200 || r.cuerpo["sinRuta"] != false {
		t.Fatalf("releer: %d %s", r.status, r.crudo)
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

	// La lista vacía no retira nada.
	e.argos.con(func() { e.argos.empresasLectura = []map[string]any{} })
	res, err = e.mod.ReleerEmpresas.Ejecutar(pruebas.ContextoSistema(e.pool), id, argos.RelecturaRevision)
	if err != nil || !res.ListaVacia || len(res.Retiradas) != 0 {
		t.Fatalf("lista vacía: %+v %v", res, err)
	}
}

// 0.18.0 §2.5: un webhook de una empresa que Iris no conoce relee las empresas una vez (como mucho una
// cada pocos minutos por conector) y se procesa; si sigue fuera del alcance, se descarta con motivo.
// Una empresa retirada se descarta.
func TestReleerEmpresasPorWebhook(t *testing.T) {
	e := nuevoEntorno(t)
	_, id, secreto := e.conectado()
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
	if n := e.contar(`SELECT count(*) FROM auditoria.acciones WHERE accion = 'integraciones.releer_empresas' AND entrada->>'origen' = 'webhook'`); n != 1 {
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

	// Argos la desactiva: la relectura la retira y el webhook se descarta.
	e.argos.con(func() { e.argos.empresasLectura[1] = empresaLeida(7, "Cable Nuevo", "55", false, false) })
	if res, err := e.mod.ReleerEmpresas.Ejecutar(pruebas.ContextoSistema(e.pool), id, argos.RelecturaRevision); err != nil || len(res.Retiradas) != 1 {
		t.Fatalf("retirar la 7: %+v %v", res, err)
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
