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
// Excluidas son las IP que no identifican a un cliente: la red del compose (IRIS_RED_COMPOSE: si
// el proxy del host no está en IRIS_PROXIES_CONFIABLES, todos llegan con la IP del gateway) y los
// proxies confiables. Para ellas no se cuenta ni se bloquea nada: contarlas convertiría el límite
// por IP en uno global que cualquiera agota para todos. Tampoco cuenta lo que no es una IP.
//
// La memoria está acotada: las claves vencidas se purgan una vez por ventana y, con MaxIPsLimite
// claves vivas, una IP nueva no se cuenta (el tope global del endpoint sigue valiendo). El valor
// cero de Max o Ventana usa los de por defecto.
type LimiteIP struct {
	Max       int
	Ventana   time.Duration
	Excluidas []netip.Prefix

	mu    sync.Mutex
	vist  map[string][]time.Time
	purga time.Time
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

// Atribuible dice si la IP identifica a un cliente: es una IP y no está en Excluidas.
func (l *LimiteIP) Atribuible(ip string) bool {
	a, err := netip.ParseAddr(ip)
	if err != nil {
		return false
	}
	a = a.Unmap()
	for _, p := range l.Excluidas {
		if p.Contains(a) {
			return false
		}
	}
	return true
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

// Bloqueada dice si la IP ya llegó al máximo en la ventana y hasta cuándo (sin contar otro). Una IP
// no atribuible nunca está bloqueada.
func (l *LimiteIP) Bloqueada(ip string, ahora time.Time) (time.Time, bool) {
	if !l.Atribuible(ip) {
		return time.Time{}, false
	}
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

// Sumar cuenta uno para la IP (nada si no es atribuible).
func (l *LimiteIP) Sumar(ip string, ahora time.Time) {
	if !l.Atribuible(ip) {
		return
	}
	tope, ventana := l.parametros()
	l.mu.Lock()
	defer l.mu.Unlock()
	l.sumar(ClaveIP(ip), ahora, tope, ventana)
}

func (l *LimiteIP) sumar(clave string, ahora time.Time, tope int, ventana time.Duration) {
	if l.vist == nil {
		l.vist = map[string][]time.Time{}
	}
	if !ahora.Before(l.purga) {
		// Una vez por ventana: lo vencido se va (el recorrido no se repite en cada clave nueva).
		for k := range l.vist {
			l.vigentes(k, ahora, ventana)
		}
		l.purga = ahora.Add(ventana)
	}
	v := l.vigentes(clave, ahora, ventana)
	if v == nil && len(l.vist) >= MaxIPsLimite {
		return // lleno: una IP nueva no se cuenta hasta la próxima purga
	}
	if len(v) >= tope {
		// Ya bloqueada: basta con recordar las últimas tope marcas.
		v = append(v[1:], ahora)
	} else {
		v = append(v, ahora)
	}
	l.vist[clave] = v
}

// Permitir cuenta la petición y dice si cabe (para los límites que cuentan todas las peticiones,
// no solo los fallidos). Una petición rechazada no suma; una IP no atribuible siempre cabe.
func (l *LimiteIP) Permitir(ip string, ahora time.Time) bool {
	if !l.Atribuible(ip) {
		return true
	}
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
