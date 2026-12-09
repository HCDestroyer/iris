"use client";

import type { Schema } from "@iris/contratos";
import { AccionMotivoModal, avisar, Aviso, Boton, Esqueleto, InsigniaEstado, Tarjeta, TarjetaContenido, TarjetaDescripcion, TarjetaEncabezado, TarjetaTitulo, type Tono } from "@iris/ui";
import { CircleCheck, CircleSlash, Clock, KeyRound, Replace, RotateCw, SkipForward, TriangleAlert, UserRound, type LucideIcon } from "lucide-react";
import { useRef, useState } from "react";
import { ErrorLectura } from "@/componentes/error-lectura";
import { api, claveTrasError, nuevaClaveIdempotencia, resolver } from "@/lib/api/cliente";
import { mensajeDeError } from "@/lib/api/errores";
import { formatearFecha } from "@/lib/fechas";
import { useLectura } from "@/lib/lectura";
import { useSesion } from "@/lib/sesion";

/*
 * Claves de los equipos del cliente en la ficha de la orden (contrato con Argos 0.16.0 §14). Iris solo
 * escribe la clave en Argos: aquí se ve cómo va cada una («Clave registrada en Argos», «Pendiente» o
 * «Error»), nunca la clave ni el usuario. Un error temporal se reintenta; si Argos tiene otro aparato
 * en ese rol (409 equipo_cliente_distinto), «Reemplazar equipo» la reenvía con `reemplaza` (nivel 2,
 * con motivo).
 */

type Claves = Schema<"ClavesEquipoOrden">;
type Clave = Schema<"ClaveEquipoOrden">;

const ROLES: Record<Clave["rol"], string> = { antena_cliente: "Antena del cliente (CPE)", router_cliente: "Router del cliente", onu: "ONU" };

const MOTIVOS: Record<NonNullable<Claves["omision"]>["motivo"], string> = {
    cliente_no_la_dio: "El cliente no quiso darla",
    sin_acceso_al_equipo: "No hubo acceso al equipo",
    equipo_sin_clave: "El equipo no tiene clave",
    otro: "Otro motivo",
};

const ESTADOS: Record<Clave["estado"], { texto: string; tono: Tono; icono: LucideIcon }> = {
    por_enviar: { texto: "Se envía al cerrar", tono: "info", icono: Clock },
    pendiente: { texto: "Pendiente", tono: "warning", icono: Clock },
    registrada: { texto: "Clave registrada en Argos", tono: "success", icono: CircleCheck },
    error: { texto: "Error", tono: "error", icono: TriangleAlert },
    descartada: { texto: "Descartada", tono: "neutral", icono: CircleSlash },
};

/** Serie o MAC de un equipo, para leer. */
function identificador(e: { serie?: string | undefined; mac?: string | undefined }): string {
    return e.serie ?? e.mac ?? "—";
}

export function ClavesEquipoOrden({ ordenId }: { ordenId: number }) {
    const lectura = useLectura((signal) => resolver(api().GET("/api/v1/ordenes/{id}/claves-equipo", { params: { path: { id: ordenId } }, signal })));
    return (
        <Tarjeta data-testid="claves-equipo">
            <TarjetaEncabezado>
                <TarjetaTitulo>Claves de los equipos</TarjetaTitulo>
                <TarjetaDescripcion>Iris solo escribe la clave en Argos: nunca la muestra ni la lee de vuelta.</TarjetaDescripcion>
            </TarjetaEncabezado>
            <TarjetaContenido className="grid gap-3">
                {lectura.estado === "cargando" ? (
                    <Esqueleto className="h-12" />
                ) : lectura.estado === "error" ? (
                    <ErrorLectura error={lectura.error} que="las claves de los equipos" reintentar={lectura.reintentar} />
                ) : (
                    <ContenidoClaves ordenId={ordenId} claves={lectura.datos} recargar={() => lectura.refrescar()} />
                )}
            </TarjetaContenido>
        </Tarjeta>
    );
}

function ContenidoClaves({ ordenId, claves, recargar }: { ordenId: number; claves: Claves; recargar: () => Promise<void> }) {
    if (!claves.disponible) {
        return (
            <Aviso tono="neutral" icono={KeyRound} titulo="Anota las claves en Argos">
                Argos aún no recibe desde Iris el usuario y la clave de los equipos del cliente (contrato 0.16.0).
            </Aviso>
        );
    }
    const equipos = claves.equipos ?? [];
    if (equipos.length === 0) {
        return claves.omision ? (
            <Aviso tono="neutral" icono={SkipForward} titulo="El técnico saltó el paso">
                {MOTIVOS[claves.omision.motivo]}
                {claves.omision.detalle ? `: ${claves.omision.detalle}` : "."} {formatearFecha(claves.omision.ocurridoEn)}
            </Aviso>
        ) : (
            <p className="text-sm text-muted-foreground">El técnico aún no anota claves en esta orden.</p>
        );
    }
    return (
        <ul className="divide-y divide-separador" aria-label="Claves de los equipos">
            {equipos.map((k) => (
                <FilaClave key={k.id} ordenId={ordenId} clave={k} recargar={recargar} />
            ))}
        </ul>
    );
}

function FilaClave({ ordenId, clave: k, recargar }: { ordenId: number; clave: Clave; recargar: () => Promise<void> }) {
    const { puede } = useSesion();
    const estado = ESTADOS[k.estado];
    const clave = useRef(nuevaClaveIdempotencia());
    const [reintentando, setReintentando] = useState(false);
    const [errorReintento, setErrorReintento] = useState<unknown>(null);
    const [reemplazando, setReemplazando] = useState(false);
    const puedeReintentar = k.reintentable && puede(["integraciones.reintentar"]);
    const puedeReemplazar = k.reemplazable && puede(["ordenes.reemplazar_clave_equipo"]);

    async function reintentar() {
        setReintentando(true);
        setErrorReintento(null);
        try {
            await resolver(
                api().POST("/api/v1/integraciones/pendientes/{id}/reintentar", {
                    params: { path: { id: k.pendienteId }, header: { "Idempotency-Key": clave.current } },
                    body: { version: k.version },
                }),
            );
            clave.current = nuevaClaveIdempotencia();
            avisar({ tono: "info", titulo: "Reintento enviado a Argos" });
            await recargar();
        } catch (e) {
            clave.current = claveTrasError(e, clave.current);
            setErrorReintento(e);
        } finally {
            setReintentando(false);
        }
    }

    return (
        <li className="grid gap-2 py-3 first:pt-0 last:pb-0" data-clave={k.rol} data-estado={k.estado}>
            <div className="flex flex-wrap items-center gap-2">
                <KeyRound aria-hidden className="size-4 text-muted-foreground" />
                <span className="font-medium">{ROLES[k.rol]}</span>
                <span className="font-mono text-sm break-all text-muted-foreground">{identificador(k)}</span>
                {k.conUsuario ? <InsigniaEstado tono="neutral" icono={UserRound} texto="Con usuario" /> : null}
                <InsigniaEstado tono={estado.tono} icono={estado.icono} texto={estado.texto} className="ml-auto" />
            </div>
            {k.reemplaza ? <p className="text-xs text-muted-foreground">Reemplaza en Argos a {identificador(k.reemplaza)}.</p> : null}
            {k.estado === "error" ? (
                <div className="grid gap-2" data-testid="error-clave">
                    <p className="text-sm text-error">
                        {k.codigo ? <span className="font-mono text-xs">{k.codigo} · </span> : null}
                        {k.detalle ?? "Argos no la aceptó."}
                    </p>
                    {k.actual ? (
                        <p className="text-sm text-muted-foreground">
                            Argos tiene en ese rol: <span className="font-mono">{identificador(k.actual)}</span>
                        </p>
                    ) : null}
                    {puedeReintentar || puedeReemplazar ? (
                        <div className="flex flex-wrap items-center gap-2">
                            {puedeReintentar ? (
                                <Boton variante="secundario" tamano="sm" onClick={() => void reintentar()} disabled={reintentando}>
                                    <RotateCw aria-hidden />
                                    {reintentando ? "Reintentando…" : "Reintentar"}
                                </Boton>
                            ) : null}
                            {puedeReemplazar ? (
                                <Boton variante="contorno" tamano="sm" onClick={() => setReemplazando(true)}>
                                    <Replace aria-hidden />
                                    Reemplazar equipo
                                </Boton>
                            ) : null}
                        </div>
                    ) : null}
                    {errorReintento ? (
                        <Aviso tono="error" titulo="No se pudo reintentar">
                            {[mensajeDeError(errorReintento).titulo, mensajeDeError(errorReintento).detalle].filter(Boolean).join(". ")}
                        </Aviso>
                    ) : null}
                </div>
            ) : null}
            {k.actual ? (
                <AccionMotivoModal
                    open={reemplazando}
                    onOpenChange={setReemplazando}
                    icono={Replace}
                    titulo="¿Reemplazar el equipo en Argos?"
                    resumen={[
                        { etiqueta: "Equipo", valor: ROLES[k.rol] },
                        { etiqueta: "Argos tiene", valor: <span className="font-mono break-all">{identificador(k.actual)}</span> },
                        { etiqueta: "Queda", valor: <span className="font-mono break-all">{identificador(k)}</span> },
                    ]}
                    efecto="Argos cambia el aparato de ese rol por el que anotó el técnico y le pone la clave nueva. No se deshace desde Iris."
                    confirmar="Reemplazar equipo"
                    textoOcupado="Reemplazando…"
                    etiqueta="Motivo"
                    placeholder="Por qué se reemplaza (p. ej., el técnico cambió el router)"
                    minimo={3}
                    maximo={500}
                    ejecutar={async (motivo, claveIdempotencia) => {
                        await resolver(
                            api().POST("/api/v1/ordenes/{id}/claves-equipo/{clave}/reemplazar", {
                                params: { path: { id: ordenId, clave: k.pendienteId }, header: { "Idempotency-Key": claveIdempotencia } },
                                body: { version: k.version, motivo },
                            }),
                        );
                        avisar({ titulo: "Clave reenviada a Argos con el reemplazo" });
                        await recargar();
                    }}
                />
            ) : null}
        </li>
    );
}
