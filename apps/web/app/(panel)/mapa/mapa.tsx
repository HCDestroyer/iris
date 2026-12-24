"use client";

import {
    avisar,
    Aviso,
    Boton,
    BotonEnviar,
    BotonManualPantalla,
    CampoSelector,
    cn,
    DialogoCerrar,
    DialogoContenido,
    DialogoPie,
    DialogoProtegido,
    Esqueleto,
    EstadoVacio,
    FilaLista,
    HojaFija,
    InsigniaEstado,
    ListaFilas,
    MenuAcciones,
    PestanasSegmentadas,
    useCambiosSinGuardar,
    VistaRapida,
    type TonoIconoFila,
} from "@iris/ui";
import { ClipboardList, Eye, MapPin, MapPinOff, Radio, RefreshCw, Route, Sparkles, SquareArrowOutUpRight, UserRoundPlus, WifiOff } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useForm, useWatch } from "react-hook-form";
import { useCoincide } from "@/componentes/comercial/comun";
import { useAhora, usePosiciones } from "@/componentes/despacho/datos";
import { MapaDespacho, type Enfoque, type LineaRuta, type PuntoOrden, type PuntoTecnico } from "@/componentes/despacho/mapa";
import { useVivoDespacho } from "@/componentes/despacho/vivo";
import { DialogoPuntoPartida } from "@/componentes/equipo/punto-partida";
import { ErrorLectura } from "@/componentes/error-lectura";
import { api, nuevaClaveIdempotencia, resolver } from "@/lib/api/cliente";
import { ErrorApi, mensajeDeError } from "@/lib/api/errores";
import { avisoOrden } from "@/lib/avisos";
import type { Calendario, Tecnico } from "@/lib/despacho/calendario";
import { diaDesdeIso, etiquetaDiaLarga, horaDe, hoyGuatemala, rangoUtc, textoAntiguedad, type Dia } from "@/lib/despacho/fechas";
import { antiguedadAhora, FRESCURAS, frescura, iniciales } from "@/lib/despacho/posiciones";
import { conRuta, conRutasDe, rutaPorTecnico, rutaSinUbicacion, tecnicosConOrdenes, type Ruta } from "@/lib/despacho/rutas";
import { equipoDeHoy, ESTADOS_TECNICO, type TecnicoHoy } from "@/lib/inicio/equipo";
import { useLectura, type Lectura } from "@/lib/lectura";
import { TIPOS_ORDEN, type Orden } from "@/lib/ordenes/presentacion";
import { useSesion } from "@/lib/sesion";
import { AvanceArmar, useArmarRutas } from "./armar";
import { ListaRutas, RutaElegida, type DibujoRuta } from "./rutas";

type Lista = "tecnicos" | "rutas" | "ordenes";

/** Órdenes sin técnico que se leen para el mapa. */
const LIMITE_SIN_TECNICO = 100;

const SIN_ORDENES: readonly PuntoOrden[] = [];
const SIN_LINEAS: readonly LineaRuta[] = [];

/** Color del marcador de un técnico según su estado del día (en sitio, en camino, sin señal…). */
const TONO_MARCADOR = {
    en_sitio: "success",
    en_camino: "info",
    en_pausa: "warning",
    sin_senal: "neutral",
    ausente: "neutral",
    termino: "success",
    sin_iniciar: "neutral",
    sin_ordenes: "neutral",
} as const;

/** Tono de estado a ficha de color del ícono de la fila. */
const FICHA_TONO: Record<"success" | "info" | "warning" | "error" | "neutral", TonoIconoFila> = {
    success: "exito",
    info: "info",
    warning: "atencion",
    error: "peligro",
    neutral: "neutro",
};

/** En escritorio la lista llena su columna; en el teléfono va dentro de la hoja, sin otra tarjeta. */
const CLASE_LISTA = "min-h-0 flex-1 max-lg:rounded-none! max-lg:border-0! max-lg:bg-transparent! max-lg:shadow-none!";

/** «hace 40 s», «Sin señal reciente · hace 5 h»: «En vivo» se reserva para el flujo abierto. */
function textoFrescura(segundos: number): string {
    const f = frescura(segundos);
    return f === "en_vivo" ? textoAntiguedad(segundos) : `${FRESCURAS[f].texto} · ${textoAntiguedad(segundos)}`;
}

/**
 * Mapa de operación: técnicos en vivo, la ruta de hoy de cada uno y las órdenes sin asignar sobre
 * MapLibre (teselas OSM), con la lista al lado (Técnicos · Rutas · Órdenes) o, en el teléfono, en una
 * hoja inferior fija. Al elegir una ruta se ve su trazo, sus paradas, lo que ahorra y de dónde sale;
 * publicarla es siempre una acción aparte. Se pone al día con `GET /campo/posiciones/eventos` y, sin
 * flujo, con un sondeo cada 30 s; las relecturas de fondo son silenciosas.
 */
export function PantallaMapa() {
    // Al pasar la medianoche de Guatemala la pantalla empieza de nuevo: lo de ayer nunca se ve como de hoy.
    const hoy = hoyGuatemala(useAhora(15_000));
    return <MapaDelDia key={hoy} hoy={hoy} />;
}

/** Aviso de por qué el Mapa dejó de ponerse al día. */
type Detenido = "sesion" | "ubicaciones" | null;

function MapaDelDia({ hoy }: { hoy: Dia }) {
    const { puede } = useSesion();
    const router = useRouter();
    const veAgenda = puede(["agenda.ver"]);
    // Puede perder la sesión o el permiso con la pantalla abierta: se entera por el flujo o por una lectura.
    const [detenido, setDetenido] = useState<Detenido>(null);
    const [reintentos, setReintentos] = useState(0);
    /** Cuándo se pulsó «Reintentar»: lo que dice dónde está alguien sigue oculto hasta una lectura buena de después. */
    const [reintentoEn, setReintentoEn] = useState(0);
    const vePosiciones = puede(["campo.ver_posiciones"]) && detenido !== "ubicaciones";
    const alFallar = (e: unknown) => {
        if (e instanceof ErrorApi && e.estado === 401) setDetenido("sesion");
    };
    const vigilar = async <T,>(lectura: Promise<T>): Promise<T> => {
        try {
            return await lectura;
        } catch (e) {
            alFallar(e);
            throw e;
        }
    };
    const veOrdenes = puede(["ordenes.ver"]);
    const ahora = useAhora(5_000);
    const [lista, setLista] = useState<Lista>(vePosiciones || veAgenda ? "tecnicos" : "ordenes");
    const [elegido, setElegido] = useState<number | null>(null);
    const [enfoque, setEnfoque] = useState<Enfoque | null>(null);
    const [asignarA, setAsignarA] = useState<TecnicoHoy | null>(null);
    const veRutas = puede(["rutas.ver"]);
    const escritorio = useCoincide("(min-width: 1024px)") !== false;
    const [rutaDe, setRutaDe] = useState<number | null>(null);
    const [dibujo, setDibujo] = useState<DibujoRuta | null>(null);
    const [ampliada, setAmpliada] = useState(false);
    const [baseDe, setBaseDe] = useState<Tecnico | null>(null);
    const [pulso, setPulso] = useState(0);

    const agenda = useLectura<Calendario | null>((signal) =>
        veAgenda ? vigilar(resolver(api().GET("/api/v1/agenda", { params: { query: rangoUtc(hoy, 1) }, signal }))) : Promise.resolve(null),
    );
    const tecnicos = useLectura<Tecnico[] | null>(async (signal) =>
        veAgenda ? ((await resolver(api().GET("/api/v1/tecnicos", { params: { query: { activo: "true", limit: 200 } }, signal }))).data ?? []) : null,
    );
    const posiciones = usePosiciones({ cuadrillaId: null, zonaId: null }, vePosiciones, null, (e) => {
        if (e instanceof ErrorApi && e.estado === 403 && e.codigo === "prohibido") setDetenido("ubicaciones");
        else alFallar(e);
    });
    const rutas = useLectura<Ruta[] | null>(async (signal) => (veRutas ? ((await vigilar(resolver(api().GET("/api/v1/rutas", { params: { query: { fecha: hoy } }, signal })))).data ?? []) : null));
    const sinTecnico = useLectura<{ ordenes: Orden[]; cortada: boolean } | null>(async (signal) => {
        if (!veOrdenes) return null;
        const p = await resolver(
            api().GET("/api/v1/ordenes", { params: { query: { sinTecnico: true, estado: ["pendiente", "programada"], limit: LIMITE_SIN_TECNICO } }, signal }),
        );
        return { ordenes: p.data ?? [], cortada: p.nextCursor !== null };
    });

    const releerRutas = async () => {
        setPulso((n) => n + 1);
        await Promise.all([rutas.refrescar({ silencioso: true }), agenda.refrescar({ silencioso: true }), sinTecnico.refrescar({ silencioso: true })]);
    };
    const vivo = useVivoDespacho({
        // Se abre con la pantalla ya leída: un aviso durante la primera lectura no se pierde.
        conFlujo: vePosiciones && posiciones.estado !== "cargando" && rutas.estado !== "cargando",
        detenido: detenido === "sesion",
        alPosiciones: () => posiciones.refrescar({ silencioso: true }),
        alRutas: releerRutas,
        alRechazo: (estado) => setDetenido(estado === 401 ? "sesion" : "ubicaciones"),
    });
    const alDia = useRef({ releerRutas, posiciones, rutas, agenda });
    useEffect(() => {
        alDia.current = { releerRutas, posiciones, rutas, agenda };
    });
    useEffect(() => {
        if (detenido === null) return;
        // Una lectura a la vista quita del mapa las posiciones que ya no puede ver; sin sesión, enseña por qué.
        void alDia.current.posiciones.refrescar();
        if (detenido === "ubicaciones") void alDia.current.releerRutas();
    }, [detenido]);
    useEffect(() => {
        if (reintentos === 0) return;
        const a = alDia.current;
        void Promise.all([a.posiciones.refrescar(), a.rutas.refrescar(), a.agenda.refrescar(), a.releerRutas()]);
    }, [reintentos]);
    const confirmado = reintentoEn === 0 || (posiciones.estado === "listo" && posiciones.datos !== null && posiciones.datos.leidaEn >= reintentoEn);
    const veAhora = vePosiciones && detenido === null && confirmado;
    const { estado: estadoRutas, reemplazar: reemplazarRutas } = rutas;
    const rutasLeidas = rutas.estado === "listo" ? rutas.datos : null;
    const datosRutas = useMemo(() => (rutasLeidas && !veAhora ? rutasLeidas.map(rutaSinUbicacion) : rutasLeidas), [rutasLeidas, veAhora]);
    const rutasActuales = useRef<Ruta[] | null>(rutasLeidas);
    useEffect(() => {
        rutasActuales.current = rutasLeidas;
    }, [rutasLeidas]);
    const ponerRuta = useCallback(
        (r: Ruta) => {
            if (estadoRutas !== "listo" || !rutasActuales.current) return;
            rutasActuales.current = conRuta(rutasActuales.current, r);
            reemplazarRutas(rutasActuales.current);
        },
        [estadoRutas, reemplazarRutas],
    );
    const ponerRutasDe = (tecnicoId: number, suyas: Ruta[]) => {
        rutasActuales.current = conRutasDe(rutasActuales.current ?? [], tecnicoId, suyas);
        reemplazarRutas(rutasActuales.current);
    };
    const armado = useArmarRutas({ dia: hoy, alRuta: ponerRuta });

    const leidas = veAhora && posiciones.estado === "listo" && posiciones.datos ? posiciones.datos : null;
    const vivas = useMemo(
        () => (leidas ? (leidas.respuesta.data ?? []).map((p) => ({ ...p, antiguedad: antiguedadAhora(p, leidas.leidaEn, ahora) })) : null),
        [leidas, ahora],
    );
    const equipo: TecnicoHoy[] = useMemo(() => {
        if (agenda.estado !== "listo" || tecnicos.estado !== "listo") return [];
        const base = tecnicos.datos ?? [];
        // Sin agenda.ver: los técnicos salen de sus posiciones (sin avance del día).
        if (!agenda.datos) {
            return (vivas ?? []).map((p) => ({
                usuarioId: p.tecnicoId,
                nombre: p.nombre,
                estado: frescura(p.antiguedad) === "sin_senal" ? ("sin_senal" as const) : ("sin_iniciar" as const),
                total: 0,
                terminadas: 0,
                actual: undefined,
                siguiente: undefined,
                antiguedadSeg: p.antiguedad,
            }));
        }
        return equipoDeHoy(base, agenda.datos.citas ?? [], agenda.datos.ausencias ?? [], vivas, hoy, ahora);
    }, [agenda, tecnicos, vivas, hoy, ahora]);

    const puntosTecnicos: PuntoTecnico[] = (vivas ?? []).map((p) => {
        const fila = equipo.find((f) => f.usuarioId === p.tecnicoId);
        const estado = fila ? ESTADOS_TECNICO[fila.estado] : null;
        const f = frescura(p.antiguedad);
        return {
            tecnicoId: p.tecnicoId,
            nombre: p.nombre,
            iniciales: iniciales(p.nombre),
            lat: p.lat,
            lon: p.lon,
            frescura: f,
            texto: estado && !(f === "sin_senal" && fila?.estado === "sin_senal") ? `${estado.texto} · ${textoFrescura(p.antiguedad)}` : textoFrescura(p.antiguedad),
            ...(fila ? { tono: f === "sin_senal" ? "neutral" : TONO_MARCADOR[fila.estado] } : {}),
            etiqueta: `${p.nombre.split(" ")[0] ?? p.nombre} · ${f === "en_vivo" && estado ? estado.texto.toLowerCase() : textoAntiguedad(p.antiguedad)}`,
        };
    });
    const ordenesSinTecnico = sinTecnico.estado === "listo" && sinTecnico.datos ? sinTecnico.datos.ordenes : [];
    const puntosOrdenes: PuntoOrden[] = ordenesSinTecnico
        .filter((o): o is Orden & { lat: number; lon: number } => o.lat !== null && o.lon !== null)
        .map((o) => ({
            ordenId: o.id,
            numero: o.numero,
            estado: o.estado,
            lat: o.lat,
            lon: o.lon,
            detalle: `${TIPOS_ORDEN[o.tipo].texto} · ${o.direccion}`,
            sinAsignar: true,
        }));
    const sinCoordenadas = ordenesSinTecnico.length - puntosOrdenes.length;

    const filaElegida = elegido !== null ? equipo.find((f) => f.usuarioId === elegido) : undefined;
    const posElegida = elegido !== null ? vivas?.find((p) => p.tecnicoId === elegido) : undefined;
    const enfocar = (lat: number, lon: number) => setEnfoque({ lat, lon, n: Date.now() });
    const elegirTecnico = (id: number) => {
        setElegido(id);
        const p = vivas?.find((x) => x.tecnicoId === id);
        if (p) enfocar(p.lat, p.lon);
    };
    const verRuta = (id: number) => {
        setElegido(null);
        setLista("rutas");
        setRutaDe(id);
        setAmpliada(false);
    };
    const nombreDe = (id: number) =>
        equipo.find((f) => f.usuarioId === id)?.nombre ?? datosRutas?.find((r) => r.tecnicoId === id)?.tecnicoNombre ?? vivas?.find((p) => p.tecnicoId === id)?.nombre ?? `Técnico ${id}`;
    const citas = agenda.estado === "listo" && agenda.datos ? (agenda.datos.citas ?? []) : [];
    const conOrdenes = tecnicosConOrdenes(
        citas.filter((c) => diaDesdeIso(c.inicio) === hoy),
        nombreDe,
    );
    const puedeArmar = veRutas && puede(["rutas.proponer"]);
    const lecturaOrdenes = !veAgenda
        ? ({ estado: "sin_permiso" } as const)
        : agenda.estado === "error"
          ? ({ estado: "error", error: agenda.error, reintentar: agenda.reintentar } as const)
          : ({ estado: agenda.estado } as const);
    /** Por qué no se pueden armar; `null` si se puede. */
    const sinArmar: string | null = {
        sin_permiso: "Para armarlas hace falta ver la agenda (agenda.ver).",
        cargando: "Leyendo las órdenes de hoy…",
        error: "No se pudieron leer las órdenes de hoy.",
        listo: conOrdenes.length === 0 ? "Nadie tiene órdenes hoy." : null,
    }[lecturaOrdenes.estado];
    const [volverA, setVolverA] = useState<number | null>(null);
    const armar = (ids?: readonly number[]) => {
        setLista("rutas");
        setRutaDe(null);
        void armado.armar(ids ? conOrdenes.filter((t) => ids.includes(t.tecnicoId)) : conOrdenes);
    };
    const editaFichas = puede(["agenda.editar_tecnico"]);
    const fichaRuta = rutaDe !== null && tecnicos.estado === "listo" ? tecnicos.datos?.find((t) => t.usuarioId === rutaDe) : undefined;
    const enRutas = lista === "rutas";
    const puedeAsignar = puede(["ordenes.asignar"]) && veOrdenes;

    const nTecnicos = vePosiciones ? (vivas ? vivas.length : undefined) : equipo.length || undefined;
    // Con más órdenes de las que se leen, el contador es el de las leídas y el pie de la lista lo dice.
    const nOrdenes = veOrdenes && sinTecnico.estado === "listo" && sinTecnico.datos ? ordenesSinTecnico.length : undefined;

    const nRutas = datosRutas ? rutaPorTecnico(datosRutas).length : undefined;

    const pestanas = (
        <PestanasSegmentadas<Lista>
            etiqueta="Qué mostrar"
            ancho
            className="w-full"
            seleccionada={lista}
            alCambiar={(l) => {
                setLista(l);
                setVolverA(null);
                setAmpliada(false);
            }}
            pestanas={[
                { id: "tecnicos", etiqueta: "Técnicos", ...(nTecnicos !== undefined ? { contador: nTecnicos } : {}) },
                { id: "rutas", etiqueta: "Rutas", ...(nRutas !== undefined ? { contador: nRutas } : {}) },
                { id: "ordenes", etiqueta: "Órdenes", ...(nOrdenes !== undefined ? { contador: nOrdenes } : {}) },
            ]}
        />
    );

    const botonArmar = (clase?: string) =>
        puedeArmar ? (
            <span className={cn("grid gap-1", clase)}>
                <Boton
                    tamano={escritorio ? "md" : "lg"}
                    disabled={armado.armando || sinArmar !== null}
                    onClick={() => armar()}
                    {...(sinArmar ? { "aria-describedby": "motivo-armar" } : {})}
                >
                    <Sparkles />
                    {armado.armando ? "Armando…" : "Armar las rutas de hoy"}
                </Boton>
                {sinArmar ? (
                    <span id="motivo-armar" className="text-xs text-muted-foreground">
                        {sinArmar}
                    </span>
                ) : null}
            </span>
        ) : null;
    const avance = armado.estado ? <AvanceArmar estado={armado.estado} alDetener={armado.detener} alCerrar={armado.cerrar} alReintentar={armar} /> : null;
    const cabeceraRutas = (
        <>
            {escritorio ? pestanas : (avance ?? botonArmar("w-full"))}
            {escritorio ? avance : null}
            {agenda.estado === "listo" && agenda.datos?.truncado ? <p className="text-xs text-muted-foreground">Hay más órdenes de las que caben aquí: puede faltar algún técnico.</p> : null}
        </>
    );
    const lineaPropuesta = dibujo?.lineas.some((l) => l.id === "propuesta" && l.coordenadas.length > 1);
    const lineaReal = dibujo?.lineas.some((l) => l.id === "real" && l.coordenadas.length > 1);

    return (
        // Teléfono: la pantalla llega al borde de abajo (la hoja va detrás de la barra de navegación).
        // Escritorio: llena el área de trabajo. En ninguno se desplaza la página.
        <div
            data-testid="pantalla-mapa"
            className="-mx-4 mb-[calc(-1*(max(var(--iris-barra-accion,0px),var(--iris-barra-navegacion,0px),var(--iris-isla-dinamica-reserva,0px))+1rem))] flex h-[calc(100dvh-4rem)] sm:h-[calc(100dvh-5.625rem)] min-h-[26rem] min-w-0 flex-col gap-3 lg:mx-0 lg:mb-0 lg:h-[calc(100dvh-8.625rem)] lg:gap-4"
        >
            <div className="flex flex-none flex-wrap items-center justify-between gap-3 px-4 lg:items-end lg:px-0">
                <div className="grid gap-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                        <h1 className="text-[1.375rem] font-semibold tracking-[-0.015em]">Mapa</h1>
                        <BotonManualPantalla />
                    </div>
                    <p className="hidden text-sm text-muted-foreground first-letter:uppercase lg:block">{etiquetaDiaLarga(hoy)}</p>
                </div>
                <div className="flex items-center gap-2">
                    {vivo === "en_vivo" ? (
                        <InsigniaEstado tono="success" icono={Radio} texto="En vivo" role="status" data-testid="en-vivo" title="Los cambios llegan solos" />
                    ) : detenido ? (
                        <>
                            <InsigniaEstado
                                tono="warning"
                                icono={WifiOff}
                                texto="Sin actualizar"
                                role="status"
                                data-testid="sin-actualizar"
                                title={detenido === "sesion" ? "Tu sesión se cerró: el mapa ya no se pone al día" : "Ya no puedes ver ubicaciones: solo se ponen al día las rutas y las órdenes"}
                            />
                            <Boton
                                variante="secundario"
                                tamano="sm"
                                onClick={() => {
                                    setDetenido(null);
                                    setReintentoEn(Date.now());
                                    setReintentos((n) => n + 1);
                                }}
                            >
                                Reintentar
                            </Boton>
                        </>
                    ) : (
                        <InsigniaEstado tono="neutral" icono={RefreshCw} texto="Cada 30 s" data-testid="sondeo" title="Sin conexión en vivo: se actualiza cada 30 segundos" />
                    )}
                    {/* En el teléfono «Reintentar» toma su lugar: el encabezado no crece. */}
                    {veAgenda && (escritorio || detenido === null) ? (
                        <Boton asChild variante="secundario" tamano={escritorio ? "md" : "icono"} aria-label="Rutas y despacho" title="Rutas y despacho">
                            <Link href="/despacho">
                                <Route />
                                <span className="hidden lg:inline">Rutas y despacho</span>
                            </Link>
                        </Boton>
                    ) : null}
                    {escritorio ? botonArmar() : null}
                </div>
            </div>
            {escritorio ? null : <div className="flex-none px-4">{pestanas}</div>}

            <div className="flex min-h-0 flex-1 flex-col-reverse [&>*]:min-w-0 lg:grid lg:grid-cols-[23.5rem_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)] lg:gap-4">
                <HojaFija etiqueta={lista === "tecnicos" ? "los técnicos" : enRutas ? "las rutas" : "las órdenes"} expandida={ampliada} alCambiar={setAmpliada}>
                    {lista === "tecnicos" ? (
                        <ListaTecnicos
                            cabecera={
                                !escritorio && detenido !== "ubicaciones" ? null : <>
                                    {escritorio ? pestanas : null}
                                    {detenido === "ubicaciones" ? (
                                        <Aviso tono="warning" titulo="Ya no puedes ver ubicaciones" className="w-full">
                                            Las rutas y las órdenes se siguen poniendo al día.
                                        </Aviso>
                                    ) : null}
                                </>
                            }
                            equipo={equipo}
                            vivas={vivas}
                            cargando={agenda.estado === "cargando" || tecnicos.estado === "cargando" || (vePosiciones && posiciones.estado === "cargando")}
                            errores={[agenda, tecnicos, posiciones].flatMap((l) => (l.estado === "error" ? [{ error: l.error, reintentar: l.reintentar }] : []))}
                            vePosiciones={vePosiciones}
                            elegido={elegido}
                            puedeAsignar={puedeAsignar}
                            veRutas={veRutas}
                            alElegir={elegirTecnico}
                            alEnfocar={enfocar}
                            alAsignar={setAsignarA}
                            alVerRuta={verRuta}
                        />
                    ) : lista === "ordenes" ? (
                        <ListaOrdenes
                            cabecera={escritorio ? pestanas : null}
                            lectura={sinTecnico}
                            veOrdenes={veOrdenes}
                            sinCoordenadas={sinCoordenadas}
                            alEnfocar={enfocar}
                            alAbrir={(id) => router.push(`/ordenes/${id}`)}
                        />
                    ) : rutaDe !== null && datosRutas ? (
                        <RutaElegida
                            key={rutaDe}
                            cabecera={escritorio ? pestanas : null}
                            tecnicoId={rutaDe}
                            nombre={nombreDe(rutaDe)}
                            dia={hoy}
                            rutas={datosRutas}
                            pulso={pulso}
                            compacta={!escritorio && !ampliada}
                            alAmpliar={() => setAmpliada(true)}
                            alVolver={() => {
                                setVolverA(rutaDe);
                                setRutaDe(null);
                            }}
                            alRuta={ponerRuta}
                            alRecargar={(suyas) => ponerRutasDe(rutaDe, suyas)}
                            vePosiciones={veAhora}
                            alDibujo={setDibujo}
                            ponerBase={editaFichas && fichaRuta ? () => setBaseDe(fichaRuta) : undefined}
                        />
                    ) : (
                        <ListaRutas cabecera={cabeceraRutas} lectura={datosRutas && rutas.estado === "listo" ? { ...rutas, datos: datosRutas } : rutas} agenda={lecturaOrdenes} enfocar={volverA} conOrdenes={conOrdenes} veRutas={veRutas} alElegir={verRuta} className={CLASE_LISTA} />
                    )}
                </HojaFija>

                <MapaDespacho
                    etiqueta="Mapa de técnicos, rutas y órdenes"
                    ordenes={enRutas ? SIN_ORDENES : puntosOrdenes}
                    tecnicos={puntosTecnicos}
                    lineas={dibujo?.lineas ?? SIN_LINEAS}
                    {...(dibujo ? { paradas: dibujo.paradas, salida: dibujo.salida, encuadre: dibujo.encuadre } : {})}
                    enfoque={enfoque}
                    alElegirTecnico={enRutas && veRutas ? verRuta : (id) => setElegido((x) => (x === id ? null : id))}
                    tecnicoElegido={enRutas ? rutaDe : elegido}
                    gestosLibres
                    className="min-h-0 flex-1 rounded-none border-x-0 max-lg:[&_.maplibregl-ctrl-bottom-right]:bottom-5! lg:h-full lg:rounded-2xl lg:border-x"
                >
                    <ul
                        aria-label="Leyenda"
                        className={cn(
                            "pointer-events-none absolute bottom-8 left-2 flex max-lg:bottom-14 max-w-[calc(100%-1rem)] flex-wrap gap-x-3 gap-y-1 rounded-xl border border-border bg-background px-3 py-1.5 shadow-sm",
                            enRutas && "max-lg:hidden",
                        )}
                    >
                        {(
                            [
                                ["success", "size-2 rounded-full bg-success", "En sitio"],
                                ["info", "size-2 rounded-full bg-info", "En camino"],
                                ["neutral", "size-2 rounded-full bg-muted-foreground", "Sin señal"],
                                ...(enRutas ? [] : [["orden", "size-2 rounded-[2px] bg-warning", "Orden sin asignar"] as const]),
                                ...(lineaPropuesta ? [["ruta", "h-1 w-4 rounded-full bg-primary", dibujo?.estado === "publicada" ? "Ruta publicada" : "Ruta propuesta"] as const] : []),
                                ...(lineaReal ? [["real", "w-4 border-t-2 border-dashed border-muted-foreground", "Recorrido real"] as const] : []),
                            ] as const
                        ).map(([clave, clase, texto]) => (
                            <li key={clave} className="inline-flex items-center gap-1.5 text-[0.6875rem] font-medium">
                                <span aria-hidden className={clase} />
                                {texto}
                            </li>
                        ))}
                    </ul>
                </MapaDespacho>
            </div>

            <VistaTecnico
                abierta={elegido !== null}
                nombre={filaElegida?.nombre ?? posElegida?.nombre ?? `Técnico ${elegido ?? ""}`}
                fila={filaElegida}
                antiguedad={posElegida?.antiguedad}
                puedeAsignar={puedeAsignar}
                alCerrar={() => setElegido(null)}
                alAsignar={() => filaElegida && setAsignarA(filaElegida)}
                {...(veRutas && elegido !== null ? { alVerRuta: () => verRuta(elegido) } : {})}
            />

            {baseDe ? (
                <DialogoPuntoPartida
                    tecnico={baseDe}
                    alCerrar={() => setBaseDe(null)}
                    alGuardar={() => {
                        setBaseDe(null);
                        void tecnicos.refrescar({ silencioso: true });
                    }}
                />
            ) : null}

            {asignarA ? (
                <DialogoAsignarOrden
                    tecnico={asignarA}
                    ordenes={ordenesSinTecnico}
                    alCerrar={() => setAsignarA(null)}
                    alHecho={() => {
                        setAsignarA(null);
                        void releerRutas();
                    }}
                />
            ) : null}
        </div>
    );
}

function Cargando({ etiqueta }: { etiqueta: string }) {
    return (
        <div className="grid w-full gap-2" aria-busy="true" aria-label={etiqueta}>
            <Esqueleto className="h-12" />
            <Esqueleto className="h-12" />
            <Esqueleto className="h-12" />
        </div>
    );
}

function ListaTecnicos({
    cabecera,
    equipo,
    vivas,
    cargando,
    errores,
    vePosiciones,
    elegido,
    puedeAsignar,
    veRutas,
    alElegir,
    alEnfocar,
    alAsignar,
    alVerRuta,
}: {
    cabecera: ReactNode;
    equipo: readonly TecnicoHoy[];
    vivas: readonly { tecnicoId: number; antiguedad: number; lat: number; lon: number }[] | null;
    cargando: boolean;
    errores: { error: unknown; reintentar: () => void }[];
    vePosiciones: boolean;
    elegido: number | null;
    puedeAsignar: boolean;
    veRutas: boolean;
    alElegir: (id: number) => void;
    alEnfocar: (lat: number, lon: number) => void;
    alAsignar: (t: TecnicoHoy) => void;
    alVerRuta: (id: number) => void;
}) {
    const primero = errores[0];
    const vacio = primero ? (
        <ErrorLectura error={primero.error} reintentar={primero.reintentar} que="los técnicos" />
    ) : cargando ? (
        <Cargando etiqueta="Cargando técnicos" />
    ) : (
        <EstadoVacio icono={MapPin} titulo="No hay técnicos activos" />
    );
    const filas = primero || cargando ? [] : equipo;
    return (
        <ListaFilas etiqueta="Técnicos" cabecera={cabecera} className={CLASE_LISTA} vacio={vacio}>
            {filas.map((f) => {
                const e = ESTADOS_TECNICO[f.estado];
                const pos = vivas?.find((p) => p.tecnicoId === f.usuarioId);
                const donde = vePosiciones ? (pos ? textoAntiguedad(pos.antiguedad) : "sin posición") : f.total > 0 ? `${f.terminadas} de ${f.total}` : null;
                const orden = f.actual ? f.actual.numero : f.siguiente ? `Siguiente: ${f.siguiente.numero} · ${horaDe(f.siguiente.inicio)}` : null;
                const detalle = [donde, orden].filter(Boolean).join(" · ") || undefined;
                return (
                    <FilaLista
                        key={f.usuarioId}
                        data-tecnico-mapa={f.usuarioId}
                        icono={e.icono}
                        tonoIcono={FICHA_TONO[e.tono]}
                        titulo={f.nombre}
                        detalle={detalle}
                        etiqueta={`Ver a ${f.nombre}`}
                        activa={elegido === f.usuarioId}
                        alAbrir={() => alElegir(f.usuarioId)}
                        extremoTelefono="debajo"
                        extremo={<InsigniaEstado tono={e.tono} icono={e.icono} texto={e.texto} />}
                        menu={
                            <MenuAcciones
                                etiqueta={`Acciones de ${f.nombre}`}
                                acciones={[
                                    { id: "vista", texto: "Vista rápida", icono: Eye, alElegir: () => alElegir(f.usuarioId) },
                                    { id: "mapa", texto: "Ver en el mapa", icono: MapPin, permitida: pos !== undefined, alElegir: () => pos && alEnfocar(pos.lat, pos.lon) },
                                    { id: "asignar", texto: "Asignar orden", icono: UserRoundPlus, permitida: puedeAsignar, alElegir: () => alAsignar(f) },
                                    { id: "ruta", texto: "Ver su ruta de hoy", icono: Route, permitida: veRutas, alElegir: () => alVerRuta(f.usuarioId) },
                                ]}
                            />
                        }
                    />
                );
            })}
        </ListaFilas>
    );
}

function ListaOrdenes({
    cabecera,
    lectura,
    veOrdenes,
    sinCoordenadas,
    alEnfocar,
    alAbrir,
}: {
    cabecera: ReactNode;
    lectura: Lectura<{ ordenes: Orden[]; cortada: boolean } | null>;
    veOrdenes: boolean;
    sinCoordenadas: number;
    alEnfocar: (lat: number, lon: number) => void;
    alAbrir: (id: number) => void;
}) {
    const datos = lectura.estado === "listo" && veOrdenes ? lectura.datos : null;
    const vacio = !veOrdenes ? (
        <EstadoVacio icono={ClipboardList} titulo="Falta un permiso" descripcion="Hace falta el permiso «ordenes.ver» para ver las órdenes sin asignar." />
    ) : lectura.estado === "error" ? (
        <ErrorLectura error={lectura.error} reintentar={lectura.reintentar} que="las órdenes sin técnico" />
    ) : lectura.estado === "cargando" || !lectura.datos ? (
        <Cargando etiqueta="Cargando órdenes" />
    ) : (
        <EstadoVacio icono={ClipboardList} titulo="Todas las órdenes tienen técnico" />
    );
    const ordenes = datos?.ordenes ?? [];
    const resumen =
        datos && ordenes.length > 0
            ? [datos.cortada ? `Se muestran las primeras ${ordenes.length}.` : null, sinCoordenadas > 0 ? `${sinCoordenadas} sin coordenadas (no están en el mapa).` : null]
                  .filter(Boolean)
                  .join(" ")
            : "";
    return (
        <ListaFilas etiqueta="Órdenes sin asignar" cabecera={cabecera} className={CLASE_LISTA} vacio={vacio} resumen={resumen || undefined}>
            {ordenes.map((o) => {
                const lat = o.lat;
                const lon = o.lon;
                const conMapa = lat !== null && lon !== null;
                return (
                    <FilaLista
                        key={o.id}
                        data-orden-mapa={o.numero}
                        icono={ClipboardList}
                        tonoIcono="atencion"
                        titulo={`${o.numero} · ${TIPOS_ORDEN[o.tipo].texto}`}
                        detalle={o.direccion}
                        {...(conMapa ? { alAbrir: () => alEnfocar(lat, lon), etiqueta: `Ver ${o.numero} en el mapa` } : {})}
                        extremoTelefono="debajo"
                        extremo={
                            <>
                                {conMapa ? null : <InsigniaEstado tono="neutral" icono={MapPinOff} texto="Sin ubicación" />}
                                <span className="text-xs text-muted-foreground">{o.programadaInicio ? horaDe(o.programadaInicio) : "sin hora"}</span>
                            </>
                        }
                        menu={
                            <MenuAcciones
                                etiqueta={`Acciones de ${o.numero}`}
                                acciones={[
                                    { id: "mapa", texto: "Ver en el mapa", icono: MapPin, permitida: conMapa, alElegir: () => conMapa && alEnfocar(lat, lon) },
                                    { id: "abrir", texto: "Abrir la orden", icono: SquareArrowOutUpRight, alElegir: () => alAbrir(o.id) },
                                ]}
                            />
                        }
                    />
                );
            })}
        </ListaFilas>
    );
}

/** Vista rápida de un técnico: su orden actual, la siguiente, el avance y la posición; «Asignar orden» al pie. */
function VistaTecnico({
    abierta,
    nombre,
    fila,
    antiguedad,
    puedeAsignar,
    alCerrar,
    alAsignar,
    alVerRuta,
}: {
    abierta: boolean;
    nombre: string;
    fila: TecnicoHoy | undefined;
    antiguedad: number | undefined;
    puedeAsignar: boolean;
    alCerrar: () => void;
    alAsignar: () => void;
    alVerRuta?: () => void;
}) {
    const e = fila ? ESTADOS_TECNICO[fila.estado] : null;
    const datos: [string, string][] = [
        [
            "Ahora",
            fila?.actual
                ? `${fila.actual.numero} · ${fila.actual.direccion}${fila.actual.enSitioEn ? ` · desde ${horaDe(fila.actual.enSitioEn)}` : ""}`
                : "Sin orden en curso",
        ],
        ["Siguiente", fila?.siguiente ? `${fila.siguiente.numero} · ${horaDe(fila.siguiente.inicio)}` : "Nada más programado hoy"],
        ...(fila ? [["Avance", fila.total > 0 ? `${fila.terminadas} de ${fila.total}` : "sin órdenes hoy"] as [string, string]] : []),
        ["Posición", antiguedad !== undefined ? textoFrescura(antiguedad) : "sin posición"],
    ];
    return (
        <VistaRapida
            abierto={abierta}
            alCerrar={alCerrar}
            titulo={nombre}
            {...(e ? { insignias: <InsigniaEstado tono={e.tono} icono={e.icono} texto={e.texto} /> } : {})}
            pie={
                <>
                    {puedeAsignar && fila ? (
                        <Boton onClick={alAsignar}>
                            <UserRoundPlus />
                            Asignar orden
                        </Boton>
                    ) : null}
                    {alVerRuta ? (
                        <Boton variante="secundario" onClick={alVerRuta}>
                            <Route />
                            Ver su ruta
                        </Boton>
                    ) : null}
                </>
            }
        >
            <dl data-testid="tarjeta-tecnico" aria-label={`Técnico: ${nombre}`} className="divide-y divide-separador text-[0.8125rem]">
                {datos.map(([k, v]) => (
                    <div key={k} className="grid gap-0.5 py-2.5 first:pt-0">
                        <dt className="text-xs text-muted-foreground">{k}</dt>
                        <dd className="min-w-0 break-words">{v}</dd>
                    </div>
                ))}
            </dl>
        </VistaRapida>
    );
}

/** Diálogo corto (1 campo): una orden sin técnico para el técnico elegido (`POST /ordenes/{id}/asignar`). */
function DialogoAsignarOrden({
    tecnico,
    ordenes,
    alCerrar,
    alHecho,
}: {
    tecnico: TecnicoHoy;
    ordenes: readonly Orden[];
    alCerrar: () => void;
    alHecho: () => void;
}) {
    const form = useForm<{ ordenId: string }>({ defaultValues: { ordenId: "" } });
    useCambiosSinGuardar(form.formState.isDirty, form.formState.isSubmitting);
    const [error, setError] = useState<unknown>(null);
    const [clave, setClave] = useState(nuevaClaveIdempotencia);
    const elegida = useWatch({ control: form.control, name: "ordenId" });
    const asignables = ordenes.filter((o) => o.estado === "pendiente" || o.estado === "programada");
    return (
        <DialogoProtegido open onOpenChange={(a) => !a && alCerrar()}>
            <DialogoContenido
                titulo={`Asignar a ${tecnico.nombre}`}
                descripcion="Elige una orden sin técnico. Si ya tenía hora, se le guarda esa misma hora en su agenda."
            >
                <form
                    noValidate
                    className="grid gap-4"
                    onSubmit={form.handleSubmit(async (d) => {
                        const o = asignables.find((x) => String(x.id) === d.ordenId);
                        if (!o) return;
                        setError(null);
                        try {
                            const nueva = await resolver(
                                api().POST("/api/v1/ordenes/{id}/asignar", {
                                    params: { path: { id: o.id }, header: { "Idempotency-Key": clave } },
                                    body: {
                                        version: o.version,
                                        tecnicoId: tecnico.usuarioId,
                                        ...(o.cuadrillaId !== null ? { cuadrillaId: o.cuadrillaId } : {}),
                                    },
                                }),
                            );
                            setClave(nuevaClaveIdempotencia());
                            avisar({ titulo: avisoOrden("asignar", nueva, [{ id: tecnico.usuarioId, nombre: tecnico.nombre }]) });
                            alHecho();
                        } catch (e) {
                            setClave(nuevaClaveIdempotencia());
                            setError(e);
                        }
                    })}
                >
                    <CampoSelector etiqueta="Orden" autoFocus {...form.register("ordenId")}>
                        <option value="">Elegir orden…</option>
                        {asignables.map((o) => (
                            <option key={o.id} value={o.id}>
                                {o.numero} · {TIPOS_ORDEN[o.tipo].texto} · {o.direccion}
                                {o.programadaInicio && diaDesdeIso(o.programadaInicio) ? ` · ${horaDe(o.programadaInicio)}` : ""}
                            </option>
                        ))}
                    </CampoSelector>
                    {asignables.length === 0 ? <p className="text-sm text-muted-foreground">No hay órdenes sin técnico para asignar.</p> : null}
                    {error ? (
                        <Aviso tono="error" titulo="No se pudo asignar">
                            {[mensajeDeError(error).titulo, mensajeDeError(error).detalle].filter(Boolean).join(". ")}
                        </Aviso>
                    ) : null}
                    <DialogoPie>
                        <DialogoCerrar asChild>
                            <Boton variante="contorno" disabled={form.formState.isSubmitting}>
                                Cancelar
                            </Boton>
                        </DialogoCerrar>
                        <BotonEnviar enviando={form.formState.isSubmitting} textoEnviando="Asignando…" faltan={elegida === "" ? ["la orden"] : []}>
                            Asignar
                        </BotonEnviar>
                    </DialogoPie>
                </form>
            </DialogoContenido>
        </DialogoProtegido>
    );
}
