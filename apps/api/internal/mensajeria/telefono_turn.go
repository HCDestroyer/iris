package mensajeria

import (
	"errors"
	"fmt"
	"net/netip"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria/relevo"
)

// TURNEntorno es lo que el servidor de Iris dice del relevo de audio del teléfono (contratos/voz.md
// §3.12, E4c, «El relevo de audio»). Desde que el relevo se configura en el panel, del .env solo
// quedan los puertos (hay que abrirlos en el firewall), el socket y el interruptor de emergencia.
// IRIS_TURN_URLS, IRIS_TURN_SECRETO, IRIS_TURN_RELAY_IP e IRIS_TURN_ISSABEL_IP de una instalación
// anterior se importan al panel una sola vez (PrepararRelevo) y después no se leen.
type TURNEntorno struct {
	// Apagado: IRIS_TELEFONO_APAGADO=true, el interruptor de emergencia de quien administra el servidor
	// (el teléfono no se puede usar en ninguna empresa y el relevo deja de escuchar). Sin la variable, o
	// en false, manda el botón «Encender» del panel. IRIS_TELEFONO (la de antes, que encendía coturn) ya
	// no se lee: las instalaciones la tienen en false de fábrica y no debe apagar nada.
	Apagado bool
	// Puerto, PuertoMin y PuertoMax del relevo (IRIS_TURN_PUERTO 3478, IRIS_TURN_PUERTO_MIN/MAX
	// 49160–49660): las URLs de fábrica y lo que el panel muestra para el firewall.
	Puerto    int
	PuertoMin int
	PuertoMax int
	// Socket del relevo (IRIS_TURN_SOCKET, /run/iris-telefono/relevo.sock).
	Socket string
	// Vida de cada credencial (IRIS_TURN_VIDA, 10 min).
	Vida time.Duration

	// Lo que se importa una vez de una instalación anterior.
	URLs      []string
	Secreto   string
	RelayIP   string
	IssabelIP string
}

// importable: el .env trae algo de la configuración anterior.
func (t TURNEntorno) importable() bool {
	return len(t.URLs) > 0 || t.Secreto != "" || t.RelayIP != "" || t.IssabelIP != ""
}

// TURNDesdeVariables lee las IRIS_TURN_* e IRIS_TELEFONO_APAGADO.
func TURNDesdeVariables() (TURNEntorno, error) {
	t := TURNEntorno{Puerto: 3478, PuertoMin: 49160, PuertoMax: 49660, Socket: relevo.SocketPorDefecto}
	var errs []string
	if v := strings.TrimSpace(os.Getenv("IRIS_TELEFONO_APAGADO")); v != "" {
		b, err := strconv.ParseBool(v)
		if err != nil {
			errs = append(errs, "IRIS_TELEFONO_APAGADO inválido (true o false): "+v)
		}
		t.Apagado = err == nil && b
	}
	for nombre, destino := range map[string]*int{"IRIS_TURN_PUERTO": &t.Puerto, "IRIS_TURN_PUERTO_MIN": &t.PuertoMin, "IRIS_TURN_PUERTO_MAX": &t.PuertoMax} {
		if v := strings.TrimSpace(os.Getenv(nombre)); v != "" {
			n, err := strconv.Atoi(v)
			if err != nil || n < 1024 || n > 65535 {
				errs = append(errs, nombre+" inválido (1024 a 65535): "+v)
				continue
			}
			*destino = n
		}
	}
	if v := strings.TrimSpace(os.Getenv("IRIS_TURN_SOCKET")); v != "" {
		t.Socket = v
	}
	for _, u := range strings.Split(os.Getenv("IRIS_TURN_URLS"), ",") {
		u = strings.TrimSpace(u)
		if u == "" {
			continue
		}
		if err := validarURLTURN(u); err != nil {
			errs = append(errs, "IRIS_TURN_URLS: "+err.Error())
			continue
		}
		t.URLs = append(t.URLs, u)
	}
	t.Secreto = strings.TrimSpace(os.Getenv("IRIS_TURN_SECRETO"))
	if t.Secreto != "" && len(t.Secreto) < 16 {
		errs = append(errs, "IRIS_TURN_SECRETO debe tener al menos 16 caracteres")
	}
	for nombre, destino := range map[string]*string{"IRIS_TURN_RELAY_IP": &t.RelayIP, "IRIS_TURN_ISSABEL_IP": &t.IssabelIP} {
		if v := strings.TrimSpace(os.Getenv(nombre)); v != "" {
			ip, err := netip.ParseAddr(v)
			if err != nil {
				errs = append(errs, nombre+" no es una IP: "+v)
				continue
			}
			*destino = ip.Unmap().String()
		}
	}
	if v := strings.TrimSpace(os.Getenv("IRIS_TURN_VIDA")); v != "" {
		d, err := time.ParseDuration(v)
		if err != nil || d < time.Minute || d > 24*time.Hour {
			errs = append(errs, "IRIS_TURN_VIDA inválida (1m a 24h): "+v)
		}
		t.Vida = d
	}
	if len(errs) > 0 {
		return t, errors.New(strings.Join(errs, "; "))
	}
	return t, nil
}

// validarURLTURN: turn: o turns: con host y, si trae, transport=udp|tcp (RFC 7065).
func validarURLTURN(u string) error {
	esquema, resto, ok := strings.Cut(u, ":")
	if !ok || (esquema != "turn" && esquema != "turns") || resto == "" || strings.ContainsAny(resto, " \"'<>\\") {
		return fmt.Errorf("%q no es una URL turn o turns", u)
	}
	hp, consulta, _ := strings.Cut(resto, "?")
	if hp == "" || strings.Contains(hp, "/") || strings.Contains(hp, "@") {
		return fmt.Errorf("%q no es una URL turn o turns", u)
	}
	if consulta != "" {
		v, err := url.ParseQuery(consulta)
		if err != nil || len(v) != 1 || (v.Get("transport") != "udp" && v.Get("transport") != "tcp") {
			return fmt.Errorf("%q: solo ?transport=udp o ?transport=tcp", u)
		}
	}
	return nil
}

// urlsTURNDeFabrica: el dominio público de Iris (IRIS_BASE_URL) y el puerto del relevo, por UDP y TCP.
func urlsTURNDeFabrica(baseURL string, puerto int) []string {
	u, err := url.Parse(strings.TrimSpace(baseURL))
	if err != nil || u.Hostname() == "" {
		return nil
	}
	host := u.Hostname()
	if ip, err := netip.ParseAddr(host); err == nil && ip.Is6() {
		host = "[" + host + "]"
	}
	p := strconv.Itoa(puerto)
	return []string{"turn:" + host + ":" + p + "?transport=udp", "turn:" + host + ":" + p + "?transport=tcp"}
}

// ServidorICE es un servidor TURN con su credencial efímera (RTCIceServer del navegador).
type ServidorICE struct {
	URLs       []string `json:"urls"`
	Username   string   `json:"username"`
	Credential string   `json:"credential"`
}

// credencialTURN: usuario «<vence>:iris-u<usuario>-e<empresa>-k<clave>» y su HMAC (relevo.Usuario).
// El mismo usuario para la persona en cada ventana de Vida (así cuenta una sola vez para el límite de
// asignaciones aunque abra el teléfono varias veces); dura entre Vida y 2 × Vida.
func credencialTURN(r relevoVigente, vida time.Duration, usuario, empresa int64, ahora time.Time) (ServidorICE, time.Time) {
	vence := ahora.Truncate(vida).Add(2 * vida)
	nombre := relevo.Usuario(vence, usuario, empresa, r.ClaveID)
	return ServidorICE{URLs: append([]string(nil), r.URLs...), Username: nombre, Credential: relevo.Contrasena(r.Secreto, nombre)}, vence
}
