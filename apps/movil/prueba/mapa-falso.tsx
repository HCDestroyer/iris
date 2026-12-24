// Doble de `@maplibre/maplibre-react-native` (lo nativo no existe en Jest): guarda lo que la app le
// pide (cámara, cabeceras, tope, nivel de registro y borrado de lo guardado) y puede fallar como un
// teléfono sin el mapa. Es tan estricto como la librería 11.5.2: los hijos se montan después de medir
// el mapa, `setStop` lanza si la cámara no está montada, los márgenes van en px enteros, las
// coordenadas son números, `Marker` lleva un solo hijo y vive dentro de `Map`, y los `id` no se repiten.
import { Children, createContext, useContext, useEffect, useImperativeHandle, useRef, useState, type ReactElement, type ReactNode, type Ref } from "react";
import { StyleSheet, View, type StyleProp, type ViewProps, type ViewStyle } from "react-native";

export const mapa = {
    movimientos: [] as Record<string, unknown>[],
    inicial: null as Record<string, unknown> | null,
    estilo: null as { layers: { id: string; type: string; paint?: Record<string, unknown> }[] } | null,
    cabeceras: [] as { match?: string; name: string; value: string }[],
    tope: null as number | null,
    nivel: null as string | null,
    borrados: 0,
    /** Cuántas veces se dibujó cada marca y cuántos GeoJSON distintos recibió cada fuente. */
    dibujos: {} as Record<string, number>,
    datos: {} as Record<string, unknown[]>,
    /** La cámara montada, para llamarla como si llegara tarde. */
    camara: null as { setStop: (p: Record<string, unknown>) => Promise<void> } | null,
    /** El componente nativo lanza al montarse. */
    lanzar: false,
    /** `antes`: el estilo no llega a cargar. `despues`: cargó y luego avisa una falla. */
    fallar: null as "antes" | "despues" | null,
    borrar: async (): Promise<void> => undefined,
};

export function reiniciarMapa() {
    Object.assign(mapa, { movimientos: [], inicial: null, estilo: null, borrados: 0, dibujos: {}, datos: {}, camara: null, lanzar: false, fallar: null, borrar: async () => undefined });
}

const Dentro = createContext<Set<string> | null>(null);

function useDentroDelMapa(id: string) {
    const ids = useContext(Dentro);
    if (!ids) {
        throw new Error(`«${id}» fuera de Map`);
    }
    useEffect(() => {
        if (ids.has(id)) {
            throw new Error(`id repetido en el mapa: ${id}`);
        }
        ids.add(id);
        return () => void ids.delete(id);
    }, [ids, id]);
}

const numeros = (v: unknown, cuantos: number, que: string) => {
    if (!Array.isArray(v) || v.length !== cuantos || !v.every((n) => typeof n === "number" && Number.isFinite(n))) {
        throw new Error(`${que}: se esperaban ${cuantos} números y llegó ${JSON.stringify(v)}`);
    }
};

function validarParada(p: Record<string, unknown>) {
    if (p.center !== undefined) {
        numeros(p.center, 2, "center");
    }
    if (p.bounds !== undefined) {
        numeros(p.bounds, 4, "bounds");
        const [oeste, sur, este, norte] = p.bounds as number[];
        if ((oeste ?? 0) > (este ?? 0) || (sur ?? 0) > (norte ?? 0)) {
            throw new Error("bounds al revés");
        }
    }
    for (const [lado, px] of Object.entries((p.padding ?? {}) as Record<string, number>)) {
        if (!Number.isInteger(px) || px < 0) {
            throw new Error(`padding.${lado}: ${px} no es un entero`);
        }
    }
}

export function Map({ children, testID, mapStyle, style, onDidFinishLoadingStyle, onDidFailLoadingMap }: { children: ReactNode; testID?: string; mapStyle: never; style?: ViewProps["style"]; onDidFinishLoadingStyle?: () => void; onDidFailLoadingMap?: () => void }) {
    if (mapa.lanzar) {
        throw new Error("MLRNMapView no está en este teléfono");
    }
    const [ids] = useState(() => new Set<string>());
    // La librería monta el mapa nativo (y sus hijos) después del primer `onLayout`.
    const [medido, setMedido] = useState(false);
    useEffect(() => {
        const t = setTimeout(() => setMedido(true), 0);
        return () => clearTimeout(t);
    }, []);
    useEffect(() => {
        mapa.estilo = mapStyle;
    }, [mapStyle]);
    useEffect(() => {
        if (!medido) {
            return;
        }
        if (mapa.fallar !== "antes") {
            onDidFinishLoadingStyle?.();
        }
        if (mapa.fallar) {
            onDidFailLoadingMap?.();
        }
        // Una vez, como el aviso nativo.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [medido]);
    return (
        <View testID={testID} style={style}>
            {medido ? <Dentro.Provider value={ids}>{children}</Dentro.Provider> : null}
        </View>
    );
}

export function Camera({ ref, initialViewState }: { ref?: Ref<unknown>; initialViewState: Record<string, unknown> }) {
    useDentroDelMapa("camara");
    validarParada(initialViewState);
    const montada = useRef(false);
    useEffect(() => {
        mapa.inicial = initialViewState;
    }, [initialViewState]);
    useEffect(() => {
        montada.current = true;
        return () => {
            montada.current = false;
        };
    }, []);
    useImperativeHandle(ref, () => {
        // Lanza al llamarla (no rechaza): así lo hace la librería.
        const setStop = (parada: Record<string, unknown>) => {
            if (!montada.current) {
                throw new Error("NativeCameraComponent ref is null, wait for the map being initialized");
            }
            validarParada(parada);
            mapa.movimientos.push(parada);
            return Promise.resolve();
        };
        mapa.camara = { setStop };
        return { setStop };
    });
    return null;
}

const Fuente = createContext(false);

export function GeoJSONSource({ id, data, children }: { id: string; data: { geometry: { type: string; coordinates: unknown[] } }; children: ReactNode }) {
    useDentroDelMapa(id);
    if (data.geometry.type === "LineString" && data.geometry.coordinates.length < 2) {
        throw new Error("Una línea necesita dos puntos o más");
    }
    useEffect(() => {
        (mapa.datos[id] ??= []).push(data);
    }, [id, data]);
    return (
        <View testID={id} accessibilityLabel={`${data.geometry.coordinates.length} puntos`}>
            <Fuente.Provider value={true}>{children}</Fuente.Provider>
        </View>
    );
}

export function Layer({ id }: { id: string }) {
    useDentroDelMapa(`capa ${id}`);
    if (!useContext(Fuente)) {
        throw new Error(`La capa «${id}» no tiene fuente`);
    }
    return null;
}

export function Marker({ children, lngLat, id, style }: { children: ReactElement; lngLat: [number, number]; id: string; style?: StyleProp<ViewStyle> }) {
    useDentroDelMapa(id);
    numeros(lngLat, 2, `Marker ${id}`);
    Children.only(children);
    useEffect(() => {
        mapa.dibujos[id] = (mapa.dibujos[id] ?? 0) + 1;
    });
    return (
        // En Android `style` va en la vista nativa (de ahí sale el orden, `zIndex`), con estos de base.
        <View testID={`marker-${id}`} accessibilityHint={lngLat.join(",")} style={StyleSheet.flatten([{ flex: 0, alignSelf: "flex-start", overflow: "visible" }, style])}>
            {children}
        </View>
    );
}

export const LogManager = {
    onLog: () => undefined,
    setLogLevel: (nivel: string) => {
        if (!["error", "warn", "info", "debug", "verbose"].includes(nivel)) {
            throw new Error(`Nivel desconocido: ${nivel}`);
        }
        mapa.nivel = nivel;
    },
};
export const TransformRequestManager = {
    addHeader: (o: { match?: string; name: string; value: string }) => {
        mapa.cabeceras.push(o);
        return "id";
    },
};
export const OfflineManager = {
    setMaximumAmbientCacheSize: async (n: number) => {
        mapa.tope = n;
    },
    clearAmbientCache: () => {
        mapa.borrados += 1;
        return mapa.borrar();
    },
};
