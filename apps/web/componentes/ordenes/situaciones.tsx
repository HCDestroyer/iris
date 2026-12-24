"use client";

import { InsigniaEstado } from "@iris/ui";
import Link from "next/link";
import { api, resolver } from "@/lib/api/cliente";
import { useLectura, type Lectura } from "@/lib/lectura";
import type { Orden } from "@/lib/ordenes/presentacion";
import { ORDEN_SITUACIONES, SITUACIONES, textoContadorSituacion, type Situacion } from "@/lib/ordenes/programar";

/** Órdenes que se leen de cada situación (con más, el contador dice «N o más»). */
export const LIMITE_SITUACION = 100;

export type GrupoSituacion = { ordenes: Orden[]; cortada: boolean };
export type Situaciones = Record<Situacion, GrupoSituacion>;

/** Filtros de agenda que acotan las listas (zona y cuadrilla de la orden). */
export type FiltrosSituacion = { cuadrillaId?: number | null; zonaId?: number | null };

/**
 * Lo que le falta hacer a las órdenes pendientes, con el mismo criterio en Inicio, el Mapa y la
 * Agenda: `GET /ordenes?situacion=sin_tecnico` y `?situacion=asignada_sin_fecha` (README de campo).
 * `null` sin `ordenes.ver`. Si una de las dos falla, falla la lectura: nunca se muestra un contador
 * sobre datos que no se pudieron leer.
 */
export function useSituaciones(activo: boolean, filtros: FiltrosSituacion = {}): Lectura<Situaciones | null> {
    const { cuadrillaId = null, zonaId = null } = filtros;
    return useLectura<Situaciones | null>(async (signal) => {
        if (!activo) return null;
        const leer = async (situacion: Situacion): Promise<GrupoSituacion> => {
            const p = await resolver(
                api().GET("/api/v1/ordenes", {
                    params: {
                        query: {
                            situacion,
                            limit: LIMITE_SITUACION,
                            ...(cuadrillaId !== null ? { cuadrillaId } : {}),
                            ...(zonaId !== null ? { zonaId } : {}),
                        },
                    },
                    signal,
                }),
            );
            return { ordenes: p.data ?? [], cortada: p.nextCursor !== null };
        };
        const [sinTecnico, sinFecha] = await Promise.all([leer("sin_tecnico"), leer("asignada_sin_fecha")]);
        return { sin_tecnico: sinTecnico, asignada_sin_fecha: sinFecha };
    });
}

/** Las pendientes de las dos situaciones, las «Sin técnico» primero. */
export function pendientesDe(s: Situaciones): Orden[] {
    return [...s.sin_tecnico.ordenes, ...s.asignada_sin_fecha.ordenes];
}

/**
 * Los dos contadores, con sus nombres de siempre («3 sin técnico», «2 asignadas sin fecha»), cada
 * uno con ícono, texto y color; con `href`, cada uno lleva a esa lista de órdenes.
 */
export function ContadoresSituacion({ situaciones, enlazar = false, className }: { situaciones: Situaciones; enlazar?: boolean; className?: string }) {
    return (
        <div className={className ?? "flex flex-wrap items-center gap-2"} data-testid="contadores-situacion">
            {ORDEN_SITUACIONES.map((s) => {
                const p = SITUACIONES[s];
                const g = situaciones[s];
                const insignia = (
                    <InsigniaEstado
                        tono={g.ordenes.length > 0 ? p.tono : "neutral"}
                        icono={p.icono}
                        texto={textoContadorSituacion(s, g.ordenes.length, g.cortada)}
                        data-contador-situacion={s}
                        data-cuantas={g.ordenes.length}
                    />
                );
                return enlazar ? (
                    <Link key={s} href={`/ordenes?situacion=${s}`} className="rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
                        {insignia}
                    </Link>
                ) : (
                    <span key={s}>{insignia}</span>
                );
            })}
        </div>
    );
}
