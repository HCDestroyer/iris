-- +goose Up
-- Empresas de prueba (docs/runbooks/demo.md). El demo vive en la instalación real como una empresa
-- marcada demo: sus envíos reales no salen y `iris demo --empresa N` la llena de historia.

-- La marca. demo_origen: argos (la sincronización trajo es_demo; no se puede desmarcar en Iris) o
-- admin (iris empresa demo --confirmar "<nombre>").
ALTER TABLE nucleo.empresas
    ADD COLUMN demo             boolean     NOT NULL DEFAULT false,
    ADD COLUMN demo_origen      text        CHECK (demo_origen IN ('argos', 'admin')),
    ADD COLUMN demo_marcada_en  timestamptz,
    ADD COLUMN demo_marcada_por bigint      REFERENCES nucleo.usuarios (id),
    ADD CONSTRAINT empresas_demo_origen CHECK (demo = (demo_origen IS NOT NULL));

-- Hechos de la historia que genera `iris demo` (marca puesta en el contexto por el comando, nunca
-- por HTTP): no salen como webhooks a Argos si su empresa es demo.
ALTER TABLE integracion.outbox ADD COLUMN historia_demo boolean NOT NULL DEFAULT false;

CREATE SCHEMA demo;

-- corridas: una por cada `iris demo` (empresa, semilla y fecha de referencia).
CREATE TABLE demo.corridas (
    id           bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    empresa_id   bigint      NOT NULL REFERENCES nucleo.empresas (id),
    semilla      bigint      NOT NULL,
    hoy          date        NOT NULL,
    estado       text        NOT NULL DEFAULT 'en_curso' CHECK (estado IN ('en_curso', 'completa', 'fallida')),
    resumen      jsonb       NOT NULL DEFAULT '{}',
    iniciada_en  timestamptz NOT NULL DEFAULT now(),
    terminada_en timestamptz,
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now()
);

-- registro: lo que generó el demo en cada empresa. clave = «demo:<empresa>:<semilla>:<tipo>:<n>»
-- (los usuarios, que sobreviven a --reiniciar, llevan «demo:<empresa>:usuario:<correo>»).
CREATE TABLE demo.registro (
    clave      text        PRIMARY KEY CHECK (clave LIKE 'demo:%'),
    empresa_id bigint      NOT NULL REFERENCES nucleo.empresas (id),
    entidad    text        NOT NULL,
    entidad_id bigint      NOT NULL,
    corrida_id bigint      REFERENCES demo.corridas (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (entidad, entidad_id)
);
CREATE INDEX registro_empresa_idx ON demo.registro (empresa_id, entidad);

-- +goose Down
DROP SCHEMA demo CASCADE;
ALTER TABLE integracion.outbox DROP COLUMN historia_demo;
ALTER TABLE nucleo.empresas DROP CONSTRAINT empresas_demo_origen,
    DROP COLUMN demo_marcada_por, DROP COLUMN demo_marcada_en, DROP COLUMN demo_origen, DROP COLUMN demo;
