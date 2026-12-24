-- +goose Up
-- Horas fantasma: hasta ahora, quitar el técnico o reabrir una orden la devolvía a pendiente sin
-- borrar programada_inicio y programada_fin, y la ficha, la lista y el mes mostraban una visita
-- que no existe en la agenda. Desde esta versión los casos de uso las borran; aquí se limpian
-- las que ya quedaron: órdenes pendientes con hora y sin técnico, o sin cita en agenda.citas
-- (la ventana vive en la cita, así que no queda nada más). Sube la versión (un formulario abierto
-- con la versión vieja recibe 409) y avisa al teléfono del técnico por su feed de cambios.
WITH limpiadas AS (
    UPDATE campo.ordenes o
    SET programada_inicio = NULL, programada_fin = NULL, version = o.version + 1, updated_at = now()
    WHERE o.estado = 'pendiente'
      AND (o.programada_inicio IS NOT NULL OR o.programada_fin IS NOT NULL)
      AND (o.tecnico_id IS NULL OR NOT EXISTS (SELECT 1 FROM agenda.citas c WHERE c.orden_id = o.id))
    RETURNING o.id, o.tecnico_id
)
INSERT INTO campo.orden_cambios (tecnico_id, orden_id, tipo)
SELECT tecnico_id, id, 'reprogramada' FROM limpiadas WHERE tecnico_id IS NOT NULL ORDER BY id;

-- +goose Down
-- No se recuperan: la hora que tenía cada orden queda en auditoria.cambios y en su historial.
SELECT 1;
