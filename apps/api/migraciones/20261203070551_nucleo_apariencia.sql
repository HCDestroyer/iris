-- +goose Up
-- Apariencia de la instalación (núcleo, README de internal/nucleo/apariencia): el color principal
-- (uno de 7 temas con contraste verificado, nunca un color libre), el modo predeterminado, la marca,
-- el eslogan y el logo y el fondo del inicio de sesión. Una sola fila para toda la instalación
-- (id = 1), creada aquí con los valores de fábrica. Todo lo que guarda es público: lo lee sin sesión
-- la pantalla de inicio de sesión. Los archivos viven en el almacén de adjuntos (clave por su
-- sha256); aquí queda su nombre público, su tipo, su tamaño y su huella.
CREATE TABLE nucleo.apariencia (
    id                  smallint    PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    tema                text        NOT NULL DEFAULT 'indigo'
        CHECK (tema IN ('indigo', 'azul', 'violeta', 'esmeralda', 'naranja', 'rosa', 'pizarra')),
    modo_predeterminado text        NOT NULL DEFAULT 'sistema' CHECK (modo_predeterminado IN ('sistema', 'claro', 'oscuro')),
    marca               text        NOT NULL DEFAULT 'Iris' CHECK (char_length(marca) BETWEEN 1 AND 60),
    eslogan             text        NOT NULL DEFAULT '' CHECK (char_length(eslogan) <= 120),
    logo_nombre         text,
    logo_mime           text,
    logo_tamano         bigint,
    logo_sha256         text,
    fondo_nombre        text,
    fondo_mime          text,
    fondo_tamano        bigint,
    fondo_sha256        text,
    version             integer     NOT NULL DEFAULT 1,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now(),
    CHECK ((logo_nombre IS NULL) = (logo_sha256 IS NULL) AND (logo_nombre IS NULL) = (logo_mime IS NULL) AND (logo_nombre IS NULL) = (logo_tamano IS NULL)),
    CHECK ((fondo_nombre IS NULL) = (fondo_sha256 IS NULL) AND (fondo_nombre IS NULL) = (fondo_mime IS NULL) AND (fondo_nombre IS NULL) = (fondo_tamano IS NULL)),
    CHECK (logo_tamano IS NULL OR logo_tamano BETWEEN 1 AND 524288),
    CHECK (fondo_tamano IS NULL OR fondo_tamano BETWEEN 1 AND 1572864)
);
INSERT INTO nucleo.apariencia (id) VALUES (1);

-- +goose Down
DROP TABLE nucleo.apariencia;
