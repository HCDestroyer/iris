package mensajeria_test

import (
	"fmt"
	"net/http"
	"testing"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// Meta crea la plantilla pero su respuesta no llega (502 meta_no_responde). Antes la clave se
// liberaba y el reintento con la misma clave volvía a llamar a Meta. Ahora:
//   - el reintento con la misma clave responde 409 idempotencia_resultado_incierto y no llama a Meta;
//   - un envío nuevo (otra clave, tras recargar) encuentra en Meta la misma plantilla (nombre, idioma,
//     categoría y cuerpo) y la adopta en vez de fallar con nombre_en_uso o crear otra.
func TestPlantillasWAEnviarConRespuestaPerdidaEsInciertaYSeAdopta(t *testing.T) {
	c := nuevaCuentaWA(t, nil)
	b := c.apiClave(c.admin, http.MethodPost, "/plantillas-whatsapp", "n-"+pruebas.Unico(), map[string]any{"wabaId": c.waba, "etiqueta": "Pago recibido",
		"nombre": "pago_recibido_incierto", "idioma": "es", "categoria": "UTILITY", "definicion": map[string]any{"cuerpo": "Recibimos tu pago de {{monto_con_moneda}}. ¡Gracias!",
			"variables": []map[string]any{{"nombre": "monto_con_moneda", "dato": "monto_con_moneda", "ejemplo": "Q 250.00"}}, "botones": []any{}}})
	c.exigir(b, http.StatusCreated, "estado", "BORRADOR")
	id := idPW(b.cuerpo)
	ruta := fmt.Sprintf("/plantillas-whatsapp/%d/enviar", id)
	cuerpo := map[string]any{"version": b.cuerpo["version"]}

	c.meta.perderRespuestaAlCrear()
	clave := "env-" + pruebas.Unico()
	c.exigir(c.apiClave(c.admin, http.MethodPost, ruta, clave, cuerpo), http.StatusBadGateway, "type", "urn:iris:problema:meta_no_responde")
	if n := len(c.meta.registro().creadas); n != 1 {
		t.Fatalf("Meta debió recibir una creación: %d", n)
	}
	// La misma clave: no se sabe si se hizo; no se vuelve a llamar a Meta.
	c.exigir(c.apiClave(c.admin, http.MethodPost, ruta, clave, cuerpo), http.StatusConflict, "type", "urn:iris:problema:idempotencia_resultado_incierto")
	if n := len(c.meta.registro().creadas); n != 1 {
		t.Fatalf("el reintento con la misma clave llamó otra vez a Meta: %d creaciones", n)
	}
	if p := c.plantilla(id); p["estado"] != "BORRADOR" {
		t.Fatalf("la plantilla en Iris: %v", p["estado"])
	}

	// Tras recargar, un envío nuevo adopta la que ya está en Meta: una sola plantilla allá.
	r := c.apiClave(c.admin, http.MethodPost, ruta, "env2-"+pruebas.Unico(), cuerpo)
	c.exigir(r, http.StatusOK, "estado", "PENDING")
	enMeta := c.meta.conNombre(c.waba, "pago_recibido_incierto")
	if len(enMeta) != 1 || enMeta[0] != r.cuerpo["metaId"] {
		t.Fatalf("en Meta debe haber una sola, la que quedó en Iris (%v): %v", r.cuerpo["metaId"], enMeta)
	}
	// La adopción queda marcada en el historial y en la auditoría.
	hist := c.plantilla(id)["historial"].([]any)
	enviada := hist[0].(map[string]any)
	if enviada["tipo"] != "enviada" || enviada["detalle"].(map[string]any)["adoptada"] != true {
		t.Fatalf("historial de la adopción: %v", enviada)
	}
	var adoptadas int
	if err := c.bd.QueryRow(c.ctx, `SELECT count(*) FROM auditoria.acciones WHERE accion = 'plantillas_whatsapp.enviar'
		AND entidad_id = $1 AND (entrada->>'adoptada')::boolean`, fmt.Sprint(id)).Scan(&adoptadas); err != nil {
		t.Fatal(err)
	}
	if adoptadas != 1 {
		t.Fatalf("la auditoría debe marcar la adopción una vez: %d", adoptadas)
	}
}

// Si la conexión con Meta se rechaza (la petición no salió), no hubo efecto: la clave se libera y
// el reintento con la misma clave la crea.
func TestPlantillasWAEnviarSinConexionLiberaLaClave(t *testing.T) {
	c := nuevaCuentaWA(t, nil)
	b := c.apiClave(c.admin, http.MethodPost, "/plantillas-whatsapp", "n-"+pruebas.Unico(), map[string]any{"wabaId": c.waba, "etiqueta": "Aviso",
		"nombre": "aviso_sin_conexion", "idioma": "es", "categoria": "UTILITY", "definicion": map[string]any{"cuerpo": "Hola, tu servicio sigue activo.",
			"variables": []any{}, "botones": []any{}}})
	c.exigir(b, http.StatusCreated, "estado", "BORRADOR")
	ruta := fmt.Sprintf("/plantillas-whatsapp/%d/enviar", idPW(b.cuerpo))
	cuerpo := map[string]any{"version": b.cuerpo["version"]}
	clave := "e-" + pruebas.Unico()
	c.meta.rechazarConexionAlCrear()
	c.exigir(c.apiClave(c.admin, http.MethodPost, ruta, clave, cuerpo), http.StatusBadGateway, "type", "urn:iris:problema:meta_no_responde")
	if n := len(c.meta.registro().creadas); n != 0 {
		t.Fatalf("la creación no debió llegar a Meta: %d", n)
	}
	c.exigir(c.apiClave(c.admin, http.MethodPost, ruta, clave, cuerpo), http.StatusOK, "estado", "PENDING")
}

// Una plantilla del mismo nombre creada fuera de Iris con otro cuerpo no se adopta: es ajena y sigue
// siendo nombre_en_uso.
func TestPlantillasWAEnviarNoAdoptaOtraConElMismoNombre(t *testing.T) {
	c := nuevaCuentaWA(t, nil)
	b := c.apiClave(c.admin, http.MethodPost, "/plantillas-whatsapp", "n-"+pruebas.Unico(), map[string]any{"wabaId": c.waba, "etiqueta": "Aviso",
		"nombre": "aviso_ajeno", "idioma": "es", "categoria": "UTILITY", "definicion": map[string]any{"cuerpo": "Hola, tu servicio sigue activo.",
			"variables": []any{}, "botones": []any{}}})
	c.exigir(b, http.StatusCreated, "estado", "BORRADOR")
	c.meta.agregar(c.waba, map[string]any{"name": "aviso_ajeno", "language": "es", "status": "APPROVED", "category": "UTILITY",
		"components": []map[string]any{{"type": "BODY", "text": "Otro texto que no es el de Iris."}}})
	r := c.apiClave(c.admin, http.MethodPost, fmt.Sprintf("/plantillas-whatsapp/%d/enviar", idPW(b.cuerpo)), "e-"+pruebas.Unico(),
		map[string]any{"version": b.cuerpo["version"]})
	c.exigir(r, http.StatusConflict, "type", "urn:iris:problema:nombre_en_uso")
}

// El mismo cuerpo con otros botones tampoco se adopta: se compara todo el contenido, no solo el
// cuerpo, y la respuesta dice que en Meta está con otro contenido (con un nombre libre sugerido).
func TestPlantillasWAEnviarNoAdoptaMismoCuerpoConOtrosBotones(t *testing.T) {
	c := nuevaCuentaWA(t, nil)
	cuerpoTexto := "Tu pago quedó registrado. Gracias por preferirnos."
	b := c.apiClave(c.admin, http.MethodPost, "/plantillas-whatsapp", "n-"+pruebas.Unico(), map[string]any{"wabaId": c.waba, "etiqueta": "Pago",
		"nombre": "pago_botones", "idioma": "es", "categoria": "UTILITY", "definicion": map[string]any{"cuerpo": cuerpoTexto,
			"variables": []any{}, "botones": []map[string]any{{"tipo": "respuesta", "texto": "Gracias"}}}})
	c.exigir(b, http.StatusCreated, "estado", "BORRADOR")
	c.meta.agregar(c.waba, map[string]any{"name": "pago_botones", "language": "es", "status": "APPROVED", "category": "UTILITY", "parameter_format": "POSITIONAL",
		"components": []map[string]any{{"type": "BODY", "text": cuerpoTexto},
			{"type": "BUTTONS", "buttons": []map[string]any{{"type": "URL", "text": "Ver pago", "url": "https://otro.ejemplo/pago"}}}}})
	r := c.apiClave(c.admin, http.MethodPost, fmt.Sprintf("/plantillas-whatsapp/%d/enviar", idPW(b.cuerpo)), "e-"+pruebas.Unico(),
		map[string]any{"version": b.cuerpo["version"]})
	c.exigir(r, http.StatusConflict, "type", "urn:iris:problema:existe_en_meta_con_otro_contenido")
	if r.cuerpo["sugerencia"] == nil {
		t.Fatalf("debe sugerir otro nombre: %v", r.cuerpo)
	}
	if n := len(c.meta.conNombre(c.waba, "pago_botones")); n != 1 {
		t.Fatalf("en Meta sigue solo la ajena: %d", n)
	}
	if p := c.plantilla(idPW(b.cuerpo)); p["estado"] != "BORRADOR" || p["metaId"] != nil {
		t.Fatalf("no debió adoptarse: %v %v", p["estado"], p["metaId"])
	}
}

// Una de verificación (autenticación) idéntica sí se adopta, con la forma real con que Meta la
// devuelve: cuerpo y pie con su propio texto y {{1}}, y el botón de código como URL con otp_type.
func TestPlantillasWAEnviarAdoptaUnaDeVerificacionIdentica(t *testing.T) {
	c := nuevaCuentaWA(t, nil)
	b := c.apiClave(c.admin, http.MethodPost, "/plantillas-whatsapp", "n-"+pruebas.Unico(), map[string]any{"wabaId": c.waba, "etiqueta": "Código",
		"nombre": "codigo_acceso", "idioma": "es", "categoria": "AUTHENTICATION", "definicion": map[string]any{"cuerpo": "",
			"autenticacion": map[string]any{"caducaMinutos": 10, "avisoSeguridad": true}, "variables": []any{},
			"botones": []map[string]any{{"tipo": "copiar_codigo", "texto": "Copiar código", "ejemplo": "482915"}}}})
	c.exigir(b, http.StatusCreated, "estado", "BORRADOR")
	otp := "https://www.whatsapp.com/otp/code/?otp_type=COPY_CODE&code_expiration_minutes=10&code=otp{{1}}"
	metaID := c.meta.agregar(c.waba, map[string]any{"name": "codigo_acceso", "language": "es", "status": "PENDING", "category": "AUTHENTICATION",
		"components": []map[string]any{
			{"type": "BODY", "text": "*{{1}}* es tu código de verificación. Por tu seguridad, no lo compartas.", "add_security_recommendation": true},
			{"type": "FOOTER", "text": "Este código caduca en 10 minutos.", "code_expiration_minutes": 10},
			{"type": "BUTTONS", "buttons": []map[string]any{{"type": "URL", "text": "Copy code", "url": otp,
				"example": []string{"https://www.whatsapp.com/otp/code/?otp_type=COPY_CODE&code_expiration_minutes=10&code=otp123456"}}}},
		}})
	r := c.apiClave(c.admin, http.MethodPost, fmt.Sprintf("/plantillas-whatsapp/%d/enviar", idPW(b.cuerpo)), "e-"+pruebas.Unico(),
		map[string]any{"version": b.cuerpo["version"]})
	c.exigir(r, http.StatusOK, "metaId", metaID)
	if n := len(c.meta.conNombre(c.waba, "codigo_acceso")); n != 1 {
		t.Fatalf("en Meta debe seguir una sola: %d", n)
	}
}
