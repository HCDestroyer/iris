// Las operaciones sensibles de la cola: las que solo se guardan cifradas en el teléfono, en la PWA
// (`AlmacenDexie`, Web Crypto) y en la app nativa (`AlmacenSqlite` con su `CifradorSqlite`). Sin
// dependencias: lo importan los dos adaptadores.

/**
 * Operaciones cuyos `datos` llevan datos personales del titular (número de documento, teléfono,
 * correo, NIT/CUI y las fotos del documento; contrato argosisp.md 0.10.0 §3.4.8) u otros secretos:
 * en el teléfono solo se guardan cifrados con AES-GCM. Se borran al quedar la operación aplicada o
 * duplicada (el motor la quita de la cola) y con `olvidarSensibles` al cerrar la sesión.
 */
export const TIPOS_CIFRADOS: readonly string[] = [
    "orden.registrar_identidad",
    "orden.cambiar_titular",
    "orden.completar_datos",
    "orden.cambiar_plan",
    // La clave Wi-Fi inicial de «Activar servicio» (0.9.0 §12.1, «Secretos»).
    "orden.activar_servicio",
    // La firma del contrato regenerado (el trazo es dato sensible, como la firma de la orden).
    "orden.firmar_contrato",
    // La clave (y el usuario) de un equipo del cliente (0.16.0 §14.5).
    "equipo.anotar_clave",
    // El usuario y la contraseña de TV del cliente (0.17.0 §12.2, B38), también al reintentar.
    "orden.anotar_tv",
    "orden.reintentar_tv",
];

/** ¿Los `datos` de esta operación van cifrados en el teléfono? */
export const esTipoCifrado = (tipo: string): boolean => TIPOS_CIFRADOS.includes(tipo);

/** Lo sensible de la cola vive como mucho 7 días en el teléfono (como el depósito del servidor). */
export const VIGENCIA_SENSIBLES_MS = 7 * 24 * 60 * 60 * 1000;
