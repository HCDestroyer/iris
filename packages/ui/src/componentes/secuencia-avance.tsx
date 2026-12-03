"use client";

import { ArrowRight, CircleAlert, CircleCheck, CircleDashed, CircleX, Lightbulb, RefreshCw, type LucideIcon } from "lucide-react";
import { useId } from "react";
import { Link } from "react-aria-components";
import { cn } from "../utilidades";
import { Aviso } from "./aviso";
import { BarraProgreso } from "./barra-progreso";
import { Boton, variantesBoton } from "./boton";
import { Esqueleto } from "./esqueleto";
import { InsigniaEstado } from "./insignia-estado";
import { FilaLista, type TonoIconoFila } from "./lista-filas";
import type { Tono } from "./tonos";

/*
 * Secuencia con avance (Argos): lo que hay que configurar en orden («Lista para atender por
 * WhatsApp · 3 de 7»), cada sección con su estado (ícono + texto + color) y «Completar lo que
 * falta», que lleva a la primera pendiente. Nunca cuenta sobre datos que no se pudieron leer
 * (regla 14): sin datos, el error con «Reintentar»; con una sección sin leer, la lista sin total.
 */

export type EstadoVerificacion = "listo" | "falta" | "recomendado" | "sin_comprobar" | "no_leido";

export type SeccionVerificacion = {
    id: string;
    titulo: string;
    /** Una línea: qué tiene o qué le falta («Token vencido el 2 dic»). */
    detalle?: string;
    estado: EstadoVerificacion;
    /** Pantalla donde se completa. */
    href?: string;
    /** O una acción (abrir un panel). Con los dos, manda `alAbrir`. */
    alAbrir?: () => void;
    /**
     * No cuenta para «N de M» aunque esté listo (lo recomendado: el horario de WhatsApp, el teléfono
     * en Iris). Su fila sí se muestra con su estado.
     */
    opcional?: boolean;
};

type AspectoEstado = { texto: string; tono: Tono; icono: LucideIcon; fila: TonoIconoFila };

/** Ícono + texto + color de cada estado (paleta viva: verde, ámbar, celeste, gris y rojo). */
export const ASPECTO_VERIFICACION: Record<EstadoVerificacion, AspectoEstado> = {
    listo: { texto: "Listo", tono: "success", icono: CircleCheck, fila: "exito" },
    falta: { texto: "Falta", tono: "warning", icono: CircleAlert, fila: "atencion" },
    recomendado: { texto: "Recomendado", tono: "info", icono: Lightbulb, fila: "info" },
    sin_comprobar: { texto: "Sin comprobar", tono: "neutral", icono: CircleDashed, fila: "neutro" },
    no_leido: { texto: "No se pudo leer", tono: "error", icono: CircleX, fila: "peligro" },
};

/** Lo que cuenta para el avance: todo menos lo recomendado y lo opcional (no bloquean), aunque estén listos. */
const cuenta = (s: SeccionVerificacion) => s.estado !== "recomendado" && s.opcional !== true;

export type Avance =
    /** Se pudo leer todo: N de M. */
    | { tipo: "contado"; hechas: number; total: number; primeraPendiente: SeccionVerificacion | null }
    /** Alguna sección no se pudo leer: sin total. */
    | { tipo: "incompleto"; sinLeer: number };

/** Avance de la secuencia. Con una sección sin leer no hay total (nunca se cuenta a ciegas). */
export function calcularAvance(secciones: readonly SeccionVerificacion[]): Avance {
    const sinLeer = secciones.filter((s) => s.estado === "no_leido").length;
    if (sinLeer > 0) return { tipo: "incompleto", sinLeer };
    const contadas = secciones.filter(cuenta);
    return {
        tipo: "contado",
        hechas: contadas.filter((s) => s.estado === "listo").length,
        total: contadas.length,
        primeraPendiente: contadas.find((s) => s.estado !== "listo") ?? null,
    };
}

export type PropsListaVerificacion = {
    /** Nombre accesible de la lista («Requisitos de las llamadas»). */
    etiqueta: string;
    secciones: readonly SeccionVerificacion[];
    className?: string;
};

/**
 * Las secciones con su estado, una por fila (sin caja propia: va dentro de la tarjeta de quien la
 * usa). Cada fila lleva el ícono del estado, el título, su detalle y la insignia; si tiene `href` o
 * `alAbrir`, la fila entera abre la pantalla donde se completa.
 */
export function ListaVerificacion({ etiqueta, secciones, className }: PropsListaVerificacion) {
    return (
        <ul aria-label={etiqueta} data-slot="lista-verificacion" className={cn("divide-y divide-border", className)}>
            {secciones.map((s) => {
                const a = ASPECTO_VERIFICACION[s.estado];
                return (
                    <FilaLista
                        key={s.id}
                        id={`verificacion-${s.id}`}
                        data-estado={s.estado}
                        titulo={s.titulo}
                        detalle={s.detalle}
                        icono={a.icono}
                        tonoIcono={a.fila}
                        extremo={<InsigniaEstado tono={a.tono} texto={a.texto} icono={a.icono} />}
                        extremoTelefono="debajo"
                        {...(s.alAbrir ? { alAbrir: s.alAbrir } : s.href ? { href: s.href } : {})}
                        className="px-0 sm:px-1"
                    />
                );
            })}
        </ul>
    );
}

export type PropsSecuenciaAvance = {
    /** «Lista para atender por WhatsApp»: el total se agrega solo («· 3 de 7»). */
    titulo: string;
    /** Las secciones en su orden. Sin ellas (no se pudieron leer), `error`. */
    secciones?: readonly SeccionVerificacion[];
    cargando?: boolean;
    /** No se pudo leer: el aviso con «Reintentar» en lugar del avance. */
    error?: { titulo?: string; detalle?: string } | null;
    alReintentar?: () => void;
    /** «Completar lo que falta» lleva a la primera pendiente: su `href` o esta acción. */
    alCompletar?: (seccion: SeccionVerificacion) => void;
    textoCompletar?: string;
    /** Sin «Completar lo que falta» (p. ej. lo que falta no se puede hacer desde aquí). */
    ocultarCompletar?: boolean;
    /** Sin la tarjeta (va dentro de otra: un solo nivel de tarjeta). */
    sinTarjeta?: boolean;
    className?: string;
};

/** Botón «Reintentar» del aviso de error. */
function Reintentar({ alReintentar }: { alReintentar: (() => void) | undefined }) {
    if (!alReintentar) return null;
    return (
        <Boton variante="contorno" tamano="sm" onClick={alReintentar}>
            <RefreshCw aria-hidden />
            Reintentar
        </Boton>
    );
}

/**
 * Secuencia con avance: título con «N de M» y su barra, «Completar lo que falta» (lleva a la
 * primera pendiente) y la lista de secciones. Todo listo: «Todo listo» en verde y sin botón.
 */
export function SecuenciaAvance({ titulo, secciones, cargando = false, error, alReintentar, alCompletar, textoCompletar = "Completar lo que falta", ocultarCompletar = false, sinTarjeta = false, className }: PropsSecuenciaAvance) {
    const idTitulo = useId();
    const caja = cn(!sinTarjeta && "surface-card p-4 sm:p-5", "grid min-w-0 gap-3", className);
    if (cargando) {
        return (
            <section aria-labelledby={idTitulo} aria-busy="true" data-slot="secuencia-avance" data-estado="cargando" className={caja}>
                <h2 id={idTitulo} className="text-base font-semibold">
                    {titulo}
                </h2>
                <Esqueleto className="h-1.5 w-full" />
                {[0, 1, 2].map((i) => (
                    <Esqueleto key={i} className="h-9 w-full" />
                ))}
            </section>
        );
    }
    if (error || !secciones) {
        return (
            <section aria-labelledby={idTitulo} data-slot="secuencia-avance" data-estado="error" className={caja}>
                <h2 id={idTitulo} className="text-base font-semibold">
                    {titulo}
                </h2>
                <Aviso tono="error" titulo={error?.titulo ?? "No se pudo leer el avance"} accion={<Reintentar alReintentar={alReintentar} />}>
                    {error?.detalle ?? "Sin estos datos no se muestra cuánto falta."}
                </Aviso>
            </section>
        );
    }
    const avance = calcularAvance(secciones);
    const pendiente = avance.tipo === "contado" && !ocultarCompletar ? avance.primeraPendiente : null;
    const completo = avance.tipo === "contado" && avance.hechas === avance.total;
    const textoAvance = avance.tipo === "contado" ? `${avance.hechas} de ${avance.total}` : null;
    return (
        <section aria-labelledby={idTitulo} data-slot="secuencia-avance" data-estado={avance.tipo} className={caja}>
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                <h2 id={idTitulo} className="min-w-0 text-base font-semibold">
                    {titulo}
                    {textoAvance ? <span className="font-normal text-muted-foreground"> · {textoAvance}</span> : null}
                </h2>
                {completo ? (
                    <InsigniaEstado tono="success" texto="Todo listo" />
                ) : pendiente ? (
                    pendiente.alAbrir || alCompletar || !pendiente.href ? (
                        <Boton variante="primario" tamano="sm" data-slot="completar" onClick={() => (alCompletar ? alCompletar(pendiente) : pendiente.alAbrir?.())}>
                            {textoCompletar}
                            <ArrowRight aria-hidden />
                        </Boton>
                    ) : (
                        <Link href={pendiente.href} data-slot="completar" className={variantesBoton({ variante: "primario", tamano: "sm" })}>
                            {textoCompletar}
                            <ArrowRight aria-hidden />
                        </Link>
                    )
                ) : null}
            </div>
            {avance.tipo === "contado" ? (
                <BarraProgreso valor={avance.hechas} maximo={avance.total} pasos etiqueta={titulo} textoValor={`${textoAvance} listos`} />
            ) : (
                <Aviso tono="error" titulo={avance.sinLeer === 1 ? "Una sección no se pudo leer" : `${avance.sinLeer} secciones no se pudieron leer`} accion={<Reintentar alReintentar={alReintentar} />}>
                    Hasta leerlas no se muestra cuánto falta.
                </Aviso>
            )}
            <ListaVerificacion etiqueta={`Secciones: ${titulo}`} secciones={secciones} />
        </section>
    );
}
