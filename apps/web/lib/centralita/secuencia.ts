import type { SeccionVerificacion } from "@iris/ui";
import type { EstadoLectura } from "@/lib/lectura";
import { credencialRechazada, estadoTelefonoCentralita } from "@/lib/telefono/administracion";
import { comoRecomendado } from "@/lib/secuencias";
import { estadoConexion } from "./presentacion";
import type { Centralita, ExtensionCentralita } from "./tipos";

/*
 * «Centralita lista · N de 5» (fase 3 del rediseño, informe §B.1): el orden obligado para dejar la
 * Issabel funcionando en Iris. Cada paso sale de lo que devuelve la API (la centralita y sus
 * extensiones); lo que no se pudo leer queda «No se pudo leer» y entonces no hay total.
 *
 *   1. Conectar la centralita       (existe)
 *   2. Probar la conexión           (probadaEn, sin error de huella, permisos ni contraseña)
 *   3. Encendida y conectada        (activa y estado «conectada»)
 *   4. Teléfono en Iris             (WSS y audio encendidos; solo recomendado si nadie contesta en Iris)
 *   5. Extensiones                  (al menos una; las «En Iris» con el registro probado)
 */

export const RUTA_CENTRALITA = "/administracion/integraciones/centralita";
export const RUTA_CONEXION_CENTRALITA = `${RUTA_CENTRALITA}/conexion`;
export const RUTA_TELEFONO_CENTRALITA = `${RUTA_CENTRALITA}/telefono`;
export const rutaExtensionCentralita = (id: number) => `${RUTA_CENTRALITA}/extensiones/${id}`;

export type IdPasoCentralita = "conectar" | "probar" | "encender" | "telefono" | "extensiones";

/** Las extensiones: la lectura (o `null` si la persona no tiene permiso para verlas). */
export type LecturaExtensiones = EstadoLectura<readonly ExtensionCentralita[]> | null;

/** Dónde se completa cada paso que no tiene pantalla propia (la tarjeta de esta misma pantalla). */
export type AccionesSecuenciaCentralita = {
    /** Lleva a la tarjeta de la conexión (probar, encender, confirmar la huella). */
    irAConexion?: () => void;
    /** Lleva a la tarjeta de las extensiones (asignar). */
    irAExtensiones?: () => void;
    /**
     * La persona puede configurar la centralita (`centralita.configurar`). Sin eso, probar, encender,
     * la conexión y el teléfono se muestran solo como texto: no llevan a algo que no puede hacer.
     */
    configura?: boolean;
};

const ERRORES_DE_PRUEBA = new Set<Centralita["errorCodigo"]>(["huella_cambiada", "permisos_de_mas", "credenciales"]);

/** Las extensiones «En Iris» a las que les falta algo (contraseña o registro probado). */
export function extensionesPendientes(lista: readonly ExtensionCentralita[]): ExtensionCentralita[] {
    return lista.filter((x) => x.tipo === "navegador" && (!x.sipGuardadoEn || !x.sipProbadoEn || credencialRechazada(x)));
}

function seccionExtensiones(extensiones: LecturaExtensiones, acciones: AccionesSecuenciaCentralita, hayCentralita: boolean): SeccionVerificacion {
    const base = {
        id: "extensiones",
        titulo: "Extensiones de tu equipo",
    } as const;
    if (!hayCentralita)
        return {
            ...base,
            estado: "falta",
            detalle: "Después de conectar: a quién le sale la ventana y quién contesta en Iris.",
        };
    if (extensiones === null)
        return {
            ...base,
            estado: "sin_comprobar",
            detalle: "Necesitas el permiso de asignar extensiones para verlas.",
        };
    if (extensiones.estado === "error")
        return {
            ...base,
            estado: "no_leido",
            detalle: "No se pudieron leer las extensiones.",
        };
    if (extensiones.estado === "cargando")
        return {
            ...base,
            estado: "sin_comprobar",
            detalle: "Leyendo las extensiones…",
        };
    const lista = extensiones.datos;
    if (lista.length === 0) {
        return {
            ...base,
            estado: "falta",
            detalle: "Nadie tiene extensión todavía.",
            ...(acciones.irAExtensiones ? { alAbrir: acciones.irAExtensiones } : {}),
        };
    }
    const pendientes = extensionesPendientes(lista);
    const primera = pendientes[0];
    if (primera) {
        const quien = `la ${primera.extension} de ${primera.usuarioNombre}`;
        const que = !primera.sipGuardadoEn
            ? `falta la contraseña de ${quien}`
            : credencialRechazada(primera)
              ? `la centralita no aceptó la contraseña de ${quien}`
              : `falta probar el registro de ${quien}`;
        const mas = pendientes.length > 1 ? ` (y ${pendientes.length - 1} más)` : "";
        return {
            ...base,
            estado: "falta",
            detalle: `${que.charAt(0).toUpperCase()}${que.slice(1)}${mas}.`,
            href: rutaExtensionCentralita(primera.id),
        };
    }
    const n = lista.length;
    return {
        ...base,
        estado: "listo",
        detalle: n === 1 ? "1 extensión asignada" : `${n} extensiones asignadas`,
    };
}

/**
 * Los 5 pasos de la centralita, en orden. `c` es `null` si la empresa todavía no la conectó (todo
 * falta y el primero lleva a conectarla). `ahora` decide si la desconexión ya pide actuar.
 */
export function seccionesCentralita(
    c: Centralita | null,
    extensiones: LecturaExtensiones,
    acciones: AccionesSecuenciaCentralita = {},
    ahora: number = Date.now(),
): SeccionVerificacion[] {
    const configura = acciones.configura ?? true;
    const irConexion = !configura ? {} : acciones.irAConexion ? { alAbrir: acciones.irAConexion } : { href: RUTA_CONEXION_CENTRALITA };
    const aConexion = configura ? { href: RUTA_CONEXION_CENTRALITA } : {};
    const aTelefono = configura ? { href: RUTA_TELEFONO_CENTRALITA } : {};
    if (!c) {
        return [
            {
                id: "conectar",
                titulo: "Conectar la centralita",
                estado: "falta",
                detalle: "La dirección de tu Issabel y un usuario de solo lectura.",
                ...aConexion,
            },
            {
                id: "probar",
                titulo: "Probar la conexión",
                estado: "falta",
                detalle: "Iris comprueba que solo puede leer y tú confirmas el certificado.",
            },
            {
                id: "encender",
                titulo: "Encendida y conectada",
                estado: "falta",
                detalle: "Desde ahí salen las ventanas de quién llama.",
            },
            {
                id: "telefono",
                titulo: "Teléfono en Iris",
                estado: "falta",
                detalle: "Para contestar y llamar desde el panel.",
            },
            seccionExtensiones(extensiones, acciones, false),
        ];
    }
    const conexion = estadoConexion(c, ahora);
    const probada = c.probadaEn !== null && !ERRORES_DE_PRUEBA.has(c.errorCodigo);
    const encendida = c.activa && c.estado === "conectada";
    const telefono = estadoTelefonoCentralita(c.telefono);
    const telefonoListo = c.telefono.activo && c.telefono.audioMotivo !== "conflicto";
    // Si ya se leyó que nadie contesta en Iris (todas de escritorio), el teléfono es solo recomendado.
    const soloEscritorio = extensiones?.estado === "listo" && extensiones.datos.length > 0 && extensiones.datos.every((x) => x.tipo === "escritorio");
    return [
        {
            id: "conectar",
            titulo: "Conectar la centralita",
            estado: "listo",
            // El nombre y la dirección ya están en el título y en la tarjeta de la conexión.
            detalle: "Con un usuario de solo lectura",
            ...aConexion,
        },
        probada
            ? {
                  id: "probar",
                  titulo: "Probar la conexión",
                  estado: "listo",
                  detalle: "Solo lectura y certificado confirmados",
              }
            : {
                  id: "probar",
                  titulo: "Probar la conexión",
                  estado: "falta",
                  detalle: ERRORES_DE_PRUEBA.has(c.errorCodigo) ? (conexion.detalle ?? conexion.texto) : "Falta probarla con los datos guardados.",
                  ...irConexion,
              },
        encendida
            ? {
                  id: "encender",
                  titulo: "Encendida y conectada",
                  estado: "listo",
                  detalle: "Iris escucha la centralita",
              }
            : {
                  id: "encender",
                  titulo: "Encendida y conectada",
                  estado: "falta",
                  detalle: !c.activa ? (probada ? "Está apagada: enciéndela." : "Se enciende después de probarla.") : (conexion.detalle ?? conexion.texto),
                  ...irConexion,
              },
        ((s: SeccionVerificacion) => (soloEscritorio ? comoRecomendado(s) : s))(
            telefonoListo
                ? { id: "telefono", titulo: "Teléfono en Iris", estado: "listo", detalle: "Contestan y llaman desde el panel" }
                : {
                      id: "telefono",
                      titulo: "Teléfono en Iris",
                      estado: "falta",
                      detalle: soloEscritorio ? "Nadie contesta en Iris: solo hace falta si alguien va a contestar en el panel." : (telefono.falta ?? "Falta encenderlo."),
                      ...aTelefono,
                  },
        ),
        seccionExtensiones(extensiones, acciones, true),
    ];
}
