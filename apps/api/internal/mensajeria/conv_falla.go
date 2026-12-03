package mensajeria

import (
	"strings"

	mensajeriabd "github.com/HCDestroyer/iris/apps/api/internal/mensajeria/bd"
)

// Por qué no salió un mensaje, en llano (contratos/conversaciones.md §1.1): el panel lo muestra bajo
// la burbuja a quien atiende. Nunca el texto de Meta ni nada del token: el código numérico de Meta
// se traduce con este mapa (https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes).
// El número sigue llegando solo a quien administra los números (codigoFalla).

// CausaFalla es la explicación de un mensaje fallido.
type CausaFalla struct {
	Texto  string `json:"texto" doc:"Qué pasó, en llano"`
	Accion string `json:"accion" doc:"Qué hacer ahora"`
	// Numero: lo arregla quien administra los números de WhatsApp (token o permisos).
	Numero bool `json:"numero" doc:"Lo arregla quien administra los números (token o permisos del número)"`
}

type causaMeta struct{ texto, accion string }

// causasMeta: los códigos de error de la Cloud API que tienen que ver con quien envía.
var causasMeta = map[int32]causaMeta{
	131047: {"Pasaron más de 24 horas desde el último mensaje del cliente: WhatsApp solo deja mandar una plantilla aprobada.", "Envía una plantilla."},
	470:    {"Pasaron más de 24 horas desde el último mensaje del cliente: WhatsApp solo deja mandar una plantilla aprobada.", "Envía una plantilla."},
	132000: {"Meta rechazó la plantilla: la cantidad de datos no coincide con la plantilla aprobada.", "Un administrador debe sincronizar las plantillas con Meta (Plantillas de WhatsApp); luego vuelve a enviarla."},
	132001: {"Meta rechazó la plantilla: no existe con ese nombre e idioma en la cuenta.", "Un administrador debe sincronizar las plantillas con Meta; si la borraron, elige otra."},
	132005: {"Meta rechazó la plantilla: con los datos puestos el mensaje queda demasiado largo.", "Acorta los datos y vuelve a enviarla."},
	132007: {"Meta rechazó la plantilla: el texto con los datos no cumple sus reglas de formato.", "Revisa los datos (sin enlaces ni caracteres raros) y vuelve a enviarla."},
	132012: {"Meta rechazó la plantilla: un dato no tiene el formato que espera.", "Revisa los datos y vuelve a enviarla."},
	132015: {"La plantilla está pausada por calidad en Meta.", "Usa otra plantilla o espera a que Meta la reactive."},
	132016: {"Meta deshabilitó la plantilla por calidad.", "Usa otra plantilla; un administrador puede revisarla."},
	132018: {"Meta rechazó la plantilla: un dato tiene saltos de línea, tabulaciones o demasiados espacios seguidos.", "Escribe los datos en una sola línea."},
	131008: {"Meta rechazó la plantilla: falta un dato obligatorio.", "Llena todos los datos y vuelve a enviarla."},
	131009: {"Meta rechazó un dato del mensaje: está vacío o no es válido.", "Revisa los datos y vuelve a enviarla."},
	100:    {"Meta rechazó un dato del mensaje.", "Revisa los datos; si se repite, avisa a un administrador."},
	131026: {"El número no puede recibir mensajes de WhatsApp (no tiene WhatsApp o no aceptó sus condiciones).", "Comunícate por otro medio."},
	131030: {"El número no puede recibir mensajes de WhatsApp de esta cuenta.", "Comunícate por otro medio."},
	131021: {"No se puede enviar al mismo número que envía.", "Revisa el número del cliente."},
	133010: {"El número de envío no está registrado en WhatsApp.", "Avisa a un administrador."},
	131049: {"Meta no lo entregó para no saturar al cliente con mensajes de empresas.", "Inténtalo más tarde o por otro medio."},
	131050: {"El cliente pidió no recibir mensajes de marketing de esta empresa.", "Usa una plantilla de servicio o comunícate por otro medio."},
	130472: {"Meta no lo entregó: el número del cliente está en un experimento de WhatsApp.", "Comunícate por otro medio."},
	131051: {"WhatsApp no admite ese tipo de mensaje.", "Envía texto o una plantilla."},
	131052: {"No se pudo descargar el archivo del mensaje.", "Vuelve a adjuntarlo."},
	131053: {"No se pudo subir el archivo a WhatsApp.", "Revisa el tipo y el tamaño del archivo."},
	131031: {"Meta bloqueó la cuenta de WhatsApp Business.", "Avisa a un administrador."},
	131042: {"Hay un problema con el pago de la cuenta de WhatsApp Business.", "Avisa a un administrador."},
	130497: {"Esta cuenta no puede enviar mensajes a ese país.", "Comunícate por otro medio."},
	131048: {"WhatsApp limitó los envíos de este número por un tiempo (spam).", "Espera un rato; Iris lo reintenta."},
	131056: {"Demasiados mensajes seguidos a este cliente.", "Espera un momento antes de volver a enviar."},
	368:    {"Meta restringió temporalmente la cuenta.", "Avisa a un administrador."},
	131000: {"WhatsApp tuvo un error interno.", "Vuelve a enviarlo."},
	131016: {"WhatsApp no está disponible en este momento.", "Vuelve a enviarlo en unos minutos."},
}

// causasIris: los rechazos que decide Iris antes de llamar a Meta (su detalle exacto).
var causasIris = map[string]causaMeta{
	"el número se desactivó":            {"El número de WhatsApp de esta conversación se desactivó en Iris.", "Avisa a un administrador."},
	"Meta desconectó el número":         {"Meta desconectó el número de WhatsApp de esta conversación.", "Avisa a un administrador: debe reconectarlo."},
	"prestamo_revocado":                 {"Tu empresa ya no puede usar este número (el préstamo terminó).", "Escríbele desde otro número."},
	"plantilla desconocida":             {"La plantilla ya no existe en Iris.", "Elige otra plantilla."},
	"adjunto no disponible":             {"El archivo adjunto ya no está disponible.", "Vuelve a adjuntarlo."},
	"plantilla no aprobada en el canal": {"La plantilla ya no está aprobada en este número.", "Elige otra plantilla."},
}

// causaFallaDe explica el fallo de un mensaje (nil si no falló).
func causaFallaDe(f mensajeriabd.MensajeriaConversacionMensaje) *CausaFalla {
	if f.EstadoEntrega == nil || *f.EstadoEntrega != EntregaFallido {
		return nil
	}
	motivo := ""
	if f.MotivoFalla != nil {
		motivo = *f.MotivoFalla
	}
	switch motivo {
	case MotivoTokenInvalido:
		return &CausaFalla{Texto: "WhatsApp rechazó la conexión de este número (el token venció o no sirve).", Accion: "Avisa a un administrador: lo arregla en Números de WhatsApp.", Numero: true}
	case MotivoSinPermisoMeta:
		return &CausaFalla{Texto: "A la conexión de este número le falta un permiso en WhatsApp.", Accion: "Avisa a un administrador: lo arregla en Números de WhatsApp.", Numero: true}
	case MotivoClienteSinConfirmar:
		return &CausaFalla{Texto: "La plantilla lleva datos del cliente y el cliente de esta conversación no está confirmado.", Accion: "Confirma el cliente y vuelve a enviarla."}
	case MotivoPlantillaNoDisponible, MotivoDatoFaltante:
		// El detalle lo escribe Iris (nunca Meta): ya va en llano.
		return &CausaFalla{Texto: textoDe(f.DetalleFalla, "La plantilla ya no se puede usar."), Accion: "Elige otra plantilla o vuelve a abrir la lista."}
	case MotivoSinPermiso:
		return &CausaFalla{Texto: "No hay permiso de contacto vigente por WhatsApp para este número.", Accion: "Pide al cliente que te escriba primero."}
	case MotivoBaja:
		return &CausaFalla{Texto: "El cliente se dio de baja de los mensajes por WhatsApp.", Accion: "Comunícate por otro medio."}
	case MotivoAgotado:
		return &CausaFalla{Texto: "WhatsApp no respondió después de varios intentos.", Accion: "Vuelve a enviarlo; si se repite, avisa a un administrador."}
	}
	if f.FallaCodigo != nil {
		if c, ok := causasMeta[*f.FallaCodigo]; ok {
			return &CausaFalla{Texto: c.texto, Accion: c.accion}
		}
	}
	if f.DetalleFalla != nil {
		if c, ok := causasIris[*f.DetalleFalla]; ok {
			return &CausaFalla{Texto: c.texto, Accion: c.accion}
		}
		// Plantilla por código: «falta el dato <clave> para la plantilla <nombre>» (lo escribe Iris).
		if resto, ok := strings.CutPrefix(*f.DetalleFalla, "falta el dato "); ok {
			clave, _, _ := strings.Cut(resto, " ")
			etiqueta := legible(clave)
			if d, ok := DatoPorClave(clave); ok {
				etiqueta = d.Etiqueta
			}
			return &CausaFalla{Texto: "Iris no mandó la plantilla: falta el dato «" + etiqueta + "».",
				Accion: "Un administrador debe revisar qué dato lleva cada variable en Plantillas de WhatsApp; mientras, usa otra."}
		}
	}
	switch motivo {
	case MotivoFueraDeVentana:
		c := causasMeta[131047]
		return &CausaFalla{Texto: c.texto, Accion: c.accion}
	case MotivoNumeroInvalido:
		return &CausaFalla{Texto: "El número no tiene WhatsApp o no es válido.", Accion: "Revisa el número del cliente."}
	}
	return &CausaFalla{Texto: "WhatsApp no aceptó el mensaje y no dio una causa conocida.", Accion: "Vuelve a enviarlo; si se repite, avisa a un administrador con la hora del mensaje."}
}

func textoDe(s *string, porDefecto string) string {
	if s == nil || *s == "" {
		return porDefecto
	}
	return *s
}
