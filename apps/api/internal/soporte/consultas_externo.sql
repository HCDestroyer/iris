-- Cliente de otro servidor Argos (contrato argosisp.md §16) -----------------------

-- name: GuardarClienteExterno :one
INSERT INTO soporte.ticket_cliente_externo (
    ticket_id, servidor_uid, empresa_remota_id, cliente_remoto_id, servidor_nombre, empresa_nombre, codigo, nombre, tipo,
    zona, municipio, telefono, correo, servicio_remoto_id, servicio_codigo, servicio_plan, servicio_estado, leido_en
) VALUES (
    @ticket_id, @servidor_uid, @empresa_remota_id, @cliente_remoto_id, @servidor_nombre, @empresa_nombre, @codigo, @nombre, @tipo,
    @zona, @municipio, @telefono, @correo, @servicio_remoto_id, @servicio_codigo, @servicio_plan, @servicio_estado, @leido_en
)
RETURNING *;

-- name: ClientesExternosDeTickets :many
SELECT * FROM soporte.ticket_cliente_externo WHERE ticket_id = ANY(@tickets::bigint[]);

-- name: ClienteExternoParaActualizar :one
-- Con el ticket ya bloqueado.
SELECT * FROM soporte.ticket_cliente_externo WHERE ticket_id = @ticket_id FOR UPDATE;

-- name: ActualizarClienteExterno :one
-- Refresco: el trío y el id del servicio no cambian nunca.
UPDATE soporte.ticket_cliente_externo SET
    servidor_nombre = @servidor_nombre, empresa_nombre = @empresa_nombre, codigo = @codigo, nombre = @nombre, tipo = @tipo,
    zona = @zona, municipio = @municipio, telefono = @telefono, correo = @correo, servicio_codigo = @servicio_codigo,
    servicio_plan = @servicio_plan, servicio_estado = @servicio_estado, leido_en = @leido_en, updated_at = now()
WHERE ticket_id = @ticket_id AND anonimizado_en IS NULL
RETURNING *;

-- name: TicketsDelClienteExterno :many
-- Los tickets con copia de la misma ficha (el trío completo) leída antes de @leida_antes: los que hay que
-- anonimizar si el dueño dice que ya no existe. Bloqueados en orden de id.
SELECT t.* FROM soporte.tickets t
JOIN soporte.ticket_cliente_externo x ON x.ticket_id = t.id
WHERE x.servidor_uid = @servidor_uid AND x.empresa_remota_id = @empresa_remota_id AND x.cliente_remoto_id = @cliente_remoto_id
  AND x.anonimizado_en IS NULL AND x.leido_en <= @leida_antes
ORDER BY t.id
FOR UPDATE OF t;

-- name: AnonimizarClienteExterno :execrows
UPDATE soporte.ticket_cliente_externo SET
    codigo = NULL, nombre = NULL, tipo = NULL, zona = NULL, municipio = NULL, telefono = NULL, correo = NULL,
    servicio_codigo = NULL, servicio_plan = NULL, servicio_estado = NULL, anonimizado_en = @anonimizado_en, updated_at = now()
WHERE ticket_id = @ticket_id AND anonimizado_en IS NULL;

-- name: FijarContactoTicket :one
-- El contacto copiado del cliente externo cambió (refresco) o se borra (anonimización).
UPDATE soporte.tickets SET contacto_nombre = @contacto_nombre, contacto_telefono = @contacto_telefono, contacto_correo = @contacto_correo,
    version = version + 1, updated_at = now()
WHERE id = @id AND cliente_externo
RETURNING *;
