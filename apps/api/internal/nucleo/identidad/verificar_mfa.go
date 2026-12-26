package identidad

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
	identidadbd "github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad/bd"
)

// EntradaVerificarMFA es la entrada de sesion.verificar_mfa.
type EntradaVerificarMFA struct {
	Codigo    string `json:"codigo" pattern:"^[0-9]{6}$" auditoria:"sensible" doc:"Código TOTP de 6 dígitos"`
	IP        string `json:"-"`
	UserAgent string `json:"-"`
}

// nuevoVerificarMFA completa un inicio de sesión que quedó pendiente de TOTP. Se cambia la
// sesión pendiente por una nueva (otro valor de cookie y de CSRF).
//
// Contra la fuerza bruta (auditoría de identidad, A1), todo en la transacción del caso:
//
//  1. Se toma la fila del usuario (FOR UPDATE): los códigos del mismo usuario, de cualquier sesión,
//     se evalúan de uno en uno.
//  2. Con el MFA del usuario bloqueado, 429 sin evaluar (y la sesión pendiente se cierra).
//  3. Se suma el intento a la sesión ANTES de validar (SumarIntentoMFASesion, con tope
//     MFAMaxFallos): sin fila, 401 mfa_bloqueado sin evaluar. Así ni 60 peticiones en paralelo
//     evalúan más de MFAMaxFallos códigos por sesión.
//  4. Se suma también al contador del usuario (`mfa:<id>`, ventana de MFAVentanaUsuario = 24 h:
//     espaciar los códigos no lo reinicia), que un login correcto no borra: al
//     llegar a MFAMaxFallosUsuario con un código inválido, el usuario queda bloqueado cada vez más
//     tiempo y se emite usuario.mfa_bloqueado.
//
// Un código inválido responde con auditoria.FallarConfirmando: los contadores, la revocación y el
// evento quedan en el mismo COMMIT que la fila de error. Un código correcto borra el contador del
// usuario.
func nuevoVerificarMFA(cfg Config) *auditoria.Caso[EntradaVerificarMFA, SesionIniciada] {
	return auditoria.Nuevo(auditoria.Caso[EntradaVerificarMFA, SesionIniciada]{
		Accion: "sesion.verificar_mfa",
		Acceso: auditoria.Publico,
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaVerificarMFA) (SesionIniciada, error) {
			s := contexto.SesionDe(ctx)
			if s.ID == 0 || !s.MFAPendiente {
				return SesionIniciada{}, nucleo.NoAutenticado("No hay un inicio de sesión pendiente de MFA")
			}
			q := identidadbd.New(t)
			t.FijarEntidad("usuario", s.UsuarioID)
			origen := s.Origen
			if origen == "" {
				origen = origenPassword
			}
			u, err := q.UsuarioPorIDParaActualizar(ctx, s.UsuarioID)
			if err != nil {
				return SesionIniciada{}, err
			}
			claveUsuario := claveMFAUsuario(u.ID)
			if hasta, bloqueado, err := bloqueoVigente(ctx, q, claveUsuario); err != nil {
				return SesionIniciada{}, err
			} else if bloqueado {
				if _, err := q.RevocarSesion(ctx, s.ID); err != nil {
					return SesionIniciada{}, err
				}
				accesoFallido(t, cfg, &u.ID, AccesoBloqueado, origen)
				return SesionIniciada{}, auditoria.FallarConfirmando(mfaBloqueadoUsuario(time.Until(hasta)))
			}
			intento, err := q.SumarIntentoMFASesion(ctx, identidadbd.SumarIntentoMFASesionParams{ID: s.ID, Max: cfg.MFAMaxFallos})
			if errors.Is(err, pgx.ErrNoRows) {
				// La sesión ya agotó sus intentos (o la revocó otra petición): no se evalúa.
				if _, err := q.RevocarSesion(ctx, s.ID); err != nil {
					return SesionIniciada{}, err
				}
				return SesionIniciada{}, auditoria.FallarConfirmando(mfaBloqueadoSesion())
			}
			if err != nil {
				return SesionIniciada{}, err
			}
			ahora := time.Now()
			fallosUsuario, err := q.RegistrarFalloLogin(ctx, identidadbd.RegistrarFalloLoginParams{Correo: claveUsuario, Desde: ahora.Add(-cfg.MFAVentanaUsuario)})
			if err != nil {
				return SesionIniciada{}, err
			}
			secreto, err := secretoTOTP(cfg, u)
			if err != nil {
				return SesionIniciada{}, err
			}
			paso, ok := validarTOTP(secreto, in.Codigo, ahora)
			if ok {
				// Un código ya usado cuenta como fallo.
				n, err := q.RegistrarPasoTOTP(ctx, identidadbd.RegistrarPasoTOTPParams{ID: u.ID, Paso: paso})
				if err != nil {
					return SesionIniciada{}, err
				}
				ok = n > 0
			}
			if !ok {
				accesoFallido(t, cfg, &u.ID, AccesoMFAFallido, origen)
				t.Anotar(map[string]any{"intento_sesion": intento, "fallos_usuario": fallosUsuario})
				if fallosUsuario >= cfg.MFAMaxFallosUsuario {
					return SesionIniciada{}, auditoria.FallarConfirmando(bloquearMFAUsuario(ctx, t, q, cfg, u.ID, s.ID, fallosUsuario, origen))
				}
				if intento >= cfg.MFAMaxFallos {
					if _, err := q.RevocarSesion(ctx, s.ID); err != nil {
						return SesionIniciada{}, err
					}
					t.Anotar(map[string]any{"sesion_revocada": s.ID})
					slog.WarnContext(ctx, "identidad: sesión pendiente de MFA revocada por fallos", "sesion_id", s.ID, "fallos", intento)
					return SesionIniciada{}, auditoria.FallarConfirmando(mfaBloqueadoSesion())
				}
				return SesionIniciada{}, auditoria.FallarConfirmando(codigoInvalido())
			}
			if err := q.LimpiarIntentosLogin(ctx, claveUsuario); err != nil {
				return SesionIniciada{}, err
			}
			if n, err := q.CompletarMFASesion(ctx, s.ID); err != nil {
				return SesionIniciada{}, err
			} else if n == 0 {
				return SesionIniciada{}, nucleo.NoAutenticado("La sesión pendiente ya no es válida")
			}
			if _, err := q.RevocarSesion(ctx, s.ID); err != nil {
				return SesionIniciada{}, err
			}
			t.IdentificarActor(contexto.Actor{Tipo: contexto.ActorUsuario, ID: u.ID, Nombre: u.Nombre})
			// La sesión completa conserva el origen de la pendiente (password o sso).
			return abrirSesion(ctx, q, cfg, u, false, in.IP, in.UserAgent, origen)
		},
	})
}

// bloquearMFAUsuario bloquea el MFA del usuario (BloquearLoginCreciente: LoginBloqueo × 2^episodio,
// hasta MFABloqueoTope), cierra la sesión pendiente, deja el bloqueo en la auditoría y emite
// usuario.mfa_bloqueado. Devuelve el error que ve el cliente (429).
func bloquearMFAUsuario(ctx context.Context, t *auditoria.Tx, q *identidadbd.Queries, cfg Config, usuarioID, sesionID int64, fallos int32, origen string) error {
	b, err := q.BloquearLoginCreciente(ctx, identidadbd.BloquearLoginCrecienteParams{
		Correo: claveMFAUsuario(usuarioID), BaseSeg: int64(cfg.LoginBloqueo / time.Second), TopeSeg: int64(cfg.MFABloqueoTope / time.Second),
	})
	if err != nil {
		return err
	}
	if _, err := q.RevocarSesion(ctx, sesionID); err != nil {
		return err
	}
	t.Anotar(map[string]any{"mfa_bloqueado_hasta": b.Hasta.UTC(), "episodio": b.Bloqueos, "sesion_revocada": sesionID})
	slog.WarnContext(ctx, "identidad: MFA del usuario bloqueado por códigos inválidos", "usuario", usuarioID, "fallos", fallos, "episodio", b.Bloqueos, "hasta", b.Hasta)
	if err := t.Emitir("usuario.mfa_bloqueado", map[string]any{
		"usuario_id": usuarioID, "fallos": fallos, "episodio": b.Bloqueos, "hasta": b.Hasta.UTC(), "origen": origen,
	}); err != nil {
		return err
	}
	return mfaBloqueadoUsuario(time.Until(b.Hasta))
}

// mfaBloqueadoSesion: la sesión pendiente agotó sus intentos; hay que volver a iniciar sesión.
func mfaBloqueadoSesion() *nucleo.Problema {
	return nucleo.NuevoProblema(http.StatusUnauthorized, "mfa_bloqueado", "Demasiados códigos inválidos",
		"La sesión pendiente se cerró tras varios códigos inválidos; vuelve a iniciar sesión")
}

// mfaBloqueadoUsuario: el MFA del usuario está bloqueado por códigos inválidos (de cualquier
// sesión). Con el mismo código que los demás bloqueos, así el panel muestra la cuenta atrás.
func mfaBloqueadoUsuario(espera time.Duration) *nucleo.Problema {
	return nucleo.DemasiadosIntentos("demasiados_intentos",
		"Demasiados códigos de verificación inválidos en tu cuenta; espera antes de volver a intentar", espera)
}
