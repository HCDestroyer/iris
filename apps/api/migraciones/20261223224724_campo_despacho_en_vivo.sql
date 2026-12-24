-- +goose Up
-- Mapa del despacho en vivo: cada posición nueva y cada ruta que cambia avisan a la API con
-- NOTIFY iris_despacho «<empresa>:posiciones» o «<empresa>:rutas» (0 = sin conector). Nunca van
-- datos: ni el técnico, ni coordenadas, ni ids. El panel vuelve a leer con sus permisos.
-- Postgres junta los avisos iguales de una misma transacción.
-- +goose StatementBegin
CREATE FUNCTION campo.avisar_despacho() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_notify('iris_despacho', COALESCE(NEW.empresa_id, 0)::text || ':' || TG_ARGV[0]);
    RETURN NULL;
END
$$;
-- +goose StatementEnd
CREATE TRIGGER posiciones_ultimas_avisar AFTER INSERT OR UPDATE ON campo.posiciones_ultimas
    FOR EACH ROW EXECUTE FUNCTION campo.avisar_despacho('posiciones');
CREATE TRIGGER rutas_avisar AFTER INSERT OR UPDATE ON agenda.rutas
    FOR EACH ROW EXECUTE FUNCTION campo.avisar_despacho('rutas');

-- +goose Down
DROP TRIGGER rutas_avisar ON agenda.rutas;
DROP TRIGGER posiciones_ultimas_avisar ON campo.posiciones_ultimas;
DROP FUNCTION campo.avisar_despacho();
