import type { Schema } from "@iris/contratos";

/*
 * Espejo de apps/api/internal/integracion/argos/formato (Go): mismo resultado para los mismos casos
 * (testdata/telefonos.json, que prueban los dos lados). Los datos de Argos ya llegan normalizados
 * desde la API (`telefonos`, `nitCuiMostrar`); esto es para lo que se captura en Iris (contacto de
 * un ticket u orden, prospectos) y así todo se muestra igual.
 */

export type Telefono = Schema<"Telefono">;
export type TipoTelefono = Telefono["tipo"];

// Partir y normalizar números vive en `@iris/sync/campo` (lo usa también la app de Android).
export { normalizarTelefono, principal, telefonos } from "@iris/sync/campo";

function recortar(s: string): string {
    return s.replace(/^[ \t]+|[ \t]+$/g, "");
}

/** Documento fiscal para mostrar: NIT 1234567-8, CUI 1234 56789 0101, CF; lo demás tal cual. */
export function documento(tipo: string, numero: string | null | undefined): string {
    // Solo a–z, como en Go (toUpperCase convierte «ß» en «SS»; strings.ToUpper no).
    const n = recortar(numero ?? "").replace(/[a-z]/g, (c) => c.toUpperCase());
    if (n === "") return "";
    if (tipo === "cf" || n === "CF") return "CF";
    if (tipo === "cui" && /^\d{13}$/.test(n)) return `${n.slice(0, 4)} ${n.slice(4, 9)} ${n.slice(9)}`;
    if (tipo === "nit" && /^\d{1,12}[\dK]$/.test(n)) return `${n.slice(0, -1)}-${n.slice(-1)}`;
    return n;
}

/** Enlace `tel:` para un número (E.164 si se pudo interpretar; si no, los dígitos que tenga). */
export function enlaceTel(t: Pick<Telefono, "e164" | "original">): string | null {
    if (t.e164) return `tel:${t.e164}`;
    const crudo = t.original.replace(/[^\d+]/g, "");
    return crudo.length >= 3 ? `tel:${crudo}` : null;
}
