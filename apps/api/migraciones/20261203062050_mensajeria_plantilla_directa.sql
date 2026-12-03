-- +goose Up
-- Plantillas de la cuenta en la conversación (contratos/plantillas-whatsapp.md §2): un mensaje puede
-- salir con cualquier plantilla aprobada de la cuenta del número, por su id, no solo con las que
-- atienden un código del catálogo de Iris. `plantilla` guarda entonces el nombre en Meta.
ALTER TABLE mensajeria.conversacion_mensajes
    ADD COLUMN plantilla_wa_id bigint REFERENCES mensajeria.plantillas_whatsapp (id) ON DELETE SET NULL;

-- +goose Down
ALTER TABLE mensajeria.conversacion_mensajes DROP COLUMN plantilla_wa_id;
