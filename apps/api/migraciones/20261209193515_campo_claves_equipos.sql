-- +goose Up
-- Claves de los equipos del cliente (contrato argosisp.md 0.16.0 §14). La clave nunca vive en una
-- tabla de campo: viaja en el depósito de tránsito cifrado (integracion.datos_transito) del pendiente
-- clave_equipo (iris:clave-equipo:<orden_id>:<operacion_id>) y se borra al 2xx de Argos. Aquí solo:
--   - el ajuste de la empresa (y de la plantilla) que exige anotarlas al cerrar desde la app;
--   - el motivo con que el técnico saltó el paso (sin claves), una fila por orden.

ALTER TABLE campo.ajustes
    ADD COLUMN cierre_exige_claves boolean NOT NULL DEFAULT false;

CREATE TABLE campo.orden_claves_omision (
    orden_id     bigint      PRIMARY KEY REFERENCES campo.ordenes (id),
    motivo       text        NOT NULL CHECK (motivo IN ('cliente_no_la_dio', 'sin_acceso_al_equipo', 'equipo_sin_clave', 'otro')),
    detalle      text        CHECK (detalle IS NULL OR char_length(detalle) BETWEEN 1 AND 200),
    usuario_id   bigint      NOT NULL REFERENCES nucleo.usuarios (id),
    operacion_id uuid,
    ocurrido_en  timestamptz NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now(),
    CHECK (motivo <> 'otro' OR detalle IS NOT NULL)
);

-- Los pasos del titular y las claves de los equipos se listan por orden y operación (ficha, cierre).
CREATE INDEX IF NOT EXISTS pendientes_clave_equipo_idx ON integracion.pendientes (entidad_id)
    WHERE entidad = 'orden' AND operacion = 'clave_equipo';

-- +goose Down
DROP INDEX IF EXISTS integracion.pendientes_clave_equipo_idx;
DROP TABLE campo.orden_claves_omision;
ALTER TABLE campo.ajustes DROP COLUMN cierre_exige_claves;
