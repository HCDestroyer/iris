"use client";

import type { Schema } from "@iris/contratos";
import type { TonoIndicador, Tono } from "@iris/ui";
import { CircleCheck, CircleHelp, CircleX, TriangleAlert, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, resolver } from "@/lib/api/cliente";
import { useLectura } from "@/lib/lectura";
import { useSesion } from "@/lib/sesion";
import type { Permiso } from "@/lib/menu";

/*
 * Salud del sistema (`GET /api/v1/sistema/salud`, modelo de Argos salud.md v1.1.0): el botón
 * «Sistema» del encabezado, la página Administración › Salud y la tarjeta de Inicio.
 */

export type Salud = Schema<"Salud">;
export type ComponenteSalud = Schema<"ComponenteSalud">;
export type GrupoSalud = Schema<"GrupoSalud">;
export type EstadoComponente = ComponenteSalud["estado"];

export const PERMISO_VER_SALUD = "sistema.ver_salud" as const satisfies Permiso;
export const PERMISO_VER_ALMACENAMIENTO = "sistema.ver_almacenamiento" as const satisfies Permiso;
export const PERMISO_RECALCULAR_ALMACENAMIENTO = "sistema.recalcular_almacenamiento" as const satisfies Permiso;

export const RUTA_SALUD = "/administracion/salud";
export const RUTA_ALMACENAMIENTO = "/administracion/almacenamiento";

/**
 * ¿Puede ver lo de sistema con ese permiso? Como la API: además del permiso, opera en todas las
 * empresas (`empresas.todas`) o la instalación no tiene empresas. Es de toda la instalación.
 */
export function useVeSistema(permiso: Permiso): boolean {
    const { yo, puede } = useSesion();
    return puede([permiso]) && (yo.todasLasEmpresas || yo.modoEmpresa === "sin_conector");
}

/** El botón lee cada minuto, solo con la pestaña visible. */
export const INTERVALO_SALUD_MS = 60_000;

/** Cada estado: ícono + texto + color (nunca solo el color). */
export const ESTADOS: Record<EstadoComponente, { texto: string; tono: Tono; icono: LucideIcon }> = {
    ok: { texto: "Bien", tono: "success", icono: CircleCheck },
    degradado: { texto: "Con problemas", tono: "warning", icono: TriangleAlert },
    caido: { texto: "Caído", tono: "error", icono: CircleX },
    desconocido: { texto: "Sin datos", tono: "neutral", icono: CircleHelp },
};

/** Lo que dice el estado general en el globo y el nombre accesible del botón. */
const GENERAL: Record<Salud["estado"], string> = { ok: "todo bien", degradado: "con problemas", caido: "caído" };

/** «Sistema: con problemas»; si la lectura falla, lo dice (sin inventar un estado). */
export function textoSistema(estado: Salud["estado"] | null, error: boolean): string {
    if (estado) return `Sistema: ${GENERAL[estado]}`;
    return error ? "Sistema: no se pudo leer el estado" : "Sistema: leyendo el estado…";
}

/** Punto del botón: ámbar si degradado, rojo si caído; ninguno si está bien o si la lectura falla. */
export function puntoSistema(estado: Salud["estado"] | null): TonoIndicador {
    if (estado === "degradado") return "atencion";
    if (estado === "caido") return "peligro";
    return "ninguno";
}

/** Los componentes que necesitan atención (degradados o caídos), del más grave al menos. */
export function conProblemas(s: Salud): { grupo: GrupoSalud; componente: ComponenteSalud }[] {
    const salida: { grupo: GrupoSalud; componente: ComponenteSalud }[] = [];
    for (const g of s.grupos ?? []) {
        for (const c of g.componentes ?? []) {
            if (c.estado === "degradado" || c.estado === "caido") salida.push({ grupo: g, componente: c });
        }
    }
    return salida.sort((a, b) => (a.componente.estado === b.componente.estado ? 0 : a.componente.estado === "caido" ? -1 : 1));
}

/** Lee la salud (sin caché: el servidor manda `no-store`). */
export async function leerSalud(signal?: AbortSignal): Promise<Salud> {
    return resolver(api().GET("/api/v1/sistema/salud", { signal }));
}

export type LecturaSalud = {
    salud: Salud | null;
    error: boolean;
    fallo: unknown;
    /** «Revisar ahora» en curso. */
    revisando: boolean;
    /** Vuelve a leer ya (botón «Revisar ahora» y «Reintentar»). */
    leer: () => void;
};

/**
 * Lee la salud al montarse y cada minuto, solo con la pestaña visible (al volver a ella, si ya pasó
 * el minuto, lee en seguida). Si una lectura falla, `salud` queda en null: el botón no muestra un
 * estado viejo ni inventado. Sin `activo` (sin permiso) no lee nada.
 */
export function useSaludSistema(activo: boolean, intervaloMs = INTERVALO_SALUD_MS): LecturaSalud {
    const lectura = useLectura<Salud | null>((signal) => (activo ? leerSalud(signal) : Promise.resolve(null)));
    const { refrescar } = lectura;
    const ultima = useRef(0);
    const [revisando, setRevisando] = useState(false);

    // Cada relectura (no silenciosa): si falla, no queda un estado viejo a la vista.
    const releer = useCallback(() => {
        ultima.current = Date.now();
        return refrescar();
    }, [refrescar]);

    useEffect(() => {
        if (!activo) return undefined;
        ultima.current = Date.now(); // la primera lectura la hace useLectura al montarse
        const visible = () => document.visibilityState === "visible";
        const reloj = window.setInterval(() => {
            if (visible()) void releer();
        }, intervaloMs);
        const alCambiar = () => {
            if (visible() && Date.now() - ultima.current >= intervaloMs) void releer();
        };
        document.addEventListener("visibilitychange", alCambiar);
        return () => {
            window.clearInterval(reloj);
            document.removeEventListener("visibilitychange", alCambiar);
        };
    }, [activo, intervaloMs, releer]);

    const leer = useCallback(() => {
        setRevisando(true);
        void releer().finally(() => setRevisando(false));
    }, [releer]);

    const salud = lectura.estado === "listo" ? lectura.datos : null;
    const fallo = lectura.estado === "error" ? lectura.error : null;
    return { salud, error: fallo !== null, fallo, revisando, leer };
}

/** «12 ms»; vacío si no hay latencia. */
export function textoLatencia(ms: number | null): string {
    return ms === null ? "" : `${ms} ms`;
}
