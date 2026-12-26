"use client";

import { Aviso, Boton, InsigniaEstado } from "@iris/ui";
import { Headset, Mail, MapPin, Phone, RotateCw, Search, Server } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { BotonVincularArgos } from "@/componentes/integraciones/abrir-argos";
import { PERMISO_ABRIR_ARGOS } from "@/lib/asistente/permisos";
import { telefonos as partirTelefonos, type Telefono } from "@/lib/datos/telefono";
import type { ServicioLinea } from "@/lib/datos/servicio";
import { AVISO_SOLO_ATENCION, errorExterno, lineaExterna, textoEspera, type FichaDirectorio, type ServicioDirectorio } from "@/lib/directorio/directorio";
import { useSesion } from "@/lib/sesion";
import { LineaServicio } from "./linea-servicio";

/*
 * Piezas de un cliente de otro servidor Argos (contrato con Argos 0.20.0 §16) que comparten el Directorio
 * (`componentes/directorio`), «Nuevo ticket» y la ficha del ticket. Solo atención.
 */

/** Etiqueta del servidor al que pertenece el cliente. */
export function InsigniaServidor({ nombre }: { nombre: string }) {
    return <InsigniaEstado tono="neutral" icono={Server} texto={nombre} title="Cliente de otro servidor Argos" data-servidor={nombre} className="max-w-full border-border bg-card" />;
}

export function InsigniaSoloAtencion() {
    return <InsigniaEstado tono="info" icono={Headset} texto="Solo atención" />;
}

export function AvisoSoloAtencion() {
    return <Aviso tono="info" titulo={<span className="font-normal text-foreground">{AVISO_SOLO_ATENCION}</span>} data-testid="aviso-solo-atencion" />;
}

/** Cuenta atrás tras un 429: mientras corre, no se puede volver a pedir. */
export function useEspera(): { segundos: number; esperar: (segundos: number) => void } {
    const [hasta, setHasta] = useState(0);
    const [ahora, setAhora] = useState(0);
    useEffect(() => {
        if (hasta === 0) return undefined;
        const t = setInterval(() => {
            const n = Date.now();
            setAhora(n);
            if (n >= hasta) setHasta(0);
        }, 1000);
        return () => clearInterval(t);
    }, [hasta]);
    const esperar = useCallback((segundos: number) => {
        const n = Date.now();
        setAhora(n);
        setHasta(n + segundos * 1000);
    }, []);
    return { segundos: hasta > ahora ? Math.ceil((hasta - ahora) / 1000) : 0, esperar };
}

/** El error de la API con lo que se puede hacer: «Reintentar» (con espera tras un 429) o vincular el usuario. */
export function ErrorDirectorio({ error, titulo, espera, reintentar }: { error: unknown; titulo: string; espera: number; reintentar: () => void }) {
    const { puede } = useSesion();
    const e = errorExterno(error);
    return (
        <Aviso
            tono={e.espera ? "warning" : "error"}
            titulo={titulo}
            data-testid="error-directorio"
            accion={
                e.reintentable || e.sinVinculo ? (
                    <Boton variante="secundario" tamano="sm" disabled={espera > 0} onClick={reintentar}>
                        <RotateCw />
                        {espera > 0 ? `Reintentar en ${textoEspera(espera)}` : "Reintentar"}
                    </Boton>
                ) : undefined
            }
        >
            {e.detalle ?? e.titulo}
            {e.sinVinculo && puede([PERMISO_ABRIR_ARGOS]) ? <BotonVincularArgos className="mt-2" /> : null}
        </Aviso>
    );
}

export function Linea({ icono: Icono, children }: { icono: typeof Phone; children: ReactNode }) {
    return (
        <span className="inline-flex min-w-0 items-start gap-1.5 text-muted-foreground">
            <Icono aria-hidden className="mt-[0.1875rem] size-3.5 shrink-0" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
        </span>
    );
}

/** Los datos de un cliente de otro servidor, igual al elegirlo y en la ficha del ticket. */
export function DatosExternos({
    nombre,
    servidor,
    codigo,
    empresa,
    telefonos,
    correo,
    direccion,
    servicio,
}: {
    nombre: string;
    servidor: string;
    codigo: string | null;
    empresa: string;
    telefonos: readonly Telefono[];
    correo: string | null;
    /** La dirección leída en vivo, o el botón para leerla. */
    direccion?: ReactNode;
    servicio: ServicioLinea | null;
}) {
    return (
        <div className="grid gap-2 rounded-xl border bg-elevated p-3.5 text-sm" data-testid="cliente-externo">
            <span className="min-w-0 text-base font-semibold break-words">{nombre}</span>
            <div className="flex flex-wrap gap-2">
                <InsigniaServidor nombre={servidor} />
                <InsigniaSoloAtencion />
            </div>
            <span className="break-words text-muted-foreground">
                {codigo ? <span className="font-mono text-xs">{codigo}</span> : null}
                {codigo ? " · " : null}
                {empresa}
            </span>
            {telefonos.length > 0 || correo ? (
                <span className="flex flex-wrap gap-x-4 gap-y-1">
                    {telefonos.map((t) => (
                        <Linea key={`${t.tipo}:${t.original}`} icono={Phone}>
                            <span className="sr-only">Teléfono </span>
                            <span className="tabular-nums">{t.mostrar}</span>
                        </Linea>
                    ))}
                    {correo ? (
                        <Linea icono={Mail}>
                            <span className="sr-only">Correo </span>
                            {correo}
                        </Linea>
                    ) : null}
                </span>
            ) : null}
            {direccion}
            {servicio ? (
                <div className="rounded-xl border bg-card px-3 py-2.5" data-testid="servicio-externo">
                    <LineaServicio servicio={servicio} />
                </div>
            ) : null}
        </div>
    );
}

/** La dirección y la referencia leídas en vivo. */
export function DireccionEnVivo({ direccion, referencia }: { direccion: string | null; referencia: string | null }) {
    return (
        <span data-testid="direccion-externa">
            <Linea icono={MapPin}>
                <span className="sr-only">Dirección </span>
                {direccion ?? "Su servidor no tiene la dirección"}
                {referencia ? <span className="block">Referencia: {referencia}</span> : null}
            </Linea>
        </span>
    );
}

/** El cliente que se eligió en el Directorio, en «Nuevo ticket». Para cambiarlo se vuelve allá. */
export function ExternoElegido({ ficha: f, servicio, error }: { ficha: FichaDirectorio; servicio: ServicioDirectorio | null; error: string | undefined }) {
    return (
        <div className="grid gap-3">
            <DatosExternos
                nombre={f.nombre}
                servidor={f.servidorNombre}
                codigo={f.codigo}
                empresa={f.empresa.nombre}
                telefonos={[...partirTelefonos("movil", f.movil), ...partirTelefonos("telefono", f.telefono)]}
                correo={f.correo}
                direccion={<DireccionEnVivo direccion={f.direccion} referencia={f.referencia} />}
                servicio={servicio ? lineaExterna(servicio) : null}
            />
            {error ? (
                <p role="alert" className="text-sm text-error">
                    {error}
                </p>
            ) : null}
            <AvisoSoloAtencion />
            <CambiarEnDirectorio texto="Cambiar cliente" />
        </div>
    );
}

export function CambiarEnDirectorio({ texto }: { texto: string }) {
    return (
        <Boton asChild variante="secundario" className="justify-self-start">
            <Link href="/directorio">
                <Search />
                {texto}
            </Link>
        </Boton>
    );
}
