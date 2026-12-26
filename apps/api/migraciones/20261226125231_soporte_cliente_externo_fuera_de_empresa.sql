-- +goose Up
-- Contrato argosisp.md 0.20.1 §16.5: el cliente externo sigue en su servidor, pero ya no en esa empresa. La
-- copia se conserva y leido_en no cambia (son los últimos datos leídos): esta marca es la que evita volver a
-- preguntarlo cada vez que se abre el ticket. null = la última lectura sí lo encontró.
ALTER TABLE soporte.ticket_cliente_externo ADD COLUMN fuera_de_empresa_en timestamptz;

-- +goose Down
ALTER TABLE soporte.ticket_cliente_externo DROP COLUMN fuera_de_empresa_en;
