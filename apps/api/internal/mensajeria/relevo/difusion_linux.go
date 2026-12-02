//go:build linux

package relevo

import (
	"errors"
	"net"
	"syscall"
)

// sinDifusion deja el socket del relevo sin SO_BROADCAST: el kernel rechaza (EACCES) mandar a una
// dirección de difusión, también la dirigida de una subred, aunque una IP de audio lo fuera.
func sinDifusion(c net.PacketConn) error {
	u, ok := c.(*net.UDPConn)
	if !ok {
		return errors.New("relevo: el socket no es UDP")
	}
	raw, err := u.SyscallConn()
	if err != nil {
		return err
	}
	var errOpt error
	if err := raw.Control(func(fd uintptr) {
		errOpt = syscall.SetsockoptInt(int(fd), syscall.SOL_SOCKET, syscall.SO_BROADCAST, 0)
	}); err != nil {
		return err
	}
	return errOpt
}

// difusionApagada: para las pruebas.
func difusionApagada(c net.PacketConn) (bool, error) {
	u, ok := c.(*net.UDPConn)
	if !ok {
		return false, errors.New("relevo: el socket no es UDP")
	}
	raw, err := u.SyscallConn()
	if err != nil {
		return false, err
	}
	var v int
	var errOpt error
	if err := raw.Control(func(fd uintptr) {
		v, errOpt = syscall.GetsockoptInt(int(fd), syscall.SOL_SOCKET, syscall.SO_BROADCAST)
	}); err != nil {
		return false, err
	}
	return v == 0, errOpt
}
