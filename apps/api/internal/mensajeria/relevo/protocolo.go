package relevo

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"time"
)

// SocketPorDefecto es donde el relevo escucha a la mensajería (volumen tmpfs que solo montan los dos).
const SocketPorDefecto = "/run/iris-telefono/relevo.sock"

// maxMensaje acota cada mensaje del socket.
const maxMensaje = 256 << 10

// Secreto es una clave de las credenciales efímeras. Hasta = null: la vigente; con fecha: la anterior,
// que vale hasta entonces.
type Secreto struct {
	ID    int        `json:"id"`
	Valor string     `json:"valor"`
	Hasta *time.Time `json:"hasta,omitempty"`
}

// Empresa es lo que el relevo deja pasar para una empresa con el teléfono encendido.
type Empresa struct {
	ID int64 `json:"id"`
	// Issabel: la IP de audio de su Issabel (la única a la que se releva).
	Issabel   string `json:"issabel"`
	PuertoMin int    `json:"puertoMin"`
	PuertoMax int    `json:"puertoMax"`
	// Max: asignaciones abiertas a la vez en la empresa.
	Max int `json:"max"`
	// Usuarios: las personas con el teléfono en la empresa (extensión del navegador activa). Quien no
	// está no abre ni renueva una asignación, y su relevo se cierra.
	Usuarios []int64 `json:"usuarios"`
}

// Config es todo lo que el relevo aplica. La manda la mensajería al cambiar algo y cada pocos segundos.
type Config struct {
	Generacion int64 `json:"generacion"`
	// Apagado: el interruptor de emergencia del servidor (IRIS_TELEFONO=false): no escucha.
	Apagado       bool      `json:"apagado"`
	RelayIP       string    `json:"relayIp"`
	Secretos      []Secreto `json:"secretos"`
	MaxPorUsuario int       `json:"maxPorUsuario"`
	MaxTotal      int       `json:"maxTotal"`
	Empresas      []Empresa `json:"empresas"`
}

// Estados del relevo.
const (
	EstadoEscuchando    = "escuchando"
	EstadoSinConfigurar = "sin_configurar"
	EstadoApagado       = "apagado"
	EstadoError         = "error"
)

// Motivos de EstadoError (el panel los dice en llano).
const (
	ErrorRelayNoLocal   = "relay_ip_no_local"
	ErrorPuertoOcupado  = "puerto_ocupado"
	ErrorConfigInvalida = "config_invalida"
)

// Estado es lo que el relevo responde. Nunca lleva un secreto.
type Estado struct {
	Estado       string `json:"estado"`
	Motivo       string `json:"motivo,omitempty"`
	Generacion   int64  `json:"generacion"`
	Asignaciones int    `json:"asignaciones"`
	Empresas     int    `json:"empresas"`
	Puerto       int    `json:"puerto"`
	PuertoMin    int    `json:"puertoMin"`
	PuertoMax    int    `json:"puertoMax"`
	// Bloqueados: paquetes que el relevo no dejó pasar (otro destino u otro puerto) desde que arrancó.
	Bloqueados int64 `json:"bloqueados"`
	// Rechazadas: empresas cuya IP o rango de audio no se permite (una IP de este servidor, de la red de
	// los contenedores, loopback…): se quedan sin relevo; las demás siguen.
	Rechazadas []int64 `json:"rechazadas,omitempty"`
}

type peticion struct {
	Tipo   string  `json:"tipo"`
	Config *Config `json:"config,omitempty"`
}

// Enviar manda la configuración al relevo y devuelve su estado.
func Enviar(ctx context.Context, socket string, c Config) (Estado, error) {
	return pedir(ctx, socket, peticion{Tipo: "config", Config: &c})
}

// Consultar pide el estado del relevo.
func Consultar(ctx context.Context, socket string) (Estado, error) {
	return pedir(ctx, socket, peticion{Tipo: "estado"})
}

func pedir(ctx context.Context, socket string, p peticion) (Estado, error) {
	var d net.Dialer
	ctx, cancelar := context.WithTimeout(ctx, 5*time.Second)
	defer cancelar()
	conn, err := d.DialContext(ctx, "unix", socket)
	if err != nil {
		return Estado{}, err
	}
	defer func() { _ = conn.Close() }()
	if dl, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(dl)
	}
	b, err := json.Marshal(p)
	if err != nil {
		return Estado{}, err
	}
	if _, err := conn.Write(append(b, '\n')); err != nil {
		return Estado{}, err
	}
	lector := bufio.NewReaderSize(acotado(conn), 4096)
	linea, err := lector.ReadBytes('\n')
	if err != nil {
		return Estado{}, err
	}
	var e Estado
	if err := json.Unmarshal(linea, &e); err != nil {
		return Estado{}, fmt.Errorf("relevo: respuesta ilegible")
	}
	return e, nil
}

func acotado(c net.Conn) *limitado { return &limitado{c: c, quedan: maxMensaje} }

type limitado struct {
	c      net.Conn
	quedan int
}

func (l *limitado) Read(p []byte) (int, error) {
	if l.quedan <= 0 {
		return 0, errors.New("relevo: mensaje demasiado grande")
	}
	if len(p) > l.quedan {
		p = p[:l.quedan]
	}
	n, err := l.c.Read(p)
	l.quedan -= n
	return n, err
}

// IPAudioValida: una IP a la que el relevo puede mandar audio (la Issabel). Nunca loopback,
// link-local (también la de metadatos 169.254.169.254), multicast, sin especificar ni de difusión.
// Las privadas sí: la Issabel está en la VPN o en la misma red.
func IPAudioValida(ip netip.Addr) bool {
	ip = ip.Unmap()
	if !ip.IsValid() || ip.IsUnspecified() || ip.IsLoopback() || ip.IsMulticast() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() ||
		ip.IsInterfaceLocalMulticast() {
		return false
	}
	if ip.Is4() && ip == netip.AddrFrom4([4]byte{255, 255, 255, 255}) {
		return false
	}
	if ip.Is4() {
		b := ip.As4()
		// 0.0.0.0/8 («esta red») y, como no se conoce la máscara de la red de la Issabel, cualquier IPv4
		// que termine en .0 o .255 (red o difusión dirigida de una /24). El socket del relevo además va sin
		// SO_BROADCAST.
		if b[0] == 0 || b[3] == 0 || b[3] == 255 {
			return false
		}
	}
	return true
}

// IPRelevoValida: la IP de donde sale el audio (una IP del servidor de Iris).
func IPRelevoValida(ip netip.Addr) bool {
	ip = ip.Unmap()
	return ip.IsValid() && !ip.IsUnspecified() && !ip.IsMulticast() && !ip.IsLinkLocalMulticast() && (!ip.Is4() || ip.As4()[0] != 0)
}
