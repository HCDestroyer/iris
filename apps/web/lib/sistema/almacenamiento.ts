import type { Schema } from "@iris/contratos";
import { api, resolver } from "@/lib/api/cliente";

export type Almacenamiento = Schema<"Almacenamiento">;
export type CalculoAlmacenamiento = Schema<"CalculoAlmacenamiento">;
export type ResultadoAlmacenamiento = Schema<"ResultadoAlmacenamiento">;

export async function leerAlmacenamiento(signal?: AbortSignal): Promise<Almacenamiento> {
    return resolver(api().GET("/api/v1/sistema/almacenamiento", { signal }));
}

export async function recalcularAlmacenamiento(clave: string): Promise<Almacenamiento> {
    return resolver(api().POST("/api/v1/sistema/almacenamiento/recalcular", { params: { header: { "Idempotency-Key": clave } } }));
}

/** Qué parte quedó sin medir (`faltaron`), dicho para una persona. */
export const PARTES: Record<string, string> = {
    volumenes: "los discos",
    base: "la base de datos",
    redis: "Redis",
    adjuntos: "los adjuntos",
    almacen: "el recorrido del almacén de adjuntos",
};

export function textoFaltaron(faltaron: readonly string[]): string {
    const partes = faltaron.map((f) => PARTES[f] ?? f);
    if (partes.length <= 1) return partes.join("");
    return `${partes.slice(0, -1).join(", ")} y ${partes.at(-1) ?? ""}`;
}

/** Nombre de la entidad de un adjunto («orden» → «Órdenes»). */
const ENTIDADES: Record<string, string> = {
    orden: "Órdenes",
    ticket: "Tickets",
    conversacion: "Chat del equipo",
    traslado: "Traslados",
    prospecto: "Prospectos",
    contrato: "Contratos",
};
const TIPOS: Record<string, string> = { foto: "fotos", firma: "firmas", documento: "documentos" };

export function nombreCategoria(entidad: string, tipo: string): string {
    const e = ENTIDADES[entidad] ?? entidad.charAt(0).toUpperCase() + entidad.slice(1).replaceAll("_", " ");
    return `${e}: ${TIPOS[tipo] ?? tipo}`;
}

export const NOMBRE_ALMACEN: Record<string, string> = { local: "carpeta del servidor", s3: "MinIO (S3)", desconocido: "sin configurar" };
