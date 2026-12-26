package conector

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"strconv"
	"strings"
	"time"
)

// Firma de los webhooks (contrato Argos ↔ Horus §1.3, reutilizado por los conectores de Iris con
// Argos y con Horus):
//
//	X-Webhook-Id:        id estable del envío (el mismo en cada reintento)
//	X-Webhook-Timestamp: segundos Unix del envío
//	X-Webhook-Signature: v1=<hex(HMAC-SHA256(secreto, "<timestamp>.<cuerpo crudo>"))>
//
// Supuesto (a confirmar con Argos y Horus): el mensaje firmado es "<timestamp>.<cuerpo>" y la firma va
// en hexadecimal en minúsculas. Se aceptan varias firmas separadas por coma (rotación del
// secreto); basta que una coincida. La marca de tiempo debe estar dentro de la ventana
// (IRIS_WEBHOOK_VENTANA, 5 min) para que un webhook capturado no se pueda reenviar después.
//
// Firma v2 (contrato Iris ↔ ArgosISP 0.19.0 §1.6; solo con Argos, Horus sigue con v1):
//
//	X-Webhook-Signature: v2=<hex(HMAC-SHA256(secreto, "<id>.<timestamp>.<cuerpo crudo>"))>
//
// con id = X-Webhook-Id (1 a 200 caracteres ASCII visibles, sin "."). Cubre también el id, que es la
// clave de deduplicación. Si la cabecera trae al menos una v2, al menos una v2 tiene que ser válida y
// las v1 ya no cuentan; sin v2, rige v1 (FirmaValidaV2).

// FirmarWebhook calcula la cabecera X-Webhook-Signature (la usa el servidor falso de las pruebas
// y documenta el formato).
func FirmarWebhook(secreto, marca string, cuerpo []byte) string {
	return "v1=" + hex.EncodeToString(mac(secreto, marca, cuerpo))
}

func mac(secreto, marca string, cuerpo []byte) []byte {
	h := hmac.New(sha256.New, []byte(secreto))
	h.Write([]byte(marca))
	h.Write([]byte{'.'})
	h.Write(cuerpo)
	return h.Sum(nil)
}

// FirmaValida compara en tiempo constante contra cada v1= de la cabecera (las v2 no cuentan: es la
// regla de un receptor sin firma v2, como el de Horus).
func FirmaValida(secreto, cabecera, marca string, cuerpo []byte) bool {
	return algunaValida(cabecera, "v1", mac(secreto, marca, cuerpo))
}

// MaxIDWebhookV2 es el largo máximo de X-Webhook-Id para la firma v2 (§1.6).
const MaxIDWebhookV2 = 200

// IDWebhookV2Valido: el id cabe en la cadena firmada de la v2 sin ambigüedad (§1.6): de 1 a 200
// caracteres ASCII visibles (0x21 a 0x7E) y sin ".".
func IDWebhookV2Valido(id string) bool {
	if len(id) == 0 || len(id) > MaxIDWebhookV2 {
		return false
	}
	for i := 0; i < len(id); i++ {
		if c := id[i]; c < 0x21 || c > 0x7e || c == '.' {
			return false
		}
	}
	return true
}

// FirmarWebhookV2 calcula la firma v2 (§1.6), sin la v1: "v2=<hex>". El id debe cumplir
// IDWebhookV2Valido (si no, el receptor nunca la acepta).
func FirmarWebhookV2(secreto, id, marca string, cuerpo []byte) string {
	return "v2=" + hex.EncodeToString(macV2(secreto, id, marca, cuerpo))
}

// FirmarWebhookConV2 es la cabecera que manda un emisor de la 0.19.0 al lado que declara firma_v2:
// "v1=…,v2=…" (en la 0.19.0 nadie deja de mandar v1).
func FirmarWebhookConV2(secreto, id, marca string, cuerpo []byte) string {
	return FirmarWebhook(secreto, marca, cuerpo) + "," + FirmarWebhookV2(secreto, id, marca, cuerpo)
}

func macV2(secreto, id, marca string, cuerpo []byte) []byte {
	h := hmac.New(sha256.New, []byte(secreto))
	h.Write([]byte(id))
	h.Write([]byte{'.'})
	h.Write([]byte(marca))
	h.Write([]byte{'.'})
	h.Write(cuerpo)
	return h.Sum(nil)
}

// FirmaValidaV2 es la regla del receptor de la 0.19.0 (§1.6): si la cabecera trae al menos una v2, al
// menos una v2 tiene que coincidir con HMAC(secreto, id.timestamp.cuerpo) y las v1 ya no cuentan (una
// v2 inválida no se salva con una v1 válida); con un id que no cumple IDWebhookV2Valido ninguna v2 es
// válida. Sin ninguna v2, rige v1 (FirmaValida). Cada firma se compara en tiempo constante.
func FirmaValidaV2(secreto, cabecera, id, marca string, cuerpo []byte) bool {
	if !traeVersion(cabecera, "v2") {
		return FirmaValida(secreto, cabecera, marca, cuerpo)
	}
	if !IDWebhookV2Valido(id) {
		return false
	}
	return algunaValida(cabecera, "v2", macV2(secreto, id, marca, cuerpo))
}

// traeVersion: la cabecera trae al menos una firma de esa versión (aunque su valor no sea hexadecimal).
func traeVersion(cabecera, version string) bool {
	for _, parte := range strings.Split(cabecera, ",") {
		if v, _, ok := strings.Cut(strings.TrimSpace(parte), "="); ok && v == version {
			return true
		}
	}
	return false
}

// algunaValida compara en tiempo constante la firma esperada contra cada firma de esa versión.
func algunaValida(cabecera, version string, esperada []byte) bool {
	valida := false
	for _, parte := range strings.Split(cabecera, ",") {
		v, valor, ok := strings.Cut(strings.TrimSpace(parte), "=")
		if !ok || v != version {
			continue
		}
		recibida, err := hex.DecodeString(valor)
		if err == nil && hmac.Equal(recibida, esperada) {
			valida = true
		}
	}
	return valida
}

// MarcaEnVentana valida X-Webhook-Timestamp (segundos Unix).
func MarcaEnVentana(marca string, ahora time.Time, ventana time.Duration) bool {
	s, err := strconv.ParseInt(strings.TrimSpace(marca), 10, 64)
	if err != nil {
		return false
	}
	d := ahora.Sub(time.Unix(s, 0))
	return d <= ventana && d >= -ventana
}

// NuevoSecreto devuelve 32 bytes aleatorios en base64url (secreto del webhook, códigos de
// enlace).
func NuevoSecreto() (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

// Hash256 es el SHA-256 con que se guardan los códigos de enlace.
func Hash256(s string) []byte {
	h := sha256.Sum256([]byte(s))
	return h[:]
}
