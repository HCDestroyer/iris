// Doble de `@maplibre/maplibre-react-native` (lo nativo no existe en Jest): dibuja los hijos como
// vistas, guarda lo que la app le pide (cámara, cabeceras, tope y borrado de lo guardado) y puede
// fallar como un teléfono sin el mapa.
import { useEffect, useImperativeHandle, type ReactNode, type Ref } from "react";
import { View, type ViewProps } from "react-native";

export const mapa = {
    movimientos: [] as Record<string, unknown>[],
    inicial: null as Record<string, unknown> | null,
    estilo: null as { layers: { id: string; paint?: Record<string, unknown> }[] } | null,
    cabeceras: [] as { match?: string; name: string; value: string }[],
    tope: null as number | null,
    borrados: 0,
    /** El componente nativo lanza al montarse. */
    lanzar: false,
    /** `antes`: el estilo no llega a cargar. `despues`: cargó y luego avisa una falla (faltan calles). */
    fallar: null as "antes" | "despues" | null,
    borrar: async (): Promise<void> => undefined,
};

export function reiniciarMapa() {
    Object.assign(mapa, { movimientos: [], inicial: null, estilo: null, borrados: 0, lanzar: false, fallar: null, borrar: async () => undefined });
}

export function Map({ children, testID, mapStyle, style, onDidFinishLoadingStyle, onDidFailLoadingMap }: { children: ReactNode; testID?: string; mapStyle: never; style?: ViewProps["style"]; onDidFinishLoadingStyle?: () => void; onDidFailLoadingMap?: () => void }) {
    if (mapa.lanzar) {
        throw new Error("MLRNMapView no está en este teléfono");
    }
    useEffect(() => {
        mapa.estilo = mapStyle;
    }, [mapStyle]);
    useEffect(() => {
        if (mapa.fallar !== "antes") {
            onDidFinishLoadingStyle?.();
        }
        if (mapa.fallar) {
            onDidFailLoadingMap?.();
        }
        // Una vez, como el aviso nativo.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return (
        <View testID={testID} style={style}>
            {children}
        </View>
    );
}

export function Camera({ ref, initialViewState }: { ref?: Ref<unknown>; initialViewState: Record<string, unknown> }) {
    useEffect(() => {
        mapa.inicial = initialViewState;
    }, [initialViewState]);
    useImperativeHandle(ref, () => ({
        setStop: async (parada: Record<string, unknown>) => {
            mapa.movimientos.push(parada);
        },
    }));
    return null;
}

export const GeoJSONSource = ({ id, data, children }: { id: string; data: { geometry: { coordinates: unknown[] } }; children: ReactNode }) => (
    <View testID={id} accessibilityLabel={`${data.geometry.coordinates.length} puntos`}>
        {children}
    </View>
);
export const Layer = () => null;
export const Marker = ({ children, lngLat, id }: { children: ReactNode; lngLat: [number, number]; id: string }) => (
    <View testID={`marker-${id}`} accessibilityHint={lngLat.join(",")}>
        {children}
    </View>
);
export const LogManager = { onLog: () => undefined };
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
