import type { Schema } from "@iris/contratos";
import type { Tono } from "@iris/ui";
import { CircleCheck, CircleDashed, CircleX, Clock, Hand, type LucideIcon } from "lucide-react";
import { z } from "zod";

/*
 * Cambio de tipo de servicio (contrato con Argos 0.15.1 §13.4, B36): textos, estados del envío y el
 * formulario (espejo de `EntradaCrearCambioTipo` de la API). Iris no calcula montos: el precio es el
 * que dio Argos y se factura desde el siguiente periodo, sin prorrateo.
 */

export type OpcionesCambioTipo = Schema<"OpcionesCambioTipo">;
export type PlanCambioTipo = Schema<"PlanCambioTipo">;
export type CambioTipoOrden = Schema<"CambioTipoOrden">;
export type MotivoCambio = CambioTipoOrden["motivo"];
export type EstadoEnvioCambio = CambioTipoOrden["envio"]["estado"];

export const MOTIVOS_CAMBIO: Record<MotivoCambio, string> = {
    agregar_internet: "Agregar internet",
    agregar_cable: "Agregar cable (TV)",
    quitar_internet: "Quitar internet",
    quitar_cable: "Quitar cable (TV)",
    otro: "Otro motivo",
};

/** Por qué no se puede pedir el cambio (`opciones.motivo`). */
export const NO_DISPONIBLE: Record<NonNullable<OpcionesCambioTipo["motivo"]>, { titulo: string; texto: string; tono: Tono }> = {
    contrato_anterior: {
        titulo: "Argos todavía no acepta el cambio desde Iris",
        texto: "La versión de Argos conectada es anterior a la que permite cambiar el tipo de servicio desde Iris. Hazlo en Argos.",
        tono: "neutral",
    },
    sin_conector: { titulo: "Sin conexión con Argos", texto: "Conecta Argos para cambiar el tipo de un servicio desde Iris.", tono: "neutral" },
    argos_no_disponible: { titulo: "Argos no respondió", texto: "No se pudieron leer los planes de Argos. Reintenta en un momento.", tono: "warning" },
    servicio_desconocido: { titulo: "Servicio no encontrado", texto: "Iris no tiene ese servicio de ese cliente. Refresca la ficha del cliente.", tono: "warning" },
    servicio_retirado: { titulo: "Servicio retirado", texto: "El servicio está retirado en Argos: no se le puede cambiar el tipo.", tono: "neutral" },
    cambio_abierto: { titulo: "Ya hay un cambio en curso", texto: "Este servicio ya tiene una orden de cambio de tipo abierta.", tono: "info" },
};

type Presentacion = { tono: Tono; icono: LucideIcon; texto: string };

/** El envío a Argos: cada estado con ícono, texto y color. */
export const ESTADOS_ENVIO: Record<EstadoEnvioCambio, Presentacion> = {
    sin_enviar: { tono: "neutral", icono: CircleDashed, texto: "Sin enviar" },
    en_cola: { tono: "info", icono: Clock, texto: "En cola hacia Argos" },
    hecho: { tono: "success", icono: CircleCheck, texto: "Hecho en Argos" },
    rechazado: { tono: "error", icono: CircleX, texto: "Argos lo rechazó" },
    resuelto_manual: { tono: "neutral", icono: Hand, texto: "Resuelto a mano" },
};

/** Lo que significa cada rechazo conocido de Argos (§13.4), sin repetir el código. */
export const RECHAZOS_CAMBIO: Record<string, string> = {
    router_requerido: "El plan nuevo agrega internet o IPTV y Argos necesita el router.",
    servicio_no_activo: "El servicio no está activo en Argos (por ejemplo, suspendido).",
    plan_no_permitido: "El plan está inactivo, es de otro modo o no está asignado a ese router.",
    conflicto_version: "El servicio cambió en Argos mientras se enviaba: «Reintentar» lee la versión nueva y lo manda otra vez.",
    servicio_no_pendiente: "El servicio ya no está pendiente de instalación.",
};

/** «Q275.00 al mes»; "" sin precio (nunca «Q0»). */
export function precioCambio(precio: string | null | undefined, moneda: string | null | undefined): string {
    const p = precio?.trim();
    if (!p) return "";
    return `${!moneda || moneda === "GTQ" ? "Q" : `${moneda} `}${p} al mes`;
}

export const esquemaCambioTipo = z
    .object({
        planId: z.string().regex(/^\d{1,15}$/, "Elige el plan nuevo"),
        motivo: z.enum(["", "agregar_internet", "agregar_cable", "quitar_internet", "quitar_cable", "otro"]),
        motivoTexto: z.string().trim().max(500, "Admite hasta 500 caracteres"),
        routerId: z.string().regex(/^(\d{1,15})?$/, "Elige un router de la lista"),
        descripcion: z.string().trim().max(2000, "Admite hasta 2,000 caracteres"),
    })
    .superRefine((d, ctx) => {
        if (d.motivo === "otro" && d.motivoTexto.length < 3) {
            ctx.addIssue({ code: "custom", path: ["motivoTexto"], message: "Escribe el motivo (3 caracteres o más)" });
        }
    });

export type DatosCambioTipo = z.infer<typeof esquemaCambioTipo>;

/** El cuerpo de `POST /ordenes/cambio-tipo`. */
export function entradaCambioTipo(d: DatosCambioTipo, clienteId: number, servicioId: number): Schema<"EntradaCrearCambioTipo"> {
    return {
        clienteId,
        servicioId,
        planId: Number(d.planId),
        ...(d.motivo ? { motivo: d.motivo } : {}),
        // El texto va siempre que se escribió: también con el motivo sugerido cuando ese es «otro».
        ...(d.motivoTexto ? { motivoTexto: d.motivoTexto } : {}),
        ...(d.routerId ? { routerId: Number(d.routerId) } : {}),
        ...(d.descripcion ? { descripcion: d.descripcion } : {}),
    };
}
