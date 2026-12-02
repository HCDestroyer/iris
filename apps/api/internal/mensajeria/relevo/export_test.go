package relevo

import "net"

// Para las pruebas.

// AutenticarParaPrueba: lo que el relevo respondería a una petición autenticada de esa dirección.
func (s *Servidor) AutenticarParaPrueba(usuario string, src net.Addr) bool {
	s.mu.Lock()
	v := s.vivo
	s.mu.Unlock()
	if v == nil {
		return false
	}
	_, ok := v.autenticar(usuario, s.op.Realm, src)
	return ok
}

// RelevosAbiertos: los sockets de relevo abiertos.
func (s *Servidor) RelevosAbiertos() int {
	s.mu.Lock()
	v := s.vivo
	s.mu.Unlock()
	if v == nil {
		return 0
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	return len(v.conns)
}

// RelevosSinDifusion: cuántos relevos hay y si todos van sin SO_BROADCAST.
func (s *Servidor) RelevosSinDifusion() (int, bool) {
	s.mu.Lock()
	v := s.vivo
	s.mu.Unlock()
	if v == nil {
		return 0, false
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	todos := true
	for _, c := range v.conns {
		ok, err := difusionApagada(c.PacketConn)
		todos = todos && ok && err == nil
	}
	return len(v.conns), todos
}

// ConexionesTCP: las conexiones TCP abiertas del relevo.
func (s *Servidor) ConexionesTCP() int {
	s.mu.Lock()
	v := s.vivo
	s.mu.Unlock()
	if v == nil {
		return 0
	}
	return v.tcp.abiertas()
}

// AtaqueDesincronizar: la secuencia de la revisión de 3758674c (ver ataqueDesincronizar).
func AtaqueDesincronizar() []byte { return ataqueDesincronizar() }
