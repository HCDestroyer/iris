import type { PestanaSegmentada } from "@iris/ui";
import { Phone, Plug, Share2, SlidersHorizontal } from "lucide-react";
import type { Canal } from "./tipos";

/*
 * Ficha del número de WhatsApp (fase 3 del rediseño, informe §B.1): las pestañas que reemplazan los
 * botones de cada fila de la lista. Cada pestaña es una pantalla de siempre, con su URL.
 */

export type IdPestanaNumero = "conexion" | "uso" | "llamadas" | "compartir";

/** Qué pestaña es cada ruta del número (las demás, como «Conectar» tras el alta o el préstamo, van sin la ficha). */
export const PESTANA_DE_RUTA: Readonly<Record<string, IdPestanaNumero>> = {
    credenciales: "conexion",
    conectado: "conexion",
    configurar: "uso",
    llamadas: "llamadas",
    compartir: "compartir",
};

/** `compartir`: `canales.prestar`, solo administración (§15.3): un supervisor no ve la pestaña. */
export type PermisosFicha = { credenciales: boolean; configurar: boolean; llamadas: boolean; compartir: boolean };

/** Las pestañas que esta persona puede abrir para este número. */
export function pestanasNumero(c: Pick<Canal, "id" | "tipoConexion" | "activo" | "prestadoPor">, permisos: PermisosFicha): PestanaSegmentada<IdPestanaNumero>[] {
    const base = `/administracion/numeros/${c.id}`;
    const qr = c.tipoConexion === "qr";
    const lista: (PestanaSegmentada<IdPestanaNumero> | null)[] = [
        permisos.credenciales ? { id: "conexion", etiqueta: "Conexión", icono: Plug, href: `${base}/${qr ? "conectado" : "credenciales"}` } : null,
        permisos.configurar && c.activo ? { id: "uso", etiqueta: "Uso y horario", icono: SlidersHorizontal, href: `${base}/configurar` } : null,
        permisos.llamadas && c.activo && !qr ? { id: "llamadas", etiqueta: "Llamadas", icono: Phone, href: `${base}/llamadas` } : null,
        permisos.compartir && c.activo ? { id: "compartir", etiqueta: "Compartir", icono: Share2, href: `${base}/compartir` } : null,
    ];
    return lista.filter((p): p is PestanaSegmentada<IdPestanaNumero> => p !== null);
}
