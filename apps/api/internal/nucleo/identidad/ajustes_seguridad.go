package identidad

import (
	"context"
	"net/http"
	"time"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
	identidadbd "github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad/bd"
)

// Ajustes de seguridad del acceso de la instalación (nucleo.ajustes_seguridad, una fila).
//
// «Exigir MFA a los administradores»: una persona con algún permiso de administración
// (nucleo.PermisosSensibles) o empresas.todas, sin TOTP activo, que entra con contraseña queda
// con la sesión limitada a configurar el MFA (403 `mfa_requerido` en lo demás, como la
// contraseña temporal; middleware.go). El autologin desde Argos ya rechaza a esos usuarios
// (`sso_requiere_mfa`) y los tokens no pasan por aquí. Encendido en una instalación nueva;
// apagado en las que ya existían al migrar (migración nucleo_seguridad_acceso).

// AjustesSeguridad son los ajustes de seguridad del acceso.
type AjustesSeguridad struct {
	MFAObligatorioAdmins bool       `json:"mfaObligatorioAdmins" doc:"true: los administradores que entran con contraseña sin MFA solo pueden configurarlo (403 mfa_requerido en lo demás)"`
	Version              int32      `json:"version" minimum:"1"`
	MFADisponible        bool       `json:"mfaDisponible" doc:"false: el servidor no tiene IRIS_CLAVE_CIFRADO; nadie puede configurar el MFA y no se exige aunque esté encendido"`
	AdminsSinMFA         int        `json:"adminsSinMfa" minimum:"0" doc:"Personas activas con permisos de administración (o empresas.todas) que entran con contraseña y no tienen MFA"`
	ActualizadoPor       *int64     `json:"actualizadoPor,omitempty" doc:"Quién lo cambió por última vez (ausente: valor de la instalación o la consola)"`
	ActualizadoEn        *time.Time `json:"actualizadoEn,omitempty" doc:"Cuándo se cambió por última vez (ausente si nunca)"`
}

// EntradaEditarAjustesSeguridad cambia los ajustes de seguridad.
type EntradaEditarAjustesSeguridad struct {
	Version              int32 `json:"version" minimum:"1" doc:"Versión leída; si cambió, 409"`
	MFAObligatorioAdmins bool  `json:"mfaObligatorioAdmins"`
}

func nuevoVerAjustesSeguridad(cfg Config) *auditoria.Caso[struct{}, AjustesSeguridad] {
	return auditoria.Nuevo(auditoria.Caso[struct{}, AjustesSeguridad]{
		Accion: "seguridad.ver", Permiso: nucleo.PermSeguridadVer, SinEmpresa: true,
		AuditarExito: soloLecturas[AjustesSeguridad],
		Logica: func(ctx context.Context, t *auditoria.Tx, _ struct{}) (AjustesSeguridad, error) {
			if err := exigirInstalacion(t, ctx); err != nil {
				return AjustesSeguridad{}, err
			}
			q := identidadbd.New(t)
			a, err := q.AjustesSeguridad(ctx)
			if err != nil {
				return AjustesSeguridad{}, err
			}
			return aAjustesSeguridad(ctx, q, cfg, a.MfaObligatorioAdmins, a.Version, a.ActualizadoPor, a.UpdatedAt)
		},
	})
}

func nuevoEditarAjustesSeguridad(cfg Config) *auditoria.Caso[EntradaEditarAjustesSeguridad, AjustesSeguridad] {
	return auditoria.Nuevo(auditoria.Caso[EntradaEditarAjustesSeguridad, AjustesSeguridad]{
		Accion: "seguridad.configurar", Permiso: nucleo.PermSeguridadConfigurar, SinEmpresa: true,
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaEditarAjustesSeguridad) (AjustesSeguridad, error) {
			if err := exigirInstalacion(t, ctx); err != nil {
				return AjustesSeguridad{}, err
			}
			q := identidadbd.New(t)
			t.FijarEntidad("ajustes_seguridad", "instalacion")
			antes, err := q.AjustesSeguridadParaActualizar(ctx)
			if err != nil {
				return AjustesSeguridad{}, err
			}
			if err := nucleo.ExigirVersion(in.Version, antes.Version, "ajustes_seguridad", "instalacion"); err != nil {
				return AjustesSeguridad{}, err
			}
			actor := t.Actor()
			// Quien lo enciende sin tener MFA se quedaría limitado en su próxima petición: primero el suyo.
			if in.MFAObligatorioAdmins && !antes.MfaObligatorioAdmins && actor.EsUsuario() {
				u, err := q.UsuarioPorID(ctx, actor.ID)
				if err != nil {
					return AjustesSeguridad{}, err
				}
				if !u.TotpActivo && u.Tipo == "persona" && esPrivilegiado(contexto.PermisosDe(ctx)) {
					return AjustesSeguridad{}, nucleo.ReglaNegocio("mfa_propio_requerido",
						"Activa tu verificación en dos pasos antes de exigirla a los administradores")
				}
			}
			var por *int64
			if actor.EsUsuario() {
				por = &actor.ID
			}
			d, err := q.GuardarAjustesSeguridad(ctx, identidadbd.GuardarAjustesSeguridadParams{MfaObligatorioAdmins: in.MFAObligatorioAdmins, ActualizadoPor: por})
			if err != nil {
				return AjustesSeguridad{}, err
			}
			campos := t.RegistrarCambios("ajustes_seguridad", "instalacion",
				map[string]any{"mfa_obligatorio_admins": antes.MfaObligatorioAdmins},
				map[string]any{"mfa_obligatorio_admins": d.MfaObligatorioAdmins})
			if err := t.Emitir("seguridad.ajustes_cambiados", map[string]any{
				"empresa_id": nil, "campos": campos, "mfa_obligatorio_admins": d.MfaObligatorioAdmins, "version": d.Version,
			}); err != nil {
				return AjustesSeguridad{}, err
			}
			return aAjustesSeguridad(ctx, q, cfg, d.MfaObligatorioAdmins, d.Version, d.ActualizadoPor, d.UpdatedAt)
		},
	})
}

// exigirInstalacion: los ajustes son de toda la instalación (todas las empresas): solo quien
// opera en todas sin límite (empresas.todas global) o la consola.
func exigirInstalacion(t *auditoria.Tx, ctx context.Context) error {
	if t.Actor().Tipo == contexto.ActorSistema || todasGlobal(ctx) {
		return nil
	}
	return nucleo.Prohibido("Los ajustes de seguridad son de toda la instalación: los ve y cambia quien opera en todas las empresas")
}

func aAjustesSeguridad(ctx context.Context, q *identidadbd.Queries, cfg Config, mfa bool, version int32, por *int64, en time.Time) (AjustesSeguridad, error) {
	sinMFA, err := adminsSinMFA(ctx, q)
	if err != nil {
		return AjustesSeguridad{}, err
	}
	a := AjustesSeguridad{MFAObligatorioAdmins: mfa, Version: version, MFADisponible: cfg.Cifrador != nil, AdminsSinMFA: sinMFA, ActualizadoPor: por}
	if version > 1 {
		a.ActualizadoEn = &en
	}
	return a, nil
}

// adminsSinMFA cuenta las personas activas que entran con contraseña, sin TOTP y con permisos de
// administración (esPrivilegiado).
func adminsSinMFA(ctx context.Context, q *identidadbd.Queries) (int, error) {
	ids, err := q.PersonasActivasSinMFA(ctx)
	if err != nil {
		return 0, err
	}
	n := 0
	for _, id := range ids {
		p, err := cargarPermisos(ctx, q, id, nil)
		if err != nil {
			return 0, err
		}
		if esPrivilegiado(p.SinPrefijo(prefijoPortalArgos)) {
			n++
		}
	}
	return n, nil
}

// mfaPorConfigurar dice si la sesión de este usuario está limitada a configurar el MFA: persona
// sin TOTP, con permisos de administración, sesión con contraseña (el autologin ya exige el MFA
// a los privilegiados) y el ajuste encendido.
func mfaPorConfigurar(ctx context.Context, q *identidadbd.Queries, u identidadbd.NucleoUsuario, permisos contexto.Permisos, origen string) (bool, error) {
	if u.TotpActivo || u.Tipo != "persona" || origen == contexto.OrigenSesionSSO || !esPrivilegiado(permisos) {
		return false, nil
	}
	a, err := q.AjustesSeguridad(ctx)
	if err != nil {
		return false, err
	}
	return a.MfaObligatorioAdmins, nil
}

// permitidaSinMFA: lo que puede hacer una sesión limitada a configurar el MFA: lo de la
// contraseña temporal (ver /yo, entrar, salir, cambiar la contraseña, la apariencia pública) más
// generar y activar el MFA propio.
func permitidaSinMFA(r *http.Request) bool {
	if r.Method == http.MethodPost && (r.URL.Path == RutaConfigurarMFA || r.URL.Path == RutaConfigurarMFA+"/activar") {
		return true
	}
	return permitidaConTemporal(r)
}

// mfaRequerido es la respuesta a lo que no puede hacer una sesión limitada a configurar el MFA.
func mfaRequerido() *nucleo.Problema {
	return nucleo.NuevoProblema(http.StatusForbidden, "mfa_requerido", "Verificación en dos pasos requerida",
		"Tu usuario tiene permisos de administración y esta instalación exige la verificación en dos pasos: configúrala (POST /api/v1/yo/mfa y /api/v1/yo/mfa/activar) antes de continuar")
}
