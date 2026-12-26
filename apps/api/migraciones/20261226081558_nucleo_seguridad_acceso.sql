-- +goose Up
-- Seguridad del acceso (auditoría de identidad: A1, M1 y B4).

-- Bloqueos seguidos de una clave de nucleo.intentos_login: el MFA por usuario (`mfa:<id>`) bloquea
-- cada vez más tiempo (LoginBloqueo × 2^bloqueos, con tope). La purga borra la fila 24 h después
-- del último fallo, y con ella la cuenta.
ALTER TABLE nucleo.intentos_login ADD COLUMN bloqueos integer NOT NULL DEFAULT 0;

-- Ajustes de seguridad de la instalación (una sola fila, siempre presente).
CREATE TABLE nucleo.ajustes_seguridad (
    id                     boolean     PRIMARY KEY DEFAULT true CHECK (id),
    -- Exigir MFA a los administradores (personas con algún permiso de administración o
    -- empresas.todas) que entran con contraseña: sin TOTP, la sesión solo deja configurarlo.
    mfa_obligatorio_admins boolean     NOT NULL,
    version                integer     NOT NULL DEFAULT 1,
    actualizado_por        bigint      REFERENCES nucleo.usuarios (id),
    created_at             timestamptz NOT NULL DEFAULT now(),
    updated_at             timestamptz NOT NULL DEFAULT now()
);

-- Instalación nueva (todavía sin personas: `iris admin` crea la primera después de migrar):
-- encendido desde el primer login. Instalación que ya tiene personas: apagado, como hasta ahora.
-- Encenderlo sin aviso dejaría a cada administrador sin MFA limitado a configurarlo en su próxima
-- petición, quizá en medio de una operación; un administrador lo enciende en Administración ›
-- Seguridad, que muestra cuántos administradores no tienen MFA (o con `iris mfa-admins encender`).
INSERT INTO nucleo.ajustes_seguridad (mfa_obligatorio_admins)
SELECT NOT EXISTS (SELECT 1 FROM nucleo.usuarios WHERE tipo = 'persona');

-- +goose Down
DROP TABLE nucleo.ajustes_seguridad;
ALTER TABLE nucleo.intentos_login DROP COLUMN bloqueos;
