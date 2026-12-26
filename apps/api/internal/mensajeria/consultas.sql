-- Mensajería (contrato Iris ↔ ArgosISP 0.6.0 §6). sqlc: mensajeriabd.

-- Canales -------------------------------------------------------------------------------------

-- name: CanalPorID :one
SELECT * FROM mensajeria.canales WHERE id = $1;

-- name: CanalPorIDParaActualizar :one
SELECT * FROM mensajeria.canales WHERE id = $1 FOR UPDATE;

-- name: ListarCanales :many
SELECT * FROM mensajeria.canales
WHERE (@todas::boolean OR coalesce(empresa_id, 0) = ANY(@empresas::bigint[]))
ORDER BY id;

-- name: CanalesActivosDeEmpresas :many
SELECT * FROM mensajeria.canales
WHERE activo AND (@todas::boolean OR coalesce(empresa_id, 0) = ANY(@empresas::bigint[]))
ORDER BY id;

-- name: SiguienteIDCanal :one
SELECT nextval(pg_get_serial_sequence('mensajeria.canales', 'id'))::bigint;

-- name: InsertarCanal :one
INSERT INTO mensajeria.canales (id, empresa_id, tipo, canal, nombre, numero, phone_number_id, waba_id,
    credenciales_cifradas, plantillas, creado_por, usos, avisos_empresa, cola_id,
    token_guardado_en, app_secret_guardado_en, verify_token_guardado_en)
OVERRIDING SYSTEM VALUE
VALUES (@id, @empresa_id, @tipo, @canal, @nombre, @numero, @phone_number_id, @waba_id,
    @credenciales_cifradas, @plantillas, @creado_por, @usos::text[], @avisos_empresa, sqlc.narg('cola_id'),
    @guardado_en, @guardado_en, @guardado_en)
RETURNING *;

-- name: ActualizarCanal :one
-- Cuándo se guardó cada credencial; un verify token nuevo obliga a verificar otra vez en Meta y
-- un token, phone_number_id o número nuevos dejan el número sin probar (§1.1).
UPDATE mensajeria.canales
SET nombre = @nombre, numero = @numero, phone_number_id = @phone_number_id, waba_id = @waba_id,
    credenciales_cifradas = @credenciales_cifradas, plantillas = @plantillas,
    token_guardado_en = CASE WHEN @cambio_token::boolean THEN @ahora ELSE token_guardado_en END,
    app_secret_guardado_en = CASE WHEN @cambio_app_secret::boolean THEN @ahora ELSE app_secret_guardado_en END,
    verify_token_guardado_en = CASE WHEN @cambio_verify_token::boolean THEN @ahora ELSE verify_token_guardado_en END,
    webhook_verificado_en = CASE WHEN @cambio_verify_token::boolean THEN NULL ELSE webhook_verificado_en END,
    ultimo_estado = CASE WHEN @limpiar_prueba::boolean THEN NULL ELSE ultimo_estado END,
    ultimo_detalle = CASE WHEN @limpiar_prueba::boolean THEN NULL ELSE ultimo_detalle END,
    ultima_prueba_en = CASE WHEN @limpiar_prueba::boolean THEN NULL ELSE ultima_prueba_en END,
    rechazado_por_envio = CASE WHEN @limpiar_prueba::boolean THEN false ELSE rechazado_por_envio END,
    version = version + 1, updated_at = now()
WHERE id = @id
RETURNING *;

-- name: FijarCanalActivo :one
UPDATE mensajeria.canales SET activo = @activo, version = version + 1, updated_at = now()
WHERE id = @id
RETURNING *;

-- name: RegistrarPruebaCanal :one
-- Resultado de POST /canales/{id}/probar (no sube version: no es una edición).
UPDATE mensajeria.canales
SET ultima_prueba_en = @probado_en, ultimo_estado = @estado, ultimo_detalle = sqlc.narg('detalle'), rechazado_por_envio = false
WHERE id = @id
RETURNING *;

-- name: MarcarCanalRechazadoPorEnvio :exec
-- Meta rechazó un envío por el token o los permisos: el número queda marcado sin esperar a «Probar».
UPDATE mensajeria.canales
SET ultima_prueba_en = @ahora, ultimo_estado = @estado, ultimo_detalle = @detalle, rechazado_por_envio = true
WHERE id = @id;

-- name: LimpiarRechazoPorEnvio :one
-- Meta aceptó un envío: si la marca la puso un envío rechazado, el número vuelve a conectado. No
-- toca lo que dijo «Probar». Sin fila: no había nada que limpiar.
UPDATE mensajeria.canales
SET ultima_prueba_en = @ahora, ultimo_estado = 'conectado', ultimo_detalle = NULL, rechazado_por_envio = false
WHERE id = @id AND rechazado_por_envio
RETURNING empresa_id;

-- name: MarcarWebhookVerificado :exec
UPDATE mensajeria.canales SET webhook_verificado_en = @verificado_en WHERE id = @id;

-- name: MarcarWebhookRecibido :exec
-- Último webhook firmado de Meta, con precisión de 1 minuto (no escribe la fila en cada mensaje).
UPDATE mensajeria.canales SET ultimo_mensaje_en = sqlc.arg(recibido_en)::timestamptz
WHERE id = sqlc.arg(id) AND (ultimo_mensaje_en IS NULL OR ultimo_mensaje_en < sqlc.arg(recibido_en)::timestamptz - '1 minute'::interval);

-- name: PausarCanal :exec
UPDATE mensajeria.canales SET pausado_hasta = @pausado_hasta, updated_at = now() WHERE id = @id;

-- Consentimientos -----------------------------------------------------------------------------

-- name: ConsentimientoPorClave :one
SELECT * FROM mensajeria.consentimientos WHERE registrado_por = @registrado_por::bigint AND idempotency_key = @idempotency_key::text;

-- name: ConsentimientoPorHecho :one
SELECT * FROM mensajeria.consentimientos
WHERE empresa_id = @empresa_id AND cliente_id = @cliente_id AND canal = @canal
  AND telefono IS NOT DISTINCT FROM sqlc.narg('telefono')::text
  AND ocurrido_en = @ocurrido_en AND estado = @estado AND origen = @origen;

-- name: InsertarConsentimiento :one
INSERT INTO mensajeria.consentimientos (empresa_id, cliente_id, canal, telefono, estado, origen, ocurrido_en,
    registrado_por, idempotency_key, hash_peticion, entrante_id)
VALUES (@empresa_id, @cliente_id, @canal, sqlc.narg('telefono'), @estado, @origen, @ocurrido_en, @registrado_por,
    @idempotency_key, @hash_peticion, @entrante_id)
ON CONFLICT DO NOTHING
RETURNING *;

-- name: BloquearConsentimientos :exec
-- Serializa los registros de un mismo cliente y canal (el vigente se calcula después).
SELECT pg_advisory_xact_lock(hashtextextended('mensajeria.consentimiento:' || @empresa_id::bigint || ':' || @cliente_id::bigint || ':' || @canal::text, 0));

-- name: ConsentimientoVigente :one
-- El de ocurrido_en más reciente; a igual ocurrido_en, la baja manda. Solo el del cliente (sin número).
SELECT * FROM mensajeria.consentimientos
WHERE empresa_id = @empresa_id AND cliente_id = @cliente_id AND canal = @canal AND telefono IS NULL
ORDER BY ocurrido_en DESC, (estado = 'baja') DESC, id DESC
LIMIT 1;

-- name: ConsentimientoVigenteNumero :one
-- El permiso de un número de contacto del cliente (§6.4, A42), con la misma regla.
SELECT * FROM mensajeria.consentimientos
WHERE empresa_id = @empresa_id AND cliente_id = @cliente_id AND canal = @canal AND telefono = @telefono::text
ORDER BY ocurrido_en DESC, (estado = 'baja') DESC, id DESC
LIMIT 1;

-- Avisos --------------------------------------------------------------------------------------

-- name: AvisoPorClave :one
SELECT * FROM mensajeria.avisos WHERE usuario_id = @usuario_id::bigint AND idempotency_key = @idempotency_key::text;

-- name: AvisoPorID :one
SELECT * FROM mensajeria.avisos WHERE id = $1;

-- name: AvisoParaActualizar :one
SELECT * FROM mensajeria.avisos WHERE id = $1 FOR UPDATE;

-- name: AvisoPorProveedor :one
SELECT * FROM mensajeria.avisos WHERE canal_id = @canal_id AND proveedor_id = @proveedor_id FOR UPDATE;

-- name: InsertarAviso :one
INSERT INTO mensajeria.avisos (id, empresa_id, cliente_id, servicio_id, plantilla, variables, canal_preferido,
    prioridad, origen, estado, motivo, canal, canal_id, remitente, destino, usuario_id, token_id,
    idempotency_key, hash_peticion, vence_en, programado_en, finalizado_en, created_at, orden_id, detalle,
    canales_permitidos, suscripcion_id, recordatorio)
VALUES (@id, @empresa_id, @cliente_id, @servicio_id, @plantilla, @variables, @canal_preferido,
    @prioridad, @origen, @estado, @motivo, @canal, @canal_id, @remitente, @destino, @usuario_id, @token_id,
    @idempotency_key, @hash_peticion, @vence_en, @programado_en, @finalizado_en, @creado_en, sqlc.narg(orden_id), sqlc.narg(detalle),
    sqlc.narg(canales_permitidos)::text[], sqlc.narg(suscripcion_id)::bigint, sqlc.narg(recordatorio)::jsonb)
ON CONFLICT DO NOTHING
RETURNING *;

-- name: BloquearAvisosCliente :exec
-- Serializa la cuenta del límite diario de un cliente.
SELECT pg_advisory_xact_lock(hashtextextended('mensajeria.aviso:' || @empresa_id::bigint || ':' || @cliente_id::bigint, 0));

-- name: ContarAvisosDelDia :one
-- Avisos automáticos del cliente desde el inicio del día (los bloqueados no cuentan).
SELECT count(*)::bigint FROM mensajeria.avisos
WHERE empresa_id = @empresa_id AND cliente_id = @cliente_id AND created_at >= @desde AND estado <> 'bloqueado'
  AND aviso_padre_id IS NULL;

-- name: BloquearRemitente :exec
SELECT pg_advisory_xact_lock(hashtextextended('mensajeria.remitente:' || @remitente::text, 0));

-- name: EnviadosRecientes :many
-- Envíos del remitente en la última ventana (límite por minuto), del más viejo al más nuevo.
SELECT enviado_en::timestamptz FROM mensajeria.avisos
WHERE remitente = @remitente::text AND enviado_en > @desde::timestamptz
ORDER BY enviado_en;

-- name: MarcarEnviado :one
UPDATE mensajeria.avisos
SET proveedor_id = @proveedor_id, enviado_en = @enviado_en, intentos = intentos + 1, updated_at = now()
WHERE id = @id
RETURNING *;

-- name: ReservarEnvio :exec
-- El envío está en curso (cuenta para el límite por minuto del remitente).
UPDATE mensajeria.avisos SET enviado_en = @enviado_en, updated_at = now() WHERE id = @id;

-- name: ContarIntento :exec
-- Un intento que el canal no aceptó: libera la reserva.
UPDATE mensajeria.avisos SET intentos = intentos + 1, enviado_en = NULL, updated_at = now() WHERE id = @id;

-- name: MarcarEntregado :one
UPDATE mensajeria.avisos
SET estado = 'entregado', entregado_en = @entregado_en, leido_en = coalesce(leido_en, @leido_en),
    finalizado_en = now(), updated_at = now()
WHERE id = @id
RETURNING *;

-- name: MarcarLeido :one
UPDATE mensajeria.avisos SET leido_en = @leido_en, updated_at = now() WHERE id = @id RETURNING *;

-- name: MarcarFallido :one
UPDATE mensajeria.avisos
SET estado = 'fallido', motivo = @motivo, detalle = @detalle, canal = coalesce(canal, @canal),
    finalizado_en = now(), updated_at = now()
WHERE id = @id
RETURNING *;

-- name: MarcarBloqueadoEnCola :one
-- Un aviso auto que nunca salió se quedó sin canal antes del primer envío (0.15.1 §6.6,
-- aviso.bloqueado): queda bloqueado con canal_no_disponible y Argos lo reenvía por sus canales.
UPDATE mensajeria.avisos
SET estado = 'bloqueado', motivo = @motivo, detalle = @detalle, finalizado_en = now(), updated_at = now()
WHERE id = @id AND estado = 'en_cola'
RETURNING *;

-- name: AvisosSinConfirmar :many
-- En cola desde antes de @antes (sin acuse del canal): se dan por agotados.
SELECT id FROM mensajeria.avisos WHERE estado = 'en_cola' AND created_at < @antes ORDER BY created_at LIMIT 200;

-- name: ClientesAvisadosEn :many
-- Clientes a los que se avisó desde un canal a un número (bajas por chat). Sin las copias a
-- contactos (§3.5): la baja de un contacto es solo por número, nunca la del titular.
SELECT DISTINCT empresa_id, cliente_id FROM mensajeria.avisos
WHERE canal_id = @canal_id AND destino = @destino AND aviso_padre_id IS NULL
ORDER BY empresa_id, cliente_id;

-- Entrantes (Meta) ---------------------------------------------------------------------------

-- name: InsertarEntrante :one
INSERT INTO mensajeria.entrantes (canal_id, hash_cuerpo, payload)
VALUES (@canal_id, @hash_cuerpo, @payload)
ON CONFLICT (canal_id, hash_cuerpo) DO NOTHING
RETURNING id;

-- name: EntranteParaProcesar :one
SELECT * FROM mensajeria.entrantes WHERE id = $1 FOR UPDATE;

-- name: MarcarEntrante :exec
UPDATE mensajeria.entrantes SET procesado_en = @procesado_en, error = @error, intentos = intentos + 1 WHERE id = @id;

-- name: EntrantesPendientes :many
SELECT id FROM mensajeria.entrantes WHERE procesado_en IS NULL AND created_at < @antes ORDER BY id LIMIT 200;

-- Webhooks hacia Argos -------------------------------------------------------------------------

-- name: InsertarWebhookSalida :exec
-- proximo_intento con el reloj del módulo (no el now() de la base): el despacho compara contra ese
-- mismo reloj, y en las pruebas es fijo.
-- 0.14.0 §6.6: un conector de origen ya reemplazado por el activo de la misma instancia de Argos (una
-- reconexión con el evento aún en el outbox) pasa al activo.
INSERT INTO mensajeria.webhooks_salida (id, evento, empresa_id, payload, ocurrido_en, proximo_intento, conector_origen, carga_id)
VALUES (@id, @evento, @empresa_id, @payload, @ocurrido_en, @proximo_intento,
        coalesce((SELECT a.id FROM integracion.conectores a
                  WHERE a.sistema = 'argosisp' AND a.estado = 'activo' AND a.id <> sqlc.narg(conector_origen)::bigint
                    AND integracion.misma_instancia_argos(a.id, sqlc.narg(conector_origen)::bigint)
                  ORDER BY a.id DESC LIMIT 1), sqlc.narg(conector_origen)::bigint),
        sqlc.narg(carga_id))
ON CONFLICT (id) DO NOTHING;

-- name: WebhooksPorEnviar :many
SELECT * FROM mensajeria.webhooks_salida
WHERE estado = 'pendiente' AND proximo_intento <= @ahora
ORDER BY proximo_intento
LIMIT @limite
FOR UPDATE SKIP LOCKED;

-- name: ReservarWebhook :exec
-- Un despacho lo toma: nadie más lo intenta en los próximos 5 min (si el proceso cae, se retoma).
UPDATE mensajeria.webhooks_salida SET proximo_intento = @hasta, updated_at = now() WHERE id = @id;

-- name: WebhooksVencidos :many
-- Con el mismo proximo_intento, en el orden del outbox (id UUID v7): un desvinculado sale antes que el
-- vinculado que lo espera, en la misma corrida.
SELECT id FROM mensajeria.webhooks_salida
WHERE estado = 'pendiente' AND proximo_intento <= @ahora
ORDER BY proximo_intento, id
LIMIT @limite;

-- name: WebhookParaEnviar :one
SELECT * FROM mensajeria.webhooks_salida WHERE id = $1 AND estado = 'pendiente' FOR UPDATE SKIP LOCKED;

-- name: ResultadoWebhook :exec
UPDATE mensajeria.webhooks_salida
SET estado = @estado, intentos = intentos + 1, proximo_intento = @proximo_intento, ultimo_error = @ultimo_error,
    conector_id = @conector_id, entregado_en = @entregado_en, updated_at = now()
WHERE id = @id;

-- name: WebhookPorID :one
SELECT * FROM mensajeria.webhooks_salida WHERE id = $1;

-- Datos de otros módulos (solo lectura) --------------------------------------------------------

-- name: ConectorArgosParaWebhooks :one
-- El conector Argos activo con su receptor (§6.6) y sus contratos (el acordado: conector.ContratoAcordado).
-- firma_v2: Argos declaró capacidades.firma_v2 (0.19.0 §1.6): Iris firma con v1 y v2.
SELECT id, contrato_remoto, contrato_informado, webhook_salida_url, webhook_salida_secreto_cifrado, empresas, coalesce(alcance_global, false)::boolean AS alcance_global,
    coalesce(capacidades_firma_v2, false)::boolean AS firma_v2
FROM integracion.conectores WHERE sistema = 'argosisp' AND estado = 'activo';

-- name: CuentasParaBienvenida :many
-- Cuentas para pagar de la bienvenida (contrato 0.9.0 §12.5): de la instantánea de Argos (§7.8), solo
-- activas, de la empresa del servicio, en GTQ y con titular; una recién cambiada (24 h) solo si la
-- confirmó un admin de Iris.
SELECT id, banco_nombre, numero, titular, tipo FROM integracion.argos_cuentas_bancarias
WHERE empresa_id = @empresa_id AND activa AND moneda = 'GTQ' AND coalesce(btrim(titular), '') <> ''
  AND (cambiada_en IS NULL OR cambiada_en < @hace24h OR confirmada_en >= cambiada_en)
ORDER BY banco_nombre, id
LIMIT 5;

-- name: OrdenDeServicioParaAviso :one
-- La orden de Iris del `origen` de un aviso (§6.2): existe y es de ese servicio.
SELECT id FROM campo.ordenes WHERE id = @id AND servicio_id = @servicio_id;

-- Enlace de un solo uso para cambiar el Wi-Fi (0.9.0 §12.4, B14) ----------------------------------

-- name: VerificacionParaWifi :one
-- La última verificación que coincidió en esta conversación para este cliente, de menos de @desde y
-- sin un enlace (una verificación vale para un solo cambio).
SELECT v.id, v.creada_en FROM mensajeria.asistente_verificaciones v
WHERE v.conversacion_id = @conversacion_id AND v.cliente_id = @cliente_id AND v.resultado = 'coincide' AND v.creada_en >= @desde
  AND NOT EXISTS (SELECT 1 FROM mensajeria.enlaces_wifi e WHERE e.verificacion_id = v.id)
ORDER BY v.creada_en DESC LIMIT 1;

-- name: CrearEnlaceWifi :one
INSERT INTO mensajeria.enlaces_wifi (id, huella, empresa_id, conversacion_id, cliente_id, servicio_id, verificacion_id, metodo, verificado_en, vence_en,
    token_cifrado)
VALUES (@id, @huella, sqlc.narg(empresa_id), @conversacion_id, @cliente_id, @servicio_id, @verificacion_id, @metodo, @verificado_en, @vence_en,
    @token_cifrado)
RETURNING *;

-- name: EnlaceWifiVigente :one
SELECT * FROM mensajeria.enlaces_wifi WHERE huella = @huella AND usado_en IS NULL AND vence_en > @ahora;

-- name: UsarEnlaceWifi :one
-- Un solo uso: solo el primero que llega lo toma (los demás no ven fila).
UPDATE mensajeria.enlaces_wifi SET usado_en = @ahora, token_cifrado = NULL
WHERE huella = @huella AND usado_en IS NULL AND vence_en > @ahora
RETURNING *;

-- name: FijarCambioEnlaceWifi :exec
UPDATE mensajeria.enlaces_wifi SET cambio_id = @cambio_id WHERE id = @id;

-- name: ClienteDeConversacion :one
SELECT cliente_id FROM mensajeria.conversaciones WHERE id = @id;

-- name: TokenEnlaceWifiParaEnviar :one
-- El último enlace vigente de la conversación (para poner el token al mandar el mensaje a Meta).
SELECT id, token_cifrado FROM mensajeria.enlaces_wifi
WHERE conversacion_id = @conversacion_id AND usado_en IS NULL AND vence_en > @ahora AND token_cifrado IS NOT NULL
ORDER BY created_at DESC LIMIT 1;

-- name: PurgarTokensEnlaceWifi :exec
UPDATE mensajeria.enlaces_wifi SET token_cifrado = NULL WHERE token_cifrado IS NOT NULL AND vence_en <= @ahora;

-- name: ContarAvisosNumeroDelDia :one
-- Avisos a un número en la empresa desde el inicio del día (los bloqueados no cuentan), originales y
-- copias: el mismo límite diario que un cliente para el número de un contacto (§6.5).
SELECT count(*)::bigint FROM mensajeria.avisos
WHERE empresa_id = @empresa_id AND destino = @destino::text AND created_at >= @desde AND estado <> 'bloqueado';

-- name: BloquearAvisosNumero :exec
-- Serializa la cuenta del límite diario de un número de contacto.
SELECT pg_advisory_xact_lock(hashtextextended('mensajeria.aviso_numero:' || @empresa_id::bigint || ':' || @destino::text, 0));

-- name: DesvinculadoAnteriorSinEntregar :one
-- 0.14.0 §6.6: el vinculado de un técnico no sale hasta el 2xx del desvinculado anterior del mismo
-- id_externo (el que lo liberó, de otro técnico) ni del desvinculado anterior del mismo técnico
-- (M-3: cambió su id_externo; mismo cambio, versión menor), aunque haya agotado sus reintentos
-- (POST …/webhooks-salida/{id}/reenviar lo vuelve a mandar).
-- También los que siguen en el outbox sin publicar (el relay falló y quedaron en backoff).
SELECT (EXISTS (
    SELECT 1 FROM mensajeria.webhooks_salida d
    WHERE d.evento = 'tecnico.argos_desvinculado' AND d.estado IN ('pendiente', 'agotado')
      AND ((d.payload->>'id_externo' = @id_externo::text AND d.created_at < @antes)
        OR ((d.payload->>'usuario_id')::bigint = @usuario_id::bigint AND (d.payload->>'version')::int < @version::int))
) OR EXISTS (
    SELECT 1 FROM integracion.outbox o
    WHERE o.evento = 'tecnico.argos_desvinculado' AND o.publicado_en IS NULL
      AND ((o.payload->>'id_externo' = @id_externo::text AND o.id < @evento_id::uuid)
        OR ((o.payload->>'usuario_id')::bigint = @usuario_id::bigint AND (o.payload->>'version')::int < @version::int))
))::boolean;

-- name: DesvinculadoAnteriorFallido :one
-- El desvinculado del que depende el vinculado ya no va a salir solo: su webhook agotó los reintentos
-- o el relay no lo pudo publicar (outbox con fallido_en). Mismas reglas de dependencia que arriba.
SELECT (EXISTS (
    SELECT 1 FROM mensajeria.webhooks_salida d
    WHERE d.evento = 'tecnico.argos_desvinculado' AND d.estado = 'agotado'
      AND ((d.payload->>'id_externo' = @id_externo::text AND d.created_at < @antes)
        OR ((d.payload->>'usuario_id')::bigint = @usuario_id::bigint AND (d.payload->>'version')::int < @version::int))
) OR EXISTS (
    SELECT 1 FROM integracion.outbox o
    WHERE o.evento = 'tecnico.argos_desvinculado' AND o.publicado_en IS NULL AND o.fallido_en IS NOT NULL
      AND ((o.payload->>'id_externo' = @id_externo::text AND o.id < @evento_id::uuid)
        OR ((o.payload->>'usuario_id')::bigint = @usuario_id::bigint AND (o.payload->>'version')::int < @version::int))
))::boolean;

-- name: AgotarWebhook :exec
-- El vinculado que espera un desvinculado que no saldrá (o pasadas 24 h): agotado a la vista, para
-- reenviarlo (POST …/reenviar) cuando su dependencia se resuelva.
UPDATE mensajeria.webhooks_salida SET estado = 'agotado', ultimo_error = @ultimo_error, updated_at = now()
WHERE id = @id AND estado = 'pendiente';

-- name: WebhookParaReenviar :one
SELECT * FROM mensajeria.webhooks_salida WHERE id = $1 FOR UPDATE;

-- name: ReenviarWebhookSalida :one
-- Un agotado vuelve a la cola con sus intentos en cero (acción de una persona, auditada).
UPDATE mensajeria.webhooks_salida
SET estado = 'pendiente', intentos = 0, proximo_intento = @proximo_intento, ultimo_error = NULL, updated_at = now()
WHERE id = @id AND estado = 'agotado'
RETURNING *;

-- name: PostergarWebhook :exec
-- Espera sin gastar un intento (otro webhook del que depende aún no tuvo su 2xx).
UPDATE mensajeria.webhooks_salida SET proximo_intento = @proximo_intento, ultimo_error = @ultimo_error, updated_at = now() WHERE id = @id;
-- name: AvisoSistemaExiste :one
-- Un aviso que pidió el sistema (sin usuario) con esa clave (el aviso de una falla general: uno por
-- cliente, incidente y tipo, aunque el evento llegue dos veces).
SELECT EXISTS (SELECT 1 FROM mensajeria.avisos WHERE usuario_id IS NULL AND idempotency_key = @idempotency_key::text)::boolean;
