package relevo

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"net"
	"os"
	"path/filepath"
	"time"
)

// Escuchar atiende el socket de control: cada conexión manda una petición (una línea JSON) y recibe el
// estado. Solo procesos del mismo usuario (el socket es 0600 en un directorio que solo montan la
// mensajería y el relevo; en Linux además se revisa el uid del otro lado).
func (s *Servidor) Escuchar(ctx context.Context, socket string) error {
	if err := os.MkdirAll(filepath.Dir(socket), 0o700); err != nil {
		return err
	}
	_ = os.Remove(socket)
	var lc net.ListenConfig
	l, err := lc.Listen(ctx, "unix", socket)
	if err != nil {
		return err
	}
	if err := os.Chmod(socket, 0o600); err != nil {
		_ = l.Close()
		return err
	}
	go func() {
		<-ctx.Done()
		_ = l.Close()
	}()
	for {
		conn, err := l.Accept()
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			var ne net.Error
			if errors.As(err, &ne) && ne.Timeout() {
				continue
			}
			return err
		}
		go s.atender(conn)
	}
}

func (s *Servidor) atender(conn net.Conn) {
	defer func() { _ = conn.Close() }()
	_ = conn.SetDeadline(time.Now().Add(10 * time.Second))
	if !mismoUsuario(conn) {
		s.op.Log.Warn("relevo: conexión de control de otro usuario rechazada")
		return
	}
	linea, err := bufio.NewReaderSize(acotado(conn), 4096).ReadBytes('\n')
	if err != nil {
		return
	}
	var p peticion
	if err := json.Unmarshal(linea, &p); err != nil {
		return
	}
	var e Estado
	switch p.Tipo {
	case "config":
		if p.Config == nil {
			return
		}
		e = s.Aplicar(*p.Config)
	case "estado":
		e = s.Estado()
	default:
		return
	}
	b, _ := json.Marshal(e)
	_, _ = conn.Write(append(b, '\n'))
}
