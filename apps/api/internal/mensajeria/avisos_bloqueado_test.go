package mensajeria_test

import (
	"fmt"
	"maps"
	"net/http"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/HCDestroyer/iris/apps/api/internal/integracion/argos"
	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria"
)

// Contrato 0.15.1 §6.6 y §13.3 (bloque C de §10.15): un aviso auto que se queda sin canal después del
// 202 y antes del primer envío termina con un solo aviso.bloqueado (canal_no_disponible) y nada
// después; con un canal explícito, una baja posterior al encolado termina en aviso.fallido con motivo
// baja. Con un contrato menor (de Argos o de Iris), todo sigue como en la 0.15.0.

// conIris0151 y conIris0150 fijan la versión de Iris (ContratoIris) en la configuración. Sin ellas,
// Iris habla la suya (argos.ContratoIris, 0.20.1), que incluye la 0.15.1.
func conIris0151(c *mensajeria.Config) { c.ContratoIris = "0.15.1" }
func conIris0150(c *mensajeria.Config) { c.ContratoIris = "0.15.0" }

// Con la versión de esta Iris (0.20.1, sin fijarla) el bloque C se enciende solo con el contrato
// acordado: con un Argos que habla la 0.18.0 o más, aviso.bloqueado; con uno que habla la 0.15.0 (Argos 1.45),
// aviso.fallido como en la 0.15.0.
func TestBloqueCConLaVersionDeIris(t *testing.T) {
	if argos.ContratoIris != "0.20.1" {
		t.Fatalf("ContratoIris: %s", argos.ContratoIris)
	}
	for _, c := range []struct {
		argos            string
		estado, motivo   string
		bloqueo, fallido int
	}{
		{"0.20.1", "bloqueado", "canal_no_disponible", 1, 0},
		{"0.20.0", "bloqueado", "canal_no_disponible", 1, 0},
		{"0.19.0", "bloqueado", "canal_no_disponible", 1, 0},
		{"0.18.0", "bloqueado", "canal_no_disponible", 1, 0},
		{"0.15.0", "fallido", "rechazado_por_canal", 0, 1},
	} {
		t.Run("argos "+c.argos, func(t *testing.T) {
			e := nuevoEntorno(t, nil)
			e.usarContrato(c.argos)
			e.usarAlcance("{1,2}")
			id := e.avisoEnSilencioConBaja("auto")
			e.terminarSilencio(id)
			e.exigir(e.pedir(http.MethodGet, "/api/v1/mensajeria/avisos/"+id, e.token, "", nil), http.StatusOK,
				"estado", c.estado, "motivo", c.motivo)
			e.exigirWebhooks(id, c.bloqueo, c.fallido, 0)
		})
	}
}

// usarAlcance fija el alcance del conector Argos (aviso.bloqueado solo va a empresas del alcance).
func (e *entorno) usarAlcance(empresas string) {
	e.t.Helper()
	var antes []int64
	var global *bool
	if err := e.bd.QueryRow(e.ctx, `SELECT empresas, alcance_global FROM integracion.conectores WHERE id = $1`, e.conector).Scan(&antes, &global); err != nil {
		e.t.Fatal(err)
	}
	e.t.Cleanup(func() {
		_, _ = e.bd.Exec(e.ctx, `UPDATE integracion.conectores SET empresas = $2, alcance_global = $3 WHERE id = $1`, e.conector, antes, global)
	})
	if _, err := e.bd.Exec(e.ctx, `UPDATE integracion.conectores SET empresas = $2::bigint[], alcance_global = false WHERE id = $1`, e.conector, empresas); err != nil {
		e.t.Fatal(err)
	}
}

// avisoEnSilencioConBaja pide un aviso a las 22:00 de Guatemala (espera al final del silencio), comprueba
// que espera y da la baja del cliente mientras tanto.
func (e *entorno) avisoEnSilencioConBaja(preferido string) string {
	e.t.Helper()
	*e.reloj = time.Date(2026, 11, 6, 4, 0, 0, 0, time.UTC)
	c := e.cliente(1, "5512-3344")
	e.consentir(c, "acepta", e.reloj.Add(-time.Hour))
	cuerpo := avisoPorVencer(c, "2026-11-20")
	cuerpo["canal_preferido"] = preferido
	r := e.avisar(fmt.Sprintf("argos:aviso:factura_por_vencer:%d", c), cuerpo)
	e.exigir(r, http.StatusAccepted, "estado", "en_cola")
	id := r.cuerpo["aviso_id"].(string)
	if espera := e.enviar(id); espera <= 0 {
		e.t.Fatalf("en silencio debía esperar: %v", espera)
	}
	e.exigir(e.consentir(c, "baja", e.reloj.Add(time.Minute)), http.StatusCreated, "estado_vigente", "baja")
	return id
}

// terminarSilencio corre los envíos al terminar el silencio (dos veces: el segundo no hace nada) y
// publica los webhooks.
func (e *entorno) terminarSilencio(ids ...string) {
	e.t.Helper()
	*e.reloj = time.Date(2026, 11, 6, 13, 1, 0, 0, time.UTC)
	for _, id := range ids {
		e.enviar(id)
		e.enviar(id)
	}
	e.publicar()
	e.publicar()
}

// exigirWebhooks: cuántos webhooks de cada evento de aviso recibió Argos por el aviso.
func (e *entorno) exigirWebhooks(id string, bloqueado, fallido, entregado int) {
	e.t.Helper()
	for evento, n := range map[string]int{"aviso.bloqueado": bloqueado, "aviso.fallido": fallido, "aviso.entregado": entregado} {
		if got := len(e.receptor.de(evento, "aviso_id", id)); got != n {
			e.t.Fatalf("%s del aviso %s: %d (esperaba %d)", evento, id, got, n)
		}
	}
	if n := e.contar(`SELECT count(*) FROM integracion.outbox WHERE evento = 'aviso.enviado' AND payload->>'aviso_id' = $1`, id); n != 0 {
		e.t.Fatalf("el aviso %s salió: %d", id, n)
	}
}

func TestAvisoAutoBloqueadoPorBajaEn0151(t *testing.T) {
	e := nuevoEntorno(t, conIris0151)
	e.usarContrato("0.15.1")
	e.usarAlcance("{1,2}")
	id := e.avisoEnSilencioConBaja("auto")
	e.terminarSilencio(id)

	e.exigir(e.pedir(http.MethodGet, "/api/v1/mensajeria/avisos/"+id, e.token, "", nil), http.StatusOK,
		"estado", "bloqueado", "motivo", "canal_no_disponible", "detalle", "whatsapp: baja")
	e.exigirWebhooks(id, 1, 0, 0)
	w := e.receptor.de("aviso.bloqueado", "aviso_id", id)[0]
	p := w.Cuerpo["payload"].(map[string]any)
	if claves := slices.Sorted(maps.Keys(p)); !slices.Equal(claves,
		[]string{"aviso_id", "canal", "cliente_id", "detalle", "empresa_id", "idempotency_key", "motivo", "origen"}) {
		t.Fatalf("campos del payload: %v", claves)
	}
	if p["motivo"] != "canal_no_disponible" || p["origen"] != "argos" || p["canal"] != "whatsapp" || p["detalle"] != "whatsapp: baja" ||
		fmt.Sprint(p["empresa_id"]) != "1" || p["idempotency_key"] == nil || p["cliente_id"] == nil {
		t.Fatalf("payload: %v", p)
	}
	if w.Cuerpo["evento"] != "aviso.bloqueado" {
		t.Fatalf("evento: %v", w.Cuerpo["evento"])
	}

	// Nada después: ni el vencimiento de los avisos sin acuse ni un intento más.
	*e.reloj = e.reloj.Add(100 * time.Hour)
	if _, err := e.m.VencerAvisos(e.ctx); err != nil {
		t.Fatal(err)
	}
	e.enviar(id)
	e.publicar()
	e.exigirWebhooks(id, 1, 0, 0)
	if n := e.contar(`SELECT count(*) FROM integracion.outbox WHERE evento = 'aviso.bloqueado' AND payload->>'aviso_id' = $1`, id); n != 1 {
		t.Fatalf("aviso.bloqueado en el outbox: %d", n)
	}
}

func TestAvisoExplicitoFallaConBajaEn0151(t *testing.T) {
	e := nuevoEntorno(t, conIris0151)
	e.usarContrato("0.15.1")
	e.usarAlcance("{1,2}")
	id := e.avisoEnSilencioConBaja("whatsapp")
	e.terminarSilencio(id)

	r := e.pedir(http.MethodGet, "/api/v1/mensajeria/avisos/"+id, e.token, "", nil)
	e.exigir(r, http.StatusOK, "estado", "fallido", "motivo", "baja")
	if r.cuerpo["detalle"] != nil {
		t.Fatalf("detalle: %v", r.cuerpo["detalle"])
	}
	e.exigirWebhooks(id, 0, 1, 0)
	p := e.receptor.de("aviso.fallido", "aviso_id", id)[0].Cuerpo["payload"].(map[string]any)
	if p["motivo"] != "baja" || p["detalle"] != nil || p["canal"] != "whatsapp" {
		t.Fatalf("payload: %v", p)
	}
}

// Con un contrato menor que 0.15.1 de cualquiera de los dos lados, sigue la 0.15.0: aviso.fallido,
// rechazado_por_canal, detalle baja, con auto y con un canal explícito.
func TestBajaAntesDelPrimerEnvioSinContrato0151(t *testing.T) {
	casos := map[string]struct {
		ajustar func(*mensajeria.Config)
		argos   string
	}{
		"argos 0.15.0": {conIris0151, "0.15.0"},
		"iris 0.15.0":  {conIris0150, "0.15.1"},
	}
	for nombre, caso := range casos {
		t.Run(nombre, func(t *testing.T) {
			e := nuevoEntorno(t, caso.ajustar)
			e.usarContrato(caso.argos)
			e.usarAlcance("{1,2}")
			ids := map[string]string{"auto": e.avisoEnSilencioConBaja("auto"), "whatsapp": e.avisoEnSilencioConBaja("whatsapp")}
			e.terminarSilencio(slices.Collect(maps.Values(ids))...)
			for preferido, id := range ids {
				e.exigir(e.pedir(http.MethodGet, "/api/v1/mensajeria/avisos/"+id, e.token, "", nil), http.StatusOK,
					"estado", "fallido", "motivo", "rechazado_por_canal", "detalle", "baja")
				e.exigirWebhooks(id, 0, 1, 0)
				if p := e.receptor.de("aviso.fallido", "aviso_id", id)[0].Cuerpo["payload"].(map[string]any); p["motivo"] != "rechazado_por_canal" || p["detalle"] != "baja" {
					t.Fatalf("%s: %v", preferido, p)
				}
			}
		})
	}
}

// El número de avisos de la empresa se desconecta mientras el aviso espera el silencio: con 0.15.1,
// el aviso auto queda bloqueado (aviso.bloqueado); con 0.15.0, falla con rechazado_por_canal.
func TestAvisoAutoConNumeroDesconectado(t *testing.T) {
	for _, contrato := range []string{"0.15.1", "0.15.0"} {
		t.Run(contrato, func(t *testing.T) {
			e := nuevoEntorno(t, func(c *mensajeria.Config) { c.Simulado = false; c.ContratoIris = "0.15.1" })
			e.usarContrato(contrato)
			e.usarAlcance("{1,2}")
			empresa := int64(2)
			canal, err := e.m.CrearCanal.Ejecutar(e.ctx, mensajeria.EntradaCrearCanal{EmpresaID: &empresa, Nombre: "Avisos", Numero: "+50222224445",
				PhoneNumberID: fmt.Sprint(time.Now().UnixNano() % 1e12), Token: "token-de-meta-0123456789abcdef", AppSecret: "app-secret-0123456789",
				VerifyToken: "verify-token-0123456789", AvisosEmpresa: ptrBool(true), Plantillas: map[string]mensajeria.PlantillaMeta{
					"factura_por_vencer": {Nombre: "factura_v1", Idioma: "es"}}})
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				_, _ = e.bd.Exec(e.ctx, `UPDATE mensajeria.canales SET avisos_empresa = false, activo = false WHERE id = $1`, canal.ID)
			})
			*e.reloj = time.Date(2026, 11, 6, 4, 0, 0, 0, time.UTC)
			c := e.cliente(2, "5512-7789")
			e.exigir(e.pedir(http.MethodPost, "/api/v1/mensajeria/consentimientos", e.otro, fmt.Sprintf("argos:consentimiento:2:%d:whatsapp:a", c),
				map[string]any{"empresa_id": 2, "cliente_id": c, "canal": "whatsapp", "estado": "acepta", "origen": "argos_panel", "ocurrido_en": e.reloj.Add(-time.Hour)}),
				http.StatusCreated)
			r := e.pedir(http.MethodPost, "/api/v1/mensajeria/avisos", e.otro, fmt.Sprintf("argos:aviso:factura_por_vencer:%d", c),
				map[string]any{"empresa_id": 2, "cliente_id": c, "plantilla": "factura_por_vencer", "canal_preferido": "auto",
					"variables": map[string]string{"monto": "250.00", "moneda": "GTQ", "vence_en": "2026-11-20"}})
			e.exigir(r, http.StatusAccepted, "estado", "en_cola")
			id := r.cuerpo["aviso_id"].(string)
			if espera := e.enviar(id); espera <= 0 {
				t.Fatalf("en silencio debía esperar: %v", espera)
			}
			if _, err := e.bd.Exec(e.ctx, `UPDATE mensajeria.canales SET activo = false WHERE id = $1`, canal.ID); err != nil {
				t.Fatal(err)
			}
			antes := len(e.meta.envios)
			e.terminarSilencio(id)
			if len(e.meta.envios) != antes {
				t.Fatal("salió a Meta con el número desconectado")
			}
			g := e.pedir(http.MethodGet, "/api/v1/mensajeria/avisos/"+id, e.otro, "", nil)
			if contrato == "0.15.1" {
				e.exigir(g, http.StatusOK, "estado", "bloqueado", "motivo", "canal_no_disponible", "detalle", "whatsapp: canal_no_disponible")
				e.exigirWebhooks(id, 1, 0, 0)
				return
			}
			e.exigir(g, http.StatusOK, "estado", "fallido", "motivo", "rechazado_por_canal", "detalle", "canal_no_disponible")
			e.exigirWebhooks(id, 0, 1, 0)
		})
	}
}

// Un aviso auto de una empresa fuera del alcance del conector: aviso.bloqueado se omitiría al
// entregarlo y Argos se quedaría sin final, así que sigue lo de la 0.15.0.
func TestAvisoAutoFueraDelAlcanceEn0151(t *testing.T) {
	e := nuevoEntorno(t, conIris0151)
	e.usarContrato("0.15.1")
	e.usarAlcance("{2}")
	id := e.avisoEnSilencioConBaja("auto")
	e.terminarSilencio(id)
	e.exigir(e.pedir(http.MethodGet, "/api/v1/mensajeria/avisos/"+id, e.token, "", nil), http.StatusOK,
		"estado", "fallido", "motivo", "rechazado_por_canal", "detalle", "baja")
	e.exigirWebhooks(id, 0, 1, 0)
	if n := e.contar(`SELECT count(*) FROM integracion.outbox WHERE evento = 'aviso.bloqueado' AND payload->>'aviso_id' = $1`, id); n != 0 {
		t.Fatalf("aviso.bloqueado fuera del alcance: %d", n)
	}
}

// Un aviso auto que ya intentó salir (un intento que el canal no aceptó o una reserva vencida) no
// puede terminar en aviso.bloqueado: la baja lo cierra con aviso.fallido y motivo baja.
func TestAvisoAutoQueYaIntentoSalirFallaConBaja(t *testing.T) {
	casos := map[string]string{
		"intentos": `UPDATE mensajeria.avisos SET intentos = 1 WHERE id = $1`,
		"reserva":  `UPDATE mensajeria.avisos SET enviado_en = '2026-11-06T12:50:00Z' WHERE id = $1`,
	}
	for nombre, sql := range casos {
		t.Run(nombre, func(t *testing.T) {
			e := nuevoEntorno(t, conIris0151)
			e.usarContrato("0.15.1")
			e.usarAlcance("{1,2}")
			id := e.avisoEnSilencioConBaja("auto")
			if _, err := e.bd.Exec(e.ctx, sql, id); err != nil {
				t.Fatal(err)
			}
			e.terminarSilencio(id)
			r := e.pedir(http.MethodGet, "/api/v1/mensajeria/avisos/"+id, e.token, "", nil)
			e.exigir(r, http.StatusOK, "estado", "fallido", "motivo", "baja")
			if r.cuerpo["detalle"] != nil {
				t.Fatalf("detalle: %v", r.cuerpo["detalle"])
			}
			e.exigirWebhooks(id, 0, 1, 0)
		})
	}
}

// Un aviso auto de Iris (origen iris) no cambia con la 0.15.1: no va a Argos.
func TestAvisoAutoDeIrisNoCambiaEn0151(t *testing.T) {
	e := nuevoEntorno(t, conIris0151)
	e.usarContrato("0.15.1")
	e.usarAlcance("{1,2}")
	c := e.cliente(1, "5512-3390")
	e.consentir(c, "acepta", e.reloj.Add(-2*time.Hour))
	e.exigir(e.consentir(c, "baja", e.reloj.Add(-time.Hour)), http.StatusCreated, "estado_vigente", "baja")
	id := uuid.New()
	if _, err := e.bd.Exec(e.ctx, `INSERT INTO mensajeria.avisos (id, empresa_id, cliente_id, plantilla, canal_preferido, prioridad, origen, estado, canal, destino)
		VALUES ($1, 1, $2, 'factura_por_vencer', 'auto', 'normal', 'iris', 'en_cola', 'whatsapp', '+50255123390')`, id, c); err != nil {
		t.Fatal(err)
	}
	e.enviar(id.String())
	e.publicar()
	var estado, motivo, detalle string
	if err := e.bd.QueryRow(e.ctx, `SELECT estado, motivo, detalle FROM mensajeria.avisos WHERE id = $1`, id).Scan(&estado, &motivo, &detalle); err != nil {
		t.Fatal(err)
	}
	if estado != "fallido" || motivo != "rechazado_por_canal" || detalle != "baja" {
		t.Fatalf("aviso de Iris: %s %s %s", estado, motivo, detalle)
	}
	if n := e.contar(`SELECT count(*) FROM integracion.outbox WHERE evento = 'aviso.bloqueado' AND payload->>'aviso_id' = $1`, id.String()); n != 0 {
		t.Fatalf("aviso.bloqueado de un aviso de Iris: %d", n)
	}
}

// Revocar el préstamo de un número (C2): un aviso auto de Argos que nunca salió por ese número queda
// bloqueado con aviso.bloqueado («whatsapp: prestamo_revocado»); con 0.15.0, falla como siempre.
func TestAvisoAutoAlRevocarPrestamo(t *testing.T) {
	for _, contrato := range []string{"0.15.1", "0.15.0"} {
		t.Run(contrato, func(t *testing.T) {
			e := nuevoEntorno(t, conIris0151)
			e.usarContrato(contrato)
			e.usarAlcance("{1,2}")
			p := nuevoPrestamoCon(t, conIris0151)
			aviso := uuid.New()
			if _, err := p.bd.Exec(p.ctx, `INSERT INTO mensajeria.avisos (id, empresa_id, cliente_id, plantilla, canal_preferido, prioridad, origen, estado, canal, canal_id, destino, idempotency_key)
				VALUES ($1, 2, 78, 'factura_por_vencer', 'auto', 'normal', 'argos', 'en_cola', 'whatsapp', $2, '+50255550002', $3)`,
				aviso, p.canal.ID, "argos:aviso:factura_por_vencer:"+aviso.String()); err != nil {
				t.Fatal(err)
			}
			l := p.api(p.supervisor, http.MethodGet, fmt.Sprintf("/canales/%d/prestamos", p.canal.ID), nil)
			pr := l.cuerpo["data"].([]any)[0].(map[string]any)
			p.exigir(p.api(p.adminPrestamo(), http.MethodPost, fmt.Sprintf("/canales/%d/prestamos/2/revocar", p.canal.ID), map[string]any{"version": pr["version"],
				"motivo": "Cable Norte tiene su propio número"}), http.StatusOK, "estado", "revocado")
			var estado, motivo, detalle string
			if err := p.bd.QueryRow(p.ctx, `SELECT estado, motivo, detalle FROM mensajeria.avisos WHERE id = $1`, aviso).Scan(&estado, &motivo, &detalle); err != nil {
				t.Fatal(err)
			}
			bloqueados := p.contarOutbox("aviso.bloqueado", "'aviso_id'", aviso.String())
			fallidos := p.contarOutbox("aviso.fallido", "'aviso_id'", aviso.String())
			if contrato == "0.15.1" {
				if estado != "bloqueado" || motivo != "canal_no_disponible" || detalle != "whatsapp: prestamo_revocado" || bloqueados != 1 || fallidos != 0 {
					t.Fatalf("0.15.1: %s %s %s bloqueados=%d fallidos=%d", estado, motivo, detalle, bloqueados, fallidos)
				}
				return
			}
			if estado != "fallido" || motivo != "rechazado_por_canal" || detalle != "prestamo_revocado" || bloqueados != 0 || fallidos != 1 {
				t.Fatalf("0.15.0: %s %s %s bloqueados=%d fallidos=%d", estado, motivo, detalle, bloqueados, fallidos)
			}
		})
	}
}
