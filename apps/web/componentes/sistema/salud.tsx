"use client";

import { Boton, Esqueleto, FilaLista, InsigniaEstado, ListaFilas, type TonoIconoFila } from "@iris/ui";
import { HardDrive, RotateCw } from "lucide-react";
import Link from "next/link";
import { EncabezadoPagina } from "@/componentes/encabezado-pagina";
import { ErrorLectura } from "@/componentes/error-lectura";
import { useAhora } from "@/componentes/tickets/insignias";
import { desdeHace } from "@/lib/sistema/formato";
import { ESTADOS, PERMISO_VER_ALMACENAMIENTO, RUTA_ALMACENAMIENTO, useSaludSistema, type ComponenteSalud, type EstadoComponente, type Salud } from "@/lib/sistema/salud";
import { useSesion } from "@/lib/sesion";

const TONO_FILA: Record<EstadoComponente, TonoIconoFila> = { ok: "exito", degradado: "atencion", caido: "peligro", desconocido: "neutro" };
const GENERAL: Record<Salud["estado"], EstadoComponente> = { ok: "ok", degradado: "degradado", caido: "caido" };
const TEXTO_GENERAL: Record<Salud["estado"], string> = { ok: "Todo bien", degradado: "Con problemas", caido: "Caído" };

/** Insignia de un estado: ícono + texto + color. */
export function InsigniaSalud({ estado, texto }: { estado: EstadoComponente; texto?: string }) {
    const e = ESTADOS[estado];
    return <InsigniaEstado tono={e.tono} icono={e.icono} texto={texto ?? e.texto} />;
}

/** Fila de un componente: nombre, detalle, estado, latencia y «desde». */
export function FilaComponente({ componente: c, ahora }: { componente: ComponenteSalud; ahora: number }) {
    const e = ESTADOS[c.estado];
    const extras = [c.latenciaMs !== null ? `${c.latenciaMs} ms` : null, c.desde ? `desde hace ${desdeHace(c.desde, ahora)}` : null].filter(Boolean).join(" · ");
    return (
        <FilaLista
            data-componente={c.clave}
            data-estado={c.estado}
            icono={e.icono}
            tonoIcono={TONO_FILA[c.estado]}
            titulo={c.nombre}
            detalle={
                <span className="grid gap-0.5">
                    <span className="break-words">{c.detalle}</span>
                    {extras ? <span className="text-xs text-muted-foreground tabular-nums">{extras}</span> : null}
                </span>
            }
            extremo={<InsigniaSalud estado={c.estado} />}
            extremoTelefono="debajo"
        />
    );
}

/**
 * Administración › Salud: el estado de cada componente de Iris por grupos (núcleo, colas y eventos,
 * servicios, procesos y servidor), con su detalle, latencia y desde cuándo. Se vuelve a leer cada
 * minuto con la pestaña visible y con «Revisar ahora». Las integraciones no van aquí: su estado está
 * en Integraciones.
 */
export function SaludPantalla() {
    const { puede } = useSesion();
    const ahora = useAhora(15_000);
    const { salud, fallo, revisando, leer } = useSaludSistema(true);
    const veAlmacenamiento = puede([PERMISO_VER_ALMACENAMIENTO]);

    return (
        <>
            <EncabezadoPagina
                titulo="Salud del sistema"
                descripcion={
                    salud
                        ? `Revisado hace ${desdeHace(salud.revisadoEn, ahora)} · versión ${salud.version}${salud.commit ? ` (${salud.commit.slice(0, 7)})` : ""}`
                        : "El estado de cada parte de Iris en este servidor."
                }
                acciones={
                    <div className="flex flex-wrap gap-2">
                        {veAlmacenamiento ? (
                            <Boton variante="secundario" asChild>
                                <Link href={RUTA_ALMACENAMIENTO}>
                                    <HardDrive />
                                    Almacenamiento
                                </Link>
                            </Boton>
                        ) : null}
                        <Boton variante="secundario" onClick={leer} disabled={revisando} data-testid="revisar-salud">
                            <RotateCw className={revisando ? "animate-spin" : undefined} />
                            Revisar ahora
                        </Boton>
                    </div>
                }
            />
            {salud ? (
                <div className="grid gap-4" data-testid="salud">
                    <div className="flex flex-wrap items-center gap-2" data-testid="salud-general" data-estado={salud.estado}>
                        <span className="text-sm text-muted-foreground">En general:</span>
                        <InsigniaSalud estado={GENERAL[salud.estado]} texto={TEXTO_GENERAL[salud.estado]} />
                    </div>
                    {(salud.grupos ?? []).map((g) => (
                        <ListaFilas
                            key={g.clave}
                            etiqueta={g.nombre}
                            data-grupo={g.clave}
                            cabecera={
                                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                                    <h2 className="text-[0.9375rem] font-semibold">{g.nombre}</h2>
                                    <InsigniaSalud estado={g.estado} />
                                </div>
                            }
                        >
                            {(g.componentes ?? []).map((c) => (
                                <FilaComponente key={c.clave} componente={c} ahora={ahora} />
                            ))}
                        </ListaFilas>
                    ))}
                </div>
            ) : fallo ? (
                <ErrorLectura error={fallo} reintentar={leer} que="la salud del sistema" />
            ) : (
                <Esqueleto className="h-64" />
            )}
        </>
    );
}
