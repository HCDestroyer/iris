"use client";

import { Aviso, Boton } from "@iris/ui";
import { CircleAlert, House, RotateCw } from "lucide-react";
import { useRef, useState } from "react";
import { api, resolver } from "@/lib/api/cliente";
import { horaDe, type Dia } from "@/lib/despacho/fechas";
import { entradaProponer, errorDeRuta, MOTIVOS_MOTOR, type Ruta, type RutaDetalle } from "@/lib/despacho/rutas";
import { useClaveIdempotencia } from "@/lib/idempotencia";

/** Lo que se pide sobre la ruta de un técnico: proponerla (o reordenarla) o publicar el borrador. */
export type PeticionRuta =
    | { accion: "proponer"; version?: number | undefined; ordenIds?: number[] | undefined; salida?: Ruta["salida"] | undefined }
    | { accion: "publicar"; rutaId: number; version: number };

/**
 * Proponer, reordenar y publicar la ruta de un técnico, con su `Idempotency-Key` y su error. Lo
 * comparten el despacho y el Mapa: la lógica está una sola vez.
 */
export function useAccionesRuta({ tecnicoId, nombre, dia, alHecho }: { tecnicoId: number; nombre: string; dia: Dia; alHecho: (r: RutaDetalle, texto: string) => void | Promise<void> }) {
    const [error, setError] = useState<{ causa: unknown; peticion: PeticionRuta } | null>(null);
    const [enviando, setEnviando] = useState(false);
    const clave = useClaveIdempotencia();
    const anterior = useRef("");

    async function ejecutar(p: PeticionRuta): Promise<void> {
        // La misma clave solo repite lo mismo: otra petición (otra salida, otro orden) lleva la suya.
        const huella = JSON.stringify(p);
        if (anterior.current !== huella) clave.renovar();
        anterior.current = huella;
        setError(null);
        setEnviando(true);
        try {
            const params = { header: { "Idempotency-Key": clave.actual() } };
            const r: RutaDetalle =
                p.accion === "publicar"
                    ? await resolver(api().POST("/api/v1/rutas/{id}/publicar", { params: { ...params, path: { id: p.rutaId } }, body: { version: p.version } }))
                    : await resolver(api().POST("/api/v1/rutas/proponer", { params, body: entradaProponer({ tecnicoId, fecha: dia, ...p }) }));
            clave.renovar();
            await alHecho(r, p.accion === "publicar" ? `Ruta de ${nombre} publicada: el técnico ya la ve.` : p.ordenIds ? "Orden de las paradas actualizado." : `Ruta de ${nombre} propuesta.`);
        } catch (e) {
            clave.trasError(e);
            setError({ causa: e, peticion: p });
        } finally {
            setEnviando(false);
        }
    }

    return { ejecutar, enviando, error, limpiarError: () => setError(null) };
}

/** Aviso del error de una acción sobre la ruta, con lo que se puede hacer (recargar, repetir, poner la bodega). */
export function AvisoErrorRuta({
    error,
    recargar,
    repetir,
    ponerBase,
}: {
    error: { causa: unknown; peticion: PeticionRuta } | null;
    recargar: () => void;
    repetir: (p: PeticionRuta) => void;
    /** Sin él (no puede editar fichas), el aviso no ofrece el botón. */
    ponerBase?: (() => void) | undefined;
}) {
    if (!error) return null;
    const { peticion } = error;
    const e = errorDeRuta(error.causa, peticion.accion === "proponer" ? peticion.salida : undefined);
    const boton =
        e.accion === "recargar" ? (
            <Boton variante="secundario" tamano="sm" onClick={recargar}>
                <RotateCw />
                Recargar
            </Boton>
        ) : e.accion === "repetir" ? (
            <Boton variante="secundario" tamano="sm" onClick={() => repetir(peticion)}>
                <RotateCw />
                Volver a proponer
            </Boton>
        ) : e.accion === "poner_base" && ponerBase ? (
            <Boton variante="secundario" tamano="sm" onClick={ponerBase}>
                <House />
                Poner la bodega
            </Boton>
        ) : null;
    return (
        <Aviso tono={e.tono} titulo={e.titulo} data-testid="error-ruta" {...(boton ? { accion: boton } : {})}>
            {e.detalle}
        </Aviso>
    );
}

/** Lo que hay que saber de la ruta antes de fiarse de ella: desactualizada, tiempos aproximados o fuera del turno. */
export function AvisosRuta({ ruta: d }: { ruta: RutaDetalle }) {
    return (
        <>
            {d.desactualizada ? (
                <Aviso tono="warning" titulo="La ruta quedó desactualizada" data-testid="ruta-desactualizada">
                    {d.motivoDesactualizada ?? "Una orden cambió de técnico o de hora después de proponerla."}{" "}
                    {d.estado === "borrador" ? "Vuelve a proponerla para poder publicarla." : "El técnico sigue con esta ruta hasta que publiques otra."}
                </Aviso>
            ) : null}
            {d.degradada ? (
                <Aviso tono="warning" icono={CircleAlert} titulo="Tiempos aproximados" data-testid="ruta-degradada">
                    Se calculó sin el servicio de rutas{d.motivoMotor ? ` (${MOTIVOS_MOTOR[d.motivoMotor]})` : ""}: distancias en línea recta, el trazo no sigue las calles.
                </Aviso>
            ) : null}
            {d.excedeTurno ? (
                <Aviso tono="warning" titulo="La ruta termina después del turno">
                    {d.finTurno ? `El turno termina a las ${horaDe(d.finTurno)}.` : null}
                </Aviso>
            ) : null}
        </>
    );
}
