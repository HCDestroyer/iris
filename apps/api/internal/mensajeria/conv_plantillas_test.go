package mensajeria_test

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	mensajeriabd "github.com/HCDestroyer/iris/apps/api/internal/mensajeria/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// plantillasDeCuentaConv deja en la cuenta (Meta falsa + sincronización) las plantillas de un caso
// real: una sugerida con código y uso de conversaciones, y varias creadas en Meta (sin código ni usos)
// en distintos idiomas, categorías y estados.
func plantillasDeCuentaConv(t *testing.T) (*cuentaWA, int64) {
	t.Helper()
	c := nuevaCuentaWA(t, nil)
	// El número queda como el de avisos de la empresa 1 con una plantilla que lleva el nombre del cliente:
	// al terminar se apaga (y su préstamo), para que los avisos de las pruebas que siguen no salgan por él.
	t.Cleanup(func() {
		if _, err := c.bd.Exec(c.ctx, `UPDATE mensajeria.canal_prestamos SET activo = false, avisos_empresa = false, revocado_en = now() WHERE canal_id = $1`, c.canal); err != nil {
			t.Error(err)
		}
		if _, err := c.bd.Exec(c.ctx, `UPDATE mensajeria.canales SET activo = false, avisos_empresa = false WHERE id = $1`, c.canal); err != nil {
			t.Error(err)
		}
	})
	r := c.apiClave(c.admin, http.MethodPost, "/plantillas-whatsapp/sugeridas/recordatorio_pago/crear", "s-"+pruebas.Unico(), map[string]any{"wabaId": c.waba, "enviar": true})
	c.exigir(r, http.StatusCreated)
	c.estadoWebhook(r.cuerpo["metaId"].(string), "recordatorio_pago", "APPROVED", "")
	c.meta.fijar(c.waba, r.cuerpo["metaId"].(string), map[string]any{"status": "APPROVED"})
	cuerpo := func(texto string, ejemplos ...string) map[string]any {
		comp := map[string]any{"type": "BODY", "text": texto}
		if len(ejemplos) > 0 {
			comp["example"] = map[string]any{"body_text": [][]string{ejemplos}}
		}
		return comp
	}
	// Creadas en Meta (fuera de Iris): llegan sin código ni usos.
	c.meta.agregar(c.waba, map[string]any{"name": "seguimiento_soporte", "language": "es_MX", "status": "APPROVED", "category": "UTILITY",
		"components": []map[string]any{cuerpo("Hola, te escribimos de {{1}} por tu reporte {{2}}. ¿Sigues con el problema?", "Kingnet", "TK-1001"),
			{"type": "BUTTONS", "buttons": []map[string]any{{"type": "QUICK_REPLY", "text": "Ya está bien"}}}}})
	c.meta.agregar(c.waba, map[string]any{"name": "seguimiento_soporte", "language": "en_US", "status": "APPROVED", "category": "UTILITY",
		"components": []map[string]any{cuerpo("Hi, this is {{1}} about your ticket {{2}}.", "Kingnet", "TK-1001")}})
	c.meta.agregar(c.waba, map[string]any{"name": "aviso_visita", "language": "es", "status": "APPROVED", "category": "UTILITY",
		"components": []map[string]any{{"type": "HEADER", "format": "TEXT", "text": "Visita {{1}}", "example": map[string]any{"header_text": []string{"OT-1"}}},
			cuerpo("Mañana te visita {{1}}.", "Carlos"), {"type": "FOOTER", "text": "Responde si no estás"}}})
	c.meta.agregar(c.waba, map[string]any{"name": "promo_fibra", "language": "es", "status": "APPROVED", "category": "MARKETING",
		"components": []map[string]any{cuerpo("Sube a 300 Mbps.")}})
	c.meta.agregar(c.waba, map[string]any{"name": "aviso_pausado", "language": "es", "status": "PAUSED", "category": "UTILITY",
		"components": []map[string]any{cuerpo("Mensaje pausado.")}})
	c.meta.agregar(c.waba, map[string]any{"name": "nueva_en_revision", "language": "es", "status": "PENDING", "category": "UTILITY",
		"components": []map[string]any{cuerpo("Pendiente.")}})
	c.meta.agregar(c.waba, map[string]any{"name": "con_foto", "language": "es", "status": "APPROVED", "category": "UTILITY",
		"components": []map[string]any{{"type": "HEADER", "format": "IMAGE", "example": map[string]any{"header_handle": []string{"h"}}}, cuerpo("Mira tu factura.")}})
	c.sincronizar(c.admin)

	num := numeroCliente()
	c.webhookWA(fmt.Sprintf(`{"object":"whatsapp_business_account","entry":[{"changes":[{"field":"messages","value":{"metadata":{"phone_number_id":%q},`+
		`"contacts":[{"wa_id":%q,"profile":{"name":"Ana"}}],"messages":[{"from":%q,"id":"wamid.%s","timestamp":"%d","type":"text","text":{"body":"Hola"}}]}}]}]}`,
		c.pnidWA, num, num, pruebas.Unico(), c.reloj.Unix()))
	var conv int64
	if err := c.bd.QueryRow(c.ctx, `SELECT id FROM mensajeria.conversaciones WHERE canal_id = $1 AND numero = $2`, c.canal, "+"+num).Scan(&conv); err != nil {
		t.Fatal(err)
	}
	return c, conv
}

func porNombre(t *testing.T, lista []any, nombre, idioma string) map[string]any {
	t.Helper()
	for _, x := range lista {
		p := x.(map[string]any)
		if p["nombre"] == nombre && p["idioma"] == idioma {
			return p
		}
	}
	t.Fatalf("no se listó %s (%s)", nombre, idioma)
	return nil
}

// El PM: «solo aparece 1 plantilla aunque tiene varias aprobadas». Antes la bandeja recorría el
// catálogo de códigos de Iris: lo creado en Meta (sin código ni uso) nunca salía. Ahora salen todas
// las de la cuenta; las que no se pueden mandar, deshabilitadas con su motivo; las sugeridas primero.
func TestPlantillasConvListaTodasLasDeLaCuenta(t *testing.T) {
	c, conv := plantillasDeCuentaConv(t)
	// Con el cliente confirmado (la sugerida lleva su nombre).
	if _, err := c.bd.Exec(c.ctx, `UPDATE mensajeria.conversaciones SET cliente_id = $1, cliente_verificado = true WHERE id = $2`, nuevoClienteWA(c.bandeja), conv); err != nil {
		t.Fatal(err)
	}
	r := c.api(c.supervisor, http.MethodGet, fmt.Sprintf("/conversaciones/%d/plantillas", conv), nil)
	c.exigir(r, http.StatusOK)
	lista := r.cuerpo["data"].([]any)
	if len(lista) != 8 {
		t.Fatalf("se esperaban las 8 plantillas de la cuenta, llegaron %d: %v", len(lista), r.cuerpo)
	}
	// Sugerida (uso conversaciones) primero; el nombre para personas y el texto real de Meta.
	primera := lista[0].(map[string]any)
	if primera["nombre"] != "recordatorio_pago" || primera["sugerida"] != true || primera["disponible"] != true || primera["etiqueta"] != "Recordatorio de pago" {
		t.Fatalf("la sugerida va primero: %v", primera)
	}
	// Creadas en Meta: disponibles, por idioma (sin duplicar entradas), con su texto y sus datos.
	es := porNombre(t, lista, "seguimiento_soporte", "es_MX")
	if es["disponible"] != true || es["plantillaId"] == nil || !strings.Contains(es["vistaPrevia"].(string), "por tu reporte {{2}}") {
		t.Fatalf("seguimiento es_MX: %v", es)
	}
	vars := es["variables"].([]any)
	if len(vars) != 2 || vars[0].(map[string]any)["etiqueta"] != "Dato 1" || vars[0].(map[string]any)["ejemplo"] != "Kingnet" {
		t.Fatalf("variables: %v", vars)
	}
	if b := es["botones"].([]any); len(b) != 1 || b[0].(map[string]any)["texto"] != "Ya está bien" {
		t.Fatalf("botones: %v", es["botones"])
	}
	porNombre(t, lista, "seguimiento_soporte", "en_US")
	visita := porNombre(t, lista, "aviso_visita", "es")
	if visita["encabezado"] != "Visita {{encabezado_1}}" || visita["pie"] != "Responde si no estás" || visita["disponible"] != true {
		t.Fatalf("encabezado y pie: %v", visita)
	}
	// Las que no se pueden mandar, con su motivo en llano.
	for nombre, motivo := range map[string]string{"promo_fibra": "marketing_no_permitido", "aviso_pausado": "pausada", "nueva_en_revision": "en_revision",
		"con_foto": "encabezado_con_archivo"} {
		p := porNombre(t, lista, nombre, "es")
		if p["disponible"] != false || p["motivo"] != motivo || p["motivoTexto"] == "" {
			t.Fatalf("%s: %v", nombre, p)
		}
	}
	// Orden: disponibles antes que las deshabilitadas.
	vistaDeshabilitada := false
	for _, x := range lista {
		if x.(map[string]any)["disponible"] == false {
			vistaDeshabilitada = true
		} else if vistaDeshabilitada {
			t.Fatalf("una disponible quedó después de una deshabilitada: %v", lista)
		}
	}
}

// El caso del PM: la conversación ya pasó las 24 h; se le escribe con una plantilla de la cuenta.
// Cada rechazo dice su causa: el dato que falta, la plantilla pausada y lo que Meta devuelve después.
func TestPlantillasConvFueraDeVentanaConCausa(t *testing.T) {
	c, conv := plantillasDeCuentaConv(t)
	*c.reloj = c.reloj.Add(30 * time.Hour)
	ruta := fmt.Sprintf("/conversaciones/%d/mensajes", conv)
	rutaLista := fmt.Sprintf("/conversaciones/%d/plantillas", conv)
	// Texto fuera de la ventana: la causa y qué hacer.
	e := c.api(c.supervisor, http.MethodPost, ruta, map[string]any{"id": nuevoID(), "texto": "Hola"})
	c.exigir(e, http.StatusUnprocessableEntity, "type", "urn:iris:problema:fuera_de_ventana")

	// Un número que no es de un cliente ni de un contacto con permiso: la lista lo dice antes de elegir
	// (el mismo 422 que daría el envío), no después de llenar los datos.
	lista := c.api(c.supervisor, http.MethodGet, rutaLista, nil)
	c.exigir(lista, http.StatusOK)
	if b, _ := lista.cuerpo["bloqueo"].(map[string]any); b == nil || b["codigo"] != "sin_permiso" || !strings.Contains(b["texto"].(string), "Pasaron más de 24 horas") {
		t.Fatalf("bloqueo: %v", lista.cuerpo["bloqueo"])
	}
	// Con el cliente confirmado y su permiso de contacto, ya no hay bloqueo.
	cliente := nuevoClienteWA(c.bandeja)
	if _, err := c.bd.Exec(c.ctx, `UPDATE mensajeria.conversaciones SET cliente_id = $1, cliente_verificado = true WHERE id = $2`, cliente, conv); err != nil {
		t.Fatal(err)
	}
	// 201 si es nuevo; 200 si el cliente de prueba ya lo tenía.
	if r := c.consentir(cliente, "acepta", c.reloj.Add(-time.Hour)); r.status != http.StatusCreated && r.status != http.StatusOK {
		t.Fatalf("permiso: %d %v", r.status, r.cuerpo)
	}
	lista = c.api(c.supervisor, http.MethodGet, rutaLista, nil)
	c.exigir(lista, http.StatusOK)
	if lista.cuerpo["bloqueo"] != nil {
		t.Fatalf("bloqueo con permiso: %v", lista.cuerpo["bloqueo"])
	}
	seg := porNombre(t, lista.cuerpo["data"].([]any), "seguimiento_soporte", "es_MX")
	id := int64(seg["plantillaId"].(float64))

	// Falta un dato: 422 con el campo y la causa en el detalle (antes: «Datos inválidos» y nada más).
	e = c.api(c.supervisor, http.MethodPost, ruta, map[string]any{"id": nuevoID(), "plantilla": map[string]any{"plantillaId": id,
		"variables": map[string]string{"1": "Kingnet"}}})
	c.exigir(e, http.StatusUnprocessableEntity, "type", "urn:iris:problema:validacion")
	if d := e.cuerpo["detail"].(string); !strings.Contains(d, "Escribe «Dato 2»") {
		t.Fatalf("detalle sin causa: %v", e.cuerpo)
	}
	if errs := e.cuerpo["errors"].([]any); errs[0].(map[string]any)["field"] != "plantilla.variables.2" {
		t.Fatalf("errors: %v", errs)
	}
	// Un salto de línea en un dato: Meta lo rechazaría (132018); Iris lo dice antes.
	e = c.api(c.supervisor, http.MethodPost, ruta, map[string]any{"id": nuevoID(), "plantilla": map[string]any{"plantillaId": id,
		"variables": map[string]string{"1": "Kingnet", "2": "TK\n1"}}})
	c.exigir(e, http.StatusUnprocessableEntity)
	if !strings.Contains(e.cuerpo["detail"].(string), "saltos de línea") {
		t.Fatalf("salto de línea: %v", e.cuerpo)
	}
	// Una pausada: el motivo en llano.
	pausada := porNombre(t, lista.cuerpo["data"].([]any), "aviso_pausado", "es")
	e = c.api(c.supervisor, http.MethodPost, ruta, map[string]any{"id": nuevoID(), "plantilla": map[string]any{"plantillaId": pausada["plantillaId"], "variables": map[string]string{}}})
	c.exigir(e, http.StatusUnprocessableEntity, "type", "urn:iris:problema:plantilla_no_disponible")
	if !strings.Contains(e.cuerpo["detail"].(string), "Pausada por calidad") {
		t.Fatalf("pausada: %v", e.cuerpo)
	}

	// Bien: sale con su nombre, idioma y parámetros, y el hilo guarda el texto real.
	mid := nuevoID()
	ok := c.api(c.supervisor, http.MethodPost, ruta, map[string]any{"id": mid, "plantilla": map[string]any{"plantillaId": id,
		"variables": map[string]string{"1": "Kingnet", "2": "TK-2040"}}})
	c.exigir(ok, http.StatusCreated)
	if ok.cuerpo["texto"] != "Hola, te escribimos de Kingnet por tu reporte TK-2040. ¿Sigues con el problema?" {
		t.Fatalf("texto en el hilo: %v", ok.cuerpo["texto"])
	}
	// La auditoría guarda qué plantilla (su id), nunca los datos.
	if n := c.contar(`SELECT count(*) FROM auditoria.acciones WHERE entrada->>'id' = $1 AND entrada->>'plantilla_id' = $2 AND entrada::text NOT LIKE '%TK-2040%'`,
		mid, fmt.Sprint(id)); n != 1 {
		t.Fatalf("auditoría sin plantilla_id: %d", n)
	}
	antes := len(c.meta.registro().envios)
	if _, err := c.m.ProcesarMensaje(c.ctx, uuid.MustParse(mid), false); err != nil {
		t.Fatal(err)
	}
	envios := c.meta.registro().envios
	if len(envios) != antes+1 {
		t.Fatal("no salió a Meta")
	}
	tpl := envios[len(envios)-1]["template"].(map[string]any)
	if tpl["name"] != "seguimiento_soporte" || tpl["language"].(map[string]any)["code"] != "es_MX" ||
		fmt.Sprint(tpl["components"]) != "[map[parameters:[map[text:Kingnet type:text] map[text:TK-2040 type:text]] type:body]]" {
		t.Fatalf("plantilla a Meta: %v", tpl)
	}

	// Meta la rechaza después (132000): la burbuja dice la causa traducida, sin el texto de Meta.
	c.meta.rechazarEnvios(&[2]int{132000, 0})
	defer c.meta.rechazarEnvios(nil)
	mid2 := nuevoID()
	c.exigir(c.api(c.supervisor, http.MethodPost, ruta, map[string]any{"id": mid2, "plantilla": map[string]any{"plantillaId": id,
		"variables": map[string]string{"1": "Kingnet", "2": "TK-2041"}}}), http.StatusCreated)
	if _, err := c.m.ProcesarMensaje(c.ctx, uuid.MustParse(mid2), true); err != nil {
		t.Fatal(err)
	}
	var fallido map[string]any
	for _, m := range c.mensajes(c.supervisor, fmt.Sprint(conv)) {
		if m["id"] == mid2 {
			fallido = m
		}
	}
	if fallido == nil || fallido["estadoEntrega"] != "fallido" {
		t.Fatalf("no quedó fallido: %v", fallido)
	}
	causa, _ := fallido["causaFalla"].(map[string]any)
	if causa == nil || !strings.Contains(causa["texto"].(string), "la cantidad de datos no coincide") || causa["accion"] == "" {
		t.Fatalf("causa: %v", fallido)
	}
	if strings.Contains(fmt.Sprint(fallido), "Number of parameters") {
		t.Fatal("el texto de Meta llegó al panel")
	}
}

// Número prestado (§15.3): la empresa B solo ve y manda las plantillas de la dueña marcadas para
// conversaciones que hoy se pueden mandar; nunca las de avisos, asistente o boletas ni las pausadas o en
// revisión, y marketing solo con el permiso de las dos empresas.
func TestPlantillasConvNumeroPrestado(t *testing.T) {
	c, _ := plantillasDeCuentaConv(t)
	sup2 := c.persona([]int64{2}, rolBase("supervisor"))
	r := c.api(sup2, http.MethodPost, "/colas", map[string]any{"nombre": "Soporte B " + pruebas.Unico()})
	c.exigir(r, http.StatusCreated)
	cola2 := int64(r.cuerpo["id"].(float64))
	c.exigir(c.api(c.adminPrestamo(), http.MethodPost, fmt.Sprintf("/canales/%d/prestamos", c.canal), map[string]any{"empresaId": 2, "usos": []string{"soporte"}, "colaId": cola2}),
		http.StatusOK, "estado", "activo")
	// La dueña marca para conversaciones: la de soporte en es_MX, la de marketing y la pausada.
	if _, err := c.bd.Exec(c.ctx, `UPDATE mensajeria.plantillas_whatsapp SET usos = '{conversaciones}'
		WHERE waba_id = $1 AND ((nombre = 'seguimiento_soporte' AND idioma = 'es_MX') OR nombre IN ('promo_fibra', 'aviso_pausado'))`, c.waba); err != nil {
		t.Fatal(err)
	}
	// Un cliente de la empresa 2 escribe: la conversación es de la 2.
	num := numeroCliente()
	if _, err := c.bd.Exec(c.ctx, `INSERT INTO integracion.argos_clientes (id, empresa_id, nombre, movil, codigo, sincronizado_en, empresas)
		VALUES ($1, 2, 'Cliente B', $2, 'CB', now(), '{2}')`, siguienteCliente.Add(1), num); err != nil {
		t.Fatal(err)
	}
	c.webhookWA(fmt.Sprintf(`{"object":"whatsapp_business_account","entry":[{"changes":[{"field":"messages","value":{"metadata":{"phone_number_id":%q},`+
		`"contacts":[{"wa_id":%q,"profile":{"name":"B"}}],"messages":[{"from":%q,"id":"wamid.%s","timestamp":"%d","type":"text","text":{"body":"Hola"}}]}}]}]}`,
		c.pnidWA, num, num, pruebas.Unico(), c.reloj.Unix()))
	var conv, empresa int64
	if err := c.bd.QueryRow(c.ctx, `SELECT id, empresa_id FROM mensajeria.conversaciones WHERE canal_id = $1 AND numero = $2`, c.canal, "+"+num).Scan(&conv, &empresa); err != nil || empresa != 2 {
		t.Fatalf("conversación de la 2: %d %v", empresa, err)
	}
	nombres := func() []string {
		l := c.api(sup2, http.MethodGet, fmt.Sprintf("/conversaciones/%d/plantillas", conv), nil)
		c.exigir(l, http.StatusOK)
		out := []string{}
		for _, x := range l.cuerpo["data"].([]any) {
			p := x.(map[string]any)
			out = append(out, fmt.Sprintf("%v/%v", p["nombre"], p["idioma"]))
		}
		return out
	}
	idDe := func(nombre, idioma string) int64 {
		var id int64
		if err := c.bd.QueryRow(c.ctx, `SELECT id FROM mensajeria.plantillas_whatsapp WHERE waba_id = $1 AND nombre = $2 AND idioma = $3`, c.waba, nombre, idioma).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	mandar := func(id int64, vars map[string]string) respuesta {
		return c.api(sup2, http.MethodPost, fmt.Sprintf("/conversaciones/%d/mensajes", conv), map[string]any{"id": nuevoID(), "plantilla": map[string]any{"plantillaId": id, "variables": vars}})
	}
	// Solo las de conversaciones que se pueden mandar (la pausada y la de marketing, no).
	if got := fmt.Sprint(nombres()); got != "[recordatorio_pago/es seguimiento_soporte/es_MX]" {
		t.Fatalf("plantillas de la 2: %s", got)
	}
	// Una sin el uso de conversaciones (solo de la dueña) no se puede mandar, aunque se sepa su id.
	c.exigir(mandar(idDe("seguimiento_soporte", "en_US"), map[string]string{"1": "A", "2": "B"}), http.StatusUnprocessableEntity, "type", "urn:iris:problema:plantilla_no_aprobada")
	c.exigir(mandar(idDe("aviso_pausado", "es"), map[string]string{}), http.StatusUnprocessableEntity, "type", "urn:iris:problema:plantilla_no_aprobada")
	// Marketing activado solo en la dueña: la 2 tampoco la ve ni la manda.
	marketing := func(empresa int64, si bool) {
		if _, err := c.bd.Exec(c.ctx, `INSERT INTO mensajeria.plantillas_whatsapp_ajustes (empresa_id, marketing_permitido) VALUES ($1, $2)
			ON CONFLICT (empresa_id) DO UPDATE SET marketing_permitido = $2`, empresa, si); err != nil {
			t.Fatal(err)
		}
	}
	marketing(1, true)
	defer marketing(1, false)
	c.exigir(mandar(idDe("promo_fibra", "es"), map[string]string{}), http.StatusUnprocessableEntity, "type", "urn:iris:problema:plantilla_no_aprobada")
	if got := fmt.Sprint(nombres()); strings.Contains(got, "promo_fibra") {
		t.Fatalf("marketing sin el permiso de la 2: %s", got)
	}
	// Con el permiso de las dos, sí.
	marketing(2, true)
	defer marketing(2, false)
	if got := fmt.Sprint(nombres()); !strings.Contains(got, "promo_fibra/es") {
		t.Fatalf("marketing con las dos: %s", got)
	}
	c.exigir(mandar(idDe("promo_fibra", "es"), map[string]string{}), http.StatusCreated)
}

// Una plantilla que lleva datos del cliente no se puede usar sin el cliente confirmado: sale
// deshabilitada con el dato que falta; con el cliente confirmado, Iris pone el dato.
func TestPlantillasConvDatosDelCliente(t *testing.T) {
	c, conv := plantillasDeCuentaConv(t)
	lista := c.api(c.supervisor, http.MethodGet, fmt.Sprintf("/conversaciones/%d/plantillas", conv), nil)
	c.exigir(lista, http.StatusOK)
	rec := porNombre(t, lista.cuerpo["data"].([]any), "recordatorio_pago", "es")
	if rec["disponible"] != false || rec["motivo"] != "cliente_sin_confirmar" || !strings.Contains(rec["motivoTexto"].(string), "Nombre del cliente") ||
		rec["requiereCliente"] != true {
		t.Fatalf("sin cliente confirmado: %v", rec)
	}
	cliente := nuevoClienteWA(c.bandeja)
	if _, err := c.bd.Exec(c.ctx, `UPDATE mensajeria.conversaciones SET cliente_id = $1, cliente_verificado = true WHERE id = $2`, cliente, conv); err != nil {
		t.Fatal(err)
	}
	lista = c.api(c.supervisor, http.MethodGet, fmt.Sprintf("/conversaciones/%d/plantillas", conv), nil)
	rec = porNombre(t, lista.cuerpo["data"].([]any), "recordatorio_pago", "es")
	if rec["disponible"] != true || strings.Contains(rec["vistaPrevia"].(string), "{{cliente_nombre}}") {
		t.Fatalf("con cliente confirmado: %v", rec)
	}
	for _, v := range rec["variables"].([]any) {
		x := v.(map[string]any)
		if x["nombre"] == "cliente_nombre" && (x["automatica"] != true || x["valor"] == nil) {
			t.Fatalf("el nombre lo pone Iris: %v", x)
		}
	}
	// Un dato automático que mande el cliente HTTP se rechaza: nunca se guarda ni sale.
	e := c.api(c.supervisor, http.MethodPost, fmt.Sprintf("/conversaciones/%d/mensajes", conv), map[string]any{"id": nuevoID(), "plantilla": map[string]any{
		"plantillaId": rec["plantillaId"], "variables": map[string]string{"cliente_nombre": "Otro nombre", "monto_con_moneda": "Q 250.00", "fecha_corte": "viernes"}}})
	c.exigir(e, http.StatusUnprocessableEntity, "type", "urn:iris:problema:validacion")
	if errs := e.cuerpo["errors"].([]any); len(errs) != 1 || errs[0].(map[string]any)["rule"] != "variable_automatica" || errs[0].(map[string]any)["field"] != "plantilla.variables.cliente_nombre" {
		t.Fatalf("variable automática: %v", e.cuerpo)
	}
	if n := c.contar(`SELECT count(*) FROM mensajeria.conversacion_mensajes WHERE conversacion_id = $1 AND variables::text LIKE '%Otro nombre%'`, conv); n != 0 {
		t.Fatal("se guardó el dato automático del cliente")
	}
}

// Los datos del cliente en la plantilla siguen la regla de empresa: un cliente compartido (la
// conversación es de una de sus empresas) o sin servicios sí da sus datos; uno de otra empresa, no.
func TestPlantillasConvDatosDelClienteCompartido(t *testing.T) {
	c, conv := plantillasDeCuentaConv(t)
	cliente := nuevoClienteWA(c.bandeja)
	if _, err := c.bd.Exec(c.ctx, `UPDATE mensajeria.conversaciones SET cliente_id = $1, cliente_verificado = true WHERE id = $2`, cliente, conv); err != nil {
		t.Fatal(err)
	}
	disponible := func(sql string) bool {
		t.Helper()
		if _, err := c.bd.Exec(c.ctx, sql, cliente); err != nil {
			t.Fatal(err)
		}
		lista := c.api(c.supervisor, http.MethodGet, fmt.Sprintf("/conversaciones/%d/plantillas", conv), nil)
		c.exigir(lista, http.StatusOK)
		rec := porNombre(t, lista.cuerpo["data"].([]any), "recordatorio_pago", "es")
		return rec["disponible"] == true
	}
	if disponible(`UPDATE integracion.argos_clientes SET empresa_id = 2, empresas = '{2}', sin_servicios = false WHERE id = $1`) {
		t.Fatal("datos de un cliente de otra empresa en la plantilla")
	}
	if !disponible(`UPDATE integracion.argos_clientes SET empresa_id = 2, empresas = '{2,1}', sin_servicios = false WHERE id = $1`) {
		t.Fatal("un cliente compartido con la empresa de la conversación no da sus datos")
	}
	if !disponible(`UPDATE integracion.argos_clientes SET empresa_id = 0, empresas = '{}', sin_servicios = true WHERE id = $1`) {
		t.Fatal("un cliente sin servicios no da sus datos")
	}
}

// Auditoría de seguridad (bajo): el plan de la plantilla sale del servicio solo si el servicio es de
// la empresa que envía. Un cliente compartido tiene servicios en varias empresas: la empresa 1 no lee
// el plan de su servicio en la 2 aunque el servicio sea del mismo cliente.
func TestPlantillaPlanSoloDelServicioDeLaEmpresa(t *testing.T) {
	b := nuevaBandeja(t, nil)
	cliente := siguienteCliente.Add(1)
	sql := func(q string, args ...any) {
		t.Helper()
		if _, err := b.bd.Exec(b.ctx, q, args...); err != nil {
			t.Fatal(err)
		}
	}
	sql(`INSERT INTO integracion.argos_clientes (id, empresa_id, empresas, nombre, codigo, sincronizado_en) VALUES ($1, 1, '{1,2}', 'Cliente en dos', 'C-2E', now())`, cliente)
	enUna, enOtra := cliente*10, cliente*10+1
	sql(`INSERT INTO integracion.argos_servicios (id, empresa_id, cliente_id, plan_nombre, sincronizado_en) VALUES ($1, 1, $2, 'Plan de la 1', now())`, enUna, cliente)
	sql(`INSERT INTO integracion.argos_servicios (id, empresa_id, cliente_id, plan_nombre, sincronizado_en) VALUES ($1, 2, $2, 'Plan de la 2', now())`, enOtra, cliente)
	q := mensajeriabd.New(b.bd)
	plan := func(empresa, servicio int64) string {
		t.Helper()
		d, err := q.DatosClienteParaPlantilla(b.ctx, mensajeriabd.DatosClienteParaPlantillaParams{ServicioID: &servicio, ClienteID: cliente, EmpresaID: empresa})
		if err != nil {
			t.Fatalf("empresa %d, servicio %d: %v", empresa, servicio, err)
		}
		if d.Nombre != "Cliente en dos" {
			t.Fatalf("empresa %d: el cliente compartido no da su nombre: %+v", empresa, d)
		}
		return d.Plan
	}
	if p := plan(1, enUna); p != "Plan de la 1" {
		t.Fatalf("plan del servicio de la empresa: %q", p)
	}
	if p := plan(1, enOtra); p != "" {
		t.Fatalf("la empresa 1 leyó el plan del servicio de la 2: %q", p)
	}
	if p := plan(2, enOtra); p != "Plan de la 2" {
		t.Fatalf("plan del servicio en la empresa 2: %q", p)
	}
	if p := plan(2, enUna); p != "" {
		t.Fatalf("la empresa 2 leyó el plan del servicio de la 1: %q", p)
	}
}
