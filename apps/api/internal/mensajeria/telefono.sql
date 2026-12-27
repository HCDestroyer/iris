-- El teléfono de Iris, etapa E4c (contratos/voz.md §3.12, «E4c: el teléfono dentro de Iris»).

-- Configuración ------------------------------------------------------------------------------------

-- name: GuardarTelefonoCentralita :one
UPDATE mensajeria.centralitas SET telefono_activo = @telefono_activo, wss_puerto = @wss_puerto, wss_ruta = @wss_ruta, wss_huella = sqlc.narg('wss_huella'),
    sip_dominio = sqlc.narg('sip_dominio'), prefijo_salida = @prefijo_salida, llamadas_por_usuario_dia = @llamadas_por_usuario_dia,
    llamadas_simultaneas = @llamadas_simultaneas, telefono_probado_en = sqlc.narg('telefono_probado_en'),
    restricciones_confirmadas_en = sqlc.narg('restricciones_confirmadas_en'),
    audio_desde = CASE WHEN audio_ip IS DISTINCT FROM sqlc.narg('audio_ip')::text THEN CASE WHEN sqlc.narg('audio_ip')::text IS NULL THEN NULL ELSE now() END ELSE audio_desde END,
    audio_ip = sqlc.narg('audio_ip'), audio_sigue_host = @audio_sigue_host, audio_motivo = sqlc.narg('audio_motivo'), audio_puerto_min = @audio_puerto_min,
    audio_puerto_max = @audio_puerto_max, relevo_max_asignaciones = @relevo_max_asignaciones, version = version + 1, updated_at = now()
WHERE id = @id
RETURNING *;

-- name: MarcarTelefonoProbado :one
-- El resultado de «Probar» con los datos guardados (no sube version: la versión es de lo que configura
-- una persona, como FijarEstadoCentralita). Subirla dejaba con la versión vieja el formulario desde el que
-- se probó (409 al guardar sin que nadie más tocara nada) y reiniciaba la conexión del AMI. Solo marca
-- si la configuración sigue siendo la que se probó (misma version).
UPDATE mensajeria.centralitas SET telefono_probado_en = sqlc.narg('telefono_probado_en'), updated_at = now()
WHERE id = @id AND version = @version
RETURNING *;

-- name: GuardarTelefonoExtension :one
-- Otra contraseña (otro `sip_secreto_cifrado`, con su nonce) borra el rechazo de la anterior: el rechazo es de la
-- contraseña, no de un instante. Comparar horas fallaba cuando el puente marcaba el rechazo en el
-- mismo instante en que se guardaba la nueva (y la dejaba como rechazada 25 min).
UPDATE mensajeria.centralita_extensiones SET tipo = @tipo, sip_usuario = sqlc.narg('sip_usuario'), sip_secreto_cifrado = sqlc.narg('sip_secreto_cifrado'),
    sip_guardado_en = sqlc.narg('sip_guardado_en'), sip_probado_en = sqlc.narg('sip_probado_en'),
    sip_rechazado_en = CASE WHEN sqlc.narg('sip_secreto_cifrado')::bytea IS DISTINCT FROM sip_secreto_cifrado THEN NULL ELSE sip_rechazado_en END, updated_at = now()
WHERE id = @id AND activa
RETURNING *;

-- name: MarcarRegistroProbado :execrows
-- Una prueba que pasa borra el rechazo anterior. Solo si la contraseña probada sigue siendo la
-- guardada (`sip_guardado_en`): una prueba de la vieja no marca la nueva.
UPDATE mensajeria.centralita_extensiones SET sip_probado_en = sqlc.narg('sip_probado_en'),
    sip_rechazado_en = CASE WHEN sqlc.narg('sip_probado_en')::timestamptz IS NOT NULL THEN NULL ELSE sip_rechazado_en END, updated_at = now()
WHERE id = @id AND activa AND sip_guardado_en = @guardado::timestamptz;

-- name: MarcarRegistroRechazado :execrows
-- La Issabel rechazó la contraseña guardada («Probar registro» o una conexión del puente), si sigue
-- siendo la misma que se probó.
UPDATE mensajeria.centralita_extensiones SET sip_probado_en = NULL, sip_rechazado_en = @ahora::timestamptz, updated_at = now()
WHERE id = @id AND activa AND sip_guardado_en = @guardado::timestamptz;

-- name: ContarRechazoCentralita :one
-- Una contraseña rechazada más en la centralita (ventana que empieza en el primer rechazo).
UPDATE mensajeria.centralitas SET
    rechazos = CASE WHEN rechazos_desde IS NULL OR rechazos_desde < @desde::timestamptz THEN 1 ELSE rechazos + 1 END,
    rechazos_desde = CASE WHEN rechazos_desde IS NULL OR rechazos_desde < @desde::timestamptz THEN @ahora::timestamptz ELSE rechazos_desde END
WHERE id = @id
RETURNING rechazos, rechazos_desde;

-- name: ReservarPruebaRegistro :execrows
-- Reserva el turno de «Probar registro» de la centralita (uno a la vez); 0 filas si otro lo tiene.
UPDATE mensajeria.centralitas SET registro_en_curso_hasta = @hasta::timestamptz
WHERE id = @id AND (registro_en_curso_hasta IS NULL OR registro_en_curso_hasta <= @ahora::timestamptz);

-- name: SoltarPruebaRegistro :exec
-- Solo la reserva propia (la de `hasta`): si ya venció y la tomó otro, no se toca.
UPDATE mensajeria.centralitas SET registro_en_curso_hasta = NULL WHERE id = @id AND registro_en_curso_hasta = @hasta::timestamptz;

-- name: TurnoRegistroCentralita :one
SELECT registro_en_curso_hasta FROM mensajeria.centralitas WHERE id = @id;

-- name: RechazosCentralita :one
-- Las contraseñas rechazadas en la ventana actual de la centralita.
SELECT rechazos, rechazos_desde FROM mensajeria.centralitas WHERE id = @id;

-- name: ContarPruebaRegistroExtension :one
-- «Probar registro» de esta extensión en el último minuto (con esta).
UPDATE mensajeria.centralita_extensiones SET
    registro_pruebas = CASE WHEN registro_pruebas_desde IS NULL OR registro_pruebas_desde < @desde::timestamptz THEN 1 ELSE registro_pruebas + 1 END,
    registro_pruebas_desde = CASE WHEN registro_pruebas_desde IS NULL OR registro_pruebas_desde < @desde::timestamptz THEN @ahora::timestamptz ELSE registro_pruebas_desde END
WHERE id = @id
RETURNING registro_pruebas;

-- name: ContarPruebaRegistroCentralita :one
-- «Probar registro» de toda la centralita en el último minuto (con esta).
UPDATE mensajeria.centralitas SET
    registro_pruebas = CASE WHEN registro_pruebas_desde IS NULL OR registro_pruebas_desde < @desde::timestamptz THEN 1 ELSE registro_pruebas + 1 END,
    registro_pruebas_desde = CASE WHEN registro_pruebas_desde IS NULL OR registro_pruebas_desde < @desde::timestamptz THEN @ahora::timestamptz ELSE registro_pruebas_desde END
WHERE id = @id
RETURNING registro_pruebas;

-- name: BorrarCredencialExtension :exec
-- Al quitar la extensión, la credencial se borra.
UPDATE mensajeria.centralita_extensiones SET sip_secreto_cifrado = NULL, sip_guardado_en = NULL, sip_probado_en = NULL, sip_rechazado_en = NULL, tipo = 'escritorio'
WHERE id = @id;

-- name: TelefonoDeUsuario :one
-- La extensión activa del usuario en la centralita de la empresa, con lo que el teléfono necesita.
SELECT x.id, x.extension, x.tipo, x.sip_usuario, x.sip_secreto_cifrado, x.sip_guardado_en, x.sip_probado_en, x.empresa_id,
    c.id AS centralita_id, c.telefono_activo, c.host, c.wss_puerto, c.wss_ruta, c.wss_huella, coalesce(c.sip_dominio, c.host)::text AS dominio,
    c.prefijo_salida, c.llamadas_por_usuario_dia, c.llamadas_simultaneas, c.audio_ip, c.audio_puerto_min, c.audio_puerto_max
FROM mensajeria.centralita_extensiones x
JOIN mensajeria.centralitas c ON c.id = x.centralita_id
WHERE x.usuario_id = @usuario::bigint AND x.activa AND coalesce(c.empresa_id, 0) = @empresa::bigint
LIMIT 1;

-- Grupos -------------------------------------------------------------------------------------------

-- name: GruposDeCentralita :many
SELECT * FROM mensajeria.centralita_grupos WHERE centralita_id = @centralita_id ORDER BY activo DESC, lower(nombre), id;

-- name: InsertarGrupoCentralita :one
INSERT INTO mensajeria.centralita_grupos (empresa_id, centralita_id, nombre, numero)
VALUES (sqlc.narg('empresa_id'), @centralita_id, @nombre, @numero)
RETURNING *;

-- name: GrupoCentralitaPorID :one
SELECT * FROM mensajeria.centralita_grupos WHERE id = @id AND centralita_id = @centralita_id FOR UPDATE;

-- name: GuardarGrupoCentralita :one
UPDATE mensajeria.centralita_grupos SET nombre = @nombre, numero = @numero, activo = @activo, version = version + 1, updated_at = now()
WHERE id = @id
RETURNING *;

-- name: GrupoActivoPorNumero :one
SELECT * FROM mensajeria.centralita_grupos WHERE centralita_id = @centralita_id AND numero = @numero AND activo;

-- Tickets y conexiones -------------------------------------------------------------------------------

-- name: InsertarTicketTelefono :exec
INSERT INTO mensajeria.telefono_tickets (hash, usuario_id, empresa_id, extension_id, dispositivo, sesion_id, expira_en, turno_hasta, timbre_id)
VALUES (@hash, @usuario_id, sqlc.narg('empresa_id'), @extension_id, @dispositivo, @sesion_id, @expira_en, sqlc.narg('turno_hasta'), sqlc.narg('timbre_id'));

-- name: UsarTicketTelefono :one
-- Un solo uso y sin vencer.
UPDATE mensajeria.telefono_tickets SET usado_en = @ahora::timestamptz
WHERE hash = @hash AND usado_en IS NULL AND expira_en > @ahora::timestamptz
RETURNING *;

-- name: TicketsTelefonoRecientes :one
-- Tickets que la persona pidió en el último minuto (vencen a los 30 s).
SELECT count(*)::int AS n FROM mensajeria.telefono_tickets WHERE usuario_id = @usuario_id::bigint AND expira_en > @desde::timestamptz;

-- name: TicketsTelefonoRecientesEmpresa :one
-- Tickets de toda la empresa en el último minuto (tope por empresa; va después de CandadoChat «telefono:abrir:e<empresa>»).
SELECT count(*)::int AS n FROM mensajeria.telefono_tickets WHERE coalesce(empresa_id, 0) = @empresa::bigint AND expira_en > @desde::timestamptz;

-- name: ConexionTelefonoVigente :one
SELECT EXISTS (SELECT 1 FROM mensajeria.telefono_conexiones WHERE id = @id)::boolean AS vigente;

-- name: BorrarTicketsTelefono :exec
DELETE FROM mensajeria.telefono_tickets WHERE expira_en < @antes::timestamptz;

-- name: TomarConexionTelefono :exec
-- La nueva conexión de la persona reemplaza a la vieja (que se cierra en su siguiente latido).
INSERT INTO mensajeria.telefono_conexiones (id, usuario_id, empresa_id, extension_id, dispositivo, replica, abierta_en, latido_en)
VALUES (@id, @usuario_id, sqlc.narg('empresa_id'), @extension_id, @dispositivo, @replica, @ahora::timestamptz, @ahora::timestamptz)
ON CONFLICT (usuario_id) DO UPDATE SET id = excluded.id, empresa_id = excluded.empresa_id, extension_id = excluded.extension_id,
    dispositivo = excluded.dispositivo, replica = excluded.replica, abierta_en = excluded.abierta_en, latido_en = excluded.latido_en;

-- name: LatidoConexionTelefono :one
-- La conexión sigue siendo la de la persona (si no, la reemplazaron).
UPDATE mensajeria.telefono_conexiones SET latido_en = @ahora::timestamptz WHERE id = @id RETURNING id;

-- name: SoltarConexionTelefono :exec
DELETE FROM mensajeria.telefono_conexiones WHERE id = @id;

-- Llamadas del puente y directas ---------------------------------------------------------------------

-- name: InsertarLlamadaPuente :one
INSERT INTO mensajeria.llamadas (id, empresa_id, origen, centralita_id, id_externo, direccion, numero, cliente_id, servicio_id, asociacion, coincidencias,
    estado, usuario_id, extension, sono_en, suena_hasta, ticket_id, orden_id, puente, de_ticket_externo)
VALUES (@id, sqlc.narg('empresa_id'), 'centralita', @centralita_id::bigint, @id_externo, 'saliente', @numero, sqlc.narg('cliente_id'),
    sqlc.narg('servicio_id'), sqlc.narg('asociacion'), @coincidencias, 'marcando', @usuario_id::bigint, @extension::text, @sono_en, @suena_hasta,
    sqlc.narg('ticket_id'), sqlc.narg('orden_id'), true, @de_ticket_externo)
RETURNING *;

-- name: ContarDirectasOrdenDia :one
-- Llamadas directas de la persona en la orden ese día (de `desde` a `hasta`).
SELECT count(*)::int AS n FROM mensajeria.llamadas
WHERE origen = 'celular' AND orden_id = @orden_id::bigint AND usuario_id = @usuario_id::bigint
    AND sono_en >= @desde::timestamptz AND sono_en < @hasta::timestamptz;

-- name: InsertarLlamadaDirecta :one
INSERT INTO mensajeria.llamadas (id, empresa_id, origen, id_externo, direccion, numero, cliente_id, servicio_id, coincidencias, estado, usuario_id,
    atendida_por, motivo_fin, sono_en, suena_hasta, terminada_en, orden_id)
VALUES (@id, sqlc.narg('empresa_id'), 'celular', @id_externo, 'saliente', @numero, sqlc.narg('cliente_id'), sqlc.narg('servicio_id'),
    0, 'terminada', @usuario_id::bigint, 'persona', 'directa', @ahora::timestamptz, @ahora::timestamptz, @ahora::timestamptz, @orden_id::bigint)
RETURNING *;

-- name: ContarLlamadasPuenteDia :one
SELECT count(*)::int AS n FROM mensajeria.llamadas WHERE puente AND usuario_id = @usuario_id::bigint AND sono_en >= @desde::timestamptz;

-- name: ContarLlamadasPuenteVivas :one
-- Simultáneas de la empresa: las que el puente dejó pasar o que aún esperan su INVITE (60 s).
SELECT count(*)::int AS n FROM mensajeria.llamadas
WHERE puente AND coalesce(empresa_id, 0) = @empresa::bigint AND estado IN ('marcando', 'en_curso')
  AND (estado = 'en_curso' OR invite_en IS NOT NULL OR sono_en > @hace_minuto::timestamptz);

-- name: MarcacionesVencidas :many
-- Marcaciones de la persona que nunca mandaron su INVITE.
SELECT * FROM mensajeria.llamadas
WHERE puente AND usuario_id = @usuario_id::bigint AND estado = 'marcando' AND invite_en IS NULL AND sono_en < @antes::timestamptz
ORDER BY sono_en
LIMIT 50
FOR UPDATE SKIP LOCKED;

-- name: LlamadaPuenteParaInvitar :one
SELECT * FROM mensajeria.llamadas
WHERE id = @id AND puente AND usuario_id = @usuario_id::bigint AND estado = 'marcando' AND invite_en IS NULL AND sono_en > @desde::timestamptz
FOR UPDATE;

-- name: MarcarInviteLlamada :exec
UPDATE mensajeria.llamadas SET invite_en = @ahora::timestamptz, updated_at = now() WHERE id = @id;

-- name: LlamadaPuenteParaActualizar :one
SELECT * FROM mensajeria.llamadas WHERE id = @id AND puente FOR UPDATE;

-- name: CandidatasAdoptarPuente :many
-- Salientes del puente de esa extensión aún sin Linkedid (el AMI adopta la que marcó el mismo número).
SELECT * FROM mensajeria.llamadas
WHERE puente AND origen = 'centralita' AND centralita_id = @centralita_id::bigint AND extension = @extension::text
  AND id_externo LIKE 'iris:%' AND estado IN ('marcando', 'en_curso') AND sono_en > @desde::timestamptz
ORDER BY sono_en DESC
LIMIT 5
FOR UPDATE;

-- name: LlamadaExternaReciente :one
-- La extensión acaba de marcar ese número desde un ticket de un cliente de otro servidor Argos y su fila ya
-- no se puede adoptar (se cerró antes de que llegara el AMI, o se anonimizó y no tiene número).
SELECT EXISTS (SELECT 1 FROM mensajeria.llamadas
WHERE puente AND origen = 'centralita' AND centralita_id = @centralita_id::bigint AND extension = @extension::text
  AND id_externo LIKE 'iris:%' AND de_ticket_externo AND numero IN (@numero::text, '') AND sono_en > @desde::timestamptz);

-- name: AdoptarLlamadaPuente :one
UPDATE mensajeria.llamadas SET id_externo = @linkedid, updated_at = now() WHERE id = @id RETURNING *;

-- name: LlamadaEntranteDeUsuario :one
-- La llamada que el AMI creó para un INVITE que llega al teléfono de la persona (X-Iris-Llamada).
SELECT l.id FROM mensajeria.llamadas l
JOIN mensajeria.centralita_receptores r ON r.llamada_id = l.id AND r.usuario_id = @usuario_id::bigint
WHERE l.origen = 'centralita' AND l.direccion = 'entrante' AND l.estado = 'sonando' AND l.sono_en > @desde::timestamptz
  AND right(regexp_replace(l.numero, '\D', '', 'g'), 8) = right(@digitos::text, 8)
ORDER BY l.sono_en DESC
LIMIT 1;

-- El relevo de audio (contratos/voz.md §3.12, E4c, «El relevo de audio») ------------------------------

-- name: RelevoTelefono :one
SELECT * FROM mensajeria.telefono_relevo WHERE id = 1;

-- name: RelevoTelefonoParaActualizar :one
SELECT * FROM mensajeria.telefono_relevo WHERE id = 1 FOR UPDATE;

-- name: GuardarRelevoTelefono :one
-- Sube la generación: el relevo aplica la configuración nueva y deja de aceptar la vieja.
UPDATE mensajeria.telefono_relevo SET relay_ip = sqlc.narg('relay_ip'), urls = sqlc.narg('urls')::text[], secreto_cifrado = sqlc.narg('secreto_cifrado'),
    clave_id = @clave_id, secreto_anterior_cifrado = sqlc.narg('secreto_anterior_cifrado'), clave_anterior_id = sqlc.narg('clave_anterior_id'),
    anterior_hasta = sqlc.narg('anterior_hasta'), secreto_rotado_en = sqlc.narg('secreto_rotado_en'), origen = @origen,
    importado_en = sqlc.narg('importado_en'), secreto_importado = @secreto_importado, generacion = generacion + 1, version = version + 1, updated_at = now()
WHERE id = 1
RETURNING *;

-- name: NotificarRelevo :exec
SELECT pg_notify('iris_telefono_relevo', '');

-- name: EmpresasDelRelevo :many
-- Las empresas a las que el relevo deja pasar audio: centralita activa, teléfono encendido e IP de audio,
-- sin conflicto. Conflicto: otra centralita activa y con el AMI probado usa la misma IP de audio con otro
-- host (sería la Issabel de otra empresa) y la tiene desde antes: gana la que ya estaba. Las inactivas o
-- sin probar no cuentan (no le quitan el audio a nadie). La misma regla que AudioEnConflicto.
SELECT COALESCE(c.empresa_id, 0)::bigint AS empresa_id, c.audio_ip::text AS audio_ip, c.audio_puerto_min, c.audio_puerto_max, c.relevo_max_asignaciones
FROM mensajeria.centralitas c
WHERE c.activa AND c.telefono_activo AND c.audio_ip IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM mensajeria.centralitas o WHERE o.id <> c.id AND o.activa AND o.probada_en IS NOT NULL AND o.audio_ip = c.audio_ip AND lower(o.host) <> lower(c.host)
        AND (coalesce(o.audio_desde, '-infinity'), o.id) < (coalesce(c.audio_desde, '-infinity'), c.id))
ORDER BY c.id;

-- name: ImportarAudioIP :many
-- IRIS_TURN_ISSABEL_IP de una instalación anterior: la única IP a la que dejaba pasar coturn. Va a las
-- centralitas sin IP de audio cuyo host es esa IP (la misma Issabel; varias empresas pueden compartirla).
UPDATE mensajeria.centralitas c SET audio_ip = @audio_ip, audio_desde = now(), version = version + 1, updated_at = now()
WHERE c.audio_ip IS NULL AND lower(c.host) = lower(@audio_ip)
  AND NOT EXISTS (SELECT 1 FROM mensajeria.centralitas o WHERE o.id <> c.id AND o.activa AND o.probada_en IS NOT NULL
      AND o.audio_ip = @audio_ip AND lower(o.host) <> lower(c.host))
RETURNING id, empresa_id;

-- name: AudioIPEnUso :one
SELECT count(*) FROM mensajeria.centralitas WHERE audio_ip = sqlc.narg('ip')::text;

-- name: BloquearAudioIP :exec
-- Serializa los cambios de IP de audio (la regla de abajo no es un índice: dos empresas pueden compartir
-- una Issabel).
SELECT pg_advisory_xact_lock(hashtext('mensajeria.centralitas.audio_ip'));

-- name: AudioEnConflicto :one
-- El relevo no aceptaría la IP de audio de la centralita (misma regla que EmpresasDelRelevo).
SELECT EXISTS (SELECT 1 FROM mensajeria.centralitas o WHERE o.id <> c.id AND o.activa AND o.probada_en IS NOT NULL AND o.audio_ip = c.audio_ip AND lower(o.host) <> lower(c.host)
        AND (coalesce(o.audio_desde, '-infinity'), o.id) < (coalesce(c.audio_desde, '-infinity'), c.id))::boolean
FROM mensajeria.centralitas c WHERE c.id = @id;

-- name: AudioIPDeOtraIssabel :one
-- Otra centralita activa y con el AMI probado usa esa IP de audio con otro host: sería la Issabel de otra
-- empresa. Varias pueden compartirla solo con el mismo host (la misma Issabel); las inactivas o sin probar
-- no cuentan (quien opera en todas las empresas puede volver a fijarla).
SELECT count(*) FROM mensajeria.centralitas
WHERE audio_ip = sqlc.narg('ip')::text AND id <> @id AND lower(host) <> lower(@host::text) AND activa AND probada_en IS NOT NULL;

-- name: PersonasDelRelevo :many
-- Las personas con el teléfono de cada empresa: extensión del navegador activa y con credencial, en una
-- centralita activa con el teléfono encendido, y la persona activa. Las demás no usan el relevo.
SELECT COALESCE(c.empresa_id, 0)::bigint AS empresa_id, x.usuario_id
FROM mensajeria.centralita_extensiones x
JOIN mensajeria.centralitas c ON c.id = x.centralita_id
JOIN nucleo.usuarios u ON u.id = x.usuario_id
WHERE x.activa AND x.tipo = 'navegador' AND x.sip_secreto_cifrado IS NOT NULL AND c.activa AND c.telefono_activo AND u.activo
ORDER BY 1, 2;

-- Guardias y timbres (contratos/voz.md §3.12, «Llamadas entrantes en la app») ----------------------------

-- name: GuardiaDeUsuario :one
SELECT * FROM mensajeria.telefono_guardias WHERE usuario_id = @usuario_id;

-- name: GuardarGuardia :one
-- Enciende o renueva la guardia de la persona (con la sesión de la app que la pidió).
INSERT INTO mensajeria.telefono_guardias (usuario_id, empresa_id, extension_id, sesion_id, activada_en, vence_en, estado, estado_en)
VALUES (@usuario_id, sqlc.narg('empresa_id'), @extension_id, @sesion_id, @ahora::timestamptz, @vence_en, 'conectando', @ahora::timestamptz)
ON CONFLICT (usuario_id) DO UPDATE SET
    activada_en = CASE WHEN mensajeria.telefono_guardias.extension_id = excluded.extension_id
        AND mensajeria.telefono_guardias.empresa_id IS NOT DISTINCT FROM excluded.empresa_id
        THEN mensajeria.telefono_guardias.activada_en ELSE excluded.activada_en END,
    empresa_id = excluded.empresa_id, extension_id = excluded.extension_id, sesion_id = excluded.sesion_id, vence_en = excluded.vence_en
RETURNING *, (xmax = 0)::boolean AS nueva;

-- name: QuitarGuardia :one
DELETE FROM mensajeria.telefono_guardias WHERE usuario_id = @usuario_id RETURNING *;

-- name: VencerTimbres :many
-- Los timbres vencidos que siguen sonando (la guardia murió o la réplica se cayó): fallidos, sin clave.
UPDATE mensajeria.telefono_timbres SET estado = 'fallido', clave = NULL, terminado_en = @ahora::timestamptz
WHERE estado IN ('sonando', 'contestando') AND vence_en <= @ahora::timestamptz
RETURNING id, usuario_id, empresa_id, llamada_id;

-- name: CambiosGuardiaRecientes :one
SELECT count(*)::int AS n FROM mensajeria.telefono_guardia_cambios WHERE usuario_id = @usuario_id AND en > @desde::timestamptz;

-- name: AnotarCambioGuardia :exec
INSERT INTO mensajeria.telefono_guardia_cambios (usuario_id, en) VALUES (@usuario_id, @en::timestamptz);

-- name: BorrarCambiosGuardia :exec
DELETE FROM mensajeria.telefono_guardia_cambios WHERE en < @antes::timestamptz;

-- name: GuardiasVigentes :many
-- Las guardias que no vencieron, con si la persona tiene el teléfono abierto en otro lado (una
-- conexión viva: latido de menos de 30 s). Las de otra réplica viva no se tocan.
SELECT g.*, EXISTS (SELECT 1 FROM mensajeria.telefono_conexiones c
    WHERE c.usuario_id = g.usuario_id AND c.latido_en > @vivo_desde::timestamptz)::boolean AS con_conexion,
    x.centralita_id
FROM mensajeria.telefono_guardias g
JOIN mensajeria.centralita_extensiones x ON x.id = g.extension_id
WHERE g.vence_en > @ahora::timestamptz
  AND (g.replica IS NULL OR g.replica = @replica::text OR g.latido_en IS NULL OR g.latido_en < @vivo_desde::timestamptz)
ORDER BY g.usuario_id;

-- name: TomarGuardia :one
-- Esta réplica toma (o sigue teniendo) la guardia; otra viva la tiene: sin filas.
UPDATE mensajeria.telefono_guardias SET replica = @replica::text, latido_en = @ahora::timestamptz
WHERE usuario_id = @usuario_id AND vence_en > @ahora::timestamptz
  AND (replica IS NULL OR replica = @replica::text OR latido_en IS NULL OR latido_en < @vivo_desde::timestamptz)
RETURNING *;

-- name: EstadoGuardia :exec
UPDATE mensajeria.telefono_guardias SET estado = @estado, motivo = sqlc.narg('motivo'), estado_en = @ahora::timestamptz
WHERE usuario_id = @usuario_id AND (estado <> @estado OR motivo IS DISTINCT FROM sqlc.narg('motivo'));

-- name: SoltarGuardia :exec
UPDATE mensajeria.telefono_guardias SET replica = NULL, latido_en = NULL WHERE usuario_id = @usuario_id AND replica = @replica::text;

-- name: BorrarGuardiasVencidas :many
DELETE FROM mensajeria.telefono_guardias WHERE vence_en <= @ahora::timestamptz RETURNING usuario_id, empresa_id, extension_id;

-- name: InsertarTimbre :one
INSERT INTO mensajeria.telefono_timbres (id, usuario_id, empresa_id, extension_id, numero, nombre, llamada_id, clave, clave_hash, replica, creado_en, vence_en)
VALUES (@id, @usuario_id, sqlc.narg('empresa_id'), @extension_id, @numero, sqlc.narg('nombre'), sqlc.narg('llamada_id'), @clave, @clave_hash,
    @replica, @ahora::timestamptz, @vence_en)
RETURNING *;

-- name: TimbrePorID :one
SELECT * FROM mensajeria.telefono_timbres WHERE id = @id;

-- name: TimbreParaCambiar :one
SELECT * FROM mensajeria.telefono_timbres WHERE id = @id FOR UPDATE;

-- name: CambiarTimbre :one
-- Del estado que espera al nuevo (sonando → contestando, contestando → contestado…). Un final borra la clave.
UPDATE mensajeria.telefono_timbres SET estado = @a::text,
    clave = CASE WHEN @a::text IN ('sonando', 'contestando') THEN clave END,
    terminado_en = CASE WHEN @a::text IN ('sonando', 'contestando') THEN NULL ELSE @ahora::timestamptz END
WHERE id = @id AND estado = ANY(@de::text[])
RETURNING *;

-- name: BorrarTimbresViejos :exec
DELETE FROM mensajeria.telefono_timbres WHERE creado_en < @antes::timestamptz;
