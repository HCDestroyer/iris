// Cifrador de la cola del teléfono (`campo/cifrador.ts`): la llave vive solo en el llavero (una por
// base), se crea una vez, se reemplaza si el llavero ya no la abre y se borra al olvidar. Con
// `AlmacenSqlite` real (SQLite de Node, mismo esquema que `expo-sqlite`): la fila no lleva la clave ni
// el usuario de un equipo en claro, se descifra al cargar la cola y se borra al confirmarse. El AES
// de la prueba es Web Crypto de Node con el formato de `expo-crypto` (IV de 12 + cifrado + etiqueta de 16).
/// <reference types="node" />
import { montar } from "@iris/sync/pruebas";
import { AlmacenSqlite, type ConexionSqlite, type ValorSqlite } from "@iris/sync/sqlite";
import { webcrypto } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { crearCifrador, deUtf8, nombreLlave, utf8, type MotorAes } from "../src/campo/cifrador";
import { secretoMemoria } from "./preparar";

jest.mock("expo-crypto", () => ({}));

const sutil = webcrypto.subtle;

/** El AES-GCM de `expo-crypto`, con Web Crypto de Node; cuenta las llaves que genera. */
function aesDePrueba(): MotorAes & { generadas: number } {
    const importar = (llave: string) => sutil.importKey("raw", Buffer.from(llave, "base64"), "AES-GCM", false, ["encrypt", "decrypt"]);
    const aes = {
        generadas: 0,
        async generarLlave() {
            aes.generadas += 1;
            return Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString("base64");
        },
        async cifrar(llave: string, plano: Uint8Array, asociado: Uint8Array) {
            const iv = webcrypto.getRandomValues(new Uint8Array(12));
            const cifrado = await sutil.encrypt({ name: "AES-GCM", iv, additionalData: asociado, tagLength: 128 }, await importar(llave), plano);
            return Buffer.concat([iv, new Uint8Array(cifrado)]).toString("base64");
        },
        async descifrar(llave: string, cifrado: string, asociado: Uint8Array) {
            const todo = Buffer.from(cifrado, "base64");
            return new Uint8Array(await sutil.decrypt({ name: "AES-GCM", iv: todo.subarray(0, 12), additionalData: asociado, tagLength: 128 }, await importar(llave), todo.subarray(12)));
        },
    };
    return aes;
}

const dir = mkdtempSync(join(tmpdir(), "iris-movil-cifrado-"));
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

/** El archivo y su WAL, como los vería quien copie la base del teléfono. */
const bytesDelDisco = (archivo: string) =>
    [archivo, `${archivo}-wal`]
        .filter(existsSync)
        .map((f) => readFileSync(f).toString("latin1"))
        .join("");

const CLAVE = "Clave-Del-Router-91";
const USUARIO = "admin-casa-gomez";
const NOMBRE = nombreLlave({ usuarioId: 5, empresaId: 2 });
/** La hora del almacén, la del reloj de `montar` (lo sensible de más de 7 días se borra al abrir). */
const AHORA = () => Date.parse("2026-10-28T16:00:00Z");

describe("cifrador de la cola (llave en el llavero)", () => {
    it("una llave por base, en el llavero; se crea una vez y se reusa", async () => {
        expect(NOMBRE).toBe("iris-campo-llave-5-2");
        expect(nombreLlave({ usuarioId: 5, empresaId: null })).toBe("iris-campo-llave-5-0");
        const llavero = secretoMemoria();
        const aes = aesDePrueba();
        const cifrador = crearCifrador(NOMBRE, llavero, aes);
        const a = await cifrador.cifrar(JSON.stringify({ clave: CLAVE }), "op-1");
        const b = await cifrador.cifrar(JSON.stringify({ clave: CLAVE }), "op-1");
        expect(aes.generadas).toBe(1);
        expect(llavero.datos.has(NOMBRE)).toBe(true);
        // IV al azar: el mismo texto no da el mismo cifrado.
        expect(a).not.toBe(b);
        expect(a).not.toContain(CLAVE);
        // Otro cifrador (la app reabierta) con el mismo llavero abre lo anterior.
        const otro = crearCifrador(NOMBRE, llavero, aes);
        expect(JSON.parse(await otro.descifrar(a, "op-1"))).toEqual({ clave: CLAVE });
        expect(aes.generadas).toBe(1);
        // Con otro id de operación (datos asociados) no abre.
        await expect(otro.descifrar(a, "op-2")).rejects.toBeTruthy();
    });

    it("olvidar borra la llave: lo cifrado ya no abre", async () => {
        const llavero = secretoMemoria();
        const aes = aesDePrueba();
        const cifrador = crearCifrador(NOMBRE, llavero, aes);
        const cifrado = await cifrador.cifrar("secreto", "op-1");
        await cifrador.olvidar();
        expect(llavero.datos.has(NOMBRE)).toBe(false);
        await expect(cifrador.descifrar(cifrado, "op-1")).rejects.toBeTruthy();
        expect(aes.generadas).toBe(2);
    });

    it("si el llavero no abre la llave guardada, la reemplaza por una nueva", async () => {
        const llavero = secretoMemoria();
        llavero.datos.set(NOMBRE, "llave-vieja");
        let fallar = true;
        const leer = llavero.leer;
        llavero.leer = async (c) => {
            if (fallar) {
                fallar = false;
                throw new Error("KeyStore: llave invalidada");
            }
            return leer(c);
        };
        const aes = aesDePrueba();
        const cifrador = crearCifrador(NOMBRE, llavero, aes);
        const cifrado = await cifrador.cifrar("hola", "op-1");
        expect(aes.generadas).toBe(1);
        expect(llavero.datos.get(NOMBRE)).not.toBe("llave-vieja");
        expect(await cifrador.descifrar(cifrado, "op-1")).toBe("hola");
    });

    it("UTF-8 sin TextEncoder (Hermes): tildes, ñ y emoji ida y vuelta", () => {
        for (const texto of ["Señal ñandú", "clave€😀", "a\u0000b", ""]) {
            expect(deUtf8(utf8(texto))).toBe(texto);
            expect(Array.from(utf8(texto))).toEqual(Array.from(new TextEncoder().encode(texto)));
        }
    });
});

describe("AlmacenSqlite con el cifrador de la app", () => {
    it("la fila no lleva la clave ni el usuario en claro; al reabrir se descifra; al confirmarse se borra", async () => {
        const archivo = ruta();
        const llavero = secretoMemoria();
        const aes = aesDePrueba();
        const almacen = new AlmacenSqlite(conexionNode(archivo), { cifrador: crearCifrador(NOMBRE, llavero, aes), ahora: AHORA });
        const m = await montar({ almacen });
        m.transporte.sinRed = true;
        await m.motor.registrar("equipo.anotar_clave", 1, { rol: "router_cliente", serie: "HWTC1234", usuario: USUARIO, clave: CLAVE });
        m.motor.detener();
        await almacen.cerrar();

        const disco = bytesDelDisco(archivo);
        expect(disco).toContain("equipo.anotar_clave");
        for (const secreto of [CLAVE, USUARIO, "HWTC1234"]) {
            expect(disco.includes(secreto)).toBe(false);
        }
        // La llave no está en el archivo: solo en el llavero.
        expect(disco.includes(llavero.datos.get(NOMBRE) ?? "?")).toBe(false);

        // Se reabre (la app volvió): se descifra en memoria y el lote lleva la clave por HTTPS.
        const otra = new AlmacenSqlite(conexionNode(archivo), { cifrador: crearCifrador(NOMBRE, llavero, aes), ahora: AHORA });
        const m2 = await montar({ almacen: otra });
        expect(m2.motor.obtenerEstado().cola.map((o) => o.tipo)).toEqual(["equipo.anotar_clave"]);
        await m2.motor.sincronizar();
        const enviada = m2.transporte.lotes.flatMap((l) => l.operaciones ?? []).find((o) => o.tipo === "equipo.anotar_clave");
        expect(enviada?.datos).toMatchObject({ clave: CLAVE, usuario: USUARIO });
        expect(m2.motor.obtenerEstado().pendientes).toBe(0);
        m2.motor.detener();
        await otra.cerrar();
        const filas = new DatabaseSync(archivo).prepare("SELECT json FROM operaciones").all() as { json: string }[];
        expect(filas.filter((f) => f.json.includes("equipo.anotar_clave"))).toEqual([]);
        expect(bytesDelDisco(archivo).includes(CLAVE)).toBe(false);
    });
});
