package mensajeria_test

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/pendientes"
	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
)

// Credenciales de TV al cliente (contrato argosisp.md 0.17.0 §4.3, B38): con entrega iris, la mensajería
// manda por WhatsApp el usuario y la contraseña que escribió el técnico. La contraseña nunca queda en el
// aviso (solo una referencia al depósito cifrado), llega a Meta solo en el envío y el depósito se borra
// al terminar. Un evento repetido no manda otro aviso; nadie pide la plantilla por la API.
func TestCredencialesTVAlCliente(t *testing.T) {
	e := nuevoEntorno(t, func(c *mensajeria.Config) { c.Simulado = false })
	empresa := int64(2)
	canal, err := e.m.CrearCanal.Ejecutar(e.ctx, mensajeria.EntradaCrearCanal{EmpresaID: &empresa, Nombre: "Avisos", Numero: "+50222225555",
		PhoneNumberID: fmt.Sprint(time.Now().UnixNano() % 1e12), Token: "token-de-meta-0123456789abcdef", AppSecret: "app-secret-0123456789",
		VerifyToken: "verify-token-0123456789", AvisosEmpresa: ptrBool(true), Plantillas: map[string]mensajeria.PlantillaMeta{
			mensajeria.PlantillaCredencialesTV: {Nombre: "credenciales_tv_v1", Idioma: "es"}}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = e.bd.Exec(e.ctx, `UPDATE mensajeria.canales SET avisos_empresa = false, activo = false WHERE id = $1`, canal.ID)
	})
	c := e.cliente(2, "5512-6611")
	e.exigir(e.pedir(http.MethodPost, "/api/v1/mensajeria/consentimientos", e.otro, fmt.Sprintf("argos:consentimiento:2:%d:whatsapp:tv", c),
		map[string]any{"empresa_id": 2, "cliente_id": c, "canal": "whatsapp", "estado": "acepta", "origen": "argos_panel", "ocurrido_en": e.reloj.Add(-time.Hour)}),
		http.StatusCreated)

	// La copia que deja campo (cifrada en el depósito de la orden).
	cif, err := nucleo.NuevoCifrador(claveCifrado)
	if err != nil {
		t.Fatal(err)
	}
	orden := time.Now().UnixNano() % 1e9
	const contrasena = "Tv-Morales-2026"
	var transito uuid.UUID
	caso := auditoria.Nuevo(auditoria.Caso[struct{}, uuid.UUID]{Accion: "prueba.transito_tv", Acceso: auditoria.Autenticado, SinEmpresa: true,
		Logica: func(ctx context.Context, tx *auditoria.Tx, _ struct{}) (uuid.UUID, error) {
			return pendientes.GuardarTransito(ctx, tx, cif, &empresa, orden, pendientes.Transito{Campos: map[string]any{
				"usuario": "amorales", "contrasena": contrasena}}, *e.reloj)
		}})
	if transito, err = caso.Ejecutar(e.ctx, struct{}{}); err != nil {
		t.Fatal(err)
	}
	in := mensajeria.EntradaCredencialesTV{OrdenID: orden, EmpresaID: &empresa, ClienteID: &c, TransitoID: transito,
		IdempotencyKey: fmt.Sprintf("iris:tv-credenciales:%d:1", orden)}
	for range 2 {
		if err := e.m.AvisarCredencialesTV(e.ctx, in); err != nil {
			t.Fatal(err)
		}
	}
	var id string
	if err := e.bd.QueryRow(e.ctx, `SELECT id::text FROM mensajeria.avisos WHERE cliente_id = $1 AND plantilla = $2 AND estado = 'en_cola'`,
		c, mensajeria.PlantillaCredencialesTV).Scan(&id); err != nil {
		t.Fatalf("un aviso en cola: %v", err)
	}
	if n := e.contar(`SELECT count(*) FROM mensajeria.avisos WHERE cliente_id = $1`, c); n != 1 {
		t.Fatalf("un evento repetido no manda otro: %d", n)
	}
	sinContrasena := func() {
		t.Helper()
		for _, consulta := range []string{
			"SELECT count(*) FROM mensajeria.avisos a WHERE row_to_json(a)::text LIKE $1",
			"SELECT count(*) FROM integracion.outbox WHERE payload::text LIKE $1",
			"SELECT count(*) FROM auditoria.acciones WHERE entrada::text LIKE $1 OR coalesce(resultado::text, '') LIKE $1",
			"SELECT count(*) FROM auditoria.cambios WHERE coalesce(antes::text, '') LIKE $1 OR coalesce(despues::text, '') LIKE $1",
		} {
			if n := e.contar(consulta, "%"+contrasena+"%"); n != 0 {
				t.Fatalf("la contraseña de TV quedó fuera del depósito: %d en %q", n, consulta[:50])
			}
		}
	}
	sinContrasena()

	// Al enviarlo, la contraseña llega a Meta en la plantilla; después el depósito se borra.
	antes := len(e.meta.envios)
	e.enviar(id)
	if len(e.meta.envios) != antes+1 {
		t.Fatal("no salió a Meta")
	}
	tpl := e.meta.envios[antes]["template"].(map[string]any)
	if tpl["name"] != "credenciales_tv_v1" || !strings.Contains(fmt.Sprint(tpl["components"]), contrasena) ||
		!strings.Contains(fmt.Sprint(tpl["components"]), "amorales") {
		t.Fatalf("plantilla hacia Meta: %+v", tpl)
	}
	if n := e.contar(`SELECT count(*) FROM integracion.datos_transito WHERE id = $1 AND cifrado IS NULL AND motivo_borrado = 'entregado'`, transito); n != 1 {
		t.Fatalf("la copia se borra al enviar: %d", n)
	}
	// Campo confirma el envío con la Idempotency-Key de aviso.creado y aviso.enviado (B38).
	for _, ev := range []string{"aviso.creado", "aviso.enviado"} {
		if n := e.contar(`SELECT count(*) FROM integracion.outbox WHERE evento = $1 AND payload->>'idempotency_key' = $2`, ev, in.IdempotencyKey); n != 1 {
			t.Fatalf("%s con la idempotency_key: %d", ev, n)
		}
	}
	sinContrasena()

	// Por la API (ni Iris ni Argos) nadie pide credenciales_tv.
	e.exigir(e.avisar("argos:aviso:credenciales_tv:1", map[string]any{"empresa_id": 1, "cliente_id": e.cliente(1, "5512-6612"),
		"plantilla": mensajeria.PlantillaCredencialesTV, "variables": map[string]string{"usuario_tv": "x"}}),
		http.StatusUnprocessableEntity, "type", "urn:iris:problema:plantilla_desconocida")
	// El prefijo iris: es de Iris: Argos no lo usa (§6.2) y nadie pide iris:tv-credenciales:* por fuera
	// de campo (campo confirma el mensaje con esa clave).
	c3 := e.cliente(1, "5512-6613")
	for _, clave := range []string{"iris:tv-credenciales:1:1", "iris:aviso:factura_por_vencer:1"} {
		e.exigir(e.avisar(clave, avisoPorVencer(c3, "2026-11-10")), http.StatusUnprocessableEntity, "type", "urn:iris:problema:idempotency_key_reservada")
	}
	_, err = e.m.EnviarAviso.Ejecutar(e.ctx, mensajeria.EntradaAviso{EmpresaID: 1, ClienteID: c3, Plantilla: "corte_programado",
		Variables: map[string]string{"inicio": "2026-11-06T22:00", "fin": "2026-11-07T02:00", "zona": "Centro"}, IdempotencyKey: "iris:tv-credenciales:1:2"})
	if p, ok := err.(*nucleo.Problema); !ok || p.Codigo() != "idempotency_key_reservada" {
		t.Fatalf("iris:tv-credenciales:* sin las credenciales de campo: %v", err)
	}
	// Con el depósito ya borrado (la orden se cerró antes), no se pide nada.
	in.IdempotencyKey += ":otra"
	if err := e.m.AvisarCredencialesTV(e.ctx, in); err != nil {
		t.Fatal(err)
	}
	if n := e.contar(`SELECT count(*) FROM mensajeria.avisos WHERE cliente_id = $1`, c); n != 1 {
		t.Fatalf("sin depósito no hay aviso: %d", n)
	}
	// Pero nunca en silencio: aviso.omitido (campo lo anota; el técnico las entrega en persona).
	if n := e.contar(`SELECT count(*) FROM integracion.outbox WHERE evento = 'aviso.omitido' AND payload->>'idempotency_key' = $1
		AND payload->>'motivo' = 'vencido'`, in.IdempotencyKey); n != 1 {
		t.Fatalf("aviso.omitido sin la copia: %d", n)
	}

	// Sin usuario (ni en el evento ni en la copia): omitido y la copia borrada.
	caso2 := auditoria.Nuevo(auditoria.Caso[struct{}, uuid.UUID]{Accion: "prueba.transito_tv", Acceso: auditoria.Autenticado, SinEmpresa: true,
		Logica: func(ctx context.Context, tx *auditoria.Tx, _ struct{}) (uuid.UUID, error) {
			return pendientes.GuardarTransito(ctx, tx, cif, &empresa, orden, pendientes.Transito{Campos: map[string]any{"contrasena": contrasena}}, *e.reloj)
		}})
	sinUsuario, err := caso2.Ejecutar(e.ctx, struct{}{})
	if err != nil {
		t.Fatal(err)
	}
	in2 := mensajeria.EntradaCredencialesTV{OrdenID: orden, EmpresaID: &empresa, ClienteID: &c, TransitoID: sinUsuario,
		IdempotencyKey: fmt.Sprintf("iris:tv-credenciales:%d:2", orden)}
	if err := e.m.AvisarCredencialesTV(e.ctx, in2); err != nil {
		t.Fatal(err)
	}
	if n := e.contar(`SELECT count(*) FROM integracion.outbox WHERE evento = 'aviso.omitido' AND payload->>'idempotency_key' = $1
		AND payload->>'motivo' = 'sin_usuario'`, in2.IdempotencyKey); n != 1 {
		t.Fatalf("aviso.omitido sin usuario: %d", n)
	}
	if n := e.contar(`SELECT count(*) FROM integracion.datos_transito WHERE id = $1 AND cifrado IS NOT NULL`, sinUsuario); n != 0 {
		t.Fatalf("la copia sin usuario se borra: %d", n)
	}
	sinContrasena()
}
