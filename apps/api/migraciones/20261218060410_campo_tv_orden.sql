-- +goose Up
-- TV en la orden de instalación (contrato argosisp.md 0.17.0 §12.2, pedido B38). En un servicio con
-- IPTV, el técnico puede escribir el usuario y la contraseña de TV (opcionales: vacíos, Argos los
-- genera). Iris los manda en `iptv` de aprovisionar, de activar-instalacion o de reintentar-iptv, y
-- sigue el paso Nodo hasta que la TV queda lista o falla.
--
-- La contraseña nunca se guarda aquí: viaja cifrada en integracion.datos_transito. transito_id es la
-- copia para Argos (se pasa al pendiente que la manda y se borra al 2xx); transito_mensaje_id, solo
-- con entrega_credenciales = iris, la copia para el mensaje al cliente (se borra al enviarlo o, a
-- más tardar, al cerrar la orden).
CREATE TABLE campo.tv_ordenes (
    orden_id            bigint      PRIMARY KEY REFERENCES campo.ordenes (id),
    empresa_id          bigint,
    usuario             text        CHECK (usuario ~ '^[a-z0-9._-]{4,32}$'),
    con_contrasena      boolean     NOT NULL DEFAULT false,
    transito_id         uuid        REFERENCES integracion.datos_transito (id),
    transito_mensaje_id uuid        REFERENCES integracion.datos_transito (id),
    entrega             text        NOT NULL DEFAULT 'ninguno' CHECK (entrega IN ('ninguno', 'iris', 'argos')),
    mensaje_estado      text        NOT NULL DEFAULT 'no_aplica'
        CHECK (mensaje_estado IN ('no_aplica', 'por_enviar', 'enviado', 'fallido', 'en_persona')),
    mensaje_clave       text,
    anotado_por         bigint      REFERENCES nucleo.usuarios (id),
    anotado_en          timestamptz,
    operacion_id        uuid,
    version             integer     NOT NULL DEFAULT 1,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now()
);

-- Cada pedido del paso Nodo: el de la activación (aprovisionar, origen activacion), el del cierre
-- (activar-instalacion, origen cierre) o «Reintentar TV» (reintentar-iptv, origen reintento). Un solo
-- intento vivo (pendiente o en_proceso) por orden.
CREATE TABLE campo.tv_intentos (
    id                   uuid        PRIMARY KEY,
    orden_id             bigint      NOT NULL REFERENCES campo.ordenes (id),
    empresa_id           bigint,
    servicio_id          bigint      NOT NULL,
    intento              integer     NOT NULL CHECK (intento > 0),
    origen               text        NOT NULL CHECK (origen IN ('activacion', 'cierre', 'reintento')),
    idempotency_key      text        NOT NULL UNIQUE,
    pendiente_id         bigint,
    activacion_id        uuid        REFERENCES campo.activaciones (id),
    aprovisionamiento_id bigint,
    reintenta_id         bigint,
    usuario              text        CHECK (usuario ~ '^[a-z0-9._-]{4,32}$'),
    con_contrasena       boolean     NOT NULL DEFAULT false,
    estado               text        NOT NULL CHECK (estado IN ('pendiente', 'en_proceso', 'lista', 'fallida', 'descartada')),
    causa                text,
    codigo_nodo          text,
    reintentable         boolean,
    detalle              text,
    abonado_estado       text        CHECK (abonado_estado IN ('pendiente', 'activo', 'corte', 'baja')),
    equipos              integer,
    pedido_por           bigint      REFERENCES nucleo.usuarios (id),
    consultado_en        timestamptz,
    resuelto_en          timestamptz,
    entrante_id          bigint,
    created_at           timestamptz NOT NULL DEFAULT now(),
    updated_at           timestamptz NOT NULL DEFAULT now(),
    UNIQUE (orden_id, intento)
);
CREATE UNIQUE INDEX tv_intentos_vivo_uq ON campo.tv_intentos (orden_id) WHERE estado IN ('pendiente', 'en_proceso');
CREATE INDEX tv_intentos_aprovisionamiento_idx ON campo.tv_intentos (aprovisionamiento_id) WHERE aprovisionamiento_id IS NOT NULL;
CREATE INDEX tv_intentos_en_proceso_idx ON campo.tv_intentos (updated_at) WHERE estado = 'en_proceso';

-- Historial de la orden: el paso de TV.
ALTER TABLE campo.orden_eventos
    DROP CONSTRAINT orden_eventos_tipo_check,
    ADD CONSTRAINT orden_eventos_tipo_check CHECK (tipo IN ('creada', 'estado', 'asignada', 'programada', 'formulario', 'activacion', 'cobro', 'tv'));

-- +goose Down
DELETE FROM campo.orden_eventos WHERE tipo = 'tv';
ALTER TABLE campo.orden_eventos
    DROP CONSTRAINT orden_eventos_tipo_check,
    ADD CONSTRAINT orden_eventos_tipo_check CHECK (tipo IN ('creada', 'estado', 'asignada', 'programada', 'formulario', 'activacion', 'cobro'));
DROP TABLE campo.tv_intentos;
DROP TABLE campo.tv_ordenes;
