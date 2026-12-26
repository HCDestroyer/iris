-- Contactos del cliente en la atención (contrato argosisp.md §3.5 y §3.8, pedidos B22 y B25). La
-- caché es de integracion (argos_contactos): aquí solo se lee.

-- name: ContactosArgosDelNumero :many
-- Los contactos de la caché con ese número (solo dígitos) en la empresa, con si su cliente (y la
-- persona a cargo) están en la instantánea. Sin el contacto titular: sus números propios ya están en
-- la instantánea (teléfono y móvil del cliente) y los demás son números adicionales (§3.2), que Iris
-- trata como un contacto no verificado (§3.5, `adicional`): no asocian solos ni dan el rol de titular.
SELECT c.contacto_id, c.cliente_id, c.empresa_id, c.nombre, c.relacion, c.es_titular, c.servicios, c.consultar, c.reportar,
    c.pagar, c.avisos, c.persona_cliente_id, c.version,
    EXISTS (SELECT 1 FROM integracion.argos_clientes ac WHERE ac.id = c.cliente_id
        AND (@empresa::bigint = 0 OR ac.empresa_id = @empresa::bigint OR @empresa::bigint = ANY (ac.empresas) OR ac.sin_servicios)
        AND (@empresa::bigint <> 0 OR NOT EXISTS (SELECT 1 FROM nucleo.empresas))) AS cliente_en_empresa,
    (c.persona_cliente_id IS NOT NULL AND EXISTS (SELECT 1 FROM integracion.argos_clientes ap WHERE ap.id = c.persona_cliente_id)) AS persona_conocida
FROM integracion.argos_contactos c
WHERE NOT c.es_titular AND NOT c.quitado
  AND EXISTS (SELECT 1 FROM integracion.argos_contacto_telefonos t WHERE t.contacto_id = c.contacto_id AND t.digitos = @digitos::text)
  AND (@empresa::bigint = 0 OR c.empresa_id IS NULL OR c.empresa_id = @empresa::bigint)
  -- Sin empresa (0) es «todas» solo sin empresas registradas; con empresas, ninguna.
  AND (@empresa::bigint <> 0 OR NOT EXISTS (SELECT 1 FROM nucleo.empresas))
ORDER BY c.cliente_id, c.contacto_id
LIMIT 50;

-- name: ServiciosDeClientesInstantanea :many
-- Los servicios de esos clientes (código y nombre de A45) en la empresa.
SELECT id, cliente_id, empresa_id, codigo, nombre, estado FROM integracion.argos_servicios
WHERE cliente_id = ANY (@clientes::bigint[]) AND (@empresa::bigint = 0 OR empresa_id = @empresa::bigint)
  -- Sin empresa (0) es «todas» solo sin empresas registradas; con empresas, ninguna.
  AND (@empresa::bigint <> 0 OR NOT EXISTS (SELECT 1 FROM nucleo.empresas))
ORDER BY cliente_id, id;

-- name: ServicioInstantaneaPorID :one
SELECT id, cliente_id, empresa_id, codigo, nombre, estado FROM integracion.argos_servicios WHERE id = @id;

-- name: EleccionesClienteConv :one
-- Solo los de la empresa actual de la conversación: pasarla a otra empresa empieza de cero.
SELECT count(*)::bigint FROM mensajeria.elecciones_cliente WHERE conversacion_id = @conversacion_id
  AND coalesce(empresa_id, 0) = @empresa::bigint AND NOT acierto;

-- name: EleccionesClienteNumero :one
SELECT count(*)::bigint FROM mensajeria.elecciones_cliente
WHERE coalesce(empresa_id, 0) = @empresa::bigint AND numero = @numero AND creado_en >= @desde AND NOT acierto;

-- name: InsertarEleccionCliente :exec
INSERT INTO mensajeria.elecciones_cliente (empresa_id, conversacion_id, numero, acierto, cliente_id, usuario_id, creado_en)
VALUES (sqlc.narg('empresa_id'), @conversacion_id, @numero, @acierto, sqlc.narg('cliente_id'), sqlc.narg('usuario_id'), @creado_en);

-- name: ContactoArgosDeCliente :one
-- El contacto de la caché con ese id, solo si es de ese cliente.
SELECT * FROM integracion.argos_contactos WHERE contacto_id = @contacto_id AND cliente_id = @cliente_id AND NOT quitado;

-- name: NumeroBuscadoEn :one
-- Cuándo se buscó por última vez el número en los contactos de Argos, si fue después de @desde.
SELECT buscado_en FROM mensajeria.contactos_buscados WHERE empresa = @empresa AND digitos = @digitos AND buscado_en >= @desde;

-- name: MarcarNumeroBuscado :exec
INSERT INTO mensajeria.contactos_buscados (empresa, digitos, buscado_en) VALUES (@empresa, @digitos, @buscado_en)
ON CONFLICT (empresa, digitos) DO UPDATE SET buscado_en = EXCLUDED.buscado_en;

-- name: FijarContactoArgosConv :exec
-- El contacto de Argos con que se asoció la conversación (null: titular o asociación a mano).
UPDATE mensajeria.conversaciones SET contacto_argos_id = sqlc.narg('contacto_argos_id') WHERE id = @id;

-- name: DesverificarConvsSinContacto :many
-- Las conversaciones asociadas por un contacto que ya no está en la caché (Argos lo quitó, dejó de
-- devolverlo o la caché del cliente se olvidó), que ya no tiene el número de la conversación o que
-- pasó a titular: pierden la verificación del número.
UPDATE mensajeria.conversaciones c SET cliente_verificado = false, verificado_por = NULL, identidad_verificada_en = NULL,
    identidad_vence_en = NULL, version = c.version + 1, updated_at = now()
WHERE c.contacto_argos_id IS NOT NULL AND c.cliente_verificado
  AND (c.cliente_id = @cliente_id OR c.contacto_argos_id = sqlc.narg('contacto_id')::bigint)
  AND NOT EXISTS (SELECT 1 FROM integracion.argos_contactos k WHERE k.contacto_id = c.contacto_argos_id AND k.cliente_id = c.cliente_id
      AND NOT k.es_titular AND NOT k.quitado
      AND EXISTS (SELECT 1 FROM integracion.argos_contacto_telefonos t
          WHERE t.contacto_id = k.contacto_id AND t.digitos = regexp_replace(c.numero, '[^0-9]', '', 'g')))
RETURNING c.*;

-- name: ContactosConAvisos :many
-- Los números con WhatsApp de los contactos del cliente con «avisos» que cubren el servicio (§3.5):
-- con servicios null, todos; sin servicio en el aviso, solo esos. El titular no (es el cliente).
SELECT k.contacto_id, t.numero, t.principal FROM integracion.argos_contactos k
JOIN integracion.argos_contacto_telefonos t ON t.contacto_id = k.contacto_id AND t.whatsapp
WHERE k.cliente_id = @cliente_id AND k.avisos AND NOT k.es_titular AND NOT k.quitado
  AND (k.empresa_id IS NULL OR k.empresa_id = @empresa::bigint)
  AND (k.servicios IS NULL OR sqlc.narg('servicio_id')::bigint = ANY (k.servicios))
ORDER BY k.contacto_id, t.principal DESC, t.numero
LIMIT 50;

-- name: FijarAvisoContacto :exec
UPDATE mensajeria.avisos SET aviso_padre_id = @aviso_padre_id, contacto_argos_id = @contacto_argos_id WHERE id = @id;

-- name: ContactoConAvisosVigente :one
-- Al enviar una copia: el contacto sigue en la caché, con «avisos», con ese número con WhatsApp y
-- cubriendo el servicio del aviso.
SELECT EXISTS (
    SELECT 1 FROM integracion.argos_contactos k
    JOIN integracion.argos_contacto_telefonos t ON t.contacto_id = k.contacto_id AND t.whatsapp AND t.numero = @numero::text
    WHERE k.contacto_id = @contacto_id AND k.cliente_id = @cliente_id AND k.avisos AND NOT k.es_titular AND NOT k.quitado
      AND (k.servicios IS NULL OR sqlc.narg('servicio_id')::bigint = ANY (k.servicios))
)::boolean;

-- name: NumeroDeContactoDelCliente :one
-- El número es de un contacto del cliente en la caché (permiso por número, §6.4).
SELECT EXISTS (
    SELECT 1 FROM integracion.argos_contactos k
    JOIN integracion.argos_contacto_telefonos t ON t.contacto_id = k.contacto_id AND t.numero = @numero::text
    WHERE k.cliente_id = @cliente_id AND NOT k.quitado AND (k.empresa_id IS NULL OR k.empresa_id = @empresa::bigint)
)::boolean;

-- name: TicketParaOrden :one
-- El servicio de un ticket de la empresa y de uno de esos clientes (orden con ticket desde la
-- conversación: permiso del contacto sobre el servicio del ticket).
SELECT cliente_id, servicio_id, cliente_externo FROM soporte.tickets
WHERE id = @id AND coalesce(empresa_id, 0) = @empresa::bigint AND (cliente_id IS NULL OR cliente_id = ANY (@clientes::bigint[]));

-- name: MarcarCopiasAviso :exec
-- Por qué un aviso de cobro no salió a los contactos (historial del aviso, no es un fallo).
UPDATE mensajeria.avisos SET copias_motivo = @copias_motivo, updated_at = now() WHERE id = @id;

-- name: LimpiarVerificacionFuerte :exec
-- Asociar a mano (aunque sea al mismo cliente) empieza sin verificación fuerte (§3.5).
UPDATE mensajeria.conversaciones SET identidad_verificada_en = NULL, identidad_vence_en = NULL WHERE id = @id;
