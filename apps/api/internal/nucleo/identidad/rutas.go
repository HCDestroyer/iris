package identidad

import (
	"context"
	"net/http"
	"time"

	"github.com/danielgtaylor/huma/v2"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
)

// Handlers delgados: leen la petición, llaman al caso de uso y arman la respuesta. Ni una
// regla de negocio aquí.

const etiqueta = "identidad"

// Seguridad de las operaciones que exigen credenciales: cookie de sesión o Bearer.
var seguridad = []map[string][]string{{"sesion": {}}, {"bearer": {}}}

func operacion(id, metodo, ruta, resumen string, permiso nucleo.Permiso, status int, errores ...int) huma.Operation {
	op := huma.Operation{
		OperationID:   id,
		Method:        metodo,
		Path:          ruta,
		Summary:       resumen,
		Tags:          []string{etiqueta},
		DefaultStatus: status,
		Errors:        append([]int{http.StatusUnauthorized, http.StatusUnprocessableEntity}, errores...),
		Security:      seguridad,
	}
	if permiso != "" {
		op.Extensions = map[string]any{"x-permiso": string(permiso)}
		op.Errors = append(op.Errors, http.StatusForbidden)
		op.Description = "Permiso: `" + string(permiso) + "`."
	}
	return op
}

// Entradas y salidas HTTP.

// cliente es la IP y el navegador de quien abre una sesión. Va embebido (sin exportar) en las
// entradas del login, el MFA y el canje del portal. Huma no lee las etiquetas header:"…" de un
// struct embebido no exportado (el User-Agent llegaba siempre vacío), pero sí llama a su
// Resolve: los dos se leen ahí. No es un parámetro del OpenAPI: el navegador lo manda solo.
type cliente struct {
	userAgent string
	ip        string
}

// Resolve toma la IP remota y el User-Agent (huma.Resolver).
func (c *cliente) Resolve(ctx huma.Context) []error {
	// RemoteAddr ya viene corregido por el servidor con los proxies confiables.
	c.ip = nucleo.HostDe(ctx.RemoteAddr())
	c.userAgent = ctx.Header("User-Agent")
	return nil
}

type entradaLogin struct {
	cliente
	Body EntradaIniciarSesion
}

type entradaMFA struct {
	cliente
	Body EntradaVerificarMFA
}

type salidaSesion struct {
	SetCookie []http.Cookie `header:"Set-Cookie"`
	Body      SesionIniciada
}

type salidaCookies struct {
	SetCookie []http.Cookie `header:"Set-Cookie"`
}

type cuerpo[T any] struct {
	Body T
}

type conClave[T any] struct {
	nucleo.ConIdempotencia
	Body T
}

type conID[T any] struct {
	nucleo.ConIdempotencia
	ID   int64 `path:"id" minimum:"1"`
	Body T
}

type vacio struct{}

type soloID struct {
	nucleo.ConIdempotencia
	ID int64 `path:"id" minimum:"1"`
}

type soloClave struct {
	nucleo.ConIdempotencia
}

// Registrar publica las rutas de identidad en la API.
func (m *Modulo) Registrar(api huma.API) {
	// Sesión ----------------------------------------------------------------------------
	login := operacion("iniciarSesion", http.MethodPost, "/api/v1/sesion", "Iniciar sesión", "", http.StatusOK, http.StatusTooManyRequests)
	login.Security = nil
	login.Description = "Valida correo y contraseña y abre la sesión: cookie `iris_sesion` (HttpOnly, SameSite=Lax) y `iris_csrf` (para la cabecera `X-CSRF-Token`). Con MFA activo la sesión queda pendiente hasta `POST /api/v1/sesion/mfa`. Límites contra fuerza bruta (429 `demasiados_intentos` con `Retry-After`, aun con la contraseña correcta): tras 10 fallos en 15 min con un correo (exista o no) **desde una misma IP**, esa pareja queda bloqueada 15 min, sin afectar a quien entra con ese correo desde otra IP; tras 100 fallos en 15 min desde una IP de cliente (IPv4 exacta, IPv6 por /64) con cualquier correo, esa IP queda bloqueada 15 min (`IRIS_LOGIN_MAX_FALLOS_IP`), menos para un correo que entró bien desde ella en los últimos 7 días, y solo con la contraseña correcta (con una incorrecta, el mismo 429 de la IP). Una IP que no identifica a nadie (`IRIS_RED_COMPOSE` y los proxies confiables, p. ej. el gateway de Docker) no cuenta para el límite por IP y su pareja se bloquea a los 50 fallos (`IRIS_LOGIN_MAX_FALLOS_CORREO_COMPARTIDA`). Con más de 300 fallos por minuto en toda la instalación, el límite por pareja baja a la mitad. Entrar bien reinicia la pareja (no la IP). Con el MFA del usuario bloqueado por códigos inválidos, 429 tras la contraseña correcta. La IP es la del cliente según `IRIS_PROXIES_CONFIABLES`."
	huma.Register(api, login, func(ctx context.Context, in *entradaLogin) (*salidaSesion, error) {
		e := in.Body
		e.IP, e.UserAgent = in.ip, in.userAgent
		s, err := m.IniciarSesion.Ejecutar(ctx, e)
		if err != nil {
			return nil, err
		}
		return &salidaSesion{SetCookie: m.cookiesSesion(s), Body: s}, nil
	})

	mfa := operacion("verificarMFA", http.MethodPost, "/api/v1/sesion/mfa", "Completar el inicio de sesión con el código TOTP", "", http.StatusOK)
	mfa.Description = "Con la sesión pendiente de MFA (cookie) y `X-CSRF-Token`. Cambia la sesión por una nueva. Cada código cuenta antes de evaluarse: una sesión pendiente evalúa a lo más 5, aunque lleguen en paralelo; al 5.º inválido (o ya usado) se revoca y los siguientes responden 401 `mfa_bloqueado` sin evaluarse (hay que volver a iniciar sesión). Además, tras 10 códigos inválidos del usuario en 24 h (de cualquier sesión; espaciarlos no reinicia la cuenta, ni entrar con la contraseña: solo un código correcto o «Reiniciar MFA»), su MFA, su login y su autologin quedan bloqueados 15 min, el doble en cada bloqueo siguiente y hasta 24 h: 429 `demasiados_intentos` con `Retry-After`, y emite `usuario.mfa_bloqueado`."
	huma.Register(api, mfa, func(ctx context.Context, in *entradaMFA) (*salidaSesion, error) {
		e := in.Body
		e.IP, e.UserAgent = in.ip, in.userAgent
		s, err := m.VerificarMFA.Ejecutar(ctx, e)
		if err != nil {
			return nil, err
		}
		return &salidaSesion{SetCookie: m.cookiesSesion(s), Body: s}, nil
	})

	reaut := operacion("reautenticar", http.MethodPost, "/api/v1/sesion/reautenticar", "Confirmar la contraseña dentro de la sesión", "", http.StatusOK, http.StatusForbidden, http.StatusTooManyRequests)
	reaut.Security = []map[string][]string{{"sesion": {}}}
	reaut.Description = "Con la sesión del panel y `X-CSRF-Token`. Una sesión abierta por el autologin desde Argos (origen `sso`) debe confirmar la contraseña antes de las acciones sensibles (las de los permisos de administración de `nucleo.PermisosSensibles`, el MFA propio y los vínculos de autologin), que si no responden 403 `reautenticacion_requerida`; vale 15 min. Cuenta los fallos y bloquea como el login (401 `credenciales_invalidas`, 429 `demasiados_intentos`); desde una sesión sso con un contador propio, que no bloquea el login con contraseña."
	huma.Register(api, reaut, func(ctx context.Context, in *conClave[EntradaReautenticar]) (*cuerpo[Reautenticado], error) {
		return responder(m.Reautenticar.Ejecutar(ctx, in.Body))
	})

	huma.Register(api, operacion("cerrarSesion", http.MethodDelete, "/api/v1/sesion", "Cerrar la sesión", "", http.StatusNoContent),
		func(ctx context.Context, _ *vacio) (*salidaCookies, error) {
			if _, err := m.CerrarSesion.Ejecutar(ctx, struct{}{}); err != nil {
				return nil, err
			}
			return &salidaCookies{SetCookie: m.cookiesBorradas()}, nil
		})

	yo := operacion("obtenerYo", http.MethodGet, "/api/v1/yo", "Usuario autenticado, permisos, alcance y empresas", "", http.StatusOK)
	yo.Description = "Incluye `empresas` (para el selector), `empresaActiva` y `modoEmpresa`. La empresa activa se elige con la cabecera `X-Iris-Empresa: <id>` en cada petición; con una sola empresa disponible es esa por defecto."
	huma.Register(api, yo,
		func(ctx context.Context, _ *vacio) (*cuerpo[Yo], error) {
			return responder(m.ObtenerYo.Ejecutar(ctx, struct{}{}))
		})

	configMFA := operacion("configurarMFA", http.MethodPost, RutaConfigurarMFA, "Generar el secreto TOTP del usuario", "", http.StatusOK, http.StatusConflict)
	configMFA.Description = descNoRepetible
	huma.Register(api, configMFA,
		func(ctx context.Context, _ *soloClave) (*cuerpo[MFAConfigurado], error) {
			v, err := m.ConfigurarMFA.Ejecutar(ctx, struct{}{})
			return responderSecreto(ctx, v, err)
		})

	huma.Register(api, operacion("activarMFA", http.MethodPost, RutaConfigurarMFA+"/activar", "Activar el MFA con un código válido", "", http.StatusOK),
		func(ctx context.Context, in *conClave[EntradaActivarMFA]) (*cuerpo[Usuario], error) {
			return responder(m.ActivarMFA.Ejecutar(ctx, in.Body))
		})

	cambiar := operacion("cambiarContrasenaPropia", http.MethodPost, RutaCambiarContrasena, "Cambiar la contraseña propia", "", http.StatusOK, http.StatusTooManyRequests)
	cambiar.Description = "Solo con sesión del panel. Exige la contraseña actual; la nueva debe tener 12 caracteres o más y ser distinta. Como el restablecimiento por un administrador: cierra las demás sesiones del usuario (la actual sigue), revoca sus tokens `iris_pat_` (`token.revocado`, motivo `contrasena_cambiada`) menos los que usa un conector activo (`tokensConservados`) y borra sus vínculos de autologin desde Argos (`usuario.sso_desvinculado`, motivo `contrasena_cambiada`). Emite `usuario.contrasena_cambiada` con los contadores, que también vienen en la respuesta. Límite como el login: tras 10 contraseñas actuales incorrectas seguidas (15 min) responde 429 `demasiados_intentos` con `Retry-After`, cierra la sesión y bloquea el cambio 15 min. Con una contraseña temporal (`cambioContrasenaRequerido`), es lo único que la sesión puede hacer además de `GET /yo` y cerrar sesión: el resto responde 403 `cambio_contrasena_requerido`."
	huma.Register(api, cambiar,
		func(ctx context.Context, in *conClave[EntradaCambiarContrasena]) (*cuerpo[ContrasenaCambiada], error) {
			return responder(m.CambiarContrasena.Ejecutar(ctx, in.Body))
		})

	// Ajustes de seguridad del acceso ---------------------------------------------------
	verSeg := operacion("verAjustesSeguridad", http.MethodGet, "/api/v1/seguridad/ajustes", "Ver los ajustes de seguridad del acceso", nucleo.PermSeguridadVer, http.StatusOK)
	verSeg.Description += " Si se exige MFA a los administradores (personas con algún permiso de administración o `empresas.todas` que entran con contraseña) y cuántos no lo tienen (`adminsSinMfa`). Es de toda la instalación: exige además `empresas.todas` sin límite (403). Encendido en una instalación nueva; apagado en las que ya existían al llegar esta versión."
	huma.Register(api, verSeg, func(ctx context.Context, _ *struct{}) (*cuerpo[AjustesSeguridad], error) {
		return responder(m.VerAjustesSeguridad.Ejecutar(ctx, struct{}{}))
	})
	editarSeg := operacion("editarAjustesSeguridad", http.MethodPost, "/api/v1/seguridad/ajustes/editar", "Cambiar los ajustes de seguridad del acceso", nucleo.PermSeguridadConfigurar, http.StatusOK, http.StatusConflict)
	editarSeg.Description += " Con `mfaObligatorioAdmins: true`, un administrador sin MFA que entra con contraseña queda con la sesión limitada a configurarlo: lo demás responde 403 `mfa_requerido` (`GET /yo` lo dice con `mfaPorConfigurar`). Los tokens no cambian y el autologin ya exigía el MFA a los administradores. Exige además `empresas.todas` sin límite (403). Encenderlo sin tener tu propio MFA responde 422 `mfa_propio_requerido`. Versión distinta, 409. Emite `seguridad.ajustes_cambiados`."
	huma.Register(api, editarSeg, func(ctx context.Context, in *conClave[EntradaEditarAjustesSeguridad]) (*cuerpo[AjustesSeguridad], error) {
		return responder(m.EditarAjustesSeguridad.Ejecutar(ctx, in.Body))
	})

	// Usuarios --------------------------------------------------------------------------
	listarUsuarios := operacion("listarUsuarios", http.MethodGet, "/api/v1/usuarios", "Listar usuarios", nucleo.PermUsuariosVer, http.StatusOK)
	listarUsuarios.Description += " " + descPorEmpresa
	huma.Register(api, listarUsuarios,
		func(ctx context.Context, in *EntradaListarUsuarios) (*cuerpo[nucleo.Pagina[Usuario]], error) {
			return responder(m.ListarUsuarios.Ejecutar(ctx, *in))
		})

	verUsuario := operacion("verUsuario", http.MethodGet, "/api/v1/usuarios/{id}", "Ver un usuario", nucleo.PermUsuariosVer, http.StatusOK, http.StatusNotFound)
	verUsuario.Description += " Mismo alcance que la lista: " + descPorEmpresa + " Fuera de eso, 404 como un id inexistente."
	huma.Register(api, verUsuario,
		func(ctx context.Context, in *EntradaVerUsuario) (*cuerpo[Usuario], error) {
			return responder(m.VerUsuario.Ejecutar(ctx, *in))
		})

	crearUsuario := operacion("crearUsuario", http.MethodPost, "/api/v1/usuarios", "Crear un usuario", nucleo.PermUsuariosCrear, http.StatusCreated, http.StatusConflict)
	crearUsuario.Description += " Una persona queda con su contraseña como temporal (`cambioContrasenaRequerido`): al entrar debe cambiarla (`POST /api/v1/yo/contrasena`) antes de cualquier otra cosa. Un usuario de tipo `integracion` exige `empresas.todas` e `integraciones.conectar` sin límite de alcance (403 `integracion_no_permitida`) y solo admite su rol de contrato (`integracion_argos`, `integracion_horus`; si no, 422). 409 `correo_en_uso`."
	huma.Register(api, crearUsuario,
		func(ctx context.Context, in *conClave[EntradaCrearUsuario]) (*cuerpo[Usuario], error) {
			return responder(m.CrearUsuario.Ejecutar(ctx, in.Body))
		})

	editarUsuario := operacion("editarUsuario", http.MethodPost, "/api/v1/usuarios/{id}/editar", "Editar un usuario", nucleo.PermUsuariosEditar, http.StatusOK, http.StatusNotFound, http.StatusConflict)
	editarUsuario.Description += " Una contraseña puesta a otro usuario queda temporal (`cambioContrasenaRequerido`) y cierra sus sesiones; cambiarle el correo también cierra sus sesiones y borra sus vínculos de autologin. Cambiar el nombre, el correo o la contraseña de otro exige superarlo (403). Cambiar el correo propio exige re-autenticarse (403 `reautenticacion_requerida`). " + descAdminPorEmpresa + " Un usuario fuera de tu alcance de empresas responde 404, como si no existiera (no se revela su versión)."
	huma.Register(api, editarUsuario,
		func(ctx context.Context, in *conID[EntradaEditarUsuario]) (*cuerpo[Usuario], error) {
			e := in.Body
			e.ID = in.ID
			return responder(m.EditarUsuario.Ejecutar(ctx, e))
		})

	desactivarUsuario := operacion("desactivarUsuario", http.MethodPost, "/api/v1/usuarios/{id}/desactivar", "Desactivar un usuario", nucleo.PermUsuariosDesactivar, http.StatusOK, http.StatusNotFound, http.StatusConflict)
	desactivarUsuario.Description += " " + descAdminPorEmpresa + " Un usuario fuera de tu alcance de empresas responde 404, como si no existiera (no se revela su versión)."
	huma.Register(api, desactivarUsuario,
		func(ctx context.Context, in *conID[EntradaDesactivarUsuario]) (*cuerpo[Usuario], error) {
			e := in.Body
			e.ID = in.ID
			return responder(m.DesactivarUsuario.Ejecutar(ctx, e))
		})

	reiniciarMFA := operacion("reiniciarMFAUsuario", http.MethodPost, "/api/v1/usuarios/{id}/reiniciar-mfa", "Reiniciar el MFA de otro usuario", nucleo.PermUsuariosReiniciarMFA, http.StatusOK, http.StatusNotFound, http.StatusConflict)
	reiniciarMFA.Description += " Borra su secreto TOTP (activo o a medio configurar) y libera un bloqueo de su MFA por códigos inválidos, reemplaza su contraseña por `contrasenaTemporal` (que el admin le entrega fuera de banda), cierra sus sesiones y, salvo `revocarTokens: false`, revoca sus tokens (`token.revocado` por cada uno) menos los que usa un conector activo (`tokensConservados`: revocarlos cortaría la integración; se cambian desde Integraciones). Al entrar con la temporal, el usuario debe cambiarla (`POST /api/v1/yo/contrasena`) antes de cualquier otra cosa, y luego configura el MFA. Un usuario fuera de tu alcance de empresas responde 404, como si no existiera. No sirve para el propio usuario (422 `reinicio_mfa_propio`); sin MFA, 422 `mfa_no_configurado`. Responde el `Usuario` actualizado con `sesionesCerradas` y `tokensRevocados` (los mismos números del evento). Emite `usuario.mfa_reiniciado`. " + descAdminPorEmpresa
	huma.Register(api, reiniciarMFA,
		func(ctx context.Context, in *conID[EntradaReiniciarMFA]) (*cuerpo[MFAReiniciado], error) {
			e := in.Body
			e.ID = in.ID
			return responder(m.ReiniciarMFA.Ejecutar(ctx, e))
		})

	restablecer := operacion("restablecerContrasenaUsuario", http.MethodPost, "/api/v1/usuarios/{id}/restablecer-contrasena", "Restablecer la contraseña de otro usuario", nucleo.PermUsuariosRestablecerContrasena, http.StatusOK, http.StatusNotFound, http.StatusConflict)
	restablecer.Description += " Reemplaza su contraseña por `contrasenaTemporal` (mínimo 12 caracteres, distinta de la actual), que el admin le entrega fuera de banda, cierra todas sus sesiones y borra sus vínculos de autologin desde Argos (`usuario.sso_desvinculado`, motivo `contrasena_reiniciada`). Al entrar con la temporal, el usuario debe cambiarla (`POST /api/v1/yo/contrasena`) antes de cualquier otra cosa. No toca el MFA; con `revocarTokens: true` revoca también sus tokens (`token.revocado` por cada uno) menos los que usa un conector activo (`tokensConservados`). Un usuario fuera de tu alcance de empresas responde 404, como si no existiera. No sirve para la propia contraseña (422 `restablecer_propia`: se cambia con `POST /api/v1/yo/contrasena`), para usuarios de tipo integración (422 `usuario_integracion`) ni desactivados (422 `usuario_inactivo`). Emite `usuario.contrasena_restablecida`. " + descAdminPorEmpresa
	huma.Register(api, restablecer,
		func(ctx context.Context, in *conID[EntradaRestablecerContrasena]) (*cuerpo[ContrasenaRestablecida], error) {
			e := in.Body
			e.ID = in.ID
			return responder(m.RestablecerContrasena.Ejecutar(ctx, e))
		})

	// Empresas y membresía --------------------------------------------------------------
	huma.Register(api, operacion("listarEmpresas", http.MethodGet, "/api/v1/empresas", "Listar las empresas registradas", nucleo.PermEmpresasVer, http.StatusOK),
		func(ctx context.Context, in *nucleo.ParamsPagina) (*cuerpo[nucleo.Pagina[Empresa]], error) {
			return responder(m.ListarEmpresas.Ejecutar(ctx, *in))
		})

	crearEmpresa := operacion("crearEmpresa", http.MethodPost, "/api/v1/empresas", "Registrar una empresa de Argos", nucleo.PermEmpresasCrear, http.StatusCreated, http.StatusConflict)
	crearEmpresa.Description += " Para cuando el conector no la trajo (el canje con Argos registra las empresas que cubre su token). 409 si el id ya existe."
	huma.Register(api, crearEmpresa, func(ctx context.Context, in *conClave[EntradaCrearEmpresa]) (*cuerpo[Empresa], error) {
		return responder(m.CrearEmpresa.Ejecutar(ctx, in.Body))
	})

	huma.Register(api, operacion("editarEmpresa", http.MethodPost, "/api/v1/empresas/{id}/editar", "Editar nombre y NIT de una empresa", nucleo.PermEmpresasEditar, http.StatusOK, http.StatusNotFound, http.StatusConflict),
		func(ctx context.Context, in *conID[EntradaEditarEmpresa]) (*cuerpo[Empresa], error) {
			e := in.Body
			e.ID = in.ID
			return responder(m.EditarEmpresa.Ejecutar(ctx, e))
		})

	asignar := operacion("asignarEmpresaUsuario", http.MethodPost, "/api/v1/usuarios/{id}/asignar-empresa", "Asignar una empresa a un usuario", nucleo.PermUsuariosAsignarEmpresa, http.StatusOK, http.StatusNotFound)
	asignar.Description += " Solo empresas en que operas tú y usuarios cuyos permisos tienes sin límite de alcance (lo mismo que para quitarla: asignarla extiende sus permisos a esa empresa) y, sin `empresas.todas` global, cuyas empresas son todas tuyas (403; un usuario sin empresas solo lo administra un admin global). 422 `empresa_ya_asignada`. Los tokens del usuario operan en las mismas empresas."
	huma.Register(api, asignar, func(ctx context.Context, in *conID[EntradaEmpresaUsuario]) (*cuerpo[Usuario], error) {
		e := in.Body
		e.UsuarioID = in.ID
		return responder(m.AsignarEmpresaUsuario.Ejecutar(ctx, e))
	})

	quitar := operacion("quitarEmpresaUsuario", http.MethodPost, "/api/v1/usuarios/{id}/quitar-empresa", "Quitar una empresa a un usuario", nucleo.PermUsuariosQuitarEmpresa, http.StatusOK, http.StatusNotFound)
	quitar.Description += " Solo empresas en que operas tú y usuarios cuyos permisos tienes sin límite de alcance y cuyas empresas son todas tuyas (403). 422 `empresa_no_asignada`."
	huma.Register(api, quitar, func(ctx context.Context, in *conID[EntradaEmpresaUsuario]) (*cuerpo[Usuario], error) {
		e := in.Body
		e.UsuarioID = in.ID
		return responder(m.QuitarEmpresaUsuario.Ejecutar(ctx, e))
	})

	adoptar := operacion("adoptarSinEmpresa", http.MethodPost, "/api/v1/empresas/{id}/adoptar-sin-empresa", "Asignar a una empresa los datos guardados sin empresa", nucleo.PermEmpresasAdoptar, http.StatusOK, http.StatusNotFound)
	adoptar.Description += " Solo admin global (además, `empresas.todas` sin límite; 403 si no). Al registrar la primera empresa, los datos operativos guardados en modo sin conector (`empresa_id` null) dejan de verse; esta acción los asigna, en una transacción, a la empresa `{id}` en cada tabla operativa registrada. Emite `empresa.datos_adoptados`. `GET /yo` avisa con `hayDatosSinEmpresa`."
	huma.Register(api, adoptar, func(ctx context.Context, in *soloID) (*cuerpo[DatosAdoptados], error) {
		return responder(m.AdoptarSinEmpresa.Ejecutar(ctx, EntradaAdoptarSinEmpresa{ID: in.ID}))
	})

	// Roles y permisos ------------------------------------------------------------------
	huma.Register(api, operacion("listarRoles", http.MethodGet, "/api/v1/roles", "Listar roles con sus permisos", nucleo.PermRolesVer, http.StatusOK),
		func(ctx context.Context, in *nucleo.ParamsPagina) (*cuerpo[nucleo.Pagina[Rol]], error) {
			return responder(m.ListarRoles.Ejecutar(ctx, *in))
		})

	huma.Register(api, operacion("listarPermisos", http.MethodGet, "/api/v1/permisos", "Catálogo de permisos", nucleo.PermPermisosVer, http.StatusOK),
		func(ctx context.Context, _ *vacio) (*cuerpo[nucleo.Pagina[PermisoInfo]], error) {
			return responder(m.ListarPermisos.Ejecutar(ctx, struct{}{}))
		})

	// Tokens ----------------------------------------------------------------------------
	huma.Register(api, operacion("listarTokens", http.MethodGet, "/api/v1/tokens", "Listar tokens de API", nucleo.PermTokensVer, http.StatusOK),
		func(ctx context.Context, in *EntradaListarTokens) (*cuerpo[nucleo.Pagina[TokenAPI]], error) {
			return responder(m.ListarTokens.Ejecutar(ctx, *in))
		})

	crearToken := operacion("crearToken", http.MethodPost, "/api/v1/tokens", "Crear un token de API", nucleo.PermTokensCrear, http.StatusCreated, http.StatusNotFound, http.StatusConflict)
	crearToken.Description += " Para otro usuario (`usuarioId`), solo si es de tipo integración (422 `token_para_persona`) y si tienes sin límite de alcance cada permiso suyo, `integraciones.conectar` y `empresas.todas` (403): el token de la integración de un conector (roles `integracion_argos` o `integracion_horus`) creado a mano es la **vía de recuperación** del conector (contrato con Argos 0.8.0 §1.5, S5), solo de un administrador y auditada con `via: recuperacion`, con `expiraEn` de 30 días por defecto y 90 como máximo (422 `validacion`), y se revoca al confirmarse un canje nuevo; lo normal es conectar con un paso, donde el token nunca se muestra. Desde un token, el nuevo no puede tener más permisos que el que lo crea. " + descNoRepetible
	huma.Register(api, crearToken,
		func(ctx context.Context, in *conClave[EntradaCrearToken]) (*cuerpo[TokenCreado], error) {
			v, err := m.CrearToken.Ejecutar(ctx, in.Body)
			return responderSecreto(ctx, v, err)
		})

	eliminarToken := operacion("eliminarToken", http.MethodPost, "/api/v1/tokens/{id}/eliminar", "Eliminar un token de API revocado o vencido", nucleo.PermTokensEliminar, http.StatusOK, http.StatusNotFound, http.StatusConflict)
	eliminarToken.Description += " Borrado lógico: el token deja de salir en `GET /api/v1/tokens` y su hash se borra; la auditoría y el historial siguen apuntando a él. Solo uno revocado o vencido: uno que aún vale responde 409 `token_vigente` (revócalo primero). Si un conector activo lo usa (el iris_pat_ entregado a Argos u Horus), 409 `token_en_uso_por_conector`. Fuera de tu alcance de empresas, 404. Eliminarlo otra vez responde 200 con el mismo token, sin evento. Emite `token.eliminado` (motivo `manual`)."
	huma.Register(api, eliminarToken,
		func(ctx context.Context, in *conID[EntradaEliminarToken]) (*cuerpo[TokenAPI], error) {
			e := in.Body
			e.ID = in.ID
			return responder(m.EliminarToken.Ejecutar(ctx, e))
		})
	revocarEliminar := operacion("revocarYEliminarToken", http.MethodPost, "/api/v1/tokens/{id}/revocar-y-eliminar", "Revocar y eliminar un token de API", nucleo.PermTokensEliminar, http.StatusOK, http.StatusNotFound, http.StatusConflict)
	revocarEliminar.Description += " Una sola acción y una sola transacción: si el token aún vale lo revoca (exige además `tokens.revocar`; emite `token.revocado` con el motivo) y lo elimina (`token.eliminado`, motivo `manual`). Si un conector activo lo usa, 409 `token_en_uso_por_conector` sin tocar nada (revocarlo cortaría la integración: se cambia desde Integraciones). Fuera de tu alcance de empresas, 404. Ya eliminado: 200 sin evento."
	huma.Register(api, revocarEliminar,
		func(ctx context.Context, in *conID[EntradaEliminarToken]) (*cuerpo[TokenAPI], error) {
			e := in.Body
			e.ID = in.ID
			return responder(m.RevocarYEliminarToken.Ejecutar(ctx, e))
		})
	contarEliminables := operacion("contarTokensEliminables", http.MethodGet, "/api/v1/tokens/eliminables", "Contar los tokens revocados o vencidos que se pueden eliminar", nucleo.PermTokensEliminar, http.StatusOK)
	contarEliminables.Description += " Lo que eliminaría `POST /api/v1/tokens/eliminar-inactivos` con el mismo filtro (para la confirmación)."
	huma.Register(api, contarEliminables,
		func(ctx context.Context, in *ConsultaTokensInactivos) (*cuerpo[TokensEliminables], error) {
			return responder(m.ContarTokensEliminables.Ejecutar(ctx, EntradaTokensInactivos{UsuarioID: in.UsuarioID}))
		})
	eliminarInactivos := operacion("eliminarTokensInactivos", http.MethodPost, "/api/v1/tokens/eliminar-inactivos", "Eliminar todos los tokens revocados y vencidos", nucleo.PermTokensEliminar, http.StatusOK)
	eliminarInactivos.Description += " Todos los revocados o vencidos que ves y administras (opcional: de un usuario), salvo los que usa un conector activo (`omitidos`). Cada uno se audita por separado y emite `token.eliminado` (motivo `lote`). Sin ninguno, responde `eliminados: 0`."
	huma.Register(api, eliminarInactivos,
		func(ctx context.Context, in *conClave[EntradaTokensInactivos]) (*cuerpo[TokensEliminados], error) {
			return responder(m.EliminarTokensInactivos.Ejecutar(ctx, in.Body))
		})
	revocar := operacion("revocarToken", http.MethodPost, "/api/v1/tokens/{id}/revocar", "Revocar un token de API", nucleo.PermTokensRevocar, http.StatusOK, http.StatusNotFound, http.StatusConflict)
	revocar.Description += " El iris_pat_ de un conector activo (`enUsoPorConector`) no se revoca aquí: 409 `token_en_uso_por_conector` (cortaría la integración; se cambia desde Integraciones)."
	huma.Register(api, revocar,
		func(ctx context.Context, in *conID[EntradaRevocarToken]) (*cuerpo[TokenAPI], error) {
			e := in.Body
			e.ID = in.ID
			return responder(m.RevocarToken.Ejecutar(ctx, e))
		})

	// Accesos, actividad de la app de campo y roles propios ------------------------------
	m.registrarAccesosYRoles(api)

	// Portal de soporte (actor cliente) -------------------------------------------------
	m.registrarPortal(api)

	// Autologin desde Argos -------------------------------------------------------------
	m.registrarSSO(api)
}

// descAdminPorEmpresa y descPorEmpresa documentan la regla de empresas en la administración.
const (
	descAdminPorEmpresa = "Sin `empresas.todas` global, solo usuarios cuyas empresas son todas tuyas; uno sin empresas, o con `empresas.todas`, solo lo administra un admin global (403)."
	descPorEmpresa      = "Sin `empresas.todas` global, solo tú y los usuarios que comparten alguna empresa contigo."
)

// descNoRepetible documenta las operaciones cuya respuesta lleva un secreto.
const descNoRepetible = "La respuesta lleva un secreto que no se guarda para `Idempotency-Key`: repetir la clave responde 409 `idempotencia_no_repetible`."

// responderSecreto es responder para una respuesta que lleva un secreto: si salió bien, la
// marca como no repetible (nucleo.NoRepetible) para que no quede en nucleo.idempotencia.
func responderSecreto[T any](ctx context.Context, v T, err error) (*cuerpo[T], error) {
	if err == nil {
		nucleo.NoRepetible(ctx)
	}
	return responder(v, err)
}

func responder[T any](v T, err error) (*cuerpo[T], error) {
	if err != nil {
		return nil, err
	}
	return &cuerpo[T]{Body: v}, nil
}

func (m *Modulo) cookiesSesion(s SesionIniciada) []http.Cookie {
	return []http.Cookie{
		{Name: CookieSesion, Value: s.Token, Path: "/", Expires: s.ExpiraEn, HttpOnly: true, Secure: m.cfg.CookieSegura, SameSite: http.SameSiteLaxMode}, //nolint:gosec // Secure según IRIS_COOKIE_SEGURA (falso solo en dev sin HTTPS)
		{Name: CookieCSRF, Value: s.CSRFToken, Path: "/", Expires: s.ExpiraEn, Secure: m.cfg.CookieSegura, SameSite: http.SameSiteLaxMode},               //nolint:gosec // CSRF de doble envío: el panel la lee (sin HttpOnly); Secure según IRIS_COOKIE_SEGURA
	}
}

func (m *Modulo) cookiesBorradas() []http.Cookie {
	pasado := time.Unix(0, 0)
	return []http.Cookie{
		{Name: CookieSesion, Value: "", Path: "/", Expires: pasado, MaxAge: -1, HttpOnly: true, Secure: m.cfg.CookieSegura, SameSite: http.SameSiteLaxMode}, //nolint:gosec // Secure según IRIS_COOKIE_SEGURA (falso solo en dev sin HTTPS)
		{Name: CookieCSRF, Value: "", Path: "/", Expires: pasado, MaxAge: -1, Secure: m.cfg.CookieSegura, SameSite: http.SameSiteLaxMode},                   //nolint:gosec // CSRF de doble envío: el panel la lee (sin HttpOnly); Secure según IRIS_COOKIE_SEGURA
	}
}
