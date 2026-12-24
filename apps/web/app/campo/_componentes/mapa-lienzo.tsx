"use client";

import type { OrdenVista } from "@iris/sync";
import { cajaRuta, nombreCliente, type ParadaMapa, type PuntoMapa, type RutaMapa } from "@iris/sync/campo";
import { Aviso, Boton, cn } from "@iris/ui";
import { Check, House, RefreshCw, X } from "lucide-react";
import type { GeoJSONSource, Map as MapaLibre, Marker, StyleSpecification } from "maplibre-gl";
import { useTheme } from "next-themes";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type * as LibreriaMapa from "./mapa-libreria";
import { aplicarTemaTeselas, CENTRO_GUATEMALA, CREDITOS_OSM, pinturaTeselas, TESELAS_OSM, token, URL_WORKER } from "@/componentes/mapa/base";
import { cercaDe, rellenoEncuadre, textoEstadoParada } from "@/lib/campo/mapa";
import { teselaALaVista, teselaDe, type Tesela } from "@/lib/campo/teselas";

/*
 * Lienzo de «Mi ruta de hoy»: MapLibre GL con las teselas de OpenStreetMap, el recorrido y las
 * paradas como marcadores HTML (botones: se leen y se tocan con lector de pantalla o teclado). Todo
 * sale de lo guardado en el teléfono: sin señal faltan, como mucho, partes del fondo.
 */

type Libreria = typeof LibreriaMapa;
type Ruta = RutaMapa<OrdenVista>;

/** Lo que el mapa sigue hasta que el técnico lo mueve. `n` cambia en cada pedido. */
export type EnfoqueMapa = { n: number; en: "ruta" | "yo" } | { n: number; en: "parada"; punto: PuntoMapa };
/** Lo que tapan el encabezado y la hoja, en píxeles. */
export type MargenesMapa = { arriba: number; abajo: number };
export type FalloMapa = { texto: string; reintentar: boolean };

const TEXTOS_MAPA = { "Map.Title": "Mapa de tu ruta" };

let urlTrabajador: Promise<string> | null = null;

/**
 * El hilo de trabajo de MapLibre se crea desde un blob: el navegador no pasa por el service worker
 * de /campo el script de un `Worker` que vive en `/_next/static`, así que sin señal no abriría. La
 * página sí lo lee de lo precacheado.
 */
function trabajador(): Promise<string> {
    urlTrabajador ??= fetch(URL_WORKER)
        .then((r) => {
            if (!r.ok) throw new Error(`worker ${r.status}`);
            return r.text();
        })
        .then((codigo) => URL.createObjectURL(new Blob([codigo], { type: "text/javascript" })))
        .catch((e: unknown) => {
            urlTrabajador = null;
            throw e;
        });
    return urlTrabajador;
}

function pinturas() {
    return {
        fondo: token("--iris-relleno"),
        hecho: token("--iris-neutro"),
        porHacer: token("--iris-primario"),
        borde: "#ffffff",
    };
}

function estilo(oscuro: boolean): StyleSpecification {
    const c = pinturas();
    const linea = { "line-cap": "round", "line-join": "round" } as const;
    return {
        version: 8,
        sources: {
            osm: { type: "raster", tiles: [TESELAS_OSM], tileSize: 256, maxzoom: 19, attribution: CREDITOS_OSM },
            recorrido: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
        },
        layers: [
            // Fondo liso: lo que se ve donde falta una tesela.
            { id: "fondo", type: "background", paint: { "background-color": c.fondo } },
            { id: "osm", type: "raster", source: "osm", paint: pinturaTeselas(oscuro) },
            { id: "hecho", type: "line", source: "recorrido", filter: ["==", ["get", "id"], "hecho"], layout: linea, paint: { "line-color": c.hecho, "line-width": 5, "line-dasharray": [0, 2] } },
            { id: "por-hacer-borde", type: "line", source: "recorrido", filter: ["==", ["get", "id"], "por-hacer"], layout: linea, paint: { "line-color": c.borde, "line-width": 9, "line-opacity": 0.9 } },
            { id: "por-hacer", type: "line", source: "recorrido", filter: ["==", ["get", "id"], "por-hacer"], layout: linea, paint: { "line-color": c.porHacer, "line-width": 6 } },
        ],
    };
}

/** Espera para volver a pedir las teselas que faltan con señal; se duplica hasta 5 min. */
const ESPERA_TESELAS_MS = 10_000;
const ESPERA_TESELAS_MAX_MS = 5 * 60_000;

const claveTesela = (t: Tesela) => `${t.z}/${t.x}/${t.y}`;

/** La tesela del mapa de la que habla un evento, si es de una (MapLibre la adjunta sin tipo). */
function teselaDelEvento(e: object): Tesela | null {
    if (!("sourceId" in e) || e.sourceId !== "osm" || !("tile" in e)) return null;
    return (e.tile as { tileID?: { canonical?: Tesela } } | undefined)?.tileID?.canonical ?? null;
}

type Marcador = { marker: Marker; elemento: HTMLDivElement };

export function LienzoRuta({
    usuarioId,
    ruta,
    yo,
    elegida,
    alElegir,
    enfoque,
    margenes,
    alFaltarTeselas,
    alFallar,
    fallo,
}: {
    /** El técnico de la sesión: de quién son las teselas que pide este mapa. */
    usuarioId: number;
    ruta: Ruta;
    yo: PuntoMapa | null;
    elegida: number | null;
    alElegir: (ordenId: number) => void;
    enfoque: EnfoqueMapa;
    margenes: MargenesMapa;
    alFaltarTeselas: (faltan: boolean) => void;
    alFallar: (fallo: FalloMapa | null) => void;
    fallo: FalloMapa | null;
}) {
    const contenedor = useRef<HTMLDivElement>(null);
    const mapa = useRef<MapaLibre | null>(null);
    const libreria = useRef<Libreria | null>(null);
    const marcadores = useRef(new Map<string, Marcador>());
    /** El técnico movió el mapa: se respeta hasta el próximo pedido de enfoque. */
    const movido = useRef(false);
    const enfoqueVisto = useRef(-1);
    const [creado, setCreado] = useState(false);
    const [listo, setListo] = useState(false);
    const [intento, setIntento] = useState(0);
    const [elementos, setElementos] = useState<ReadonlyMap<string, HTMLDivElement>>(new Map());
    const { resolvedTheme } = useTheme();
    const oscuro = resolvedTheme === "dark";
    const oscuroInicial = useRef(oscuro);
    const cajaInicial = useRef(cajaRuta(ruta));
    const avisar = useRef({ alFaltarTeselas, alFallar });
    useEffect(() => {
        avisar.current = { alFaltarTeselas, alFallar };
        oscuroInicial.current = oscuro;
        cajaInicial.current = cajaRuta(ruta);
    });

    // El mapa se crea una vez (y en cada «Reintentar» si no se pudo cargar).
    useEffect(() => {
        let cancelado = false;
        const fallidas = new Map<string, Tesela>();
        let reintento: ReturnType<typeof setTimeout> | null = null;
        let espera = ESPERA_TESELAS_MS;
        const volverAPedir = () => {
            if (mapa.current?.getSource("osm") && fallidas.size > 0) mapa.current.refreshTiles("osm", [...fallidas.values()].map(({ x, y, z }) => ({ x, y, z })));
        };
        const actuales = marcadores.current;
        Promise.all([import("./mapa-libreria"), trabajador()])
            .then(([ml, urlDelTrabajador]) => {
                if (cancelado || !contenedor.current) return;
                libreria.current = ml;
                ml.setWorkerUrl(urlDelTrabajador);
                let m: MapaLibre;
                try {
                    m = new ml.Map({
                        container: contenedor.current,
                        style: estilo(oscuroInicial.current),
                        // Ya encuadrado: sin pedir antes teselas de otra zona.
                        ...(cajaInicial.current ? { bounds: cajaInicial.current, fitBoundsOptions: { padding: 40, maxZoom: 15 } } : { center: CENTRO_GUATEMALA, zoom: 11 }),
                        attributionControl: false,
                        dragRotate: false,
                        pitchWithRotate: false,
                        touchPitch: false,
                        locale: TEXTOS_MAPA,
                        // El service worker solo guarda cada tesela para quien la pidió.
                        transformRequest: (url) => ({ url: teselaDe(url, usuarioId) }),
                    });
                } catch {
                    avisar.current.alFallar({ texto: "Este teléfono no puede dibujar el mapa. Tus paradas están en la lista y «Cómo llegar» funciona igual.", reintentar: false });
                    return;
                }
                m.touchZoomRotate.disableRotation();
                m.keyboard.disableRotation();
                m.addControl(new ml.AttributionControl({ compact: false }), "bottom-left");
                // `style.load`, no `load`: con mala señal las teselas tardan y el recorrido no las espera.
                m.on("style.load", () => !cancelado && setListo(true));
                m.on("error", (e) => {
                    const t = teselaDelEvento(e);
                    if (t) fallidas.set(claveTesela(t), t);
                });
                // Una que faltaba y ya cargó (volvió a pasar por ahí o se volvió a pedir).
                m.on("sourcedata", (e) => {
                    const t = teselaDelEvento(e);
                    if (t && fallidas.delete(claveTesela(t))) revisarFaltantes();
                });
                m.on("webglcontextlost", () => avisar.current.alFallar({ texto: "El teléfono cerró el mapa para liberar memoria. Tus paradas están en la lista.", reintentar: true }));
                m.on("webglcontextrestored", () => avisar.current.alFallar(null));
                const revisarFaltantes = () => {
                    const b = m.getBounds();
                    const vista = { oeste: b.getWest(), sur: b.getSouth(), este: b.getEast(), norte: b.getNorth() };
                    const faltan = [...fallidas.values()].filter((t) => teselaALaVista(t, m.getZoom(), vista));
                    avisar.current.alFaltarTeselas(faltan.length > 0);
                    // Con señal se piden otra vez solo esas, cada vez con más espera.
                    if (faltan.length > 0 && navigator.onLine && reintento === null) {
                        reintento = setTimeout(() => {
                            reintento = null;
                            espera = Math.min(espera * 2, ESPERA_TESELAS_MAX_MS);
                            volverAPedir();
                        }, espera);
                    }
                };
                m.on("idle", revisarFaltantes);
                m.on("movestart", (e) => {
                    if ("originalEvent" in e && e.originalEvent) movido.current = true;
                });
                mapa.current = m;
                avisar.current.alFallar(null);
                setCreado(true);
            })
            .catch(() => {
                if (!cancelado) avisar.current.alFallar({ texto: "No se pudo abrir el mapa. Tus paradas están en la lista.", reintentar: true });
            });
        // Con señal otra vez, se piden las teselas que faltaron.
        const alVolver = () => {
            espera = ESPERA_TESELAS_MS;
            volverAPedir();
        };
        window.addEventListener("online", alVolver);
        return () => {
            cancelado = true;
            window.removeEventListener("online", alVolver);
            if (reintento !== null) clearTimeout(reintento);
            for (const { marker } of actuales.values()) marker.remove();
            actuales.clear();
            mapa.current?.remove();
            mapa.current = null;
        };
    }, [intento, usuarioId]);

    // Tema: sin recrear el mapa. Los tokens cambian con la clase `.dark`, que next-themes ya puso.
    useEffect(() => {
        const m = mapa.current;
        if (!m || !listo) return;
        aplicarTemaTeselas(m, oscuro);
        const marco = requestAnimationFrame(() => {
            if (mapa.current !== m) return;
            const c = pinturas();
            m.setPaintProperty("fondo", "background-color", c.fondo);
            m.setPaintProperty("hecho", "line-color", c.hecho);
            m.setPaintProperty("por-hacer", "line-color", c.porHacer);
        });
        return () => cancelAnimationFrame(marco);
    }, [oscuro, listo]);

    // Recorrido: lo hecho atenuado y punteado; lo que falta, sólido.
    const { trazoHecho, trazoPorHacer } = ruta;
    useEffect(() => {
        if (!listo) return;
        const lineas = [
            { id: "hecho", puntos: trazoHecho },
            { id: "por-hacer", puntos: trazoPorHacer },
        ].filter((l) => l.puntos.length > 1);
        mapa.current?.getSource<GeoJSONSource>("recorrido")?.setData({
            type: "FeatureCollection",
            features: lineas.map((l) => ({ type: "Feature", properties: { id: l.id }, geometry: { type: "LineString", coordinates: l.puntos } })),
        });
    }, [trazoHecho, trazoPorHacer, listo]);

    // Marcadores: React dibuja su contenido por portal. Las hechas quedan debajo; la elegida, encima.
    useEffect(() => {
        const m = mapa.current;
        const ml = libreria.current;
        if (!m || !ml || !creado) return;
        const deseados = new Map<string, { punto: PuntoMapa; capa: number }>();
        if (ruta.salida) deseados.set("salida", { punto: ruta.salida, capa: 1 });
        for (const p of ruta.paradas) {
            if (p.punto) deseados.set(`p${p.orden.id}`, { punto: p.punto, capa: p.orden.id === elegida ? 6 : p.estado === "siguiente" ? 5 : p.estado === "pendiente" ? 3 : 2 });
        }
        if (yo) deseados.set("yo", { punto: yo, capa: 4 });
        const actuales = marcadores.current;
        for (const [clave, { marker }] of actuales) {
            if (!deseados.has(clave)) {
                marker.remove();
                actuales.delete(clave);
            }
        }
        for (const [clave, { punto, capa }] of deseados) {
            let actual = actuales.get(clave);
            if (!actual) {
                const elemento = document.createElement("div");
                actual = { elemento, marker: new ml.Marker({ element: elemento }).setLngLat(punto).addTo(m) };
                actuales.set(clave, actual);
            }
            actual.marker.setLngLat(punto);
            actual.elemento.style.zIndex = String(capa);
        }
        setElementos((previos) =>
            previos.size === actuales.size && [...actuales].every(([k, v]) => previos.get(k) === v.elemento) ? previos : new Map([...actuales].map(([k, v]) => [k, v.elemento])),
        );
    }, [ruta, yo, elegida, creado]);

    // Encuadre: el pedido (ruta, parada o ubicación) y, si cambia lo que tapa la hoja, otra vez el
    // mismo, salvo que el técnico haya movido el mapa. MapLibre no anima con «menos movimiento».
    const { arriba, abajo } = margenes;
    useEffect(() => {
        const m = mapa.current;
        if (!m || !creado) return;
        const primero = enfoqueVisto.current === -1;
        if (enfoque.n !== enfoqueVisto.current) {
            enfoqueVisto.current = enfoque.n;
            movido.current = false;
        } else if (movido.current) {
            return;
        }
        const centro = enfoque.en === "parada" ? enfoque.punto : enfoque.en === "yo" ? yo : null;
        if (centro) {
            m.easeTo({ center: centro, zoom: enfoque.en === "yo" ? Math.max(m.getZoom(), 15) : m.getZoom(), offset: [0, (arriba - abajo) / 2], duration: 400 });
            return;
        }
        // Con todo hecho se encuadra lo recorrido.
        const linea = ruta.trazoPorHacer.length > 0 ? ruta : { ...ruta, trazoPorHacer: ruta.trazoHecho };
        const soloRuta = cajaRuta(linea);
        const caja = yo && cercaDe(soloRuta, yo) ? cajaRuta(linea, yo) : soloRuta;
        if (caja) {
            m.fitBounds(caja, { padding: { ...rellenoEncuadre(m.getContainer().clientHeight, arriba, abajo), left: 40, right: 40 }, maxZoom: 15, duration: primero ? 0 : 400 });
        }
    }, [enfoque, ruta, yo, arriba, abajo, creado]);

    const portal = (clave: string, contenido: ReactNode) => {
        const el = elementos.get(clave);
        return el ? createPortal(contenido, el, clave) : null;
    };
    return (
        <>
            {/* La hoja de MapLibre pone `position: relative` a su contenedor: va dentro del que ocupa la pantalla. */}
            <div className="absolute inset-0">
                <div ref={contenedor} data-testid="mapa-ruta" data-listo={listo ? "si" : "no"} data-lineas={`${trazoHecho.length > 1 ? "hecho " : ""}${trazoPorHacer.length > 1 ? "por-hacer" : ""}`.trim()} className="h-full w-full" />
            </div>
            {fallo ? (
                <div className="absolute inset-x-4 z-[8] grid place-items-center" style={{ top: arriba + 16, bottom: abajo + 16 }}>
                    <Aviso
                        tono="warning"
                        titulo="Mapa no disponible"
                        accion={
                            fallo.reintentar ? (
                                <Boton
                                    variante="secundario"
                                    tamano="lg"
                                    onClick={() => {
                                        // El mapa nuevo empieza de cero: también sus capas, marcadores y encuadre.
                                        alFallar(null);
                                        setCreado(false);
                                        setListo(false);
                                        enfoqueVisto.current = -1;
                                        setIntento((n) => n + 1);
                                    }}
                                >
                                    <RefreshCw aria-hidden />
                                    Reintentar
                                </Boton>
                            ) : undefined
                        }
                    >
                        {fallo.texto}
                    </Aviso>
                </div>
            ) : null}
            {portal(
                "salida",
                <span role="img" aria-label="Salida de tu ruta" title="Salida de tu ruta" data-marcador="salida" className="grid size-7 place-content-center rounded-[9px] border-2 border-white bg-[#0f172a] text-white shadow-md">
                    <House aria-hidden className="size-4" />
                </span>,
            )}
            {ruta.paradas.map((p) => portal(`p${p.orden.id}`, <MarcadorParada parada={p} elegida={p.orden.id === elegida} alElegir={() => alElegir(p.orden.id)} />))}
            {portal(
                "yo",
                <span role="img" aria-label="Tu ubicación" title="Tu ubicación" data-marcador="yo" className="pointer-events-none grid size-11 place-content-center rounded-full bg-[#0284c7]/20">
                    <span className="size-5 rounded-full border-[3px] border-white bg-[#0284c7] shadow-md" />
                </span>,
            )}
        </>
    );
}

/*
 * Colores fijos (los de los tokens claros): el marcador va sobre el mapa, que se ve parecido en los
 * dos modos, con borde blanco y texto blanco que pasa 4,5:1.
 */
function MarcadorParada({ parada, elegida, alElegir }: { parada: ParadaMapa<OrdenVista>; elegida: boolean; alElegir: () => void }) {
    const { estado, numero, orden } = parada;
    const nombre = `${textoEstadoParada(parada)} · ${nombreCliente(orden)}`;
    const grande = estado === "siguiente" || elegida;
    return (
        <Boton
            variante="fantasma"
            aria-label={nombre}
            aria-pressed={elegida}
            title={nombre}
            data-marcador-parada={numero}
            data-estado={estado}
            className="grid size-11 place-content-center rounded-full p-0 hover:bg-transparent md:size-11"
            onClick={alElegir}
        >
            <span
                className={cn(
                    "grid place-content-center rounded-full border-2 border-white font-bold text-white tabular-nums shadow-md [&_svg]:size-4",
                    grande ? "size-9 text-base" : "size-7 text-[0.8125rem]",
                    estado === "hecha" ? (orden.estado === "fallida" ? "bg-[#334155]" : "bg-[#166534]") : "bg-[#4f46e5]",
                    estado === "siguiente" && "shadow-[0_0_0_6px_rgb(79_70_229/0.28)]",
                    elegida && estado !== "siguiente" && "shadow-[0_0_0_4px_rgb(15_23_42/0.45)]",
                )}
            >
                {estado !== "hecha" ? numero : orden.estado === "fallida" ? <X aria-hidden strokeWidth={3} /> : <Check aria-hidden strokeWidth={3} />}
            </span>
        </Boton>
    );
}
