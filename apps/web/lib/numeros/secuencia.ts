import type { Schema } from "@iris/contratos";
import type { SeccionVerificacion } from "@iris/ui";
import type { EstadoLectura } from "@/lib/lectura";
import { comoRecomendado } from "@/lib/secuencias";
import type { Canal } from "./tipos";

/*
 * «Lista para atender por WhatsApp · N de 6» (el horario es recomendado y no cuenta; fase 3 del rediseño, informe §B.1): datos legales →
 * conexión con Meta → número conectado → plantillas aprobadas → horario → cola → número configurado.
 * Cada paso sale de la API (`GET /datos-legales`, `GET /mensajeria/conexion-meta`, `GET /canales`,
 * `GET /plantillas-whatsapp`, `GET /horarios` y `GET /colas`). Sin permiso para leer algo, ese paso
 * queda «Sin comprobar»; si la lectura falló, «No se pudo leer» y entonces no hay total.
 */

/** La pantalla de la conexión de un número: los de QR tienen la suya («conectado»), los de la API sus credenciales. */
function rutaConexion(n: { id: number; tipoConexion: string } | undefined): string {
    return `/administracion/numeros/${n?.id ?? 0}/${n?.tipoConexion === "qr" ? "conectado" : "credenciales"}`;
}

export const RUTAS_WHATSAPP = {
    legales: "/administracion/datos-legales",
    meta: "/administracion/conexion-meta",
    nuevo: "/administracion/numeros/nuevo",
    plantillas: "/administracion/plantillas-whatsapp",
    horarios: "/administracion/horarios",
    colas: "/administracion/colas",
    numero: (id: number) => `/administracion/numeros/${id}/configurar`,
} as const;

/** Una lectura: `null` si la persona no tiene permiso para hacerla. */
export type Leida<T> = EstadoLectura<T> | null;

export type DatosSecuenciaWhatsapp = {
    legales: Leida<Pick<Schema<"DatosLegales">, "completo" | "faltan">>;
    meta: Leida<Pick<Schema<"ConexionMeta">, "estado" | "modo">>;
    /** Los números de la empresa activa (sin los prestados por otra). */
    numeros: Leida<readonly Pick<Canal, "id" | "nombre" | "activo" | "conexion" | "colaId" | "horarioId" | "usos" | "prestadoPor" | "tipoConexion">[]>;
    /** Plantillas aprobadas (el conteo `activas` de la lista). */
    plantillasAprobadas: Leida<number>;
    horarios: Leida<readonly Pick<Schema<"Horario">, "id" | "activo">[]>;
    colas: Leida<readonly Pick<Schema<"ColaConversaciones">, "id" | "activa">[]>;
};

type Base = Pick<SeccionVerificacion, "id" | "titulo">;

/** El estado de un paso según su lectura: sin permiso, fallida, leyendo o con datos (`decidir`). */
function paso<T>(base: Base, lectura: Leida<T>, decidir: (datos: T) => Omit<SeccionVerificacion, "id" | "titulo">, quePermiso: string): SeccionVerificacion {
    if (lectura === null) return { ...base, estado: "sin_comprobar", detalle: `Necesitas el permiso de ${quePermiso}.` };
    if (lectura.estado === "error") return { ...base, estado: "no_leido", detalle: "No se pudo leer." };
    if (lectura.estado === "cargando") return { ...base, estado: "sin_comprobar", detalle: "Leyendo…" };
    return { ...base, ...decidir(lectura.datos) };
}

const TEXTO_META: Record<Schema<"ConexionMeta">["estado"], string> = {
    sin_configurar: "Falta la app de Meta o el servicio central.",
    sin_probar: "Guardada, falta probarla.",
    lista: "Lista",
    error: "La última prueba falló.",
    sin_servicio_central: "El servicio central no responde.",
    gestionada: "La gestiona el servicio central",
};

/** Sin enlace: el paso queda como texto (p. ej. sin el permiso que pide la pantalla a la que llevaría). */
function comoTexto(s: SeccionVerificacion): SeccionVerificacion {
    const resto = { ...s };
    delete resto.href;
    delete resto.alAbrir;
    return resto;
}

/**
 * Los 7 pasos de WhatsApp, en orden. Horario, cola y número configurado se editan con
 * `canales.configurar`: sin él (`configura` en `false`) esos pasos quedan como texto.
 */
export function seccionesWhatsapp(d: DatosSecuenciaWhatsapp, { configura = true }: { configura?: boolean } = {}): SeccionVerificacion[] {
    const conEnlace = (s: SeccionVerificacion) => (configura ? s : comoTexto(s));
    const propios = d.numeros?.estado === "listo" ? d.numeros.datos.filter((n) => !n.prestadoPor && n.activo) : [];
    const conectado = propios.find((n) => n.conexion === "conectado");
    return [
        paso(
            { id: "legales", titulo: "Datos legales" },
            d.legales,
            (l) =>
                l.completo
                    ? { estado: "listo", detalle: "Los que pide Meta para la app", href: RUTAS_WHATSAPP.legales }
                    : { estado: "falta", detalle: (l.faltan ?? []).length > 0 ? `Faltan ${(l.faltan ?? []).length} datos.` : "Faltan datos.", href: RUTAS_WHATSAPP.legales },
            "ver los datos legales",
        ),
        paso(
            { id: "meta", titulo: "Conexión con Meta" },
            d.meta,
            (m) =>
                m.estado === "lista" || m.estado === "gestionada"
                    ? { estado: "listo", detalle: TEXTO_META[m.estado], href: RUTAS_WHATSAPP.meta }
                    : { estado: "falta", detalle: TEXTO_META[m.estado], href: RUTAS_WHATSAPP.meta },
            "la conexión con Meta",
        ),
        paso(
            { id: "numero", titulo: "Número conectado" },
            d.numeros,
            () =>
                conectado
                    ? { estado: "listo", detalle: propios.length === 1 ? conectado.nombre : `${conectado.nombre} y ${propios.length - 1} más` }
                    : propios.length > 0
                      ? { estado: "falta", detalle: "Ningún número está conectado: revisa su conexión.", href: rutaConexion(propios[0]) }
                      : { estado: "falta", detalle: "Agrega un número por la API de Meta o con QR.", href: RUTAS_WHATSAPP.nuevo },
            "configurar los números",
        ),
        paso(
            { id: "plantillas", titulo: "Plantillas aprobadas" },
            d.plantillasAprobadas,
            (n) =>
                n > 0
                    ? { estado: "listo", detalle: n === 1 ? "1 aprobada por Meta" : `${n} aprobadas por Meta`, href: RUTAS_WHATSAPP.plantillas }
                    : { estado: "falta", detalle: "Sin plantillas aprobadas no se puede escribir primero al cliente.", href: RUTAS_WHATSAPP.plantillas },
            "ver las plantillas",
        ),
        conEnlace(comoRecomendado(paso(
            { id: "horario", titulo: "Horario de atención" },
            d.horarios,
            (hs) => {
                const activos = hs.filter((h) => h.activo).length;
                return activos > 0
                    ? { estado: "listo", detalle: activos === 1 ? "1 horario" : `${activos} horarios`, href: RUTAS_WHATSAPP.horarios }
                    : { estado: "recomendado", detalle: "Sin horario el número atiende siempre. Recomendado: uno con las horas de atención.", href: RUTAS_WHATSAPP.horarios };
            },
            "ver la bandeja",
        ))),
        conEnlace(paso(
            { id: "cola", titulo: "Cola de la bandeja" },
            d.colas,
            (cs) => {
                const activas = cs.filter((c) => c.activa).length;
                return activas > 0
                    ? { estado: "listo", detalle: activas === 1 ? "1 cola" : `${activas} colas`, href: RUTAS_WHATSAPP.colas }
                    : { estado: "falta", detalle: "Crea una cola para repartir las conversaciones.", href: RUTAS_WHATSAPP.colas };
            },
            "ver la bandeja",
        )),
        conEnlace(paso(
            { id: "configurar", titulo: "Número configurado" },
            d.numeros,
            () => {
                const listo = propios.find((n) => n.colaId !== null && (n.usos ?? []).length > 0);
                const primero = propios[0];
                if (listo) return { estado: "listo", detalle: `${listo.nombre}: uso y cola elegidos`, href: RUTAS_WHATSAPP.numero(listo.id) };
                if (primero) return { estado: "falta", detalle: `${primero.nombre}: falta elegir su uso y su cola.`, href: RUTAS_WHATSAPP.numero(primero.id) };
                return { estado: "falta", detalle: "Después de agregar el número." };
            },
            "configurar los números",
        )),
    ];
}
