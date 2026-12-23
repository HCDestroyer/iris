-- +goose Up
-- Demo de Argos + Iris (docs/runbooks/demo.md). Lo escribe solo `iris demo`, y solo en una
-- instalación con IRIS_DEMO=1. Sirve para que la siembra sea idempotente (cada cosa generada tiene
-- una clave estable) y para que `iris demo --reiniciar` borre solo lo del demo.
CREATE SCHEMA demo;

-- corridas: una por cada `iris demo` (semilla y fecha de referencia con que se sembró).
CREATE TABLE demo.corridas (
    id           bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    semilla      bigint      NOT NULL,
    hoy          date        NOT NULL,
    estado       text        NOT NULL DEFAULT 'en_curso' CHECK (estado IN ('en_curso', 'completa', 'fallida')),
    resumen      jsonb       NOT NULL DEFAULT '{}',
    iniciada_en  timestamptz NOT NULL DEFAULT now(),
    terminada_en timestamptz,
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now()
);

-- registro: lo que generó el demo. clave = «demo:<semilla>:<tipo>:<n>» (los usuarios, que
-- sobreviven a --reiniciar, llevan «demo:usuario:<correo>»).
CREATE TABLE demo.registro (
    clave      text        PRIMARY KEY CHECK (clave LIKE 'demo:%'),
    entidad    text        NOT NULL,
    entidad_id bigint      NOT NULL,
    corrida_id bigint      REFERENCES demo.corridas (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (entidad, entidad_id)
);

-- +goose Down
DROP SCHEMA demo CASCADE;
