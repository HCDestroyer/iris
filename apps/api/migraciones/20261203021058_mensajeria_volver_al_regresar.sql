-- +goose Up
-- Volver a disponible al regresar: quien quedó no_disponible por inactividad vuelve sola a
-- disponible con su primera actividad real en el panel (origen `regreso`). Ajuste por empresa,
-- encendido de fábrica.
ALTER TABLE mensajeria.ajustes_bandeja ADD COLUMN volver_al_regresar boolean NOT NULL DEFAULT true;

ALTER TABLE mensajeria.disponibilidad DROP CONSTRAINT disponibilidad_origen_check;
ALTER TABLE mensajeria.disponibilidad ADD CONSTRAINT disponibilidad_origen_check
    CHECK (origen IN ('manual', 'cierre_sesion', 'inactividad', 'horario', 'regreso'));

-- +goose Down
UPDATE mensajeria.disponibilidad SET origen = 'manual' WHERE origen = 'regreso';
ALTER TABLE mensajeria.disponibilidad DROP CONSTRAINT disponibilidad_origen_check;
ALTER TABLE mensajeria.disponibilidad ADD CONSTRAINT disponibilidad_origen_check
    CHECK (origen IN ('manual', 'cierre_sesion', 'inactividad', 'horario'));
ALTER TABLE mensajeria.ajustes_bandeja DROP COLUMN volver_al_regresar;
