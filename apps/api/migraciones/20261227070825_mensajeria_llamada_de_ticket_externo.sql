-- +goose Up
-- La llamada se marcó desde el ticket de un cliente de otro servidor Argos (contrato argosisp.md §16): su
-- número es el de esa persona y se borra al anonimizar. Una del teclado que alguien vinculó al ticket no lo
-- es: puede ser de otra persona.
ALTER TABLE mensajeria.llamadas ADD COLUMN de_ticket_externo boolean NOT NULL DEFAULT false;

-- +goose Down
ALTER TABLE mensajeria.llamadas DROP COLUMN de_ticket_externo;
