import type { Schema } from "@iris/contratos";
import type { SeccionVerificacion } from "@iris/ui";
import type { EstadoLectura } from "@/lib/lectura";
import { proveedorConectado, type Categoria, type ModoAutonomo } from "./fase3";
import { textoPausado } from "./presentacion";
import type { AjustesAsistente } from "./tipos";

/*
 * «Asistente listo · N de 4» (fase 3 del rediseño, informe §B.1): IA conectada → las tres preguntas
 * guardadas → tipos de mensaje → límites y tope del mes. Sale de `GET /asistente/ajustes`,
 * `GET /asistente/categorias` y `GET /asistente/uso`; lo que no se pudo leer queda «No se pudo leer»
 * y entonces no hay total.
 */

export const BASE_ASISTENTE = "/administracion/asistente";
export type UsoAsistente = Schema<"UsoAsistente">;

const NOMBRE_MODO_AUTONOMO: Record<ModoAutonomo, string> = {
    nunca: "solo sugiere respuestas",
    sin_nadie: "atiende solo cuando no hay nadie",
    siempre_primero: "atiende siempre primero",
};

/** Dónde se completa lo que está en esta misma pantalla (las tres preguntas). */
export type AccionesSecuenciaAsistente = { irAPreguntas?: () => void };

const miles = (n: number) => n.toLocaleString("es-GT");

/** Los 4 pasos del asistente, en orden. `uso` es la lectura del uso del mes. */
export function seccionesAsistente(
    ajustes: AjustesAsistente,
    categorias: readonly Categoria[],
    uso: EstadoLectura<UsoAsistente>,
    acciones: AccionesSecuenciaAsistente = {},
): SeccionVerificacion[] {
    const conectado = proveedorConectado(ajustes);
    const guardado = ajustes.version > 0;
    const activas = categorias.filter((c) => c.activa);
    const secciones: SeccionVerificacion[] = [
        conectado
            ? { id: "ia", titulo: "IA conectada", estado: "listo", detalle: ajustes.modelo, href: `${BASE_ASISTENTE}/conexion` }
            : { id: "ia", titulo: "IA conectada", estado: "falta", detalle: "Sin un proveedor de IA el asistente no sugiere ni responde.", href: `${BASE_ASISTENTE}/conexion` },
        guardado
            ? {
                  id: "preguntas",
                  titulo: "Las tres preguntas",
                  estado: "listo",
                  // «Encendido / Apagado» ya lo dice el interruptor del título: aquí solo qué hace.
                  detalle: `${NOMBRE_MODO_AUTONOMO[ajustes.modoAutonomo ?? "nunca"].charAt(0).toUpperCase()}${NOMBRE_MODO_AUTONOMO[ajustes.modoAutonomo ?? "nunca"].slice(1)}`,
              }
            : {
                  id: "preguntas",
                  titulo: "Las tres preguntas",
                  estado: "falta",
                  detalle: conectado ? "Respóndelas y guarda." : "Después de conectar la IA.",
                  ...(conectado && acciones.irAPreguntas ? { alAbrir: acciones.irAPreguntas } : {}),
              },
        activas.length > 0
            ? {
                  id: "tipos",
                  titulo: "Tipos de mensaje",
                  estado: "listo",
                  detalle: activas.length === 1 ? "1 tipo de mensaje" : `${activas.length} tipos de mensaje`,
                  href: `${BASE_ASISTENTE}/categorias`,
              }
            : {
                  id: "tipos",
                  titulo: "Tipos de mensaje",
                  estado: "falta",
                  detalle: guardado ? "Sin tipos de mensaje activos." : "Los de fábrica se crean al guardar las tres preguntas.",
                  ...(guardado ? { href: `${BASE_ASISTENTE}/categorias` } : {}),
              },
    ];
    const titulo = "Límites y tope del mes";
    if (uso.estado === "error") secciones.push({ id: "limites", titulo, estado: "no_leido", detalle: "No se pudo leer el uso del mes." });
    else if (uso.estado === "cargando") secciones.push({ id: "limites", titulo, estado: "sin_comprobar", detalle: "Leyendo…" });
    else {
        const u = uso.datos;
        if (u.porcentaje >= 100 || u.pausado)
            secciones.push({
                id: "limites",
                titulo,
                estado: "falta",
                // El único lugar que dice que llegó al tope (no hay otro aviso en la pantalla).
                detalle: `Llegó al tope del mes (${miles(u.topeTokensMes)} tokens). ${textoPausado(u.mes)}`,
                href: `${BASE_ASISTENTE}/limites`,
            });
        else
            secciones.push({
                id: "limites",
                titulo,
                estado: "listo",
                detalle: `Va en ${u.porcentaje} % del tope de ${miles(u.topeTokensMes)} tokens`,
                href: `${BASE_ASISTENTE}/limites`,
            });
    }
    return secciones;
}
