// Reglas de pantalla compartidas por la PWA y la app nativa (fase 4 y 5): la vista y sus pestañas,
// la barra de estado discreta, los contadores de la barra inferior, los textos de «Por recibir» y
// «Mi bodega», y el paso final «Firma del cliente y cierre».
import { describe, expect, it } from "vitest";
import {
    contadoresPestanas,
    cuentaPorRecibir,
    estadoGps,
    estadoSincronizacion,
    indicadoresEstado,
    pestanasIsla,
    encolarFirmaYCierre,
    etiquetaPunto,
    fechaHoraCorta,
    mismaVista,
    PASOS_ORDEN,
    partesEnvio,
    pestanaDe,
    PESTANAS,
    resumenEnvio,
    resumenTrabajo,
    SITUACIONES_TRASLADO,
    situacionLocal,
    textoErrorLectura,
    textoValorItem,
    totalPorEnviar,
    urlDeVista,
    vecinosPaso,
    vistaDeUrl,
    type Vista,
} from "./campo";
import { ErrorTransporte, type EstadoSync, type ItemChecklist, type Traslado } from "./index";
import { montar } from "./pruebas/montaje";
import { itemDePrueba, ordenDePrueba } from "./pruebas/fabricas";

describe("vista de la app de campo", () => {
    it("la vista va en la URL (?orden= / ?vista=pendientes)", () => {
        expect(vistaDeUrl("?orden=12")).toEqual({ tipo: "orden", id: 12 });
        expect(vistaDeUrl("?vista=pendientes")).toEqual({ tipo: "pendientes" });
        expect(vistaDeUrl("?orden=abc")).toEqual({ tipo: "lista" });
        expect(urlDeVista({ tipo: "orden", id: 3 })).toBe("/campo?orden=3");
    });

    it("cada paso, traslado y pestaña tiene su dirección (ida y vuelta)", () => {
        const vistas: Vista[] = [
            { tipo: "lista" },
            { tipo: "orden", id: 7 },
            ...PASOS_ORDEN.map((paso): Vista => ({ tipo: "orden", id: 7, paso })),
            { tipo: "pendientes" },
            { tipo: "recibir" },
            { tipo: "traslado", id: 31 },
            { tipo: "yo" },
            { tipo: "bodega" },
            { tipo: "agenda" },
            { tipo: "agenda", dia: "2026-11-06" },
            { tipo: "semana" },
        ];
        for (const v of vistas) {
            expect(vistaDeUrl(urlDeVista(v).replace("/campo", ""))).toEqual(v);
        }
        expect(urlDeVista({ tipo: "orden", id: 7, paso: "checklist" })).toBe("/campo?orden=7&paso=checklist");
        // Un paso desconocido abre el resumen; un traslado inválido, la lista.
        expect(vistaDeUrl("?orden=7&paso=otro")).toEqual({ tipo: "orden", id: 7 });
        expect(vistaDeUrl("?traslado=-3")).toEqual({ tipo: "lista" });
        expect(pestanaDe({ tipo: "orden", id: 7, paso: "fotos" })).toBe("hoy");
        // «Por recibir» se abre desde el mosaico de Hoy.
        expect(pestanaDe({ tipo: "traslado", id: 31 })).toBe("hoy");
        expect(pestanaDe({ tipo: "recibir" })).toBe("hoy");
        expect(pestanaDe({ tipo: "conversacion", id: 12 })).toBe("chat");
        expect(pestanaDe({ tipo: "bodega" })).toBe("yo");
        expect(pestanaDe({ tipo: "semana" })).toBe("agenda");
        // «Por enviar» no está en la isla: se abre desde la píldora de estado y desde «Yo».
        expect(pestanaDe({ tipo: "pendientes" })).toBeNull();
    });

    it("pestañas en orden y cada una abre una vista de su pestaña", () => {
        expect(PESTANAS.map((p) => p.texto)).toEqual(["Hoy", "Chat", "Agenda", "Yo"]);
        expect(pestanasIsla(false).map((p) => p.texto)).toEqual(["Hoy", "Agenda", "Yo"]);
        for (const p of PESTANAS) {
            expect(pestanaDe(p.vista)).toBe(p.id);
        }
    });

    it("misma vista y vecinos de cada paso", () => {
        expect(mismaVista({ tipo: "orden", id: 1, paso: "fotos" }, { tipo: "orden", id: 1, paso: "fotos" })).toBe(true);
        expect(mismaVista({ tipo: "orden", id: 1 }, { tipo: "orden", id: 1, paso: "fotos" })).toBe(false);
        expect(vecinosPaso("llegada")).toEqual({ anterior: null, siguiente: "checklist" });
        expect(vecinosPaso("fotos")).toEqual({ anterior: "materiales", siguiente: "cierre" });
        expect(vecinosPaso("cierre")).toEqual({ anterior: "fotos", siguiente: null });
    });
});

type EstadoEnvio = Parameters<typeof resumenEnvio>[0] & { recepciones: EstadoSync["recepciones"] };

function estado(parcial: Partial<EstadoEnvio> = {}): EstadoEnvio {
    return {
        conexion: "en_linea",
        sincronizando: false,
        pendientes: 0,
        rechazos: [],
        esperandoAdjuntos: [],
        subidas: { pendientes: 0, bytesPendientes: 0, conError: 0, rechazadas: 0 },
        recepciones: [],
        ...parcial,
    };
}

describe("barra de estado discreta", () => {
    it("con señal y todo enviado es solo el punto («En línea, todo enviado»)", () => {
        const r = resumenEnvio(estado());
        expect(r.abierta).toBe(false);
        expect(etiquetaPunto("en_linea", r)).toBe("En línea, todo enviado");
        // Sin señal y sin nada por enviar tampoco se abre.
        const sinSenal = resumenEnvio(estado({ conexion: "sin_conexion" }));
        expect(sinSenal.abierta).toBe(false);
        expect(etiquetaPunto("sin_conexion", sinSenal)).toBe("Sin conexión, todo enviado");
    });

    it("crece con algo por enviar, un rechazo, la sesión vencida o la empresa no válida", () => {
        const conPendientes = resumenEnvio(estado({ conexion: "sin_conexion", pendientes: 2, subidas: { pendientes: 1, bytesPendientes: 9, conError: 0, rechazadas: 0 } }));
        expect(conPendientes).toMatchObject({ abierta: true, porEnviar: 2, archivos: 1, texto: "Sin conexión" });
        expect(partesEnvio(conPendientes)).toEqual({ pendientes: ["2 pendientes por enviar", "1 archivo por subir"], rechazos: null });
        expect(resumenEnvio(estado({ subidas: { pendientes: 1, bytesPendientes: 0, conError: 1, rechazadas: 1 } }))).toMatchObject({ abierta: true, rechazos: 1, archivos: 0 });
        expect(resumenEnvio(estado({ conexion: "sin_sesion" }))).toMatchObject({ abierta: true, texto: "Sesión vencida" });
        expect(resumenEnvio(estado({ conexion: "sin_empresa" }))).toMatchObject({ abierta: true, texto: "Empresa no válida" });
        expect(resumenEnvio(estado({ sincronizando: true, pendientes: 1 })).texto).toBe("Sincronizando…");
        expect(etiquetaPunto("en_linea", resumenEnvio(estado({ pendientes: 1 })))).toBe("En línea");
    });

    it("contadores: el chat en la isla, lo que falta por recibir en el mosaico (0 si no se leyó)", () => {
        const traslados: Traslado[] = [
            { id: 1, estado: "enviado", lineas: [], puedeRecibir: true },
            { id: 2, estado: "enviado", lineas: [], puedeRecibir: true, recepcion: { estado: "recibida", trasladoId: 2, pendienteId: 9, actualizadoEn: "2026-10-28T15:00:00Z" } },
        ];
        const e = estado({ pendientes: 1, subidas: { pendientes: 2, bytesPendientes: 0, conError: 0, rechazadas: 1 } });
        expect(contadoresPestanas(3)).toEqual({ hoy: 0, chat: 3, agenda: 0, yo: 0 });
        expect(cuentaPorRecibir(e, null)).toBe(0);
        expect(cuentaPorRecibir(e, traslados)).toBe(1);
        expect(totalPorEnviar(e)).toBe(3);
    });

    it("nube de sincronización: los 4 estados (en línea al día, en línea con pendientes, sin señal, sin señal con pendientes)", () => {
        const pick = (i: ReturnType<typeof estadoSincronizacion>) => [i.forma, i.tono, i.marca, i.actuar, i.texto];
        expect(pick(estadoSincronizacion(estado({})))).toEqual(["al_dia", "success", null, false, "Todo enviado"]);
        expect(pick(estadoSincronizacion(estado({ pendientes: 2 })))).toEqual(["pendientes", "marca", 2, true, "En línea · 2 por enviar"]);
        expect(pick(estadoSincronizacion(estado({ conexion: "sin_conexion" })))).toEqual(["sin_senal", "warning", null, true, "Sin señal"]);
        expect(pick(estadoSincronizacion(estado({ conexion: "sin_conexion", pendientes: 1, subidas: { pendientes: 1, bytesPendientes: 0, conError: 0, rechazadas: 0 } })))).toEqual([
            "sin_senal_pendientes",
            "warning",
            2,
            true,
            "Sin señal · 2 por enviar",
        ]);
        expect(estadoSincronizacion(estado({ conexion: "sin_conexion", pendientes: 2 })).etiqueta).toBe("Sin señal, 2 por enviar, toca para ver el estado");
        expect(estadoSincronizacion(estado({})).etiqueta).toBe("Todo enviado, toca para ver el estado");
    });

    it("nube: un rechazo es error; la sesión vencida bloquea; el GPS no cambia", () => {
        expect(estadoSincronizacion(estado({ subidas: { pendientes: 1, bytesPendientes: 0, conError: 0, rechazadas: 1 } }))).toMatchObject({ forma: "pendientes", tono: "error", marca: 1 });
        expect(estadoSincronizacion(estado({ conexion: "sin_sesion" }))).toMatchObject({ forma: "bloqueada", tono: "error", marca: "punto", texto: "Sesión vencida" });
        expect(indicadoresEstado(estado({}), "activa").map((i) => [i.id, i.tono, i.marca])).toEqual([
            ["sincronizacion", "success", null],
            ["ubicacion", "marca", null],
        ]);
        expect(estadoGps("apagada_en_turno")).toMatchObject({ tono: "warning", marca: "punto", actuar: true, etiqueta: "GPS apagado en turno, toca para ver el estado" });
        expect(estadoGps("apagada")).toMatchObject({ tono: "neutral", marca: null, actuar: false });
    });
});

describe("«Por recibir» y «Mi bodega»: textos", () => {
    it("fecha y hora corta en Guatemala", () => {
        expect(fechaHoraCorta("2026-10-28T20:05:00Z")).toMatch(/28.*oct.*14:05/);
        expect(fechaHoraCorta(null)).toBeUndefined();
        expect(fechaHoraCorta("ayer")).toBeUndefined();
    });

    it("situación local y su texto", () => {
        expect(situacionLocal({ estado: "rechazada" })).toBe("rechazado_telefono");
        expect(situacionLocal({ estado: "pendiente" })).toBe("en_telefono");
        expect(SITUACIONES_TRASLADO.rechazado_argos).toEqual({ tono: "error", texto: "Rechazado · vuelve a recibir" });
    });

    it("error de lectura: sin señal, un problema conocido o el genérico", () => {
        expect(textoErrorLectura(new ErrorTransporte("red", "x"), "tu bodega")).toEqual({ sinSenal: true, texto: "Sin señal: conéctate para ver tu bodega." });
        const sinBodega = new ErrorTransporte("http", "x", 422, { type: "urn:iris:problema:tecnico_sin_bodega", title: "x", status: 422 });
        expect(textoErrorLectura(sinBodega, "tu bodega").texto).toMatch(/No tienes bodega asignada: avisa a tu supervisor/);
        expect(textoErrorLectura(new Error("x"), "tus traslados")).toEqual({ sinSenal: false, texto: "No se pudo leer tus traslados." });
    });
});

describe("«Firma del cliente y cierre»", () => {
    it("resumen del trabajo en palabras del cliente", () => {
        const orden = ordenDePrueba(1, {
            tipo: "visita",
            checklist: [itemDePrueba(1, { etiqueta: "Señal", valor: true as unknown as ItemChecklist["valor"] }), itemDePrueba(2, { etiqueta: "Potencia", tipo: "numero", unidad: "dBm", valor: -18.5 as unknown as ItemChecklist["valor"] }), itemDePrueba(3)],
        });
        const r = resumenTrabajo(orden);
        expect(r.descripcion).toBe("Visita técnica · checklist 2/3 · 0 fotos · 0 materiales · 0 equipos");
        expect(r.checklist.map((i) => i.etiqueta)).toEqual(["Señal", "Potencia"]);
        expect(r.checklist[0]?.valor).toBe("Sí");
        expect(r.checklist[1]?.valor).toMatch(/^-18[.,]5 dBm$/);
        expect(textoValorItem(itemDePrueba(9, { tipo: "si_no", valor: false as unknown as ItemChecklist["valor"] }))).toBe("No");
    });

    it("encola la firma y el cierre juntos, en orden; sin firma, solo el cierre", async () => {
        const { motor } = await montar();
        await motor.registrar("orden.iniciar_camino", 1, {});
        await motor.registrar("orden.llegar", 1, {});
        await encolarFirmaYCierre(motor, {
            orden: { id: 1, requiereFirma: true },
            firma: { nombre: "Juan Pérez", documento: "1234", svg: "<svg/>", png: new Uint8Array([1, 2, 3]), tomadoEn: "2026-10-28T16:00:00Z" },
            resultado: "exitosa",
            posicion: { lat: 14.6, lon: -90.5 },
        });
        const cola = motor.obtenerEstado().cola;
        expect(cola.map((op) => op.tipo)).toEqual(["orden.iniciar_camino", "orden.llegar", "adjunto.registrar", "firma.capturar", "orden.cerrar"]);
        expect(cola.at(-1)?.datos).toMatchObject({ resultado: "exitosa", lat: 14.6, lon: -90.5 });
        expect(motor.obtenerEstado().adjuntos.find((a) => a.tipo === "firma")).toMatchObject({ obligatorio: true, mime: "image/png" });
        expect(motor.obtenerOrden(1)?.estado).toBe("cerrada");

        await motor.registrar("orden.iniciar_camino", 2, {});
        await motor.registrar("orden.llegar", 2, {});
        await encolarFirmaYCierre(motor, { orden: { id: 2, requiereFirma: false }, resultado: "parcial" });
        expect(motor.obtenerEstado().cola.filter((op) => op.ordenId === 2).map((op) => op.tipo)).toEqual(["orden.iniciar_camino", "orden.llegar", "orden.cerrar"]);
    });
});
