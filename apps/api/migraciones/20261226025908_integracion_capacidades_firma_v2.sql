-- +goose Up
-- Contrato 0.19.0 §1.6 y §4.3: capacidades.firma_v2 de Argos (canje y GET /integraciones/iris/estado).
-- true: Argos acepta la firma v2 e Iris le manda v1=…,v2=… en los webhooks de §6.6. null o false =
-- Argos < 0.19.0 o sin la marca: solo v1.
ALTER TABLE integracion.conectores ADD COLUMN capacidades_firma_v2 boolean;

-- +goose Down
ALTER TABLE integracion.conectores DROP COLUMN capacidades_firma_v2;
