import { describe, expect, it } from "vitest";
import { cajaRuta, numeroEnRuta, rutaMapa, saleEnMapa, yaNoEsSuya, ubicacionOrden, textoDistancia, textoViaje, urlDeVista, vistaDeUrl } from "./campo";
import type { OrdenVista, RutaCampo } from "./index";
import { ordenDePrueba } from "./pruebas/fabricas";

function vista(id: number, parcial: Partial<OrdenVista> = {}): OrdenVista {
    return { ...ordenDePrueba(id), reasignada: false, pendientes: 0, rechazos: 0, bloqueada: false, esperandoAdjuntos: false, subidasPendientes: 0, lat: 14.6, lon: -90.5 - id / 100, ...parcial };
}
const parada = (ordenId: number, posicion: number) => ({
    ordenId,
    posicion,
    llegadaEstimada: "2026-10-28T15:00:00Z",
    salidaEstimada: "2026-10-28T16:00:00Z",
    fueraDeVentana: false,
    viajeSeg: 300,
    distanciaM: 2500,
});
const ruta: RutaCampo = {
    id: 9,
    version: 2,
    // Como la manda la API: con la que ya cerró; la 1 de la ruta pasó a otro técnico.
    ordenIds: [1, 2, 3],
    totalParadas: 4,
    paradas: [parada(1, 2), parada(2, 3), parada(3, 4)],
    trazo: [[-90.5, 14.6], [-90.505, 14.6], [-90.51, 14.6], [-90.52, 14.6], [-90.53, 14.6]],
    salidaLat: 14.6,
    salidaLon: -90.5,
};

describe("mi ruta de hoy en el mapa", () => {
    it("numera como la ruta publicada, marca la siguiente y parte el recorrido en la última hecha", () => {
        const r = rutaMapa({ ordenes: [vista(1, { estado: "cerrada" }), vista(2), vista(3)], ruta });
        expect(r.paradas.map((p) => [p.numero, p.estado])).toEqual([[2, "hecha"], [3, "siguiente"], [4, "pendiente"]]);
        expect(r).toMatchObject({ total: 3, faltan: 2, faltanM: 5000, conRuta: true, salida: [-90.5, 14.6] });
        expect(r.trazoHecho).toHaveLength(3);
        expect(r.trazoPorHacer[0]).toEqual([-90.51, 14.6]);
        expect(cajaRuta(r, [-90.6, 14.7])).toEqual([[-90.6, 14.6], [-90.5, 14.7]]);
    });

    it("sin las paradas hechas en el teléfono, lo que falta empieza en el tramo de la siguiente", () => {
        // La 2 (posición 3) está en -90.52; su tramo mide unos 1.080 m: empieza en -90.51.
        const conTramo: RutaCampo = { ...ruta, paradas: (ruta.paradas ?? []).map((p) => (p.ordenId === 2 ? { ...p, distanciaM: 1100 } : p)) };
        const r = rutaMapa({ ordenes: [vista(2), vista(3)], ruta: conTramo });
        expect(r.trazoHecho.at(-1)).toEqual([-90.51, 14.6]);
        expect(r.trazoPorHacer[0]).toEqual([-90.51, 14.6]);
        // En la primera parada no hay nada hecho.
        const primera = rutaMapa({ ordenes: [vista(2), vista(3)], ruta: { ...conTramo, paradas: [{ ...parada(2, 1), distanciaM: 10 }, parada(3, 2)] } });
        expect(primera.trazoHecho).toEqual([]);
    });

    it("una orden que entró después va al final, y no se inventan kilómetros", () => {
        const r = rutaMapa({ ordenes: [vista(2), vista(3), vista(8)], ruta });
        expect(r.paradas.at(-1)).toMatchObject({ numero: 5, llegadaEstimada: null, distanciaM: null });
        expect(r.total).toBe(4);
        expect(r.faltanM).toBeNull();
    });

    it("al cerrar una, las demás conservan su número y el total no crece; un tramo de 0 m cuenta", () => {
        const cero = { ...ruta, paradas: [parada(1, 2), parada(2, 3), { ...parada(3, 4), distanciaM: 0, viajeSeg: 0 }] };
        const antes = rutaMapa({ ordenes: [vista(1), vista(2), vista(3)], ruta: cero });
        const despues = rutaMapa({ ordenes: [vista(1, { estado: "cerrada" }), vista(2), vista(3)], ruta: cero });
        expect(despues.paradas.map((p) => p.numero)).toEqual(antes.paradas.map((p) => p.numero));
        expect([antes.total, despues.total, antes.faltanM, despues.faltanM]).toEqual([3, 3, 5000, 2500]);
    });

    it("si la cerrada ya no está en el teléfono, el recorrido se parte igual y sigue contando", () => {
        // De la 1 (−90.51) a la 2 (−90.52) hay ~1,08 km.
        const r = rutaMapa({ ordenes: [vista(2), vista(3)], ruta: { ...ruta, paradas: [parada(1, 2), { ...parada(2, 3), distanciaM: 1090 }, parada(3, 4)] } });
        expect(r).toMatchObject({ total: 3, faltan: 2 });
        expect(r.trazoPorHacer[0]).toEqual([-90.51, 14.6]);
        expect(r.trazoHecho).toHaveLength(3);
        // El número de la lista es el del mapa, aunque la primera parada ya no sea suya.
        expect(r.paradas.map((p) => p.numero)).toEqual([2, 3].map((id) => numeroEnRuta(ruta, id)));
        expect([numeroEnRuta(ruta, 99), numeroEnRuta(null, 1), numeroEnRuta({ ordenIds: [7, 8] }, 8)]).toEqual([null, null, 2]);
    });

    it("un paquete viejo sin el detalle de paradas numera igual que la lista; sin ubicación usa la del cliente", () => {
        const vieja: RutaCampo = { id: 9, ordenIds: [1, 2, 3] };
        const cliente = { ...ordenDePrueba(3).cliente, id: 1, nombre: "Ana", lat: 14.7, lon: -90.6 } as NonNullable<OrdenVista["cliente"]>;
        const r = rutaMapa({ ordenes: [vista(2), vista(3, { lat: null, lon: null, cliente }), vista(8)], ruta: vieja });
        expect(r.paradas.map((p) => p.numero)).toEqual([2, 3, 4]);
        expect(numeroEnRuta(vieja, 3)).toBe(3);
        expect(r.paradas[1]?.punto).toEqual([-90.6, 14.7]);
        // A medias no vale: nunca mezcla la latitud de la orden con la longitud del cliente.
        expect(ubicacionOrden({ lat: 14.6, lon: null, cliente })).toEqual({ lat: 14.7, lon: -90.6 });
        expect(ubicacionOrden({ lat: 14.6, lon: null })).toBeNull();
    });

    it("parte el recorrido bien en los bordes: todo hecho, nada hecho y una cerrada que falta", () => {
        const partes = (ordenes: OrdenVista[], r: RutaCampo = ruta) => {
            const m = rutaMapa({ ordenes, ruta: r });
            return [m.trazoHecho.length, m.trazoPorHacer.length];
        };
        // Todas terminadas, con y sin ellas en el teléfono: nada por recorrer.
        expect(partes([])).toEqual([5, 0]);
        expect(partes([vista(1, { estado: "cerrada" }), vista(2, { estado: "fallida" }), vista(3, { estado: "cerrada" })])).toEqual([5, 0]);
        // La primera parada se movió a otro día y no se ha hecho ninguna: nada sale como hecho.
        expect(partes([vista(2), vista(3)], { ...ruta, ordenIds: [2, 3], paradas: [parada(2, 3), parada(3, 4)] })).toEqual([0, 5]);
        // Hizo la 1 y las otras dos se movieron a otro día: lo que no recorrió no sale como hecho ni por hacer.
        expect(partes([vista(1, { estado: "cerrada" })], { ...ruta, ordenIds: [1], paradas: [parada(1, 2)] })).toEqual([3, 0]);
        // Lo mismo si además entró una orden nueva, fuera de la ruta: está pendiente, pero ese recorrido no la lleva.
        expect(partes([vista(1, { estado: "cerrada" }), vista(8)], { ...ruta, ordenIds: [1], paradas: [parada(1, 2)] })).toEqual([3, 0]);
        // La 1 sigue en el teléfono (fotos por subir) y la 2, también cerrada, ya no: corta en la 2.
        const corta = { ...ruta, paradas: [parada(1, 2), parada(2, 3), { ...parada(3, 4), distanciaM: 1090 }] };
        expect(rutaMapa({ ordenes: [vista(1, { estado: "cerrada" }), vista(3)], ruta: corta }).trazoPorHacer[0]).toEqual([-90.52, 14.6]);
    });

    it("sin ruta publicada: las órdenes por cita, sin trazo", () => {
        const r = rutaMapa({ ordenes: [vista(1), vista(2, { lat: null, lon: null }), vista(3, { reasignada: true }), vista(4, { estado: "cancelada" })], ruta: null });
        expect(r.paradas.map((p) => [p.numero, p.punto])).toEqual([[1, [-90.51, 14.6]], [2, null]]);
        expect(r).toMatchObject({ conRuta: false, trazoPorHacer: [], faltanM: null, salida: null, total: 2 });
        expect(cajaRuta(rutaMapa({ ordenes: [], ruta: null }))).toBeNull();
    });

    it("textos y dirección de la vista", () => {
        expect([textoDistancia(2640), textoDistancia(452), textoViaje(20), textoViaje(3900)]).toEqual(["2,6 km", "450 m", "1 min", "1 h 05 min"]);
        for (const v of [{ tipo: "mapa" }, { tipo: "mapa", parada: 7 }] as const) {
            expect(vistaDeUrl(urlDeVista(v).split("?")[1] ?? "")).toEqual(v);
        }
        expect(vistaDeUrl("vista=mapa&parada=x")).toEqual({ tipo: "mapa" });
    });

    it("la parada pedida: suya, terminada (en la ruta pero no en el teléfono) o ya de otro", () => {
        const { paradas } = rutaMapa({ ordenes: [vista(2), vista(3)], ruta });
        expect([2, 1, 99, null].map((id) => yaNoEsSuya(id, paradas, ruta))).toEqual([false, false, true, false]);
        expect(yaNoEsSuya(99, paradas, null)).toBe(true);
    });

    it("«Cómo llegar» abre el mapa solo con una orden por hacer que tiene punto en él", () => {
        expect(saleEnMapa(vista(1))).toBe(true);
        for (const o of [{ lon: null }, { reasignada: true }, { estado: "cancelada" }, { estado: "cerrada" }, { estado: "fallida" }] as const) {
            expect(saleEnMapa(vista(1, o))).toBe(false);
        }
    });
});
