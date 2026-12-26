-- Consultas de agenda (sqlc → internal/agenda/bd).

-- Usuarios, empresas y alcances (lectura de nucleo) ----------------------------------

-- name: UsuarioParaTecnico :one
SELECT id, nombre, correo, tipo, activo FROM nucleo.usuarios WHERE id = @id;

-- name: UsuariosPorIDs :many
SELECT id, nombre FROM nucleo.usuarios WHERE id = ANY(@ids::bigint[]);

-- name: AlcancesDePermisoDeUsuario :many
-- Alcances con que el usuario tiene el permiso por sus roles (zona y cuadrilla null = global).
SELECT ur.zona_id, ur.cuadrilla_id
FROM nucleo.usuarios_roles ur
JOIN nucleo.roles ra ON ra.id = ur.rol_id AND ra.activo JOIN nucleo.roles_permisos rp ON rp.rol_id = ur.rol_id
WHERE ur.usuario_id = @usuario_id AND rp.permiso = ANY(@permisos::text[]);

-- name: HayEmpresas :one
SELECT EXISTS (SELECT 1 FROM nucleo.empresas);

-- Zonas ---------------------------------------------------------------------------

-- name: ZonaPorID :one
SELECT * FROM agenda.zonas WHERE id = @id;

-- name: ZonaPorIDParaActualizar :one
SELECT * FROM agenda.zonas WHERE id = @id FOR UPDATE;

-- name: ZonasPorIDs :many
SELECT * FROM agenda.zonas WHERE id = ANY(@ids::bigint[]) ORDER BY id;

-- name: ListarZonas :many
-- Las de la empresa activa (o las sin empresa: catálogo de todas). todas_empresas: actor sistema.
SELECT * FROM agenda.zonas
WHERE (@todas_empresas::boolean OR empresa_id IS NULL OR empresa_id = sqlc.narg(empresa_id))
  AND (@incluir_inactivas::boolean OR activa)
ORDER BY nombre, id;

-- name: CrearZonaLocal :one
INSERT INTO agenda.zonas (id, empresa_id, origen, nombre, poligono)
VALUES (nextval('agenda.zonas_locales_seq'), @empresa_id, 'local', @nombre, @poligono)
RETURNING *;

-- name: GuardarZona :one
UPDATE agenda.zonas SET nombre = @nombre, poligono = @poligono, activa = @activa,
    version = version + 1, updated_at = now()
WHERE id = @id AND version = @version
RETURNING *;

-- name: ZonaArgos :one
SELECT * FROM integracion.argos_zonas WHERE id = @id;

-- name: AsegurarZonaArgos :exec
-- Espejo de una zona de Argos que llegó por un dato (instantánea de un servicio o cliente)
-- antes que el refresco del catálogo. Si ya existe, no la toca.
INSERT INTO agenda.zonas (id, empresa_id, origen, nombre, sincronizado_en)
VALUES (@id, @empresa_id, 'argos', @nombre, sqlc.narg(sincronizado_en))
ON CONFLICT (id) DO NOTHING;

-- name: EspejarZonasArgos :execrows
-- Copia el catálogo de Argos (integracion.argos_zonas) a agenda.zonas: nuevas, renombradas o de
-- otra empresa. No toca el polígono ni «activa» (lo administra Iris).
INSERT INTO agenda.zonas (id, empresa_id, origen, nombre, sincronizado_en)
SELECT a.id, a.empresa_id, 'argos', coalesce(nullif(left(btrim(a.nombre), 120), ''), 'Zona ' || a.id), a.sincronizado_en
FROM integracion.argos_zonas a
ON CONFLICT (id) DO UPDATE SET
    empresa_id = EXCLUDED.empresa_id, origen = 'argos', nombre = EXCLUDED.nombre,
    sincronizado_en = EXCLUDED.sincronizado_en, version = agenda.zonas.version + 1, updated_at = now()
WHERE (agenda.zonas.empresa_id, agenda.zonas.origen, agenda.zonas.nombre) IS DISTINCT FROM
      (EXCLUDED.empresa_id, 'argos', EXCLUDED.nombre);

-- name: DesactivarZonasSinArgos :execrows
-- Zonas de Argos que ya no están en su catálogo (solo si Iris tiene el catálogo de esa empresa).
UPDATE agenda.zonas z SET activa = false, version = version + 1, updated_at = now()
WHERE z.origen = 'argos' AND z.activa
  AND NOT EXISTS (SELECT 1 FROM integracion.argos_zonas a WHERE a.id = z.id)
  AND EXISTS (SELECT 1 FROM integracion.argos_zonas a WHERE a.empresa_id IS NOT DISTINCT FROM z.empresa_id);

-- Cuadrillas ----------------------------------------------------------------------

-- name: CuadrillaPorID :one
SELECT * FROM agenda.cuadrillas WHERE id = @id;

-- name: CuadrillaPorIDParaActualizar :one
SELECT * FROM agenda.cuadrillas WHERE id = @id FOR UPDATE;

-- name: ListarCuadrillas :many
SELECT * FROM agenda.cuadrillas
WHERE (@todas_empresas::boolean OR empresa_id IS NULL OR empresa_id = sqlc.narg(empresa_id))
  AND (@incluir_inactivas::boolean OR activa)
ORDER BY nombre, id;

-- name: CrearCuadrilla :one
INSERT INTO agenda.cuadrillas (empresa_id, nombre) VALUES (@empresa_id, @nombre) RETURNING *;

-- name: GuardarCuadrilla :one
UPDATE agenda.cuadrillas SET nombre = @nombre, activa = @activa, version = version + 1, version_argos = version_argos + 1, updated_at = now()
WHERE id = @id AND version = @version
RETURNING *;

-- name: FijarJefeCuadrilla :one
-- Asigna (o quita, con null) el jefe con la versión leída (B26). Sube las dos versiones: la del
-- panel y la que viaja a Argos.
UPDATE agenda.cuadrillas SET jefe_usuario_id = sqlc.narg(jefe_usuario_id), version = version + 1,
    version_argos = version_argos + 1, updated_at = now()
WHERE id = @id AND version = @version
RETURNING *;

-- name: RevisarCuadrilla :one
-- Cambió un miembro (ficha, vínculo I1 o usuario): versión nueva para Argos y el jefe que sigue
-- valiendo (null si dejó de ser miembro con I1). La versión del panel no cambia (nadie editó la
-- cuadrilla); la cuadrilla ya está tomada FOR UPDATE en la misma transacción.
UPDATE agenda.cuadrillas SET jefe_usuario_id = sqlc.narg(jefe_usuario_id), version_argos = version_argos + 1, updated_at = now()
WHERE id = @id
RETURNING *;

-- name: MiembrosDeCuadrilla :many
-- Miembros de la cuadrilla para Argos (§3.9): fichas activas en ella con el usuario activo. El
-- id_externo (vínculo I1) solo si el usuario opera en la empresa del evento (asignada o
-- empresas.todas global); sin empresa (modo sin conector), el vínculo tal cual.
SELECT t.id AS tecnico_id, t.usuario_id, t.argos_id_externo,
       (sqlc.narg(empresa_id)::bigint IS NULL
        OR EXISTS (SELECT 1 FROM nucleo.usuarios_empresas ue WHERE ue.usuario_id = t.usuario_id AND ue.empresa_id = sqlc.narg(empresa_id))
        OR EXISTS (SELECT 1 FROM nucleo.usuarios_roles ur JOIN nucleo.roles ra ON ra.id = ur.rol_id AND ra.activo
                   JOIN nucleo.roles_permisos rp ON rp.rol_id = ur.rol_id
                   WHERE ur.usuario_id = t.usuario_id AND rp.permiso = 'empresas.todas'
                     AND ur.zona_id IS NULL AND ur.cuadrilla_id IS NULL))::boolean AS opera_en_empresa
FROM agenda.tecnicos t
JOIN nucleo.usuarios u ON u.id = t.usuario_id
WHERE t.cuadrilla_id = @cuadrilla_id AND t.activo AND u.activo
ORDER BY t.usuario_id;

-- name: EmpresasRegistradas :many
SELECT id FROM nucleo.empresas ORDER BY id;

-- name: CuadrillasConJefe :many
-- Cuadrillas de las que el usuario es jefe (para revisarlas cuando cambia su usuario).
SELECT id FROM agenda.cuadrillas WHERE jefe_usuario_id = @usuario_id ORDER BY id;

-- name: ZonasDeCuadrillas :many
SELECT * FROM agenda.cuadrilla_zonas WHERE cuadrilla_id = ANY(@cuadrillas::bigint[]) ORDER BY cuadrilla_id, zona_id;

-- name: QuitarZonasDeCuadrilla :exec
DELETE FROM agenda.cuadrilla_zonas WHERE cuadrilla_id = @cuadrilla_id;

-- name: AgregarZonasACuadrilla :exec
INSERT INTO agenda.cuadrilla_zonas (cuadrilla_id, zona_id)
SELECT @cuadrilla_id, unnest(@zonas::bigint[]);

-- Técnicos ------------------------------------------------------------------------

-- name: TecnicoPorID :one
SELECT * FROM agenda.tecnicos WHERE id = @id;

-- name: TecnicoPorIDParaActualizar :one
SELECT * FROM agenda.tecnicos WHERE id = @id FOR UPDATE;

-- name: TecnicoPorUsuario :one
SELECT * FROM agenda.tecnicos WHERE usuario_id = @usuario_id;

-- name: TecnicosPorUsuarios :many
SELECT * FROM agenda.tecnicos WHERE usuario_id = ANY(@usuarios::bigint[]);

-- name: CrearTecnico :one
INSERT INTO agenda.tecnicos (usuario_id, cuadrilla_id, bodega_id, habilidades, base_lat, base_lon, telefono)
VALUES (@usuario_id, @cuadrilla_id, @bodega_id, @habilidades, @base_lat, @base_lon, @telefono)
RETURNING *;

-- name: GuardarTecnico :one
UPDATE agenda.tecnicos SET cuadrilla_id = @cuadrilla_id, bodega_id = @bodega_id, habilidades = @habilidades,
    base_lat = @base_lat, base_lon = @base_lon, telefono = @telefono, activo = @activo, version = version + 1, updated_at = now()
WHERE id = @id AND version = @version
RETURNING *;

-- name: ListarTecnicos :many
-- Fichas visibles: el usuario opera en la empresa (asignada o empresas.todas global; sin
-- conector, todos) y el alcance del actor cubre su cuadrilla, que es de la empresa activa (o
-- sin empresa si cuadrilla_comun): la cuadrilla está en el alcance o atiende una de sus zonas.
-- Falla cerrado: una cuadrilla sin zonas no la ve quien tiene alcance por zona.
SELECT t.*, u.nombre, u.correo, u.activo AS usuario_activo
FROM agenda.tecnicos t
JOIN nucleo.usuarios u ON u.id = t.usuario_id
WHERE (sqlc.narg(despues_de)::bigint IS NULL OR t.id > sqlc.narg(despues_de))
  AND (@todas_empresas::boolean
       OR sqlc.narg(empresa_id)::bigint IS NULL
       OR EXISTS (SELECT 1 FROM nucleo.usuarios_empresas ue WHERE ue.usuario_id = t.usuario_id AND ue.empresa_id = sqlc.narg(empresa_id))
       OR EXISTS (SELECT 1 FROM nucleo.usuarios_roles ur JOIN nucleo.roles ra ON ra.id = ur.rol_id AND ra.activo JOIN nucleo.roles_permisos rp ON rp.rol_id = ur.rol_id
                  WHERE ur.usuario_id = t.usuario_id AND rp.permiso = 'empresas.todas'
                    AND ur.zona_id IS NULL AND ur.cuadrilla_id IS NULL))
  AND (@alcance_global::boolean
       OR EXISTS (SELECT 1 FROM agenda.cuadrillas c
                  WHERE c.id = t.cuadrilla_id
                    AND (c.empresa_id = sqlc.narg(empresa_id) OR (c.empresa_id IS NULL AND @cuadrilla_comun::boolean))
                    AND (c.id = ANY(@cuadrillas::bigint[])
                         OR EXISTS (SELECT 1 FROM agenda.cuadrilla_zonas cz
                                    WHERE cz.cuadrilla_id = c.id AND cz.zona_id = ANY(@zonas::bigint[])))))
  AND (sqlc.narg(cuadrilla_id)::bigint IS NULL OR t.cuadrilla_id = sqlc.narg(cuadrilla_id))
  AND (sqlc.narg(usuario_id)::bigint IS NULL OR t.usuario_id = sqlc.narg(usuario_id))
  AND (sqlc.narg(activo)::boolean IS NULL OR (t.activo AND u.activo) = sqlc.narg(activo))
  AND (sqlc.narg(habilidad)::text IS NULL OR sqlc.narg(habilidad)::text = ANY(t.habilidades))
  AND (sqlc.narg(zona_id)::bigint IS NULL
       OR t.cuadrilla_id IS NULL
       OR NOT EXISTS (SELECT 1 FROM agenda.cuadrilla_zonas cz WHERE cz.cuadrilla_id = t.cuadrilla_id)
       OR EXISTS (SELECT 1 FROM agenda.cuadrilla_zonas cz WHERE cz.cuadrilla_id = t.cuadrilla_id AND cz.zona_id = sqlc.narg(zona_id)))
  AND (sqlc.narg(q)::text IS NULL OR u.nombre ILIKE '%' || sqlc.narg(q) || '%' OR u.correo ILIKE '%' || sqlc.narg(q) || '%')
ORDER BY t.id
LIMIT @limite;

-- name: CandidatosTecnico :many
-- Usuarios que pueden recibir ficha: personas activas sin ficha que trabajan sus órdenes en campo
-- (ordenes.ver_propias por algún rol), que operan en la empresa activa (la misma regla que
-- ListarTecnicos; sin conector, todos). Con alcance limitado del actor, solo las personas cuyo
-- rol de técnico es de una de sus zonas o cuadrillas (un rol global no lo cubre: falla cerrado).
SELECT u.id, u.nombre, u.correo
FROM nucleo.usuarios u
WHERE u.tipo = 'persona' AND u.activo
  AND (sqlc.narg(despues_de)::bigint IS NULL OR u.id > sqlc.narg(despues_de))
  AND NOT EXISTS (SELECT 1 FROM agenda.tecnicos t WHERE t.usuario_id = u.id)
  AND EXISTS (SELECT 1 FROM nucleo.usuarios_roles ur JOIN nucleo.roles ra ON ra.id = ur.rol_id AND ra.activo
              JOIN nucleo.roles_permisos rp ON rp.rol_id = ur.rol_id
              WHERE ur.usuario_id = u.id AND rp.permiso = 'ordenes.ver_propias'
                AND (@alcance_global::boolean
                     OR ur.zona_id = ANY(@zonas::bigint[])
                     OR ur.cuadrilla_id = ANY(@cuadrillas::bigint[])))
  AND (@todas_empresas::boolean
       OR sqlc.narg(empresa_id)::bigint IS NULL
       OR EXISTS (SELECT 1 FROM nucleo.usuarios_empresas ue WHERE ue.usuario_id = u.id AND ue.empresa_id = sqlc.narg(empresa_id))
       OR EXISTS (SELECT 1 FROM nucleo.usuarios_roles ur JOIN nucleo.roles ra ON ra.id = ur.rol_id AND ra.activo
                  JOIN nucleo.roles_permisos rp ON rp.rol_id = ur.rol_id
                  WHERE ur.usuario_id = u.id AND rp.permiso = 'empresas.todas'
                    AND ur.zona_id IS NULL AND ur.cuadrilla_id IS NULL))
  AND (sqlc.narg(q)::text IS NULL OR u.nombre ILIKE '%' || sqlc.narg(q) || '%' OR u.correo ILIKE '%' || sqlc.narg(q) || '%')
ORDER BY u.id
LIMIT @limite;

-- name: TurnosDeTecnicos :many
SELECT * FROM agenda.turnos WHERE tecnico_id = ANY(@tecnicos::bigint[]) ORDER BY tecnico_id, dia, inicio;

-- name: QuitarTurnos :exec
DELETE FROM agenda.turnos WHERE tecnico_id = @tecnico_id;

-- name: CrearTurno :exec
INSERT INTO agenda.turnos (tecnico_id, dia, inicio, fin) VALUES (@tecnico_id, @dia, @inicio, @fin);

-- name: TocarTecnico :one
-- Sube la versión de la ficha (turnos y capacidad son parte de ella).
UPDATE agenda.tecnicos SET version = version + 1, updated_at = now()
WHERE id = @id AND version = @version
RETURNING *;

-- name: TocarCuadrilla :one
UPDATE agenda.cuadrillas SET version = version + 1, version_argos = version_argos + 1, updated_at = now()
WHERE id = @id AND version = @version
RETURNING *;

-- Capacidad -----------------------------------------------------------------------

-- name: CapacidadesDeTecnico :many
SELECT * FROM agenda.capacidades WHERE tecnico_id = @tecnico_id ORDER BY tipo_id NULLS FIRST;

-- name: CapacidadesDeCuadrilla :many
SELECT * FROM agenda.capacidades WHERE cuadrilla_id = @cuadrilla_id ORDER BY tipo_id NULLS FIRST;

-- name: CapacidadesDeTecnicos :many
SELECT * FROM agenda.capacidades WHERE tecnico_id = ANY(@tecnicos::bigint[]) OR cuadrilla_id = ANY(@cuadrillas::bigint[]);

-- name: QuitarCapacidadesTecnico :exec
DELETE FROM agenda.capacidades WHERE tecnico_id = @tecnico_id;

-- name: QuitarCapacidadesCuadrilla :exec
DELETE FROM agenda.capacidades WHERE cuadrilla_id = @cuadrilla_id;

-- name: CrearCapacidad :exec
INSERT INTO agenda.capacidades (tecnico_id, cuadrilla_id, tipo_id, cupos, minutos)
VALUES (@tecnico_id, @cuadrilla_id, @tipo_id, @cupos, @minutos);

-- name: TiposOrden :many
SELECT id, codigo, nombre, duracion_min FROM campo.tipos_orden ORDER BY id;

-- Ausencias -----------------------------------------------------------------------

-- name: CrearAusencia :one
INSERT INTO agenda.ausencias (tecnico_id, inicio, fin, motivo, detalle, creada_por)
VALUES (@tecnico_id, @inicio, @fin, @motivo, @detalle, @creada_por)
RETURNING *;

-- name: AusenciaPorIDParaActualizar :one
SELECT * FROM agenda.ausencias WHERE id = @id FOR UPDATE;

-- name: AnularAusencia :one
UPDATE agenda.ausencias SET anulada_en = @anulada_en, anulada_por = @anulada_por, version = version + 1, updated_at = now()
WHERE id = @id AND version = @version
RETURNING *;

-- name: AusenciasEnRango :many
-- Ausencias vigentes (no anuladas) de los técnicos que tocan [desde, hasta).
SELECT * FROM agenda.ausencias
WHERE tecnico_id = ANY(@tecnicos::bigint[]) AND anulada_en IS NULL AND inicio < @hasta AND fin > @desde
ORDER BY tecnico_id, inicio;

-- name: ListarAusencias :many
SELECT * FROM agenda.ausencias
WHERE tecnico_id = @tecnico_id AND fin > @desde AND inicio < @hasta
  AND (@incluir_anuladas::boolean OR anulada_en IS NULL)
ORDER BY inicio, id;

-- Citas ---------------------------------------------------------------------------

-- name: CandadoAgendaTecnico :exec
-- Serializa las reservas de un técnico (solape y capacidad se verifican con él tomado).
SELECT pg_advisory_xact_lock(hashtextextended(concat('agenda.tecnico:', @usuario_id::bigint), 0));

-- name: CandadoAgendaCuadrilla :exec
SELECT pg_advisory_xact_lock(hashtextextended(concat('agenda.cuadrilla:', @cuadrilla_id::bigint), 0));

-- name: CitaDeOrden :one
SELECT * FROM agenda.citas WHERE orden_id = @orden_id;

-- name: CitasDeOrdenes :many
SELECT * FROM agenda.citas WHERE orden_id = ANY(@ordenes::bigint[]);

-- name: GuardarCita :one
INSERT INTO agenda.citas (orden_id, empresa_id, tecnico_id, tipo_id, inicio, fin, ventana_inicio, ventana_fin)
VALUES (@orden_id, @empresa_id, @tecnico_id, @tipo_id, @inicio, @fin, @ventana_inicio, @ventana_fin)
ON CONFLICT (orden_id) DO UPDATE SET
    empresa_id = EXCLUDED.empresa_id, tecnico_id = EXCLUDED.tecnico_id, tipo_id = EXCLUDED.tipo_id,
    inicio = EXCLUDED.inicio, fin = EXCLUDED.fin, ventana_inicio = EXCLUDED.ventana_inicio,
    ventana_fin = EXCLUDED.ventana_fin, version = agenda.citas.version + 1, updated_at = now()
RETURNING *;

-- name: QuitarCita :many
DELETE FROM agenda.citas WHERE orden_id = @orden_id RETURNING *;

-- name: Solapes :many
-- Citas del técnico que ocupan su agenda (orden programada, en camino, en sitio o pausada) y se
-- cruzan con [inicio, fin).
SELECT c.orden_id, o.numero, o.empresa_id, c.inicio, c.fin
FROM agenda.citas c
JOIN campo.ordenes o ON o.id = c.orden_id
WHERE c.tecnico_id = @tecnico_id AND c.orden_id <> @orden_id
  AND o.estado IN ('programada', 'en_camino', 'en_sitio', 'pausada')
  AND c.inicio < @fin AND c.fin > @inicio
ORDER BY c.inicio;

-- name: OcupacionTecnicos :many
-- Citas de los técnicos (usuarios) que empiezan en [desde, hasta) y cuentan para la agenda:
-- las vivas ocupan tiempo; las cerradas solo cuentan para la capacidad del día.
SELECT c.orden_id, c.tecnico_id, c.tipo_id, c.inicio, c.fin, o.estado, o.numero, o.empresa_id
FROM agenda.citas c
JOIN campo.ordenes o ON o.id = c.orden_id
WHERE c.tecnico_id = ANY(@tecnicos::bigint[]) AND c.orden_id <> @excluir_orden
  AND o.estado IN ('programada', 'en_camino', 'en_sitio', 'pausada', 'cerrada')
  AND c.inicio < @hasta AND c.fin > @desde
ORDER BY c.tecnico_id, c.inicio;

-- name: UsuariosDeCuadrilla :many
SELECT usuario_id FROM agenda.tecnicos WHERE cuadrilla_id = @cuadrilla_id;

-- name: AgendaCitas :many
-- Calendario de despacho: citas que tocan [desde, hasta) con su orden.
SELECT c.*, o.numero, o.estado, o.zona_id, o.cuadrilla_id AS orden_cuadrilla_id, o.direccion, o.lat, o.lon,
       o.cliente_id, o.servicio_id, o.version AS orden_version, o.en_sitio_en, tp.codigo AS tipo_codigo, t.cuadrilla_id AS tecnico_cuadrilla_id
FROM agenda.citas c
JOIN campo.ordenes o ON o.id = c.orden_id
JOIN campo.tipos_orden tp ON tp.id = c.tipo_id
LEFT JOIN agenda.tecnicos t ON t.usuario_id = c.tecnico_id
WHERE c.inicio < @hasta AND c.fin > @desde
  AND (@todas_empresas::boolean
       OR (sqlc.narg(empresa_id)::bigint IS NULL AND c.empresa_id IS NULL)
       OR c.empresa_id = sqlc.narg(empresa_id))
  AND (sqlc.narg(tecnico_id)::bigint IS NULL OR c.tecnico_id = sqlc.narg(tecnico_id))
  AND (sqlc.narg(cuadrilla_id)::bigint IS NULL OR t.cuadrilla_id = sqlc.narg(cuadrilla_id) OR o.cuadrilla_id = sqlc.narg(cuadrilla_id))
  AND (sqlc.narg(zona_id)::bigint IS NULL OR o.zona_id = sqlc.narg(zona_id))
  AND (@incluir_canceladas::boolean OR o.estado NOT IN ('cancelada', 'pendiente'))
  AND (@alcance_global::boolean
       OR o.zona_id = ANY(@zonas::bigint[])
       OR o.cuadrilla_id = ANY(@cuadrillas::bigint[])
       OR t.cuadrilla_id = ANY(@cuadrillas::bigint[]))
ORDER BY c.inicio, c.id
LIMIT @limite;

-- Rutas del día ---------------------------------------------------------------------

-- name: CandadoRuta :exec
-- Serializa la propuesta y la publicación de la ruta de un técnico en un día.
SELECT pg_advisory_xact_lock(hashtextextended(concat('agenda.ruta:', @tecnico_id::bigint, ':', @fecha::date), 0));

-- name: CitasParaRuta :many
-- Citas del técnico que empiezan en [desde, hasta) en la empresa (null = sin conector), de
-- órdenes suyas programadas, en curso o terminadas (las canceladas y pendientes no tienen cita).
-- urgente: la orden es de prioridad alta o su ticket es de prioridad alta o crítica (solo lectura).
SELECT c.orden_id, c.inicio, c.fin, c.ventana_inicio, c.ventana_fin,
       o.numero, o.estado, o.lat, o.lon, o.direccion, o.zona_id, o.cuadrilla_id,
       o.en_camino_en, o.en_sitio_en, o.finalizada_en, tp.codigo AS tipo_codigo, tp.duracion_min,
       (o.prioridad = 'alta' OR COALESCE(tk.prioridad IN ('alta', 'critica'), false))::boolean AS urgente
FROM agenda.citas c
JOIN campo.ordenes o ON o.id = c.orden_id
JOIN campo.tipos_orden tp ON tp.id = o.tipo_id
LEFT JOIN soporte.tickets tk ON tk.id = o.ticket_id
WHERE c.tecnico_id = @tecnico_id AND o.tecnico_id = @tecnico_id
  AND c.inicio >= @desde AND c.inicio < @hasta
  AND c.empresa_id IS NOT DISTINCT FROM sqlc.narg(empresa_id)::bigint
  AND o.empresa_id IS NOT DISTINCT FROM sqlc.narg(empresa_id)::bigint
  AND o.estado IN ('programada', 'en_camino', 'en_sitio', 'pausada', 'cerrada', 'fallida')
ORDER BY c.inicio, c.orden_id
LIMIT 101;

-- name: RutaPorID :one
SELECT * FROM agenda.rutas WHERE id = @id;

-- name: RutaPorIDParaActualizar :one
SELECT * FROM agenda.rutas WHERE id = @id FOR UPDATE;

-- name: RutaVigente :one
-- El borrador o la publicada del técnico ese día en la empresa.
SELECT * FROM agenda.rutas
WHERE tecnico_id = @tecnico_id AND fecha = @fecha AND estado = @estado
  AND empresa_id IS NOT DISTINCT FROM sqlc.narg(empresa_id)::bigint
FOR UPDATE;

-- name: RutaPublicadaDe :one
SELECT * FROM agenda.rutas
WHERE tecnico_id = @tecnico_id AND fecha = @fecha AND estado = 'publicada'
  AND empresa_id IS NOT DISTINCT FROM sqlc.narg(empresa_id)::bigint;

-- name: CrearRuta :one
INSERT INTO agenda.rutas (empresa_id, tecnico_id, fecha, estado, modo, motor, motivo_motor, origen_salida,
    salida_lat, salida_lon, sale_en, termina_en, fin_turno, distancia_m, viaje_seg, espera_seg, geometria,
    propuesta_por, propuesta_en, distancia_original_m, viaje_original_seg, salida_pedida)
VALUES (@empresa_id, @tecnico_id, @fecha, 'borrador', @modo, @motor, @motivo_motor, @origen_salida,
    @salida_lat, @salida_lon, @sale_en, @termina_en, @fin_turno, @distancia_m, @viaje_seg, @espera_seg, @geometria,
    @propuesta_por, @propuesta_en, @distancia_original_m, @viaje_original_seg, @salida_pedida)
RETURNING *;

-- name: RehacerBorrador :one
-- Una nueva propuesta sobre el borrador existente (sus paradas se reemplazan).
UPDATE agenda.rutas SET modo = @modo, motor = @motor, motivo_motor = @motivo_motor, origen_salida = @origen_salida,
    salida_lat = @salida_lat, salida_lon = @salida_lon, sale_en = @sale_en, termina_en = @termina_en,
    fin_turno = @fin_turno, distancia_m = @distancia_m, viaje_seg = @viaje_seg, espera_seg = @espera_seg,
    geometria = @geometria, propuesta_por = @propuesta_por, propuesta_en = @propuesta_en,
    distancia_original_m = @distancia_original_m, viaje_original_seg = @viaje_original_seg, salida_pedida = @salida_pedida,
    desactualizada = false, desactualizada_en = NULL, motivo_desactualizada = NULL,
    version = version + 1, updated_at = now()
WHERE id = @id AND estado = 'borrador'
RETURNING *;

-- name: QuitarParadasDeBorrador :exec
DELETE FROM agenda.ruta_paradas p USING agenda.rutas r
WHERE p.ruta_id = r.id AND r.id = @ruta_id AND r.estado = 'borrador';

-- name: CrearParadas :exec
INSERT INTO agenda.ruta_paradas (ruta_id, posicion, orden_id, lat, lon, duracion_min, ventana_inicio, ventana_fin,
    cita_inicio, fija, llegada_estimada, salida_estimada, viaje_seg, distancia_m, espera_seg, retraso_seg, prioridad)
SELECT @ruta_id, p.posicion, p.orden_id, p.lat, p.lon, p.duracion_min, p.ventana_inicio, p.ventana_fin,
    p.cita_inicio, p.fija, p.llegada_estimada, p.salida_estimada, p.viaje_seg, p.distancia_m, p.espera_seg, p.retraso_seg, p.prioridad
FROM jsonb_to_recordset(@paradas::jsonb)
     AS p (posicion smallint, orden_id bigint, lat double precision, lon double precision, duracion_min integer,
           ventana_inicio timestamptz, ventana_fin timestamptz, cita_inicio timestamptz, fija boolean,
           llegada_estimada timestamptz, salida_estimada timestamptz, viaje_seg integer, distancia_m integer,
           espera_seg integer, retraso_seg integer, prioridad text);

-- name: ParadasDeRutas :many
-- Paradas con el estado actual de su orden (llegada y salida reales), su contacto y el nombre del
-- cliente en Argos, este solo si la instantánea es de la empresa de la orden (su clienteId pudo
-- guardarse sin verificar, con Argos caído) o un cliente sin servicios (Argos lo guarda sin empresa),
-- la misma regla que clienteEnEmpresaDeOrden y OrdenParaPush.
SELECT p.*, o.numero, o.estado, o.direccion, o.zona_id, o.cuadrilla_id, o.tecnico_id AS orden_tecnico_id,
       o.en_camino_en, o.en_sitio_en, o.finalizada_en, tp.codigo AS tipo_codigo,
       COALESCE(o.contacto_nombre, '')::text AS contacto_nombre, COALESCE(ac.nombre, '')::text AS argos_nombre
FROM agenda.ruta_paradas p
JOIN campo.ordenes o ON o.id = p.orden_id
JOIN campo.tipos_orden tp ON tp.id = o.tipo_id
LEFT JOIN integracion.argos_clientes ac ON ac.id = o.cliente_id
    AND (o.empresa_id IS NULL OR ac.empresa_id = o.empresa_id OR o.empresa_id = ANY(ac.empresas) OR ac.sin_servicios)
WHERE p.ruta_id = ANY(@rutas::bigint[])
ORDER BY p.ruta_id, p.posicion;

-- name: PublicarRuta :one
UPDATE agenda.rutas SET estado = 'publicada', publicada_por = @publicada_por, publicada_en = @publicada_en,
    version = version + 1, updated_at = now()
WHERE id = @id AND estado = 'borrador'
RETURNING *;

-- name: ReemplazarRuta :one
UPDATE agenda.rutas SET estado = 'reemplazada', reemplazada_en = @reemplazada_en, reemplazada_por_id = @reemplazada_por_id,
    version = version + 1, updated_at = now()
WHERE id = @id AND estado = 'publicada'
RETURNING *;

-- name: BloquearRutasDelDia :many
-- El borrador y luego la publicada: el mismo orden que publicar y proponer (sin interbloqueos).
SELECT id FROM agenda.rutas
WHERE tecnico_id = @tecnico_id AND fecha = @fecha AND estado IN ('borrador', 'publicada')
  AND empresa_id IS NOT DISTINCT FROM sqlc.narg(empresa_id)::bigint
ORDER BY estado, id
FOR UPDATE;

-- name: BloquearOrdenesDeRuta :many
-- Antes de tocar la ruta, sus órdenes: mover una orden también toma primero la orden y después la
-- ruta. KEY SHARE espera a quien la esté moviendo y no estorba a las demás lecturas.
SELECT id FROM campo.ordenes WHERE id = ANY(@ids::bigint[]) ORDER BY id FOR KEY SHARE;

-- name: TocarRutasDesactualizadas :exec
-- Las que ya estaban marcadas: la hora del último cambio (el recálculo espera desde ahí).
UPDATE agenda.rutas SET desactualizada_en = @ahora, updated_at = now()
WHERE tecnico_id = @tecnico_id AND fecha = @fecha AND estado IN ('borrador', 'publicada')
  AND empresa_id IS NOT DISTINCT FROM sqlc.narg(empresa_id)::bigint
  AND desactualizada;

-- name: MarcarRutasDesactualizadas :many
-- Borrador y publicada del técnico ese día (en la empresa) que todavía no estaban marcados.
UPDATE agenda.rutas SET desactualizada = true, desactualizada_en = @ahora, motivo_desactualizada = @motivo,
    version = version + 1, updated_at = now()
WHERE tecnico_id = @tecnico_id AND fecha = @fecha AND estado IN ('borrador', 'publicada')
  AND empresa_id IS NOT DISTINCT FROM sqlc.narg(empresa_id)::bigint
  AND NOT desactualizada
RETURNING *;

-- name: CandadoRecalculo :one
SELECT pg_try_advisory_xact_lock(hashtextextended('agenda.recalcular_rutas', 0));

-- name: RutasPorRecalcular :many
-- Rutas de hoy en adelante que quedaron desactualizadas y todavía no tienen una propuesta nueva
-- (una por técnico, día y empresa). antes_de deja pasar unos segundos para juntar los cambios
-- seguidos; no_antes_de acota los reintentos. Nunca sobre un borrador vigente ni sobre uno con el
-- orden puesto a mano. borrador_version: el borrador que se rehace (null = no hay).
SELECT DISTINCT ON (r.fecha, r.tecnico_id, r.empresa_id) r.tecnico_id, r.fecha, r.empresa_id, b.version AS borrador_version,
    r.salida_pedida
FROM agenda.rutas r
JOIN agenda.tecnicos t ON t.usuario_id = r.tecnico_id AND t.activo
LEFT JOIN agenda.rutas b ON b.tecnico_id = r.tecnico_id AND b.fecha = r.fecha AND b.estado = 'borrador'
    AND b.empresa_id IS NOT DISTINCT FROM r.empresa_id
WHERE r.desactualizada AND r.estado IN ('borrador', 'publicada') AND r.fecha >= @hoy
  AND r.desactualizada_en < @antes_de AND r.desactualizada_en > @no_antes_de
  AND (b.id IS NULL OR (b.desactualizada AND b.modo = 'optimizada'))
  -- El técnico sigue en la empresa (o en todas).
  AND (r.empresa_id IS NULL
       OR EXISTS (SELECT 1 FROM nucleo.usuarios_empresas ue WHERE ue.usuario_id = r.tecnico_id AND ue.empresa_id = r.empresa_id)
       OR EXISTS (SELECT 1 FROM nucleo.usuarios_roles ur JOIN nucleo.roles ra ON ra.id = ur.rol_id AND ra.activo JOIN nucleo.roles_permisos rp ON rp.rol_id = ur.rol_id
                  WHERE ur.usuario_id = r.tecnico_id AND rp.permiso = 'empresas.todas'
                    AND ur.zona_id IS NULL AND ur.cuadrilla_id IS NULL))
  -- Con algo por visitar y sin pasar de 100 paradas: si no, no hay ruta que proponer.
  AND (SELECT count(*) FROM agenda.citas c JOIN campo.ordenes o ON o.id = c.orden_id
       WHERE c.tecnico_id = r.tecnico_id AND o.tecnico_id = r.tecnico_id
         AND o.estado IN ('programada', 'en_camino', 'en_sitio', 'pausada', 'cerrada', 'fallida')
         AND c.inicio >= (r.fecha::timestamp AT TIME ZONE @zona::text)
         AND c.inicio < ((r.fecha + 1)::timestamp AT TIME ZONE @zona::text)
         AND c.empresa_id IS NOT DISTINCT FROM r.empresa_id AND o.empresa_id IS NOT DISTINCT FROM r.empresa_id) <= 100
  AND EXISTS (SELECT 1 FROM agenda.citas c JOIN campo.ordenes o ON o.id = c.orden_id
              WHERE c.tecnico_id = r.tecnico_id AND o.tecnico_id = r.tecnico_id AND o.estado = 'programada'
                AND c.inicio >= (r.fecha::timestamp AT TIME ZONE @zona::text)
                AND c.inicio < ((r.fecha + 1)::timestamp AT TIME ZONE @zona::text)
                AND c.empresa_id IS NOT DISTINCT FROM r.empresa_id AND o.empresa_id IS NOT DISTINCT FROM r.empresa_id)
-- Con borrador y publicada marcados, la salida del borrador (lo último que pidió despacho).
ORDER BY r.fecha, r.tecnico_id, r.empresa_id, r.estado
LIMIT 200;

-- name: ListarRutas :many
-- Rutas de un día en la empresa (null = sin conector; todas_empresas: actor sistema).
SELECT r.*, u.nombre AS tecnico_nombre, t.cuadrilla_id AS tecnico_cuadrilla_id,
       (SELECT count(*) FROM agenda.ruta_paradas p WHERE p.ruta_id = r.id)::integer AS paradas,
       (SELECT count(*) FROM agenda.ruta_paradas p WHERE p.ruta_id = r.id AND p.retraso_seg > 0)::integer AS fuera_de_ventana
FROM agenda.rutas r
JOIN nucleo.usuarios u ON u.id = r.tecnico_id
LEFT JOIN agenda.tecnicos t ON t.usuario_id = r.tecnico_id
WHERE r.fecha = @fecha
  AND (@todas_empresas::boolean OR r.empresa_id IS NOT DISTINCT FROM sqlc.narg(empresa_id)::bigint)
  AND (sqlc.narg(tecnico_id)::bigint IS NULL OR r.tecnico_id = sqlc.narg(tecnico_id))
  AND (sqlc.narg(cuadrilla_id)::bigint IS NULL OR t.cuadrilla_id = sqlc.narg(cuadrilla_id))
  AND (@incluir_reemplazadas::boolean OR r.estado <> 'reemplazada')
  AND (sqlc.narg(estado)::text IS NULL OR r.estado = sqlc.narg(estado))
ORDER BY u.nombre, r.tecnico_id, r.id DESC
LIMIT 500;

-- name: PosicionesDelDia :many
-- Recorrido real del técnico en [desde, hasta), en la empresa (null = sin conector).
SELECT lat, lon, precision_m, registrada_en FROM campo.posiciones
WHERE tecnico_id = @tecnico_id AND registrada_en >= @desde AND registrada_en < @hasta
  AND empresa_id IS NOT DISTINCT FROM sqlc.narg(empresa_id)::bigint
ORDER BY registrada_en
LIMIT 20000;

-- name: UltimaPosicionEnEmpresa :one
SELECT lat, lon, registrada_en FROM campo.posiciones_ultimas
WHERE tecnico_id = @tecnico_id AND empresa_id IS NOT DISTINCT FROM sqlc.narg(empresa_id)::bigint;

-- Vínculo con el usuario de Argos (contrato 0.5.0 §3.3; I1) --------------------------------

-- name: VincularArgosTecnico :one
UPDATE agenda.tecnicos
SET argos_id_externo = @id_externo, argos_correo = sqlc.narg(correo), argos_nombre = sqlc.narg(nombre),
    bodega_id = sqlc.narg(bodega_id), argos_vinculado_en = @vinculado_en, argos_vinculado_por = sqlc.narg(vinculado_por), version = version + 1, updated_at = now()
WHERE id = @id AND version = @version
RETURNING *;

-- name: DesvincularArgosTecnico :one
UPDATE agenda.tecnicos
SET argos_id_externo = NULL, argos_correo = NULL, argos_nombre = NULL, argos_vinculado_en = NULL, argos_vinculado_por = NULL,
    version = version + 1, updated_at = now()
WHERE id = @id AND version = @version
RETURNING *;

-- name: TecnicoPorArgos :one
SELECT * FROM agenda.tecnicos WHERE argos_id_externo = @id_externo;

-- Tareas propias del técnico ------------------------------------------------------

-- name: CrearTarea :one
-- Idempotente por id (uuid del teléfono): si ya existe no hace nada y no devuelve fila.
INSERT INTO agenda.tareas (id, empresa_id, tecnico_id, creada_por, que, inicio, duracion_min, fin, orden_id, cliente_id, origen)
VALUES (@id, @empresa_id, @tecnico_id, @creada_por, @que, @inicio, @duracion_min, @fin, @orden_id, @cliente_id, @origen)
ON CONFLICT (id) DO NOTHING
RETURNING *;

-- name: TareaPorID :one
SELECT * FROM agenda.tareas WHERE id = @id;

-- name: TareaPorIDParaActualizar :one
SELECT * FROM agenda.tareas WHERE id = @id FOR UPDATE;

-- name: CompletarTarea :one
UPDATE agenda.tareas SET estado = 'completada', completada_en = @completada_en, completada_por = @completada_por,
    version = version + 1, updated_at = now()
WHERE id = @id AND version = @version
RETURNING *;

-- name: AnularTarea :one
UPDATE agenda.tareas SET estado = 'anulada', anulada_en = @anulada_en, anulada_por = @anulada_por, motivo = @motivo,
    version = version + 1, updated_at = now()
WHERE id = @id AND version = @version
RETURNING *;

-- name: TareasDelTecnico :many
-- Tareas vivas (no anuladas) del técnico en la empresa que empiezan antes de @hasta: las de
-- @desde en adelante y las pendientes atrasadas.
SELECT * FROM agenda.tareas
WHERE tecnico_id = @tecnico_id AND estado <> 'anulada'
  AND (@todas_empresas::boolean OR empresa_id IS NOT DISTINCT FROM sqlc.narg('empresa_id')::bigint)
  AND inicio < @hasta AND (inicio >= @desde OR estado = 'pendiente')
ORDER BY inicio, id
LIMIT 500;

-- name: ListarTareas :many
-- Tareas de la empresa que empiezan en [desde, hasta), de los técnicos dados (o de todos con
-- @todos_tecnicos), por inicio e id (cursor).
SELECT * FROM agenda.tareas
WHERE (@todas_empresas::boolean OR empresa_id IS NOT DISTINCT FROM sqlc.narg('empresa_id')::bigint)
  AND inicio >= @desde AND inicio < @hasta
  AND (@todos_tecnicos::boolean OR tecnico_id = ANY(@tecnicos::bigint[]))
  AND (@incluir_anuladas::boolean OR estado <> 'anulada')
  AND (NOT @con_cursor::boolean OR (inicio, id) > (@cursor_inicio::timestamptz, @cursor_id::uuid))
ORDER BY inicio, id
LIMIT @limite;

-- name: ClienteArgosEnEmpresa :one
-- El cliente está en la instantánea de Argos de la empresa (propio o compartido).
SELECT EXISTS (SELECT 1 FROM integracion.argos_clientes
               WHERE id = @id AND (empresa_id = @empresa_id::bigint OR @empresa_id::bigint = ANY(empresas)));

-- name: TareasDeTecnicosEnRango :many
-- Tareas pendientes de esos técnicos (usuarios) que tocan [desde, hasta): ocupan su tiempo al
-- ofrecer huecos (HuecosOfrecibles).
SELECT tecnico_id, inicio, fin FROM agenda.tareas
WHERE tecnico_id = ANY(@tecnicos::bigint[]) AND estado = 'pendiente' AND inicio < @hasta AND fin > @desde
ORDER BY tecnico_id, inicio;

-- Vínculo con Argos de cada técnico (contrato 0.14.0 §6.6) ---------------------------------

-- name: TecnicoParaVinculo :one
-- La ficha vigente, tomada para armar un tecnico.argos_* (M-1: nada de contenido viejo).
SELECT * FROM agenda.tecnicos WHERE id = @id FOR UPDATE;

-- name: SubirVersionVinculo :one
-- Cada cambio del vínculo sube la versión una vez (entera y creciente por técnico; la misma en los
-- eventos de todas sus empresas).
UPDATE agenda.tecnicos SET version_vinculo = version_vinculo + 1 WHERE id = @id RETURNING version_vinculo;

-- name: FijarConectorVinculo :one
-- El conector del que salió el id_externo: el Argos activo al vincular.
UPDATE agenda.tecnicos t SET argos_conector_id = (
    SELECT c.id FROM integracion.conectores c WHERE c.sistema = 'argosisp' AND c.estado = 'activo' ORDER BY c.id DESC LIMIT 1)
WHERE t.id = @tecnico_id RETURNING t.argos_conector_id;

-- name: EmpresasDelUsuario :many
SELECT empresa_id FROM nucleo.usuarios_empresas WHERE usuario_id = @usuario_id ORDER BY empresa_id;

-- name: VinculosVigentesDeConector :many
-- Los vínculos vigentes que salieron de un conector (carga inicial al informar 0.14.0).
SELECT t.* FROM agenda.tecnicos t JOIN nucleo.usuarios u ON u.id = t.usuario_id
WHERE t.argos_id_externo IS NOT NULL AND t.activo AND u.activo AND t.argos_conector_id = @conector_id
ORDER BY t.id;

-- name: ConectorDeTokenArgos :one
-- El conector Argos al que Iris entregó este token (el que concilia).
SELECT id FROM integracion.conectores WHERE sistema = 'argosisp' AND token_entregado_id = @token_id;

-- name: UsuarioActivo :one
SELECT activo FROM nucleo.usuarios WHERE id = @id;
