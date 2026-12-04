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
}

// Una plantilla del mismo nombre creada fuera de Iris con otro cuerpo no se adopta: sigue nombre_en_uso.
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
