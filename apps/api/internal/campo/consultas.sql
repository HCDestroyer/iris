-- Consultas de campo (sqlc → internal/campo/bd).

-- Catálogo: tipos y plantillas ---------------------------------------------------

-- name: TipoPorCodigo :one
SELECT * FROM campo.tipos_orden WHERE codigo = @codigo;

-- name: TipoPorID :one
SELECT * FROM campo.tipos_orden WHERE id = @id;

-- name: ListarTipos :many
SELECT * FROM campo.tipos_orden ORDER BY id;

-- name: PlantillaPorID :one
SELECT * FROM campo.plantillas_checklist WHERE id = @id;

-- name: PlantillasPorIDs :many
SELECT * FROM campo.plantillas_checklist WHERE id = ANY(@ids::bigint[]);

-- name: PlantillaPorIDParaActualizar :one
SELECT * FROM campo.plantillas_checklist WHERE id = @id FOR UPDATE;

-- name: PlantillaPorIDCompartida :one
-- Al agregar un formulario: la edición (FOR UPDATE) espera, así no reescribe una versión que
-- se acaba de empezar a usar.
SELECT * FROM campo.plantillas_checklist WHERE id = @id FOR SHARE;

-- name: EsPlantillaDeTipo :one
SELECT EXISTS (SELECT 1 FROM campo.tipos_orden WHERE plantilla_id = @plantilla_id::bigint AND activo);

-- name: PlantillasVisibles :many
-- Plantillas que ve la empresa: las comunes (empresa null) y las de la empresa (null = sin
-- conector: solo las comunes; todas = el sistema).
SELECT * FROM campo.plantillas_checklist
WHERE (@todas_empresas::boolean OR empresa_id IS NULL OR empresa_id = sqlc.narg(empresa_id))
  AND (NOT @solo_activas::boolean OR activa)
  AND (sqlc.narg(tipo)::text IS NULL OR tipo_codigo IS NULL OR tipo_codigo = sqlc.narg(tipo))
  AND (sqlc.narg(q)::text IS NULL OR nombre ILIKE '%' || sqlc.narg(q) || '%' OR codigo ILIKE '%' || sqlc.narg(q) || '%')
ORDER BY nombre, id
LIMIT 500;

-- name: PaginaPlantillas :many
-- GET /plantillas: mismas reglas que PlantillasVisibles, por nombre e id (cursor: el último).
SELECT * FROM campo.plantillas_checklist
WHERE (@todas_empresas::boolean OR empresa_id IS NULL OR empresa_id = sqlc.narg(empresa_id))
  AND (NOT @solo_activas::boolean OR activa)
  AND (sqlc.narg(tipo)::text IS NULL OR tipo_codigo IS NULL OR tipo_codigo = sqlc.narg(tipo))
  AND (sqlc.narg(q)::text IS NULL OR nombre ILIKE '%' || sqlc.narg(q) || '%' OR codigo ILIKE '%' || sqlc.narg(q) || '%')
  AND (sqlc.narg(despues_id)::bigint IS NULL OR (nombre, id) > (sqlc.narg(despues_nombre)::text, sqlc.narg(despues_id)::bigint))
ORDER BY nombre, id
LIMIT @limite;

-- name: CrearPlantilla :one
-- Nace con una versión provisional (la 1 se crea enseguida y se fija con FijarVersionActual).
INSERT INTO campo.plantillas_checklist (codigo, nombre, descripcion, tipo_codigo, requiere_firma, empresa_id, creado_por,
                                        version_actual_id, activa, alguna_vez_activa)
VALUES (@codigo, @nombre, @descripcion, sqlc.narg(tipo_codigo), @requiere_firma, sqlc.narg(empresa_id), sqlc.narg(creado_por),
        0, @activa, @activa)
RETURNING *;

-- name: FijarVersionActual :one
UPDATE campo.plantillas_checklist SET version_actual_id = @version_id, nombre = @nombre, requiere_firma = @requiere_firma,
    updated_at = now()
WHERE id = @id
RETURNING *;

-- name: GuardarPlantilla :one
-- Datos de la plantilla (no versionados) y la versión actual. Con una versión vieja no actualiza
-- nada (409).
UPDATE campo.plantillas_checklist SET nombre = @nombre, descripcion = @descripcion, tipo_codigo = sqlc.narg(tipo_codigo),
    requiere_firma = @requiere_firma, activa = @activa, version_actual_id = @version_actual_id,
    alguna_vez_activa = alguna_vez_activa OR @activa,
    version = version + 1, updated_at = now()
WHERE id = @id AND version = @version
RETURNING *;

-- name: CrearVersion :one
INSERT INTO campo.plantilla_versiones (plantilla_id, numero, nombre, requiere_firma, creada_por, created_at)
VALUES (@plantilla_id,
        (SELECT coalesce(max(numero), 0) + 1 FROM campo.plantilla_versiones WHERE plantilla_id = @plantilla_id),
        @nombre, @requiere_firma, sqlc.narg(creada_por), @creada_en)
RETURNING *;

-- name: ReescribirVersion :one
-- Una versión sin uso se reescribe (sus ítems se reemplazan aparte).
UPDATE campo.plantilla_versiones SET nombre = @nombre, requiere_firma = @requiere_firma, updated_at = now()
WHERE id = @id
RETURNING *;

-- name: VersionPorID :one
SELECT * FROM campo.plantilla_versiones WHERE id = @id;

-- name: VersionPorNumero :one
SELECT * FROM campo.plantilla_versiones WHERE plantilla_id = @plantilla_id AND numero = @numero;

-- name: VersionVigenteEn :one
-- La versión de la plantilla vigente en ese momento: la última creada hasta entonces.
SELECT * FROM campo.plantilla_versiones
WHERE plantilla_id = @plantilla_id AND created_at <= @momento
ORDER BY numero DESC
LIMIT 1;

-- name: VersionesPorIDs :many
SELECT * FROM campo.plantilla_versiones WHERE id = ANY(@ids::bigint[]);

-- name: VersionesDePlantilla :many
-- Con la cantidad de formularios (de órdenes) que la usan.
SELECT v.*, (SELECT count(*) FROM campo.orden_formularios f WHERE f.version_id = v.id)::bigint AS formularios
FROM campo.plantilla_versiones v
WHERE v.plantilla_id = @plantilla_id
ORDER BY v.numero DESC;

-- name: VersionEnUso :one
-- Algún formulario de una orden (vigente o quitado) usa la versión: ya no se reescribe.
SELECT EXISTS (SELECT 1 FROM campo.orden_formularios WHERE version_id = @version_id);

-- name: BorrarItemsDeVersion :exec
DELETE FROM campo.plantilla_items WHERE version_id = @version_id;

-- name: CrearItems :exec
INSERT INTO campo.plantilla_items (plantilla_id, version_id, posicion, codigo, etiqueta, tipo, obligatorio, unidad, opciones)
SELECT @plantilla_id, @version_id, i.posicion, i.codigo, i.etiqueta, i.tipo, i.obligatorio, i.unidad, i.opciones
FROM jsonb_to_recordset(@items::jsonb)
     AS i (posicion integer, codigo text, etiqueta text, tipo text, obligatorio boolean, unidad text, opciones jsonb);

-- name: ItemsDeVersiones :many
SELECT * FROM campo.plantilla_items WHERE version_id = ANY(@versiones::bigint[]) ORDER BY version_id, posicion, id;

-- name: ItemPorID :one
SELECT * FROM campo.plantilla_items WHERE id = @id;

-- Usuarios y empresas (lectura de nucleo) -----------------------------------------

-- name: UsuarioAsignable :one
SELECT id, nombre, tipo, activo FROM nucleo.usuarios WHERE id = @id;

-- name: AlcancesDePermisoDeUsuario :many
-- Alcances con que el usuario tiene el permiso por sus roles (zona y cuadrilla null = global).
SELECT ur.zona_id, ur.cuadrilla_id
FROM nucleo.usuarios_roles ur
JOIN nucleo.roles ra ON ra.id = ur.rol_id AND ra.activo JOIN nucleo.roles_permisos rp ON rp.rol_id = ur.rol_id
WHERE ur.usuario_id = @usuario_id AND rp.permiso = @permiso;

-- name: HayEmpresas :one
SELECT EXISTS (SELECT 1 FROM nucleo.empresas);

-- name: EmpresaRegistrada :one
SELECT EXISTS (SELECT 1 FROM nucleo.empresas WHERE id = @id);

-- Instantáneas de Argos (solo lectura) --------------------------------------------

-- name: ClienteArgos :one
SELECT * FROM integracion.argos_clientes WHERE id = @id;

-- name: ServicioArgos :one
SELECT * FROM integracion.argos_servicios WHERE id = @id;

-- name: ClientesArgos :many
SELECT * FROM integracion.argos_clientes WHERE id = ANY(@ids::bigint[]);

-- name: ServiciosArgos :many
SELECT * FROM integracion.argos_servicios WHERE id = ANY(@ids::bigint[]);

-- Órdenes -------------------------------------------------------------------------

-- name: CrearOrden :one
INSERT INTO campo.ordenes (
    empresa_id, tipo_id, plantilla_id, ticket_id, prospecto_id, cliente_id, servicio_id, zona_id,
    cuadrilla_id, bodega_id, direccion, lat, lon, contacto_nombre, contacto_telefono, descripcion,
    creado_por, idempotencia, origen, referencia, prioridad
) VALUES (
    @empresa_id, @tipo_id, @plantilla_id, @ticket_id, @prospecto_id, @cliente_id, @servicio_id, @zona_id,
    @cuadrilla_id, @bodega_id, @direccion, @lat, @lon, @contacto_nombre, @contacto_telefono, @descripcion,
    @creado_por, sqlc.narg(idempotencia), @origen, sqlc.narg(referencia), @prioridad
)
RETURNING *;

-- name: OrdenPorID :one
SELECT * FROM campo.ordenes WHERE id = @id;

-- name: OrdenPorIDParaActualizar :one
SELECT * FROM campo.ordenes WHERE id = @id FOR UPDATE;

-- name: OrdenPorIdempotencia :one
SELECT * FROM campo.ordenes WHERE idempotencia = @idempotencia;

-- name: OrdenesAbiertasDeTicket :many
-- Las otras órdenes del ticket que siguen abiertas (ni cerradas ni canceladas), al cerrar una.
SELECT numero FROM campo.ordenes
WHERE ticket_id = @ticket_id AND id <> @excluir AND estado NOT IN ('cerrada', 'cancelada')
ORDER BY id;

-- name: GuardarOrden :one
-- Escribe el estado completo que calculó el caso de uso (fila leída con FOR UPDATE). Sube la
-- versión: con una versión vieja no actualiza nada (409).
UPDATE campo.ordenes SET
    tecnico_id = @tecnico_id, cuadrilla_id = @cuadrilla_id, bodega_id = @bodega_id, asignada_en = @asignada_en,
    estado = @estado, programada_inicio = @programada_inicio, programada_fin = @programada_fin,
    en_camino_en = @en_camino_en, en_sitio_en = @en_sitio_en, finalizada_en = @finalizada_en,
    resultado = @resultado, motivo_falla = @motivo_falla, motivo = @motivo,
    pausada_desde = @pausada_desde, pausada_en = @pausada_en, pausada_seg = @pausada_seg,
    cliente_id = @cliente_id,
    version = version + 1, updated_at = now()
WHERE id = @id AND version = @version
RETURNING *;

-- name: ListarOrdenes :many
-- Más recientes primero (cursor: id). El alcance limita a zonas, cuadrillas o lo asignado al
-- actor; solo_propias (ordenes.ver_propias sin ordenes.ver) deja solo las del actor.
SELECT * FROM campo.ordenes
WHERE (sqlc.narg(antes_de)::bigint IS NULL OR id < sqlc.narg(antes_de))
  AND (@todas_empresas::boolean
       OR (sqlc.narg(empresa_id)::bigint IS NULL AND empresa_id IS NULL)
       OR empresa_id = sqlc.narg(empresa_id))
  AND (cardinality(@estados::text[]) = 0 OR estado = ANY(@estados::text[]))
  AND (cardinality(@tipos::bigint[]) = 0 OR tipo_id = ANY(@tipos::bigint[]))
  AND (sqlc.narg(tecnico_id)::bigint IS NULL OR tecnico_id = sqlc.narg(tecnico_id))
  AND (NOT @sin_tecnico::boolean OR tecnico_id IS NULL)
  -- Situación (lo que falta hacer, situacionDe en Go): sin_tecnico = pendiente sin técnico;
  -- asignada_sin_fecha = pendiente con técnico (sin cita).
  AND (sqlc.narg(situacion)::text IS NULL
       OR (sqlc.narg(situacion)::text = 'sin_tecnico' AND estado = 'pendiente' AND tecnico_id IS NULL)
       OR (sqlc.narg(situacion)::text = 'asignada_sin_fecha' AND estado = 'pendiente' AND tecnico_id IS NOT NULL))
  AND (sqlc.narg(ticket_id)::bigint IS NULL OR ticket_id = sqlc.narg(ticket_id))
  AND (sqlc.narg(cliente_id)::bigint IS NULL OR cliente_id = sqlc.narg(cliente_id))
  AND (sqlc.narg(servicio_id)::bigint IS NULL OR servicio_id = sqlc.narg(servicio_id))
  AND (sqlc.narg(zona_id)::bigint IS NULL OR zona_id = sqlc.narg(zona_id))
  AND (sqlc.narg(cuadrilla_id)::bigint IS NULL OR cuadrilla_id = sqlc.narg(cuadrilla_id))
  AND (sqlc.narg(desde)::timestamptz IS NULL OR programada_inicio >= sqlc.narg(desde))
  AND (sqlc.narg(hasta)::timestamptz IS NULL OR programada_inicio < sqlc.narg(hasta))
  AND (sqlc.narg(q)::text IS NULL OR numero ILIKE '%' || sqlc.narg(q) || '%' OR direccion ILIKE '%' || sqlc.narg(q) || '%'
       OR contacto_nombre ILIKE '%' || sqlc.narg(q) || '%')
  AND (CASE WHEN @solo_propias::boolean THEN tecnico_id = sqlc.narg(actor_id)
       ELSE (@alcance_global::boolean
             OR zona_id = ANY(@zonas::bigint[])
             OR cuadrilla_id = ANY(@cuadrillas::bigint[])
             OR (sqlc.narg(actor_id)::bigint IS NOT NULL AND tecnico_id = sqlc.narg(actor_id))) END)
ORDER BY id DESC
LIMIT @limite;

-- name: OrdenesDelPaquete :many
-- Órdenes vivas del técnico para el día (hora de Guatemala): las programadas hasta ese día
-- (también las atrasadas), las que ya están en camino, en sitio o pausadas y las pendientes
-- asignadas.
SELECT * FROM campo.ordenes
WHERE tecnico_id = @tecnico_id
  AND (@todas_empresas::boolean
       OR (sqlc.narg(empresa_id)::bigint IS NULL AND empresa_id IS NULL)
       OR empresa_id = sqlc.narg(empresa_id))
  AND estado IN ('pendiente', 'programada', 'en_camino', 'en_sitio', 'pausada')
  AND (programada_inicio IS NULL OR programada_inicio < @hasta)
ORDER BY programada_inicio NULLS LAST, id
LIMIT 500;

-- name: OrdenesPorIDs :many
SELECT * FROM campo.ordenes WHERE id = ANY(@ids::bigint[]) ORDER BY id;

-- Historial -----------------------------------------------------------------------

-- name: CrearEventoOrden :exec
INSERT INTO campo.orden_eventos (orden_id, tipo, de, a, motivo, datos, actor_tipo, actor_id, actor_nombre, canal, request_id, ocurrido_en)
VALUES (@orden_id, @tipo, @de, @a, @motivo, @datos, @actor_tipo, @actor_id, @actor_nombre, @canal, @request_id, @ocurrido_en);

-- name: ListarEventosOrden :many
SELECT * FROM campo.orden_eventos WHERE orden_id = @orden_id AND id > @despues_de ORDER BY id LIMIT @limite;

-- Checklist -----------------------------------------------------------------------

-- name: MarcaChecklist :one
SELECT * FROM campo.orden_checklist WHERE formulario_id = @formulario_id AND item_id = @item_id;

-- name: GuardarMarcaChecklist :exec
INSERT INTO campo.orden_checklist (formulario_id, orden_id, item_id, valor, marcado_por, canal, ocurrido_en, operacion_id)
VALUES (@formulario_id, @orden_id, @item_id, @valor, @marcado_por, @canal, @ocurrido_en, @operacion_id)
ON CONFLICT (formulario_id, item_id) DO UPDATE SET
    valor = EXCLUDED.valor, marcado_por = EXCLUDED.marcado_por, canal = EXCLUDED.canal,
    ocurrido_en = EXCLUDED.ocurrido_en, operacion_id = EXCLUDED.operacion_id, updated_at = now();

-- name: CrearHistorialChecklist :exec
INSERT INTO campo.orden_checklist_historial (formulario_id, orden_id, item_id, valor, marcado_por, canal, ocurrido_en, operacion_id, vigente)
VALUES (@formulario_id, @orden_id, @item_id, @valor, @marcado_por, @canal, @ocurrido_en, @operacion_id, @vigente);

-- name: ChecklistDeOrdenes :many
SELECT * FROM campo.orden_checklist WHERE orden_id = ANY(@ordenes::bigint[]) ORDER BY orden_id, item_id;

-- name: HistorialChecklist :many
SELECT * FROM campo.orden_checklist_historial WHERE orden_id = @orden_id ORDER BY id;

-- Formularios de la orden ---------------------------------------------------------------

-- name: CrearFormulario :one
INSERT INTO campo.orden_formularios (id, orden_id, plantilla_id, version_id, origen, agregado_por, agregado_en, canal, operacion_id)
VALUES (@id, @orden_id, @plantilla_id, @version_id, @origen, sqlc.narg(agregado_por), @agregado_en, @canal, sqlc.narg(operacion_id))
RETURNING *;

-- name: FormularioPorID :one
SELECT * FROM campo.orden_formularios WHERE id = @id;

-- name: FormulariosDeOrdenes :many
-- Los vigentes (no quitados), en el orden en que se agregaron.
SELECT * FROM campo.orden_formularios
WHERE orden_id = ANY(@ordenes::bigint[]) AND quitado_en IS NULL
ORDER BY orden_id, agregado_en, created_at, id;

-- name: FormularioVigenteDePlantilla :one
SELECT * FROM campo.orden_formularios
WHERE orden_id = @orden_id AND plantilla_id = @plantilla_id AND quitado_en IS NULL;

-- name: FormularioDeVersion :one
-- El formulario de la orden con esa versión (vigente primero; si no, el último quitado).
SELECT * FROM campo.orden_formularios
WHERE orden_id = @orden_id AND version_id = @version_id
ORDER BY (quitado_en IS NULL) DESC, quitado_en DESC
LIMIT 1;

-- name: QuitarFormulario :one
UPDATE campo.orden_formularios SET quitado_en = @quitado_en, quitado_por = sqlc.narg(quitado_por), updated_at = now()
WHERE id = @id AND quitado_en IS NULL
RETURNING *;

-- name: FormulariosConRespuestas :many
-- Los que tienen alguna marca (aunque no sea la vigente) o un adjunto registrado en uno de sus
-- ítems: ya no se quitan.
SELECT f.id FROM campo.orden_formularios f
WHERE f.id = ANY(@ids::uuid[])
  AND (EXISTS (SELECT 1 FROM campo.orden_checklist_historial h WHERE h.formulario_id = f.id)
       OR EXISTS (SELECT 1 FROM campo.orden_adjuntos a
                  JOIN campo.plantilla_items i ON i.id = a.item_id
                  WHERE a.orden_id = f.orden_id AND i.version_id = f.version_id));

-- Pausas ----------------------------------------------------------------------------------

-- name: CrearPausa :one
INSERT INTO campo.orden_pausas (orden_id, motivo, nota, desde_estado, inicio, pausada_por, canal, operacion_id)
VALUES (@orden_id, @motivo, sqlc.narg(nota), @desde_estado, @inicio, sqlc.narg(pausada_por), @canal, sqlc.narg(operacion_id))
RETURNING *;

-- name: PausaAbierta :one
SELECT * FROM campo.orden_pausas WHERE orden_id = @orden_id AND fin IS NULL;

-- name: CerrarPausa :one
UPDATE campo.orden_pausas SET fin = @fin, cierre = @cierre, cerrada_por = sqlc.narg(cerrada_por),
    canal_cierre = @canal_cierre, operacion_cierre = sqlc.narg(operacion_cierre), updated_at = now()
WHERE id = @id AND fin IS NULL
RETURNING *;

-- name: FinUltimaPausa :one
-- Fin de la última pausa terminada de la orden (piso de una pausa nueva).
SELECT coalesce(max(fin), 'epoch'::timestamptz)::timestamptz FROM campo.orden_pausas WHERE orden_id = @orden_id AND fin IS NOT NULL;

-- name: PausadoDesde :one
-- Segundos de las pausas terminadas que empezaron desde ese momento (la visita en curso).
SELECT coalesce(sum(extract(epoch FROM fin - inicio)), 0)::bigint FROM campo.orden_pausas
WHERE orden_id = @orden_id AND fin IS NOT NULL AND inicio >= @desde;

-- name: PausasDeOrdenes :many
SELECT * FROM campo.orden_pausas WHERE orden_id = ANY(@ordenes::bigint[]) ORDER BY orden_id, inicio, id;

-- Notas, materiales, equipos, firma y adjuntos ----------------------------------------

-- name: CrearNota :one
INSERT INTO campo.orden_notas (id, orden_id, texto, autor_id, autor_nombre, canal, ocurrido_en, operacion_id)
VALUES (@id, @orden_id, @texto, @autor_id, @autor_nombre, @canal, @ocurrido_en, @operacion_id)
RETURNING *;

-- name: NotasDeOrdenes :many
-- Las eliminadas no salen de la orden (quedan la fila y su auditoría).
SELECT * FROM campo.orden_notas
WHERE orden_id = ANY(@ordenes::bigint[]) AND eliminada_en IS NULL
ORDER BY orden_id, ocurrido_en, created_at;

-- name: NotaParaActualizar :one
SELECT * FROM campo.orden_notas WHERE id = @id AND orden_id = @orden_id FOR UPDATE;

-- name: EditarNota :one
UPDATE campo.orden_notas
SET texto = @texto, version = version + 1, editada_en = @editada_en, editada_por = sqlc.narg(editada_por), updated_at = now()
WHERE id = @id
RETURNING *;

-- name: EliminarNota :one
UPDATE campo.orden_notas
SET eliminada_en = @eliminada_en, eliminada_por = sqlc.narg(eliminada_por), version = version + 1, updated_at = now()
WHERE id = @id
RETURNING *;

-- name: CrearMaterial :one
INSERT INTO campo.orden_materiales (id, orden_id, producto_id, descripcion, cantidad, bodega_id, bodega_tipo, desde_tecnico, excede_existencia,
                                    registrado_por, canal, ocurrido_en, operacion_id, modalidad)
VALUES (@id, @orden_id, @producto_id, @descripcion, @cantidad, @bodega_id, sqlc.narg(bodega_tipo), @desde_tecnico, @excede_existencia,
        @registrado_por, @canal, @ocurrido_en, @operacion_id, sqlc.narg(modalidad))
RETURNING *;

-- name: CantidadUsada :one
-- Lo ya usado de un producto en la orden (para comparar con la existencia de la bodega).
SELECT coalesce(sum(cantidad), 0)::numeric(14,3) FROM campo.orden_materiales
WHERE orden_id = @orden_id AND producto_id = @producto_id;

-- name: MaterialesDeOrdenes :many
SELECT * FROM campo.orden_materiales WHERE orden_id = ANY(@ordenes::bigint[]) ORDER BY orden_id, ocurrido_en, created_at;

-- name: CrearEquipo :one
INSERT INTO campo.orden_equipos (id, orden_id, accion, unidad_id, serie, mac, modelo, condicion, validado, registrado_por, canal, ocurrido_en, operacion_id)
VALUES (@id, @orden_id, @accion, @unidad_id, @serie, @mac, @modelo, @condicion, @validado, @registrado_por, @canal, @ocurrido_en, @operacion_id)
RETURNING *;

-- name: CrearEquipoCliente :one
-- Cambio de equipo o intento de recuperación (contrato 0.12.0 §3.10, B27).
INSERT INTO campo.orden_equipos (
    id, orden_id, accion, unidad_id, serie, mac, modelo, validado, registrado_por, canal, ocurrido_en, operacion_id,
    sale_unidad_id, motivo, destino_sale, cobro_motivo, cobro_nota, nota, foto_adjunto_id, lat, lon, precision_m, recibido_en
) VALUES (
    @id, @orden_id, @accion, sqlc.narg(unidad_id), sqlc.narg(serie), sqlc.narg(mac), '', @validado, sqlc.narg(registrado_por), @canal,
    @ocurrido_en, sqlc.narg(operacion_id), sqlc.narg(sale_unidad_id), @motivo, sqlc.narg(destino_sale), sqlc.narg(cobro_motivo),
    sqlc.narg(cobro_nota), sqlc.narg(nota), sqlc.narg(foto_adjunto_id), sqlc.narg(lat), sqlc.narg(lon), sqlc.narg(precision_m), @recibido_en
)
RETURNING *;

-- name: BloquearIntentosDeUnidad :exec
-- Serializa los intentos de recuperación de una unidad (A-271-2): dos lotes a la vez no pasan los dos.
SELECT pg_advisory_xact_lock(hashtextextended('campo.no_recuperado:' || @unidad_id::bigint::text, 0));

-- name: IntentosNoRecuperado :one
-- Intentos de recuperación de la unidad en el día local, por la fecha del teléfono o por la hora en
-- que los recibió el servidor (A-271-2: una fecha de otro día no evade el límite).
SELECT count(*)::int FROM campo.orden_equipos
WHERE accion = 'no_recuperado' AND unidad_id = @unidad_id
  AND ((ocurrido_en >= @desde AND ocurrido_en < @hasta) OR (recibido_en >= @recibido_desde AND recibido_en < @recibido_hasta));

-- name: FotoUsadaEnEquipo :one
-- La foto ya respalda otro cambio o intento (M-271-3).
SELECT EXISTS (SELECT 1 FROM campo.orden_equipos WHERE foto_adjunto_id = @foto_adjunto_id)::boolean;

-- name: PosicionDeReferencia :one
-- La última posición del técnico en los 30 min anteriores a la fecha del intento, contando solo las
-- que Iris recibió antes de aceptar el lote (0.13.1 §3.10; M-271-4).
SELECT lat, lon, registrada_en FROM campo.posiciones
WHERE tecnico_id = @tecnico_id AND registrada_en <= @hasta AND registrada_en >= @desde AND created_at <= @recibido_antes
ORDER BY registrada_en DESC
LIMIT 1;

-- name: LlegadaDelActor :one
-- La llegada del actor (0.13.1 §3.10): su último orden.llegar en la orden (programada o en camino →
-- en sitio), del mismo día y no posterior a la fecha.
SELECT ocurrido_en FROM campo.orden_eventos
WHERE orden_id = @orden_id AND tipo = 'estado' AND a = 'en_sitio' AND de IN ('programada', 'en_camino')
  AND actor_id = @actor_id AND ocurrido_en >= @desde AND ocurrido_en <= @hasta
ORDER BY ocurrido_en DESC, id DESC
LIMIT 1;

-- name: AsignacionesDeOrden :many
-- El historial de asignación de la orden (asignaciones y programaciones con técnico o cuadrilla),
-- con la hora del servidor: para orden_reasignada (0.14.0 §3.10).
SELECT ocurrido_en,
       (datos ? 'tecnico_id')::boolean AS trae_tecnico, coalesce((datos->>'tecnico_id')::bigint, 0)::bigint AS tecnico_id,
       (datos ? 'cuadrilla_id')::boolean AS trae_cuadrilla, coalesce((datos->>'cuadrilla_id')::bigint, 0)::bigint AS cuadrilla_id
FROM campo.orden_eventos
WHERE orden_id = @orden_id AND tipo IN ('asignada', 'programada') AND (datos ? 'tecnico_id' OR datos ? 'cuadrilla_id')
ORDER BY ocurrido_en, id;

-- name: MembresiasDe :many
-- Los periodos del usuario en cada cuadrilla (agenda.cuadrilla_miembros, hora del servidor).
SELECT cuadrilla_id, desde, hasta FROM agenda.cuadrilla_miembros WHERE usuario_id = @usuario_id ORDER BY desde;

-- name: BodegaEsDeCuadrilla :one
SELECT EXISTS (SELECT 1 FROM integracion.argos_bodegas_cuadrilla WHERE bodega_id = @bodega_id AND cuadrilla_id = @cuadrilla_id)::boolean;

-- name: EquiposDeOrdenes :many
SELECT * FROM campo.orden_equipos WHERE orden_id = ANY(@ordenes::bigint[]) ORDER BY orden_id, ocurrido_en, created_at;

-- name: GuardarFirma :one
INSERT INTO campo.firmas (orden_id, nombre, documento, svg, adjunto_id, capturada_por, canal, ocurrido_en, operacion_id)
VALUES (@orden_id, @nombre, @documento, @svg, @adjunto_id, @capturada_por, @canal, @ocurrido_en, @operacion_id)
ON CONFLICT (orden_id) DO UPDATE SET
    nombre = EXCLUDED.nombre, documento = EXCLUDED.documento, svg = EXCLUDED.svg, adjunto_id = EXCLUDED.adjunto_id,
    capturada_por = EXCLUDED.capturada_por, canal = EXCLUDED.canal, ocurrido_en = EXCLUDED.ocurrido_en,
    operacion_id = EXCLUDED.operacion_id, invalidada_en = NULL, updated_at = now()
RETURNING *;

-- name: FirmasDeOrdenes :many
-- Solo las vigentes (una firma de un intento anterior no cuenta).
SELECT * FROM campo.firmas WHERE orden_id = ANY(@ordenes::bigint[]) AND invalidada_en IS NULL;

-- name: InvalidarFirma :execrows
UPDATE campo.firmas SET invalidada_en = @invalidada_en, updated_at = now()
WHERE orden_id = @orden_id AND invalidada_en IS NULL;

-- name: NotaPorID :one
SELECT * FROM campo.orden_notas WHERE id = @id;

-- name: MaterialPorID :one
SELECT * FROM campo.orden_materiales WHERE id = @id;

-- name: EquipoPorID :one
SELECT * FROM campo.orden_equipos WHERE id = @id;

-- name: AdjuntoRegistrado :one
SELECT * FROM campo.orden_adjuntos WHERE id = @id;

-- name: RegistrarAdjunto :one
INSERT INTO campo.orden_adjuntos (id, orden_id, tipo, item_id, descripcion, registrado_por, canal, ocurrido_en, operacion_id)
VALUES (@id, @orden_id, @tipo, @item_id, @descripcion, @registrado_por, @canal, @ocurrido_en, @operacion_id)
RETURNING *;

-- name: AdjuntosDeOrdenes :many
SELECT * FROM campo.orden_adjuntos WHERE orden_id = ANY(@ordenes::bigint[]) ORDER BY orden_id, created_at, id;

-- Sincronización: dispositivos, operaciones y feed de cambios ------------------------

-- name: GuardarDispositivo :one
-- Un dispositivo es de un usuario: el de otro no se toma (sin fila = dispositivo ajeno).
INSERT INTO campo.dispositivos (id, usuario_id, plataforma, ultimo_contacto, desfase_ms)
VALUES (@id, @usuario_id, @plataforma, @ultimo_contacto, @desfase_ms)
ON CONFLICT (id) DO UPDATE SET
    plataforma = EXCLUDED.plataforma, ultimo_contacto = EXCLUDED.ultimo_contacto,
    desfase_ms = EXCLUDED.desfase_ms, updated_at = now()
WHERE campo.dispositivos.usuario_id = EXCLUDED.usuario_id
RETURNING *;

-- name: OperacionPorID :one
SELECT * FROM campo.operaciones_sync WHERE id = @id;

-- name: OperacionesPorIDs :many
SELECT * FROM campo.operaciones_sync WHERE id = ANY(@ids::uuid[]);

-- name: ReclamarOperacion :execrows
-- Reclama la operación al empezar a aplicarla (en la transacción de la acción): un lote
-- concurrente con el mismo id espera el COMMIT y luego no reclama nada (0 filas = duplicada).
-- Una rechazada del mismo usuario se vuelve a evaluar.
INSERT INTO campo.operaciones_sync (id, dispositivo_id, usuario_id, orden_id, tipo, estado, resultado,
                                    version_base, ocurrido_en_telefono, ocurrido_en)
VALUES (@id, @dispositivo_id, @usuario_id, @orden_id, @tipo, 'aplicada', '{}'::jsonb,
        @version_base, @ocurrido_en_telefono, @ocurrido_en)
ON CONFLICT (id) DO UPDATE SET
    dispositivo_id = EXCLUDED.dispositivo_id, orden_id = EXCLUDED.orden_id, tipo = EXCLUDED.tipo,
    estado = 'aplicada', resultado = '{}'::jsonb, version_base = EXCLUDED.version_base,
    ocurrido_en_telefono = EXCLUDED.ocurrido_en_telefono, ocurrido_en = EXCLUDED.ocurrido_en, updated_at = now()
WHERE campo.operaciones_sync.estado = 'rechazada' AND campo.operaciones_sync.usuario_id = EXCLUDED.usuario_id;

-- name: FijarResultadoOperacion :exec
UPDATE campo.operaciones_sync SET resultado = @resultado, updated_at = now() WHERE id = @id;

-- name: GuardarRechazo :exec
-- Guarda una rechazada (para rastrear); nunca pisa una aplicada ni la de otro usuario.
INSERT INTO campo.operaciones_sync (id, dispositivo_id, usuario_id, orden_id, tipo, estado, resultado,
                                    version_base, ocurrido_en_telefono, ocurrido_en)
VALUES (@id, @dispositivo_id, @usuario_id, @orden_id, @tipo, 'rechazada', @resultado,
        @version_base, @ocurrido_en_telefono, @ocurrido_en)
ON CONFLICT (id) DO UPDATE SET
    dispositivo_id = EXCLUDED.dispositivo_id, orden_id = EXCLUDED.orden_id, tipo = EXCLUDED.tipo,
    resultado = EXCLUDED.resultado, version_base = EXCLUDED.version_base,
    ocurrido_en_telefono = EXCLUDED.ocurrido_en_telefono, ocurrido_en = EXCLUDED.ocurrido_en, updated_at = now()
WHERE campo.operaciones_sync.estado = 'rechazada' AND campo.operaciones_sync.usuario_id = EXCLUDED.usuario_id;

-- name: CandadoCambiosTecnico :exec
-- Serializa el feed de un técnico: sus filas toman id en orden de COMMIT.
SELECT pg_advisory_xact_lock(hashtextextended(concat('campo.cambios:', @tecnico_id::bigint), 0));

-- name: CrearCambio :exec
INSERT INTO campo.orden_cambios (tecnico_id, orden_id, tipo) VALUES (@tecnico_id, @orden_id, @tipo);

-- name: UltimoCambio :one
SELECT coalesce(max(id), 0)::bigint FROM campo.orden_cambios WHERE tecnico_id = @tecnico_id;

-- name: ParadasTerminadas :many
-- De esas órdenes, las que el técnico ya terminó (siguen siendo suyas aunque salgan del paquete) y
-- las que hoy son de otra persona.
SELECT id, (tecnico_id IS NOT DISTINCT FROM @tecnico_id::bigint)::boolean AS suya, (estado IN ('cerrada', 'fallida'))::boolean AS terminada
FROM campo.ordenes WHERE id = ANY(@ids::bigint[]);

-- name: MarcaRutas :one
-- Cambia cuando se publica, reemplaza o desactualiza una ruta del técnico de ayer en adelante.
SELECT COALESCE(string_agg(id::text || '.' || version::text, ',' ORDER BY id), '')::text FROM agenda.rutas
WHERE tecnico_id = @tecnico_id AND estado = 'publicada' AND fecha >= current_date - 1;

-- name: CambiosDesde :many
SELECT * FROM campo.orden_cambios WHERE tecnico_id = @tecnico_id AND id > @despues_de ORDER BY id LIMIT @limite;

-- name: TuvoOrden :one
-- La orden estuvo asignada al técnico (para distinguir «reasignada» de «no existe»).
SELECT EXISTS (SELECT 1 FROM campo.orden_cambios WHERE tecnico_id = @tecnico_id AND orden_id = @orden_id);

-- Agenda (lectura de agenda.*) ------------------------------------------------------

-- name: BodegaDeTecnico :one
-- La bodega de Argos de la ficha de agenda del técnico (usuario).
SELECT bodega_id FROM agenda.tecnicos WHERE usuario_id = @usuario_id AND activo;

-- name: BodegaDeSuCuadrilla :many
-- La bodega es la de la cuadrilla actual del técnico en la empresa (contrato 0.11.0 §3.9): ficha
-- activa en una cuadrilla activa y la bodega vista en Argos para esa cuadrilla y empresa. Al quitar
-- al técnico de la cuadrilla deja de serlo en ese momento (corte de sus lotes con esa bodega).
-- FOR SHARE de la ficha (B-268-3): quitarlo de la cuadrilla (UPDATE de la ficha) espera a esta
-- transacción, y si ya lo estaban quitando, esta espera y relee la ficha nueva.
SELECT t.id FROM agenda.tecnicos t
JOIN agenda.cuadrillas c ON c.id = t.cuadrilla_id AND c.activa
JOIN integracion.argos_bodegas_cuadrilla bc ON bc.cuadrilla_id = t.cuadrilla_id
WHERE t.usuario_id = @usuario_id AND t.activo AND bc.bodega_id = @bodega_id AND bc.empresa_id = @empresa_id
FOR SHARE OF t;

-- name: BodegaPersonalDelTecnico :one
-- La bodega es la personal del técnico en la empresa de la orden (M-268-1): la vista en mi-bodega
-- para ese usuario y empresa. Sin empresa (modo sin conector), la de su ficha.
SELECT (EXISTS (
    SELECT 1 FROM integracion.argos_bodegas_tecnico bt
    WHERE bt.usuario_id = @usuario_id AND bt.bodega_id = @bodega_id AND bt.empresa_id = @empresa_id
) OR (@empresa_id::bigint = 0 AND EXISTS (
    SELECT 1 FROM agenda.tecnicos t WHERE t.usuario_id = @usuario_id AND t.activo AND t.bodega_id = @bodega_id
)))::boolean;

-- name: EsBodegaDeTecnicoOCuadrilla :one
-- La bodega es de una cuadrilla o la personal de un técnico según Argos (0.13.1 §3.9): desde el panel
-- no se usa (despacho solo con bodegas tipo = bodega).
SELECT (EXISTS (SELECT 1 FROM integracion.argos_bodegas_cuadrilla bc WHERE bc.bodega_id = @bodega::bigint)
     OR EXISTS (SELECT 1 FROM integracion.argos_bodegas_tecnico bt WHERE bt.bodega_id = @bodega::bigint)
     OR EXISTS (SELECT 1 FROM agenda.tecnicos ft WHERE ft.bodega_id = @bodega::bigint))::boolean;

-- name: BodegasPermitidas :many
-- Las bodegas que el técnico puede elegir en la empresa (personal y de su cuadrilla actual): las
-- únicas cuyas existencias se leen de Argos para el lote (B-268-2).
SELECT bt.bodega_id FROM integracion.argos_bodegas_tecnico bt WHERE bt.usuario_id = @usuario_id AND bt.empresa_id = @empresa_id
UNION
SELECT bc.bodega_id FROM agenda.tecnicos t
JOIN agenda.cuadrillas c ON c.id = t.cuadrilla_id AND c.activa
JOIN integracion.argos_bodegas_cuadrilla bc ON bc.cuadrilla_id = t.cuadrilla_id
WHERE t.usuario_id = @usuario_id AND t.activo AND bc.empresa_id = @empresa_id
UNION
SELECT t.bodega_id FROM agenda.tecnicos t WHERE @empresa_id::bigint = 0 AND t.usuario_id = @usuario_id AND t.activo AND t.bodega_id IS NOT NULL;

-- name: VinculoArgosDeTecnico :one
-- El vínculo con Argos de la ficha del técnico (contrato 0.5.0 §3.3): va como tecnico en orden.cerrada.
SELECT coalesce(argos_id_externo, '')::text AS id_externo FROM agenda.tecnicos WHERE usuario_id = @usuario_id;

-- name: CitasDeOrdenes :many
SELECT * FROM agenda.citas WHERE orden_id = ANY(@ordenes::bigint[]);

-- Retiro automático (argos.servicio_retirado) ----------------------------------------

-- name: CandadoRetiroServicio :exec
SELECT pg_advisory_xact_lock(hashtextextended(concat('campo.retiro:', @servicio_id::bigint), 0));

-- name: RetiroAbiertoDeServicio :one
-- Una orden de retiro del servicio que no terminó (una fallida también cuenta: se reprograma).
SELECT o.id FROM campo.ordenes o
JOIN campo.tipos_orden tp ON tp.id = o.tipo_id
WHERE o.servicio_id = @servicio_id AND tp.codigo = 'retiro'
  AND o.estado NOT IN ('cerrada', 'cancelada')
  AND (sqlc.narg(empresa_id)::bigint IS NULL AND o.empresa_id IS NULL OR o.empresa_id = sqlc.narg(empresa_id))
ORDER BY o.id
LIMIT 1;

-- Posiciones en vivo ------------------------------------------------------------------

-- name: AsegurarParticionPosiciones :exec
SELECT campo.asegurar_particion_posiciones(@fecha::timestamptz);

-- name: ContarLotePosiciones :one
-- Ventana fija de un minuto por técnico: devuelve los lotes de la ventana contando este.
INSERT INTO campo.posiciones_limite AS l (tecnico_id, ventana_inicio, lotes)
VALUES (@tecnico_id, @ahora, 1)
ON CONFLICT (tecnico_id) DO UPDATE SET
    lotes = (CASE WHEN l.ventana_inicio <= EXCLUDED.ventana_inicio - interval '1 minute' THEN 1 ELSE l.lotes + 1 END),
    ventana_inicio = (CASE WHEN l.ventana_inicio <= EXCLUDED.ventana_inicio - interval '1 minute'
                           THEN EXCLUDED.ventana_inicio ELSE l.ventana_inicio END),
    updated_at = now()
RETURNING lotes, ventana_inicio;

-- name: InsertarPosiciones :execrows
-- Un punto por técnico y hora (reenviar un lote no duplica).
INSERT INTO campo.posiciones (tecnico_id, empresa_id, lat, lon, precision_m, velocidad, rumbo, dispositivo_id, registrada_en)
SELECT @tecnico_id, sqlc.narg(empresa_id)::bigint, p.lat, p.lon, p.precision_m, p.velocidad, p.rumbo, sqlc.narg(dispositivo_id)::text, p.registrada_en
FROM jsonb_to_recordset(@puntos::jsonb)
     AS p (lat double precision, lon double precision, precision_m double precision, velocidad double precision,
           rumbo double precision, registrada_en timestamptz)
ON CONFLICT (tecnico_id, registrada_en) DO NOTHING;

-- name: GuardarUltimaPosicion :exec
-- La más reciente por técnico y empresa (solo si es más nueva que la guardada).
INSERT INTO campo.posiciones_ultimas (tecnico_id, empresa_id, lat, lon, precision_m, velocidad, rumbo, dispositivo_id, registrada_en, recibida_en)
VALUES (@tecnico_id, sqlc.narg(empresa_id), @lat, @lon, sqlc.narg(precision_m), sqlc.narg(velocidad), sqlc.narg(rumbo), sqlc.narg(dispositivo_id), @registrada_en, @recibida_en)
ON CONFLICT (tecnico_id, empresa_id) DO UPDATE SET
    lat = EXCLUDED.lat, lon = EXCLUDED.lon, precision_m = EXCLUDED.precision_m, velocidad = EXCLUDED.velocidad,
    rumbo = EXCLUDED.rumbo, dispositivo_id = EXCLUDED.dispositivo_id, registrada_en = EXCLUDED.registrada_en,
    recibida_en = EXCLUDED.recibida_en, updated_at = now()
WHERE campo.posiciones_ultimas.registrada_en < EXCLUDED.registrada_en;

-- name: UltimasPosiciones :many
-- Última posición de cada técnico en la empresa, según el alcance del actor (cuadrilla del
-- técnico o las zonas que atiende su cuadrilla, de la empresa activa; una cuadrilla sin zonas no
-- la ve quien tiene alcance por zona).
SELECT p.*, u.nombre, t.id AS ficha_id, t.cuadrilla_id
FROM campo.posiciones_ultimas p
JOIN nucleo.usuarios u ON u.id = p.tecnico_id
LEFT JOIN agenda.tecnicos t ON t.usuario_id = p.tecnico_id
WHERE (@todas_empresas::boolean
       OR (sqlc.narg(empresa_id)::bigint IS NULL AND p.empresa_id IS NULL)
       OR p.empresa_id = sqlc.narg(empresa_id))
  AND p.registrada_en >= @desde
  AND (sqlc.narg(tecnico_id)::bigint IS NULL OR p.tecnico_id = sqlc.narg(tecnico_id))
  AND (sqlc.narg(cuadrilla_id)::bigint IS NULL OR t.cuadrilla_id = sqlc.narg(cuadrilla_id))
  AND (sqlc.narg(zona_id)::bigint IS NULL
       OR (t.cuadrilla_id IS NOT NULL
           AND (NOT EXISTS (SELECT 1 FROM agenda.cuadrilla_zonas cz WHERE cz.cuadrilla_id = t.cuadrilla_id)
                OR EXISTS (SELECT 1 FROM agenda.cuadrilla_zonas cz WHERE cz.cuadrilla_id = t.cuadrilla_id AND cz.zona_id = sqlc.narg(zona_id)))))
  AND (@alcance_global::boolean
       OR EXISTS (SELECT 1 FROM agenda.cuadrillas c
                  WHERE c.id = t.cuadrilla_id
                    AND (c.empresa_id = sqlc.narg(empresa_id) OR (c.empresa_id IS NULL AND @cuadrilla_comun::boolean))
                    AND (c.id = ANY(@cuadrillas::bigint[])
                         OR EXISTS (SELECT 1 FROM agenda.cuadrilla_zonas cz
                                    WHERE cz.cuadrilla_id = c.id AND cz.zona_id = ANY(@zonas::bigint[])))))
ORDER BY u.nombre, p.tecnico_id
LIMIT 1000;

-- name: PurgarPosiciones :one
SELECT campo.purgar_posiciones(@limite::timestamptz)::integer;

-- name: PurgarUltimasPosiciones :execrows
DELETE FROM campo.posiciones_ultimas WHERE registrada_en < @limite;

-- name: CandadoPosicionesTecnico :exec
-- Serializa los lotes de un técnico (el intervalo mínimo se mide contra lo ya guardado).
SELECT pg_advisory_xact_lock(hashtextextended(concat('campo.posiciones:', @tecnico_id::bigint), 0));

-- name: PosicionesCercanas :many
-- Horas de las posiciones guardadas del técnico en [desde, hasta], en orden.
SELECT registrada_en FROM campo.posiciones
WHERE tecnico_id = @tecnico_id AND registrada_en BETWEEN @desde AND @hasta
ORDER BY registrada_en;

-- Datos de Argos cambiados (servicio.datos_cambiados / cliente.actualizado, contrato 0.5.0) -------

-- name: MarcarDatosArgos :many
-- Órdenes abiertas del servicio (o del cliente, sin servicio en la orden): conservan lo que copiaron
-- y quedan marcadas «dato de Argos cambió» con los campos acumulados. No sube la versión. Cada aviso
-- nuevo mueve `en` (siempre creciente), aunque repita campos: quien leyó la marca antes (avisoEn)
-- recibe 409 al atenderla. Solo el reproceso del mismo webhook (@entrante_id) no la mueve.
UPDATE campo.ordenes o
SET datos_argos_cambiados_en = CASE
        WHEN o.datos_argos_cambiados_en IS NOT NULL AND sqlc.narg(entrante_id)::bigint IS NOT NULL
             AND o.datos_argos_entrante_id = sqlc.narg(entrante_id)::bigint THEN o.datos_argos_cambiados_en
        ELSE GREATEST(@cambiado_en::timestamptz, o.datos_argos_cambiados_en + interval '1 microsecond')
    END,
    datos_argos_entrante_id = coalesce(sqlc.narg(entrante_id)::bigint, o.datos_argos_entrante_id),
    datos_argos_campos = ARRAY(SELECT DISTINCT c FROM unnest(o.datos_argos_campos || @campos::text[]) AS c ORDER BY c),
    updated_at = now()
WHERE o.estado NOT IN ('cerrada', 'fallida', 'cancelada')
  AND ((sqlc.narg(servicio_id)::bigint IS NOT NULL AND o.servicio_id = sqlc.narg(servicio_id)::bigint)
    OR (sqlc.narg(cliente_id)::bigint IS NOT NULL AND o.cliente_id = sqlc.narg(cliente_id)::bigint
        AND (@solo_sin_servicio::boolean = false OR o.servicio_id IS NULL)))
RETURNING o.id, o.numero, o.empresa_id;

-- name: AplicarDatosArgosOrden :one
-- Despacho aplica a la orden los datos actuales de la instantánea de Argos (dirección, coordenadas,
-- referencia y contacto, ya calculados por el caso de uso). De la marca «dato de Argos cambió» quedan
-- solo @campos_restantes (sin ninguno, se quita). Sube la versión: con una versión vieja no actualiza
-- nada (409).
UPDATE campo.ordenes SET
    direccion = @direccion, lat = sqlc.narg(lat), lon = sqlc.narg(lon), referencia = sqlc.narg(referencia),
    contacto_nombre = sqlc.narg(contacto_nombre), contacto_telefono = sqlc.narg(contacto_telefono),
    datos_argos_campos = @campos_restantes::text[],
    datos_argos_cambiados_en = CASE WHEN cardinality(@campos_restantes::text[]) = 0 THEN NULL ELSE datos_argos_cambiados_en END,
    version = version + 1, updated_at = now()
WHERE id = @id AND version = @version
RETURNING *;

-- name: DescartarDatosArgosOrden :one
-- Despacho revisó el aviso y la orden se queda con lo suyo: solo se quita la marca.
UPDATE campo.ordenes SET
    datos_argos_cambiados_en = NULL, datos_argos_campos = '{}', version = version + 1, updated_at = now()
WHERE id = @id AND version = @version
RETURNING *;

-- Ajustes de la app de campo por empresa ---------------------------------------------

-- name: AjustesDeEmpresa :one
SELECT * FROM campo.ajustes WHERE coalesce(empresa_id, 0) = coalesce(sqlc.narg(empresa_id)::bigint, 0);

-- name: AjustesDeEmpresaParaActualizar :one
SELECT * FROM campo.ajustes WHERE coalesce(empresa_id, 0) = coalesce(sqlc.narg(empresa_id)::bigint, 0) FOR UPDATE;

-- name: CrearAjustes :one
INSERT INTO campo.ajustes (empresa_id, tecnicos_toman_libres, activacion_modo, cierre_exige_bienvenida, cierre_exige_claves)
VALUES (sqlc.narg(empresa_id), @tecnicos_toman_libres, @activacion_modo, @cierre_exige_bienvenida, @cierre_exige_claves)
RETURNING *;

-- name: GuardarAjustes :one
UPDATE campo.ajustes SET tecnicos_toman_libres = @tecnicos_toman_libres, activacion_modo = @activacion_modo,
    cierre_exige_bienvenida = @cierre_exige_bienvenida, cierre_exige_claves = @cierre_exige_claves, version = version + 1, updated_at = now()
WHERE id = @id AND version = @version
RETURNING *;

-- Órdenes libres (el técnico toma una) ------------------------------------------------

-- name: ZonasDeTecnico :one
-- La cuadrilla de la ficha activa del técnico y las zonas que atiende (vacías sin ficha).
SELECT t.cuadrilla_id,
       coalesce((SELECT array_agg(cz.zona_id ORDER BY cz.zona_id) FROM agenda.cuadrilla_zonas cz
                 WHERE cz.cuadrilla_id = t.cuadrilla_id), '{}')::bigint[] AS zonas
FROM agenda.tecnicos t WHERE t.usuario_id = @usuario_id AND t.activo;

-- name: OrdenesLibres :many
-- Órdenes de la empresa sin técnico y pendientes (las que admiten asignación sin cita), de las
-- zonas o cuadrillas dadas: con cuadrilla, solo si es una de ellas; sin cuadrilla, por la zona
-- (como esTomable). Hasta 1000: el orden por distancia se calcula en Go.
SELECT * FROM campo.ordenes
WHERE tecnico_id IS NULL AND estado = 'pendiente'
  AND (@todas_empresas::boolean OR empresa_id IS NOT DISTINCT FROM sqlc.narg(empresa_id)::bigint)
  AND (CASE WHEN cuadrilla_id IS NOT NULL THEN cuadrilla_id = ANY(@cuadrillas::bigint[])
            ELSE zona_id = ANY(@zonas::bigint[]) END)
ORDER BY id
LIMIT 1000;

-- name: UltimaPosicionDeTecnico :one
SELECT lat, lon, registrada_en FROM campo.posiciones_ultimas
WHERE tecnico_id = @tecnico_id AND empresa_id IS NOT DISTINCT FROM sqlc.narg(empresa_id)::bigint;

-- name: NombreDeUsuario :one
SELECT nombre FROM nucleo.usuarios WHERE id = @id;

-- name: NombresDeZonas :many
SELECT id, nombre FROM agenda.zonas WHERE id = ANY(@ids::bigint[]) ORDER BY nombre;

-- name: OrdenesAbiertasDeCliente :many
-- Órdenes vivas (ni cerradas, ni fallidas, ni canceladas) de un cliente en la empresa, de esos tipos,
-- con su programación y la ventana acordada. Para el asistente de IA (conversaciones.md §17.10).
SELECT o.id, o.numero, o.estado, o.version, o.origen, o.cliente_id, o.servicio_id, o.zona_id, t.codigo AS tipo,
    o.programada_inicio, c.ventana_inicio, c.ventana_fin, coalesce(o.idempotencia, '')::text AS idempotencia
FROM campo.ordenes o
JOIN campo.tipos_orden t ON t.id = o.tipo_id
LEFT JOIN agenda.citas c ON c.orden_id = o.id
WHERE o.cliente_id = @cliente_id AND o.empresa_id IS NOT DISTINCT FROM sqlc.narg('empresa_id')::bigint
  AND o.estado NOT IN ('cerrada', 'fallida', 'cancelada') AND t.codigo = ANY(@tipos::text[])
ORDER BY o.id;

-- name: OrdenesDelAsistenteRecientes :one
-- Órdenes que creó el asistente de IA en la empresa en las últimas 24 h (tope por día, §17.10).
SELECT count(*)::bigint FROM campo.ordenes o
WHERE o.origen = 'asistente' AND o.empresa_id IS NOT DISTINCT FROM sqlc.narg('empresa_id')::bigint
  AND o.created_at >= now() - interval '24 hours';

-- name: MarcarEnviadoAlAplicar :exec
-- El cambio o el intento ya se encoló hacia Argos al aplicarse (0.14.0 §3.10).
UPDATE campo.orden_equipos SET enviado_al_aplicar = true WHERE id = @id;

-- name: IntentosDeUnidadEnOrden :one
-- Intentos de recuperación de la unidad en la orden (con Argos < 0.14.0, uno por unidad y orden).
SELECT count(*)::int FROM campo.orden_equipos WHERE orden_id = @orden_id AND accion = 'no_recuperado' AND unidad_id = @unidad_id;

-- name: DejoAlgunaCuadrilla :one
-- El usuario dejó alguna cuadrilla (para leer de Argos la bodega de la unidad que entra, M-7).
SELECT EXISTS (SELECT 1 FROM agenda.cuadrilla_miembros WHERE usuario_id = @usuario_id AND hasta IS NOT NULL)::boolean;
-- --- Paso «Confirmar titular y plan» (contrato argosisp.md 0.10.0 §3.4, B18) -------------------

-- name: TitularDeOrden :one
SELECT * FROM campo.orden_titular WHERE orden_id = @orden_id;

-- name: ContratoPorFirmarDeOrden :one
-- B20: el contrato regenerado en la instalación (comercial), en borrador, que se firma en la orden.
SELECT id, numero, version FROM comercial.contratos
WHERE estado = 'borrador' AND (contenido->>'ordenId') = (@orden_id::bigint)::text
ORDER BY id DESC LIMIT 1;

-- name: GuardarTitular :one
-- Lo que ya se registró del paso (sin el documento ni los datos de contacto). La orden está tomada
-- con candado: no hay dos escrituras a la vez. en_revision también la pone la cola de pendientes
-- (titular_no_coincide): se conserva si ya estaba (solo la levanta levantar_revision).
INSERT INTO campo.orden_titular (
    orden_id, empresa_id, quien_firma, documento_tipo, nombre, identidad_pendiente_id, ultimo_pendiente_id,
    tomas, cambios_titular, datos_n, cambios_plan, plan_id, validada_por, validada_motivo, validada_en,
    en_revision, revision_desde, tipo_titular
) VALUES (
    @orden_id, sqlc.narg(empresa_id), sqlc.narg(quien_firma), sqlc.narg(documento_tipo), sqlc.narg(nombre),
    sqlc.narg(identidad_pendiente_id), sqlc.narg(ultimo_pendiente_id), @tomas, @cambios_titular, @datos_n, @cambios_plan,
    sqlc.narg(plan_id), sqlc.narg(validada_por), sqlc.narg(validada_motivo), sqlc.narg(validada_en),
    @en_revision, sqlc.narg(revision_desde), sqlc.narg(tipo_titular)
)
ON CONFLICT (orden_id) DO UPDATE SET
    quien_firma = EXCLUDED.quien_firma, documento_tipo = EXCLUDED.documento_tipo, nombre = EXCLUDED.nombre,
    tipo_titular = EXCLUDED.tipo_titular,
    identidad_pendiente_id = EXCLUDED.identidad_pendiente_id, ultimo_pendiente_id = EXCLUDED.ultimo_pendiente_id,
    tomas = EXCLUDED.tomas, cambios_titular = EXCLUDED.cambios_titular, datos_n = EXCLUDED.datos_n,
    cambios_plan = EXCLUDED.cambios_plan, plan_id = EXCLUDED.plan_id, validada_por = EXCLUDED.validada_por,
    validada_motivo = EXCLUDED.validada_motivo, validada_en = EXCLUDED.validada_en,
    -- La marca la pone también la cola (sin candado de la orden): nunca se quita aquí.
    en_revision = campo.orden_titular.en_revision OR EXCLUDED.en_revision,
    revision_desde = coalesce(campo.orden_titular.revision_desde, EXCLUDED.revision_desde),
    version = campo.orden_titular.version + 1, updated_at = now()
RETURNING *;

-- name: LevantarRevisionTitular :one
-- Un supervisor levanta la revisión por titular_no_coincide (con motivo).
UPDATE campo.orden_titular
SET en_revision = false, revision_levantada_por = @usuario, revision_motivo = @motivo, revision_levantada_en = @ahora,
    version = version + 1, updated_at = now()
WHERE orden_id = @orden_id AND en_revision
RETURNING *;

-- name: EstadoServicioArgos :one
-- Estado del servicio en la instantánea de Argos ('' si no lo trae).
SELECT estado FROM integracion.argos_servicios WHERE id = @id;

-- name: ModosDeProspectos :many
-- Modo (residencial o empresarial) de los prospectos de las órdenes: filtra los planes permitidos
-- del paquete del día (§3.4.5) y decide el modo del titular (§3.4.2). Sin modo, residencial.
SELECT id, coalesce(modo, 'residencial')::text AS modo FROM comercial.prospectos WHERE id = ANY(@ids::bigint[]);

-- name: OrdenesAbiertasDeServicio :many
-- B17: las órdenes abiertas del servicio que aún no están en el titular nuevo (las cerradas
-- conservan el cliente con que se cerraron), con candado en orden de id: se mueven con guardar.
SELECT * FROM campo.ordenes
WHERE servicio_id = @servicio_id AND estado NOT IN ('cerrada', 'fallida', 'cancelada')
  AND cliente_id IS DISTINCT FROM @cliente_id
ORDER BY id
FOR UPDATE;

-- name: TitularDeServicioArgos :one
-- B17 (MEDIA 2 de #280): el titular del servicio en la instantánea de Argos, con candado
-- compartido: el aviso de campo solo mueve si sigue siendo el del evento.
SELECT cliente_id FROM integracion.argos_servicios WHERE id = @id FOR SHARE;

-- name: CambioSinRevisionDeOrden :one
-- B20 (verificación de #280): un cambio de plan o de titular de una orden de una venta de Iris cuya
-- revisión todavía no está firmada: sin terminar en la cola (pendiente, en_curso, bloqueado o
-- agotado: se reintenta), o hecho en Argos (o resuelto a mano por un supervisor que lo corrigió en
-- Argos) sin su revisión (iris:venta:<clave>) aceptada (firmada) o reemplazada por una posterior:
-- falta la revisión (llega por el relay), o falta regenerar o firmar su contrato. Con él, la
-- instalación no cierra sin la firma (solo un supervisor, con motivo). Las órdenes sin prospecto
-- ganado quedan fuera: B6 de una venta hecha en Argos es de Argos.
SELECT p.operacion, p.estado, p.idempotency_key,
       (SELECT pr.id FROM comercial.prospectos pr WHERE pr.orden_id = @orden_id::bigint AND pr.estado = 'ganado' ORDER BY pr.id LIMIT 1)::bigint AS prospecto_id
FROM integracion.pendientes p
WHERE p.entidad = 'orden' AND p.entidad_id = (@orden_id::bigint)::text
  AND p.operacion IN ('cambiar_plan', 'cambiar_titular')
  AND EXISTS (SELECT 1 FROM comercial.prospectos pr WHERE pr.orden_id = @orden_id::bigint AND pr.estado = 'ganado')
  AND (p.estado IN ('pendiente', 'en_curso', 'bloqueado', 'agotado')
       OR ((p.estado = 'hecho' OR (p.estado = 'resuelto_manual' AND p.resuelto_como = 'manual'))
           AND NOT EXISTS (SELECT 1 FROM comercial.cotizaciones c
                           WHERE c.idempotencia = 'iris:venta:' || p.idempotency_key AND c.estado IN ('aceptada', 'reemplazada'))))
ORDER BY p.id DESC LIMIT 1;

-- Corte manual de respaldo (contrato argosisp.md 0.15.0 §13.2, B34) ---------------------------

-- name: CorteManualPorClave :one
-- Sin candado: para saber la orden y bloquearla antes que la solicitud (orden → corte).
SELECT * FROM campo.cortes_manuales WHERE conector_id = @conector_id AND solicitud_id = @solicitud_id;

-- name: CorteManualParaActualizar :one
SELECT * FROM campo.cortes_manuales WHERE conector_id = @conector_id AND solicitud_id = @solicitud_id FOR UPDATE;

-- name: CorteManualDeOrden :one
SELECT * FROM campo.cortes_manuales WHERE orden_id = @orden_id;

-- name: CorteManualDeOrdenParaActualizar :one
SELECT * FROM campo.cortes_manuales WHERE orden_id = @orden_id FOR UPDATE;

-- name: CrearCorteManual :one
INSERT INTO campo.cortes_manuales (
    solicitud_id, conector_id, empresa_id, servicio_id, cliente_id, accion, causa, componente, solicitada_en,
    version_argos, estado, descarte, orden_id, entrante_id
) VALUES (
    @solicitud_id, @conector_id, @empresa_id, @servicio_id, sqlc.narg(cliente_id), @accion, @causa, @componente,
    sqlc.narg(solicitada_en), @version_argos, @estado, sqlc.narg(descarte), sqlc.narg(orden_id), sqlc.narg(entrante_id)
)
RETURNING *;

-- name: GuardarCorteManual :one
UPDATE campo.cortes_manuales SET
    version_argos = @version_argos, version_iris = @version_iris, estado = @estado, descarte = sqlc.narg(descarte),
    motivo_codigo = sqlc.narg(motivo_codigo), cancelacion_pedida = @cancelacion_pedida, orden_id = sqlc.narg(orden_id),
    causa = @causa, entrante_id = sqlc.narg(entrante_id), updated_at = now()
WHERE conector_id = @conector_id AND solicitud_id = @solicitud_id
RETURNING *;

-- name: ResultadoCorteDeOrden :one
-- La marca vigente del ítem «resultado» del checklist de cierre de la orden (texto de la opción), solo
-- del formulario de su tipo (la plantilla de corte o reconexión de la orden): un formulario agregado
-- aparte con un ítem «resultado» no cuenta.
SELECT (c.valor #>> '{}')::text AS valor
FROM campo.orden_checklist c
JOIN campo.plantilla_items i ON i.id = c.item_id
JOIN campo.orden_formularios f ON f.id = c.formulario_id AND f.orden_id = c.orden_id
JOIN campo.ordenes o ON o.id = c.orden_id AND o.plantilla_id = f.plantilla_id
JOIN campo.plantillas_checklist p ON p.id = f.plantilla_id
WHERE c.orden_id = @orden_id AND i.codigo = 'resultado' AND f.origen = 'tipo' AND f.quitado_en IS NULL
  AND p.tipo_codigo IN ('corte_catv', 'reconexion_catv')
ORDER BY c.ocurrido_en DESC
LIMIT 1;

-- Claves de los equipos del cliente (contrato argosisp.md 0.16.0 §14) ------------------------

-- name: CierreExigeClaves :one
-- La empresa exige anotar las claves al cerrar desde la app (sin fila, no).
SELECT coalesce((SELECT cierre_exige_claves FROM campo.ajustes
                 WHERE coalesce(empresa_id, 0) = coalesce(sqlc.narg(empresa_id)::bigint, 0)), false)::boolean;

-- name: OmisionClavesDeOrdenes :many
SELECT * FROM campo.orden_claves_omision WHERE orden_id = ANY(@ordenes::bigint[]);

-- name: GuardarOmisionClaves :one
-- El técnico saltó el paso «Claves de los equipos» con motivo (el último manda).
INSERT INTO campo.orden_claves_omision (orden_id, motivo, detalle, usuario_id, operacion_id, ocurrido_en)
VALUES (@orden_id, @motivo, sqlc.narg(detalle), @usuario_id, sqlc.narg(operacion_id), @ocurrido_en)
ON CONFLICT (orden_id) DO UPDATE SET motivo = EXCLUDED.motivo, detalle = EXCLUDED.detalle, usuario_id = EXCLUDED.usuario_id,
    operacion_id = EXCLUDED.operacion_id, ocurrido_en = EXCLUDED.ocurrido_en, updated_at = now()
RETURNING *;

-- name: QuitarOmisionClaves :exec
-- Anotó una clave: ya no saltó el paso.
DELETE FROM campo.orden_claves_omision WHERE orden_id = @orden_id;

-- Datos de Argos en vivo (migración campo_tiempo_real) ---------------------------------------

-- name: TomarInstantaneasPorAvisar :many
-- Una tanda de la cola de instantáneas cambiadas (las más viejas primero), sin las apartadas ni las
-- que esperan su reintento; con @entidad y @entidad_id, solo esa (fila por fila tras una tanda que
-- falló). SKIP LOCKED: dos workers no toman la misma; un cambio que llega mientras tanto vuelve a
-- entrar a la cola al confirmar.
DELETE FROM campo.instantaneas_por_avisar
WHERE (entidad, entidad_id) IN (
    SELECT c.entidad, c.entidad_id FROM campo.instantaneas_por_avisar c
    WHERE c.apartada_en IS NULL AND (c.siguiente_en IS NULL OR c.siguiente_en <= now())
      AND (sqlc.narg(entidad)::text IS NULL OR (c.entidad = sqlc.narg(entidad)::text AND c.entidad_id = sqlc.narg(entidad_id)::bigint))
    ORDER BY c.creado_en, c.entidad, c.entidad_id
    LIMIT @limite
    FOR UPDATE SKIP LOCKED
)
RETURNING entidad, entidad_id;

-- name: InstantaneasPorAvisar :many
-- Las que se pueden tomar ahora (para tomarlas de a una tras una tanda que falló).
SELECT entidad, entidad_id FROM campo.instantaneas_por_avisar
WHERE apartada_en IS NULL AND (siguiente_en IS NULL OR siguiente_en <= now())
ORDER BY creado_en, entidad, entidad_id
LIMIT @limite;

-- name: FallaInstantanea :one
-- Una fila que falló sola: un intento más, reintento con espera (1, 2, 4… min, hasta 1 h) y, al
-- llegar a @max_intentos, apartada (no vuelve a tomarse hasta un cambio nuevo de esa entidad).
UPDATE campo.instantaneas_por_avisar
SET intentos = intentos + 1,
    siguiente_en = now() + least(interval '1 hour', interval '1 minute' * power(2, intentos)),
    apartada_en = CASE WHEN intentos + 1 >= @max_intentos::int THEN now() END
WHERE entidad = @entidad AND entidad_id = @entidad_id
RETURNING intentos, apartada_en;

-- name: OrdenesVivasDeInstantaneas :many
-- Órdenes abiertas asignadas a un técnico que muestran esos clientes o servicios de Argos.
SELECT id, numero, empresa_id, tecnico_id::bigint AS tecnico_id, cliente_id, servicio_id
FROM campo.ordenes
WHERE tecnico_id IS NOT NULL AND estado NOT IN ('cerrada', 'fallida', 'cancelada')
  AND (cliente_id = ANY(@clientes::bigint[]) OR servicio_id = ANY(@servicios::bigint[]))
ORDER BY tecnico_id, id;

-- Cambio de tipo de servicio (0.15.1 §13.4, B36) -----------------------------------------

-- name: CrearCambioTipo :one
INSERT INTO campo.cambios_tipo (
    orden_id, empresa_id, servicio_id, tipo_actual, componentes_actuales, plan_actual_id, plan_actual_nombre,
    plan_id, plan_nombre, precio, moneda, tipo_destino, componentes_destino, motivo, motivo_texto,
    requiere_router, router_id, router_nombre, router_por, router_en
) VALUES (
    @orden_id, sqlc.narg(empresa_id), @servicio_id, sqlc.narg(tipo_actual), @componentes_actuales, sqlc.narg(plan_actual_id),
    @plan_actual_nombre, @plan_id, @plan_nombre, sqlc.narg(precio), sqlc.narg(moneda), sqlc.narg(tipo_destino),
    @componentes_destino, @motivo, sqlc.narg(motivo_texto), @requiere_router, sqlc.narg(router_id), @router_nombre,
    sqlc.narg(router_por), sqlc.narg(router_en)
)
RETURNING *;

-- name: CambioTipoDeOrden :one
SELECT * FROM campo.cambios_tipo WHERE orden_id = @orden_id;

-- name: CambiosTipoDeOrdenes :many
SELECT * FROM campo.cambios_tipo WHERE orden_id = ANY(@ordenes::bigint[]);

-- name: CambioTipoParaActualizar :one
SELECT * FROM campo.cambios_tipo WHERE orden_id = @orden_id FOR UPDATE;

-- name: FijarRouterCambioTipo :one
UPDATE campo.cambios_tipo SET router_id = @router_id, router_nombre = @router_nombre, router_por = sqlc.narg(router_por),
    router_en = @router_en, version = version + 1, updated_at = now()
WHERE orden_id = @orden_id
RETURNING *;

-- name: EnvioCambioTipo :one
-- El envío en curso: la lectura del servicio (sin operación todavía) o la llamada que salió con su respuesta.
UPDATE campo.cambios_tipo SET envios = @envios, operacion = sqlc.narg(operacion), pendiente_id = @pendiente_id,
    version = version + 1, updated_at = now()
WHERE orden_id = @orden_id
RETURNING *;

-- name: CambioTipoAbiertoDeServicio :one
-- Un cambio de tipo vivo del mismo servicio (uno a la vez por servicio): la orden sin terminar o, ya
-- cerrada, con su envío a Argos todavía en la cola (una lectura cuyo cambio no salió y que nadie resolvió
-- a mano, o un pendiente que no está hecho ni resuelto a mano).
SELECT o.id, o.numero FROM campo.cambios_tipo c
JOIN campo.ordenes o ON o.id = c.orden_id
LEFT JOIN integracion.pendientes p ON p.id = c.pendiente_id
WHERE c.servicio_id = @servicio_id AND (
    o.estado NOT IN ('cerrada', 'fallida', 'cancelada')
    OR (p.operacion = 'leer_servicio' AND p.estado <> 'resuelto_manual')
    OR EXISTS (SELECT 1 FROM integracion.pendientes x WHERE x.entidad = 'orden' AND x.entidad_id = o.id::text
        AND x.operacion IN ('leer_servicio', 'cambiar_tipo', 'cambiar_plan') AND x.estado NOT IN ('hecho', 'resuelto_manual')))
ORDER BY o.id DESC LIMIT 1;

-- name: RoutersArgosDeEmpresa :many
-- Routers activos de la instantánea que sirven a la empresa (los suyos y los compartidos), para elegir
-- el router de un cambio de tipo que agrega internet o IPTV.
SELECT id, nombre, zona_id FROM integracion.argos_routers
WHERE activo AND (empresa_id IS NULL OR empresa_id = sqlc.narg(empresa_id)::bigint)
ORDER BY nombre, id;

-- name: RouterArgos :one
SELECT * FROM integracion.argos_routers WHERE id = @id;
