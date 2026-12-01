//go:build !linux

package relevo

import "net"

// sinDifusion: fuera de Linux (solo desarrollo) los sockets UDP de Go ya van sin SO_BROADCAST.
func sinDifusion(net.PacketConn) error { return nil }

func difusionApagada(net.PacketConn) (bool, error) { return true, nil }
