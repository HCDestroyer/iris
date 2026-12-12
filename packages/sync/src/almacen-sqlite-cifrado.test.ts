// Lo sensible de la cola en la app nativa (`AlmacenSqlite` con `CifradorSqlite`): la clave y el
// usuario de un equipo del cliente (0.16.0 §14.5) y los datos del titular (0.10.0 §3.4.8) nunca
// quedan en claro en el archivo SQLite (ni en su WAL). El cifrador de la prueba usa Web Crypto de
// Node con el mismo formato que el de la app (`expo-crypto`): base64 de IV (12) + cifrado + etiqueta (16).
/// <reference types="node" />
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { AlmacenSqlite, TIPOS_CIFRADOS, VIGENCIA_SENSIBLES_MS, type CifradorSqlite, type ConexionSqlite, type ValorSqlite } from "./almacen-sqlite";
import type { OperacionLocal } from "./modelo";
import { MotorSync } from "./motor";
import { paqueteDePrueba, FECHA } from "./pruebas/montaje";
import { RelojManual } from "./pruebas/reloj-manual";
import { SubidorFalso } from "./pruebas/subidor-falso";
import { TransporteFalso } from "./pruebas/transporte-falso";

const dir = mkdtempSync(join(tmpdir(), "iris-sqlite-cifrado-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let n = 0;
const ruta = () => join(dir, `campo-${++n}.db`);

function conexionNode(archivo: string): ConexionSqlite {
    const db = new DatabaseSync(archivo);
    const params = (p: ValorSqlite[]) => p as SQLInputValue[];
    return {
        execAsync: async (sql) => {
            db.exec(sql);
        },
        runAsync: async (sql, p) => db.prepare(sql).run(...params(p)),
        getAllAsync: async <T>(sql: string, p: ValorSqlite[]) => db.prepare(sql).all(...params(p)) as T[],
        closeAsync: async () => {
            db.close();
        },
    };
}

const codificador = new TextEncoder();

/** Cifrador de prueba: una «llave en el llavero» (los bytes) que `olvidar` borra. */
function cifradorDePrueba(llavero: Map<string, Uint8Array> = new Map(), nombre = "llave"): CifradorSqlite & { olvidada: () => boolean } {
    const llave = async (): Promise<CryptoKey> => {
        let bytes = llavero.get(nombre);
        if (!bytes) {
            bytes = crypto.getRandomValues(new Uint8Array(32));
            llavero.set(nombre, bytes);
        }
        return crypto.subtle.importKey("raw", bytes as Uint8Array<ArrayBuffer>, "AES-GCM", false, ["encrypt", "decrypt"]);
    };
    return {
        olvidada: () => !llavero.has(nombre),
        async cifrar(plano, asociado) {
            const iv = crypto.getRandomValues(new Uint8Array(12));
            const cifrado = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: codificador.encode(asociado) }, await llave(), codificador.encode(plano)));
            return Buffer.concat([iv, cifrado]).toString("base64");
        },
        async descifrar(texto, asociado) {
            const todo = Buffer.from(texto, "base64");
            const plano = await crypto.subtle.decrypt({ name: "AES-GCM", iv: todo.subarray(0, 12), additionalData: codificador.encode(asociado) }, await llave(), todo.subarray(12));
            return new TextDecoder().decode(plano);
        },
        async olvidar() {
            llavero.delete(nombre);
        },
    };
}

const CLAVE = "Secreta-Equipo-77";
const USUARIO = "admin-cliente-99";
const DPI = "1234567890101";
const HORA = "2026-12-09T15:10:00.000Z";
const AHORA = () => Date.parse("2026-12-09T16:00:00.000Z");

function anotarClave(id: string, secuencia: number, ocurridoEn = HORA): OperacionLocal {
    return {
        id,
        tipo: "equipo.anotar_clave",
        ordenId: 1,
        versionBase: 1,
        ocurridoEn,
        datos: { rol: "router_cliente", serie: "HWTC1234", usuario: USUARIO, clave: CLAVE },
        secuencia,
        estado: "pendiente",
        error: null,
        intentos: 0,
    } as OperacionLocal;
}

const nota = (id: string, secuencia: number): OperacionLocal =>
    ({ ...anotarClave(id, secuencia), tipo: "nota.agregar", datos: { texto: "Portón verde" } }) as OperacionLocal;

/** Bytes del archivo y de su WAL (el modo de diario de la app): lo que vería quien copie el archivo. */
function bytesDelDisco(archivo: string): string {
    return [archivo, `${archivo}-wal`].filter(existsSync).map((f) => readFileSync(f).toString("latin1")).join("");
}

function filasCrudas(archivo: string): { id: string; json: string }[] {
    const db = new DatabaseSync(archivo);
    try {
        return db.prepare("SELECT id, json FROM operaciones ORDER BY secuencia").all() as { id: string; json: string }[];
    } finally {
        db.close();
    }
}

describe("AlmacenSqlite: operaciones sensibles cifradas", () => {
    it("usa la misma lista que la PWA (la clave de un equipo incluida)", () => {
        expect(TIPOS_CIFRADOS).toContain("equipo.anotar_clave");
        expect(TIPOS_CIFRADOS).toContain("orden.registrar_identidad");
    });

    it("la fila en SQLite no lleva la clave ni el usuario en claro, y al reabrir se descifra igual", async () => {
        const archivo = ruta();
        const llavero = new Map<string, Uint8Array>();
        const almacen = new AlmacenSqlite(conexionNode(archivo), { cifrador: cifradorDePrueba(llavero), ahora: AHORA });
        const identidad = { ...anotarClave("op-dpi", 3), tipo: "orden.registrar_identidad", datos: { documentoTipo: "dpi", documentoNumero: DPI } } as OperacionLocal;
        await almacen.escribir({ operaciones: { poner: [anotarClave("op-1", 1), nota("op-2", 2), identidad] } });

        const crudas = filasCrudas(archivo);
        expect(crudas.map((f) => f.id)).toEqual(["op-1", "op-2", "op-dpi"]);
        const sensible = JSON.parse(crudas[0]?.json ?? "{}") as Record<string, unknown>;
        // Lo que no es secreto sigue legible (ordenar, mostrar «Por enviar»); los datos, no.
        expect(sensible).toMatchObject({ id: "op-1", tipo: "equipo.anotar_clave", ordenId: 1, estado: "pendiente" });
        expect(sensible).not.toHaveProperty("datos");
        expect(typeof sensible.datosCifrados).toBe("string");
        // La nota no es sensible: va tal cual.
        expect(JSON.parse(crudas[1]?.json ?? "{}")).toMatchObject({ datos: { texto: "Portón verde" } });
        await almacen.cerrar();
        const disco = bytesDelDisco(archivo);
        expect(disco.includes("verde")).toBe(true); // el archivo sí guarda lo demás en claro…
        for (const secreto of [CLAVE, USUARIO, DPI, "HWTC1234"]) {
            expect(disco.includes(secreto), secreto).toBe(false); // …pero nunca lo sensible.
        }

        const otra = new AlmacenSqlite(conexionNode(archivo), { cifrador: cifradorDePrueba(llavero), ahora: AHORA });
        const { operaciones } = await otra.cargar();
        expect(operaciones.map((o) => o.id)).toEqual(["op-1", "op-2", "op-dpi"]);
        expect(operaciones[0]).toEqual(anotarClave("op-1", 1));
        expect(operaciones[2]?.datos).toEqual({ documentoTipo: "dpi", documentoNumero: DPI });
        expect(otra.borradasPorSeguridad()).toBe(0);
        await otra.cerrar();
    });

    it("una fila cifrada no se puede pegar en otra (el id va como datos asociados) y se descarta", async () => {
        const archivo = ruta();
        const llavero = new Map<string, Uint8Array>();
        const almacen = new AlmacenSqlite(conexionNode(archivo), { cifrador: cifradorDePrueba(llavero), ahora: AHORA });
        await almacen.escribir({ operaciones: { poner: [anotarClave("op-a", 1), anotarClave("op-b", 2)] } });
        await almacen.cerrar();
        const db = new DatabaseSync(archivo);
        const [a] = db.prepare("SELECT json FROM operaciones WHERE id = 'op-a'").all() as { json: string }[];
        const b = JSON.parse((db.prepare("SELECT json FROM operaciones WHERE id = 'op-b'").all() as { json: string }[])[0]?.json ?? "{}") as Record<string, unknown>;
        b.datosCifrados = (JSON.parse(a?.json ?? "{}") as Record<string, unknown>).datosCifrados;
        db.prepare("UPDATE operaciones SET json = ? WHERE id = 'op-b'").run(JSON.stringify(b));
        db.close();

        const otra = new AlmacenSqlite(conexionNode(archivo), { cifrador: cifradorDePrueba(llavero), ahora: AHORA });
        expect((await otra.cargar()).operaciones.map((o) => o.id)).toEqual(["op-a"]);
        expect(otra.borradasPorSeguridad()).toBe(1);
        expect(filasCrudas(archivo).map((f) => f.id)).toEqual(["op-a"]);
        await otra.cerrar();
    });

    it("se borra del teléfono al quedar confirmada por la API (el motor la quita de la cola)", async () => {
        const archivo = ruta();
        const transporte = new TransporteFalso();
        transporte.paquete = (fecha) => paqueteDePrueba(fecha);
        const almacen = new AlmacenSqlite(conexionNode(archivo), { cifrador: cifradorDePrueba() });
        const motor = await MotorSync.abrir({ almacen, transporte, reloj: new RelojManual(), subidor: new SubidorFalso() });
        await motor.cargarPaquete(FECHA);
        transporte.sinRed = true;
        await motor.registrar("equipo.anotar_clave", 1, { rol: "onu", serie: "ONU1", usuario: USUARIO, clave: CLAVE });
        const [fila] = filasCrudas(archivo).filter((f) => f.json.includes("equipo.anotar_clave"));
        expect(fila?.json).not.toContain(CLAVE);
        // El lote sí lleva la clave en claro (descifrada en memoria, por HTTPS a la API).
        transporte.sinRed = false;
        await motor.sincronizar();
        const enviada = transporte.llamadas.flatMap((l) => (l.tipo === "lote" ? (l.peticion.operaciones ?? []) : [])).find((o) => o.tipo === "equipo.anotar_clave");
        expect(enviada?.datos).toMatchObject({ clave: CLAVE, usuario: USUARIO });
        expect(motor.obtenerEstado().pendientes).toBe(0);
        expect(filasCrudas(archivo).filter((f) => f.json.includes("equipo.anotar_clave"))).toEqual([]);
        motor.detener();
        await almacen.cerrar();
        expect(bytesDelDisco(archivo).includes(CLAVE)).toBe(false);
    });

    it("sin cifrador no guarda ni carga nada sensible (y no deja nada a medias)", async () => {
        const archivo = ruta();
        const sin = new AlmacenSqlite(conexionNode(archivo));
        await expect(sin.escribir({ operaciones: { poner: [nota("op-1", 1), anotarClave("op-2", 2)] } })).rejects.toThrow(/cifrador/);
        expect(filasCrudas(archivo)).toEqual([]);
        // Lo que no es sensible sí (la tarea del GPS abre la base sin cifrador).
        await sin.escribirPosiciones({ poner: [{ ms: 1, lat: 14.6, lon: -90.5, registradaEn: HORA }] });
        await sin.cerrar();

        const con = new AlmacenSqlite(conexionNode(archivo), { cifrador: cifradorDePrueba(), ahora: AHORA });
        await con.escribir({ operaciones: { poner: [anotarClave("op-3", 3)] } });
        await con.cerrar();
        await expect(new AlmacenSqlite(conexionNode(archivo), { ahora: AHORA }).cargar()).rejects.toThrow(/cifrador/);
    });

    it("descarta lo ilegible (llave olvidada), lo guardado en claro por una versión anterior y lo de más de 7 días", async () => {
        const archivo = ruta();
        const llavero = new Map<string, Uint8Array>();
        const almacen = new AlmacenSqlite(conexionNode(archivo), { cifrador: cifradorDePrueba(llavero), ahora: AHORA });
        const vieja = new Date(AHORA() - VIGENCIA_SENSIBLES_MS - 60_000).toISOString();
        await almacen.escribir({ operaciones: { poner: [anotarClave("op-vieja", 1, vieja), anotarClave("op-nueva", 2), nota("op-nota", 3)] } });
        await almacen.cerrar();
        // Una versión anterior de la app guardó una en claro: se borra, no se cifra después.
        const db = new DatabaseSync(archivo);
        db.prepare("INSERT INTO operaciones (id, secuencia, orden_id, json) VALUES (?, ?, ?, ?)").run("op-claro", 4, 1, JSON.stringify(anotarClave("op-claro", 4)));
        db.close();

        const otra = new AlmacenSqlite(conexionNode(archivo), { cifrador: cifradorDePrueba(llavero), ahora: AHORA });
        expect((await otra.cargar()).operaciones.map((o) => o.id)).toEqual(["op-nueva", "op-nota"]);
        expect(otra.borradasPorSeguridad()).toBe(2);
        await otra.cerrar();

        // Con la llave olvidada (otro llavero) lo cifrado ya no abre: se borra; la nota queda.
        const sinLlave = new AlmacenSqlite(conexionNode(archivo), { cifrador: cifradorDePrueba(new Map()), ahora: AHORA });
        expect((await sinLlave.cargar()).operaciones.map((o) => o.id)).toEqual(["op-nota"]);
        expect(sinLlave.borradasPorSeguridad()).toBe(1);
        await sinLlave.cerrar();
        expect(bytesDelDisco(archivo).includes(CLAVE)).toBe(false);
    });

    it("olvidarSensibles borra las operaciones sensibles y la llave; el resto de la cola queda", async () => {
        const archivo = ruta();
        const cifrador = cifradorDePrueba();
        const almacen = new AlmacenSqlite(conexionNode(archivo), { cifrador, ahora: AHORA });
        await almacen.escribir({ operaciones: { poner: [anotarClave("op-1", 1), nota("op-2", 2)] } });
        await almacen.olvidarSensibles();
        expect(cifrador.olvidada()).toBe(true);
        expect(filasCrudas(archivo).map((f) => f.id)).toEqual(["op-2"]);
        expect((await almacen.cargar()).operaciones.map((o) => o.id)).toEqual(["op-2"]);
        await almacen.cerrar();
    });

    it("tras olvidarSensibles no vuelve a guardar nada sensible (un lote fallido durante el cierre), y un llavero que falla no bloquea", async () => {
        const archivo = ruta();
        const cifrador = cifradorDePrueba();
        let cifradas = 0;
        const contado: CifradorSqlite = {
            cifrar: (p, a) => {
                cifradas++;
                return cifrador.cifrar(p, a);
            },
            descifrar: (c, a) => cifrador.descifrar(c, a),
            olvidar: async () => {
                await cifrador.olvidar();
                throw new Error("llavero no disponible");
            },
        };
        const almacen = new AlmacenSqlite(conexionNode(archivo), { cifrador: contado, ahora: AHORA });
        await almacen.escribir({ operaciones: { poner: [anotarClave("op-1", 1), nota("op-2", 2)] } });
        // El llavero falla al borrar la llave: las filas ya se borraron y el cierre sigue.
        await expect(almacen.olvidarSensibles()).resolves.toBeUndefined();
        expect(filasCrudas(archivo).map((f) => f.id)).toEqual(["op-2"]);
        const antes = cifradas;
        // El motor cuenta un intento del lote que estaba en vuelo: vuelve a poner las dos.
        await almacen.escribir({ operaciones: { poner: [{ ...anotarClave("op-1", 1), intentos: 1 }, { ...nota("op-2", 2), intentos: 1 }] } });
        expect(filasCrudas(archivo).map((f) => f.id)).toEqual(["op-2"]);
        expect(cifradas).toBe(antes);
        expect(cifrador.olvidada()).toBe(true);
        await almacen.cerrar();
        expect(bytesDelDisco(archivo).includes(CLAVE)).toBe(false);
    });
});
