//go:build !linux

package relevo

import "net"

// mismoUsuario: fuera de Linux solo cuenta el permiso del archivo del socket (0600).
func mismoUsuario(conn net.Conn) bool {
	_, ok := conn.(*net.UnixConn)
	return ok
}
