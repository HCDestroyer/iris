-- +goose Up
-- Token de la reserva: lo fija quien reserva la clave o la retoma (ReclamarIdempotencia). Liberar y
-- completar solo actúan si el token sigue siendo el suyo: una petición lenta que perdió la clave
-- (otra la retomó pasado el Reclamo) ya no puede borrar ni pisar la reserva de la que la retomó.
-- Las filas anteriores quedan sin token (NULL): vencen solas y nadie las libera por error.
ALTER TABLE nucleo.idempotencia ADD COLUMN reserva bytea;

-- +goose Down
ALTER TABLE nucleo.idempotencia DROP COLUMN reserva;
