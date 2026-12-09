-- Salud del sistema y uso de almacenamiento (internal/nucleo/sistema). Las lecturas de River
-- (river_job, river_queue) y del catálogo de Postgres (pg_class, pg_stat_activity, pg_locks) no pasan
-- por sqlc: su esquema no está en las migraciones goose (van en catalogo.go).

-- name: UltimoRespaldo :one
SELECT * FROM nucleo.respaldos ORDER BY terminado_en DESC LIMIT 1;

-- name: OutboxPendiente :one
SELECT count(*)::bigint AS pendientes, coalesce(min(ocurrido_en), now())::timestamptz AS mas_viejo
FROM integracion.outbox WHERE publicado_en IS NULL AND fallido_en IS NULL;

-- name: OutboxFallidosDia :one
SELECT count(*)::bigint FROM integracion.outbox WHERE fallido_en > now() - interval '24 hours';

-- name: TelefonoEncendido :one
SELECT EXISTS (SELECT 1 FROM mensajeria.centralitas WHERE activa AND telefono_activo)::boolean;

-- name: TamanoBase :one
SELECT pg_database_size(current_database())::bigint;

-- name: CategoriasAdjuntos :many
-- Por entidad y tipo, solo los completos (lo que ocupa el almacén).
SELECT entidad, tipo, count(*)::bigint AS numero, coalesce(sum(tamano), 0)::bigint AS bytes,
       coalesce(sum(tamano) FILTER (WHERE completado_en > @desde::timestamptz), 0)::bigint AS bytes_30_dias,
       (count(*) FILTER (WHERE completado_en > @desde::timestamptz))::bigint AS numero_30_dias
FROM nucleo.adjuntos WHERE estado = 'completo'
GROUP BY entidad, tipo ORDER BY 4 DESC;

-- name: MasGrandePorCategoria :many
SELECT DISTINCT ON (entidad, tipo) entidad, tipo, tamano, mime, completado_en
FROM nucleo.adjuntos WHERE estado = 'completo'
ORDER BY entidad, tipo, tamano DESC, id;

-- name: InsertarCalculoAlmacenamiento :one
INSERT INTO nucleo.almacenamiento_calculos (origen, estado, usuario_id, iniciado_en, terminado_en, limite_seg, faltaron, resultado)
VALUES (@origen, @estado, sqlc.narg(usuario_id), @iniciado_en, @terminado_en, @limite_seg, @faltaron::text[], @resultado)
RETURNING *;

-- name: UltimoCalculoAlmacenamiento :one
SELECT * FROM nucleo.almacenamiento_calculos ORDER BY terminado_en DESC, id DESC LIMIT 1;

-- name: HistorialAlmacenamiento :many
SELECT c.id, c.origen, c.estado, c.usuario_id, coalesce(u.nombre, '')::text AS usuario_nombre, c.iniciado_en, c.terminado_en, c.limite_seg, c.faltaron
FROM nucleo.almacenamiento_calculos c LEFT JOIN nucleo.usuarios u ON u.id = c.usuario_id
ORDER BY c.terminado_en DESC, c.id DESC LIMIT @limite;

-- name: CandadoAlmacenamiento :one
SELECT pg_try_advisory_lock(@clave::bigint)::boolean;

-- name: SoltarCandadoAlmacenamiento :one
SELECT pg_advisory_unlock(@clave::bigint)::boolean;

-- name: UltimoCalculoBoton :one
SELECT terminado_en FROM nucleo.almacenamiento_calculos WHERE origen = 'boton' ORDER BY terminado_en DESC LIMIT 1;

-- name: PurgarHistorialAlmacenamiento :execrows
-- El historial guarda los últimos @guardar cálculos; lo demás se borra en el job diario.
DELETE FROM nucleo.almacenamiento_calculos
WHERE id NOT IN (SELECT id FROM nucleo.almacenamiento_calculos ORDER BY terminado_en DESC, id DESC LIMIT @guardar);

-- name: ListarActividad :many
-- Actividad reciente de la empresa activa (empresa 0 = una instalación sin empresas): solo lo que la
-- lista muestra. Nunca se leen `entrada`, `error` ni `request_id`.
SELECT a.id, a.actor_tipo, a.actor_nombre, a.canal, a.accion, a.entidad, a.entidad_id, a.resultado, a.created_at
FROM auditoria.acciones a
WHERE ((@empresa::bigint = 0 AND a.empresa_id IS NULL) OR a.empresa_id = @empresa::bigint)
  AND (@antes_de::bigint = 0 OR a.id < @antes_de::bigint)
  AND (@solo_errores::boolean = false OR a.resultado = 'error')
  AND (@con_sistema::boolean OR a.actor_tipo <> 'sistema')
ORDER BY a.id DESC
LIMIT @limite::int;
