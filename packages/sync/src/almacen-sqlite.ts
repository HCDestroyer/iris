// Adaptador de `Almacen` (y de la cola de posiciones) sobre SQLite, para la app nativa de Expo
// (`@iris/sync/sqlite`). No importa `expo-sqlite`: recibe una conexión con la forma mínima de su
// `SQLiteDatabase` (`execAsync`, `runAsync`, `getAllAsync`, `closeAsync`), así el paquete no suma
// dependencias y se prueba en Node con `node:sqlite`.
//
// Cada fila guarda su registro como JSON (las mismas formas que Dexie), con las columnas que hacen
// falta para ordenar; los bytes de los adjuntos van en BLOB. Todas las operaciones pasan por una
// sola fila de espera: una escritura es `BEGIN … COMMIT` sin nada intercalado (el motor y la cola de
// posiciones comparten la conexión), y si algo falla se hace `ROLLBACK` (atómica, como Dexie).
//
// Las operaciones sensibles (`TIPOS_CIFRADOS`: datos del titular, la clave Wi-Fi, la clave y el
// usuario de un equipo del cliente…) nunca llegan en claro al archivo: sus `datos` van cifrados con
// AES-GCM por un `CifradorSqlite` (la app nativa le da uno con `expo-crypto` y la llave en el almacén
// seguro del sistema; ver `apps/movil/src/campo/cifrador.ts`) y solo se descifran al cargar la cola
// en la memoria del motor, que es de donde sale el lote. Sin cifrador, el almacén se niega a guardar
// o a cargar una operación sensible.
import type { Almacen, CambiosTabla, ContenidoAlmacen, LoteEscritura } from "./almacen";
import { META_INICIAL, type AdjuntoLocal, type MetaSync, type OperacionLocal, type OrdenLocal } from "./modelo";
import type { AlmacenPosiciones, CambiosPosiciones, PosicionLocal } from "./posiciones";
import { esTipoCifrado, VIGENCIA_SENSIBLES_MS } from "./sensibles";
import { META_CHAT_INICIAL, type AlmacenChat, type ContenidoChat, type ConversacionChat, type LoteChat, type MensajeChat, type MetaChat, type SalidaChat } from "./chat/tipos";

/** Valores que se enlazan a una sentencia (los mismos que acepta `expo-sqlite`). */
export type ValorSqlite = string | number | null | Uint8Array;

/** Lo que el adaptador usa de una conexión (`SQLiteDatabase` de `expo-sqlite` lo cumple). */
export interface ConexionSqlite {
    execAsync(sql: string): Promise<void>;
    runAsync(sql: string, params: ValorSqlite[]): Promise<unknown>;
    getAllAsync<T>(sql: string, params: ValorSqlite[]): Promise<T[]>;
    closeAsync(): Promise<void>;
}

export { TIPOS_CIFRADOS, VIGENCIA_SENSIBLES_MS } from "./sensibles";

/**
 * Cifra los `datos` de las operaciones sensibles. AES-GCM (256 bits, IV de 12 bytes al azar por
 * operación, etiqueta de 16) con el id de la operación como datos asociados: una fila cifrada no se
 * puede pegar en otra. El resultado es texto (base64 de IV + cifrado + etiqueta).
 */
export interface CifradorSqlite {
    cifrar(plano: string, asociado: string): Promise<string>;
    /** Falla si la llave no es la misma, si el texto se tocó o si los datos asociados no coinciden. */
    descifrar(cifrado: string, asociado: string): Promise<string>;
    /** Borra la llave: lo cifrado con ella ya no se puede abrir (al cerrar la sesión). */
    olvidar(): Promise<void>;
}

export interface OpcionesAlmacenSqlite {
    /** Sin él no se guardan ni se cargan operaciones sensibles (la tarea del GPS no lo necesita). */
    cifrador?: CifradorSqlite;
    /** Hora actual en ms (pruebas). `Date.now` por defecto. */
    ahora?: () => number;
}

/** Fila de `operaciones` de una operación sensible: sin `datos`, con `datosCifrados`. */
type OperacionCifrada = Omit<OperacionLocal, "datos"> & { datosCifrados: string };

/** Espera ante otra conexión con el archivo bloqueado (`PRAGMA busy_timeout`). */
export const ESPERA_OCUPADA_MS = 5000;

/** Versión del esquema (`PRAGMA user_version`). Un cambio de forma = otra versión con su migración. */
export const VERSION_ESQUEMA_SQLITE = 2;

const ESQUEMA = `
CREATE TABLE IF NOT EXISTS operaciones (id TEXT PRIMARY KEY NOT NULL, secuencia INTEGER NOT NULL, orden_id INTEGER NOT NULL, json TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS operaciones_secuencia ON operaciones (secuencia);
CREATE TABLE IF NOT EXISTS ordenes (id INTEGER PRIMARY KEY NOT NULL, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS adjuntos (id TEXT PRIMARY KEY NOT NULL, orden_id INTEGER NOT NULL, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS bytes (id TEXT PRIMARY KEY NOT NULL, datos BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS meta (clave TEXT PRIMARY KEY NOT NULL, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS posiciones (ms INTEGER PRIMARY KEY NOT NULL, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS chat_salida (id TEXT PRIMARY KEY NOT NULL, secuencia INTEGER NOT NULL, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS chat_conversaciones (id INTEGER PRIMARY KEY NOT NULL, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS chat_mensajes (id TEXT PRIMARY KEY NOT NULL, conversacion_id INTEGER NOT NULL, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS chat_bytes (id TEXT PRIMARY KEY NOT NULL, datos BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS chat_meta (clave TEXT PRIMARY KEY NOT NULL, json TEXT NOT NULL);
`;

interface FilaJson {
    json: string;
}

function exigirClave(valor: unknown, tabla: string): string | number {
    if (typeof valor !== "string" && typeof valor !== "number") {
        throw new Error(`Fila de ${tabla} sin clave`);
    }
    return valor;
}

/** Bytes de una columna BLOB: `expo-sqlite` da `Uint8Array`; `node:sqlite` también (o un Buffer, que lo es). */
function aBytes(valor: unknown): Uint8Array {
    if (valor instanceof Uint8Array) {
        return new Uint8Array(valor);
    }
    if (valor instanceof ArrayBuffer) {
        return new Uint8Array(valor);
    }
    throw new Error("Columna de bytes ilegible");
}

export class AlmacenSqlite implements Almacen, AlmacenPosiciones, AlmacenChat {
    private readonly db: ConexionSqlite;
    private cola: Promise<unknown> = Promise.resolve();
    private preparada: Promise<void> | null = null;
    private cerrada = false;
    private readonly cifrador: CifradorSqlite | null;
    private readonly ahora: () => number;
    private borradas = 0;
    /**
     * Tras `olvidarSensibles` (cerrar o perder la sesión): ninguna operación sensible vuelve al
     * archivo hasta reabrir la base con la sesión de nuevo (p. ej. un lote que falla durante el
     * cierre y vuelve a guardar la operación con un intento más).
     */
    private sensiblesOlvidados = false;

    constructor(db: ConexionSqlite, opciones: OpcionesAlmacenSqlite = {}) {
        this.db = db;
        this.cifrador = opciones.cifrador ?? null;
        this.ahora = opciones.ahora ?? Date.now;
    }

    /**
     * Operaciones sensibles que `cargar` borró: con más de 7 días (también rechazadas), ilegibles
     * (llave olvidada) o guardadas en claro por una versión anterior. La app avisa «se borraron por
     * seguridad, vuelve a tomar los datos» (`TEXTO_SENSIBLES_BORRADAS`).
     */
    borradasPorSeguridad(): number {
        return this.borradas;
    }

    /**
     * Al cerrar la sesión conservando la cola (o al perderla): borra las operaciones sensibles (y
     * `COMMIT`) y después la llave, aparte: si el llavero falla, las filas ya no están y el cierre
     * sigue. Desde aquí este almacén no vuelve a guardar nada sensible. Lo demás de la cola se queda y
     * sale al volver a entrar.
     */
    async olvidarSensibles(): Promise<void> {
        this.sensiblesOlvidados = true;
        await this.enTransaccion(async () => {
            const filas = await this.db.getAllAsync<{ id: string; json: string }>("SELECT id, json FROM operaciones", []);
            for (const fila of filas) {
                if (esTipoCifrado((JSON.parse(fila.json) as { tipo: string }).tipo)) {
                    await this.db.runAsync("DELETE FROM operaciones WHERE id = ?", [fila.id]);
                }
            }
        });
        await this.cifrador?.olvidar().catch(() => undefined);
    }

    /** Crea las tablas si faltan. Se llama sola antes de la primera operación. */
    preparar(): Promise<void> {
        // `busy_timeout`: con la app cerrada la tarea del GPS abre otra conexión al mismo archivo; si
        // choca con un lote, espera hasta 5 s en vez de fallar con SQLITE_BUSY. `secure_delete`: lo
        // borrado se sobrescribe con ceros (una fila sensible guardada en claro por una versión
        // anterior no se queda en las páginas libres del archivo).
        this.preparada ??= this.db.execAsync(
            `PRAGMA busy_timeout = ${ESPERA_OCUPADA_MS};PRAGMA secure_delete = ON;PRAGMA journal_mode = WAL;${ESQUEMA}PRAGMA user_version = ${VERSION_ESQUEMA_SQLITE};`,
        );
        return this.preparada;
    }

    cargar(): Promise<ContenidoAlmacen> {
        return this.enFila(async () => {
            const operaciones = await this.cargarOperaciones();
            const ordenes = await this.leerJson<OrdenLocal>("SELECT json FROM ordenes");
            const adjuntos = await this.leerJson<AdjuntoLocal>("SELECT json FROM adjuntos");
            const filas = await this.db.getAllAsync<{ clave: string; json: string }>("SELECT clave, json FROM meta", []);
            const meta: Record<string, unknown> = { ...structuredClone(META_INICIAL) };
            for (const fila of filas) {
                meta[fila.clave] = JSON.parse(fila.json) as unknown;
            }
            return { operaciones, ordenes, adjuntos, meta: meta as unknown as MetaSync };
        });
    }

    escribir(lote: LoteEscritura): Promise<void> {
        // Se cifra dentro de la fila de espera (el orden de las escrituras no cambia) y antes del
        // `BEGIN`: si el cifrado falla no se abre la transacción y no se guarda nada.
        return this.enFila(async () => {
            const operaciones = lote.operaciones && { ...lote.operaciones, poner: await this.cifrar(lote.operaciones.poner ?? []) };
            await this.transaccion(async () => {
                await this.aplicar("operaciones", operaciones, (op) => [op.id, op.secuencia, op.ordenId], "id, secuencia, orden_id");
                await this.aplicar("ordenes", lote.ordenes, (o) => [o.id], "id");
                await this.aplicar("adjuntos", lote.adjuntos, (a) => [a.id, a.ordenId], "id, orden_id");
                for (const id of lote.bytes?.borrar ?? []) {
                    await this.db.runAsync("DELETE FROM bytes WHERE id = ?", [id]);
                }
                for (const fila of lote.bytes?.poner ?? []) {
                    await this.db.runAsync("INSERT OR REPLACE INTO bytes (id, datos) VALUES (?, ?)", [exigirClave(fila.id, "bytes"), fila.datos]);
                }
                for (const [clave, valor] of Object.entries(lote.meta ?? {})) {
                    await this.db.runAsync("INSERT OR REPLACE INTO meta (clave, json) VALUES (?, ?)", [clave, JSON.stringify(valor ?? null)]);
                }
            });
        });
    }

    /** Las operaciones sensibles, sin `datos` y con `datosCifrados`; las demás, tal cual. */
    private async cifrar(ops: OperacionLocal[]): Promise<(OperacionLocal | OperacionCifrada)[]> {
        if (!ops.some((op) => esTipoCifrado(op.tipo))) {
            return ops;
        }
        if (this.sensiblesOlvidados) {
            // Sesión cerrada o perdida: lo sensible ya no se guarda (lo demás del lote, sí).
            return ops.filter((op) => !esTipoCifrado(op.tipo));
        }
        const cifrador = this.cifrador;
        if (!cifrador) {
            throw new Error("El almacén SQLite no tiene cifrador: no guarda operaciones sensibles");
        }
        const filas: (OperacionLocal | OperacionCifrada)[] = [];
        for (const op of ops) {
            if (!esTipoCifrado(op.tipo)) {
                filas.push(op);
                continue;
            }
            const resto: Partial<OperacionLocal> = { ...op };
            delete resto.datos;
            filas.push({ ...(resto as Omit<OperacionLocal, "datos">), datosCifrados: await cifrador.cifrar(JSON.stringify(op.datos ?? null), op.id) });
        }
        return filas;
    }

    /**
     * La cola en orden, con lo sensible descifrado (solo en memoria). Lo que no se puede abrir (llave
     * olvidada o fila tocada), lo sensible que una versión anterior guardó en claro y lo sensible con
     * más de 7 días se borra del archivo (`borradasPorSeguridad`).
     */
    private async cargarOperaciones(): Promise<OperacionLocal[]> {
        const filas = await this.leerJson<OperacionLocal | OperacionCifrada>("SELECT json FROM operaciones ORDER BY secuencia");
        const limite = this.ahora() - VIGENCIA_SENSIBLES_MS;
        const operaciones: OperacionLocal[] = [];
        const borrar: string[] = [];
        for (const fila of filas) {
            if (!esTipoCifrado(fila.tipo)) {
                operaciones.push(fila as OperacionLocal);
                continue;
            }
            if (!("datosCifrados" in fila) || typeof fila.datosCifrados !== "string" || Date.parse(fila.ocurridoEn) < limite) {
                borrar.push(fila.id);
                continue;
            }
            if (!this.cifrador) {
                throw new Error("El almacén SQLite no tiene cifrador: no carga operaciones sensibles");
            }
            try {
                const datos = JSON.parse(await this.cifrador.descifrar(fila.datosCifrados, fila.id)) as unknown;
                const resto: Partial<OperacionCifrada> = { ...fila };
                delete resto.datosCifrados;
                operaciones.push({ ...(resto as Omit<OperacionLocal, "datos">), datos } as OperacionLocal);
            } catch {
                borrar.push(fila.id);
            }
        }
        if (borrar.length > 0) {
            await this.transaccion(async () => {
                for (const id of borrar) {
                    await this.db.runAsync("DELETE FROM operaciones WHERE id = ?", [id]);
                }
            });
        }
        this.borradas = borrar.length;
        return operaciones;
    }

    leerBytes(id: string): Promise<Uint8Array | null> {
        return this.enFila(async () => {
            const [fila] = await this.db.getAllAsync<{ datos: unknown }>("SELECT datos FROM bytes WHERE id = ?", [id]);
            return fila ? aBytes(fila.datos) : null;
        });
    }

    cargarPosiciones(): Promise<PosicionLocal[]> {
        return this.enFila(() => this.leerJson<PosicionLocal>("SELECT json FROM posiciones ORDER BY ms"));
    }

    escribirPosiciones(cambios: CambiosPosiciones): Promise<void> {
        return this.enTransaccion(async () => {
            for (const ms of cambios.borrar ?? []) {
                await this.db.runAsync("DELETE FROM posiciones WHERE ms = ?", [ms]);
            }
            for (const punto of cambios.poner ?? []) {
                await this.db.runAsync("INSERT OR REPLACE INTO posiciones (ms, json) VALUES (?, ?)", [exigirClave(punto.ms, "posiciones"), JSON.stringify(punto)]);
            }
        });
    }

    cargarChat(): Promise<ContenidoChat> {
        return this.enFila(async () => {
            const salida = await this.leerJson<SalidaChat>("SELECT json FROM chat_salida ORDER BY secuencia");
            const conversaciones = await this.leerJson<ConversacionChat>("SELECT json FROM chat_conversaciones");
            const mensajes = await this.leerJson<MensajeChat>("SELECT json FROM chat_mensajes");
            const filas = await this.db.getAllAsync<{ clave: string; json: string }>("SELECT clave, json FROM chat_meta", []);
            const meta: Record<string, unknown> = { ...structuredClone(META_CHAT_INICIAL) };
            for (const fila of filas) {
                meta[fila.clave] = JSON.parse(fila.json) as unknown;
            }
            return { salida, conversaciones, mensajes, meta: meta as unknown as MetaChat };
        });
    }

    escribirChat(lote: LoteChat): Promise<void> {
        return this.enTransaccion(async () => {
            await this.aplicar("chat_salida", lote.salida, (s) => [s.id, s.secuencia], "id, secuencia");
            await this.aplicar("chat_conversaciones", lote.conversaciones, (c) => [c.id], "id");
            await this.aplicar("chat_mensajes", lote.mensajes, (m) => [m.id, m.conversacion_id], "id, conversacion_id");
            for (const id of lote.bytes?.borrar ?? []) {
                await this.db.runAsync("DELETE FROM chat_bytes WHERE id = ?", [id]);
            }
            for (const fila of lote.bytes?.poner ?? []) {
                await this.db.runAsync("INSERT OR REPLACE INTO chat_bytes (id, datos) VALUES (?, ?)", [exigirClave(fila.id, "chat_bytes"), fila.datos]);
            }
            for (const [clave, valor] of Object.entries(lote.meta ?? {})) {
                await this.db.runAsync("INSERT OR REPLACE INTO chat_meta (clave, json) VALUES (?, ?)", [clave, JSON.stringify(valor ?? null)]);
            }
        });
    }

    leerBytesChat(id: string): Promise<Uint8Array | null> {
        return this.enFila(async () => {
            const [fila] = await this.db.getAllAsync<{ datos: unknown }>("SELECT datos FROM chat_bytes WHERE id = ?", [id]);
            return fila ? aBytes(fila.datos) : null;
        });
    }

    /** Borra la caché del chat (conversaciones, mensajes y cursor); la cola de salida queda. */
    borrarCacheChat(): Promise<void> {
        return this.enTransaccion(async () => {
            await this.db.runAsync("DELETE FROM chat_conversaciones", []);
            await this.db.runAsync("DELETE FROM chat_mensajes", []);
            await this.db.runAsync("DELETE FROM chat_meta WHERE clave IN ('cursor', 'cargadas')", []);
        });
    }

    /** Cierra la conexión (al salir de la sesión). Borrar el archivo es de quien lo abrió (`deleteDatabaseAsync`). */
    async cerrar(): Promise<void> {
        if (this.cerrada) {
            return;
        }
        await this.enFila(async () => {
            this.cerrada = true;
            await this.db.closeAsync();
        });
    }

    private async leerJson<T>(sql: string): Promise<T[]> {
        const filas = await this.db.getAllAsync<FilaJson>(sql, []);
        return filas.map((f) => JSON.parse(f.json) as T);
    }

    private async aplicar<T, K extends string | number>(
        tabla: string,
        cambios: CambiosTabla<T, K> | undefined,
        columnas: (fila: T) => ValorSqlite[],
        nombres: string,
    ): Promise<void> {
        for (const id of cambios?.borrar ?? []) {
            await this.db.runAsync(`DELETE FROM ${tabla} WHERE id = ?`, [id]);
        }
        for (const fila of cambios?.poner ?? []) {
            const valores = columnas(fila);
            exigirClave(valores[0], tabla);
            const marcas = valores.map(() => "?").join(", ");
            await this.db.runAsync(`INSERT OR REPLACE INTO ${tabla} (${nombres}, json) VALUES (${marcas}, ?)`, [...valores, JSON.stringify(fila)]);
        }
    }

    /** Una operación a la vez sobre la conexión (en el orden en que se pidieron). */
    private enFila<T>(tarea: () => Promise<T>): Promise<T> {
        if (this.cerrada) {
            return Promise.reject(new Error("El almacén SQLite está cerrado"));
        }
        const siguiente = this.cola.then(async () => {
            if (this.cerrada) {
                throw new Error("El almacén SQLite está cerrado");
            }
            await this.preparar();
            return tarea();
        });
        this.cola = siguiente.catch(() => undefined);
        return siguiente;
    }

    private enTransaccion(tarea: () => Promise<void>): Promise<void> {
        return this.enFila(() => this.transaccion(tarea));
    }

    /** `BEGIN … COMMIT` (o `ROLLBACK`); solo dentro de `enFila`. */
    private async transaccion(tarea: () => Promise<void>): Promise<void> {
        await this.db.execAsync("BEGIN IMMEDIATE");
        try {
            await tarea();
            await this.db.execAsync("COMMIT");
        } catch (e) {
            await this.db.execAsync("ROLLBACK");
            throw e;
        }
    }
}
