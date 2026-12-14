package nucleo

import (
	"regexp"
	"strconv"
)

// Rutas del panel que salen de Iris (contrato Iris ↔ ArgosISP 0.16.1 §6.7 y §1.3): Argos las combina con
// la URL del conector o las manda como destino del autologin. Siempre relativas, sin dominio, y solo
// con ids internos de Iris (nunca el de la cuenta de WhatsApp ni el de Meta).

// PrefijoRutaPlantillaWhatsApp es la ficha de una plantilla de WhatsApp en el panel.
const PrefijoRutaPlantillaWhatsApp = "/administracion/plantillas-whatsapp/"

// patronRutaPlantillaWhatsApp: la única forma aceptada, completa (sin nada más antes ni después).
var patronRutaPlantillaWhatsApp = regexp.MustCompile(`^/administracion/plantillas-whatsapp/([1-9][0-9]{0,17})(?:\?empresa=([1-9][0-9]{0,17}))?$`)

// RutaPlantillaWhatsApp arma la ruta de la ficha de una plantilla: con ?empresa=<id> cuando la plantilla es
// de una empresa (el panel la fija como empresa activa si el usuario la tiene); sin él, si es de la
// instalación sin empresa (empresa 0).
func RutaPlantillaWhatsApp(id, empresa int64) string {
	r := PrefijoRutaPlantillaWhatsApp + strconv.FormatInt(id, 10)
	if empresa > 0 {
		r += "?empresa=" + strconv.FormatInt(empresa, 10)
	}
	return r
}

// LeerRutaPlantillaWhatsApp valida una ruta de RutaPlantillaWhatsApp y devuelve el id y la empresa (0 si no
// la lleva). Cualquier otra cosa (otra ruta, dominio, esquema, otros parámetros, barras de más) no vale.
func LeerRutaPlantillaWhatsApp(ruta string) (id, empresa int64, ok bool) {
	m := patronRutaPlantillaWhatsApp.FindStringSubmatch(ruta)
	if m == nil {
		return 0, 0, false
	}
	id, err := strconv.ParseInt(m[1], 10, 64)
	if err != nil {
		return 0, 0, false
	}
	if m[2] != "" {
		if empresa, err = strconv.ParseInt(m[2], 10, 64); err != nil {
			return 0, 0, false
		}
	}
	return id, empresa, true
}
