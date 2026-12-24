-- +goose Up
-- Ahorro de la ruta (Mapa y rutas): lo que se manejaría visitando las paradas en el orden de las
-- citas, con la misma salida, la misma matriz y las mismas paradas fijas. null = ruta propuesta
-- antes de esta migración (no se inventa un ahorro). La prioridad se copia al proponer, como la
-- ventana y las coordenadas.
ALTER TABLE agenda.rutas
    ADD COLUMN distancia_original_m integer CHECK (distancia_original_m >= 0),
    ADD COLUMN viaje_original_seg   integer CHECK (viaje_original_seg >= 0),
    -- De dónde pidió salir despacho: el recálculo automático la respeta.
    ADD COLUMN salida_pedida        text    NOT NULL DEFAULT 'auto' CHECK (salida_pedida IN ('auto', 'base', 'posicion')),
    ADD CONSTRAINT rutas_original_par CHECK ((distancia_original_m IS NULL) = (viaje_original_seg IS NULL));
ALTER TABLE agenda.ruta_paradas
    ADD COLUMN prioridad text NOT NULL DEFAULT 'normal' CHECK (prioridad IN ('normal', 'alta'));

-- +goose Down
ALTER TABLE agenda.ruta_paradas DROP COLUMN prioridad;
ALTER TABLE agenda.rutas DROP CONSTRAINT rutas_original_par, DROP COLUMN salida_pedida, DROP COLUMN viaje_original_seg, DROP COLUMN distancia_original_m;
