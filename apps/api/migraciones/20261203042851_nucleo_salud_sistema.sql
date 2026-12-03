-- +goose Up
-- Salud del sistema y uso de almacenamiento (internal/nucleo/sistema; modelo de Argos, salud.md v1.1.0).

-- Respaldos de la base: una fila por respaldo terminado. La escribe infra/respaldo/respaldar.sh (y el
-- respaldo de `irisctl backup`) al terminar, con psql. Solo el nombre del archivo (nunca la carpeta del
-- servidor) y su tamaño. La salud lee el último.
CREATE TABLE nucleo.respaldos (
    id            bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    terminado_en  timestamptz NOT NULL DEFAULT now(),
    archivo       text        NOT NULL CHECK (archivo ~ '^[A-Za-z0-9._-]{1,200}$'),
    tamano_bytes  bigint      CHECK (tamano_bytes IS NULL OR tamano_bytes >= 0),
    cifrado       boolean     NOT NULL DEFAULT true,
    created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX respaldos_terminado_idx ON nucleo.respaldos (terminado_en DESC);

-- Cálculos del uso de almacenamiento: el job diario (cron, hasta 5 min) y el botón «Recalcular» (hasta
-- 15 s). Uno a la vez (candado de sesión en el caso de uso: 409 si ya hay uno). Es el historial: cada
-- fila guarda lo que se midió. Lo que no alcanzó el plazo queda en `faltaron` y el cálculo es parcial.
-- Nada de lo que se mide se borra automáticamente.
CREATE TABLE nucleo.almacenamiento_calculos (
    id            bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    origen        text        NOT NULL CHECK (origen IN ('boton', 'cron')),
    estado        text        NOT NULL CHECK (estado IN ('completo', 'parcial')),
    usuario_id    bigint      REFERENCES nucleo.usuarios (id),
    iniciado_en   timestamptz NOT NULL,
    terminado_en  timestamptz NOT NULL,
    limite_seg    integer     NOT NULL CHECK (limite_seg > 0),
    faltaron      text[]      NOT NULL DEFAULT '{}',
    -- Lo medido (volúmenes, categorías de adjuntos, base y Redis). Sin rutas del servidor ni hosts.
    resultado     jsonb       NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    CHECK ((estado = 'completo') = (cardinality(faltaron) = 0)),
    CHECK ((origen = 'boton') = (usuario_id IS NOT NULL))
);
CREATE INDEX almacenamiento_calculos_terminado_idx ON nucleo.almacenamiento_calculos (terminado_en DESC);

-- +goose Down
DROP TABLE nucleo.almacenamiento_calculos;
DROP TABLE nucleo.respaldos;
