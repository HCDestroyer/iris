-- +goose Up
-- «Motivo cuando no suena» (.claude/integration/asistente-ventas.md, parte 2): lo que la centralita
-- informó de la pata de cada extensión a la que le sonó la llamada. Solo lo que viaja por el AMI de
-- solo lectura (E4a): el DialStatus del DialEnd (lista cerrada; lo que no esté en ella, «otro») y la
-- causa Q.850 del Hangup de ese canal, con su texto saneado. Nunca un motivo supuesto: BUSY no
-- distingue «otra llamada», «No molestar» ni «rechazó».
ALTER TABLE mensajeria.centralita_receptores
    ADD COLUMN senal text CHECK (senal IS NULL OR senal IN ('busy', 'noanswer', 'cancel', 'chanunavail', 'congestion', 'dontcall', 'torture', 'otro')),
    ADD COLUMN causa smallint CHECK (causa IS NULL OR causa BETWEEN 0 AND 127),
    ADD COLUMN causa_texto text CHECK (causa_texto IS NULL OR (char_length(causa_texto) <= 60 AND causa_texto ~ '^[A-Za-z0-9 ._/()-]*$'));

-- +goose Down
ALTER TABLE mensajeria.centralita_receptores DROP COLUMN causa_texto, DROP COLUMN causa, DROP COLUMN senal;
