-- +goose Up
-- La ruta publicada llega al técnico en segundos: publicar, reemplazar o desactualizar una ruta
-- despierta su flujo GET /campo/eventos (NOTIFY iris_campo con el id del técnico, sin datos), como
-- ya hace su feed de cambios. Un borrador no avisa: el técnico no lo ve.
-- +goose StatementBegin
CREATE FUNCTION campo.avisar_ruta_publicada() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_notify('iris_campo', NEW.tecnico_id::text);
    RETURN NULL;
END
$$;
-- +goose StatementEnd
CREATE TRIGGER rutas_avisar_tecnico AFTER UPDATE ON agenda.rutas
    FOR EACH ROW WHEN (NEW.estado <> 'borrador') EXECUTE FUNCTION campo.avisar_ruta_publicada();

-- +goose Down
DROP TRIGGER rutas_avisar_tecnico ON agenda.rutas;
DROP FUNCTION campo.avisar_ruta_publicada();
