import type { OrdenVista, RutaCampo } from "@iris/sync";
import { rutaMapa } from "@iris/sync/campo";
import { describe, expect, it } from "vitest";
import { comoLlegarA } from "./gps";
import { avisosMapa, cercaDe, manejoParada, rellenoEncuadre, resumenRuta, sinSobrante, sinTramos, textoEstadoParada, textoGuardada, textoTermina } from "./mapa";

const AHORA = Date.parse("2026-12-23T16:00:00Z"); // 10:00 en Guatemala
const orden = (id: number, parcial: Partial<OrdenVista> = {}) => ({ id, estado: "programada", reasignada: false, lat: 14.6, lon: -90.5, finalizadaEn: null, enSitioEn: null, pausadaDesde: null, ...parcial }) as OrdenVista;
const parada = (ordenId: number, posicion: number) => ({ ordenId, posicion, llegadaEstimada: "2026-12-23T15:51:00Z", salidaEstimada: "2026-12-23T16:30:00Z", fueraDeVentana: false, viajeSeg: 240, distanciaM: 2600 });
const publicada: RutaCampo = { id: 1, ordenIds: [1, 2, 3], totalParadas: 3, paradas: [parada(1, 1), parada(2, 2), parada(3, 3)], terminaEn: "2026-12-23T20:25:00Z" };
const con = (ordenes: OrdenVista[], ruta: RutaCampo | null = publicada) => rutaMapa({ ordenes, ruta });
const claves = (r: ReturnType<typeof con>, extra: Partial<Parameters<typeof avisosMapa>[0]> = {}) =>
    avisosMapa({ ruta: r, enLinea: true, guardadaEn: AHORA, fecha: "2026-12-23", faltanTeselas: false, ahora: AHORA, ...extra }).map((a) => a.clave);

describe("textos de «Mi ruta de hoy» en el mapa", () => {
    it("resume el avance solo con lo que se sabe", () => {
        const dia = [orden(1, { estado: "cerrada" }), orden(2), orden(3)];
        expect(resumenRuta(con(dia))).toBe("1 de 3 hechas · faltan 5,2 km");
        expect([textoTermina(con(dia)), textoTermina(con(dia, null)), textoTermina(con([orden(1, { estado: "cerrada" })]))]).toEqual(["termina 14:25", null, null]);
        // La 1 ya no está en el teléfono: si la ruta la trae, está hecha; si no, pasó a otro técnico.
        expect(resumenRuta(con([orden(2), orden(3)]))).toMatch(/^1 de 3 hechas · /);
        expect(resumenRuta(con([orden(2), orden(3)], { ...publicada, ordenIds: [2, 3], paradas: [parada(2, 2), parada(3, 3)] }))).toMatch(/^0 de 2 hechas · /);
        expect(resumenRuta(con(dia, null))).toBe("1 de 3 hechas");
        expect(resumenRuta(con([orden(1, { estado: "cerrada" })], null))).toBe("1 parada hecha");
        expect(resumenRuta(con([], null))).toBe("Sin paradas");
    });

    it("dice desde cuándo es la ruta guardada", () => {
        expect(textoGuardada(Date.parse("2026-12-23T13:40:00Z"), true, AHORA)).toBe("ruta guardada a las 07:40");
        expect(textoGuardada(Date.parse("2026-12-22T23:05:00Z"), true, AHORA)).toMatch(/^ruta guardada el 22 dic.* 17:05$/);
        expect(textoGuardada(null, false, AHORA)).toBe("órdenes guardadas");
    });

    it("avisa lo que hace falta, y nada de más", () => {
        expect(claves(con([orden(2), orden(3)]))).toEqual([]);
        expect(claves(con([orden(2, { lat: null }), orden(3)], { ...publicada, desactualizada: true, degradada: true }), { enLinea: false, faltanTeselas: true })).toEqual(["sin_senal", "cambio", "recta", "sin_ubicacion", "teselas"]);
        // Sin recorrido porque una parada pasó a otro técnico: no se habla de línea recta.
        expect(claves(con([orden(2)], { ...publicada, desactualizada: true, degradada: true }), { trazoRetirado: true })).toEqual(["cambio", "sin_trazo"]);
        expect(claves(con([orden(2)], null))).toEqual(["sin_ruta"]);
        expect(claves(con([orden(2)]), { fecha: "2026-12-22" })).toEqual(["otro_dia"]);
        expect(claves(con([], null))).toEqual([]);
    });

    it("la parada: su estado y el manejo, que se quita al llegar", () => {
        const r = con([orden(1, { estado: "fallida" }), orden(2), orden(3)]);
        expect(r.paradas.map(textoEstadoParada)).toEqual(["No realizada · parada 1", "Siguiente · parada 2", "Parada 3"]);
        expect(r.siguiente && manejoParada(r.siguiente)).toEqual({ tiempo: "4 min", detalle: "2,6 km · llegada estimada 09:51" });
        const enSitio = con([orden(2, { estado: "en_sitio" })]).siguiente;
        expect(enSitio && [textoEstadoParada(enSitio), manejoParada(enSitio)]).toEqual(["Estás aquí · parada 2", null]);
        expect(con([orden(9)], null).paradas.map(manejoParada)).toEqual([null]);
    });

    it("sin recorrido no quedan kilómetros, minutos ni hora de terminar", () => {
        const r = sinTramos(con([orden(2), orden(3)]));
        expect(resumenRuta(r)).toBe("1 de 3 hechas");
        expect(textoTermina(r)).toBeNull();
        expect([...r.paradas, r.siguiente].map((p) => p && manejoParada(p))).toEqual([null, null, null]);
    });

    it("hizo la 1 y las demás se movieron: lo que sobra del recorrido no sale como por recorrer", () => {
        const trazo = [[-90.5, 14.6], [-90.51, 14.6], [-90.52, 14.6], [-90.53, 14.6]];
        const movidas = { ...publicada, trazo, ordenIds: [1], paradas: [parada(1, 1)] };
        const r = con([orden(1, { estado: "cerrada", lon: -90.51 })], movidas);
        expect(r.trazoPorHacer.length).toBeGreaterThan(1);
        expect(sinSobrante(r)).toMatchObject({ trazoPorHacer: [], trazoHecho: r.trazoHecho });
        expect([resumenRuta(r), textoTermina(r)]).toEqual(["1 parada hecha", null]);
        // Con algo pendiente no se toca.
        const pendiente = con([orden(1, { estado: "cerrada" }), orden(2)], { ...publicada, trazo });
        expect(sinSobrante(pendiente)).toBe(pendiente);
    });

    it("el encuadre siempre deja sitio para dibujar, también en una pantalla baja con letra grande", () => {
        expect(rellenoEncuadre(844, 80, 300)).toEqual({ top: 112, bottom: 356 });
        const { top, bottom } = rellenoEncuadre(640, 200, 390);
        expect(640 - top - bottom).toBeGreaterThanOrEqual(40);
    });

    it("«Cómo llegar» lleva al mismo lugar que la parada del mapa", () => {
        const cliente = { lat: 14.7, lon: -90.6 } as OrdenVista["cliente"];
        const casos = [orden(2), orden(2, { cliente }), orden(2, { lat: null, lon: null, cliente }), orden(2, { lat: 14.9, lon: null, cliente })];
        for (const o of casos) {
            const [lon, lat] = con([o]).paradas[0]?.punto ?? [];
            expect(comoLlegarA({ ...o, direccion: "Zona 1" })).toContain(`destination=${lat},${lon}`);
        }
        expect(comoLlegarA({ ...orden(2, { lat: 14.9, lon: null }), direccion: "Zona 1" })).toContain("destination=Zona%201");
    });

    it("una ubicación lejana no abre el mapa a todo el país", () => {
        const caja: [[number, number], [number, number]] = [[-90.6, 14.5], [-90.4, 14.7]];
        expect(cercaDe(caja, [-90.7, 14.6])).toBe(true);
        expect(cercaDe(caja, [-91.5, 14.8])).toBe(false);
        expect(cercaDe(null, [0, 0])).toBe(true);
    });
});
