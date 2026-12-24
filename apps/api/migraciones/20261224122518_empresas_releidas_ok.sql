-- +goose Up
-- empresas_releidas_ok_en: cuándo empezó (antes de llamar a Argos) la última relectura de empresas que
-- terminó bien, sea cual sea su origen (webhook, revisión de cada hora, botón o sincronización). A
-- diferencia de empresas_releidas_en, que también mueve la reclamación de una relectura por webhook
-- antes de leer, esta solo la fija una lectura aplicada: un webhook de una empresa retirada recibido
-- antes de ese momento ya quedó contestado por Argos y se descarta sin volver a releer.
ALTER TABLE integracion.conectores ADD COLUMN empresas_releidas_ok_en timestamptz;

-- +goose Down
ALTER TABLE integracion.conectores DROP COLUMN empresas_releidas_ok_en;
