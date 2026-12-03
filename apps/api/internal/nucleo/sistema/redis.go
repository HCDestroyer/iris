package sistema

import (
	"bufio"
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// Cliente mínimo de Redis (RESP2) para PING e INFO memory: Iris usa Redis solo como caché y la salud
// no justifica sumar una dependencia. Ningún error lleva el host ni la contraseña: el panel solo ve
// el texto que arma el chequeo.

var errRedis = errors.New("redis no respondió como se esperaba")

type conexionRedis struct {
	c net.Conn
	r *bufio.Reader
}

// abrirRedis conecta con IRIS_REDIS_URL (redis:// o rediss://, con usuario y contraseña opcionales).
func abrirRedis(ctx context.Context, crudo string) (*conexionRedis, error) {
	u, err := url.Parse(crudo)
	if err != nil || (u.Scheme != "redis" && u.Scheme != "rediss") || u.Hostname() == "" {
		return nil, errors.New("IRIS_REDIS_URL no es una URL redis:// válida")
	}
	host := u.Host
	if u.Port() == "" {
		host = net.JoinHostPort(u.Hostname(), "6379")
	}
	var d net.Dialer
	c, err := d.DialContext(ctx, "tcp", host)
	if err != nil {
		return nil, err
	}
	if u.Scheme == "rediss" {
		tc := tls.Client(c, &tls.Config{ServerName: u.Hostname(), MinVersion: tls.VersionTLS12})
		if err := tc.HandshakeContext(ctx); err != nil {
			_ = c.Close()
			return nil, err
		}
		c = tc
	}
	if limite, ok := ctx.Deadline(); ok {
		_ = c.SetDeadline(limite)
	}
	cr := &conexionRedis{c: c, r: bufio.NewReader(c)}
	if u.User != nil {
		clave, conClave := u.User.Password()
		usuario := u.User.Username()
		var args []string
		switch {
		case conClave && usuario != "":
			args = []string{"AUTH", usuario, clave}
		case conClave:
			args = []string{"AUTH", clave}
		case usuario != "":
			args = []string{"AUTH", usuario} // redis://clave@host
		}
		if args != nil {
			if _, err := cr.comando(args...); err != nil {
				_ = cr.cerrar()
				return nil, errors.New("redis rechazó la autenticación")
			}
		}
	}
	return cr, nil
}

func (c *conexionRedis) cerrar() error { return c.c.Close() }

// comando manda un comando RESP y devuelve la respuesta (simple, entero o bulk) como texto.
func (c *conexionRedis) comando(args ...string) (string, error) {
	var b strings.Builder
	fmt.Fprintf(&b, "*%d\r\n", len(args))
	for _, a := range args {
		fmt.Fprintf(&b, "$%d\r\n%s\r\n", len(a), a)
	}
	if _, err := io.WriteString(c.c, b.String()); err != nil {
		return "", err
	}
	linea, err := c.r.ReadString('\n')
	if err != nil {
		return "", err
	}
	linea = strings.TrimRight(linea, "\r\n")
	if linea == "" {
		return "", errRedis
	}
	switch linea[0] {
	case '+', ':':
		return linea[1:], nil
	case '-':
		return "", errRedis
	case '$':
		n, err := strconv.Atoi(linea[1:])
		if err != nil || n < -1 || n > 1<<20 {
			return "", errRedis
		}
		if n == -1 {
			return "", nil
		}
		buf := make([]byte, n+2)
		if _, err := io.ReadFull(c.r, buf); err != nil {
			return "", err
		}
		return string(buf[:n]), nil
	}
	return "", errRedis
}

// pingRedis mide un PING.
func pingRedis(ctx context.Context, crudo string) (time.Duration, error) {
	inicio := time.Now()
	c, err := abrirRedis(ctx, crudo)
	if err != nil {
		return 0, err
	}
	defer func() { _ = c.cerrar() }()
	r, err := c.comando("PING")
	if err != nil || r != "PONG" {
		return 0, errRedis
	}
	return time.Since(inicio), nil
}

// MemoriaRedis es lo que dice INFO memory.
type MemoriaRedis struct {
	UsadaBytes  int64  `json:"usadaBytes" doc:"used_memory"`
	PicoBytes   int64  `json:"picoBytes" doc:"used_memory_peak"`
	MaximoBytes *int64 `json:"maximoBytes" nullable:"true" doc:"maxmemory; null = sin tope"`
}

func memoriaRedis(ctx context.Context, crudo string) (MemoriaRedis, error) {
	c, err := abrirRedis(ctx, crudo)
	if err != nil {
		return MemoriaRedis{}, err
	}
	defer func() { _ = c.cerrar() }()
	info, err := c.comando("INFO", "memory")
	if err != nil {
		return MemoriaRedis{}, err
	}
	var m MemoriaRedis
	var hay bool
	for linea := range strings.SplitSeq(info, "\n") {
		clave, valor, ok := strings.Cut(strings.TrimSpace(linea), ":")
		if !ok {
			continue
		}
		n, err := strconv.ParseInt(valor, 10, 64)
		if err != nil {
			continue
		}
		switch clave {
		case "used_memory":
			m.UsadaBytes, hay = n, true
		case "used_memory_peak":
			m.PicoBytes = n
		case "maxmemory":
			if n > 0 {
				m.MaximoBytes = &n
			}
		}
	}
	if !hay {
		return MemoriaRedis{}, errRedis
	}
	return m, nil
}
