"use client";

import { EstadoVacio, Tarjeta } from "@iris/ui";
import { Lock } from "lucide-react";
import type { ReactNode } from "react";
import type { Permiso } from "@/lib/menu";
import { useVeSistema } from "@/lib/sistema/salud";

/**
 * Puerta de Salud y Almacenamiento: con el permiso y operando en todas las empresas (como la API, que
 * responde 403 si no). Quien no pasa no llega a pedir nada.
 */
export function PuertaSistema({ permiso, children }: { permiso: Permiso; children: ReactNode }) {
    if (useVeSistema(permiso)) return children;
    return (
        <Tarjeta data-slot="sin-permiso">
            <EstadoVacio icono={Lock} titulo="No tienes permiso para ver esta sección" descripcion="Es de toda la instalación: la ve quien opera en todas las empresas." />
        </Tarjeta>
    );
}
