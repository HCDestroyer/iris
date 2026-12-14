-- +goose Up
-- Autologin desde Argos a la ficha de una plantilla de WhatsApp (contrato Iris ↔ ArgosISP 0.16.1, §1.3 y
-- §6.7): destino plantilla_whatsapp con la empresa dueña de la plantilla (la que el panel fija como
-- empresa activa si el usuario la tiene). Solo ids internos de Iris.
ALTER TABLE nucleo.sso_tickets DROP CONSTRAINT sso_tickets_destino_tipo_check;
ALTER TABLE nucleo.sso_tickets ADD CONSTRAINT sso_tickets_destino_tipo_check
    CHECK (destino_tipo IN ('ticket', 'orden', 'prospecto', 'plantilla_whatsapp'));
ALTER TABLE nucleo.sso_tickets ADD COLUMN destino_empresa_id bigint
    CONSTRAINT sso_tickets_destino_empresa_check CHECK (destino_empresa_id > 0);
ALTER TABLE nucleo.sso_tickets ADD CONSTRAINT sso_tickets_destino_empresa_tipo_check
    CHECK (destino_empresa_id IS NULL OR destino_tipo = 'plantilla_whatsapp');

-- +goose Down
DELETE FROM nucleo.sso_tickets WHERE destino_tipo = 'plantilla_whatsapp';
ALTER TABLE nucleo.sso_tickets DROP CONSTRAINT sso_tickets_destino_empresa_tipo_check;
ALTER TABLE nucleo.sso_tickets DROP COLUMN destino_empresa_id;
ALTER TABLE nucleo.sso_tickets DROP CONSTRAINT sso_tickets_destino_tipo_check;
ALTER TABLE nucleo.sso_tickets ADD CONSTRAINT sso_tickets_destino_tipo_check
    CHECK (destino_tipo IN ('ticket', 'orden', 'prospecto'));
