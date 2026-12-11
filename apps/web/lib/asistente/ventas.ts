import type { Schema } from "@iris/contratos";
import type { AjustesAsistente } from "./tipos";

/*
 * El asistente vende (.claude/integration/asistente-ventas.md): con «Vender» encendido registra al
 * interesado como prospecto, revisa la cobertura con la ubicación que comparte por WhatsApp, le da los
 * planes de lista y lo pasa a ventas. El bloque `ventas` de los ajustes son sus topes (se cambian en
 * Límites); el servidor lo guarda **completo**. Si el GET no lo trae (un servidor anterior), el panel
 * no lo muestra ni lo inventa. Tipos de `packages/contratos`.
 */

export type Ventas = Schema<"VentasAsistente">;

/** ¿El servidor manda los topes de vender? Uno anterior no: ni se muestran ni se guardan. */
export const conVentas = (a: Pick<AjustesAsistente, "ventas">): a is Pick<AjustesAsistente, "ventas"> & { ventas: Ventas } => a.ventas !== undefined && a.ventas !== null;

const veces = (n: number) => (n === 1 ? "1 vez" : `${n} veces`);

/** El resumen llano de «Cómo vende», línea por línea, para la pantalla simple. */
export function resumenVentas(v: Ventas): string[] {
    return [
        "Registra al interesado, revisa la cobertura con la ubicación que comparte y le da los planes de lista. No cotiza ni promete plazos: ventas cierra.",
        `Registra hasta ${v.prospectosPorDiaEmpresa} ${v.prospectosPorDiaEmpresa === 1 ? "interesado" : "interesados"} al día y revisa la cobertura hasta ${veces(v.coberturasPorDia)} por conversación.`,
    ];
}
