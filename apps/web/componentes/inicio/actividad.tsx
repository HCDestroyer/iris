"use client";

import { Boton, Esqueleto, InsigniaEstado } from "@iris/ui";
import { Activity, CircleAlert } from "lucide-react";
import Link from "next/link";
import { Bloque } from "@/componentes/bloque";
import { ErrorLectura } from "@/componentes/error-lectura";
import { useAhora } from "@/componentes/tickets/insignias";
import { api, resolver } from "@/lib/api/cliente";
import { haceCuanto } from "@/lib/fechas";
import { filaDeActividad, type FilaActividad } from "@/lib/inicio/actividad";
import { useLectura } from "@/lib/lectura";
import { useSesion } from "@/lib/sesion";

const FILAS = 8;

/**
 * «Actividad reciente» en Inicio: qué se hizo en la empresa activa, quién y cuándo, del más reciente
 * al más antiguo. Solo con `actividad.ver`. Son cambios y errores (las lecturas no se auditan) y no
 * lleva los datos de cada acción. Si la lectura falla lo dice con «Reintentar»: nunca una lista vacía
 * en su lugar.
 */
export function ActividadInicio() {
    const { puede } = useSesion();
    if (!puede(["actividad.ver"])) return null;
    return <Contenido />;
}

function Contenido() {
    const ahora = useAhora(60_000);
    const lectura = useLectura<FilaActividad[]>(async (signal) => {
        const p = await resolver(api().GET("/api/v1/actividad", { params: { query: { limit: FILAS } }, signal }));
        return (p.data ?? []).map(filaDeActividad);
    });
    const accion = (
        <Boton variante="fantasma" tamano="sm" onClick={() => void lectura.refrescar()}>
            Actualizar
        </Boton>
    );
    return (
        <Bloque titulo="Actividad reciente" accion={lectura.estado === "listo" ? accion : null} cuerpo="p-0" data-testid="tarjeta-actividad">
            {lectura.estado === "cargando" ? (
                <div className="grid gap-2 p-4">
                    <Esqueleto className="h-10" />
                    <Esqueleto className="h-10" />
                    <Esqueleto className="h-10" />
                </div>
            ) : lectura.estado === "error" ? (
                <div className="p-4">
                    <ErrorLectura error={lectura.error} reintentar={lectura.reintentar} que="la actividad reciente" />
                </div>
            ) : lectura.datos.length === 0 ? (
                <p className="p-4 text-sm text-muted-foreground">Todavía no hay actividad: aquí verás lo que haga tu equipo.</p>
            ) : (
                <ul aria-label="Actividad reciente" className="divide-y divide-separador">
                    {lectura.datos.map((f) => (
                        <li key={f.id} data-actividad={f.id} data-falla={f.falla ? "true" : undefined}>
                            <Fila fila={f} ahora={ahora} />
                        </li>
                    ))}
                </ul>
            )}
        </Bloque>
    );
}

function Fila({ fila, ahora }: { fila: FilaActividad; ahora: number }) {
    const Icono = fila.falla ? CircleAlert : Activity;
    const contenido = (
        <>
            <Icono aria-hidden className={fila.falla ? "size-4 shrink-0 text-danger" : "size-4 shrink-0 text-muted-foreground"} />
            <span className="line-clamp-2 min-w-0 flex-1 text-sm">{fila.texto}</span>
            {fila.falla ? <InsigniaEstado tono="error" icono={CircleAlert} texto="Falló" /> : null}
            <time dateTime={fila.creadoEn} className="shrink-0 text-xs text-muted-foreground tabular-nums">
                {haceCuanto(fila.creadoEn, ahora)}
            </time>
        </>
    );
    const clase = "flex min-w-0 items-center gap-2.5 px-4 py-2.5";
    return fila.href ? (
        <Link href={fila.href} className={`${clase} transition-colors hover:bg-relleno`}>
            {contenido}
        </Link>
    ) : (
        <div className={clase}>{contenido}</div>
    );
}
