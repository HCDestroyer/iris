"use client";

import { Aviso, Boton, cn, Esqueleto, SANGRAR_AL_BORDE, Tarjeta, TarjetaContenido, TarjetaDescripcion, TarjetaEncabezado, TarjetaTitulo } from "@iris/ui";
import { FileDown, Hourglass, RotateCw } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { ErrorLectura } from "@/componentes/error-lectura";
import { ErrorApi, mensajeDeError } from "@/lib/api/errores";
import type { EstadoLectura } from "@/lib/lectura";
import { descargarCsv } from "@/lib/reportes/api";
import { nombreCsv, type QueryReporte, type Reporte } from "@/lib/reportes/filtros";
import { NOMBRES_REPORTE, textoPeriodo } from "@/lib/reportes/presentacion";

const SUGERENCIA_ACOTAR = "Acota el período o agrega filtros (zona, cuadrilla o técnico) y vuelve a intentarlo.";

/** 503 `reporte_demasiado_largo`: la consulta pasó el tiempo máximo de la API (15 s). */
export function esDemasiadoLargo(error: unknown): boolean {
    return error instanceof ErrorApi && error.codigo === "reporte_demasiado_largo";
}

/**
 * Tarjeta de un reporte: título, período, «Descargar CSV» (los mismos filtros con
 * `formato=csv`) y el contenido. Mientras carga o si falló, no hay ni un total a la vista.
 */
export function MarcoReporte<T>({
    reporte,
    query,
    lectura,
    reintentar,
    children,
}: {
    reporte: Reporte;
    query: QueryReporte;
    lectura: EstadoLectura<T>;
    reintentar: () => void;
    children: (datos: T) => ReactNode;
}) {
    const nombre = NOMBRES_REPORTE[reporte];
    return (
        <Tarjeta data-reporte={reporte} aria-busy={lectura.estado === "cargando"}>
            <TarjetaEncabezado className="flex flex-wrap items-start justify-between gap-3">
                <div className="grid min-w-0 gap-1">
                    <TarjetaTitulo>{nombre.titulo}</TarjetaTitulo>
                    <TarjetaDescripcion>{nombre.descripcion}</TarjetaDescripcion>
                    <p className="text-xs text-muted-foreground">
                        Período: {textoPeriodo(query.desde, query.hasta)} · hora de Guatemala
                        {query.dias !== undefined ? ` · ventana de ${query.dias === 1 ? "1 día" : `${query.dias} días`}` : ""}
                    </p>
                </div>
                <BotonCsv reporte={reporte} query={query} />
            </TarjetaEncabezado>
            <TarjetaContenido className="grid gap-6">
                {lectura.estado === "cargando" ? (
                    <div className="grid gap-3" role="status" aria-label="Cargando el reporte">
                        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                            <Esqueleto className="h-20" />
                            <Esqueleto className="h-20" />
                            <Esqueleto className="h-20" />
                            <Esqueleto className="h-20" />
                        </div>
                        <Esqueleto className="h-48" />
                    </div>
                ) : lectura.estado === "error" && esDemasiadoLargo(lectura.error) ? (
                    <Aviso
                        tono="error"
                        icono={Hourglass}
                        titulo={`El reporte «${nombre.titulo}» tardó demasiado`}
                        accion={
                            <Boton variante="secundario" tamano="sm" onClick={reintentar}>
                                <RotateCw />
                                Reintentar
                            </Boton>
                        }
                    >
                        {[mensajeDeError(lectura.error).detalle, SUGERENCIA_ACOTAR].filter(Boolean).join(" ")}
                    </Aviso>
                ) : lectura.estado === "error" ? (
                    <ErrorLectura error={lectura.error} reintentar={reintentar} que={`el reporte «${nombre.titulo}»`} />
                ) : (
                    children(lectura.datos)
                )}
            </TarjetaContenido>
        </Tarjeta>
    );
}

/** «Descargar CSV» con la sesión del panel; un 422 (`exportacion_excedida`…) muestra su `detail`. */
export function BotonCsv({ reporte, query }: { reporte: Reporte; query: QueryReporte }) {
    const [bajando, setBajando] = useState(false);
    const [error, setError] = useState<unknown>(null);

    async function descargar() {
        setBajando(true);
        setError(null);
        try {
            const blob = await descargarCsv(reporte, query);
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = nombreCsv(reporte, query);
            document.body.append(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 60_000);
        } catch (e) {
            setError(e);
        } finally {
            setBajando(false);
        }
    }

    const { titulo, detalle } = mensajeDeError(error);
    return (
        <div className="grid justify-items-start gap-2 sm:justify-items-end">
            <Boton variante="secundario" tamano="sm" onClick={descargar} disabled={bajando}>
                <FileDown />
                {bajando ? "Descargando…" : "Descargar CSV"}
            </Boton>
            {error ? (
                <Aviso
                    tono="error"
                    titulo="No se pudo descargar el CSV"
                    className="max-w-md"
                    accion={
                        <Boton variante="secundario" tamano="sm" onClick={descargar}>
                            <RotateCw />
                            Reintentar
                        </Boton>
                    }
                >
                    {[detalle ?? titulo, esDemasiadoLargo(error) ? SUGERENCIA_ACOTAR : undefined].filter(Boolean).join(" ")}
                </Aviso>
            ) : null}
        </div>
    );
}

/**
 * Tabla con su título visible (la vista accesible de cada gráfico). Un solo nivel de tarjeta
 * (regla de Argos): la sección se separa con una línea, su título va en versalitas de 12 px y la
 * tabla, sin caja propia, llega de borde a borde de la tarjeta (`SANGRAR_AL_BORDE`, que lee el
 * relleno de `TarjetaContenido`); lo demás (vacíos, «Cargar más») conserva ese relleno.
 */
export function Seccion({ titulo, children }: { titulo: string; children: ReactNode }) {
    const id = useId();
    return (
        <section
            aria-labelledby={id}
            data-slot="seccion-reporte"
            className={cn(SANGRAR_AL_BORDE, "grid gap-2 border-t border-separador pt-4 [&>*:not(:has(table))]:mx-[var(--tarjeta-relleno)]")}
        >
            <h3 id={id} className="text-xs font-semibold tracking-[0.05em] text-[var(--iris-texto-apagado)] uppercase">
                {titulo}
            </h3>
            {children}
        </section>
    );
}
