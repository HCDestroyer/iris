-- +goose Up
-- Personalidad y trato del asistente de IA (contratos/conversaciones.md §17.12). La configuración
-- vive en los perfiles (asistente_ajustes.perfiles, JSON): aquí solo lo que cambia en la base.
--   * asistente_motivo_paso: nuevo motivo falta_respeto (insultos, groserías, amenazas o acoso).
--   * asistente_pausa_motivo: nuevo motivo falta_respeto, que pone el asistente al cerrar una
--     conversación con la política «poner un límite y cerrar». Las restricciones nuevas son un
--     superconjunto de las anteriores (ya validadas): nacen NOT VALID sin dejar filas fuera.
ALTER TABLE mensajeria.conversaciones
    DROP CONSTRAINT conversaciones_asistente_motivo_paso_check,
    ADD CONSTRAINT conversaciones_asistente_motivo_paso_check CHECK (asistente_motivo_paso IS NULL OR asistente_motivo_paso IN
        ('cliente_lo_pidio', 'enojo', 'falta_respeto', 'sin_respuesta', 'herramienta_fallo', 'max_turnos', 'tope', 'asistente_apagado')) NOT VALID,
    DROP CONSTRAINT conversaciones_asistente_pausa_motivo_ck,
    ADD CONSTRAINT conversaciones_asistente_pausa_motivo_ck CHECK (asistente_pausa_motivo IS NULL OR asistente_pausa_motivo IN
        ('manual', 'caso_delicado', 'respuesta_incorrecta', 'cliente_lo_pidio', 'falta_respeto')) NOT VALID;

-- Aviso de campana a quienes supervisan las conversaciones cuando el asistente cierra una por faltas
-- de respeto (asistente.conversacion_cerrada).
ALTER TABLE notificaciones.avisos DROP CONSTRAINT avisos_tipo_check;
ALTER TABLE notificaciones.avisos ADD CONSTRAINT avisos_tipo_check
    CHECK (tipo IN ('asistente_tope', 'servidor_ia_caido', 'servidor_ia_incompatible', 'servidor_ia_umbral', 'argos_certificado',
                    'venta_revisada', 'paso_titular', 'contrato_sin_firma', 'posible_falla_general', 'verificacion_vencida',
                    'argos_clave_reutilizada', 'argos_carga_vinculos',
                    'conversacion_cerrada_respeto'));

-- El estado del asistente, por cualquier camino (igual que …_asistente_atencion_desde): lo nuevo es
-- que la pausa por falta de respeto no se quita al resolverse.
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION mensajeria.conv_asistente_estado() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (NEW.estado = 'resuelta' AND OLD.estado <> 'resuelta') OR NEW.empresa_id IS DISTINCT FROM OLD.empresa_id THEN
        NEW.asistente_estado := NULL;
        NEW.asistente_turnos := 0;
        NEW.asistente_presento_en := NULL;
        NEW.identidad_verificada_en := NULL;
        NEW.identidad_vence_en := NULL;
        NEW.bot_diferido_mensaje_id := NULL;
        -- La pausa por falta de respeto (el asistente cerró la conversación, política «poner un
        -- límite y cerrar») sobrevive a la resolución: si el cliente vuelve a escribir, lo atiende una
        -- persona hasta que alguien la reanude. Al cambiar de empresa se quita igual.
        IF NEW.asistente_pausa_motivo IS DISTINCT FROM 'falta_respeto' OR NEW.empresa_id IS DISTINCT FROM OLD.empresa_id THEN
            NEW.asistente_pausado_en := NULL;
            NEW.asistente_pausado_por := NULL;
            NEW.asistente_pausa_motivo := NULL;
        END IF;
        NEW.asistente_reanudado_en := NULL;
        NEW.asistente_atencion_desde := NULL;
    ELSIF NEW.asignado_a IS NOT NULL AND NEW.asistente_estado IN ('atendiendo', 'espera_persona') THEN
        NEW.asistente_estado := 'detenido';
    END IF;
    -- Al reabrirse empieza un periodo nuevo: la verificación fuerte no viene de la conversación
    -- resuelta (tampoco si alguien la confirmó mientras estaba resuelta).
    IF OLD.estado = 'resuelta' AND NEW.estado <> 'resuelta' THEN
        NEW.identidad_verificada_en := NULL;
        NEW.identidad_vence_en := NULL;
    END IF;
    IF NEW.cliente_id IS DISTINCT FROM OLD.cliente_id THEN
        NEW.identidad_verificada_en := NULL;
        NEW.identidad_vence_en := NULL;
    END IF;
    IF (NEW.asistente_estado = 'detenido' AND OLD.asistente_estado IS DISTINCT FROM 'detenido')
        OR (OLD.estado = 'resuelta' AND NEW.estado <> 'resuelta') THEN
        NEW.asistente_actividad_tipo := NULL;
        NEW.asistente_actividad_texto := NULL;
        NEW.asistente_actividad_en := NULL;
    END IF;
    RETURN NEW;
END $$;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION mensajeria.conv_asistente_estado() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (NEW.estado = 'resuelta' AND OLD.estado <> 'resuelta') OR NEW.empresa_id IS DISTINCT FROM OLD.empresa_id THEN
        NEW.asistente_estado := NULL;
        NEW.asistente_turnos := 0;
        NEW.asistente_presento_en := NULL;
        NEW.identidad_verificada_en := NULL;
        NEW.identidad_vence_en := NULL;
        NEW.bot_diferido_mensaje_id := NULL;
        NEW.asistente_pausado_en := NULL;
        NEW.asistente_pausado_por := NULL;
        NEW.asistente_pausa_motivo := NULL;
        NEW.asistente_reanudado_en := NULL;
        NEW.asistente_atencion_desde := NULL;
    ELSIF NEW.asignado_a IS NOT NULL AND NEW.asistente_estado IN ('atendiendo', 'espera_persona') THEN
        NEW.asistente_estado := 'detenido';
    END IF;
    -- Al reabrirse empieza un periodo nuevo: la verificación fuerte no viene de la conversación
    -- resuelta (tampoco si alguien la confirmó mientras estaba resuelta).
    IF OLD.estado = 'resuelta' AND NEW.estado <> 'resuelta' THEN
        NEW.identidad_verificada_en := NULL;
        NEW.identidad_vence_en := NULL;
    END IF;
    IF NEW.cliente_id IS DISTINCT FROM OLD.cliente_id THEN
        NEW.identidad_verificada_en := NULL;
        NEW.identidad_vence_en := NULL;
    END IF;
    IF (NEW.asistente_estado = 'detenido' AND OLD.asistente_estado IS DISTINCT FROM 'detenido')
        OR (OLD.estado = 'resuelta' AND NEW.estado <> 'resuelta') THEN
        NEW.asistente_actividad_tipo := NULL;
        NEW.asistente_actividad_texto := NULL;
        NEW.asistente_actividad_en := NULL;
    END IF;
    RETURN NEW;
END $$;
-- +goose StatementEnd
UPDATE mensajeria.conversaciones SET asistente_pausado_en = NULL, asistente_pausado_por = NULL, asistente_pausa_motivo = NULL
WHERE asistente_pausa_motivo = 'falta_respeto';
UPDATE mensajeria.conversaciones SET asistente_motivo_paso = 'enojo' WHERE asistente_motivo_paso = 'falta_respeto';
ALTER TABLE mensajeria.conversaciones
    DROP CONSTRAINT conversaciones_asistente_pausa_motivo_ck,
    ADD CONSTRAINT conversaciones_asistente_pausa_motivo_ck CHECK (asistente_pausa_motivo IS NULL OR asistente_pausa_motivo IN
        ('manual', 'caso_delicado', 'respuesta_incorrecta', 'cliente_lo_pidio')),
    DROP CONSTRAINT conversaciones_asistente_motivo_paso_check,
    ADD CONSTRAINT conversaciones_asistente_motivo_paso_check CHECK (asistente_motivo_paso IS NULL OR asistente_motivo_paso IN
        ('cliente_lo_pidio', 'enojo', 'sin_respuesta', 'herramienta_fallo', 'max_turnos', 'tope', 'asistente_apagado'));
-- Validadas, como estaban antes de esta migración (las filas nuevas ya se limpiaron arriba).
DELETE FROM notificaciones.avisos WHERE tipo = 'conversacion_cerrada_respeto';
ALTER TABLE notificaciones.avisos DROP CONSTRAINT avisos_tipo_check;
ALTER TABLE notificaciones.avisos ADD CONSTRAINT avisos_tipo_check
    CHECK (tipo IN ('asistente_tope', 'servidor_ia_caido', 'servidor_ia_incompatible', 'servidor_ia_umbral', 'argos_certificado',
                    'venta_revisada', 'paso_titular', 'contrato_sin_firma', 'posible_falla_general', 'verificacion_vencida',
                    'argos_clave_reutilizada', 'argos_carga_vinculos'));
