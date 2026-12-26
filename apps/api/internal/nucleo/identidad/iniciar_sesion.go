package identidad

import (
	"context"
	"strings"
	"time"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
	identidadbd "github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad/bd"
)

// EntradaIniciarSesion es la entrada de sesion.iniciar.
type EntradaIniciarSesion struct {
	Correo     string `json:"correo" format:"email" maxLength:"254"`
	Contrasena string `json:"contrasena" minLength:"1" maxLength:"200"`
	IP         string `json:"-"`
	UserAgent  string `json:"-"`
}

// SesionIniciada es el resultado de iniciar sesión o completar el MFA. El valor de la cookie
// nunca sale en el cuerpo.
type SesionIniciada struct {
	Token        string    `json:"-"`
	CSRFToken    string    `json:"csrfToken" doc:"Valor para la cabecera X-CSRF-Token (también va en la cookie iris_csrf)"`
	MFARequerido bool      `json:"mfaRequerido" doc:"true: falta POST /api/v1/sesion/mfa con el código TOTP"`
	ExpiraEn     time.Time `json:"expiraEn"`
	Usuario      *Usuario  `json:"usuario,omitempty" doc:"El usuario, cuando la sesión quedó completa"`
}

// nuevoIniciarSesion: login con correo y contraseña. Límites contra fuerza bruta
// (limites_acceso.go): bloqueo por la pareja (correo, IP) a los LoginMaxFallos fallos (o
// LoginMaxFallosCorreoCompartida si la IP no identifica a nadie), por IP a los LoginMaxFallosIP
// (con cualquier correo; solo IPs de cliente, y sin dejar fuera a quien ya entró desde ella) y un
// aviso global; ninguno es solo por correo, así que nadie deja fuera a otro desde una IP distinta. Con TOTP, la sesión queda pendiente del
// código; si el MFA del usuario está bloqueado por códigos inválidos, 429 sin abrirla.
func nuevoIniciarSesion(cfg Config) *auditoria.Caso[EntradaIniciarSesion, SesionIniciada] {
	return auditoria.Nuevo(auditoria.Caso[EntradaIniciarSesion, SesionIniciada]{
		Accion: "sesion.iniciar",
		Acceso: auditoria.Publico,
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaIniciarSesion) (SesionIniciada, error) {
			q := identidadbd.New(t)
			t.Anotar(map[string]any{"ip": in.IP, "user_agent": in.UserAgent})
			correo := strings.ToLower(strings.TrimSpace(in.Correo))
			atribuible := cfg.atribuible(in.IP)
			// Bloqueos por IP (solo si la IP identifica a un cliente) y por la pareja (correo, IP),
			// exista o no el correo (no revela cuáles existen). Con el bloqueo vigente no se verifica
			// la contraseña.
			type bloqueo struct{ clave, detalle string }
			bloqueos := []bloqueo{}
			if atribuible {
				bloqueos = append(bloqueos, bloqueo{claveIPLogin(in.IP), "Demasiados intentos fallidos desde tu red; espera antes de volver a intentar"})
			}
			bloqueos = append(bloqueos, bloqueo{claveParLogin(in.IP, correo), "Demasiados intentos fallidos con este correo; espera antes de volver a intentar"})
			// bloqueadoIP: la IP está bloqueada pero el correo entró bien desde ella hace poco (muchos
			// técnicos detrás del CGNAT de un operador móvil): pasa solo con la contraseña correcta.
			// Con una incorrecta responde el mismo 429 que cualquier intento desde la IP bloqueada,
			// así no se revela qué correos entraron desde ella.
			var bloqueadoIP *nucleo.Problema
			for i, b := range bloqueos {
				hasta, bloqueado, err := bloqueoVigente(ctx, q, b.clave)
				if err != nil {
					return SesionIniciada{}, err
				}
				if !bloqueado {
					continue
				}
				prob := nucleo.DemasiadosIntentos("demasiados_intentos", b.detalle, time.Until(hasta))
				if atribuible && i == 0 {
					conocido, err := q.ExitoLoginDesde(ctx, identidadbd.ExitoLoginDesdeParams{Correo: claveExitoIP(in.IP, correo), Desde: time.Now().Add(-VentanaExitoIP)})
					if err != nil {
						return SesionIniciada{}, err
					}
					if conocido {
						bloqueadoIP = prob
						continue
					}
				}
				// En el historial, con el usuario solo si existe (la respuesta es la misma).
				var id *int64
				if u, err := q.UsuarioPorCorreo(ctx, correo); err == nil {
					id = &u.ID
				}
				accesoFallido(t, cfg, id, AccesoBloqueado, origenPassword)
				return SesionIniciada{}, prob
			}
			// fallo: credenciales inválidas, o el 429 de la IP bloqueada si el correo pasaba por conocido.
			fallo := func() error {
				if bloqueadoIP != nil {
					return bloqueadoIP
				}
				return nucleo.CredencialesInvalidas()
			}
			u, err := q.UsuarioPorCorreo(ctx, correo)
			if err != nil || !u.Activo || u.ContrasenaHash == nil {
				_, _ = VerificarContrasena(in.Contrasena, hashFicticio) // mismo tiempo de respuesta
				switch {
				case err != nil:
					accesoFallido(t, cfg, nil, AccesoContrasenaErronea, origenPassword)
				case !u.Activo:
					accesoFallido(t, cfg, &u.ID, AccesoInactivo, origenPassword)
				default:
					accesoFallido(t, cfg, &u.ID, AccesoContrasenaErronea, origenPassword)
				}
				if err == nil {
					t.FijarEntidad("usuario", u.ID)
				}
				contarFalloLogin(t, cfg, correo, in.IP)
				return SesionIniciada{}, fallo()
			}
			t.FijarEntidad("usuario", u.ID)
			ok, err := VerificarContrasena(in.Contrasena, *u.ContrasenaHash)
			if err != nil {
				return SesionIniciada{}, err
			}
			if !ok {
				accesoFallido(t, cfg, &u.ID, AccesoContrasenaErronea, origenPassword)
				contarFalloLogin(t, cfg, correo, in.IP)
				return SesionIniciada{}, fallo()
			}
			if u.TotpActivo {
				if hasta, bloqueado, err := bloqueoVigente(ctx, q, claveMFAUsuario(u.ID)); err != nil {
					return SesionIniciada{}, err
				} else if bloqueado {
					accesoFallido(t, cfg, &u.ID, AccesoBloqueado, origenPassword)
					return SesionIniciada{}, mfaBloqueadoUsuario(time.Until(hasta))
				}
			}
			// Solo la pareja se limpia: el contador de la IP y el del MFA siguen. El éxito desde una
			// IP de cliente queda anotado para pasar un bloqueo de esa IP.
			if err := q.LimpiarIntentosLogin(ctx, claveParLogin(in.IP, correo)); err != nil {
				return SesionIniciada{}, err
			}
			if atribuible {
				if err := q.MarcarExitoLogin(ctx, claveExitoIP(in.IP, correo)); err != nil {
					return SesionIniciada{}, err
				}
			}
			// La salud del sistema avisa si varios usuarios distintos entran con una IP que no
			// identifica a nadie (el gateway de Docker): solo con la contraseña correcta, así un
			// contenedor o un intento suelto desde la red del compose no lo dispara.
			cfg.ips.notar(atribuible, u.ID, time.Now())
			t.IdentificarActor(contexto.Actor{Tipo: contexto.ActorUsuario, ID: u.ID, Nombre: u.Nombre})
			return abrirSesion(ctx, q, cfg, u, u.TotpActivo, in.IP, in.UserAgent, origenPassword)
		},
	})
}

// Origen de una sesión (nucleo.sesiones.origen).
const origenPassword = "password"

// abrirSesion crea la fila de sesión y devuelve los valores de las cookies. Una sesión sso dura
// a lo más DuracionSesionSSO.
func abrirSesion(ctx context.Context, q *identidadbd.Queries, cfg Config, u identidadbd.NucleoUsuario, mfaPendiente bool, ip, agente, origen string) (SesionIniciada, error) {
	token, err := NuevoSecreto()
	if err != nil {
		return SesionIniciada{}, err
	}
	csrf, err := NuevoSecreto()
	if err != nil {
		return SesionIniciada{}, err
	}
	duracion := cfg.DuracionSesion
	if origen == contexto.OrigenSesionSSO && cfg.DuracionSesionSSO < duracion {
		duracion = cfg.DuracionSesionSSO
	}
	if mfaPendiente {
		duracion = 10 * time.Minute // tiempo para escribir el código
	}
	cliente := ClienteHTTPDe(ctx)
	var app *string
	if cliente.App != "" {
		app = &cliente.App
	}
	s, err := q.CrearSesion(ctx, identidadbd.CrearSesionParams{
		UsuarioID: u.ID, TokenHash: Hash256(token), CsrfHash: Hash256(csrf), MfaPendiente: mfaPendiente,
		Ip: recortar(ip, 64), UserAgent: recortar(agente, 400), ExpiraEn: time.Now().Add(duracion), Origen: origen,
		Canal: canalDeAcceso(cliente, origen), App: app,
	})
	if err != nil {
		return SesionIniciada{}, err
	}
	if !mfaPendiente {
		// El acceso queda en el historial cuando la sesión está completa (con MFA, al verificar).
		if err := registrarAcceso(ctx, q, &u.ID, AccesoExito, origen, &s.ID); err != nil {
			return SesionIniciada{}, err
		}
	}
	salida := SesionIniciada{Token: token, CSRFToken: csrf, MFARequerido: mfaPendiente, ExpiraEn: s.ExpiraEn}
	if !mfaPendiente {
		roles, err := rolesDe(ctx, q, u.ID)
		if err != nil {
			return SesionIniciada{}, err
		}
		empresas, err := empresasDe(ctx, q, u.ID)
		if err != nil {
			return SesionIniciada{}, err
		}
		usuario := aUsuario(u, roles[u.ID], empresas[u.ID])
		salida.Usuario = &usuario
	}
	return salida, nil
}

func recortar(s string, n int) string {
	if len(s) > n {
		return s[:n]
	}
	return s
}
