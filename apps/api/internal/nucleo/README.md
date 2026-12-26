# nucleo

Piezas comunes de la API: errores RFC 9457 (`Problema`), transacciones (`EnTx`), paginación por
cursor, `version` → 409, `Idempotency-Key`, cifrado de secretos y el catálogo único de permisos
(`permisos.go`). **Rutas con secretos** (`rutas_secretas.go`): las rutas públicas con un secreto
en un segmento (hoy `/api/v1/encuestas/publica/{token}` y sus subrutas) se registran como
plantilla (`RutasConSecretoBase` o `RegistrarRutaConSecreto` desde el módulo); `EnmascararRuta`
las deja con `***` y es lo único que debe escribir una ruta en logs, trazas o métricas. El log de
acceso escribe `ruta` (escapada y enmascarada, sin query) y `patron` (el de chi, sin valores).
**IP del cliente** (`ip.go`): `IPCliente` resuelve `X-Forwarded-For` solo desde
`IRIS_PROXIES_CONFIABLES`; el servidor reescribe `RemoteAddr` una vez por petición y todos leen la IP con
`HostDe(RemoteAddr)`.
Subpaquetes:

- `legal`: datos legales del titular para las páginas públicas que pide Meta (`legal/README.md`).
- `contexto`: `Actor` (también el **actor cliente** del portal: `ActorCliente`, con `ClienteID` y
  `EmpresaID` de Argos), `Canal`, `RequestID`, permisos efectivos con alcance (zona/cuadrilla) y
  empresa activa (`EmpresaDe`, `EmpresasDe`).
- `identidad`: usuarios (argon2id), sesiones con cookie + CSRF, TOTP, roles, tokens `iris_pat_`,
  límites de intentos (`limites_acceso.go`, todos en `nucleo.intentos_login`; ninguno es solo por
  correo, así que nadie deja fuera a otro desde una IP distinta: login, 10 fallos de la pareja
  correo + IP → esa pareja 15 min con 429; 100 fallos desde una IP de cliente (IPv4 exacta, IPv6
  por /64) con cualquier correo → esa IP 15 min (`IRIS_LOGIN_MAX_FALLOS_IP`), salvo para un correo
  que entró bien desde esa IP en los últimos 7 días (CGNAT móvil), y solo con la contraseña
  correcta (con una incorrecta, el mismo 429 de la IP: no revela qué correos entraron desde ella); más de 300 fallos por minuto en la
  instalación → aviso y límite por pareja a la mitad. Una IP que no identifica a nadie
  (`config.IPsSinLimite`: `IRIS_RED_COMPOSE` y los proxies confiables; p. ej. el gateway
  `172.28.10.1` cuando el proxy del host no está en `IRIS_PROXIES_CONFIABLES`) no cuenta para el
  límite por IP y su pareja corta a los 50 (`IRIS_LOGIN_MAX_FALLOS_CORREO_COMPARTIDA`); la salud del
  sistema lo avisa («IP de los clientes», cuando varios usuarios distintos entraron así en 24 h) y
  `install.sh` también. Para la IP real con un proxy en
  el host, el gateway va en `IRIS_PROXIES_CONFIABLES` e `IRIS_WEB_PROXIES_CONFIABLES`
  (`docs/runbooks/install.md`, «Real client IP»). MFA: cada código suma **antes** de validarse, en la
  transacción del caso, con la fila del usuario tomada (`auditoria.FallarConfirmando` confirma los
  contadores aunque responda error): una sesión pendiente evalúa 5 como mucho, aunque lleguen en
  paralelo; 10 códigos inválidos del usuario en 24 h, de cualquier sesión (un login correcto no
  los borra; «Reiniciar MFA» sí), bloquean su MFA, su login y su autologin 15 min, el doble cada vez y hasta 24 h,
  con `usuario.mfa_bloqueado`; el job `nucleo.intentos_login_purga` del worker borra cada hora,
  por lotes, los intentos sin bloqueo vigente cuyo último fallo tiene más de
  max(ventana, bloqueo, 24 h), con el corte calculado por `now()` de la base). **MFA obligatorio
  para administradores** (`ajustes_seguridad.go`, `GET /seguridad/ajustes` y
  `POST /seguridad/ajustes/editar`, permisos `seguridad.ver` y `seguridad.configurar`; consola
  `iris seguridad mfa-admins encender|apagar`): con el ajuste encendido, una persona con algún
  permiso de administración (o `empresas.todas`) sin TOTP que entra con contraseña solo puede
  configurarlo (403 `mfa_requerido`; `GET /yo` lo dice con `mfaPorConfigurar`). **Encendido en una
  instalación nueva** (sin personas al migrar) y **apagado en las que ya existían** al llegar la
  migración `nucleo_seguridad_acceso`: encenderlo sin aviso dejaría a cada administrador sin MFA
  limitado a configurarlo en su próxima petición, quizá en medio de una operación; la pantalla
  Administración › Seguridad muestra cuántos administradores no lo tienen. Sin
  `IRIS_CLAVE_CIFRADO` nadie puede configurar el MFA y no se exige (`servidor.Deps.SinMFA`).
  Cambiar la contraseña propia cierra las demás sesiones, revoca los tokens personales (salvo los
  de un conector activo) y borra los vínculos de autologin (`usuario.contrasena_cambiada`). empresas (`nucleo.empresas`, membresía `nucleo.usuarios_empresas`) y la
  empresa activa por petición (`MiddlewareEmpresa`, cabecera `X-Iris-Empresa`). **Portal de
  soporte** (`portal.go`): Argos emite un acceso de un solo uso (`POST /portal/tickets-acceso`,
  permiso `portal.emitir`, 60 s), el canje (`POST /portal/sesion`) abre una sesión de actor
  cliente (cookie `iris_portal` + CSRF `iris_portal_csrf`, 2 h, solo válida en `/api/v1/portal/…`;
  sin límite por IP; freno global: pasados 1000 canjes fallidos por minuto los fallidos dan 429; un ticket válido entra siempre), `GET`/`DELETE
  /portal/sesion`. Consola: `iris portal acceso --cliente <id> --empresa <id>`. El job
  `nucleo.portal_purga` (worker, cada hora) borra también los tickets de autologin vencidos.
  **Autologin desde Argos** (`sso.go`, «Ver en Iris»): Argos pide `POST /integraciones/argosisp/sso/tickets`
  (`sso.emitir`, solo con el `iris_pat_` entregado al conector activo; 60 s, un uso, SHA-256; destinos
  `ticket`, `orden`, `prospecto` por id y, desde 0.16.1, `plantilla_whatsapp` por la `ruta` de §6.7 con el
  patrón exacto de `nucleo.LeerRutaPlantillaWhatsApp` y solo si §6.7 se la muestra a una empresa del
  alcance del conector); la
  página `/sso/entrar` canjea (`POST /sso/canjear`): con vínculo pide primero confirmar la cuenta
  («Vas a entrar como …», `estado: confirmar_entrada` sin sesión o `confirmar_cambio` con la de
  otro usuario, sin consumir el ticket: un enlace reenviado no mete a nadie en una cuenta ajena) y,
  con `confirmar: true`, abre la sesión (pendiente de MFA
  si lo tiene; TOTP obligatorio para los privilegiados; sesión de origen `sso`, 8 h, con
  re-autenticación `POST /sesion/reautenticar` para las acciones sensibles), sin vínculo deja la
  cookie `iris_sso_vincular` y, tras un login posterior al canje y la confirmación del usuario,
  `POST /sso/vincular { id_externo }` guarda el vínculo si el correo de Argos es el de la cuenta (si
  no, lo crea un admin). Vínculos: `GET|POST /usuarios/{id}/vinculos-sso` y
  `POST /usuarios/{id}/vinculos-sso/{vinculoId}/borrar`; se borran al desactivar al usuario,
  reiniciar su MFA o su contraseña, o al cambiar él mismo su contraseña. El job
  `nucleo.portal_purga` (worker, cada hora) borra las sesiones vencidas o revocadas y los tickets
  vencidos sin sesiones 30 días después. **Integraciones**
  (`integracion.go`): roles base `integracion_argos` / `integracion_horus` y
  `iris integracion crear --sistema argosisp|horus --empresa … [--expires-in <días>]` (usuario +
  token). Tokens a mano de un conector (contrato con Argos 0.8.0 §1.5, S5; `tokens_api.via`, de solo
  lectura en `TokenAPI`): por consola quedan `cli` (sin vencimiento salvo `--expires-in`, 1 a 365
  días; la consola imprime si vence y cuándo); desde la API, solo un admin con
  `integraciones.conectar` y `empresas.todas`, quedan `recuperacion` (30 días por defecto, 90 como
  máximo). Los dos se revocan al confirmarse un canje nuevo del mismo sistema (los de todos los
  usuarios con su rol). Al actualizar, la migración marca `recuperacion`, sin vencimiento nuevo, los
  tokens vigentes de esos usuarios que no son el entregado por un canje: la instalación no se corta.
- `identidad` · **historial de accesos** (`accesos.go`, tabla `nucleo.accesos`): una fila por
  inicio de sesión (éxito al quedar la sesión completa, también tras el MFA; `contrasena_erronea`,
  `mfa_fallido`, `bloqueado`, `inactivo`) y por uso de un token (como mucho una por token y hora),
  con canal (`panel`, `campo_pwa`, `campo_nativa`, `sso`, `token`), IP, dispositivo resumido y la
  cabecera `X-Iris-App`. Un correo que no existe queda sin usuario y **sin el correo** (no sirve
  para enumerar cuentas; la respuesta del login es la misma). Retención:
  `IRIS_ACCESOS_RETENCION_DIAS` (180, mínimo 7), job `nucleo.accesos_purga` del worker cada hora.
  Contra la inundación sin credenciales, un fallo igual (mismo usuario e IP o, sin usuario, misma IP;
  mismo canal y resultado) en 1 min suma a la fila (`intentos`); un `bloqueado`, una fila por
  ventana de bloqueo; sin usuario, como mucho 20 filas por IP y hora. Cerrar todas las sesiones
  no revoca los tokens `iris_pat_` salvo `revocarTokens: true` (con `tokens.revocar`). Nunca
  queda Iris sin una persona activa con `usuarios.asignar_rol` y `roles.*` globales (422
  `ultimo_admin`; un candado de transacción pone en fila esos cambios).
  `GET /accesos`, `GET /usuarios/{id}/accesos` (`accesos.ver`), `GET /usuarios/{id}/sesiones`
  y `POST /usuarios/{id}/sesiones/{sesionId}/cerrar` | `/cerrar-sesiones`
  (`usuarios.cerrar_sesiones`, exige superar al usuario salvo el propio).
  **Actividad de la app de campo** (`actividad_campo.go`): el middleware guarda en
  `nucleo.conexiones_app` la última conexión por usuario y plataforma con `X-Iris-App:
  campo/<versión> (<plataforma>)` y `X-Iris-Pendientes: <n>` (a lo más cada 30 s; lista cerrada: app `campo`,
  plataforma `pwa`, `android` o `ios`, con `X-Iris-Canal: campo` y solo en `/yo`, `/campo/…`,
  `/sync/…` y `/adjuntos…`);
  `GET /actividad-campo` (`campo.ver_actividad`, operativo: empresa activa y alcance) junta eso con
  `campo.dispositivos` (último lote), `campo.operaciones_sync` (rechazadas, 7 días) y
  `campo.posiciones_ultimas` (la ubicación solo con `campo.ver_posiciones` y su alcance, de las
  últimas 24 h); estado `al_dia` / `atrasado` (pendientes y sin lote en 15 min) /
  `sin_conexion` (nada en 30 min). **Roles propios** (`roles.go`): `POST /roles`,
  `/roles/{id}/editar|activar|desactivar`, `POST /usuarios/{id}/asignar-rol|quitar-rol` con alcance
  por zona o cuadrilla. Los base no se editan ni desactivan (422 `rol_base`) y ningún rol se borra;
  un rol inactivo no da permisos. Dar un permiso sensible (`nucleo.PermisosSensibles`, también por
  `usuarios.crear` y `usuarios.editar`) exige `POST /sesion/reautenticar` en los últimos 15 min
  (403 `reautenticacion_requerida`; desde un token, 403 `requiere_sesion`), salvo el usuario de
  integración con su rol de contrato. `GET /permisos` trae `modulo`, `moduloNombre` y `sensible`.
- `clave`: rotación de `IRIS_CLAVE_CIFRADO` (`iris clave rotar [--simular] [--ignorar-ilegibles]`):
  re-cifra TOTP, conectores y buzones con la clave nueva en una transacción auditada (`clave.rotar`,
  actor sistema). `Cifrador` acepta la anterior (`IRIS_CLAVE_CIFRADO_ANTERIOR`) para descifrar
  durante la transición. Runbook: `docs/runbooks/rotar-clave-cifrado.md`.
- `servidor`: chi + huma, middlewares (request id, log, pánicos, `Content-Type` ilegible → 415 `tipo_no_soportado` antes de huma, identidad, idempotencia),
  `/salud` y `/listo`. `ProxyHacia` reenvía `/api/v1/mensajeria/*` al proceso de mensajería con los
  plazos del servidor (60 s), salvo la lista cerrada de flujos SSE (`rutasFlujoSSE`, rutas exactas y
  solo GET, sin cuerpo y sin escapes en la ruta): `/api/v1/mensajeria/chat/eventos` y
  `/api/v1/mensajeria/conversaciones/eventos`. Esos
  llevan un plazo de escritura móvil (60 s, se renueva con cada evento o latido) y un máximo de 31 min
  (el destino cierra a los 30 y el cliente se reconecta); `ReadHeaderTimeout` no cambia.
- `pruebas`: Postgres real para las pruebas de integración.

**Idempotencia:** el hash de la petición es un HMAC-SHA256 con clave derivada de
`IRIS_CLAVE_CIFRADO` (HKDF, `iris:idempotencia`), nunca un hash plano del cuerpo (puede llevar
contraseñas); una fila de una clave ya desconocida da 422 `idempotencia_no_verificable`. `GuardarEnLugar` guarda otra respuesta (sin datos personales que haya que poder borrar) y `NoRepetible`, ninguna. Las vencidas las borra el job `nucleo.idempotencia_purga` (worker, cada hora). Claves por credencial (`token:<id>` para tokens, `<tipo>:<usuario>` para
sesiones, `cliente:<empresa>:<cliente>` para el actor cliente), vigentes 24 h. Un rechazo de autorización antes de ejecutar (401/403/empresa por
elegir, `nucleo.AutorizacionFallida`) libera la clave si nada se confirmó. Las respuestas con secretos (`POST /tokens`, `POST /yo/mfa`) no se
guardan: repetir la clave da 409 `idempotencia_no_repetible`. Una clave abandonada
`en_proceso` se retoma tras `IRIS_IDEMPOTENCIA_RECLAMO` (2 min).

**Eventos que emite** (`identidad`, con `empresa_id` null): `usuario.creado`,
`usuario.actualizado`, `usuario.desactivado`, `usuario.mfa_reiniciado` (`POST /usuarios/{id}/reiniciar-mfa`,
solo admin, nunca el propio: borra el TOTP, pone una contraseña temporal que hay que cambiar con
`POST /yo/contrasena` antes de cualquier otra cosa, cierra sesiones y revoca tokens salvo los que usa un conector activo; responde el `Usuario` con `sesionesCerradas`, `tokensRevocados` y `tokensConservados`), `usuario.contrasena_cambiada` (`POST /yo/contrasena`: la propia; cierra las demás sesiones, revoca los tokens salvo los de un conector activo y borra los vínculos de autologin; responde el `Usuario` con `sesionesCerradas`, `tokensRevocados`, `tokensConservados` y `vinculosSsoBorrados`), `usuario.mfa_bloqueado`, `seguridad.ajustes_cambiados`, `usuario.contrasena_restablecida` (`POST /usuarios/{id}/restablecer-contrasena`, permiso `usuarios.restablecer_contrasena`, solo admin y nunca la propia (422 `restablecer_propia`) ni una integración (422 `usuario_integracion`): pone una contraseña temporal que hay que cambiar al entrar, cierra todas sus sesiones y borra sus vínculos de autologin; no toca el MFA y, solo con `revocarTokens: true`, revoca sus tokens salvo los de un conector activo), `token.creado`, `token.revocado`, `token.eliminado` (borrado lógico de un token revocado o vencido: `POST /tokens/{id}/eliminar`, motivo `manual`; el lote `POST /tokens/eliminar-inactivos`, motivo `lote`, con su conteo en `GET /tokens/eliminables`; y al eliminar un conector, motivo `conector`. Uno vigente responde 409 `token_vigente`, uno que usa un conector activo 409 `token_en_uso_por_conector`; el hash se borra y la lista nunca trae eliminados. `POST /tokens/{id}/revocar-y-eliminar` (acción `tokens.revocar_y_eliminar`, una transacción) **no tiene permiso propio, a propósito**: exige `tokens.eliminar` y, si el token aún vale, también `tokens.revocar`; así nadie revoca con él sin tener `tokens.revocar`. Ni revocar ni revocar y eliminar tocan el token de un conector activo (`enUsoPorConector`), y revocar todos los de un usuario (cerrar sesiones con `revocarTokens`, reiniciar MFA) lo conserva (`tokensConservados`)); y, con la
empresa afectada, `empresa.creada`, `empresa.actualizada`, `usuario.empresa_asignada`,
`usuario.empresa_quitada`, `empresa.datos_adoptados`; y, del autologin desde Argos (`sso.go`),
`usuario.sso_vinculado` y `usuario.sso_desvinculado`; de accesos y roles (`accesos.go`, `roles.go`),
`usuario.sesiones_cerradas`, `usuario.rol_asignado`, `usuario.rol_quitado`, `rol.creado`,
`rol.actualizado`, `rol.activado` y `rol.desactivado` (payloads en `.claude/integration/contratos/eventos.md`). El portal no
emite eventos (como el inicio de sesión del panel): sus accesos y sesiones quedan en
`auditoria.acciones` con el actor cliente. **No consume eventos.**
