-- +goose Up
-- Contrato 0.17.0 §4.3: capacidades.iptv [{ empresa_id, entrega_credenciales }] de Argos (paso Nodo,
-- §12.2). null = Argos < 0.17.0 (Iris no ofrece el bloque de TV en la orden).
ALTER TABLE integracion.conectores ADD COLUMN capacidades_iptv jsonb;

-- +goose Down
ALTER TABLE integracion.conectores DROP COLUMN capacidades_iptv;
