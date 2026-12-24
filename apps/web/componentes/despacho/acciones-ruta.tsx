"use client";

import { Aviso, Boton, ConfirmacionModal } from "@iris/ui";
import { CircleAlert, House, RotateCw, Sparkles } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, resolver } from "@/lib/api/cliente";
import { mensajeDeError } from "@/lib/api/errores";
import { horaDe, type Dia } from "@/lib/despacho/fechas";
import { entradaProponer, errorDeRuta, MOTIVOS_MOTOR, rutasDelDia, type Ruta, type RutaDetalle } from "@/lib/despacho/rutas";
import { useEmpresaPantalla } from "@/lib/empresa-pantalla";
import { useClaveIdempotencia } from "@/lib/idempotencia";

/** Lo que se pide sobre la ruta de un técnico: proponerla (o reordenarla) o publicar el borrador. */
export type PeticionRuta =
    | {
          accion: "proponer";
          /** Versión del borrador que se está viendo; sin ella, la del que haya al proponer. */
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
export const ESPERA_PUBLICAR_MS = 1_000;

type Opciones = {
    tecnicoId: number;
    nombre: string;
    dia: Dia;
    alHecho: (r: RutaDetalle, texto: string) => void | Promise<void>;
    /** Lo leído al pulsar «Recargar»: las rutas del técnico y el detalle de la que se trabaja. */
    alRecargar: (suyas: Ruta[], detalle: RutaDetalle | null) => void | Promise<void>;
    /** Antes de proponer se encontró un borrador ordenado a mano: entra a la pantalla mientras se confirma. */
    alEncontrar: (suyas: Ruta[]) => void;
};

/**
 * Proponer, reordenar y publicar la ruta de un técnico, con su `Idempotency-Key`, su confirmación y su
 * error. Lo comparten el despacho y el Mapa: la lógica está una sola vez.
 *
 * Proponer siempre rehace el borrador del día, se esté viendo o no. Por eso se vuelven a leer las rutas
 * justo antes: va la `version` del que haya (si cambia después, 409) y, si alguien ordenó sus paradas a
 * mano, se confirma antes de borrarlo.
 *
 * Nada se escribe ni se muestra si la empresa elegida ya no es la de la pantalla.
 */
export function useAccionesRuta({ tecnicoId, nombre, dia, alHecho, alRecargar, alEncontrar }: Opciones) {
    const [error, setError] = useState<ErrorAccion | null>(null);
    const [enviando, setEnviando] = useState(false);
    const [porConfirmar, setPorConfirmar] = useState<PeticionRuta | null>(null);
    const [recienPropuesta, setRecienPropuesta] = useState(false);
    const clave = useClaveIdempotencia();
    const anterior = useRef("");
    const empresa = useEmpresaPantalla();
    const montado = useRef(true);
    useEffect(() => {
        montado.current = true;
        return () => {
            montado.current = false;
        };
    }, []);

    useEffect(() => {
        if (!recienPropuesta) return;
        const t = setTimeout(() => setRecienPropuesta(false), ESPERA_PUBLICAR_MS);
        return () => clearTimeout(t);
    }, [recienPropuesta]);

    const leerSuyas = async () => (await resolver(api().GET("/api/v1/rutas", { params: { query: { fecha: dia, tecnicoId } } }))).data ?? [];

    async function ejecutar(p: PeticionRuta): Promise<void> {
        if (p.accion === "publicar") return enviar(p);
        setError(null);
        setEnviando(true);
        let borrador: Ruta | null;
        try {
            const suyas = await leerSuyas();
            // Salió de la ruta o cambió de empresa mientras se leía: ni se propone ni se pregunta.
            if (!montado.current || !empresa.vigente()) {
                setEnviando(false);
                return;
            }
            borrador = rutasDelDia(suyas).borrador;
            // Con otra versión que la que se ve, la API responde 409 y no se pierde nada: no hace falta preguntar.
            const loBorraria = borrador?.modo === "manual" && (p.version === undefined || p.version === borrador.version) && !(p.ordenIds && p.desde === borrador.id);
            if (borrador && loBorraria && !p.confirmada) {
                setPorConfirmar({ ...p, version: borrador.version, confirmada: true });
                alEncontrar(suyas);
                setEnviando(false);
                return;
            }
        } catch (e) {
            setError({ causa: e, peticion: p });
            setEnviando(false);
            return;
        }
        await enviar({ ...p, version: p.version ?? borrador?.version });
    }

    async function enviar(p: PeticionRuta): Promise<void> {
        // También al publicar o al confirmar el modal: pudo cambiar desde que se abrió.
        if (!empresa.vigente()) {
            setEnviando(false);
            return;
        }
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
                    ? await resolver(api().POST("/api/v1/rutas/{id}/publicar", { params: { ...params, path: { id: p.rutaId } }, body: { version: p.version }, headers: empresa.cabeceras }))
                    : await resolver(api().POST("/api/v1/rutas/proponer", { params, body: entradaProponer({ tecnicoId, fecha: dia, ...p }), headers: empresa.cabeceras }));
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
            const suyas = await leerSuyas();
            const { borrador: b, publicada } = rutasDelDia(suyas);
            const ruta = b ?? publicada;
            const detalle = ruta ? await resolver(api().GET("/api/v1/rutas/{id}", { params: { path: { id: ruta.id } } })) : null;
            if (!montado.current || !empresa.vigente()) return;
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
    // Sin la versión vieja ni lo ya confirmado: manda el borrador que haya ahora.
    if (e.accion === "repetir" && peticion.accion === "proponer") botones.push(boton("Proponer con las de ahora", <RotateCw />, () => void ejecutar({ ...peticion, version: undefined, confirmada: false })));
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
