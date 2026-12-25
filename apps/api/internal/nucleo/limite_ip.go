package nucleo

import (
	"net/netip"
	"sync"
	"time"
)

// LimiteIP cuenta peticiones (o solo los intentos fallidos) por IP de cliente en una ventana
// deslizante, en memoria y por proceso. Es el freno de los endpoints públicos con token (encuestas,
// el «Rechazar» del timbre, el enlace de Wi-Fi): cae sobre quien abusa, a diferencia de un tope
// global, que cualquiera puede agotar para todos.
//
// La IP es la de HostDe(r.RemoteAddr): el servidor ya la reescribió con la IP real del cliente
// según IRIS_PROXIES_CONFIABLES (servidor.middlewareIPReal). Una IPv6 cuenta por su /64, que es
// lo que suele tener un solo abonado: rotar dentro de su prefijo no da cupo nuevo.
//
// La memoria está acotada: con más de MaxIPsLimite claves se purgan las vencidas y, si aún sobran,
// se suelta una cualquiera. El valor cero de Max o Ventana usa los de por defecto.
type LimiteIP struct {
	Max     int
	Ventana time.Duration

	mu   sync.Mutex
	vist map[string][]time.Time
}

// Valores por defecto de LimiteIP.
const (
	MaxPorIPDefecto     = 30
	VentanaPorIPDefecto = 10 * time.Minute
	MaxIPsLimite        = 50_000
)

// ClaveIP es la clave con la que cuenta LimiteIP: la IPv4 tal cual y la IPv6 por su /64. Lo que no
// es una IP se usa como viene.
func ClaveIP(ip string) string {
	a, err := netip.ParseAddr(ip)
	if err != nil {
		return ip
	}
	a = a.Unmap()
	if a.Is4() {
		return a.String()
	}
	p, err := a.Prefix(64)
	if err != nil {
		return a.String()
	}
	return p.String()
}

func (l *LimiteIP) parametros() (int, time.Duration) {
	tope, ventana := l.Max, l.Ventana
	if tope <= 0 {
		tope = MaxPorIPDefecto
	}
	if ventana <= 0 {
		ventana = VentanaPorIPDefecto
	}
	return tope, ventana
}

// vigentes devuelve las marcas de la clave dentro de la ventana (sin bloquear: el llamador tiene mu).
func (l *LimiteIP) vigentes(clave string, ahora time.Time, ventana time.Duration) []time.Time {
	desde := ahora.Add(-ventana)
	v := l.vist[clave][:0]
	for _, t := range l.vist[clave] {
		if t.After(desde) {
			v = append(v, t)
		}
	}
	if len(v) == 0 {
		delete(l.vist, clave)
		return nil
	}
	l.vist[clave] = v
	return v
}

// Bloqueada dice si la IP ya llegó al máximo en la ventana y hasta cuándo (sin contar otro).
func (l *LimiteIP) Bloqueada(ip string, ahora time.Time) (time.Time, bool) {
	tope, ventana := l.parametros()
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.vist == nil {
		return time.Time{}, false
	}
	v := l.vigentes(ClaveIP(ip), ahora, ventana)
	if len(v) >= tope {
		return v[len(v)-tope].Add(ventana), true
	}
	return time.Time{}, false
}

// Sumar cuenta uno para la IP.
func (l *LimiteIP) Sumar(ip string, ahora time.Time) {
	tope, ventana := l.parametros()
	l.mu.Lock()
	defer l.mu.Unlock()
	l.sumar(ClaveIP(ip), ahora, tope, ventana)
}

func (l *LimiteIP) sumar(clave string, ahora time.Time, tope int, ventana time.Duration) {
	if l.vist == nil {
		l.vist = map[string][]time.Time{}
	}
	v := l.vigentes(clave, ahora, ventana)
	if len(v) >= tope {
		// Ya bloqueada: basta con recordar las últimas tope marcas.
		v = append(v[1:], ahora)
	} else {
		v = append(v, ahora)
	}
	l.vist[clave] = v
	if len(l.vist) > MaxIPsLimite {
		for k := range l.vist {
			l.vigentes(k, ahora, ventana)
		}
		for k := range l.vist {
			if len(l.vist) <= MaxIPsLimite {
				break
			}
			if k != clave {
				delete(l.vist, k)
			}
		}
	}
}

// Permitir cuenta la petición y dice si cabe (para los límites que cuentan todas las peticiones,
// no solo los fallidos). Una petición rechazada no suma.
func (l *LimiteIP) Permitir(ip string, ahora time.Time) bool {
	tope, ventana := l.parametros()
	l.mu.Lock()
	defer l.mu.Unlock()
	clave := ClaveIP(ip)
	if l.vist != nil && len(l.vigentes(clave, ahora, ventana)) >= tope {
		return false
	}
	l.sumar(clave, ahora, tope, ventana)
	return true
}
