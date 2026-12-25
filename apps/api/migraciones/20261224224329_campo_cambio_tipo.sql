-- +goose Up
-- Cambio de tipo de servicio (contrato argosisp.md 0.15.1 §13.4, A56 / B36). «Cambiar tipo de
-- servicio» en la ficha abre una orden cambio_tipo con el plan destino y su precio. Cuando el cambio
-- agrega internet o IPTV, el técnico elige el router en la visita. Al cerrarla, la cola de pendientes
-- llama a cambiar-tipo (servicio activo) o a cambiar-plan (servicio pendiente_instalacion).

ALTER TABLE campo.tipos_orden
    DROP CONSTRAINT tipos_orden_codigo_check,
    ADD CONSTRAINT tipos_orden_codigo_check
        CHECK (codigo IN ('instalacion', 'visita', 'retiro', 'cambio_equipo', 'mantenimiento', 'corte_catv', 'reconexion_catv', 'cambio_tipo'));
ALTER TABLE campo.plantillas_checklist
    DROP CONSTRAINT plantillas_checklist_tipo_codigo_check,
    ADD CONSTRAINT plantillas_checklist_tipo_codigo_check
        CHECK (tipo_codigo IN ('instalacion', 'visita', 'retiro', 'cambio_equipo', 'mantenimiento', 'corte_catv', 'reconexion_catv', 'cambio_tipo'));

-- Checklist de la visita (común, versión 1). Nada obligatorio: si el cambio solo quita algo (internet o
-- cable), Argos lo hace a distancia y la visita puede no hacer falta.
SET CONSTRAINTS campo.plantillas_checklist_version_actual_fk DEFERRED;
INSERT INTO campo.plantillas_checklist (codigo, nombre, tipo_codigo, version_actual_id) VALUES
    ('cambio_tipo', 'Cambio de tipo de servicio', 'cambio_tipo', 0);
INSERT INTO campo.plantilla_versiones (plantilla_id, numero, nombre)
SELECT id, 1, nombre FROM campo.plantillas_checklist WHERE empresa_id IS NULL AND codigo = 'cambio_tipo';
UPDATE campo.plantillas_checklist p SET version_actual_id = v.id
FROM campo.plantilla_versiones v
WHERE v.plantilla_id = p.id AND v.numero = 1 AND p.empresa_id IS NULL AND p.codigo = 'cambio_tipo';
INSERT INTO campo.plantilla_items (plantilla_id, version_id, posicion, codigo, etiqueta, tipo, obligatorio, unidad, opciones)
SELECT p.id, p.version_actual_id, i.posicion, i.codigo, i.etiqueta, i.tipo, false, '', '[]'::jsonb
FROM campo.plantillas_checklist p
JOIN (VALUES
    (1, 'equipo_configurado', '¿Quedó configurado el equipo del cliente?', 'si_no'),
    (2, 'foto_evidencia', 'Foto del equipo configurado', 'foto'),
    (3, 'observaciones', 'Observaciones', 'texto')
) AS i (posicion, codigo, etiqueta, tipo) ON true
WHERE p.empresa_id IS NULL AND p.codigo = 'cambio_tipo';
INSERT INTO campo.tipos_orden (codigo, nombre, duracion_min, plantilla_id)
SELECT 'cambio_tipo', 'Cambio de tipo de servicio', 60, p.id
FROM campo.plantillas_checklist p WHERE p.codigo = 'cambio_tipo' AND p.empresa_id IS NULL;

-- El cambio pedido, uno por orden cambio_tipo. Lo de Argos (servicio, planes, router) son ids y la
-- copia de lo que se mostró al pedirlo (nombre y precio del plan, tal como los dio Argos): Iris no
-- calcula montos; el precio nuevo lo factura Argos desde el siguiente periodo, sin prorrateo.
--   motivo: el del cuerpo de cambiar-tipo (agregar_internet, agregar_cable, quitar_internet,
--     quitar_cable u otro con motivo_texto).
--   requiere_router: el plan destino agrega internet o IPTV a un servicio que no lo tenía: el técnico
--     elige el router (router_id) antes de cerrar.
--   envios: cuántas veces salió hacia Argos (el <cambio_id> de la clave iris:tipo:<orden>:<cambio_id>
--     o iris:plan:<orden>:<cambio_id>); operacion y pendiente_id: el último envío.
CREATE TABLE campo.cambios_tipo (
    orden_id               bigint      PRIMARY KEY REFERENCES campo.ordenes (id),
    empresa_id             bigint,
    servicio_id            bigint      NOT NULL CHECK (servicio_id > 0),
    tipo_actual            text        CHECK (tipo_actual ~ '^[a-z][a-z0-9_]{0,29}$'),
    componentes_actuales   text[]      NOT NULL DEFAULT '{}',
    plan_actual_id         bigint,
    plan_actual_nombre     text        NOT NULL DEFAULT '' CHECK (char_length(plan_actual_nombre) <= 200),
    plan_id                bigint      NOT NULL CHECK (plan_id > 0),
    plan_nombre            text        NOT NULL CHECK (char_length(plan_nombre) BETWEEN 1 AND 200),
    precio                 text        CHECK (precio ~ '^-?[0-9]{1,12}(\.[0-9]{1,6})?$'),
    moneda                 text        CHECK (moneda ~ '^[A-Z]{3}$'),
    tipo_destino           text        CHECK (tipo_destino ~ '^[a-z][a-z0-9_]{0,29}$'),
    componentes_destino    text[]      NOT NULL DEFAULT '{}',
    motivo                 text        NOT NULL
                                       CHECK (motivo IN ('agregar_internet', 'agregar_cable', 'quitar_internet', 'quitar_cable', 'otro')),
    motivo_texto           text        CHECK (char_length(motivo_texto) BETWEEN 3 AND 500),
    requiere_router        boolean     NOT NULL,
    router_id              bigint      CHECK (router_id > 0),
    router_nombre          text        NOT NULL DEFAULT '' CHECK (char_length(router_nombre) <= 200),
    router_por             bigint,
    router_en              timestamptz,
    envios                 integer     NOT NULL DEFAULT 0 CHECK (envios >= 0),
    operacion              text        CHECK (operacion IN ('cambiar_tipo', 'cambiar_plan')),
    pendiente_id           bigint      REFERENCES integracion.pendientes (id),
    version                integer     NOT NULL DEFAULT 1,
    created_at             timestamptz NOT NULL DEFAULT now(),
    updated_at             timestamptz NOT NULL DEFAULT now(),
    CHECK (motivo <> 'otro' OR motivo_texto IS NOT NULL),
    CHECK (requiere_router OR router_id IS NULL),
    CHECK ((envios = 0) = (pendiente_id IS NULL))
);
CREATE INDEX cambios_tipo_servicio_idx ON campo.cambios_tipo (servicio_id);

-- La cola de pendientes también lee (GET /servicios/:id antes de cambiar-tipo, para su version): una
-- lectura sin cuerpo ni Idempotency-Key de la que depende la escritura.
ALTER TABLE integracion.pendientes
    DROP CONSTRAINT pendientes_metodo_check,
    ADD CONSTRAINT pendientes_metodo_check CHECK (metodo IN ('GET', 'POST', 'PUT', 'PATCH', 'DELETE'));

-- +goose Down
-- Con órdenes, citas, capacidades o plantillas de empresa del tipo cambio_tipo, o con pendientes de la
-- cola del cambio (cambiar_tipo y la lectura leer_servicio, aunque su orden ya no sea cambio_tipo), el
-- Down falla y dice cuántos: borrarlos o resolverlos es una decisión explícita.
-- +goose StatementBegin
DO $$
DECLARE
    ordenes integer;
    citas integer;
    capacidades integer;
    plantillas integer;
    pendientes integer;
BEGIN
    SELECT count(*) INTO ordenes FROM campo.ordenes o
    WHERE o.tipo_id IN (SELECT id FROM campo.tipos_orden WHERE codigo = 'cambio_tipo')
       OR o.plantilla_id IN (SELECT id FROM campo.plantillas_checklist WHERE tipo_codigo = 'cambio_tipo');
    SELECT count(*) INTO citas FROM agenda.citas
    WHERE tipo_id IN (SELECT id FROM campo.tipos_orden WHERE codigo = 'cambio_tipo');
    SELECT count(*) INTO capacidades FROM agenda.capacidades
    WHERE tipo_id IN (SELECT id FROM campo.tipos_orden WHERE codigo = 'cambio_tipo');
    SELECT count(*) INTO plantillas FROM campo.plantillas_checklist
    WHERE tipo_codigo = 'cambio_tipo' AND NOT (empresa_id IS NULL AND codigo = 'cambio_tipo');
    SELECT count(*) INTO pendientes FROM integracion.pendientes
    WHERE operacion IN ('cambiar_tipo', 'leer_servicio') OR metodo = 'GET';
    IF ordenes + citas + capacidades + plantillas + pendientes > 0 THEN
        RAISE EXCEPTION 'campo_cambio_tipo down: hay datos de cambio_tipo (% órdenes, % citas, % capacidades, % plantillas de empresa, % pendientes cambiar_tipo o leer_servicio); bórralos o pásalos a otro tipo antes de bajar',
            ordenes, citas, capacidades, plantillas, pendientes;
    END IF;
END
$$;
-- +goose StatementEnd
ALTER TABLE integracion.pendientes
    DROP CONSTRAINT pendientes_metodo_check,
    ADD CONSTRAINT pendientes_metodo_check CHECK (metodo IN ('POST', 'PUT', 'PATCH', 'DELETE'));
DROP TABLE campo.cambios_tipo;
DELETE FROM campo.tipos_orden WHERE codigo = 'cambio_tipo';
DELETE FROM campo.plantilla_items WHERE plantilla_id IN
    (SELECT id FROM campo.plantillas_checklist WHERE empresa_id IS NULL AND codigo = 'cambio_tipo');
DELETE FROM campo.plantilla_versiones WHERE plantilla_id IN
    (SELECT id FROM campo.plantillas_checklist WHERE empresa_id IS NULL AND codigo = 'cambio_tipo');
DELETE FROM campo.plantillas_checklist WHERE empresa_id IS NULL AND codigo = 'cambio_tipo';
SET CONSTRAINTS campo.plantillas_checklist_version_actual_fk IMMEDIATE;
ALTER TABLE campo.plantillas_checklist
    DROP CONSTRAINT plantillas_checklist_tipo_codigo_check,
    ADD CONSTRAINT plantillas_checklist_tipo_codigo_check
        CHECK (tipo_codigo IN ('instalacion', 'visita', 'retiro', 'cambio_equipo', 'mantenimiento', 'corte_catv', 'reconexion_catv'));
ALTER TABLE campo.tipos_orden
    DROP CONSTRAINT tipos_orden_codigo_check,
    ADD CONSTRAINT tipos_orden_codigo_check
        CHECK (codigo IN ('instalacion', 'visita', 'retiro', 'cambio_equipo', 'mantenimiento', 'corte_catv', 'reconexion_catv'));
-- La FK de version_actual_id vuelve a su modo (DEFERRABLE INITIALLY DEFERRED) para lo que siga en la
-- misma transacción.
SET CONSTRAINTS campo.plantillas_checklist_version_actual_fk DEFERRED;
