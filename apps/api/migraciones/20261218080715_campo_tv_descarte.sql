-- +goose Up
-- B38, revisión de seguridad: las credenciales de TV que escribió el técnico nunca se descartan en
-- silencio. Si no se usaron (Argos las rechazó y el pedido salió sin ellas, la contraseña se borró a
-- los 7 días o tras un intento fallido, o la TV se pidió con la orden ya cerrada), queda la marca con
-- el código que lo causó, y el técnico y el panel lo ven: no debe darle al cliente las que escribió.
ALTER TABLE campo.tv_ordenes
    ADD COLUMN descartadas_en  timestamptz,
    ADD COLUMN descarte_codigo text;

-- +goose Down
ALTER TABLE campo.tv_ordenes
    DROP COLUMN descarte_codigo,
    DROP COLUMN descartadas_en;
