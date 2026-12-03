import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../utilidades";

export type TonoIndicadorPanel = "neutro" | "marca" | "exito" | "atencion" | "peligro" | "info";

const FICHA: Record<TonoIndicadorPanel, string> = {
    neutro: "bg-relleno text-muted-foreground",
    marca: "bg-primario-suave text-primario-texto",
    exito: "bg-exito-fondo text-exito-insignia",
    atencion: "bg-atencion-fondo text-atencion-insignia",
    peligro: "bg-peligro-fondo text-peligro-insignia",
    info: "bg-info-fondo text-info-insignia",
};

export type PropsPanelIndicador = {
    /** Qué se mide («Saldo», «Clientes conectados»). */
    etiqueta: string;
    /** La cifra o el dato («Q 400.00», «412»). Solo con datos leídos: si no, no se muestra. */
    valor: ReactNode;
    /** Una línea debajo («2 facturas vencidas», «de 438»). */
    detalle?: ReactNode;
    icono?: LucideIcon;
    /** Color de la ficha del ícono (el dato no cambia de color: lo dice el texto). */
    tono?: TonoIndicadorPanel;
    className?: string;
};

/**
 * Indicador dentro de una tarjeta (Argos, tableros NuevoClienteFicha `.stat` y NuevoClientes): un
 * panel gris **sin borde** (un solo nivel de tarjeta) con el ícono en su ficha de color, la
 * etiqueta, la cifra (tabular) y una línea de detalle. Sirve desde un componente de servidor.
 */
export function PanelIndicador({ etiqueta, valor, detalle, icono: Icono, tono = "neutro", className }: PropsPanelIndicador) {
    return (
        <div data-slot="panel-indicador" data-tono={tono} className={cn("flex min-w-0 items-center gap-2.5 rounded-[14px] bg-indicador py-2 pr-3 pl-2", !Icono && "pl-3", className)}>
            {Icono ? (
                <span aria-hidden className={cn("grid size-[2.125rem] flex-none place-content-center rounded-[10px]", FICHA[tono])}>
                    <Icono className="size-4" />
                </span>
            ) : null}
            <dl className="grid min-w-0">
                <dt className="truncate text-[0.6875rem] text-[var(--iris-texto-apagado)]">{etiqueta}</dt>
                <dd className="truncate text-base leading-tight font-semibold tabular-nums">{valor}</dd>
                {detalle ? <dd className="truncate text-[0.6875rem] text-[var(--iris-texto-apagado)]">{detalle}</dd> : null}
            </dl>
        </div>
    );
}
