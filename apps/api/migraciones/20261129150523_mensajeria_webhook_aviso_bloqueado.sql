-- +goose Up
-- Contrato con Argos 0.15.1 §6.6 (bloque C de §10.15): el webhook aviso.bloqueado va a Argos por la
-- cola de webhooks de mensajería. Conserva todos los eventos que ya estaban.
ALTER TABLE mensajeria.webhooks_salida
    DROP CONSTRAINT webhooks_salida_evento_check,
    ADD CONSTRAINT webhooks_salida_evento_check CHECK (evento IN ('aviso.entregado', 'aviso.fallido', 'aviso.bloqueado',
        'contacto.baja', 'prospecto.estado_cambiado', 'cuadrilla.creada', 'cuadrilla.actualizada', 'tecnico.argos_vinculado',
        'tecnico.argos_desvinculado', 'ticket.estado_cambiado', 'ticket.respondido', 'solicitud_servicio.estado_cambiado',
        'corte_manual.estado_cambiado'));

-- +goose Down
DELETE FROM mensajeria.webhooks_salida WHERE evento = 'aviso.bloqueado';
ALTER TABLE mensajeria.webhooks_salida
    DROP CONSTRAINT webhooks_salida_evento_check,
    ADD CONSTRAINT webhooks_salida_evento_check CHECK (evento IN ('aviso.entregado', 'aviso.fallido', 'contacto.baja',
        'prospecto.estado_cambiado', 'cuadrilla.creada', 'cuadrilla.actualizada', 'tecnico.argos_vinculado',
        'tecnico.argos_desvinculado', 'ticket.estado_cambiado', 'ticket.respondido', 'solicitud_servicio.estado_cambiado',
        'corte_manual.estado_cambiado'));
