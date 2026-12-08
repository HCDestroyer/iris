"use client";

import { avisar, Aviso, Boton, Esqueleto, FilaLista, InsigniaEstado, ListaFilas, Medidor, useProcesoIsla } from "@iris/ui";
import { Activity, CalendarClock, Database, FileStack, HardDrive, MemoryStick, MousePointerClick, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Bloque } from "@/componentes/bloque";
import { EncabezadoPagina } from "@/componentes/encabezado-pagina";
import { ErrorLectura } from "@/componentes/error-lectura";
import { useAhora } from "@/componentes/tickets/insignias";
import { claveTrasError, nuevaClaveIdempotencia } from "@/lib/api/cliente";
import { ErrorApi, mensajeDeError } from "@/lib/api/errores";
import { formatearFecha } from "@/lib/fechas";
import { useLectura } from "@/lib/lectura";
import {
    leerAlmacenamiento,
    NOMBRE_ALMACEN,
    nombreCategoria,
    recalcularAlmacenamiento,
    textoFaltaron,
    type Almacenamiento,
    type CalculoAlmacenamiento,
    type ResultadoAlmacenamiento,
} from "@/lib/sistema/almacenamiento";
import { bytes, desdeHace, porcentaje, tonoDisco } from "@/lib/sistema/formato";
import { PERMISO_RECALCULAR_ALMACENAMIENTO, PERMISO_VER_SALUD, RUTA_ALMACENAMIENTO, RUTA_SALUD, useVeSistema } from "@/lib/sistema/salud";

/** El proceso de «Recalcular» en la isla dinámica. */
const PROCESO = "almacenamiento";

/**
 * Administración › Almacenamiento: lo que midió el último cálculo (el job diario o «Recalcular»):
 * discos con su barra, adjuntos por tipo, la base de datos y Redis, con «Calculado hace …» y el
 * historial. Nada se borra desde aquí.
 */
export function AlmacenamientoPantalla() {
    const ahora = useAhora(15_000);
    const veSalud = useVeSistema(PERMISO_VER_SALUD);
    const lectura = useLectura(leerAlmacenamiento);
    const [calculando, setCalculando] = useState(false);
    const clave = useRef(nuevaClaveIdempotencia());
    const puedeRecalcular = useVeSistema(PERMISO_RECALCULAR_ALMACENAMIENTO);
    const datos = lectura.estado === "listo" ? lectura.datos : null;
    const proceso = useProcesoIsla();
    const router = useRouter();

    /*
     * Recalcular tarda hasta 15 s: es un proceso largo de la isla dinámica (indeterminado, sin avance
     * del servidor). Sigue a la vista si se cambia de pantalla y al terminar dice «Listo · Ver».
     */
    async function recalcular() {
        setCalculando(true);
        proceso.poner(PROCESO, { texto: "Recalculando el almacenamiento…" });
        try {
            const r = await recalcularAlmacenamiento(clave.current);
            clave.current = nuevaClaveIdempotencia();
            lectura.reemplazar(r);
            const parcial = r.calculo?.estado === "parcial";
            proceso.poner(PROCESO, {
                texto: parcial ? "Almacenamiento recalculado en parte" : "Almacenamiento recalculado",
                listo: true,
                ver: { texto: "Ver", alPresionar: () => router.push(RUTA_ALMACENAMIENTO) },
            });
            if (parcial) avisar({ tono: "warning", titulo: "Almacenamiento recalculado en parte", descripcion: `No alcanzó el tiempo para ${textoFaltaron(r.calculo?.faltaron ?? [])}.` });
        } catch (e) {
            proceso.quitar(PROCESO);
            clave.current = claveTrasError(e, clave.current);
            const enCurso = e instanceof ErrorApi && e.codigo === "calculo_en_curso";
            const pronto = e instanceof ErrorApi && e.codigo === "recalculo_reciente";
            avisar({
                tono: enCurso || pronto ? "warning" : "error",
                titulo: enCurso ? "Ya se está calculando" : pronto ? "Se acaba de calcular" : "No se pudo recalcular",
                descripcion: mensajeDeError(e).detalle ?? mensajeDeError(e).titulo,
            });
            if (enCurso) void lectura.refrescar({ silencioso: true });
        } finally {
            setCalculando(false);
        }
    }

    const calculo = datos?.calculo;
    return (
        <>
            <EncabezadoPagina
                titulo="Almacenamiento"
                descripcion={
                    calculo
                        ? `Calculado hace ${desdeHace(calculo.terminadoEn, ahora)}${calculo.origen === "cron" ? " (cálculo diario)" : ""}`
                        : "Cuánto ocupan los discos, los adjuntos, la base de datos y Redis."
                }
                acciones={
                    <div className="flex flex-wrap gap-2">
                        {veSalud ? (
                            <Boton variante="secundario" asChild>
                                <Link href={RUTA_SALUD}>
                                    <Activity />
                                    Salud
                                </Link>
                            </Boton>
                        ) : null}
                        {puedeRecalcular ? (
                            <Boton onClick={() => void recalcular()} disabled={calculando || datos?.enCurso === true} data-testid="recalcular">
                                <RefreshCw className={calculando ? "animate-spin" : undefined} />
                                {calculando || datos?.enCurso ? "Calculando…" : "Recalcular"}
                            </Boton>
                        ) : null}
                    </div>
                }
            />
            {lectura.estado === "cargando" ? (
                <Esqueleto className="h-64" />
            ) : lectura.estado === "error" ? (
                <ErrorLectura error={lectura.error} reintentar={lectura.reintentar} que="el uso de almacenamiento" />
            ) : (
                <Contenido datos={lectura.datos} ahora={ahora} puedeRecalcular={puedeRecalcular} />
            )}
        </>
    );
}

function Contenido({ datos, ahora, puedeRecalcular }: { datos: Almacenamiento; ahora: number; puedeRecalcular: boolean }) {
    const { calculo, resultado } = datos;
    if (!calculo || !resultado) {
        return (
            <Aviso tono="info" titulo="Todavía no se ha calculado">
                {puedeRecalcular ? "Se calcula una vez al día. Usa «Recalcular» para medirlo ahora (tarda hasta 15 s)." : "Se calcula una vez al día."}
            </Aviso>
        );
    }
    return (
        <div className="grid gap-4" data-testid="almacenamiento">
            {datos.enCurso ? (
                <Aviso tono="info" titulo="Calculando">
                    Hay un cálculo en curso. Lo de abajo es el anterior.
                </Aviso>
            ) : null}
            {calculo.estado === "parcial" ? (
                <Aviso tono="warning" titulo="Cálculo parcial" data-testid="parcial">
                    No alcanzó el tiempo para {textoFaltaron(calculo.faltaron ?? [])}. Lo demás está completo.
                </Aviso>
            ) : null}
            <Volumenes resultado={resultado} />
            <div className="grid gap-4 [&>*]:min-w-0 xl:grid-cols-2">
                <Adjuntos resultado={resultado} />
                <Base resultado={resultado} />
            </div>
            <Redis resultado={resultado} />
            <Historial historial={datos.historial ?? []} ahora={ahora} />
        </div>
    );
}

function Volumenes({ resultado }: { resultado: ResultadoAlmacenamiento }) {
    const volumenes = resultado.volumenes ?? [];
    return (
        <Bloque titulo="Discos" cuerpo="grid gap-4 p-4" data-testid="volumenes">
            {volumenes.length === 0 ? <p className="text-sm text-muted-foreground">No se pudieron medir los discos.</p> : null}
            {volumenes.map((v) => {
                const tono = tonoDisco(v.porcentaje);
                return (
                    <div key={v.clave} className="grid gap-2" data-volumen={v.clave}>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="flex items-center gap-2 font-medium">
                                <HardDrive aria-hidden className="size-4 text-muted-foreground" />
                                {v.nombre}
                            </span>
                            {v.estado === "ok" ? (
                                <span className="text-sm font-semibold tabular-nums">{porcentaje(v.porcentaje)}</span>
                            ) : (
                                <InsigniaEstado tono={v.estado === "caido" ? "error" : "warning"} texto={`${porcentaje(v.porcentaje)} usado`} />
                            )}
                        </div>
                        <Medidor parte={v.porcentaje / 100} etiqueta={`Uso del disco ${v.nombre}`} texto={`${bytes(v.usadoBytes)} de ${bytes(v.totalBytes)}`} tono={tono} />
                        <p className="text-xs text-muted-foreground tabular-nums">
                            Usa {bytes(v.usadoBytes)} de {bytes(v.totalBytes)} · quedan {bytes(v.libreBytes)}
                            {v.compartido ? " · la base de datos vive en este disco" : ""}
                        </p>
                    </div>
                );
            })}
        </Bloque>
    );
}

function Adjuntos({ resultado }: { resultado: ResultadoAlmacenamiento }) {
    const a = resultado.adjuntos;
    if (!a) {
        return (
            <Bloque titulo="Adjuntos" cuerpo="p-4">
                <p className="text-sm text-muted-foreground">No se pudieron medir los adjuntos.</p>
            </Bloque>
        );
    }
    const categorias = a.categorias ?? [];
    return (
        <ListaFilas
            etiqueta="Adjuntos por tipo"
            data-testid="adjuntos"
            cabecera={
                <div className="grid gap-1 px-4 py-3">
                    <h2 className="text-[0.9375rem] font-semibold">Adjuntos</h2>
                    <p className="text-sm text-muted-foreground tabular-nums">
                        {bytes(a.bytes)} en {a.numero.toLocaleString("es-GT")} archivos · +{bytes(a.bytes30Dias)} en 30 días · {NOMBRE_ALMACEN[a.almacen] ?? a.almacen}
                    </p>
                    {a.recorrido ? (
                        <p className="text-xs text-muted-foreground tabular-nums" data-testid="recorrido">
                            En el almacén: {a.recorrido.objetos.toLocaleString("es-GT")} objetos, {bytes(a.recorrido.bytes)}
                            {a.recorrido.completo ? "" : " (contados hasta donde alcanzó el tiempo)"}
                        </p>
                    ) : null}
                </div>
            }
            vacio={<p className="px-4 py-6 text-sm text-muted-foreground">Sin adjuntos todavía.</p>}
        >
            {categorias.map((c) => (
                <FilaLista
                    key={`${c.entidad}-${c.tipo}`}
                    icono={FileStack}
                    tonoIcono="neutro"
                    titulo={nombreCategoria(c.entidad, c.tipo)}
                    detalle={
                        <span className="tabular-nums">
                            {c.numero.toLocaleString("es-GT")} archivos · +{bytes(c.bytes30Dias)} en 30 días
                            {c.masGrande ? ` · el más grande, ${bytes(c.masGrande.bytes)}` : ""}
                        </span>
                    }
                    extremo={<span className="text-sm font-semibold tabular-nums">{bytes(c.bytes)}</span>}
                    extremoTelefono="debajo"
                />
            ))}
        </ListaFilas>
    );
}

function Base({ resultado }: { resultado: ResultadoAlmacenamiento }) {
    const b = resultado.base;
    if (!b) {
        return (
            <Bloque titulo="Base de datos" cuerpo="p-4">
                <p className="text-sm text-muted-foreground">No se pudo medir la base de datos.</p>
            </Bloque>
        );
    }
    const schemas = b.porSchema ?? [];
    return (
        <Bloque titulo="Base de datos" contador={bytes(b.bytes)} cuerpo="grid gap-4 p-4" data-testid="base">
            <div className="grid gap-2.5">
                {schemas.map((s) => (
                    <div key={s.schema} className="grid gap-1">
                        <div className="flex items-center justify-between gap-2 text-sm">
                            <span className="font-mono">{s.schema}</span>
                            <span className="tabular-nums">{bytes(s.bytes)}</span>
                        </div>
                        <Medidor parte={b.bytes > 0 ? s.bytes / b.bytes : 0} etiqueta={`Schema ${s.schema}`} texto={bytes(s.bytes)} />
                    </div>
                ))}
            </div>
            <div className="grid gap-1">
                <h3 className="text-sm font-semibold">Las 10 tablas más grandes</h3>
                <ol className="grid gap-1 text-sm">
                    {(b.tablasMayores ?? []).map((t) => (
                        <li key={`${t.schema}.${t.tabla}`} className="flex items-center justify-between gap-2">
                            <span className="min-w-0 truncate font-mono">
                                {t.schema}.{t.tabla}
                            </span>
                            <span className="shrink-0 text-muted-foreground tabular-nums">
                                {bytes(t.bytes)} · ~{t.filasEstimadas.toLocaleString("es-GT")} filas
                            </span>
                        </li>
                    ))}
                </ol>
            </div>
        </Bloque>
    );
}

function Redis({ resultado }: { resultado: ResultadoAlmacenamiento }) {
    const r = resultado.redis;
    return (
        <Bloque titulo="Redis (caché)" cuerpo="grid gap-2 p-4" data-testid="redis">
            {r ? (
                <>
                    <p className="flex items-center gap-2 text-sm tabular-nums">
                        <MemoryStick aria-hidden className="size-4 text-muted-foreground" />
                        Usa {bytes(r.usadaBytes)}; su pico fue {bytes(r.picoBytes)}
                        {r.maximoBytes ? ` de ${bytes(r.maximoBytes)} como máximo` : " (sin tope)"}
                    </p>
                    {r.maximoBytes ? <Medidor parte={r.usadaBytes / r.maximoBytes} etiqueta="Memoria de Redis" texto={`${bytes(r.usadaBytes)} de ${bytes(r.maximoBytes)}`} /> : null}
                </>
            ) : (
                <p className="text-sm text-muted-foreground">Sin datos: Redis no está configurado o no respondió.</p>
            )}
        </Bloque>
    );
}

function Historial({ historial, ahora }: { historial: readonly CalculoAlmacenamiento[]; ahora: number }) {
    return (
        <ListaFilas etiqueta="Historial de cálculos" data-testid="historial" cabecera={<h2 className="px-4 py-3 text-[0.9375rem] font-semibold">Historial</h2>}>
            {historial.map((c) => (
                <FilaLista
                    key={c.id}
                    icono={c.origen === "cron" ? CalendarClock : MousePointerClick}
                    tonoIcono="neutro"
                    titulo={formatearFecha(c.terminadoEn) ?? c.terminadoEn}
                    detalle={`${c.origen === "cron" ? "Cálculo diario" : `Recalculado por ${c.usuarioNombre ?? "una persona"}`} · ${(c.duracionMs / 1000).toLocaleString("es-GT", { maximumFractionDigits: 1 })} s · hace ${desdeHace(c.terminadoEn, ahora)}`}
                    extremo={
                        c.estado === "completo" ? <InsigniaEstado tono="success" texto="Completo" /> : <InsigniaEstado tono="warning" texto="Parcial" icono={Database} />
                    }
                    extremoTelefono="debajo"
                />
            ))}
        </ListaFilas>
    );
}
