-- +goose Up
-- Directorio de clientes entre varios Argos (contrato argosisp.md 0.20.0 §16).

-- capacidades.directorio_clientes de GET /integraciones/iris/estado (§16.2). null = Argos no la informó.
ALTER TABLE integracion.conectores ADD COLUMN capacidad_directorio boolean;

-- Un ticket puede ser de un cliente de OTRO servidor Argos. Ese cliente nunca entra en cliente_id ni en
-- servicio_id: el 877 de otro servidor es otra persona que el 877 del Argos conectado. La marca y la
-- llave foránea de abajo hacen que la base lo impida por cualquier camino: con cliente externo, un
-- UPDATE que ponga cliente_id falla (check), y a un ticket con cliente_id no se le puede agregar la fila
-- externa (la llave exige la marca en true, y la marca no convive con cliente_id).
ALTER TABLE soporte.tickets
    ADD COLUMN cliente_externo boolean NOT NULL DEFAULT false,
    ADD CONSTRAINT tickets_cliente_externo_check
        CHECK (NOT cliente_externo OR (cliente_id IS NULL AND servicio_id IS NULL)),
    ADD CONSTRAINT tickets_id_cliente_externo_uq UNIQUE (id, cliente_externo);

-- Copia mínima del cliente externo (§16.1): exactamente lo que el contrato permite guardar. Sin
-- dirección ni referencia, sin saldos ni documentos, y sin servidor_id (cambia al reconectar).
CREATE TABLE soporte.ticket_cliente_externo (
    ticket_id         bigint      PRIMARY KEY,
    es_externo        boolean     NOT NULL DEFAULT true CHECK (es_externo),
    -- El trío que identifica la ficha: nunca cliente_id ni empresa_id solos.
    servidor_uid      uuid        NOT NULL,
    empresa_remota_id bigint      NOT NULL CHECK (empresa_remota_id > 0),
    cliente_remoto_id bigint      NOT NULL CHECK (cliente_remoto_id > 0),
    servidor_nombre   text        NOT NULL CHECK (length(servidor_nombre) BETWEEN 1 AND 120),
    empresa_nombre    text        NOT NULL CHECK (length(empresa_nombre) BETWEEN 1 AND 200),
    codigo            text        CHECK (length(codigo) <= 60),
    nombre            text        CHECK (length(nombre) <= 200),
    tipo              text        CHECK (tipo IN ('persona', 'empresa')),
    zona              text        CHECK (length(zona) <= 120),
    municipio         text        CHECK (length(municipio) <= 120),
    telefono          text        CHECK (length(telefono) <= 40),
    correo            text        CHECK (length(correo) <= 254),
    -- El servicio elegido (id del otro servidor, nunca servicio_id de Iris).
    servicio_remoto_id bigint     CHECK (servicio_remoto_id > 0),
    servicio_codigo   text        CHECK (length(servicio_codigo) <= 60),
    servicio_plan     text        CHECK (length(servicio_plan) <= 200),
    servicio_estado   text        CHECK (servicio_estado IN ('pendiente_instalacion', 'activo', 'limitado', 'suspendido', 'retirado')),
    -- Cuándo lo leyó Iris (su reloj): con más de 15 minutos se puede refrescar.
    leido_en          timestamptz NOT NULL,
    -- El servidor dueño respondió cliente_no_encontrado: solo quedan los ids y los nombres del servidor
    -- y la empresa.
    anonimizado_en    timestamptz,
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT ticket_cliente_externo_ticket_fk
        FOREIGN KEY (ticket_id, es_externo) REFERENCES soporte.tickets (id, cliente_externo),
    CONSTRAINT ticket_cliente_externo_anonimo_check CHECK (
        (anonimizado_en IS NULL AND nombre IS NOT NULL AND codigo IS NOT NULL)
        OR (anonimizado_en IS NOT NULL AND nombre IS NULL AND codigo IS NULL AND tipo IS NULL AND zona IS NULL
            AND municipio IS NULL AND telefono IS NULL AND correo IS NULL AND servicio_codigo IS NULL
            AND servicio_plan IS NULL AND servicio_estado IS NULL))
);
-- Historial del mismo cliente externo.
CREATE INDEX ticket_cliente_externo_cliente_idx
    ON soporte.ticket_cliente_externo (servidor_uid, empresa_remota_id, cliente_remoto_id, ticket_id);

-- +goose Down
DROP TABLE soporte.ticket_cliente_externo;
ALTER TABLE soporte.tickets
    DROP CONSTRAINT tickets_id_cliente_externo_uq,
    DROP CONSTRAINT tickets_cliente_externo_check,
    DROP COLUMN cliente_externo;
ALTER TABLE integracion.conectores DROP COLUMN capacidad_directorio;
