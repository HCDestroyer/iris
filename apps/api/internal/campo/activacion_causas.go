package campo

import "github.com/HCDestroyer/iris/apps/api/internal/integracion/argos"

// textosCausaActivacion: la causa de un intento de activación fallido (§12.2), en palabras de la
// persona y sin nombres de sistemas (la leen el técnico y el panel). Los códigos de Argos que esta
// versión no conoce caen a TextoCausaActivacion("") y se muestra el detalle de Argos.
var textosCausaActivacion = map[string]string{
	"equipo_no_encontrado":  "El equipo no aparece en la red: revisa que esté conectado y encendido",
	"equipo_en_uso":         "Ese equipo ya está en otro servicio",
	"sin_puerto":            "No hay puerto libre para este servicio",
	"perfil_sin_mapear":     "Falta configurar el plan o el equipo de red de este servicio",
	"sin_ip_disponible":     "No hay direcciones disponibles para este servicio",
	"olt_sin_respuesta":     "El equipo de la central no respondió",
	"acs_sin_respuesta":     "El sistema que configura el equipo no respondió",
	"servicio_no_pendiente": "El servicio ya no está pendiente de instalación",
	// 0.17.0 (paso Nodo, §12.2): el servicio ya quedó activo; solo falta la TV.
	argos.CausaNodoNoDisponible: "Internet quedó activo, pero el sistema de TV no respondió: hay que reintentar la TV",
	argos.CausaNodoRechazo:      "Internet quedó activo, pero el sistema de TV rechazó el alta: revisa el usuario de TV",
}

// TextoCausaActivacion: el texto de una causa de activación; nil si no se conoce (se muestra el
// detalle de Argos).
func TextoCausaActivacion(causa *string) *string {
	if causa == nil {
		return nil
	}
	if t, ok := textosCausaActivacion[*causa]; ok {
		return &t
	}
	return nil
}
