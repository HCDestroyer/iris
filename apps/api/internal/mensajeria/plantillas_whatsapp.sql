-- Plantillas de WhatsApp por cuenta (contratos/plantillas-whatsapp.md). sqlc: mensajeriabd.

-- name: BloquearCuentaPlantillas :exec
SELECT pg_advisory_xact_lock(hashtextextended('mensajeria.plantillas_whatsapp:' || @waba_id::text, 0));

-- name: InsertarPlantillaWA :one
INSERT INTO mensajeria.plantillas_whatsapp (empresa_id, waba_id, meta_id, nombre, idioma, etiqueta, categoria, estado, motivo, rechazo, calidad,
    formato, componentes, componentes_meta, codigos, parametros, usos, origen, sugerida, enviada_en, sincronizada_en, creada_por)
VALUES (sqlc.narg('empresa_id'), @waba_id, sqlc.narg('meta_id'), @nombre, @idioma, @etiqueta, @categoria, @estado, sqlc.narg('motivo'), sqlc.narg('rechazo'),
    @calidad, @formato, @componentes, sqlc.narg('componentes_meta'), @codigos, @parametros, @usos, @origen, sqlc.narg('sugerida'),
    sqlc.narg('enviada_en'), sqlc.narg('sincronizada_en'), sqlc.narg('creada_por'))
RETURNING *;

-- name: GuardarPlantillaWA :one
UPDATE mensajeria.plantillas_whatsapp
SET meta_id = sqlc.narg('meta_id'), nombre = @nombre, idioma = @idioma, etiqueta = @etiqueta, categoria = @categoria,
    categoria_anterior = sqlc.narg('categoria_anterior'), categoria_cambiada_en = sqlc.narg('categoria_cambiada_en'),
    categoria_proxima = sqlc.narg('categoria_proxima'), categoria_proxima_en = sqlc.narg('categoria_proxima_en'),
    estado = @estado, estado_en = @estado_en, motivo = sqlc.narg('motivo'), rechazo = sqlc.narg('rechazo'), calidad = @calidad,
    pausada_hasta = sqlc.narg('pausada_hasta'), formato = @formato, componentes = @componentes, componentes_meta = sqlc.narg('componentes_meta'),
    codigos = @codigos, parametros = @parametros, usos = @usos, ediciones = @ediciones, enviada_en = sqlc.narg('enviada_en'),
    borrada_en = sqlc.narg('borrada_en'), borrada_por = sqlc.narg('borrada_por'), nombre_libre_en = sqlc.narg('nombre_libre_en'),
    sincronizada_en = sqlc.narg('sincronizada_en'), meta_evento_en = @meta_evento_en, version = version + 1, updated_at = now()
WHERE id = @id
RETURNING *;

-- name: PlantillaWAPorID :one
SELECT * FROM mensajeria.plantillas_whatsapp WHERE id = @id AND coalesce(empresa_id, 0) = @empresa::bigint;

-- name: PlantillaWAParaActualizar :one
SELECT * FROM mensajeria.plantillas_whatsapp WHERE id = @id AND coalesce(empresa_id, 0) = @empresa::bigint FOR UPDATE;

-- name: PlantillasWADeCuenta :many
SELECT * FROM mensajeria.plantillas_whatsapp WHERE waba_id = @waba_id AND coalesce(empresa_id, 0) = @empresa::bigint ORDER BY id FOR UPDATE;

-- name: PlantillaWAPorMeta :one
SELECT * FROM mensajeria.plantillas_whatsapp
WHERE waba_id = @waba_id AND coalesce(empresa_id, 0) = @empresa::bigint
  AND (meta_id = @meta_id OR (meta_id IS NULL AND estado <> 'BORRADOR' AND nombre = @nombre AND idioma = @idioma))
  AND estado <> 'DELETED'
ORDER BY meta_id NULLS LAST, id
LIMIT 1 FOR UPDATE;

-- name: PlantillaWAPorNombre :one
SELECT * FROM mensajeria.plantillas_whatsapp
WHERE waba_id = @waba_id AND coalesce(empresa_id, 0) = @empresa::bigint AND nombre = @nombre AND idioma = @idioma AND estado <> 'DELETED'
FOR UPDATE;

-- name: ListarPlantillasWA :many
SELECT * FROM mensajeria.plantillas_whatsapp p
WHERE coalesce(p.empresa_id, 0) = @empresa::bigint
  AND (@waba_id::text = '' OR p.waba_id = @waba_id::text)
  AND (@categoria::text = '' OR p.categoria = @categoria::text)
  AND (@idioma::text = '' OR p.idioma = @idioma::text)
  AND (@buscar::text = '' OR p.nombre ILIKE '%' || @buscar::text || '%' OR p.etiqueta ILIKE '%' || @buscar::text || '%')
  AND (@grupo::text = ''
       OR (@grupo::text = 'activas' AND p.estado IN ('APPROVED', 'FLAGGED'))
       OR (@grupo::text = 'revision' AND p.estado IN ('PENDING', 'IN_APPEAL', 'BORRADOR'))
       OR (@grupo::text = 'atender' AND (p.estado IN ('REJECTED', 'PAUSED', 'DISABLED', 'LIMIT_EXCEEDED', 'LOCKED')
            OR (p.estado = 'DELETED' AND p.borrada_por = 'meta' AND (cardinality(p.codigos) > 0 OR cardinality(p.usos) > 0))
            OR p.categoria_anterior IS NOT NULL OR p.categoria_proxima IS NOT NULL)))
  AND (@incluir_borradas::boolean OR p.estado <> 'DELETED' OR (p.borrada_por = 'meta' AND (cardinality(p.codigos) > 0 OR cardinality(p.usos) > 0)))
  AND p.id > @despues::bigint
ORDER BY p.id
LIMIT @limite;

-- name: ContarPlantillasWA :one
SELECT
    count(*) FILTER (WHERE estado <> 'DELETED' OR (borrada_por = 'meta' AND (cardinality(codigos) > 0 OR cardinality(usos) > 0)))::bigint AS todas,
    count(*) FILTER (WHERE estado IN ('APPROVED', 'FLAGGED'))::bigint AS activas,
    count(*) FILTER (WHERE estado IN ('PENDING', 'IN_APPEAL', 'BORRADOR'))::bigint AS revision,
    count(*) FILTER (WHERE estado IN ('REJECTED', 'PAUSED', 'DISABLED', 'LIMIT_EXCEEDED', 'LOCKED')
        OR (estado = 'DELETED' AND borrada_por = 'meta' AND (cardinality(codigos) > 0 OR cardinality(usos) > 0))
        OR categoria_anterior IS NOT NULL OR categoria_proxima IS NOT NULL)::bigint AS atender
FROM mensajeria.plantillas_whatsapp
WHERE coalesce(empresa_id, 0) = @empresa::bigint AND (@waba_id::text = '' OR waba_id = @waba_id::text);

-- name: PlantillasWAUsables :many
-- Las que pueden salir: de la empresa dueña, con código, aprobadas en Meta (sin pausa vigente) y, las de
-- marketing, solo con marketing activado.
SELECT * FROM mensajeria.plantillas_whatsapp p
WHERE p.waba_id = @waba_id AND coalesce(p.empresa_id, 0) = @empresa::bigint AND cardinality(p.codigos) > 0 AND p.estado IN ('APPROVED', 'FLAGGED')
  AND (p.pausada_hasta IS NULL OR p.pausada_hasta <= @ahora)
  AND (p.categoria <> 'MARKETING' OR EXISTS (SELECT 1 FROM mensajeria.plantillas_whatsapp_ajustes a WHERE a.empresa_id = @empresa::bigint AND a.marketing_permitido))
ORDER BY p.id;

-- name: PlantillasWAConversacion :many
-- Las que la bandeja ofrece (o muestra deshabilitadas con su motivo): todas las de la cuenta de la
-- empresa dueña que están en Meta (ni borradores ni borradas o archivadas), con o sin código.
SELECT * FROM mensajeria.plantillas_whatsapp p
WHERE p.waba_id = @waba_id AND coalesce(p.empresa_id, 0) = @empresa::bigint
  AND p.estado NOT IN ('BORRADOR', 'DELETED', 'ARCHIVED', 'PENDING_DELETION')
ORDER BY lower(p.etiqueta), p.nombre, p.idioma, p.id;

-- name: PlantillaWADeCuenta :one
SELECT * FROM mensajeria.plantillas_whatsapp WHERE id = @id AND waba_id = @waba_id AND coalesce(empresa_id, 0) = @empresa::bigint;

-- name: PlantillasWACodigoDe :many
SELECT * FROM mensajeria.plantillas_whatsapp
WHERE waba_id = @waba_id AND coalesce(empresa_id, 0) = @empresa::bigint AND @codigo::text = ANY(codigos) AND id <> @excepto
ORDER BY id FOR UPDATE;

-- name: NombreWABloqueado :one
SELECT nombre_libre_en FROM mensajeria.plantillas_whatsapp
WHERE waba_id = @waba_id AND coalesce(empresa_id, 0) = @empresa::bigint AND nombre = @nombre AND estado = 'DELETED' AND nombre_libre_en > @ahora
ORDER BY nombre_libre_en DESC LIMIT 1;

-- name: NombreWAEnUso :one
SELECT EXISTS (SELECT 1 FROM mensajeria.plantillas_whatsapp
    WHERE waba_id = @waba_id AND coalesce(empresa_id, 0) = @empresa::bigint AND nombre = @nombre AND idioma = @idioma AND estado <> 'DELETED' AND id <> @excepto)::boolean;

-- name: NombresWAParecidos :many
SELECT nombre FROM mensajeria.plantillas_whatsapp
WHERE waba_id = @waba_id AND coalesce(empresa_id, 0) = @empresa::bigint AND (nombre = @nombre OR nombre LIKE @nombre || '\_%')
  AND (estado <> 'DELETED' OR nombre_libre_en > @ahora);

-- name: InsertarHistorialPlantillaWA :exec
INSERT INTO mensajeria.plantillas_whatsapp_historial (plantilla_id, tipo, de, a, detalle, origen, actor_id, ocurrido_en)
VALUES (@plantilla_id, @tipo, sqlc.narg('de'), sqlc.narg('a'), @detalle, @origen, sqlc.narg('actor_id'), @ocurrido_en);

-- name: HistorialPlantillaWA :many
SELECT h.*, u.nombre AS actor_nombre
FROM mensajeria.plantillas_whatsapp_historial h
LEFT JOIN nucleo.usuarios u ON u.id = h.actor_id
WHERE h.plantilla_id = @plantilla_id
ORDER BY h.id DESC
LIMIT 100;

-- name: CuentasWADeEmpresa :many
-- Las cuentas (WABA) de las que la empresa es dueña, con sus números activos.
SELECT c.waba_id, k.empresa_id,
       array_agg(c.numero ORDER BY c.avisos_empresa DESC, c.id)::text[] AS numeros,
       array_agg(c.nombre ORDER BY c.avisos_empresa DESC, c.id)::text[] AS nombres,
       k.sincronizada_en, k.resumen, k.error, k.error_en
FROM mensajeria.canales c
JOIN mensajeria.plantillas_whatsapp_cuentas k ON k.waba_id = c.waba_id AND k.empresa_id = @empresa::bigint
WHERE coalesce(c.empresa_id, 0) = @empresa::bigint AND c.activo AND c.desconectado_en IS NULL
GROUP BY c.waba_id, k.empresa_id, k.sincronizada_en, k.resumen, k.error, k.error_en
ORDER BY c.waba_id;

-- name: CanalesDeCuentaWA :many
-- Los números activos de la cuenta que son de la empresa (el de avisos primero): el token para hablar con Meta.
SELECT * FROM mensajeria.canales
WHERE waba_id = @waba_id AND coalesce(empresa_id, 0) = @empresa::bigint AND activo AND desconectado_en IS NULL
ORDER BY avisos_empresa DESC, (tipo_conexion = 'qr'), id;

-- name: CuentaWA :one
SELECT * FROM mensajeria.plantillas_whatsapp_cuentas WHERE waba_id = @waba_id;

-- name: ReclamarCuentaWA :one
-- La dueña de la cuenta: la registra si no tenía (y bloquea la fila hasta el fin de la transacción).
INSERT INTO mensajeria.plantillas_whatsapp_cuentas (waba_id, empresa_id)
VALUES (@waba_id, @empresa::bigint)
ON CONFLICT (waba_id) DO UPDATE SET waba_id = EXCLUDED.waba_id
RETURNING empresa_id;

-- name: ReasignarCuentaWA :exec
UPDATE mensajeria.plantillas_whatsapp_cuentas SET empresa_id = @empresa::bigint, sincronizada_en = NULL, resumen = NULL, error = NULL, error_en = NULL, updated_at = now()
WHERE waba_id = @waba_id;

-- name: ArchivarPlantillasDeOtraDuena :many
-- Al cambiar la dueña de la cuenta: las plantillas de la empresa anterior quedan borradas por el
-- sistema (dejan de contar en los índices únicos de la cuenta y la nueva dueña no las ve). Devuelve los
-- códigos y usos que tenían, para el historial y el evento (y poder deshacerlo).
WITH antes AS (
    SELECT a.id, a.codigos, a.usos FROM mensajeria.plantillas_whatsapp a
    WHERE a.waba_id = @waba_id AND coalesce(a.empresa_id, 0) <> @empresa::bigint AND a.estado <> 'DELETED'
    FOR UPDATE
)
UPDATE mensajeria.plantillas_whatsapp p
SET estado = 'DELETED', estado_en = @ahora, borrada_en = @ahora, borrada_por = 'sistema', codigos = '{}', usos = '{}',
    version = p.version + 1, updated_at = now()
FROM antes
WHERE p.id = antes.id
RETURNING p.id, p.empresa_id, p.waba_id, p.nombre, p.idioma, p.estado, antes.codigos AS codigos_antes, antes.usos AS usos_antes;

-- name: OtraEmpresaUsaWaba :one
-- Un número activo de otra empresa (desconectado por Meta o no: sigue siendo suyo hasta darlo de baja).
SELECT EXISTS (SELECT 1 FROM mensajeria.canales WHERE waba_id = @waba_id AND coalesce(empresa_id, 0) <> @empresa::bigint AND activo)::boolean;

-- name: EstadoCuentaWA :exec
UPDATE mensajeria.plantillas_whatsapp_cuentas
SET sincronizada_en = coalesce(sqlc.narg('sincronizada_en'), sincronizada_en), resumen = coalesce(sqlc.narg('resumen'), resumen),
    error = sqlc.narg('error'), error_en = sqlc.narg('error_en'), updated_at = now()
WHERE waba_id = @waba_id AND empresa_id = @empresa::bigint;

-- name: CuentasWAParaNoche :many
-- Cuentas con un número activo de su dueña que no se sincronizan desde @antes.
SELECT k.waba_id FROM mensajeria.plantillas_whatsapp_cuentas k
WHERE (k.sincronizada_en IS NULL OR k.sincronizada_en < @antes)
  AND (k.error_en IS NULL OR k.error_en < @antes)
  AND EXISTS (SELECT 1 FROM mensajeria.canales c WHERE c.waba_id = k.waba_id AND coalesce(c.empresa_id, 0) = k.empresa_id AND c.activo AND c.desconectado_en IS NULL)
ORDER BY k.waba_id
LIMIT 200;

-- name: RegistrarAvisoMetaPW :execrows
-- Un aviso de Meta sobre una plantilla (se aplica una sola vez aunque llegue por varios números).
INSERT INTO mensajeria.plantillas_whatsapp_avisos_meta (waba_id, meta_id, campo, evento, ocurrido)
VALUES (@waba_id, @meta_id, @campo, @evento, @ocurrido)
ON CONFLICT DO NOTHING;

-- Datos de Argos para las variables (instantánea; nunca se pide a Argos en el envío).

-- name: DatosClienteParaPlantilla :one
SELECT c.nombre, c.codigo, coalesce((SELECT s.plan_nombre FROM integracion.argos_servicios s
        -- El servicio también es de la empresa: un cliente compartido tiene servicios en varias.
        WHERE s.id = sqlc.narg('servicio_id')::bigint AND s.cliente_id = c.id AND s.empresa_id = @empresa_id), '')::text AS plan
FROM integracion.argos_clientes c
-- El cliente es de la empresa: la suya, una de sus empresas (compartido) o sin servicios, como en Argos.
WHERE c.id = @cliente_id AND (c.empresa_id = @empresa_id OR @empresa_id = ANY (c.empresas) OR c.sin_servicios);

-- name: NombreEmpresaParaPlantilla :one
SELECT coalesce((SELECT nombre FROM nucleo.empresas WHERE id = @empresa_id::bigint), '')::text;

-- name: PrestatariasDeCuentaWA :many
-- Las empresas a las que se prestan números de la cuenta (usan sus plantillas, §15.3).
SELECT DISTINCT e.id, e.nombre, p.usos
FROM mensajeria.canal_prestamos p
JOIN mensajeria.canales c ON c.id = p.canal_id
JOIN nucleo.empresas e ON e.id = p.empresa_id
JOIN mensajeria.plantillas_whatsapp_cuentas k ON k.waba_id = c.waba_id AND k.empresa_id = coalesce(c.empresa_id, 0)
WHERE c.waba_id = @waba_id AND k.empresa_id = @empresa::bigint AND p.activo
ORDER BY e.nombre;

-- name: AjustesPlantillasWA :one
SELECT * FROM mensajeria.plantillas_whatsapp_ajustes WHERE empresa_id = @empresa_id;

-- name: GuardarAjustesPlantillasWA :one
INSERT INTO mensajeria.plantillas_whatsapp_ajustes (empresa_id, marketing_permitido)
VALUES (@empresa_id, @marketing_permitido)
ON CONFLICT (empresa_id) DO UPDATE
SET marketing_permitido = EXCLUDED.marketing_permitido, version = mensajeria.plantillas_whatsapp_ajustes.version + 1, updated_at = now()
RETURNING *;

-- name: PurgarAvisosMetaPW :execrows
-- Los avisos de Meta ya aplicados se guardan 30 días (para descartar repetidos).
DELETE FROM mensajeria.plantillas_whatsapp_avisos_meta WHERE recibido_en < @antes;

-- name: EventosMetaDeCuentaPW :many
-- Foto del último aviso de Meta aplicado en cada plantilla de la cuenta, antes de leer Meta.
SELECT id, meta_evento_en, version FROM mensajeria.plantillas_whatsapp WHERE waba_id = @waba_id AND coalesce(empresa_id, 0) = @empresa::bigint;

-- name: PlantillasWAParaArgos :many
-- Lo que Argos lee de una empresa (contrato 0.13.0 §6.7, B32), por páginas (id > @despues): las
-- plantillas con el uso avisos (o sin usos, las de antes) que esa empresa puede usar. Las de las cuentas
-- de las que es dueña con un número suyo activo y conectado en esa cuenta, y las de la cuenta del número
-- prestado activo que la empresa marcó como su número de avisos (con el uso avisos); nunca las de un
-- préstamo sin el uso avisos. Sin borradores ni borradas, y las de marketing solo con marketing
-- activado por la dueña. empresa_duena: la empresa dueña de la cuenta (0 = sin empresa), para la ruta
-- del panel (0.16.1): la ficha se ve con esa empresa activa.
SELECT p.id, p.nombre, p.idioma, p.categoria, p.estado, p.codigos, p.componentes,
       coalesce(p.empresa_id, 0)::bigint AS empresa_duena
FROM mensajeria.plantillas_whatsapp p
WHERE p.id > @despues::bigint
  AND p.estado NOT IN ('BORRADOR', 'DELETED', 'ARCHIVED', 'PENDING_DELETION')
  AND (cardinality(p.usos) = 0 OR 'avisos' = ANY (p.usos))
  AND (p.categoria <> 'MARKETING' OR EXISTS (SELECT 1 FROM mensajeria.plantillas_whatsapp_ajustes a
                                            WHERE a.empresa_id = coalesce(p.empresa_id, 0) AND a.marketing_permitido))
  AND ((coalesce(p.empresa_id, 0) = @empresa::bigint
        AND EXISTS (SELECT 1 FROM mensajeria.canales ca
                    WHERE ca.waba_id = p.waba_id AND coalesce(ca.empresa_id, 0) = @empresa::bigint AND ca.activo AND ca.desconectado_en IS NULL))
       OR EXISTS (SELECT 1 FROM mensajeria.canal_prestamos cp JOIN mensajeria.canales ca ON ca.id = cp.canal_id
                  WHERE cp.empresa_id = @empresa::bigint AND cp.activo AND cp.avisos_empresa AND 'avisos' = ANY (cp.usos)
                    AND ca.activo AND ca.desconectado_en IS NULL AND ca.waba_id = p.waba_id
                    AND coalesce(ca.empresa_id, 0) = coalesce(p.empresa_id, 0)))
ORDER BY p.id
LIMIT @limite;

-- name: EsIntegracionArgos :one
-- El usuario es el de la integración de Argos (rol de sistema integracion_argos), no otra integración.
SELECT EXISTS (SELECT 1 FROM nucleo.usuarios_roles ur JOIN nucleo.roles r ON r.id = ur.rol_id
               WHERE ur.usuario_id = @usuario_id AND r.codigo = 'integracion_argos' AND r.sistema)::boolean;
