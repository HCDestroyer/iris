"use client";

import { Aviso, Boton, ConfirmacionModal } from "@iris/ui";
import { CircleAlert, House, RotateCw, Sparkles } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, resolver } from "@/lib/api/cliente";
import { mensajeDeError } from "@/lib/api/errores";
import { horaDe, type Dia } from "@/lib/despacho/fechas";
import { entradaProponer, errorDeRuta, MOTIVOS_MOTOR, rutasDelDia, type Ruta, type RutaDetalle } from "@/lib/despacho/rutas";
import { useClaveIdempotencia } from "@/lib/idempotencia";

/** Lo que se pide sobre la ruta de un técnico: proponerla (o reordenarla) o publicar el borrador. */
export type PeticionRuta =
    | {
          accion: "proponer";
          /** Versión del borrador leída en el detalle; sin ella, la de la lista. */
          version?: number | undefined;
          ordenIds?: number[] | undefined;
          salida?: Ruta["salida"] | undefined;
          /** Ruta de la que sale `ordenIds`. */
          desde?: number | undefined;
          /** Ya se confirmó reemplazar el orden puesto a mano. */
          confirmada?: boolean;
      }
    | { accion: "publicar"; rutaId: number; version: number };

/** El aviso lleva sus botones debajo: al lado, en la columna del Mapa, no dejan sitio al texto. */
export const BOTONES_DEBAJO = "sm:flex-col sm:items-stretch";

type ErrorAccion = { causa: unknown; peticion: PeticionRuta | null };

/** Tras proponer, «Publicar» espera este tiempo: no puede recibir el segundo toque de «Volver a proponer». */
const ESPERA_PUBLICAR_MS = 1_000;

type Opciones = {
    tecnicoId: number;
    nombre: string;
    dia: Dia;
    /**
     * El borrador del día, se esté viendo o no: proponer siempre lo rehace, así que siempre va su
     * `version` (si otra persona lo cambió, 409) y, si su orden se puso a mano, se confirma antes.
     */
    borrador: Ruta | null;
    alHecho: (r: RutaDetalle, texto: string) => void | Promise<void>;
    /** Lo leído al pulsar «Recargar»: las rutas del técnico y el detalle de la que se trabaja. */
    alRecargar: (suyas: Ruta[], detalle: RutaDetalle | null) => void | Promise<void>;
};

/**
 * Proponer, reordenar y publicar la ruta de un técnico, con su `Idempotency-Key`, su confirmación y su
 * error. Lo comparten el despacho y el Mapa: la lógica está una sola vez.
 */
export function useAccionesRuta({ tecnicoId, nombre, dia, borrador, alHecho, alRecargar }: Opciones) {
    const [error, setError] = useState<ErrorAccion | null>(null);
    const [enviando, setEnviando] = useState(false);
    const [porConfirmar, setPorConfirmar] = useState<PeticionRuta | null>(null);
    const [recienPropuesta, setRecienPropuesta] = useState(false);
    const clave = useClaveIdempotencia();
    const anterior = useRef("");

    useEffect(() => {
        if (!recienPropuesta) return;
        const t = setTimeout(() => setRecienPropuesta(false), ESPERA_PUBLICAR_MS);
        return () => clearTimeout(t);
    }, [recienPropuesta]);

    async function ejecutar(pedida: PeticionRuta): Promise<void> {
        const p: PeticionRuta = pedida.accion === "proponer" ? { ...pedida, version: pedida.version ?? borrador?.version } : pedida;
        // Reordenar el propio borrador conserva lo puesto a mano; cualquier otra propuesta lo borra.
        if (p.accion === "proponer" && borrador?.modo === "manual" && !p.confirmada && !(p.ordenIds && p.desde === borrador.id)) {
            setPorConfirmar({ ...p, confirmada: true });
            return;
        }
        await enviar(p);
    }

    async function enviar(p: PeticionRuta): Promise<void> {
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
            if (p.accion === "proponer") setRecienPropuesta(true);
            await alHecho(r, p.accion === "publicar" ? `Ruta de ${nombre} publicada: el técnico ya la ve.` : p.ordenIds ? "Orden de las paradas actualizado." : `Ruta de ${nombre} propuesta.`);
        } catch (e) {
            clave.trasError(e);
            setError({ causa: e, peticion: p });
        } finally {
            setEnviando(false);
        }
    }

    /** Vuelve a leer a la vista: si no se puede, lo dice y ofrece intentarlo otra vez. */
    async function recargar(): Promise<void> {
        setEnviando(true);
        try {
            const suyas = (await resolver(api().GET("/api/v1/rutas", { params: { query: { fecha: dia, tecnicoId } } }))).data ?? [];
            const { borrador: b, publicada } = rutasDelDia(suyas);
            const ruta = b ?? publicada;
            const detalle = ruta ? await resolver(api().GET("/api/v1/rutas/{id}", { params: { path: { id: ruta.id } } })) : null;
            await alRecargar(suyas, detalle);
            setError(null);
        } catch (e) {
            setError({ causa: e, peticion: null });
        } finally {
            setEnviando(false);
        }
    }

    const confirmacion = (
        // Nivel 1 en rojo y no 2: la API no guarda un motivo al proponer.
        <ConfirmacionModal
            open={porConfirmar !== null}
            onOpenChange={(abierto) => !abierto && setPorConfirmar(null)}
            titulo="¿Reemplazar el orden puesto a mano?"
            descripcion={`La propuesta de ${nombre} tiene un orden que alguien puso a mano.`}
            efecto="Al proponerla otra vez, ese orden se pierde. La ruta publicada no cambia."
            confirmar="Reemplazar el orden"
            peligro
            ejecutar={() => {
                const p = porConfirmar;
                setPorConfirmar(null);
                if (p) void enviar(p);
            }}
        />
    );

    return { ejecutar, recargar, enviando, error, recienPropuesta, confirmacion };
}

/** Aviso del error de una acción sobre la ruta, con lo que se puede hacer desde ahí mismo. */
export function AvisoErrorRuta({
    error,
    ocupado,
    recargar,
    ejecutar,
    ponerBase,
}: {
    error: ErrorAccion | null;
    ocupado: boolean;
    recargar: () => Promise<void>;
    ejecutar: (p: PeticionRuta) => Promise<void>;
    /** Sin él (no puede editar fichas), el aviso no ofrece el botón. */
    ponerBase?: (() => void) | undefined;
}) {
    if (!error) return null;
    const { peticion, causa } = error;
    const boton = (texto: string, icono: ReactNode, alPresionar: () => void) => (
        <Boton key={texto} variante="secundario" tamano="sm" disabled={ocupado} onClick={alPresionar}>
            {icono}
            {texto}
        </Boton>
    );
    if (!peticion) {
        const m = mensajeDeError(causa);
        return (
            <Aviso tono="error" titulo="No se pudo recargar la ruta" className={BOTONES_DEBAJO} data-testid="error-ruta" accion={boton("Reintentar", <RotateCw />, () => void recargar())}>
                {[m.titulo, m.detalle].filter(Boolean).join(". ")}
            </Aviso>
        );
    }
    const e = errorDeRuta(causa, peticion.accion === "proponer" ? peticion.salida : undefined);
    const botones: ReactNode[] = [];
    if (e.accion === "recargar") botones.push(boton("Recargar", <RotateCw />, () => void recargar()));
    // Sin la versión vieja: se toma la del borrador que se ve ahora.
    if (e.accion === "repetir" && peticion.accion === "proponer") botones.push(boton("Proponer con las de ahora", <RotateCw />, () => void ejecutar({ ...peticion, version: undefined })));
    if (e.accion === "decidir_o_poner_base" && ponerBase) botones.push(boton("Poner la bodega", <House />, ponerBase));
    if ((e.accion === "decidir" || e.accion === "decidir_o_poner_base") && peticion.accion === "proponer") {
        botones.push(boton("Que decida Iris", <Sparkles />, () => void ejecutar({ ...peticion, salida: "auto" })));
    }
    return (
        <Aviso tono={e.tono} titulo={e.titulo} className={BOTONES_DEBAJO} data-testid="error-ruta" {...(botones.length > 0 ? { accion: <span className="flex flex-wrap gap-2">{botones}</span> } : {})}>
            {e.detalle}
        </Aviso>
    );
}

/**
 * Lo que hay que saber de la ruta antes de fiarse de ella: desactualizada, tiempos aproximados o fuera
 * del turno. `proponer` va dentro del aviso de desactualizada, lejos de «Publicar».
 */
export function AvisosRuta({ ruta: d, proponer }: { ruta: RutaDetalle; proponer?: ReactNode }) {
    return (
        <>
            {d.desactualizada ? (
                <Aviso tono="warning" titulo="La ruta quedó desactualizada" data-testid="ruta-desactualizada" className={BOTONES_DEBAJO} {...(proponer ? { accion: proponer } : {})}>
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
