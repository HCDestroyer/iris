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
    servicio_plan = @servicio_plan, servicio_estado = @servicio_estado, leido_en = @leido_en,
    fuera_de_empresa_en = NULL, updated_at = now()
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
    servicio_codigo = NULL, servicio_plan = NULL, servicio_estado = NULL, anonimizado_en = @anonimizado_en,
    fuera_de_empresa_en = NULL, updated_at = now()
WHERE ticket_id = @ticket_id AND anonimizado_en IS NULL;

-- name: MarcarFueraDeEmpresa :execrows
-- La ficha existe, pero ya no en esa empresa. Una copia leída después de empezar esa consulta no se marca.
UPDATE soporte.ticket_cliente_externo SET fuera_de_empresa_en = @fuera_de_empresa_en, updated_at = now()
WHERE ticket_id = @ticket_id AND anonimizado_en IS NULL AND leido_en <= @fuera_de_empresa_en;

-- name: FijarContactoTicket :one
-- El contacto copiado del cliente externo cambió (refresco) o se borra (anonimización).
UPDATE soporte.tickets SET contacto_nombre = @contacto_nombre, contacto_telefono = @contacto_telefono, contacto_correo = @contacto_correo,
    version = version + 1, updated_at = now()
WHERE id = @id AND cliente_externo
RETURNING *;

-- name: TicketTieneOrdenes :one
SELECT EXISTS (SELECT 1 FROM campo.ordenes WHERE ticket_id = @ticket_id::bigint);

-- name: BorrarDestinatariosTicket :many
-- Anonimización: las direcciones a las que se le escribió, menos la que una persona puso a mano
-- (@conservar). La fila queda (a qué ticket, qué día y si salió); una pendiente ya no se envía.
UPDATE soporte.correos_salientes c SET destinatario = '',
    ultimo_error = CASE WHEN strpos(lower(c.ultimo_error), lower(v.destinatario)) > 0 THEN NULL ELSE c.ultimo_error END, updated_at = now()
FROM (SELECT s.id, s.destinatario FROM soporte.correos_salientes s
      WHERE s.ticket_id = @ticket_id::bigint AND s.destinatario <> '' AND s.destinatario IS DISTINCT FROM sqlc.narg(conservar)::text FOR UPDATE) v
WHERE c.id = v.id
RETURNING v.destinatario::text AS destinatario;

-- name: BorrarRemitentesTicket :exec
-- Los correos que mandó esa persona al ticket: su dirección y su nombre en el correo, y en la conversación,
-- el autor y (en las notas de correo) la primera línea, que dice de quién es. Sus direcciones son las que se
-- pasan y las de los correos que entraron como mensaje del cliente o que decían ser del contacto sin
-- verificarse. No se toca lo del contacto puesto a mano, ni las notas que no nacieron de un correo de este
-- ticket. El message_id queda (no se importa dos veces).
WITH suyas AS (
    SELECT unnest(@correos::text[]) AS direccion
    UNION
    SELECT e.remitente FROM soporte.correos_entrantes e
    WHERE e.ticket_id = @ticket_id::bigint AND (e.motivo = 'remitente_no_verificado'
          OR EXISTS (SELECT 1 FROM soporte.ticket_mensajes y WHERE y.id = e.mensaje_id AND y.autor_tipo = 'cliente'))
), recibidos AS (
    SELECT e.id, e.mensaje_id, 'Correo de ' || e.remitente || ' ' AS encabezado FROM soporte.correos_entrantes e
    WHERE e.ticket_id = @ticket_id::bigint AND e.remitente <> '' AND e.remitente IS DISTINCT FROM sqlc.narg(conservar)::text
      AND e.remitente IN (SELECT s.direccion FROM suyas s)
), borrados AS (
    UPDATE soporte.correos_entrantes c SET remitente = '', remitente_nombre = '', updated_at = now()
    FROM recibidos r WHERE c.id = r.id
)
UPDATE soporte.ticket_mensajes m SET autor_nombre = @autor::text,
    cuerpo = CASE WHEN m.autor_tipo = 'sistema' AND starts_with(m.cuerpo, r.encabezado)
                  THEN @nota::text || substr(m.cuerpo, length(r.encabezado) + 1) ELSE m.cuerpo END
FROM recibidos r
WHERE m.id = r.mensaje_id AND m.ticket_id = @ticket_id::bigint AND m.autor_tipo IN ('cliente', 'sistema');

-- name: BorrarNumerosLlamadasTicket :exec
-- Anonimización: el número de las llamadas del ticket que son de esa persona: las que se marcaron desde
-- él y las de sus números (@numeros). La fila queda (cuándo, quién y cuánto duró). No se toca el
-- número de un contacto puesto a mano (@conservar) ni el de otra persona que alguien vinculó al ticket.
UPDATE mensajeria.llamadas SET numero = '', updated_at = now()
WHERE ticket_id = @ticket_id::bigint AND cliente_id IS NULL AND numero <> ''
  AND (de_ticket_externo OR numero = ANY(@numeros::text[])) AND numero <> ALL(@conservar::text[]);

-- name: TicketsDeFichaExterna :many
-- Los ids de los tickets de una ficha de otro servidor (el trío), por su índice.
SELECT ticket_id FROM soporte.ticket_cliente_externo
WHERE servidor_uid = @servidor_uid AND empresa_remota_id = @empresa_remota_id AND cliente_remoto_id = @cliente_remoto_id;
