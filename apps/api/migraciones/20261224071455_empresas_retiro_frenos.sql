-- +goose Up
-- Frenos de la relectura de empresas (contrato 0.18.0 §2.5) y vuelta atrás de la marca demo de Argos.
--
-- empresas_retiro_pendiente: la relectura automática (job, webhook, sincronización) retira como mucho
-- una empresa por vez y nunca la última activa del conector. Si tocaría más, no retira ninguna y anota
-- aquí cuáles serían (el panel lo muestra como «retiro pendiente de confirmar» hasta que alguien lo
-- confirme con «Releer empresas»). NULL = nada pendiente.
-- empresas_releer_error_en: la última relectura por webhook que falló (Argos caído o un rechazo): la
-- siguiente por webhook espera al menos un minuto.
ALTER TABLE integracion.conectores
    ADD COLUMN empresas_retiro_pendiente    bigint[],
    ADD COLUMN empresas_retiro_pendiente_en timestamptz,
    ADD COLUMN empresas_releer_error_en     timestamptz,
    ADD CONSTRAINT conectores_retiro_pendiente CHECK ((empresas_retiro_pendiente IS NULL) = (empresas_retiro_pendiente_en IS NULL));

-- demo_quitada_en: un administrador del servidor quitó a la fuerza una marca demo que puso Argos
-- (iris empresa demo --quitar --forzar). Desde entonces es_demo de Argos ya no la vuelve a encender;
-- marcarla otra vez a mano (iris empresa demo) lo limpia.
ALTER TABLE nucleo.empresas ADD COLUMN demo_quitada_en timestamptz;

-- +goose Down
ALTER TABLE nucleo.empresas DROP COLUMN demo_quitada_en;
ALTER TABLE integracion.conectores DROP CONSTRAINT conectores_retiro_pendiente,
    DROP COLUMN empresas_releer_error_en, DROP COLUMN empresas_retiro_pendiente_en, DROP COLUMN empresas_retiro_pendiente;
