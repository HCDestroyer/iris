// «Mi ruta de hoy» en el mapa con el motor real sobre memoria y el doble del mapa nativo: paradas,
// recorrido, tarjeta, hoja con todas, «Atrás» de Android, sin señal, sin ruta, sin ubicación y sin
// mapa. El dibujo y los gestos del mapa de verdad se validan en un teléfono.
import type { OrdenCampo, RutaCampo } from "@iris/sync";
import { hoyEnGuatemala } from "@iris/sync/campo";
import { montar, ordenDePrueba, paqueteDePrueba, type Montaje } from "@iris/sync/pruebas";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react-native";
import { BackHandler, Linking, StyleSheet } from "react-native";
import { State } from "react-native-gesture-handler";
import { fireGestureHandler, getByGestureTestId } from "react-native-gesture-handler/jest-utils";
import { avisosMapa, desdeCuando, encuadre, linea, TOPE_CACHE_MAPA } from "../src/campo/mapa";
import { ESPERA_BORRAR_MAPA_MS, vaciarCacheMapa } from "../src/campo/mapa-cache";
import "../src/componentes/mapa";
import { abrirCampo, avisoArriba, type OpcionesArnes } from "./arnes";
import { mapa, reiniciarMapa } from "./mapa-falso";

jest.mock("expo-camera", () => ({ CameraView: () => null, useCameraPermissions: () => [null, jest.fn()] }));

const parada = (ordenId: number, posicion: number, extra = {}) => ({
    ordenId,
    posicion,
    llegadaEstimada: `2026-10-28T${14 + posicion}:51:00Z`,
    salidaEstimada: `2026-10-28T${15 + posicion}:20:00Z`,
    fueraDeVentana: false,
    viajeSeg: 240,
    distanciaM: 2600,
    ...extra,
});

const RUTA: RutaCampo = {
    id: 9,
    version: 2,
    ordenIds: [1, 2, 3],
    totalParadas: 3,
    paradas: [parada(1, 1), parada(2, 2), parada(3, 3)],
    trazo: [[-90.5, 14.6], [-90.51, 14.6], [-90.515, 14.605], [-90.52, 14.61], [-90.53, 14.62]],
    salidaLat: 14.6,
    salidaLon: -90.5,
    terminaEn: "2026-10-28T20:25:00Z",
};

const ORDENES: OrdenCampo[] = [
    ordenDePrueba(1, { estado: "cerrada", finalizadaEn: "2026-10-28T15:40:00Z", lat: 14.6, lon: -90.51 }),
    ordenDePrueba(2, {
        tipo: "cambio_equipo",
        lat: 14.61,
        lon: -90.52,
        cita: { inicio: "2026-10-28T16:00:00Z", fin: "2026-10-28T17:00:00Z", ventanaInicio: "2026-10-28T16:00:00Z", ventanaFin: "2026-10-28T18:00:00Z" } as OrdenCampo["cita"],
    }),
    ordenDePrueba(3, { lat: 14.62, lon: -90.53 }),
];

async function conRuta(ruta: RutaCampo | null = RUTA, ordenes = ORDENES): Promise<Montaje> {
    const m = await montar({}, false);
    m.transporte.paquete = (fecha) => {
        const base = paqueteDePrueba(fecha);
        delete base.ruta;
        return { ...base, ordenes, ...(ruta ? { ruta } : {}) };
    };
    await m.motor.cargarPaquete(hoyEnGuatemala());
    return m;
}

/** Abre Hoy y toca «Ruta de hoy», como el técnico. */
async function abrirMapa(m: Montaje, o: OpcionesArnes = {}) {
    await abrirCampo(m, o);
    await fireEvent.press(await screen.findByTestId("mosaico-ruta"));
    await screen.findByTestId("mi-ruta");
}

/** «Atrás» de Android: el último que se registró decide primero, como el sistema. */
function espiarAtras() {
    type Oyente = Parameters<typeof BackHandler.addEventListener>[1];
    const oyentes: Oyente[] = [];
    jest.spyOn(BackHandler, "addEventListener").mockImplementation((_e, fn) => {
        oyentes.push(fn);
        return { remove: () => void oyentes.splice(oyentes.indexOf(fn), 1) };
    });
    return async () => {
        await act(async () => {
            [...oyentes].reverse().some((fn) => fn({} as Parameters<Oyente>[0]) === true);
        });
    };
}

beforeEach(() => reiniciarMapa());
afterEach(() => jest.restoreAllMocks());

describe.each(["light", "dark"] as const)("mi ruta en el mapa (%s)", (esquema) => {
    it("«Ruta de hoy» abre el mapa con las paradas, la salida, el recorrido y la siguiente en la tarjeta", async () => {
        await abrirMapa(await conRuta(), { esquema });
        expect(await screen.findByTestId("mapa-ruta")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Parada 1, Cliente 1, hecha" })).toBeTruthy();
        expect(screen.getByRole("button", { name: "Parada 2, Cliente 2, siguiente", selected: true })).toBeTruthy();
        expect(screen.getByRole("button", { name: "Parada 3, Cliente 3, pendiente" })).toBeTruthy();
        expect(screen.getByLabelText("Punto de salida")).toBeTruthy();
        // El recorrido se parte en la última hecha.
        expect(screen.getByTestId("trazo-hecho").props.accessibilityLabel).toBe("2 puntos");
        expect(screen.getByTestId("trazo-por-hacer").props.accessibilityLabel).toBe("4 puntos");
        expect(screen.getByTestId("resumen-ruta")).toHaveTextContent("1 de 3 hecha · faltan 5,2 km · termina 14:25");
        const tarjeta = within(screen.getByTestId("tarjeta-parada"));
        for (const texto of ["Siguiente · parada 2", "Cita 10:00–12:00", "Cliente 2", "Cambio de equipo · Calle 2, zona 1", "4 min", "2,6 km · llegada estimada 10:51"]) {
            expect(tarjeta.getByText(texto)).toBeTruthy();
        }
        // Pantalla completa: sin la isla de menú. La atribución, a la vista.
        expect(screen.queryByRole("tab", { name: /Agenda/ })).toBeNull();
        expect(screen.getByText("© OpenStreetMap")).toBeTruthy();
        expect(mapa.inicial).toMatchObject({ bounds: [-90.53, 14.6, -90.5, 14.62] });
        expect(mapa.estilo?.layers.find((l) => l.id === "osm")?.paint).toEqual(esquema === "dark" ? expect.objectContaining({ "raster-brightness-max": 0.62 }) : undefined);
        // Botones de 44 px o más.
        expect(StyleSheet.flatten(screen.getByTestId("marca-1").props.style).height).toBeGreaterThanOrEqual(44);
    });
});

describe("moverse por la ruta", () => {
    it("tocar una parada la muestra en la tarjeta; «Cómo llegar» y «Ver orden» son de esa parada", async () => {
        const abrir = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
        await abrirMapa(await conRuta());
        await fireEvent.press(await screen.findByTestId("marca-3"));
        expect(within(screen.getByTestId("tarjeta-parada")).getByText("Cliente 3")).toBeTruthy();
        expect(mapa.movimientos.at(-1)).toMatchObject({ center: [-90.53, 14.62], duration: 0 });
        await fireEvent.press(screen.getByTestId("como-llegar"));
        expect(abrir).toHaveBeenCalledWith("https://www.google.com/maps/dir/?api=1&destination=14.62,-90.53");
        await fireEvent.press(screen.getByTestId("ver-orden"));
        expect(await screen.findByText(/OT-000003/)).toBeTruthy();
        expect(screen.queryByTestId("mi-ruta")).toBeNull();
    });

    it("la hoja se abre con el botón o deslizando, «Atrás» la cierra y otro «Atrás» vuelve a Hoy", async () => {
        const atras = espiarAtras();
        await abrirMapa(await conRuta());
        await fireEvent.press(await screen.findByRole("button", { name: "Ver las 3 paradas" }));
        expect(screen.getByText("3 paradas · 7,8 km")).toBeTruthy();
        // En el orden de la ruta, la hecha primero.
        expect(screen.getAllByTestId(/^fila-/).map((f) => f.props.testID)).toEqual(["fila-1", "fila-2", "fila-3"]);
        expect(screen.getByRole("button", { name: /Siguiente · parada 2, Cliente 2, .*llegada estimada 10:51/ })).toBeTruthy();
        await atras();
        expect(screen.queryByTestId("lista-paradas")).toBeNull();
        expect(screen.getByTestId("mi-ruta")).toBeTruthy();

        const deslizar = (translationY: number) =>
            act(async () => {
                fireGestureHandler(getByGestureTestId("gesto-hoja"), [{ state: State.BEGAN }, { state: State.ACTIVE }, { translationY }, { state: State.END, translationY }]);
                await Promise.resolve();
            });
        await deslizar(-80);
        await waitFor(() => expect(screen.getByTestId("lista-paradas")).toBeTruthy());
        // Elegir en la lista cierra la hoja y deja esa parada en la tarjeta.
        await fireEvent.press(screen.getByTestId("fila-3"));
        expect(within(screen.getByTestId("tarjeta-parada")).getByText("Cliente 3")).toBeTruthy();

        await atras();
        expect(screen.queryByTestId("mi-ruta")).toBeNull();
        expect(screen.getByTestId("mosaico-ruta")).toBeTruthy();
    });

    it("las que ya terminó y salieron del teléfono cuentan como hechas y conservan los números", async () => {
        await abrirMapa(await conRuta(RUTA, ORDENES.slice(1)));
        expect(await screen.findByRole("button", { name: "Parada 2, Cliente 2, siguiente" })).toBeTruthy();
        expect(screen.getByTestId("resumen-ruta")).toHaveTextContent("1 de 3 hecha · faltan 5,2 km · termina 14:25");
        await fireEvent.press(screen.getByTestId("alternar-lista"));
        expect(screen.getByText("3 paradas · 7,8 km")).toBeTruthy();
        expect(screen.getByText("Una ya hecha no está en el teléfono.")).toBeTruthy();
    });

    it("todas hechas: lo dice y no inventa una siguiente", async () => {
        await abrirMapa(await conRuta({ ...RUTA, ordenIds: [1] }, [ORDENES[0] as OrdenCampo]));
        expect(await screen.findByTestId("ruta-terminada")).toBeTruthy();
        expect(screen.queryByTestId("tarjeta-parada")).toBeNull();
    });
});

describe("dónde estoy", () => {
    it("dibuja la lectura, centra en ella y el segundo toque vuelve a toda la ruta", async () => {
        const posicion = jest.fn(async () => ({ lat: 14.605, lon: -90.515, precision: 8 }));
        await abrirMapa(await conRuta(), { servicios: { posicion } });
        expect(await screen.findByLabelText("Tu ubicación")).toBeTruthy();
        await fireEvent.press(screen.getByRole("button", { name: "Centrar en mi ubicación" }));
        await waitFor(() => expect(mapa.movimientos.at(-1)).toMatchObject({ center: [-90.515, 14.605] }));
        await fireEvent.press(await screen.findByRole("button", { name: "Ver toda la ruta" }));
        expect(mapa.movimientos.at(-1)).toMatchObject({ bounds: [-90.53, 14.6, -90.5, 14.62] });
    });

    it("sin permiso o sin lectura no hay punto, y centrar muestra toda la ruta diciéndolo", async () => {
        await abrirMapa(await conRuta());
        await screen.findByTestId("mapa-ruta");
        expect(screen.queryByLabelText("Tu ubicación")).toBeNull();
        await fireEvent.press(screen.getByTestId("centrar"));
        await waitFor(() => expect(avisoArriba()).toHaveTextContent(/No se pudo leer tu ubicación. Se muestra toda la ruta./));
        expect(mapa.movimientos.at(-1)).toHaveProperty("bounds");
    });

    it("deja de leer la ubicación al salir del mapa", async () => {
        const posicion = jest.fn(async () => null);
        await abrirMapa(await conRuta(), { servicios: { posicion } });
        jest.useFakeTimers();
        try {
            await fireEvent.press(screen.getByTestId("volver-mapa"));
            const antes = posicion.mock.calls.length;
            await act(async () => {
                jest.advanceTimersByTime(120_000);
            });
            expect(posicion.mock.calls.length).toBe(antes);
        } finally {
            jest.useRealTimers();
        }
    });
});

describe("lo que puede faltar", () => {
    it("sin ruta publicada: por hora de cita, sin recorrido, y lo dice", async () => {
        await abrirMapa(await conRuta(null));
        expect(await screen.findByLabelText("Despacho no ha publicado tu ruta: van por hora de cita")).toBeTruthy();
        expect(screen.queryByTestId("trazo-por-hacer")).toBeNull();
        expect(screen.queryByText(/llegada estimada/)).toBeNull();
        expect(screen.getByTestId("resumen-ruta")).toHaveTextContent("1 de 3 hecha");
    });

    it("una orden sin ubicación está en la lista y no en el mapa", async () => {
        await abrirMapa(await conRuta(RUTA, [...ORDENES.slice(0, 2), ordenDePrueba(3, { lat: null, lon: null })]));
        await screen.findByTestId("mapa-ruta");
        expect(screen.queryByTestId("marca-3")).toBeNull();
        await fireEvent.press(screen.getByTestId("alternar-lista"));
        expect(within(screen.getByTestId("fila-3")).getByText("Sin ubicación en el mapa")).toBeTruthy();
        await fireEvent.press(screen.getByTestId("fila-3"));
        expect(screen.getByText("Sin ubicación: no sale en el mapa")).toBeTruthy();
    });

    it("ruta desactualizada y en línea recta: dos avisos y los tiempos como aproximados", async () => {
        await abrirMapa(await conRuta({ ...RUTA, desactualizada: true, degradada: true, paradas: [parada(1, 1), parada(2, 2, { fueraDeVentana: true }), parada(3, 3)] }));
        expect(await screen.findByLabelText("Tu ruta cambió: despacho publicará otra")).toBeTruthy();
        expect(screen.getByLabelText("En línea recta: tiempos y km aproximados")).toBeTruthy();
        expect(screen.getByText("Unos 4 min")).toBeTruthy();
        expect(screen.getByText("Llegarías fuera de la hora acordada")).toBeTruthy();
    });

    it("una parada pasó a otro técnico: las suyas sin recorrido, con su número, y lo dice", async () => {
        const suyas: RutaCampo = { ...RUTA, trazoRetirado: true, ordenIds: [1, 3], paradas: [parada(1, 1), parada(3, 3)] };
        delete suyas.trazo;
        await abrirMapa(await conRuta(suyas, ORDENES.filter((o) => o.id !== 2)));
        expect(await screen.findByLabelText("Una parada pasó a otro técnico: ves las tuyas sin el recorrido")).toBeTruthy();
        // La que se fue no cuenta como hecha, aunque deje un hueco en la numeración.
        expect(screen.getByTestId("resumen-ruta")).toHaveTextContent(/^1 de 2 hecha/);
        expect(screen.getByRole("button", { name: "Parada 3, Cliente 3, siguiente" })).toBeTruthy();
        expect(screen.queryByTestId("trazo-por-hacer")).toBeNull();
        expect(screen.queryByTestId("trazo-hecho")).toBeNull();
    });

    it("con la primera parada reasignada, la segunda sigue siendo la 2 en Hoy y en el mapa", async () => {
        const m = await conRuta({ ...RUTA, ordenIds: [2, 3], paradas: [parada(2, 2), parada(3, 3)] }, ORDENES.slice(1));
        await abrirCampo(m);
        expect(within(await screen.findByTestId("siguiente-orden")).getByLabelText("Parada 2")).toBeTruthy();
        expect(screen.getByLabelText("Parada 3")).toBeTruthy();
        await fireEvent.press(screen.getByTestId("mosaico-ruta"));
        expect(await screen.findByRole("button", { name: "Parada 2, Cliente 2, siguiente" })).toBeTruthy();
        expect(screen.getByRole("button", { name: "Parada 3, Cliente 3, pendiente" })).toBeTruthy();
        expect(screen.getByTestId("resumen-ruta")).toHaveTextContent(/^0 de 2 hechas/);
    });

    it("sin señal: dice desde cuándo es la ruta, y paradas y recorrido se ven igual aunque falten calles", async () => {
        const m = await conRuta();
        mapa.fallar = "despues";
        m.transporte.sinRed = true;
        await act(async () => {
            m.motor.establecerConexion(false);
        });
        await abrirMapa(m, { enLinea: () => false });
        expect(await screen.findByTestId("aviso-sin_senal")).toHaveTextContent(/^Sin señal · ruta guardada/);
        expect(screen.getByTestId("mapa-ruta")).toBeTruthy();
        expect(screen.getByTestId("trazo-por-hacer")).toBeTruthy();
        expect(screen.getByTestId("marca-2")).toBeTruthy();
    });

    it.each(["lanza", "no carga"])("si el mapa nativo %s, queda la lista con la siguiente parada", async (modo) => {
        jest.spyOn(console, "error").mockImplementation(() => undefined);
        mapa.lanzar = modo === "lanza";
        mapa.fallar = modo === "lanza" ? null : "antes";
        await abrirMapa(await conRuta());
        expect(await screen.findByTestId("aviso-sin-mapa")).toHaveTextContent("El mapa no abrió: aquí están tus paradas");
        expect(screen.queryByTestId("mapa-ruta")).toBeNull();
        expect(within(screen.getByTestId("tarjeta-parada")).getByText("Cliente 2")).toBeTruthy();
        await fireEvent.press(screen.getByTestId("fila-3"));
        expect(await screen.findByText(/OT-000003/)).toBeTruthy();
    });
});

describe("calles del mapa", () => {
    it("se identifica solo ante OpenStreetMap, con el nombre de la app y sin datos de nadie", async () => {
        const [cabecera] = mapa.cabeceras;
        expect(cabecera).toMatchObject({ name: "User-Agent" });
        expect(cabecera?.value).toMatch(/^IrisCampo\/\S+ \(gt\.horus\.iris\.campo\)$/);
        const patron = new RegExp(cabecera?.match ?? "");
        expect(patron.test("https://tile.openstreetmap.org/12/1/2.png")).toBe(true);
        expect(patron.test("https://iris.prueba/tile.openstreetmap.org/")).toBe(false);
        expect(mapa.tope).toBe(TOPE_CACHE_MAPA);
    });

    it("al cerrar sesión se borran las guardadas; si lo nativo falla o tarda, no detiene el cierre", async () => {
        await vaciarCacheMapa();
        expect(mapa.borrados).toBe(1);
        mapa.borrar = () => Promise.reject(new Error("sin módulo"));
        await expect(vaciarCacheMapa()).resolves.toBeUndefined();
        jest.useFakeTimers();
        try {
            mapa.borrar = () => new Promise(() => undefined);
            const fin = vaciarCacheMapa();
            await jest.advanceTimersByTimeAsync(ESPERA_BORRAR_MAPA_MS);
            await expect(fin).resolves.toBeUndefined();
        } finally {
            jest.useRealTimers();
        }
    });
});

describe("cuentas del mapa", () => {
    it("encuadre: una zona, un punto si todo está junto y Guatemala sin nada", () => {
        expect(encuadre([[-90.6, 14.5], [-90.5, 14.7]])).toEqual({ bounds: [-90.6, 14.5, -90.5, 14.7] });
        expect(encuadre([[-90.5, 14.6], [-90.5, 14.6]])).toEqual({ center: [-90.5, 14.6], zoom: 15 });
        expect(encuadre(null)).toMatchObject({ zoom: 11 });
        expect(linea([[-90.5, 14.6]])).toBeNull();
    });

    it("desde cuándo: la hora si es de hoy, la fecha si no; y lo de otro día se dice", () => {
        const ahora = Date.parse("2026-10-28T18:00:00Z");
        const ayer = Date.parse("2026-10-27T13:40:00Z");
        expect(desdeCuando(Date.parse("2026-10-28T13:40:00Z"), ahora)).toBe("a las 07:40");
        expect(desdeCuando(ayer, ahora)).toMatch(/^el 27 oct.*07:40$/);
        const ruta = { conRuta: true, desactualizada: false, aproximada: false, paradas: [], trazoHecho: [], trazoPorHacer: RUTA.trazo as [number, number][] };
        expect(avisosMapa(ruta, { conexion: "sin_conexion", fecha: "2026-10-27", ultimaSincronizacion: ayer, ruta: RUTA }, ahora).map((a) => a.tipo)).toEqual(["sin_senal", "otro_dia"]);
        expect(avisosMapa(ruta, { conexion: "en_linea", fecha: "2026-10-28", ultimaSincronizacion: ahora, ruta: RUTA }, ahora)).toEqual([]);
    });
});
