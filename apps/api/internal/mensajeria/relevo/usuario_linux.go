//go:build linux

package relevo

import (
	"net"
	"os"
	"syscall"
)

// mismoUsuario: el otro lado del socket corre con el mismo uid que el relevo (SO_PEERCRED).
func mismoUsuario(conn net.Conn) bool {
	u, ok := conn.(*net.UnixConn)
	if !ok {
		return false
	}
	raw, err := u.SyscallConn()
	if err != nil {
		return false
	}
	var cred *syscall.Ucred
	var errCred error
	if err := raw.Control(func(fd uintptr) {
		cred, errCred = syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED)
	}); err != nil || errCred != nil || cred == nil {
		return false
	}
	return int(cred.Uid) == os.Getuid()
}
