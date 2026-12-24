import { describe, expect, it } from "vitest";
import { ausenciasDelDia, citasDelDia, filasDeTecnicos, horarioDelDia, minutosEnFraccion, nombreDe, tramoEnHorario, type CitaAgenda, type Tecnico } from "./calendario";
import { diaDesdeIso, esDia, etiquetaDia, horaDe, hoyGuatemala, inicioSemana, isoDesdeDia, minutosEnDia, rangoUtc, sumarDias, textoAntiguedad } from "./fechas";
import { antiguedadAhora, frescura, iniciales, textoPosicion } from "./posiciones";
import { coordenadasDeGeometria, coordenadasReales, llegadasDeCitas, ordenTrasMover, presentacionDesvio, rutasDelDia, sePuedeReordenar, type ParadaRuta, type Ruta, type RutaDetalle } from "./rutas";

const cita = (p: Partial<CitaAgenda>): CitaAgenda => ({
    ordenId: 3,
    numero: "OT-000003",
    tipo: "retiro",
    estado: "programada",
    ordenVersion: 3,
    tecnicoId: 3,
    inicio: "2026-10-28T16:00:00Z",
    fin: "2026-10-28T17:00:00Z",
    ventanaInicio: null,
    ventanaFin: null,
    zonaId: 4,
    cuadrillaId: 1,
    direccion: "Colonia El Prado",
    lat: null,
    lon: null,
    clienteId: null,
    servicioId: null,
    conflictos: [],
    ...p,
});

const tecnico = (p: Partial<Tecnico> & Pick<Tecnico, "id" | "usuarioId" | "nombre">): Tecnico => ({
    activo: true,
    actualizadoEn: "2026-10-01T00:00:00Z",
    creadoEn: "2026-10-01T00:00:00Z",
    baseLat: null,
    baseLon: null,
    bodegaId: null,
    correo: "x@iris.test",
    cuadrillaId: 1,
    habilidades: [],
    telefono: "",
    version: 1,
    ...p,
});

describe("fechas de Guatemala", () => {
    it("el día de Guatemala va de 06:00 UTC a 06:00 UTC", () => {
        expect(rangoUtc("2026-10-28", 1)).toEqual({ desde: "2026-10-28T06:00:00Z", hasta: "2026-10-29T06:00:00Z" });
        expect(rangoUtc("2026-10-26", 7)).toEqual({ desde: "2026-10-26T06:00:00Z", hasta: "2026-11-02T06:00:00Z" });
        expect(diaDesdeIso("2026-10-29T05:59:00Z")).toBe("2026-10-28");
        expect(diaDesdeIso("2026-10-29T06:00:00Z")).toBe("2026-10-29");
        expect(hoyGuatemala(Date.parse("2026-10-29T03:00:00Z"))).toBe("2026-10-28");
    });

    it("semana desde el lunes, sumar días entre meses y validar días", () => {
        expect(inicioSemana("2026-10-28")).toBe("2026-10-26");
        expect(inicioSemana("2026-11-01")).toBe("2026-10-26");
        expect(inicioSemana("2026-10-26")).toBe("2026-10-26");
        expect(sumarDias("2026-10-31", 1)).toBe("2026-11-01");
        expect(esDia("2026-02-30")).toBe(false);
        expect(esDia("2026-10-28")).toBe(true);
    });

    it("horas y minutos del día en Guatemala", () => {
        expect(horaDe("2026-10-28T16:30:00Z")).toBe("10:30");
        expect(minutosEnDia("2026-10-28T16:30:00Z", "2026-10-28")).toBe(630);
        expect(isoDesdeDia("2026-10-28", 630)).toBe("2026-10-28T16:30:00Z");
        expect(etiquetaDia("2026-10-28")).toBe("mié 28/10");
    });

    it("antigüedad legible", () => {
        expect(textoAntiguedad(42)).toBe("hace 42 s");
        expect(textoAntiguedad(185)).toBe("hace 3 min");
        expect(textoAntiguedad(2 * 3600 + 5 * 60)).toBe("hace 2 h 5 min");
        expect(textoAntiguedad(3 * 86400)).toBe("hace 3 días");
    });
});

describe("calendario", () => {
    it("filas: técnicos activos por nombre y, al final, los que tienen citas sin ficha en el filtro", () => {
        const filas = filasDeTecnicos(
            [tecnico({ id: 2, usuarioId: 11, nombre: "Jorge Méndez" }), tecnico({ id: 1, usuarioId: 3, nombre: "Lucía Ramírez" }), tecnico({ id: 3, usuarioId: 12, nombre: "Inactivo", activo: false })],
            [cita({ tecnicoId: 3 }), cita({ ordenId: 9, tecnicoId: 40, cuadrillaId: 7 })],
            [],
        );
        expect(filas.map((f) => [f.usuarioId, f.nombre, f.sinFicha])).toEqual([
            [11, "Jorge Méndez", false],
            [3, "Lucía Ramírez", false],
            [40, "Técnico 40", true],
        ]);
    });

    it("citas y ausencias del día del técnico", () => {
        const citas = [cita({ ordenId: 5, inicio: "2026-10-28T19:00:00Z", fin: "2026-10-28T20:00:00Z" }), cita({}), cita({ ordenId: 6, inicio: "2026-10-29T16:00:00Z", fin: "2026-10-29T17:00:00Z" })];
        expect(citasDelDia(citas, 3, "2026-10-28").map((c) => c.ordenId)).toEqual([3, 5]);
        const aus = [{ id: 1, tecnicoId: 3, fichaId: 1, motivo: "vacaciones", inicio: "2026-10-27T06:00:00Z", fin: "2026-10-29T06:00:00Z" }];
        expect(ausenciasDelDia(aus, 3, "2026-10-28")).toHaveLength(1);
        expect(ausenciasDelDia(aus, 3, "2026-10-29")).toHaveLength(0);
        expect(ausenciasDelDia(aus, 11, "2026-10-28")).toHaveLength(0);
    });

    it("horario base 06–20 que se amplía con citas y ventanas, y tramos en %", () => {
        expect(horarioDelDia([], "2026-10-28")).toEqual({ desde: 360, hasta: 1200 });
        const h = horarioDelDia([cita({ inicio: "2026-10-28T11:30:00Z", fin: "2026-10-28T12:30:00Z", ventanaFin: "2026-10-29T03:10:00Z" })], "2026-10-28");
        expect(h).toEqual({ desde: 300, hasta: 1320 });
        const t = tramoEnHorario("2026-10-28T13:00:00Z", "2026-10-28T14:00:00Z", "2026-10-28", { desde: 360, hasta: 1200 });
        expect(t?.izquierda).toBeCloseTo(((420 - 360) / 840) * 100);
        expect(t?.ancho).toBeCloseTo((60 / 840) * 100);
        expect(tramoEnHorario("2026-10-28T08:00:00Z", "2026-10-28T09:00:00Z", "2026-10-28", { desde: 360, hasta: 1200 })).toBeNull();
    });

    it("soltar en la línea redondea a 15 minutos dentro del horario", () => {
        const h = { desde: 360, hasta: 1200 };
        expect(minutosEnFraccion(0.5, h)).toBe(780);
        expect(minutosEnFraccion(0.506, h)).toBe(780);
        expect(minutosEnFraccion(-1, h)).toBe(360);
        expect(minutosEnFraccion(2, h)).toBe(1185);
    });

    it("nombres del catálogo o «Zona N»", () => {
        expect(nombreDe([{ id: 4, nombre: "Centro" }], 4, "Zona")).toBe("Centro");
        expect(nombreDe([], 9, "Zona")).toBe("Zona 9");
        expect(nombreDe(undefined, null, "Zona")).toBeUndefined();
    });
});

describe("posiciones en vivo", () => {
    it("antigüedad = la de la API + lo que pasó desde la lectura; frescura y texto", () => {
        expect(antiguedadAhora({ antiguedadSeg: 40 }, 1_000_000, 1_030_000)).toBe(70);
        expect(antiguedadAhora({ antiguedadSeg: 40 }, 1_000_000, 900_000)).toBe(40);
        expect(frescura(180)).toBe("en_vivo");
        expect(frescura(181)).toBe("retrasada");
        expect(frescura(901)).toBe("sin_senal");
        expect(textoPosicion(70)).toBe("En vivo · hace 1 min");
        expect(textoPosicion(2 * 3600)).toBe("Sin señal reciente · hace 2 h");
        expect(iniciales("Lucía  Ramírez Pérez")).toBe("LP");
        expect(iniciales("Jorge")).toBe("J");
    });
});

describe("ruta propuesta frente a la real", () => {
    const parada = (p: Partial<ParadaRuta> & Pick<ParadaRuta, "posicion" | "ordenId">): ParadaRuta => ({
        numero: `OT-${p.ordenId}`,
        tipo: "visita",
        estado: "programada",
        oculta: false,
        vigente: true,
        clienteNombre: null,
        direccion: "",
        lat: null,
        lon: null,
        sinCoordenadas: false,
        duracionMin: 60,
        ventanaInicio: null,
        ventanaFin: null,
        citaInicio: null,
        fija: false,
        llegadaEstimada: null,
        salidaEstimada: null,
        prioridad: "normal",
        viajeSeg: 0,
        distanciaM: 0,
        esperaSeg: 0,
        retrasoSeg: 0,
        fueraDeVentana: false,
        enCaminoEn: null,
        llegadaReal: null,
        finalizadaEn: null,
        desvioSeg: null,
        ...p,
    });

    it("borrador y publicada del día", () => {
        const r = (id: number, estado: Ruta["estado"]) => ({ id, estado }) as Ruta;
        expect(rutasDelDia([r(1, "publicada"), r(2, "borrador")])).toEqual({ borrador: r(2, "borrador"), publicada: r(1, "publicada") });
        expect(rutasDelDia([])).toEqual({ borrador: null, publicada: null });
    });

    it("desvío: a tiempo (±5 min), tarde o antes; sin dato, nada", () => {
        expect(presentacionDesvio(null)).toBeNull();
        expect(presentacionDesvio(300)?.texto).toBe("A tiempo");
        expect(presentacionDesvio(-120)?.tono).toBe("success");
        expect(presentacionDesvio(720)).toMatchObject({ tono: "warning", texto: "12 min tarde" });
        expect(presentacionDesvio(-900)).toMatchObject({ tono: "info", texto: "15 min antes" });
    });

    it("reordenar: solo en borrador, sin ocultas, y sin mover ni saltar las fijas", () => {
        const paradas = [parada({ posicion: 1, ordenId: 1, fija: true }), parada({ posicion: 2, ordenId: 2 }), parada({ posicion: 3, ordenId: 3 })];
        expect(sePuedeReordenar({ estado: "borrador", paradas })).toBe(true);
        expect(sePuedeReordenar({ estado: "publicada", paradas })).toBe(false);
        expect(sePuedeReordenar({ estado: "borrador", paradas: [...paradas, parada({ posicion: 4, ordenId: 0, oculta: true })] })).toBe(false);
        expect(ordenTrasMover(paradas, 1, 1)).toEqual([1, 3, 2]);
        expect(ordenTrasMover(paradas, 2, -1)).toEqual([1, 3, 2]);
        expect(ordenTrasMover(paradas, 1, -1)).toBeNull();
        expect(ordenTrasMover(paradas, 2, 1)).toBeNull();
    });

    it("geometría solo si es un LineString válido; recorrido real solo si está disponible", () => {
        expect(coordenadasDeGeometria(null)).toBeNull();
        expect(coordenadasDeGeometria({ type: "Point", coordinates: [1, 2] })).toBeNull();
        expect(coordenadasDeGeometria({ type: "LineString", coordinates: [[-90.5, 14.6], ["x", 1]] })).toBeNull();
        expect(coordenadasDeGeometria({ type: "LineString", coordinates: [[-90.5, 14.6], [-90.4, 14.7]] })).toEqual([
            [-90.5, 14.6],
            [-90.4, 14.7],
        ]);
        const real = (p: Partial<RutaDetalle["real"]>): RutaDetalle["real"] => ({ disponible: true, motivo: null, puntos: [], totalPuntos: 0, distanciaM: 0, primeraEn: null, ultimaEn: null, ordenVisitado: [], ...p });
        expect(coordenadasReales(real({ disponible: false, motivo: "sin_posiciones" }))).toBeNull();
        expect(
            coordenadasReales(
                real({
                    puntos: [
                        { lat: 14.6, lon: -90.5, registradaEn: "x" },
                        { lat: 14.7, lon: -90.4, registradaEn: "y" },
                    ],
                }),
            ),
        ).toEqual([
            [-90.5, 14.6],
            [-90.4, 14.7],
        ]);
    });

    it("llegadas reales desde la agenda (enSitioEn), en orden", () => {
        const citas = [cita({ ordenId: 5, enSitioEn: "2026-10-28T19:06:00Z" }), cita({ ordenId: 1, enSitioEn: "2026-10-28T14:30:00Z" }), cita({ ordenId: 3 }), cita({ ordenId: 9, tecnicoId: 11, enSitioEn: "2026-10-28T15:00:00Z" })];
        expect(llegadasDeCitas(citas, 3).map((c) => c.ordenId)).toEqual([1, 5]);
    });
});
