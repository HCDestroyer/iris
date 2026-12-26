package identidad

import (
	"context"
	"errors"
	"log/slog"
	"net/netip"
	"strconv"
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
//     borra: quien rocía no la reinicia entrando a su propia cuenta.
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
	t.AlFallar(func(ctx context.Context, tx pgx.Tx) error {
		q := identidadbd.New(tx)
		ahora := time.Now()
		global, err := q.RegistrarFalloLogin(ctx, identidadbd.RegistrarFalloLoginParams{Correo: claveGlobalLogin, Desde: ahora.Add(-ventanaGlobalLogin)})
		if err != nil {
			return err
		}
		topePar := cfg.LoginMaxFallos
		if global >= cfg.LoginMaxFallosGlobal {
			topePar = max(topePar/2, 3)
			t.Anotar(map[string]any{"fallos_globales": global})
			if global == cfg.LoginMaxFallosGlobal || global%100 == 0 {
				slog.WarnContext(ctx, "identidad: muchos inicios de sesión fallidos en la instalación", "fallos_por_minuto", global, "tope", cfg.LoginMaxFallosGlobal)
			}
		}
		for _, l := range []struct {
			tipo, clave string
			tope        int32
		}{{"par", claveParLogin(ip, correo), topePar}, {"ip", claveIPLogin(ip), cfg.LoginMaxFallosIP}} {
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
