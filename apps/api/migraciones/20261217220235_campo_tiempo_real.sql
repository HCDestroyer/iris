-- +goose Up
-- Datos de Argos en vivo en la app de campo. Cuando cambia la instantánea de un cliente o de un
-- servicio de Argos (webhook, «Refrescar» de la ficha, primera sincronización o relectura), las
-- órdenes abiertas de un técnico que la muestran entran en su feed de cambios (campo.orden_cambios,
-- tipo «actualizada») y la app la vuelve a leer con GET /campo/cambios. Sin esto, el técnico veía
-- el nombre, el teléfono, la dirección o el plan nuevos solo al volver a bajar el paquete del día.
--
-- 1. Un disparador en las dos instantáneas anota en campo.instantaneas_por_avisar el cliente o el
--    servicio que cambió en algo que ve el técnico, solo si tiene una orden abierta asignada (una
--    sincronización masiva no llena la cola con clientes sin órdenes). Una fila por entidad: mil
--    cambios seguidos del mismo cliente son un aviso. Avisa al worker con NOTIFY
--    iris_campo_instantanea (sin datos; Postgres junta los repetidos de una transacción).
-- 2. El worker (campo.avisar_datos_argos) toma la cola por tandas y escribe el feed.
-- 3. Cada fila nueva del feed avisa con NOTIFY iris_campo (el id del técnico, nunca datos): la API
--    despierta el flujo SSE GET /campo/eventos de ese técnico y la app pide los cambios.

CREATE TABLE campo.instantaneas_por_avisar (
    entidad    text        NOT NULL CHECK (entidad IN ('cliente', 'servicio')),
    entidad_id bigint      NOT NULL,
    creado_en  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (entidad, entidad_id)
);
CREATE INDEX instantaneas_por_avisar_creado_idx ON campo.instantaneas_por_avisar (creado_en);

-- Órdenes vivas asignadas por servicio y por cliente (el disparador y el worker las buscan así).
CREATE INDEX ordenes_servicio_vivas_idx ON campo.ordenes (servicio_id)
    WHERE servicio_id IS NOT NULL AND tecnico_id IS NOT NULL AND estado NOT IN ('cerrada', 'fallida', 'cancelada');
CREATE INDEX ordenes_cliente_vivas_idx ON campo.ordenes (cliente_id)
    WHERE cliente_id IS NOT NULL AND tecnico_id IS NOT NULL AND estado NOT IN ('cerrada', 'fallida', 'cancelada');

-- +goose StatementBegin
CREATE FUNCTION campo.encolar_instantanea() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    v_entidad text := TG_ARGV[0];
    v_id      bigint;
BEGIN
    IF TG_OP = 'DELETE' THEN
        v_id := OLD.id;
    ELSE
        v_id := NEW.id;
    END IF;
    IF v_entidad = 'cliente' THEN
        PERFORM 1 FROM campo.ordenes o
        WHERE o.cliente_id = v_id AND o.tecnico_id IS NOT NULL AND o.estado NOT IN ('cerrada', 'fallida', 'cancelada') LIMIT 1;
    ELSE
        PERFORM 1 FROM campo.ordenes o
        WHERE o.servicio_id = v_id AND o.tecnico_id IS NOT NULL AND o.estado NOT IN ('cerrada', 'fallida', 'cancelada') LIMIT 1;
    END IF;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;
    INSERT INTO campo.instantaneas_por_avisar (entidad, entidad_id) VALUES (v_entidad, v_id) ON CONFLICT DO NOTHING;
    PERFORM pg_notify('iris_campo_instantanea', '');
    RETURN NULL;
END;
$$;
-- +goose StatementEnd

-- Lo que ve el técnico del cliente (ClienteCampo y la empresa con que se le muestra).
CREATE TRIGGER argos_clientes_avisar_campo_alta AFTER INSERT OR DELETE ON integracion.argos_clientes
    FOR EACH ROW EXECUTE FUNCTION campo.encolar_instantanea('cliente');
CREATE TRIGGER argos_clientes_avisar_campo AFTER UPDATE ON integracion.argos_clientes
    FOR EACH ROW WHEN (
        ROW(OLD.codigo, OLD.nombre, OLD.telefono, OLD.movil, OLD.direccion, OLD.lat, OLD.lon, OLD.estado, OLD.referencia,
            OLD.empresa_id, OLD.empresas, OLD.tipo, OLD.zona_nombre)
        IS DISTINCT FROM
        ROW(NEW.codigo, NEW.nombre, NEW.telefono, NEW.movil, NEW.direccion, NEW.lat, NEW.lon, NEW.estado, NEW.referencia,
            NEW.empresa_id, NEW.empresas, NEW.tipo, NEW.zona_nombre))
    EXECUTE FUNCTION campo.encolar_instantanea('cliente');

-- Lo que ve el técnico del servicio (ServicioCampo, el titular y la empresa).
CREATE TRIGGER argos_servicios_avisar_campo_alta AFTER INSERT OR DELETE ON integracion.argos_servicios
    FOR EACH ROW EXECUTE FUNCTION campo.encolar_instantanea('servicio');
CREATE TRIGGER argos_servicios_avisar_campo AFTER UPDATE ON integracion.argos_servicios
    FOR EACH ROW WHEN (
        ROW(OLD.empresa_id, OLD.cliente_id, OLD.codigo, OLD.nombre, OLD.plan_id, OLD.plan_nombre, OLD.router_nombre, OLD.zona_nombre,
            OLD.ip, OLD.direccion, OLD.lat, OLD.lon, OLD.estado, OLD.referencia, OLD.contacto_nombre, OLD.contacto_telefono,
            OLD.precio_mensual, OLD.moneda, OLD.tipo_servicio, OLD.componentes)
        IS DISTINCT FROM
        ROW(NEW.empresa_id, NEW.cliente_id, NEW.codigo, NEW.nombre, NEW.plan_id, NEW.plan_nombre, NEW.router_nombre, NEW.zona_nombre,
            NEW.ip, NEW.direccion, NEW.lat, NEW.lon, NEW.estado, NEW.referencia, NEW.contacto_nombre, NEW.contacto_telefono,
            NEW.precio_mensual, NEW.moneda, NEW.tipo_servicio, NEW.componentes))
    EXECUTE FUNCTION campo.encolar_instantanea('servicio');

-- +goose StatementBegin
CREATE FUNCTION campo.avisar_feed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    -- Solo el id del técnico: el flujo SSE de ese técnico se despierta y la app pide sus cambios.
    PERFORM pg_notify('iris_campo', NEW.tecnico_id::text);
    RETURN NULL;
END;
$$;
-- +goose StatementEnd

CREATE TRIGGER orden_cambios_avisar AFTER INSERT ON campo.orden_cambios
    FOR EACH ROW EXECUTE FUNCTION campo.avisar_feed();

-- +goose Down
DROP TRIGGER orden_cambios_avisar ON campo.orden_cambios;
DROP FUNCTION campo.avisar_feed();
DROP TRIGGER argos_servicios_avisar_campo ON integracion.argos_servicios;
DROP TRIGGER argos_servicios_avisar_campo_alta ON integracion.argos_servicios;
DROP TRIGGER argos_clientes_avisar_campo ON integracion.argos_clientes;
DROP TRIGGER argos_clientes_avisar_campo_alta ON integracion.argos_clientes;
DROP FUNCTION campo.encolar_instantanea();
DROP INDEX campo.ordenes_cliente_vivas_idx;
DROP INDEX campo.ordenes_servicio_vivas_idx;
DROP TABLE campo.instantaneas_por_avisar;
