import { describe, expect, it } from "vitest";
import { ErrorApi } from "../api/errores";
import type { CitaAgenda } from "./calendario";
import { ahorroDeRuta, conRuta, decisionArmar, entradaProponer, errorDeRuta, presentacionRuta, rutaPorTecnico, tecnicosConOrdenes, textoSalida, type Ruta } from "./rutas";

const ruta = (cambios: Partial<Ruta> = {}): Ruta => ({
    id: 1, empresaId: 7, tecnicoId: 3, tecnicoNombre: "Lucía", fecha: "2026-12-23", estado: "borrador", modo: "optimizada", motor: "osrm", degradada: false, motivoMotor: null,
    origenSalida: "base", salidaLat: 14.6, salidaLon: -90.5, saleEn: "2026-12-23T14:00:00Z", terminaEn: "2026-12-23T20:25:00Z", finTurno: null, excedeTurno: false,
    distanciaM: 23_900, viajeSeg: 2_000, esperaSeg: 0, totalParadas: 7, distanciaOriginalM: 54_600, viajeOriginalSeg: 4_400, salida: "auto", posicionOculta: false, automatica: false,
    fueraDeVentana: 0, desactualizada: false, desactualizadaEn: null, motivoDesactualizada: null, propuestaPor: 1, propuestaEn: "2026-12-23T12:00:00Z", publicadaPor: null, publicadaEn: null,
    reemplazadaEn: null, reemplazadaPorId: null, version: 1, ...cambios,
});
const api = (codigo: string, estado: number, detalle?: string) => new ErrorApi({ estado, codigo, titulo: "Título", detalle });

describe("ahorroDeRuta", () => {
    it("dice «Ahorra» solo si de verdad se maneja menos", () => {
        expect(ahorroDeRuta(ruta())).toEqual({ tipo: "ahorra", titulo: "Ahorra 30,7 km y 40 min de manejo", detalle: "23,9 km en lugar de 54,6 km por orden de cita" });
        expect(ahorroDeRuta(ruta({ viajeOriginalSeg: 2_000 }))?.titulo).toBe("Ahorra 30,7 km");
    });
    it("si se maneja más, lo dice y por qué", () => {
        const mas = { distanciaOriginalM: 20_000, viajeOriginalSeg: 1_700 };
        expect(ahorroDeRuta(ruta(mas))).toMatchObject({ tipo: "mas", titulo: "Maneja 3,9 km y 5 min más para llegar a tiempo" });
        expect(ahorroDeRuta(ruta({ ...mas, modo: "manual" }))?.titulo).toBe("Maneja 3,9 km y 5 min más con el orden que se puso a mano");
    });
    it("menos kilómetros pero más tiempo no es un ahorro", () => {
        expect(ahorroDeRuta(ruta({ viajeOriginalSeg: 1_700 }))).toMatchObject({ tipo: "igual", titulo: "30,7 km menos, pero 5 min más de manejo" });
        expect(ahorroDeRuta(ruta({ distanciaOriginalM: 20_000 }))).toMatchObject({ tipo: "igual", titulo: "3,9 km más, pero 40 min menos de manejo" });
    });
    it("una diferencia que no se ve al redondear no es ahorro", () => {
        expect(ahorroDeRuta(ruta({ distanciaOriginalM: 23_940, viajeOriginalSeg: 2_020 }))?.tipo).toBe("igual");
    });
    it("sin medir, con una sola parada o con la posición oculta no hay franja", () => {
        expect(ahorroDeRuta(ruta({ distanciaOriginalM: null }))).toBeNull();
        expect(ahorroDeRuta(ruta({ viajeOriginalSeg: null }))).toBeNull();
        expect(ahorroDeRuta(ruta({ totalParadas: 1 }))).toBeNull();
        expect(ahorroDeRuta(ruta({ posicionOculta: true, distanciaM: 0, viajeSeg: 0 }))).toBeNull();
    });
});

describe("la ruta de cada técnico", () => {
    it("el borrador manda sobre la publicada; las reemplazadas no salen", () => {
        const lista = [ruta({ id: 1, estado: "publicada" }), ruta({ id: 2 }), ruta({ id: 3, tecnicoId: 9, tecnicoNombre: "Ana", estado: "publicada" }), ruta({ id: 4, tecnicoId: 5, estado: "reemplazada" })];
        expect(rutaPorTecnico(lista).map((r) => r.id)).toEqual([3, 2]);
    });
    it("conRuta: publicar quita el borrador y la publicada anterior; una versión vieja no pisa", () => {
        const lista = [ruta({ id: 1, estado: "publicada" }), ruta({ id: 2, version: 3 }), ruta({ id: 5, tecnicoId: 9 })];
        expect(conRuta(lista, ruta({ id: 2, estado: "publicada", version: 4 })).map((r) => [r.id, r.estado])).toEqual([[5, "borrador"], [2, "publicada"]]);
        expect(conRuta(lista, ruta({ id: 2, version: 2 }))).toEqual(lista);
        expect(conRuta(lista, ruta({ id: 8, estado: "borrador", version: 1 })).map((r) => r.id)).toEqual([1, 5, 8]);
    });
    it("desactualizada manda sobre el estado", () => {
        expect(presentacionRuta(ruta({ estado: "publicada", desactualizada: true })).texto).toBe("Desactualizada");
        expect(presentacionRuta(ruta()).texto).toBe("Propuesta");
    });
    it("con la posición oculta no se dice a qué hora termina", () => {
        expect(textoSalida(ruta())).toBe("Sale 08:00 de la bodega · termina 14:25");
        expect(textoSalida(ruta(), true)).toBe("Sale 08:00 · termina 14:25");
        expect(textoSalida(ruta({ posicionOculta: true, origenSalida: "posicion" }))).toBe("Sale 08:00 de donde está");
    });
});

describe("errorDeRuta", () => {
    it("cada código tiene su mensaje y su salida", () => {
        expect(errorDeRuta(api("sin_base", 422))).toMatchObject({ titulo: "Falta su punto de partida", accion: "poner_base" });
        expect(errorDeRuta(api("sin_posicion", 422))).toMatchObject({ titulo: "No se sabe dónde está", accion: null });
        expect(errorDeRuta(api("prohibido", 403), "posicion").detalle).toContain("campo.ver_posiciones");
        expect(errorDeRuta(api("ordenes_cambiaron", 409))).toMatchObject({ accion: "repetir" });
        expect(errorDeRuta(api("conflicto_version", 409))).toMatchObject({ titulo: "La ruta cambió mientras la veías", accion: "recargar" });
        expect(errorDeRuta(api("prohibido", 403, "No puedes"))).toMatchObject({ tono: "error", detalle: "Título. No puedes" });
        expect(errorDeRuta(api("idempotencia_en_proceso", 409)).tono).toBe("error");
    });
});

describe("armar las rutas de hoy", () => {
    it("nunca pisa un orden a mano ni rehace una publicada al día", () => {
        expect(decisionArmar([ruta({ modo: "manual", desactualizada: true })], 3)).toEqual({ proponer: false, motivo: "orden_manual" });
        expect(decisionArmar([ruta({ estado: "publicada" })], 3)).toEqual({ proponer: false, motivo: "publicada_al_dia" });
        expect(decisionArmar([], 0)).toEqual({ proponer: false, motivo: "sin_pendientes" });
    });
    it("rehace el borrador de Iris con su versión y su salida, y una publicada desactualizada", () => {
        expect(decisionArmar([ruta({ version: 4, salida: "posicion" })], 1)).toEqual({ proponer: true, version: 4, salida: "posicion" });
        expect(decisionArmar([ruta({ estado: "publicada", desactualizada: true })], 1)).toEqual({ proponer: true, version: null, salida: "auto" });
        expect(decisionArmar([], 1)).toEqual({ proponer: true, version: null, salida: "auto" });
    });
    it("cuenta técnicos con órdenes, sin las canceladas", () => {
        const cita = (tecnicoId: number, estado: CitaAgenda["estado"]) => ({ tecnicoId, estado }) as CitaAgenda;
        const citas = [cita(3, "programada"), cita(3, "cerrada"), cita(9, "cancelada"), cita(5, "cerrada")];
        expect(tecnicosConOrdenes(citas, (id) => ({ 3: "Lucía", 5: "Ana" })[id] ?? "?")).toEqual([
            { tecnicoId: 5, nombre: "Ana", pendientes: 0, total: 1 },
            { tecnicoId: 3, nombre: "Lucía", pendientes: 1, total: 2 },
        ]);
    });
    it("el cuerpo lleva solo lo que hace falta", () => {
        expect(entradaProponer({ tecnicoId: 3, fecha: "2026-12-23", version: null, salida: "auto" })).toEqual({ tecnicoId: 3, fecha: "2026-12-23" });
        expect(entradaProponer({ tecnicoId: 3, fecha: "2026-12-23", version: 2, salida: "base", ordenIds: [1] })).toEqual({ tecnicoId: 3, fecha: "2026-12-23", version: 2, salida: "base", ordenIds: [1] });
    });
});
