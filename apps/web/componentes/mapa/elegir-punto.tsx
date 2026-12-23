"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import { Aviso, cn } from "@iris/ui";
import { House } from "lucide-react";
import type { Map as MapaLibre } from "maplibre-gl";
import { useTheme } from "next-themes";
import { useEffect, useRef, useState } from "react";
import { metrosEntre, type Punto } from "@/lib/despacho/movimiento";
import { CENTRO_GUATEMALA, pinturaTeselas, TESELAS_OSM, URL_WORKER } from "./base";

/**
 * Elegir un punto en el mapa: el marcador está fijo al centro y se mueve el mapa debajo (con el dedo,
 * el ratón o las flechas del teclado); tocar un lugar lo lleva al centro.
 */
export function ElegirPunto({ inicial, alMover, className }: { inicial: { lat: number; lon: number } | null; alMover: (p: { lat: number; lon: number }) => void; className?: string }) {
    const contenedor = useRef<HTMLDivElement>(null);
    const [listo, setListo] = useState(false);
    const [fallo, setFallo] = useState(false);
    const { resolvedTheme } = useTheme();
    const oscuro = useRef(resolvedTheme === "dark");
    const desde = useRef(inicial);
    const avisar = useRef(alMover);
    useEffect(() => {
        avisar.current = alMover;
    });

    useEffect(() => {
        let cancelado = false;
        let mapa: MapaLibre | null = null;
        import("maplibre-gl")
            .then((ml) => {
                if (cancelado || !contenedor.current) return;
                if (!ml.getWorkerUrl()) ml.setWorkerUrl(URL_WORKER);
                const m = new ml.Map({
                    container: contenedor.current,
                    style: {
                        version: 8,
                        sources: { osm: { type: "raster", tiles: [TESELAS_OSM], tileSize: 256, maxzoom: 19, attribution: "© Colaboradores de OpenStreetMap" } },
                        layers: [{ id: "osm", type: "raster", source: "osm", paint: pinturaTeselas(oscuro.current) }],
                    },
                    center: desde.current ? [desde.current.lon, desde.current.lat] : CENTRO_GUATEMALA,
                    zoom: desde.current ? 15 : 11,
                    attributionControl: { compact: true },
                });
                mapa = m;
                m.addControl(new ml.NavigationControl({ showCompass: false }), "top-right");
                m.on("load", () => !cancelado && setListo(true));
                m.on("click", (e) => m.easeTo({ center: e.lngLat, zoom: Math.max(m.getZoom(), 14) }));
                // Acomodar el tamaño también avisa «moveend»: solo cuenta si el centro cambió de lugar.
                const origen: Punto = [m.getCenter().lng, m.getCenter().lat];
                m.on("moveend", () => {
                    const c = m.getCenter();
                    if (metrosEntre(origen, [c.lng, c.lat]) >= 1) avisar.current({ lat: c.lat, lon: c.lng });
                });
            })
            .catch(() => !cancelado && setFallo(true));
        return () => {
            cancelado = true;
            mapa?.remove();
        };
    }, []);

    return (
        <div className={cn("relative overflow-hidden rounded-xl border border-border bg-elevated", className)}>
            <div ref={contenedor} role="region" aria-label="Mapa para elegir el punto de partida" data-testid="elegir-punto" data-listo={listo ? "si" : "no"} className="h-full w-full" />
            {fallo ? (
                <div className="absolute inset-0 grid place-items-center p-4">
                    <Aviso tono="warning" titulo="Mapa no disponible">
                        Este navegador no pudo dibujar el mapa.
                    </Aviso>
                </div>
            ) : (
                <span aria-hidden className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-full">
                    <span className="grid size-9 place-items-center rounded-xl border-2 border-background bg-primary text-primary-foreground shadow-md">
                        <House className="size-5" />
                    </span>
                    <span className="mx-auto block h-3 w-0.5 bg-foreground" />
                </span>
            )}
        </div>
    );
}
