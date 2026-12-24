"use client";

import { useMemo } from "react";
import { mismaEmpresa } from "./campo/ajustes";
import { CABECERA_EMPRESA, empresaGuardada } from "./empresa";
import { useSesion } from "./sesion";

export type EmpresaPantalla = {
    /**
     * ¿Lo que se ve sigue siendo de la empresa elegida? Al cambiarla, `X-Iris-Empresa` ya lleva la nueva
     * pero la pantalla vieja sigue hasta que responde `GET /yo`: lo que escriba en ese rato iría a la otra.
     */
    vigente: () => boolean;
    /** `X-Iris-Empresa` fija con la empresa de la pantalla, para lo que escribe. */
    cabeceras: Record<string, string>;
};

/** La empresa de la pantalla (la de `GET /yo` con que se pintó), no la guardada en el navegador. */
export function useEmpresaPantalla(): EmpresaPantalla {
    const id = useSesion().yo.empresaActiva?.id ?? null;
    return useMemo(() => {
        const cabeceras: Record<string, string> = {};
        if (id !== null) cabeceras[CABECERA_EMPRESA] = String(id);
        return { vigente: () => mismaEmpresa(id, id, empresaGuardada()), cabeceras };
    }, [id]);
}
