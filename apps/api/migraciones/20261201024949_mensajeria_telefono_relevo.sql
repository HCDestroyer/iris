-- +goose Up
-- El relevo de audio del teléfono de Iris configurado desde el panel (contratos/voz.md §3.12, E4c,
-- «El relevo de audio»). El TURN deja de ser coturn con variables del .env: es el servicio `turn` de
-- Iris (cmd/turn), que recibe su configuración de la mensajería y la aplica sin reiniciar.

-- Lo de la instalación (hay un solo TURN): una fila.
CREATE TABLE mensajeria.telefono_relevo (
    id                       smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    -- La IP con que la Issabel ve a Iris (de donde sale el audio del relevo). null = sin configurar.
    relay_ip                 text CHECK (relay_ip IS NULL OR char_length(relay_ip) BETWEEN 2 AND 45),
    -- URLs turn:/turns: que recibe el navegador. null = las de fábrica (el dominio de IRIS_BASE_URL y
    -- IRIS_TURN_PUERTO, por UDP y TCP).
    urls                     text[] CHECK (urls IS NULL OR cardinality(urls) BETWEEN 1 AND 4),
    -- El secreto de las credenciales efímeras (HMAC), cifrado con IRIS_CLAVE_CIFRADO (datos asociados
    -- mensajeria.telefono_relevo:<clave_id>:secreto). Lo genera Iris; nadie lo escribe.
    secreto_cifrado          bytea,
    -- Número de la clave vigente: viaja en el usuario TURN para que el relevo sepa con cuál validar.
    clave_id                 integer     NOT NULL DEFAULT 0 CHECK (clave_id >= 0),
    -- Al rotar, la anterior sigue valiendo hasta anterior_hasta (las llamadas en curso no pierden el audio).
    secreto_anterior_cifrado bytea,
    clave_anterior_id        integer,
    anterior_hasta           timestamptz,
    secreto_rotado_en        timestamptz,
    -- La clave vigente es la que se importó del .env (también está en ese archivo): el panel pide
    -- cambiarla; al rotar deja de serlo.
    secreto_importado        boolean     NOT NULL DEFAULT false,
    -- De dónde salió la configuración la última vez: el panel, el .env de una instalación anterior
    -- (importado una sola vez) o Iris (el secreto de la primera vez).
    origen                   text        NOT NULL DEFAULT 'sistema' CHECK (origen IN ('panel', 'entorno', 'sistema')),
    importado_en             timestamptz,
    -- Sube con cada cambio de lo que el relevo aplica (también de la centralita de una empresa): el
    -- relevo ignora una configuración con una generación menor a la que ya tiene.
    generacion               bigint      NOT NULL DEFAULT 1,
    version                  integer     NOT NULL DEFAULT 1,
    updated_at               timestamptz NOT NULL DEFAULT now(),
    CHECK ((secreto_anterior_cifrado IS NULL) = (anterior_hasta IS NULL) AND (secreto_anterior_cifrado IS NULL) = (clave_anterior_id IS NULL))
);
INSERT INTO mensajeria.telefono_relevo (id) VALUES (1);

-- Lo de cada empresa: a qué IP de la Issabel puede ir el audio y a qué puertos (rtp.conf), y cuántas
-- asignaciones del relevo puede tener abiertas a la vez.
ALTER TABLE mensajeria.centralitas ADD COLUMN audio_ip text CHECK (audio_ip IS NULL OR char_length(audio_ip) BETWEEN 2 AND 45);
-- Desde 10000: nunca RADIUS (1812/1813), CoA (3799) ni SIP (5060/5061) de la red de la Issabel.
ALTER TABLE mensajeria.centralitas ADD COLUMN audio_puerto_min integer NOT NULL DEFAULT 10000 CHECK (audio_puerto_min BETWEEN 10000 AND 65535);
ALTER TABLE mensajeria.centralitas ADD COLUMN audio_puerto_max integer NOT NULL DEFAULT 20000 CHECK (audio_puerto_max BETWEEN 10000 AND 65535);
ALTER TABLE mensajeria.centralitas ADD COLUMN relevo_max_asignaciones integer NOT NULL DEFAULT 40 CHECK (relevo_max_asignaciones BETWEEN 1 AND 200);
-- Desde cuándo tiene esa IP de audio: entre dos centralitas en conflicto (la misma IP con distinto host),
-- gana la que ya estaba.
ALTER TABLE mensajeria.centralitas ADD COLUMN audio_desde timestamptz;
-- Cambió el host y la IP de audio era la del host anterior: se copia la del host nuevo cuando pase la
-- prueba del AMI (no antes: un host sin probar no le quita el audio a nadie).
ALTER TABLE mensajeria.centralitas ADD COLUMN audio_sigue_host boolean NOT NULL DEFAULT false;
-- Por qué la centralita quedó sin IP de audio (el panel lo dice): la IP es de la Issabel de otra empresa
-- que ya la usaba, o se borró al cambiar el host (la había puesto quien opera en todas las empresas).
ALTER TABLE mensajeria.centralitas ADD COLUMN audio_motivo text CHECK (audio_motivo IN ('conflicto', 'host_cambiado'));
ALTER TABLE mensajeria.centralitas ADD CONSTRAINT centralitas_audio_puertos CHECK (audio_puerto_min <= audio_puerto_max AND audio_puerto_max - audio_puerto_min < 20001);
-- La IP de audio solo se repite entre centralitas con el mismo host (la misma Issabel compartida): lo
-- revisa el caso de uso con un candado (pg_advisory_xact_lock), no un índice.
CREATE INDEX centralitas_audio_ip ON mensajeria.centralitas (audio_ip) WHERE audio_ip IS NOT NULL;

-- Un cambio de lo que el relevo aplica sube la generación y avisa a las réplicas de la mensajería
-- (LISTEN iris_telefono_relevo), que mandan la configuración nueva al relevo en el momento.
-- +goose StatementBegin
CREATE FUNCTION mensajeria.telefono_relevo_cambio() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE mensajeria.telefono_relevo SET generacion = generacion + 1 WHERE id = 1;
    PERFORM pg_notify('iris_telefono_relevo', '');
    RETURN NULL;
END;
$$;
-- +goose StatementEnd

CREATE TRIGGER centralitas_relevo AFTER INSERT OR DELETE OR UPDATE OF empresa_id, host, activa, telefono_activo, audio_ip, audio_puerto_min, audio_puerto_max,
    relevo_max_asignaciones ON mensajeria.centralitas FOR EACH STATEMENT EXECUTE FUNCTION mensajeria.telefono_relevo_cambio();
-- Quitar o cambiar la extensión del navegador de una persona también (su relevo se corta al momento; si
-- desactivan a la persona, en la siguiente revisión, cada 15 s).
CREATE TRIGGER centralita_extensiones_relevo AFTER INSERT OR DELETE OR UPDATE OF activa, tipo, usuario_id, sip_secreto_cifrado
    ON mensajeria.centralita_extensiones FOR EACH STATEMENT EXECUTE FUNCTION mensajeria.telefono_relevo_cambio();

-- +goose Down
DROP TRIGGER centralita_extensiones_relevo ON mensajeria.centralita_extensiones;
DROP TRIGGER centralitas_relevo ON mensajeria.centralitas;
DROP INDEX mensajeria.centralitas_audio_ip;
DROP FUNCTION mensajeria.telefono_relevo_cambio();
ALTER TABLE mensajeria.centralitas DROP CONSTRAINT centralitas_audio_puertos;
ALTER TABLE mensajeria.centralitas DROP COLUMN audio_motivo;
ALTER TABLE mensajeria.centralitas DROP COLUMN audio_sigue_host;
ALTER TABLE mensajeria.centralitas DROP COLUMN audio_desde;
ALTER TABLE mensajeria.centralitas DROP COLUMN relevo_max_asignaciones;
ALTER TABLE mensajeria.centralitas DROP COLUMN audio_puerto_max;
ALTER TABLE mensajeria.centralitas DROP COLUMN audio_puerto_min;
ALTER TABLE mensajeria.centralitas DROP COLUMN audio_ip;
DROP TABLE mensajeria.telefono_relevo;
