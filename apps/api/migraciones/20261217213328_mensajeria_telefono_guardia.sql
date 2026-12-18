-- +goose Up
-- E4c fase 4 (contratos/voz.md §3.12, «Llamadas entrantes en la app»): la app de Android recibe llamadas
-- de la centralita también cerrada. Mientras el técnico no tiene el teléfono abierto en ningún lado, Iris
-- tiene la extensión registrada por él («guardia», en el servidor). Cuando entra una llamada, Iris la deja
-- sonando en la Issabel, despierta al teléfono con un push (timbre) y, si el técnico contesta, la app
-- abre el WebSocket y hereda esa misma conexión con la llamada.

-- La guardia de cada persona (una: la de su app). La enciende la app con su sesión; vale 24 h y la app
-- la renueva al abrirse. Si la sesión se cierra, se apaga.
CREATE TABLE mensajeria.telefono_guardias (
    usuario_id   bigint PRIMARY KEY REFERENCES nucleo.usuarios (id),
    empresa_id   bigint,
    extension_id bigint      NOT NULL REFERENCES mensajeria.centralita_extensiones (id) ON DELETE CASCADE,
    sesion_id    bigint      NOT NULL,
    activada_en  timestamptz NOT NULL,
    vence_en     timestamptz NOT NULL,
    -- Lo que hace ahora: conectando, registrada (suena en la app), en_navegador (el teléfono está abierto
    -- en otro lado: suena ahí) o sin_registro (no pudo registrarse; motivo).
    estado       text        NOT NULL DEFAULT 'conectando'
        CHECK (estado IN ('conectando', 'registrada', 'en_navegador', 'sin_registro')),
    motivo       text,
    estado_en    timestamptz NOT NULL,
    -- La réplica de mensajería que la tiene (null: nadie) y su último latido.
    replica      text,
    latido_en    timestamptz
);

-- Cada llamada que entra por una guardia mientras el teléfono la contesta o no.
CREATE TABLE mensajeria.telefono_timbres (
    id           uuid PRIMARY KEY,
    usuario_id   bigint      NOT NULL REFERENCES nucleo.usuarios (id),
    empresa_id   bigint,
    extension_id bigint      NOT NULL,
    -- Quién llama, como lo dice la centralita (para la pantalla de la llamada). Nunca va a un evento.
    numero       text        NOT NULL,
    nombre       text,
    -- La llamada de la centralita (E4a) si el AMI ya la tiene.
    llamada_id   uuid,
    -- La clave del push para rechazar sin sesión (botón «Rechazar» de la notificación). Se borra al
    -- terminar el timbre; solo sirve para rechazar ese timbre.
    clave        text,
    -- SHA-256 de la clave: se queda al terminar para distinguir «ya no suena» (410) de una clave mala (404).
    clave_hash   bytea       NOT NULL,
    estado       text        NOT NULL DEFAULT 'sonando'
        CHECK (estado IN ('sonando', 'contestando', 'contestado', 'rechazado', 'cancelado', 'sin_respuesta', 'fallido')),
    replica      text        NOT NULL,
    creado_en    timestamptz NOT NULL,
    vence_en     timestamptz NOT NULL,
    terminado_en timestamptz
);
CREATE INDEX telefono_timbres_usuario_idx ON mensajeria.telefono_timbres (usuario_id, creado_en DESC);
CREATE INDEX telefono_timbres_creado_idx ON mensajeria.telefono_timbres (creado_en);

-- Encender y apagar la guardia, por persona (tope de cambios por hora).
CREATE TABLE mensajeria.telefono_guardia_cambios (
    usuario_id bigint      NOT NULL REFERENCES nucleo.usuarios (id),
    en         timestamptz NOT NULL
);
CREATE INDEX telefono_guardia_cambios_idx ON mensajeria.telefono_guardia_cambios (usuario_id, en);

-- El ticket con que la app contesta un timbre (hereda la conexión de la guardia).
ALTER TABLE mensajeria.telefono_tickets ADD COLUMN timbre_id uuid;

-- El push de la llamada entrante (contratos/push.md §3, tipo `llamada`).
ALTER TABLE notificaciones.envios DROP CONSTRAINT envios_tipo_check;
ALTER TABLE notificaciones.envios ADD CONSTRAINT envios_tipo_check CHECK (tipo IN ('chat', 'mencion', 'orden', 'bandeja', 'llamada'));

-- +goose Down
DELETE FROM notificaciones.envios WHERE tipo = 'llamada';
ALTER TABLE notificaciones.envios DROP CONSTRAINT envios_tipo_check;
ALTER TABLE notificaciones.envios ADD CONSTRAINT envios_tipo_check CHECK (tipo IN ('chat', 'mencion', 'orden', 'bandeja'));
ALTER TABLE mensajeria.telefono_tickets DROP COLUMN timbre_id;
DROP TABLE mensajeria.telefono_guardia_cambios;
DROP TABLE mensajeria.telefono_timbres;
DROP TABLE mensajeria.telefono_guardias;
