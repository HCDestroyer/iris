// «Olvidar lo sensible de todas las bases» (`olvidarSensiblesDeTodas` de `campo/motor.ts`): al cerrar
// sesión y en «¿No eres tú?» recorre `<documentos>/SQLite/iris-campo-*.db`, abre cada base con su
// cifrador y borra lo sensible y su llave; lo demás de cada cola se queda. `expo-sqlite` y
// `expo-file-system` sobre una mockCarpeta temporal y SQLite de Node.
/// <reference types="node" />
import type { OperacionLocal } from "@iris/sync";
import { AlmacenSqlite, type CifradorSqlite, type ConexionSqlite, type ValorSqlite } from "@iris/sync/sqlite";
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { claveDeBase, olvidarSensiblesDeTodas } from "../src/campo/motor";

const mockCarpeta = mkdtempSync(join(tmpdir(), "iris-movil-todas-"));
afterAll(() => rmSync(mockCarpeta, { recursive: true, force: true }));
const mockRuta = (nombre: string) => join(mockCarpeta, nombre);
const mockListar = () => readdirSync(mockCarpeta).filter((n) => statSync(join(mockCarpeta, n)).isFile());

function mockConexionNode(archivo: string): ConexionSqlite {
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

/** Llaves «en el mockLlavero» por nombre de base; el cifrado de la prueba solo marca el texto. */
const mockLlavero = new Map<string, string>();
function mockCifrador(nombre: string): CifradorSqlite {
    return {
        cifrar: async (plano, asociado) => {
            mockLlavero.set(nombre, "llave");
            return Buffer.from(`${asociado}|${plano}`).toString("base64");
        },
        descifrar: async (cifrado) => Buffer.from(cifrado, "base64").toString().split("|").slice(1).join("|"),
        olvidar: async () => {
            mockLlavero.delete(nombre);
        },
    };
}

jest.mock("expo-sqlite", () => ({
    openDatabaseAsync: async (nombre: string) => mockConexionNode(mockRuta(nombre)),
    deleteDatabaseAsync: async () => undefined,
}));
jest.mock("expo-file-system", () => {
    class File {
        readonly name: string;
        constructor(nombre: string) {
            this.name = nombre;
        }
    }
    class Directory {
        get exists() {
            return true;
        }
        list() {
            return mockListar().map((n) => new File(n));
        }
    }
    return { Directory, File, Paths: { document: "documentos" } };
});
jest.mock("../src/campo/cifrador-nativo", () => ({
    cifradorNativo: ({ usuarioId, empresaId }: { usuarioId: number; empresaId: number | null }) => mockCifrador(`${usuarioId}-${empresaId ?? 0}`),
}));


const op = (id: string, tipo: string, datos: unknown): OperacionLocal =>
    ({ id, tipo, ordenId: 1, versionBase: 1, ocurridoEn: new Date().toISOString(), datos, secuencia: Number(id.slice(-1)), estado: "pendiente", error: null, intentos: 0 }) as OperacionLocal;

async function base(nombre: string, llave: string) {
    const almacen = new AlmacenSqlite(mockConexionNode(join(mockCarpeta, nombre)), { cifrador: mockCifrador(llave) });
    await almacen.escribir({
        operaciones: { poner: [op("op-1", "equipo.anotar_clave", { rol: "onu", serie: "S1", clave: "Secreta-1" }), op("op-2", "nota.agregar", { texto: "Portón verde" })] },
    });
    await almacen.cerrar();
}

const tipos = (nombre: string) =>
    (new DatabaseSync(join(mockCarpeta, nombre)).prepare("SELECT json FROM operaciones ORDER BY secuencia").all() as { json: string }[]).map(
        (f) => (JSON.parse(f.json) as { tipo: string }).tipo,
    );

describe("olvidarSensiblesDeTodas (app nativa)", () => {
    it("reconoce solo las bases de campo", () => {
        expect(claveDeBase("iris-campo-5-2.db")).toEqual({ usuarioId: 5, empresaId: 2 });
        expect(claveDeBase("iris-campo-5-0.db")).toEqual({ usuarioId: 5, empresaId: null });
        expect(claveDeBase("iris-campo-5-2.db-wal")).toBeNull();
        expect(claveDeBase("otra.db")).toBeNull();
    });

    it("borra lo sensible y la llave de cada base (menos la abierta); lo demás se queda", async () => {
        await base("iris-campo-5-1.db", "5-1");
        await base("iris-campo-7-0.db", "7-0");
        await base("iris-campo-5-2.db", "5-2");
        expect([...mockLlavero.keys()].sort()).toEqual(["5-1", "5-2", "7-0"]);

        await olvidarSensiblesDeTodas("iris-campo-5-2.db");

        expect(tipos("iris-campo-5-1.db")).toEqual(["nota.agregar"]);
        expect(tipos("iris-campo-7-0.db")).toEqual(["nota.agregar"]);
        // La abierta la olvida su propio almacén.
        expect(tipos("iris-campo-5-2.db")).toEqual(["equipo.anotar_clave", "nota.agregar"]);
        expect([...mockLlavero.keys()]).toEqual(["5-2"]);
    });
});
