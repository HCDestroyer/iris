// Package relevo es el relevo de audio (TURN) del teléfono de Iris (contratos/voz.md §3.12, E4c, «El
// relevo de audio»): el servidor TURN sobre github.com/pion/turn/v4 que corre como servicio `turn`
// (cmd/turn, red del host), las credenciales efímeras que reparte la mensajería y el protocolo con
// que la mensajería le pasa su configuración por un socket unix (sin base de datos ni secretos en el
// entorno del relevo).
//
// Reglas que el relevo cumple solo, en cada paquete:
//   - Solo releva hacia la IP de audio de la Issabel de la empresa de cada asignación y solo a su
//     rango de puertos de audio (rtp.conf). Nunca hacia una IP del propio servidor, de loopback,
//     link-local o multicast: no es un relevo abierto ni una puerta a la red interna.
//   - Credenciales temporales: usuario «<vence>:iris-u<usuario>-e<empresa>-k<clave>» y contraseña
//     base64(HMAC-SHA1(secreto de la clave, usuario)) (la TURN REST API de coturn).
//   - Límite de asignaciones por persona, por empresa y en total.
//   - Ningún secreto en logs ni en el estado que devuelve.
package relevo

import (
	"crypto/hmac"
	"crypto/sha1" //nolint:gosec // la credencial efímera de TURN (TURN REST API) es HMAC-SHA1 por estándar
	"encoding/base64"
	"fmt"
	"strconv"
	"strings"
	"time"
)

// Usuario es el usuario TURN de una persona: vence, persona, empresa y el número de la clave con que
// se firmó (así el relevo sabe con cuál validar mientras conviven la nueva y la anterior).
func Usuario(vence time.Time, usuario, empresa int64, clave int) string {
	return fmt.Sprintf("%d:iris-u%d-e%d-k%d", vence.Unix(), usuario, empresa, clave)
}

// Contrasena es la credencial de un usuario TURN con un secreto.
func Contrasena(secreto []byte, usuario string) string {
	h := hmac.New(sha1.New, secreto)
	h.Write([]byte(usuario))
	return base64.StdEncoding.EncodeToString(h.Sum(nil))
}

// Credencial es lo que el relevo lee de un usuario TURN.
type Credencial struct {
	Vence   time.Time
	Usuario int64
	Empresa int64
	Clave   int
}

// LeerUsuario interpreta un usuario TURN de Iris. ok = false si no tiene la forma exacta.
func LeerUsuario(s string) (Credencial, bool) {
	if len(s) > 96 {
		return Credencial{}, false
	}
	ts, resto, ok := strings.Cut(s, ":iris-u")
	if !ok {
		return Credencial{}, false
	}
	vence, err := strconv.ParseInt(ts, 10, 64)
	if err != nil || vence <= 0 {
		return Credencial{}, false
	}
	u, resto, ok := strings.Cut(resto, "-e")
	if !ok {
		return Credencial{}, false
	}
	e, k, ok := strings.Cut(resto, "-k")
	if !ok {
		return Credencial{}, false
	}
	var c Credencial
	c.Vence = time.Unix(vence, 0)
	if c.Usuario, ok = entero(u); !ok {
		return Credencial{}, false
	}
	if c.Empresa, ok = entero(e); !ok {
		return Credencial{}, false
	}
	clave, ok := entero(k)
	if !ok || clave > 1<<30 {
		return Credencial{}, false
	}
	c.Clave = int(clave)
	// La forma tiene que ser la canónica (sin ceros a la izquierda ni signos): una sola forma por credencial.
	if Usuario(c.Vence, c.Usuario, c.Empresa, c.Clave) != s {
		return Credencial{}, false
	}
	return c, true
}

func entero(s string) (int64, bool) {
	if s == "" || len(s) > 18 {
		return 0, false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return 0, false
		}
	}
	n, err := strconv.ParseInt(s, 10, 64)
	return n, err == nil
}
