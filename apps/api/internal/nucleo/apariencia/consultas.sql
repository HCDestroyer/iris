-- Apariencia de la instalación: una sola fila (id = 1), creada por la migración.

-- name: Apariencia :one
SELECT * FROM nucleo.apariencia WHERE id = 1;

-- name: AparienciaParaActualizar :one
SELECT * FROM nucleo.apariencia WHERE id = 1 FOR UPDATE;

-- name: GuardarApariencia :one
UPDATE nucleo.apariencia
SET tema = @tema, modo_predeterminado = @modo_predeterminado, marca = @marca, eslogan = @eslogan,
    logo_nombre = @logo_nombre, logo_mime = @logo_mime, logo_tamano = @logo_tamano, logo_sha256 = @logo_sha256,
    fondo_nombre = @fondo_nombre, fondo_mime = @fondo_mime, fondo_tamano = @fondo_tamano, fondo_sha256 = @fondo_sha256,
    version = version + 1, updated_at = @ahora
WHERE id = 1
RETURNING *;
