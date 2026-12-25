"use client";

import { useEffect } from "react";
import { instalarRastroHistorial } from "@/lib/historial";

/**
 * Marca las entradas del historial que abre Iris (`lib/historial.ts`), para que «Volver» sepa si
 * detrás hay una pantalla suya (`hayPantallaDetras`). Va una vez en el layout raíz; no se desinstala
 * (el router de Next envuelve después las mismas funciones).
 */
export function RastroHistorial() {
    useEffect(() => {
        instalarRastroHistorial();
    }, []);
    return null;
}
