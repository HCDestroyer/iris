-- +goose Up
-- Relectura de las empresas de Argos (contrato 0.18.0 §2.5 y §15). Una empresa que Argos trae con
-- activa: false o que deja de venir en GET /integraciones/iris/empresas queda retirada: fuera de los
-- selectores y de la empresa activa, sin crons ni envíos, y sus datos solo de lectura. Nunca se borra.
-- retirada_motivo: inactiva_en_argos (activa: false) o fuera_de_alcance (dejó de venir).
ALTER TABLE nucleo.empresas
    ADD COLUMN activa          boolean     NOT NULL DEFAULT true,
    ADD COLUMN retirada_en     timestamptz,
    ADD COLUMN retirada_motivo text        CHECK (retirada_motivo IN ('inactiva_en_argos', 'fuera_de_alcance')),
    ADD CONSTRAINT empresas_retiro CHECK (activa = (retirada_en IS NULL) AND activa = (retirada_motivo IS NULL));

-- Última relectura de las empresas del conector: limita la que dispara un webhook de una empresa
-- desconocida (una cada pocos minutos por conector).
ALTER TABLE integracion.conectores ADD COLUMN empresas_releidas_en timestamptz;

-- +goose Down
ALTER TABLE integracion.conectores DROP COLUMN empresas_releidas_en;
ALTER TABLE nucleo.empresas DROP CONSTRAINT empresas_retiro,
    DROP COLUMN retirada_motivo, DROP COLUMN retirada_en, DROP COLUMN activa;
