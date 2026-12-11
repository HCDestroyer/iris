-- +goose Up
-- El asistente de IA vende (.claude/integration/asistente-ventas.md).
--   * asistente_ajustes.ventas: los topes de la acción vender (prospectos por día en la empresa y
--     revisiones de cobertura por conversación). NULL = los de fábrica.
--   * asistente_motivo_paso: nuevo motivo venta (el asistente pasa a un interesado a ventas). La
--     restricción nueva es un superconjunto de la anterior: nace NOT VALID sin dejar filas fuera.
ALTER TABLE mensajeria.asistente_ajustes ADD COLUMN ventas jsonb;

ALTER TABLE mensajeria.conversaciones
    DROP CONSTRAINT conversaciones_asistente_motivo_paso_check,
    ADD CONSTRAINT conversaciones_asistente_motivo_paso_check CHECK (asistente_motivo_paso IS NULL OR asistente_motivo_paso IN
        ('cliente_lo_pidio', 'enojo', 'falta_respeto', 'sin_respuesta', 'herramienta_fallo', 'max_turnos', 'tope', 'asistente_apagado', 'venta')) NOT VALID;

-- +goose Down
UPDATE mensajeria.conversaciones SET asistente_motivo_paso = 'sin_respuesta' WHERE asistente_motivo_paso = 'venta';
ALTER TABLE mensajeria.conversaciones
    DROP CONSTRAINT conversaciones_asistente_motivo_paso_check,
    ADD CONSTRAINT conversaciones_asistente_motivo_paso_check CHECK (asistente_motivo_paso IS NULL OR asistente_motivo_paso IN
        ('cliente_lo_pidio', 'enojo', 'falta_respeto', 'sin_respuesta', 'herramienta_fallo', 'max_turnos', 'tope', 'asistente_apagado')) NOT VALID;
ALTER TABLE mensajeria.asistente_ajustes DROP COLUMN ventas;
