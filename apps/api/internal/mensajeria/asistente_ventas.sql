-- El asistente de IA vende (.claude/integration/asistente-ventas.md) -----------------------------------

-- name: FijarVentasAsistente :exec
UPDATE mensajeria.asistente_ajustes SET ventas = @ventas, updated_at = now() WHERE id = @id;

-- name: UltimaUbicacionConv :one
-- La última ubicación de WhatsApp (clip → Ubicación) que mandó el cliente en este periodo de la
-- conversación. Solo la que trae coordenadas válidas; nunca se inventan.
SELECT lat::double precision AS lat, lon::double precision AS lon FROM mensajeria.conversacion_mensajes
WHERE conversacion_id = @conversacion_id AND direccion = 'entrante' AND tipo = 'ubicacion'
  AND lat IS NOT NULL AND lon IS NOT NULL AND creado_en >= @desde
ORDER BY seq DESC LIMIT 1;

-- name: ProspectosAsistenteRecientes :one
-- Prospectos que registró el asistente en la empresa en las últimas 24 h (su clave de idempotencia
-- lleva la credencial asistente_ia): el tope por día de la empresa. created_at es la hora de la base.
SELECT count(*)::bigint FROM comercial.prospectos
WHERE coalesce(empresa_id, 0) = @empresa::bigint AND idempotencia LIKE 'asistente_ia:%' AND created_at >= now() - interval '24 hours';

-- name: ProspectoParaVenta :one
-- Lo que el asistente necesita del prospecto de su conversación (nunca su teléfono ni su documento).
-- del_asistente: lo registró el asistente (su clave de idempotencia lleva la credencial asistente_ia);
-- con_manual: tiene una factibilidad de una visita técnica (motor manual), que manda sobre cualquier
-- evaluación automática.
SELECT p.id, p.numero, p.estado, p.version, p.lat, p.lon,
    coalesce(p.idempotencia LIKE 'asistente_ia:%', false)::boolean AS del_asistente,
    EXISTS (SELECT 1 FROM comercial.factibilidades f WHERE f.prospecto_id = p.id AND f.motor = 'manual')::boolean AS con_manual
FROM comercial.prospectos p
WHERE p.id = @id AND coalesce(p.empresa_id, 0) = @empresa::bigint;

-- name: UltimaFactibilidadProspecto :one
-- La última evaluación de la factibilidad del prospecto (la manual manda si es la más reciente).
SELECT resultado, router_id FROM comercial.factibilidades
WHERE prospecto_id = @prospecto_id ORDER BY id DESC LIMIT 1;

-- name: ProspectoRestringidoConv :one
-- Contrato con Argos §3.6 (P2): el prospecto de la conversación se registró desde Argos con sus
-- números y el de la conversación no es el principal.
SELECT (c.prospecto_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM comercial.prospecto_telefonos t WHERE t.prospecto_id = c.prospecto_id)
    AND NOT EXISTS (SELECT 1 FROM comercial.prospecto_telefonos t WHERE t.prospecto_id = c.prospecto_id AND t.principal AND t.numero = c.numero))::boolean
FROM mensajeria.conversaciones c WHERE c.id = @id;
