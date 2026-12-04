-- +goose Up
-- 'incierta': la petición falló con un 5xx después de un efecto (un caso confirmó con efectos, o se
-- llamó a otro sistema: nucleo.EfectoExterno). No se sabe si la acción se hizo: la clave no se libera
-- (repetirla podría hacerla dos veces) y no se guarda el cuerpo; repetirla responde 409
-- idempotencia_resultado_incierto.
ALTER TABLE nucleo.idempotencia DROP CONSTRAINT idempotencia_estado_check;
ALTER TABLE nucleo.idempotencia ADD CONSTRAINT idempotencia_estado_check
    CHECK (estado IN ('en_proceso', 'completa', 'no_repetible', 'incierta'));

-- +goose Down
-- Ojo: el CHECK anterior no admite 'incierta', así que esas filas se borran. Al revertir, esas
-- claves quedan libres y repetirlas vuelve a ejecutar la acción, que pudo haberse hecho ya (en Iris o
-- en el otro sistema). Antes de revertir, revisa a mano las filas 'incierta' recientes.
DELETE FROM nucleo.idempotencia WHERE estado = 'incierta';
ALTER TABLE nucleo.idempotencia DROP CONSTRAINT idempotencia_estado_check;
ALTER TABLE nucleo.idempotencia ADD CONSTRAINT idempotencia_estado_check
    CHECK (estado IN ('en_proceso', 'completa', 'no_repetible'));
