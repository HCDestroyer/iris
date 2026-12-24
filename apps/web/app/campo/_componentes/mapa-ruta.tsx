"use client";

import type { OrdenVista } from "@iris/sync";
import { direccionCampo, nombreCliente, rutaMapa, textoDistancia, type ParadaMapa, type PuntoMapa } from "@iris/sync/campo";
import { Boton, BotonManual, Cargando, cn, EstadoVacio, InsigniaEstado } from "@iris/ui";
import { ArrowUp, CalendarX, Check, CircleCheck, ChevronDown, ChevronLeft, CircleX, Clock, Info, LocateFixed, MapPin, MapPinOff, Maximize, Navigation, Route, TriangleAlert, WifiOff, X, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode, type RefObject } from "react";
import { horaCorta, ventanaCita } from "@/lib/campo/fechas";
import { enlaceComoLlegar } from "@/lib/campo/gps";
import { avisosMapa, manejoParada, resumenRuta, textoEstadoParada, textoTermina, type AvisoMapa } from "@/lib/campo/mapa";
import { TIPOS_ORDEN } from "@/lib/campo/textos";
import { claveManualCampo } from "@/lib/manual/campo";
import { urlDeVista, useCampo } from "./contexto";
import { useAtrasCierraHoja } from "./hoja";
import { LienzoRuta, type EnfoqueMapa, type FalloMapa } from "./mapa-lienzo";
import { useUbicacion } from "./ubicacion";

/*
 * «Mi ruta de hoy» en el mapa (`/campo?vista=mapa`): pantalla completa con las paradas numeradas, el
 * recorrido, dónde está el técnico y, abajo, la hoja con la parada elegida o la lista de todas. Sale
 * de lo guardado en el teléfono (`rutaMapa` de `@iris/sync/campo`): funciona sin señal.
 */

type Parada = ParadaMapa<OrdenVista>;

/** Una ubicación más vieja que esto ya no dice dónde está el técnico. */
const UBICACION_VIGENTE_MS = 15 * 60_000;
/** Deslizar la hoja esto (px) la sube o la baja. */
const DESLIZAR_PX = 32;

/**
 * Dónde está el técnico, solo para dibujarlo: el último punto del turno y, si el permiso ya está
 * dado, una lectura al abrir y al centrar. Nunca pide el permiso, y aquí nada se guarda ni se envía.
 */
function useMiUbicacion() {
    const { estado, envio, posicionSiPermitida } = useUbicacion();
    const [leida, setLeida] = useState<PuntoMapa | null>(null);
    const permitida = estado.permiso === "concedido";
    const leer = useCallback(async () => {
        const p = await posicionSiPermitida();
        if (p) setLeida([p.lon, p.lat]);
        return p !== null;
    }, [posicionSiPermitida]);
    useEffect(() => {
        if (!permitida) return;
        let vigente = true;
        void posicionSiPermitida().then((p) => {
            if (vigente && p) setLeida([p.lon, p.lat]);
        });
        return () => {
            vigente = false;
        };
    }, [permitida, posicionSiPermitida]);
    // En turno llega un punto por minuto: el marcador lo sigue.
    const punto = envio.ultimaPosicion;
    useEffect(() => {
        if (permitida && punto && Date.now() - punto.ms < UBICACION_VIGENTE_MS) {
            const { lat, lon } = punto;
            queueMicrotask(() => setLeida([lon, lat]));
        }
    }, [permitida, punto]);
    return { yo: permitida ? leida : null, permitida, leer };
}

/** Alto de un elemento que cambia con su contenido (lo que la hoja y el encabezado tapan del mapa). */
function useAlto(ref: RefObject<HTMLElement | null>): number {
    const [alto, setAlto] = useState(0);
    useLayoutEffect(() => {
        const el = ref.current;
        if (!el) return;
        const medir = () => setAlto(Math.round(el.getBoundingClientRect().height));
        const observador = new ResizeObserver(medir);
        observador.observe(el);
        return () => observador.disconnect();
    }, [ref]);
    return alto;
}

export function MiRutaMapa({ cargando }: { cargando: boolean }) {
    const { estado, navegar } = useCampo();
    const ruta = useMemo(() => rutaMapa({ ordenes: estado.ordenes, ruta: estado.ruta }), [estado.ordenes, estado.ruta]);
    const { yo, permitida, leer } = useMiUbicacion();
    const [elegidaId, setElegidaId] = useState<number | null>(null);
    const [enLista, setEnLista] = useState(false);
    const [enfoque, setEnfoque] = useState<EnfoqueMapa>({ n: 0, en: "ruta" });
    const [faltanTeselas, setFaltanTeselas] = useState(false);
    const [fallo, setFallo] = useState<FalloMapa | null>(null);
    const superior = useRef<HTMLDivElement>(null);
    const hoja = useRef<HTMLElement>(null);
    const altoSuperior = useAlto(superior);
    const altoHoja = useAlto(hoja);
    const margenes = useMemo(() => ({ arriba: altoSuperior, abajo: altoHoja }), [altoSuperior, altoHoja]);

    // Sin elegir ninguna (o si la elegida ya no está), la tarjeta sigue a la siguiente parada.
    const parada = ruta.paradas.find((p) => p.orden.id === elegidaId) ?? ruta.siguiente;
    const termina = textoTermina(ruta);
    const avisos = avisosMapa({
        ruta,
        enLinea: estado.conexion !== "sin_conexion",
        guardadaEn: estado.ultimaSincronizacion,
        fecha: estado.fecha,
        trazoRetirado: estado.ruta?.trazoRetirado ?? false,
        faltanTeselas: faltanTeselas && fallo === null,
    });

    useAtrasCierraHoja(enLista, () => setEnLista(false));

    const elegir = (p: Parada | undefined) => {
        if (!p) return;
        setElegidaId(p.orden.id);
        setEnLista(false);
        const { punto } = p;
        if (punto) setEnfoque((e) => ({ n: e.n + 1, en: "parada", punto }));
    };
    const verRuta = () => setEnfoque((e) => ({ n: e.n + 1, en: "ruta" }));
    // Un botón: a mi ubicación y, ya en ella (o sin permiso de ubicación), a toda la ruta.
    const irAMi = permitida && enfoque.en !== "yo";
    const centrar = () => {
        if (!irAMi) {
            verRuta();
            return;
        }
        void leer().then((hay) => (hay || yo ? setEnfoque((e) => ({ n: e.n + 1, en: "yo" })) : verRuta()));
    };

    return (
        <section aria-labelledby="titulo-mapa" data-slot="mapa-campo" className="campo-mapa absolute inset-0 overflow-hidden bg-[var(--campo-panel-2)]" style={{ ["--alto-hoja" as string]: `${altoHoja}px` }}>
            <div ref={superior} className="pointer-events-none absolute inset-x-0 top-0 z-20 grid gap-2 px-3.5 pt-[calc(env(safe-area-inset-top)+0.875rem)]">
                <header className="pointer-events-auto flex items-center gap-1 rounded-[var(--iris-radio-isla-grande)] border border-border bg-[var(--campo-panel)] p-1.5 shadow-[var(--campo-sombra-isla)]">
                    <Boton variante="fantasma" aria-label="Volver a Hoy" title="Volver a Hoy" className="size-11 shrink-0 rounded-full p-0 md:size-11 [&_svg]:size-6" onClick={() => navegar({ tipo: "lista" })}>
                        <ChevronLeft aria-hidden />
                    </Boton>
                    <div className="grid min-w-0 flex-1">
                        <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                            <h1 id="titulo-mapa" className="text-base leading-snug font-bold">
                                Mi ruta de hoy
                            </h1>
                            {termina ? <p className="text-[0.8125rem] leading-snug text-muted-foreground tabular-nums">{termina}</p> : null}
                        </div>
                        {estado.fecha !== null ? (
                            <p data-slot="resumen-ruta" className="text-[0.8125rem] leading-snug text-muted-foreground">
                                {resumenRuta(ruta)}
                            </p>
                        ) : null}
                    </div>
                    <BotonManual clave={claveManualCampo({ tipo: "mapa" })} base="/campo/manual" tamano="md" className="size-11 shrink-0 rounded-full p-0 md:size-11" />
                </header>
                <ul role="status" aria-label="Avisos de la ruta" className="flex flex-wrap gap-1.5">
                    {avisos.map((a) => (
                        <AvisoPildora key={a.clave} aviso={a} />
                    ))}
                </ul>
            </div>

            <LienzoRuta
                ruta={ruta}
                yo={yo}
                elegida={parada?.orden.id ?? null}
                alElegir={(id) => elegir(ruta.paradas.find((p) => p.orden.id === id))}
                enfoque={enfoque}
                margenes={margenes}
                alFaltarTeselas={setFaltanTeselas}
                alFallar={setFallo}
                fallo={fallo}
            />

            {fallo === null ? (
                <Boton
                    variante="secundario"
                    aria-label={irAMi ? "Centrar en mi ubicación" : "Ver toda la ruta"}
                    title={irAMi ? "Centrar en mi ubicación" : "Ver toda la ruta"}
                    data-slot="centrar-mapa"
                    className="absolute right-3.5 bottom-[calc(var(--alto-hoja)+1rem)] z-10 size-12 rounded-2xl border border-border bg-[var(--campo-panel)] p-0 shadow-[var(--campo-sombra-isla)] md:size-12 [&_svg]:size-6"
                    onClick={centrar}
                >
                    {irAMi ? <LocateFixed aria-hidden /> : <Maximize aria-hidden />}
                </Boton>
            ) : null}

            <Hoja ref={hoja} abierta={enLista} alCambiar={setEnLista} conLista={ruta.paradas.length > 0}>
                {ruta.paradas.length === 0 ? (
                    cargando ? (
                        <Cargando visible texto="Cargando tus órdenes…" />
                    ) : estado.fecha === null ? (
                        <EstadoVacio icono={CalendarX} titulo="Sin órdenes en el teléfono" descripcion="Conéctate para bajar tus órdenes del día." />
                    ) : (
                        <EstadoVacio icono={CalendarX} titulo="No tienes paradas para hoy" descripcion="Si despacho te asigna una orden, aparecerá aquí." />
                    )
                ) : enLista ? (
                    <ListaParadas ruta={ruta} distanciaM={estado.ruta?.distanciaM ?? null} elegida={parada?.orden.id ?? null} alElegir={elegir} alCerrar={() => setEnLista(false)} />
                ) : (
                    <>
                        {parada ? (
                            <TarjetaParada parada={parada} fueraDeVentana={estado.ruta?.paradas?.find((p) => p.ordenId === parada.orden.id)?.fueraDeVentana ?? false} />
                        ) : (
                            <div className="flex items-center gap-3 py-2" data-slot="ruta-terminada">
                                <CircleCheck aria-hidden className="size-7 shrink-0 text-success" />
                                <p className="grid">
                                    <span className="text-lg font-bold">Terminaste tus paradas de hoy</span>
                                    <span className="text-sm text-muted-foreground">Si despacho te asigna otra, aparecerá aquí.</span>
                                </p>
                            </div>
                        )}
                        <Boton variante="fantasma" tamano="lg" aria-expanded={false} data-slot="ver-paradas" className="w-full rounded-full text-sm font-medium text-muted-foreground" onClick={() => setEnLista(true)}>
                            <ArrowUp aria-hidden />
                            {ruta.paradas.length === 1 ? "Ver la lista" : `Ver las ${ruta.paradas.length} paradas`}
                        </Boton>
                    </>
                )}
            </Hoja>
        </section>
    );
}

const ICONO_AVISO: Record<AvisoMapa["clave"], LucideIcon> = {
    sin_senal: WifiOff,
    otro_dia: TriangleAlert,
    cambio: Route,
    sin_trazo: Route,
    recta: Info,
    sin_ruta: Clock,
    sin_ubicacion: MapPinOff,
    teselas: Info,
};

function AvisoPildora({ aviso }: { aviso: AvisoMapa }) {
    const Icono = ICONO_AVISO[aviso.clave];
    return (
        <li
            data-aviso={aviso.clave}
            className={cn(
                "flex max-w-full items-center gap-1.5 rounded-[1.125rem] border border-border bg-[var(--campo-panel)] px-3 py-1.5 text-xs font-semibold shadow-[var(--campo-sombra)]",
                aviso.tono === "warning" ? "text-warning" : "text-foreground",
            )}
        >
            <Icono aria-hidden className="size-3.5 shrink-0" />
            {aviso.texto}
        </li>
    );
}

/**
 * Hoja fija abajo: no es un diálogo (el mapa de detrás se sigue usando), por eso no usa el `Dialogo`
 * de HeroUI. Se sube o baja deslizando y, sin gesto, con sus botones, Escape o «Atrás».
 */
function Hoja({ ref, abierta, alCambiar, conLista, children }: { ref: RefObject<HTMLElement | null>; abierta: boolean; alCambiar: (abierta: boolean) => void; conLista: boolean; children: ReactNode }) {
    // El dedo (o el ratón) puede terminar fuera de la hoja: el final del gesto se escucha en la ventana.
    const alBajar = (e: PointerEvent) => {
        if (!conLista) return;
        const inicio = e.clientY;
        const terminar = (fin: globalThis.PointerEvent) => {
            window.removeEventListener("pointerup", terminar, true);
            window.removeEventListener("pointercancel", terminar, true);
            if (fin.type !== "pointerup") return;
            const delta = fin.clientY - inicio;
            if (!abierta && delta < -DESLIZAR_PX) alCambiar(true);
            if (abierta && delta > DESLIZAR_PX) alCambiar(false);
        };
        window.addEventListener("pointerup", terminar, true);
        window.addEventListener("pointercancel", terminar, true);
    };
    // El foco pasa a lo que quedó a la vista cuando el botón que se tocó ya no está.
    const previa = useRef(abierta);
    useEffect(() => {
        if (previa.current === abierta) return;
        previa.current = abierta;
        ref.current?.querySelector<HTMLElement>("[data-foco]")?.focus({ preventScroll: true });
    }, [abierta, ref]);
    const gestos = { onPointerDownCapture: alBajar };
    return (
        <section
            ref={ref}
            aria-label={abierta ? "Paradas de tu ruta" : "Parada"}
            data-slot="hoja-mapa"
            data-abierta={abierta}
            onKeyDown={(e) => {
                if (e.key === "Escape" && abierta) alCambiar(false);
            }}
            {...(abierta ? {} : gestos)}
            className={cn(
                "absolute inset-x-0 bottom-0 z-10 flex flex-col rounded-t-[1.75rem] border border-b-0 border-border bg-[var(--campo-panel)] shadow-[var(--campo-sombra-isla)]",
                abierta ? "h-[62%]" : "max-h-[62%] touch-none select-none",
            )}
        >
            <div aria-hidden className={cn("grid shrink-0 place-content-center pt-2.5 pb-3", abierta && "touch-none select-none")} {...(abierta ? gestos : {})}>
                <span className="h-1 w-10 rounded-full bg-border" />
            </div>
            <div className={cn("grid min-h-0 content-start gap-3 px-[1.125rem]", abierta ? "flex-1 grid-rows-[auto_minmax(0,1fr)]" : "overflow-y-auto pb-[calc(0.5rem+env(safe-area-inset-bottom))]")}>{children}</div>
        </section>
    );
}

/** Ventana acordada («Cita 10:00–12:00») o la hora de la cita. */
function textoCita(orden: OrdenVista): string | null {
    const cita = ventanaCita(orden.cita) ?? horaCorta(orden.cita?.inicio ?? orden.programadaInicio);
    return cita ? `Cita ${cita}` : null;
}

function TarjetaParada({ parada, fueraDeVentana }: { parada: Parada; fueraDeVentana: boolean }) {
    const { navegar } = useCampo();
    const { orden, estado } = parada;
    const manejo = manejoParada(parada);
    const cita = textoCita(orden);
    const comoLlegar = estado === "hecha" ? null : enlaceComoLlegar(orden.lat ?? orden.cliente?.lat ?? null, orden.lon ?? orden.cliente?.lon ?? null, orden.direccion);
    const tarde = fueraDeVentana && manejo !== null;
    return (
        <div className="grid gap-3" data-slot="tarjeta-parada">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <InsigniaEstado
                    tono={estado === "hecha" ? (orden.estado === "fallida" ? "neutral" : "success") : "info"}
                    icono={estado === "hecha" ? (orden.estado === "fallida" ? CircleX : CircleCheck) : estado === "siguiente" ? Navigation : MapPin}
                    texto={textoEstadoParada(parada)}
                />
                {cita ? <InsigniaEstado tono={estado === "hecha" ? "neutral" : tarde ? "error" : "warning"} icono={Clock} texto={cita} /> : null}
            </div>
            <div className="grid gap-0.5">
                <h2 data-foco tabIndex={-1} className="text-xl leading-tight font-bold outline-none focus-visible:outline-none!">
                    {nombreCliente(orden)}
                </h2>
                <p className="line-clamp-2 text-sm text-muted-foreground">{[TIPOS_ORDEN[orden.tipo], direccionCampo(orden.direccion)].filter(Boolean).join(" · ")}</p>
            </div>
            {manejo ? (
                <p className="flex flex-wrap items-baseline gap-x-2.5" data-slot="manejo">
                    {manejo.tiempo ? (
                        <span className="text-lg font-bold">
                            {manejo.tiempo}
                            <span className="sr-only"> de manejo</span>
                        </span>
                    ) : null}
                    <span className="text-sm text-muted-foreground">{manejo.detalle}</span>
                </p>
            ) : null}
            {tarde ? (
                <p className="flex items-center gap-1.5 text-sm font-medium text-error">
                    <TriangleAlert aria-hidden className="size-4 shrink-0" />
                    Llegarías después de la hora acordada
                </p>
            ) : null}
            {parada.punto === null ? (
                <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                    <MapPinOff aria-hidden className="size-4 shrink-0" />
                    Sin ubicación en el mapa: guíate por la dirección
                </p>
            ) : null}
            <div className="flex gap-2.5">
                {comoLlegar ? (
                    <Boton asChild tamano="lg" className="h-12 min-w-0 flex-[2] rounded-2xl text-base font-semibold">
                        <a href={comoLlegar} target="_blank" rel="noopener noreferrer">
                            <Navigation aria-hidden />
                            Cómo llegar
                        </a>
                    </Boton>
                ) : null}
                <Boton asChild variante="contorno" tamano="lg" className="h-12 min-w-0 flex-1 rounded-2xl text-[0.9375rem] font-semibold">
                    <a
                        href={urlDeVista({ tipo: "orden", id: orden.id })}
                        onClick={(e) => {
                            e.preventDefault();
                            navegar({ tipo: "orden", id: orden.id });
                        }}
                    >
                        Ver orden
                    </a>
                </Boton>
            </div>
        </div>
    );
}

function ListaParadas({
    ruta,
    distanciaM,
    elegida,
    alElegir,
    alCerrar,
}: {
    ruta: ReturnType<typeof rutaMapa<OrdenVista>>;
    distanciaM: number | null;
    elegida: number | null;
    alElegir: (p: Parada) => void;
    alCerrar: () => void;
}) {
    const hechas = ruta.total - ruta.faltan;
    // Terminadas que ya no están en el teléfono (el paquete del día no las trae).
    const fuera = ruta.total - ruta.paradas.length;
    return (
        <>
            <div className="flex items-center justify-between gap-2">
                <h2 data-foco tabIndex={-1} className="text-lg font-bold outline-none focus-visible:outline-none!">
                    {ruta.total} {ruta.total === 1 ? "parada" : "paradas"}
                    {ruta.conRuta ? (distanciaM !== null ? ` · ${textoDistancia(distanciaM)}` : "") : " por hora de cita"}
                </h2>
                <div className="flex shrink-0 items-center gap-1">
                    {hechas > 0 ? <InsigniaEstado tono="success" icono={Check} texto={`${hechas} ${hechas === 1 ? "hecha" : "hechas"}`} /> : null}
                    <Boton variante="fantasma" aria-label="Bajar la lista" title="Bajar la lista" className="-mr-2 size-11 rounded-full p-0 md:size-11 [&_svg]:size-5" onClick={alCerrar}>
                        <ChevronDown aria-hidden />
                    </Boton>
                </div>
            </div>
            <div className="-mx-2 min-h-0 overflow-y-auto overscroll-contain px-2 pb-[calc(1rem+env(safe-area-inset-bottom))]">
                {fuera > 0 ? (
                    <p className="pb-2 text-sm text-muted-foreground">
                        {fuera === 1 ? "Una parada que ya hiciste no sale en la lista." : `${fuera} paradas que ya hiciste no salen en la lista.`}
                    </p>
                ) : null}
                <ol className="grid divide-y divide-border" aria-label="Paradas en orden">
                    {ruta.paradas.map((p) => (
                        <li key={p.orden.id}>
                            <FilaParada parada={p} elegida={p.orden.id === elegida} alElegir={() => alElegir(p)} />
                        </li>
                    ))}
                </ol>
            </div>
        </>
    );
}

function FilaParada({ parada, elegida, alElegir }: { parada: Parada; elegida: boolean; alElegir: () => void }) {
    const { orden, estado, numero } = parada;
    const nombre = nombreCliente(orden);
    const ventana = ventanaCita(orden.cita);
    const hora = horaCorta(parada.llegadaEstimada ?? orden.cita?.inicio ?? orden.programadaInicio);
    // La ventana manda; sin ella, los kilómetros del tramo.
    const detalle = ventana && estado !== "hecha" ? ventana : parada.distanciaM !== null ? textoDistancia(parada.distanciaM) : null;
    const dice = [textoEstadoParada(parada), nombre, TIPOS_ORDEN[orden.tipo], orden.direccion, hora, detalle, parada.punto === null ? "sin ubicación en el mapa" : null].filter(Boolean).join(", ");
    return (
        <Boton
            variante="fantasma"
            aria-label={dice}
            aria-pressed={elegida}
            data-fila-parada={numero}
            className="flex h-auto min-h-14 w-full items-center justify-start gap-3 rounded-xl px-0 py-2.5 text-left whitespace-normal hover:bg-transparent"
            onClick={alElegir}
        >
            <span
                aria-hidden
                className={cn(
                    "grid size-7 shrink-0 place-content-center rounded-full text-[0.8125rem] font-bold tabular-nums [&_svg]:size-4",
                    estado === "hecha" ? (orden.estado === "fallida" ? "bg-[var(--iris-neutro-fondo)] text-[var(--iris-neutro)]" : "bg-[var(--iris-exito-fondo)] text-success") : estado === "siguiente" ? "bg-primary text-primary-foreground" : "bg-primario-suave text-primario-texto",
                )}
            >
                {estado !== "hecha" ? numero : orden.estado === "fallida" ? <X /> : <Check />}
            </span>
            <span className="grid min-w-0 flex-1">
                <span className="truncate text-[0.9375rem] font-semibold text-foreground">{nombre}</span>
                <span className="truncate text-[0.8125rem] font-normal text-muted-foreground">{[TIPOS_ORDEN[orden.tipo], direccionCampo(orden.direccion)].filter(Boolean).join(" · ")}</span>
                {parada.punto === null ? (
                    <span className="flex items-center gap-1 text-[0.8125rem] font-normal text-muted-foreground">
                        <MapPinOff aria-hidden className="size-3.5" />
                        Sin ubicación
                    </span>
                ) : null}
            </span>
            <span className="grid shrink-0 justify-items-end tabular-nums">
                <span className="text-[0.9375rem] font-semibold text-foreground">{hora ?? "—"}</span>
                {detalle ? <span className="text-[0.8125rem] font-normal text-muted-foreground">{detalle}</span> : null}
            </span>
        </Boton>
    );
}
