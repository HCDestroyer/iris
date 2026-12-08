"use client";

import { cn, Esqueleto, Medidor } from "@iris/ui";
import { Cpu, HardDrive, MemoryStick, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { Bloque, claseEnlaceBloque } from "@/componentes/bloque";
import { ErrorLectura } from "@/componentes/error-lectura";
import { FilaComponente, InsigniaSalud } from "@/componentes/sistema/salud";
import { useAhora } from "@/componentes/tickets/insignias";
import { gruposAparte, problemasAparte, recursosServidor, tonoBarra, type ClaveRecurso, type Recurso } from "@/lib/inicio/servidor";
import { PERMISO_VER_SALUD, RUTA_SALUD, useSaludSistema, useVeSistema, type EstadoComponente, type Salud } from "@/lib/sistema/salud";

const ICONO: Record<ClaveRecurso, LucideIcon> = { cpu: Cpu, memoria: MemoryStick, disco: HardDrive };
const GENERAL: Record<Salud["estado"], EstadoComponente> = { ok: "ok", degradado: "degradado", caido: "caido" };
const TEXTO_GENERAL: Record<Salud["estado"], string> = { ok: "Todo bien", degradado: "Con problemas", caido: "Caído" };

/**
 * «Servidor» en Inicio: siempre a la vista, con CPU, memoria y disco (barra y porcentaje; ámbar y
 * rojo con los umbrales del servidor), el estado de cada grupo y, aparte, lo que no está bien.
 * Solo con `sistema.ver_salud` y operando en todas las empresas. Si la lectura falla lo dice con
 * «Reintentar»: nunca un número ni un estado inventados.
 */
export function ServidorInicio() {
    const permitido = useVeSistema(PERMISO_VER_SALUD);
    if (!permitido) return null;
    return <Contenido />;
}

function Contenido() {
    const ahora = useAhora(30_000);
    const { salud, fallo, leer } = useSaludSistema(true);
    const accion = (
        <Link href={RUTA_SALUD} className={claseEnlaceBloque}>
            Ver salud
        </Link>
    );
    if (fallo) {
        return (
            <Bloque titulo="Servidor" accion={accion} cuerpo="p-4" data-testid="tarjeta-servidor">
                <ErrorLectura error={fallo} reintentar={leer} que="el estado del servidor" />
            </Bloque>
        );
    }
    if (!salud) {
        return (
            <Bloque titulo="Servidor" accion={accion} cuerpo="grid gap-4 p-4" data-testid="tarjeta-servidor">
                <Esqueleto className="h-32" />
            </Bloque>
        );
    }
    const recursos = recursosServidor(salud);
    const aparte = problemasAparte(salud);
    return (
        <Bloque titulo="Servidor" accion={accion} cuerpo="grid gap-4 p-4" data-testid="tarjeta-servidor" data-estado={salud.estado}>
            <div className="flex flex-wrap items-center justify-between gap-2">
                <InsigniaSalud estado={GENERAL[salud.estado]} texto={TEXTO_GENERAL[salud.estado]} />
                <ul aria-label="Estado por grupo" className="flex flex-wrap gap-1.5">
                    {gruposAparte(salud).map((g) => (
                        <li key={g.clave} data-grupo={g.clave} data-estado={g.estado}>
                            <InsigniaSalud estado={g.estado} texto={`${g.nombre}`} />
                        </li>
                    ))}
                </ul>
            </div>
            {recursos.length > 0 ? (
                <ul aria-label="Recursos del servidor" className="grid gap-3.5">
                    {recursos.map((r) => (
                        <FilaRecurso key={r.clave} recurso={r} />
                    ))}
                </ul>
            ) : (
                <p className="text-sm text-muted-foreground">El servidor no informó CPU, memoria ni disco.</p>
            )}
            {aparte.length > 0 ? (
                <ul className="-mx-4 -mb-4 divide-y divide-border border-t border-border" aria-label="Lo que no está bien en el servidor">
                    {aparte.slice(0, 3).map((c) => (
                        <FilaComponente key={c.clave} componente={c} ahora={ahora} />
                    ))}
                </ul>
            ) : null}
        </Bloque>
    );
}

function FilaRecurso({ recurso: r }: { recurso: Recurso }) {
    const Icono = ICONO[r.clave];
    const pc = r.porcentaje === null ? null : Math.round(r.porcentaje * 10) / 10;
    return (
        <li data-recurso={r.clave} data-estado={r.estado} className="grid gap-1.5">
            <div className="flex items-center justify-between gap-2">
                <span className="inline-flex min-w-0 items-center gap-2 text-[0.8125rem] font-semibold">
                    <Icono aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                    <span className="truncate">{r.nombre}</span>
                </span>
                <span className="inline-flex items-center gap-2">
                    {r.estado === "degradado" || r.estado === "caido" ? <InsigniaSalud estado={r.estado} /> : null}
                    <span className={cn("text-[0.9375rem] font-semibold tabular-nums", pc === null && "text-muted-foreground")}>
                        {pc === null ? "Sin datos" : `${String(pc).replace(".", ",")} %`}
                    </span>
                </span>
            </div>
            {pc !== null ? <Medidor parte={pc / 100} etiqueta={`${r.nombre}: uso`} texto={`${pc} %`} tono={tonoBarra(r.estado)} claseRiel="h-2" /> : null}
            <span className="text-xs text-muted-foreground">{r.detalle}</span>
        </li>
    );
}
