import type { Schema } from "@iris/contratos";
import { z } from "zod";
import { api, resolver } from "@/lib/api/cliente";
import type { Permiso } from "@/lib/menu";

/*
 * Ajustes de seguridad del acceso (`GET /seguridad/ajustes`, `POST /seguridad/ajustes/editar`;
 * identidad/ajustes_seguridad.go): exigir la verificación en dos pasos (MFA) a los administradores
 * que entran con contraseña. Es de toda la instalación (sin empresa).
 */

export type AjustesSeguridad = Schema<"AjustesSeguridad">;
export type EntradaAjustesSeguridad = Schema<"EntradaEditarAjustesSeguridad">;

export const PERMISO_VER_SEGURIDAD = "seguridad.ver" satisfies Permiso;
export const PERMISO_CONFIGURAR_SEGURIDAD = "seguridad.configurar" satisfies Permiso;

export function leerAjustesSeguridad(signal?: AbortSignal) {
    return resolver(api().GET("/api/v1/seguridad/ajustes", { signal }));
}

export function guardarAjustesSeguridad(entrada: EntradaAjustesSeguridad, clave: string) {
    return resolver(api().POST("/api/v1/seguridad/ajustes/editar", { params: { header: { "Idempotency-Key": clave } }, body: entrada }));
}

/** Espejo de `EntradaEditarAjustesSeguridad` (la versión va aparte, desde lo leído). */
export const esquemaAjustesSeguridad = z.object({ mfaObligatorioAdmins: z.boolean() });
export type ValoresSeguridad = z.infer<typeof esquemaAjustesSeguridad>;

export function valoresSeguridad(a: AjustesSeguridad): ValoresSeguridad {
    return { mfaObligatorioAdmins: a.mfaObligatorioAdmins };
}

export function entradaSeguridad(a: Pick<AjustesSeguridad, "version">, v: ValoresSeguridad): EntradaAjustesSeguridad {
    return { version: a.version, mfaObligatorioAdmins: v.mfaObligatorioAdmins };
}

/** «3 administradores no tienen …» / «Todos los administradores tienen …». */
export function textoAdminsSinMfa(n: number): string {
    if (n === 0) return "Todos los administradores tienen la verificación en dos pasos.";
    return n === 1 ? "1 administrador todavía no tiene la verificación en dos pasos." : `${n} administradores todavía no tienen la verificación en dos pasos.`;
}

/** El aviso tras guardar. */
export function textoAvisoSeguridad(a: Pick<AjustesSeguridad, "mfaObligatorioAdmins">): string {
    return a.mfaObligatorioAdmins ? "Ahora se exige la verificación en dos pasos a los administradores" : "Ya no se exige la verificación en dos pasos a los administradores";
}
