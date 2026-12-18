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

-- intentos / siguiente_en / apartada_en: si una tanda falla, el worker las toma de a una; la que
-- vuelve a fallar se reintenta con espera y, al quinto intento, queda apartada (con su log) para no
-- atascar la cola. Un cambio nuevo de esa entidad le da otra oportunidad.
CREATE TABLE campo.instantaneas_por_avisar (
    entidad      text        NOT NULL CHECK (entidad IN ('cliente', 'servicio')),
    entidad_id   bigint      NOT NULL,
    creado_en    timestamptz NOT NULL DEFAULT now(),
    intentos     integer     NOT NULL DEFAULT 0,
    siguiente_en timestamptz,
    apartada_en  timestamptz,
    PRIMARY KEY (entidad, entidad_id)
);
CREATE INDEX instantaneas_por_avisar_creado_idx ON campo.instantaneas_por_avisar (creado_en) WHERE apartada_en IS NULL;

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
    INSERT INTO campo.instantaneas_por_avisar AS c (entidad, entidad_id) VALUES (v_entidad, v_id)
    ON CONFLICT (entidad, entidad_id) DO UPDATE SET intentos = 0, siguiente_en = NULL, apartada_en = NULL
        WHERE c.intentos > 0 OR c.apartada_en IS NOT NULL;
    PERFORM pg_notify('iris_campo_instantanea', '');
    RETURN NULL;
END;
$$;
-- +goose StatementEnd

-- Solo lo que ve el técnico del cliente (ClienteCampo en sync_paquete.go: teléfono y móvil van en
-- telefonos) y la empresa con que se le muestra. Referencia, tipo, zona, NIT o correo no avisan.
CREATE TRIGGER argos_clientes_avisar_campo_alta AFTER INSERT OR DELETE ON integracion.argos_clientes
    FOR EACH ROW EXECUTE FUNCTION campo.encolar_instantanea('cliente');
CREATE TRIGGER argos_clientes_avisar_campo AFTER UPDATE ON integracion.argos_clientes
    FOR EACH ROW WHEN (
        ROW(OLD.codigo, OLD.nombre, OLD.telefono, OLD.movil, OLD.direccion, OLD.lat, OLD.lon, OLD.estado, OLD.empresa_id)
        IS DISTINCT FROM
        ROW(NEW.codigo, NEW.nombre, NEW.telefono, NEW.movil, NEW.direccion, NEW.lat, NEW.lon, NEW.estado, NEW.empresa_id))
    EXECUTE FUNCTION campo.encolar_instantanea('cliente');

-- Solo lo que ve el técnico del servicio (ServicioCampo: sinRouter sale de tipo, componentes y
-- router; los planes de la instalación, del router y el estado), el titular y la empresa.
CREATE TRIGGER argos_servicios_avisar_campo_alta AFTER INSERT OR DELETE ON integracion.argos_servicios
    FOR EACH ROW EXECUTE FUNCTION campo.encolar_instantanea('servicio');
CREATE TRIGGER argos_servicios_avisar_campo AFTER UPDATE ON integracion.argos_servicios
    FOR EACH ROW WHEN (
        ROW(OLD.empresa_id, OLD.cliente_id, OLD.codigo, OLD.plan_nombre, OLD.zona_nombre, OLD.precio_mensual, OLD.moneda,
            OLD.router_id, OLD.router_nombre, OLD.ip, OLD.direccion, OLD.lat, OLD.lon, OLD.estado, OLD.tipo_servicio, OLD.componentes)
        IS DISTINCT FROM
        ROW(NEW.empresa_id, NEW.cliente_id, NEW.codigo, NEW.plan_nombre, NEW.zona_nombre, NEW.precio_mensual, NEW.moneda,
            NEW.router_id, NEW.router_nombre, NEW.ip, NEW.direccion, NEW.lat, NEW.lon, NEW.estado, NEW.tipo_servicio, NEW.componentes))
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
