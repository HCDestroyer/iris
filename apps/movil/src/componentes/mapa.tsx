// El mapa nativo (MapLibre) de «Mi ruta de hoy». Es el único archivo con la vista de la librería, y
// la pantalla lo carga con `lazy`: si lo nativo falta o falla, la pantalla sigue con la lista.
//
// - Las calles son imágenes de OpenStreetMap con el User-Agent de la app; se guardan solo las vistas,
//   con tope, y nunca se precargan zonas.
// - Las paradas son vistas de React Native (no letras del mapa, que pedirían fuentes a la red): se
//   ven igual sin señal, y el lector de pantalla las nombra.
// - La ubicación propia llega de fuera: el mapa no usa el GPS ni pide permisos.
import { Camera, GeoJSONSource, Layer, LogManager, Map, Marker, OfflineManager, TransformRequestManager, type CameraRef } from "@maplibre/maplibre-react-native";
import type { OrdenVista } from "@iris/sync";
import { nombreCliente, type PuntoMapa, type RutaMapa } from "@iris/sync/campo";
import { Check, House, X } from "lucide-react-native";
import { memo, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import { StyleSheet, Text, View } from "react-native";
import { AGENTE_MAPA, estiloCalles, linea, mismoTrazo, TOPE_CACHE_MAPA, type Encuadre, type Margenes } from "../campo/mapa";
import { useTema } from "../tema/tema";
import { coloresMapa } from "../tema/tokens";
import { Tocable, ZONA_TACTIL } from ".";

// Una vez, antes del primer mapa: cómo se identifica la app, el tope de lo guardado y lo mínimo en el
// registro. Los avisos de red llevan la dirección de cada imagen (la zona): en JS se callan todos y en
// Android el nivel sube a «error». Un error del motor nativo todavía puede nombrar una imagen en
// logcat, que solo leen el sistema y quien conecta el teléfono por USB; la librería no deja apagarlo.
LogManager.onLog(() => true);
LogManager.setLogLevel("error");
TransformRequestManager.addHeader({ id: "iris-agente", match: AGENTE_MAPA.patron, name: "User-Agent", value: AGENTE_MAPA.valor });
OfflineManager.setMaximumAmbientCacheSize(TOPE_CACHE_MAPA).catch(() => undefined);

export interface CamaraMapa {
    mover: (a: Encuadre, margenes: Margenes, duracion: number) => void;
}

export interface PropsMapaRuta {
    ruta: Pick<RutaMapa<OrdenVista>, "paradas" | "salida" | "trazoHecho" | "trazoPorHacer">;
    elegida: number | null;
    yo: PuntoMapa | null;
    inicial: Encuadre & { padding: Margenes };
    camara: Ref<CamaraMapa>;
    alElegir: (ordenId: number) => void;
    /** El mapa no pudo abrir (no cuenta que falten calles sin señal). */
    alFallar: () => void;
}

export default function MapaRuta({ ruta, elegida, yo, inicial, camara, alElegir, alFallar }: PropsMapaRuta) {
    const { oscuro } = useTema();
    const c = coloresMapa(oscuro);
    const estilo = useMemo(() => estiloCalles(oscuro), [oscuro]);
    const hecho = useLinea(ruta.trazoHecho);
    const porHacer = useLinea(ruta.trazoPorHacer);
    const nativa = useRef<CameraRef>(null);
    const cargado = useRef(false);
    useImperativeHandle(
        camara,
        () => ({
            mover: (a, padding, duracion) => {
                try {
                    nativa.current?.setStop({ ...a, padding, duration: duracion, ...(duracion > 0 ? { easing: "ease" as const } : {}) }).catch(() => undefined);
                } catch {
                    // El mapa todavía no termina de abrir: se queda con el encuadre inicial.
                }
            },
        }),
        [],
    );
    return (
        <Map
            testID="mapa-ruta"
            style={StyleSheet.absoluteFill}
            mapStyle={estilo}
            // La atribución va siempre a la vista en la pantalla, no detrás de un botón del mapa.
            attribution={false}
            logo={false}
            compass={false}
            touchRotate={false}
            touchPitch={false}
            onDidFinishLoadingStyle={() => {
                cargado.current = true;
            }}
            onDidFailLoadingMap={() => {
                if (!cargado.current) {
                    alFallar();
                }
            }}
        >
            <Camera ref={nativa} initialViewState={inicial} minZoom={5} maxZoom={19} />
            {hecho ? (
                <GeoJSONSource id="trazo-hecho" data={hecho}>
                    <Layer id="trazo-hecho" type="line" layout={{ "line-cap": "round", "line-join": "round" }} paint={{ "line-color": c.hecho, "line-width": 4, "line-opacity": 0.7, "line-dasharray": [0, 2] }} />
                </GeoJSONSource>
            ) : null}
            {porHacer ? (
                <GeoJSONSource id="trazo-por-hacer" data={porHacer}>
                    <Layer id="trazo-por-hacer-borde" type="line" layout={{ "line-cap": "round", "line-join": "round" }} paint={{ "line-color": c.bordePorHacer, "line-width": 8 }} />
                    <Layer id="trazo-por-hacer" type="line" layout={{ "line-cap": "round", "line-join": "round" }} paint={{ "line-color": c.porHacer, "line-width": 5 }} />
                </GeoJSONSource>
            ) : null}
            {ruta.salida ? (
                <Marker id="salida" lngLat={ruta.salida}>
                    <View accessible accessibilityRole="image" accessibilityLabel="Punto de salida" testID="marca-salida" style={[estilos.salida, { backgroundColor: c.salida, borderColor: c.tinta }]}>
                        <House size={16} color={c.tinta} />
                    </View>
                </Marker>
            ) : null}
            {yo ? (
                <Marker id="yo" lngLat={yo}>
                    <View accessible accessibilityRole="image" accessibilityLabel="Tu ubicación" testID="marca-yo" style={[estilos.haloYo, { backgroundColor: c.haloYo }]}>
                        <View style={[estilos.yo, { backgroundColor: c.yo, borderColor: c.tinta }]} />
                    </View>
                </Marker>
            ) : null}
            {ruta.paradas.map((p) =>
                p.punto ? (
                    <ParadaEnMapa
                        key={p.orden.id}
                        id={p.orden.id}
                        lon={p.punto[0]}
                        lat={p.punto[1]}
                        numero={p.numero}
                        nombre={nombreCliente(p.orden)}
                        estado={p.orden.estado === "fallida" ? "fallida" : p.estado}
                        elegida={p.orden.id === elegida}
                        alElegir={alElegir}
                    />
                ) : null,
            )}
        </Map>
    );
}

/** La línea de un recorrido, la misma mientras no cambien sus puntos: lo nativo no la vuelve a leer. */
function useLinea(puntos: PuntoMapa[]) {
    const [vigentes, setVigentes] = useState(puntos);
    if (!mismoTrazo(vigentes, puntos)) {
        setVigentes(puntos);
    }
    return useMemo(() => linea(vigentes), [vigentes]);
}

const DICHO = { hecha: "hecha", siguiente: "siguiente", pendiente: "pendiente", fallida: "no realizada" } as const;

interface PropsParada {
    id: number;
    lon: number;
    lat: number;
    numero: number;
    nombre: string;
    estado: keyof typeof DICHO;
    elegida: boolean;
    alElegir: (ordenId: number) => void;
}

/** Una parada: solo se vuelve a dibujar si cambia algo suyo (una ruta puede traer 100). */
const ParadaEnMapa = memo(function ParadaEnMapa({ id, lon, lat, numero, nombre, estado, elegida, alElegir }: PropsParada) {
    const { oscuro } = useTema();
    const c = coloresMapa(oscuro);
    const siguiente = estado === "siguiente";
    const lado = siguiente || elegida ? 38 : 28;
    return (
        // La elegida y la siguiente, encima si se tapan.
        <Marker id={`parada-${id}`} lngLat={[lon, lat]} style={{ zIndex: elegida ? 3 : siguiente ? 2 : 1 }}>
            <Tocable
                etiqueta={`Parada ${numero}, ${nombre}, ${DICHO[estado]}`}
                seleccionado={elegida}
                alPresionar={() => alElegir(id)}
                testID={`marca-${id}`}
                estilo={[estilos.zona, siguiente ? { backgroundColor: c.haloSiguiente } : null]}
            >
                <View
                    style={[
                        estilos.marca,
                        { width: lado, height: lado, borderRadius: lado / 2, borderColor: c.tinta, backgroundColor: estado === "fallida" ? c.fallida : estado === "hecha" ? c.hecha : c.parada },
                    ]}
                >
                    {estado === "fallida" ? (
                        <X size={16} color={c.tinta} />
                    ) : estado === "hecha" ? (
                        <Check size={16} color={c.tinta} />
                    ) : (
                        // Sin crecer con la letra del teléfono: el número tiene que caber en la marca.
                        <Text allowFontScaling={false} style={[estilos.numero, { color: c.tinta, fontSize: lado > 30 ? 17 : 14 }]}>
                            {numero}
                        </Text>
                    )}
                </View>
            </Tocable>
        </Marker>
    );
});

const estilos = StyleSheet.create({
    zona: { width: ZONA_TACTIL + 4, height: ZONA_TACTIL + 4, borderRadius: (ZONA_TACTIL + 4) / 2, alignItems: "center", justifyContent: "center" },
    marca: { borderWidth: 2, alignItems: "center", justifyContent: "center" },
    numero: { fontWeight: "700" },
    salida: { width: 28, height: 28, borderRadius: 8, borderWidth: 2, alignItems: "center", justifyContent: "center" },
    haloYo: { width: 42, height: 42, borderRadius: 21, alignItems: "center", justifyContent: "center" },
    yo: { width: 18, height: 18, borderRadius: 9, borderWidth: 3 },
});
