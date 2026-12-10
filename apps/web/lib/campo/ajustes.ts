import type { Schema } from "@iris/contratos";
import { z } from "zod";
import { api, resolver } from "../api/cliente";
import type { Permiso } from "../menu";

/*
 * Ajustes de la app de campo de la empresa activa (Administración → App de campo):
 * `GET /campo/ajustes` y `POST /campo/ajustes` (campo/libres.go). Tipos de `packages/contratos`;
 * el esquema del formulario es espejo de `EntradaFijarAjustes`.
 */

export type AjustesCampo = Schema<"AjustesCampo">;
export type EntradaAjustesCampo = Schema<"EntradaFijarAjustes">;
export type ModoActivacion = AjustesCampo["activacionModo"];

/** El permiso que protege ver y fijar los ajustes (sin límite de zona para guardarlos). */
export const PERMISO_AJUSTES_CAMPO = "campo.configurar" satisfies Permiso;

export const MODOS_ACTIVACION = ["al_cerrar", "exigir_lista", "pendiente_agente"] as const satisfies readonly ModoActivacion[];

/** Texto de cada modo: lo usan el formulario y el aviso tras guardar. */
export const TEXTO_MODO: Readonly<Record<ModoActivacion, { etiqueta: string; detalle: string }>> = {
    al_cerrar: { etiqueta: "Al cerrar la orden", detalle: "Se pide la activación cuando el técnico cierra. De fábrica." },
    exigir_lista: { etiqueta: "Exigir la activación lista", detalle: "No se cierra hasta que el servicio quede activo (un supervisor puede cerrar con motivo)." },
    pendiente_agente: { etiqueta: "Dejarla a un agente", detalle: "Se cierra y la activación queda pendiente para alguien de la oficina." },
};

export const esquemaAjustesCampo = z.object({
    tecnicosTomanLibres: z.boolean(),
    activacionModo: z.enum(MODOS_ACTIVACION),
    cierreExigeBienvenida: z.boolean(),
    cierreExigeClaves: z.boolean(),
});

export type FormularioAjustesCampo = z.infer<typeof esquemaAjustesCampo>;

/** Valores del formulario a partir de lo leído. */
export function valoresDe(a: AjustesCampo): FormularioAjustesCampo {
    return { tecnicosTomanLibres: a.tecnicosTomanLibres, activacionModo: a.activacionModo, cierreExigeBienvenida: a.cierreExigeBienvenida, cierreExigeClaves: a.cierreExigeClaves };
}

/** Cuerpo de `POST /campo/ajustes`: todos los campos y la versión leída (0 si eran los de fábrica). */
export function entradaDe(version: number, d: FormularioAjustesCampo): EntradaAjustesCampo {
    return { version, ...d };
}

/** Aviso tras guardar: solo lo que quedó encendido y el modo de activación. */
export function textoAvisoAjustesCampo(a: Pick<AjustesCampo, "tecnicosTomanLibres" | "activacionModo" | "cierreExigeBienvenida" | "cierreExigeClaves">): string {
    const partes = [`Activación: ${TEXTO_MODO[a.activacionModo].etiqueta.toLowerCase()}`];
    if (a.activacionModo === "exigir_lista" && a.cierreExigeBienvenida) partes.push("exige la bienvenida");
    partes.push(a.cierreExigeClaves ? "exige las claves al cerrar" : "las claves se pueden saltar");
    partes.push(a.tecnicosTomanLibres ? "los técnicos toman órdenes libres" : "sin órdenes libres");
    return `Ajustes de campo guardados. ${partes.join("; ")}.`;
}

export const leerAjustesCampo = (signal?: AbortSignal) => resolver(api().GET("/api/v1/campo/ajustes", { signal }));
export const guardarAjustesCampo = (cuerpo: EntradaAjustesCampo, clave: string) =>
    resolver(api().POST("/api/v1/campo/ajustes", { params: { header: { "Idempotency-Key": clave } }, body: cuerpo }));
