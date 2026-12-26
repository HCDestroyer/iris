// Bases de campo cuando la sesión no es de su dueño (contrato sync.md §1, «Sesión perdida u otra
// persona»): lo del servidor se borra siempre; la cola sin enviar nunca, sea de quien sea.
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import { AlmacenDexie } from "./almacen-dexie";
import type { AdjuntoLocal, OperacionLocal } from "./modelo";
import { ordenDePrueba } from "./pruebas/fabricas";

/** Un IndexedDB vacío por prueba: `limpiarBasesDeCampo` recorre todas las bases del navegador. */
const nuevoNavegador = () => ({ indexedDB: new IDBFactory(), IDBKeyRange });
type Navegador = ReturnType<typeof nuevoNavegador>;

const nota = (id: string, secuencia: number): OperacionLocal => ({
    id,
    tipo: "nota.agregar",
    ordenId: 1,
    versionBase: 1,
    ocurridoEn: "2026-12-20T15:00:00.000Z",
    datos: { texto: "hola" },
    secuencia,
    estado: "pendiente",
    error: null,
    intentos: 0,
});

const identidad = (id: string, secuencia: number): OperacionLocal =>
    ({
        ...nota(id, secuencia),
        tipo: "orden.registrar_identidad",
        datos: { documentoTipo: "dpi", documentoNumero: "1234567890101", nombre: "Ana", mayorDeEdad: true, coincide: true },
    }) as OperacionLocal;

const adjunto = (id: string, estado: AdjuntoLocal["estado"]): AdjuntoLocal => ({
    id,
    ordenId: 1,
    tipo: "foto",
    claveChecklist: null,
    obligatorio: false,
    mime: "image/jpeg",
    tamano: 3,
    sha256: "x",
    lat: null,
    lon: null,
    tomadoEn: null,
    estado,
    offset: 0,
    intentos: 0,
    ultimoError: null,
    problema: null,
});

const RELOJ = () => Date.parse("2026-12-20T16:00:00.000Z");

/** Una base con lo que trae un día de trabajo: órdenes, ruta, chat, adjuntos y, si se pide, cola. */
async function sembrar(nav: Navegador, nombre: string, conCola: boolean): Promise<void> {
    const almacen = new AlmacenDexie({ nombre, dexie: nav, ahora: RELOJ });
    await almacen.escribir({
        ordenes: { poner: [{ id: 1, base: ordenDePrueba(1), reasignada: false }] },
        adjuntos: { poner: [adjunto("subido", "subido"), ...(conCola ? [adjunto("por-subir", "por_crear")] : [])] },
        bytes: { poner: [{ id: "subido", datos: Uint8Array.from([1]) }, ...(conCola ? [{ id: "por-subir", datos: Uint8Array.from([2]) }] : [])] },
        meta: { cursor: "c9", fecha: "2026-12-20", secuencia: 2, dispositivoId: "disp-1" },
        ...(conCola ? { operaciones: { poner: [nota("0190f000-0000-7000-8000-0000000000a1", 1), identidad("0190f000-0000-7000-8000-0000000000a2", 2)] } } : {}),
    });
    await almacen.escribirChat({
        conversaciones: { poner: [{ id: 5 } as never] },
        meta: { cursor: "chat-1" },
        ...(conCola ? { salida: { poner: [{ id: "s1", secuencia: 1 } as never] } } : {}),
    });
    almacen.cerrar();
}

async function nombres(nav: Navegador): Promise<string[]> {
    return (await nav.indexedDB.databases()).map((d) => d.name ?? "").sort();
}

describe("AlmacenDexie.limpiarBasesDeCampo", () => {
    it("sin sesión (401): borra lo del servidor y lo sensible de todas; la cola queda; una base sin cola se borra", async () => {
        const nav = nuevoNavegador();
        await sembrar(nav, "iris-campo-7-1", true);
        await sembrar(nav, "iris-campo-8-1", false);

        const r = await AlmacenDexie.limpiarBasesDeCampo({ modo: "sin_sesion", dexie: nav });
        expect(r).toEqual({ bases: 2, borradas: 1, conservadas: 1 });
        expect(await nombres(nav)).toEqual(["iris-campo-7-1"]);

        const almacen = new AlmacenDexie({ nombre: "iris-campo-7-1", dexie: nav, ahora: RELOJ });
        const contenido = await almacen.cargar();
        // Lo del servidor, fuera: órdenes, cursor, fecha y el adjunto ya subido con sus bytes.
        expect(contenido.ordenes).toEqual([]);
        expect(contenido.meta).toMatchObject({ cursor: null, fecha: null, secuencia: 2, dispositivoId: "disp-1" });
        expect(contenido.adjuntos.map((a) => a.id)).toEqual(["por-subir"]);
        expect(await almacen.leerBytes("subido")).toBeNull();
        expect(await almacen.leerBytes("por-subir")).toEqual(Uint8Array.from([2]));
        // La cola sigue (sin lo sensible, que nunca se queda sin sesión).
        expect(contenido.operaciones.map((o) => o.tipo)).toEqual(["nota.agregar"]);
        // El chat: sin caché, con lo que falta enviar.
        const chat = await almacen.cargarChat();
        expect(chat.conversaciones).toEqual([]);
        expect(chat.meta.cursor).toBeNull();
        expect(chat.salida.map((s) => s.id)).toEqual(["s1"]);
        expect(await almacen.pendientes()).toEqual({ cambios: 3, posiciones: 0 });
        almacen.cerrar();
    });

    it("sin sesión: una base con solo ubicaciones por enviar se conserva", async () => {
        const nav = nuevoNavegador();
        await sembrar(nav, "iris-campo-7-1", false);
        const almacen = new AlmacenDexie({ nombre: "iris-campo-7-1", dexie: nav });
        await almacen.escribirPosiciones({ poner: [{ ms: 1 } as never] });
        almacen.cerrar();
        expect(await AlmacenDexie.limpiarBasesDeCampo({ modo: "sin_sesion", dexie: nav })).toEqual({ bases: 1, borradas: 0, conservadas: 1 });
        expect(await nombres(nav)).toEqual(["iris-campo-7-1"]);
    });

    it("entra otra persona: de las bases ajenas se borra lo del servidor y lo sensible, su cola queda bloqueada para su autor; las de quien entró no se tocan", async () => {
        const nav = nuevoNavegador();
        await sembrar(nav, "iris-campo-7-1", true);
        await sembrar(nav, "iris-campo-7-2", true);
        await sembrar(nav, "iris-campo-8-1", true);
        await sembrar(nav, "iris-campo-80-1", false);

        const r = await AlmacenDexie.limpiarBasesDeCampo({ modo: "otra_persona", excepto: "iris-campo-7-", dexie: nav });
        // 8-1 tiene cola (se conserva sin lo del servidor); 80-1 no tenía nada por enviar (se borra).
        expect(r).toEqual({ bases: 2, borradas: 1, conservadas: 1 });
        expect(await nombres(nav)).toEqual(["iris-campo-7-1", "iris-campo-7-2", "iris-campo-8-1"]);

        const ajena = new AlmacenDexie({ nombre: "iris-campo-8-1", dexie: nav, ahora: RELOJ });
        const contenido = await ajena.cargar();
        expect(contenido.ordenes).toEqual([]);
        expect(contenido.meta).toMatchObject({ cursor: null, fecha: null });
        // La cola de la otra persona nunca se borra: dos operaciones (sin lo sensible), una foto por
        // subir y un mensaje del chat.
        expect(contenido.operaciones.map((o) => o.tipo)).toEqual(["nota.agregar"]);
        expect(await ajena.pendientes()).toEqual({ cambios: 3, posiciones: 0 });
        ajena.cerrar();

        const propia = new AlmacenDexie({ nombre: "iris-campo-7-2", dexie: nav, ahora: RELOJ });
        expect((await propia.cargar()).ordenes).toHaveLength(1);
        expect(await propia.pendientes()).toEqual({ cambios: 4, posiciones: 0 });
        propia.cerrar();
    });

    it("exceptoBase deja fuera la base del motor abierto", async () => {
        const nav = nuevoNavegador();
        await sembrar(nav, "iris-campo-7-1", false);
        await sembrar(nav, "iris-campo-7-12", false);
        const r = await AlmacenDexie.limpiarBasesDeCampo({ modo: "sin_sesion", exceptoBase: "iris-campo-7-1", dexie: nav });
        expect(r.borradas).toBe(1);
        expect(await nombres(nav)).toEqual(["iris-campo-7-1"]);
    });

    it("sin indexedDB.databases() no hace nada", async () => {
        const nav = { indexedDB: { open: () => undefined } as unknown as IDBFactory, IDBKeyRange };
        expect(await AlmacenDexie.limpiarBasesDeCampo({ modo: "sin_sesion", dexie: nav })).toEqual({ bases: 0, borradas: 0, conservadas: 0 });
    });
});
