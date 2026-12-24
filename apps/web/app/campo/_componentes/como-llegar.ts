"use client";

import type { OrdenVista } from "@iris/sync";
import { saleEnMapa, urlDeVista, type Vista } from "@iris/sync/campo";
import type { AnchorHTMLAttributes, MouseEvent } from "react";
import { comoLlegarA } from "@/lib/campo/gps";
import { useCampo } from "./contexto";

/**
 * El enlace de «Cómo llegar» en «Hoy» y en la orden: abre el mapa de Iris con esa parada, y de ahí se
 * sale a Google Maps (decisión del PM). Si la orden no sale en el mapa, directo a Google Maps con la
 * dirección. `null` = no hay a dónde.
 */
export function useComoLlegar(orden: OrdenVista): AnchorHTMLAttributes<HTMLAnchorElement> | null {
    const { navegar } = useCampo();
    if (saleEnMapa(orden)) {
        const vista: Vista = { tipo: "mapa", parada: orden.id };
        return {
            href: urlDeVista(vista),
            onClick: (e: MouseEvent) => {
                e.preventDefault();
                navegar(vista);
            },
        };
    }
    const href = comoLlegarA(orden);
    return href ? { href, target: "_blank", rel: "noopener noreferrer" } : null;
}
