package identidad

import (
	"context"
	"errors"
	"log/slog"
	"net/netip"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	identidadbd "github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad/bd"
)

// Límites contra fuerza bruta del acceso (auditoría de identidad, A1 y M1). Todos viven en
// nucleo.intentos_login, una fila por clave:
//
//   - `par:<ip>|<correo>`: fallos de un correo desde una IP. Con LoginMaxFallos se bloquea solo esa
//     pareja: quien prueba contraseñas desde otra IP no deja fuera al dueño de la cuenta, que entra
//     desde la suya con la contraseña correcta. Un login correcto la borra.
//   - `ip:<ip>`: fallos desde una IP (IPv4 exacta, IPv6 por /64) con cualquier correo. Con
//     LoginMaxFallosIP se bloquea la IP entera (rociado de contraseñas). Un login correcto NO la
//     borra: quien rocía no la reinicia entrando a su propia cuenta. Un correo que entró bien desde
//     esa IP en los últimos 7 días (`okip:<ip>|<correo>`) pasa igual (CGNAT de un operador móvil).
//   - IP que no identifica a nadie (Config.IPsSinLimite: la red del compose, p. ej. el gateway
//     172.28.10.1 cuando el proxy del host no está en IRIS_PROXIES_CONFIABLES, o un proxy
//     confiable): no se cuenta ni se revisa `ip:` (si no, 100 fallos de cualquiera dejarían a todos
//     sin login), y la pareja, que ahí es en la práctica el correo, bloquea a los
//     LoginMaxFallosCorreoCompartida (50), no a los 10. La salud del sistema lo avisa.
//   - `global:login`: fallos de toda la instalación por minuto. Pasado LoginMaxFallosGlobal se
//     avisa (log y auditoría) y el límite por pareja baja a la mitad (mínimo 3): freno suave, nunca
//     bloquea a nadie por sí solo.
//   - `mfa:<usuario_id>`: códigos TOTP inválidos del usuario, de todas sus sesiones pendientes. Un
//     login correcto no la borra (solo un código correcto). Con MFAMaxFallosUsuario bloquea el MFA,
//     el login y el autologin del usuario cada vez más tiempo (BloquearLoginCreciente).
//
// La IP es la de la petición tal como la deja middlewareIPReal: con IRIS_PROXIES_CONFIABLES bien
// puesto, la del cliente; sin él, la del proxy (todos compartirían el límite por IP).
//
// Los fallos se suman en la transacción de la fila de error (t.AlFallar), que se confirma aunque
// la acción falle. El correo puede no existir: el límite se comporta igual (no revela cuáles
// existen).

// claveGlobalLogin: contador de fallos de inicio de sesión de toda la instalación.
const claveGlobalLogin = "global:login"

// ventanaGlobalLogin: el contador global cuenta por minuto.
const ventanaGlobalLogin = time.Minute

// prefijoIP normaliza la IP para los límites: IPv4 exacta (también la mapeada en IPv6) y IPv6 por
// su /64, que es lo que recibe un cliente. Lo que no se puede leer queda tal cual (acotado).
func prefijoIP(ip string) string {
	a, err := netip.ParseAddr(ip)
	if err != nil {
		if ip == "" {
			return "sin_ip"
		}
		return recortar(ip, 64)
	}
	a = a.Unmap().WithZone("")
	if a.Is6() {
		p, err := a.Prefix(64)
		if err == nil {
			return p.String()
		}
	}
	return a.String()
}

func claveParLogin(ip, correo string) string { return "par:" + prefijoIP(ip) + "|" + correo }

// claveExitoIP: un correo entró bien desde esta IP (su updated_at es el último éxito).
func claveExitoIP(ip, correo string) string { return "okip:" + prefijoIP(ip) + "|" + correo }

// VentanaExitoIP: un éxito desde la IP vale esto para pasar el bloqueo de la IP.
const VentanaExitoIP = 7 * 24 * time.Hour

// atribuible dice si la IP identifica a un cliente: es una IP y no cae en IPsSinLimite. Lo que no
// se puede leer (o falta) no identifica a nadie.
func (c Config) atribuible(ip string) bool {
	a, err := netip.ParseAddr(ip)
	if err != nil {
		return false
	}
	a = a.Unmap().WithZone("")
	for _, p := range c.IPsSinLimite {
		if p.Contains(a) {
			return false
		}
	}
	return true
}

// topePar es el límite de la pareja correo + IP: más alto si la IP no identifica a nadie.
func (c Config) topePar(atribuible bool) int32 {
	if atribuible {
		return c.LoginMaxFallos
	}
	return max(c.LoginMaxFallosCorreoCompartida, c.LoginMaxFallos)
}

// observadorIPs recuerda los inicios de sesión correctos según la IP: cuándo fue el último con una
// IP que identifica al cliente y qué usuarios distintos entraron con una que no (para la salud del
// sistema: «llegan con la IP del gateway»). Un login suelto desde la red del compose (un contenedor,
// un curl de prueba) no basta: hacen falta UsuariosParaAvisoIP usuarios distintos en VentanaAvisoIP.
type observadorIPs struct {
	atribuible atomic.Int64
	mu         sync.Mutex
	// noAtribuible: por usuario, el último login correcto con una IP que no identifica a nadie.
	noAtribuible map[int64]time.Time
}

// UsuariosParaAvisoIP y VentanaAvisoIP: cuántos usuarios distintos, y en cuánto tiempo, tienen que
// entrar con una IP que no identifica a nadie para que la salud del sistema avise.
const (
	UsuariosParaAvisoIP = 3
	VentanaAvisoIP      = 24 * time.Hour
	// maxUsuariosAvisoIP acota el mapa (no crece con el número de usuarios).
	maxUsuariosAvisoIP = 64
)

func (o *observadorIPs) notar(atribuible bool, usuarioID int64, ahora time.Time) {
	if o == nil {
		return
	}
	if atribuible {
		o.atribuible.Store(ahora.UnixNano())
		return
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.noAtribuible == nil {
		o.noAtribuible = map[int64]time.Time{}
	}
	for id, t := range o.noAtribuible {
		if ahora.Sub(t) > VentanaAvisoIP {
			delete(o.noAtribuible, id)
		}
	}
	if _, ya := o.noAtribuible[usuarioID]; ya || len(o.noAtribuible) < maxUsuariosAvisoIP {
		o.noAtribuible[usuarioID] = ahora
	}
}

// avisoNoAtribuible devuelve el último login de los usuarios que entraron con una IP que no
// identifica a nadie, solo si fueron al menos UsuariosParaAvisoIP distintos en VentanaAvisoIP.
func (o *observadorIPs) avisoNoAtribuible(ahora time.Time) time.Time {
	o.mu.Lock()
	defer o.mu.Unlock()
	var ultimo time.Time
	n := 0
	for _, t := range o.noAtribuible {
		if ahora.Sub(t) > VentanaAvisoIP {
			continue
		}
		n++
		if t.After(ultimo) {
			ultimo = t
		}
	}
	if n < UsuariosParaAvisoIP {
		return time.Time{}
	}
	return ultimo
}

func desdeNano(n int64) time.Time {
	if n == 0 {
		return time.Time{}
	}
	return time.Unix(0, n)
}

// IPsDeInicioDeSesion dice cuándo fue el último inicio de sesión correcto con una IP de cliente y
// el último con una que no identifica a nadie, este solo si lo hicieron al menos
// UsuariosParaAvisoIP usuarios distintos en VentanaAvisoIP (cero = no).
func (m *Modulo) IPsDeInicioDeSesion() (atribuible, noAtribuible time.Time) {
	if m.cfg.ips == nil {
		return time.Time{}, time.Time{}
	}
	return desdeNano(m.cfg.ips.atribuible.Load()), m.cfg.ips.avisoNoAtribuible(time.Now())
}

func claveIPLogin(ip string) string { return "ip:" + prefijoIP(ip) }

func claveMFAUsuario(usuarioID int64) string { return "mfa:" + strconv.FormatInt(usuarioID, 10) }

// bloqueoVigente devuelve hasta cuándo está bloqueada la clave (ok = false si no lo está).
func bloqueoVigente(ctx context.Context, q *identidadbd.Queries, clave string) (time.Time, bool, error) {
	hasta, err := q.BloqueoLogin(ctx, clave)
	switch {
	case err == nil:
		return hasta, true, nil
	case errors.Is(err, pgx.ErrNoRows):
		return time.Time{}, false, nil
	default:
		return time.Time{}, false, err
	}
}

// contarFalloLogin suma un inicio de sesión fallido a la pareja (correo, IP), a la IP y al
// contador global, en la transacción de la fila de error. Al llegar a su tope, la pareja o la IP
// quedan bloqueadas LoginBloqueo; el bloqueo queda en la auditoría (entrada.auditoria.bloqueado_hasta
// y bloqueo: par o ip) y en el log. Siempre en el mismo orden (global, par, ip): dos fallos en
// paralelo no se bloquean entre sí.
func contarFalloLogin(t *auditoria.Tx, cfg Config, correo, ip string) {
	atribuible := cfg.atribuible(ip)
	t.AlFallar(func(ctx context.Context, tx pgx.Tx) error {
		q := identidadbd.New(tx)
		ahora := time.Now()
		global, err := q.RegistrarFalloLogin(ctx, identidadbd.RegistrarFalloLoginParams{Correo: claveGlobalLogin, Desde: ahora.Add(-ventanaGlobalLogin)})
		if err != nil {
			return err
		}
		topePar := cfg.topePar(atribuible)
		if global >= cfg.LoginMaxFallosGlobal {
			topePar = max(topePar/2, 3)
			t.Anotar(map[string]any{"fallos_globales": global})
			if global == cfg.LoginMaxFallosGlobal || global%100 == 0 {
				slog.WarnContext(ctx, "identidad: muchos inicios de sesión fallidos en la instalación", "fallos_por_minuto", global, "tope", cfg.LoginMaxFallosGlobal)
			}
		}
		limites := []struct {
			tipo, clave string
			tope        int32
		}{{"par", claveParLogin(ip, correo), topePar}}
		if atribuible {
			limites = append(limites, struct {
				tipo, clave string
				tope        int32
			}{"ip", claveIPLogin(ip), cfg.LoginMaxFallosIP})
		}
		for _, l := range limites {
			fallos, err := q.RegistrarFalloLogin(ctx, identidadbd.RegistrarFalloLoginParams{Correo: l.clave, Desde: ahora.Add(-cfg.LoginVentana)})
			if err != nil {
				return err
			}
			if fallos < l.tope {
				continue
			}
			hasta := ahora.Add(cfg.LoginBloqueo)
			if err := q.BloquearLogin(ctx, identidadbd.BloquearLoginParams{Correo: l.clave, Hasta: &hasta}); err != nil {
				return err
			}
			t.Anotar(map[string]any{"bloqueado_hasta": hasta.UTC(), "bloqueo": l.tipo, "fallos": fallos})
			slog.WarnContext(ctx, "identidad: inicio de sesión bloqueado por fallos", "bloqueo", l.tipo, "correo", correo, "ip", prefijoIP(ip), "fallos", fallos, "hasta", hasta)
		}
		return nil
	})
}

// contarFalloClave suma un fallo a una sola clave y la bloquea LoginBloqueo al llegar a
// LoginMaxFallos (re-autenticar dentro de una sesión: la clave es del usuario, no de la IP).
func contarFalloClave(t *auditoria.Tx, cfg Config, clave string) {
	t.AlFallar(func(ctx context.Context, tx pgx.Tx) error {
		q := identidadbd.New(tx)
		ahora := time.Now()
		fallos, err := q.RegistrarFalloLogin(ctx, identidadbd.RegistrarFalloLoginParams{Correo: clave, Desde: ahora.Add(-cfg.LoginVentana)})
		if err != nil || fallos < cfg.LoginMaxFallos {
			return err
		}
		hasta := ahora.Add(cfg.LoginBloqueo)
		if err := q.BloquearLogin(ctx, identidadbd.BloquearLoginParams{Correo: clave, Hasta: &hasta}); err != nil {
			return err
		}
		t.Anotar(map[string]any{"bloqueado_hasta": hasta.UTC(), "fallos": fallos})
		slog.WarnContext(ctx, "identidad: re-autenticación bloqueada por fallos", "clave", clave, "fallos", fallos, "hasta", hasta)
		return nil
	})
}
