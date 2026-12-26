import { pideReautenticacion } from "@/lib/api/reautenticacion";
import type { EmpresaDestino } from "./tipos";

/*
 * «Pasar a otra empresa» en la bandeja (contrato §15.3): qué ofrece el menú según lo que respondió
 * `GET /conversaciones/{id}/empresas-destino` (`canales.prestar`, solo administración).
 */

/** Lo que se leyó: la lista, o el error de la lectura. */
export type LecturaEmpresasDestino = { lista: EmpresaDestino[] } | { error: unknown };

export type OpcionPasarEmpresa =
    | { accion: "pasar"; titulo: string; detalle: string; empresas: EmpresaDestino[] }
    /** Sesión desde Argos: la lectura pide la contraseña. La opción la pide y vuelve a leer. */
    | { accion: "confirmar"; titulo: string; detalle: string };

/**
 * La opción del menú, o null si no se ofrece: sin empresas, o si la lectura falló por otra causa
 * (nunca se ofrece una empresa que no se pudo comprobar). Con `reautenticacion_requerida` no se
 * oculta: se explica y se ofrece confirmar la contraseña.
 */
export function opcionPasarEmpresa(lectura: LecturaEmpresasDestino | null): OpcionPasarEmpresa | null {
    if (lectura === null) return null;
    if ("error" in lectura) {
        return pideReautenticacion(lectura.error)
            ? { accion: "confirmar", titulo: "Pasar a otra empresa", detalle: "Entraste desde Argos: confirma tu contraseña para ver a qué empresas se puede pasar." }
            : null;
    }
    if (lectura.lista.length === 0) return null;
    return { accion: "pasar", titulo: "Pasar a otra empresa", detalle: `A ${lectura.lista.map((e) => e.nombre).join(" o ")}, con los mensajes del cliente.`, empresas: lectura.lista };
}
