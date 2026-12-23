// Motor de sincronización del teléfono (uno por usuario y empresa): `@iris/sync` sobre SQLite
// (`expo-sqlite`) y la API por el cliente openapi-fetch con la sesión del teléfono. Hermes no trae
// `crypto.subtle` ni `crypto.getRandomValues`: el SHA-256 de los adjuntos y el azar del UUID v7
// vienen de `expo-crypto`.
import {
    CABECERA_APP,
    CABECERA_CANAL,
    CODIGO_SESION_AJENA,
    ColaPosiciones,
    crearGeneradorUuid7,
    crearHistorialApi,
    crearInventarioApi,
    crearLibresApi,
    crearSubidorApi,
    crearTransporteApi,
    crearTransportePosicionesApi,
    crearVivoCampoFetch,
    ErrorTransporte,
    MotorSync,
    TiempoRealCampo,
    type AbrirVivoCampo,
    type IdentidadApp,
    type InventarioCampo,
    type LibresCampo,
    type OrdenCampo,
    type OrdenHistorial,
    type Transporte,
    valorCabeceraApp,
} from "@iris/sync";
import { crearFlujoFetch, crearTransporteChatApi, MotorChat, type AbrirFlujoChat } from "@iris/sync/chat";
import { AlmacenSqlite, type CifradorSqlite } from "@iris/sync/sqlite";
import { Directory, File, Paths } from "expo-file-system";
import * as Crypto from "expo-crypto";
import { deleteDatabaseAsync, openDatabaseAsync } from "expo-sqlite";
import { Platform } from "react-native";
import { CABECERA_EMPRESA } from "../api/cliente";
import { VERSION_APP } from "../api/version";
import { entorno } from "../entorno";
import { cliente, verificarDueno } from "../sesion/sesion";
import { cifradorNativo } from "./cifrador-nativo";
import { crearTelefonoApi, type TelefonoApi } from "./telefono-api";

export interface ClaveMotor {
    usuarioId: number;
    /** `null` = sin conector (empresa_id null). */
    empresaId: number | null;
}

/** Archivo SQLite del usuario y la empresa (`iris-campo-<usuario>-<empresa>.db`). */
export const nombreBase = ({ usuarioId, empresaId }: ClaveMotor) => `iris-campo-${usuarioId}-${empresaId ?? 0}.db`;

export interface MotorAbierto {
    motor: MotorSync;
    posiciones: ColaPosiciones;
    almacen: AlmacenSqlite;
    /** Cifrador de lo sensible de la cola (llave en el llavero del sistema). */
    cifrador: CifradorSqlite;
    nombre: string;
    /** «Por recibir» y «Mi bodega» (solo con señal, tras comprobar el dueño de la sesión). */
    inventario: InventarioCampo;
    /** Agenda de «Mañana» y «Semana» (`GET /campo/paquete?fecha=hasta`, solo con señal; ver `campo/agenda.tsx`). */
    agenda: (hasta: string) => Promise<OrdenCampo[]>;
    /**
     * Chat interno, en la misma base. Tiempo real por sondeo de `/chat/cambios` (cada 12 s con la
     * app al frente): el `fetch` de React Native 0.88 (whatwg-fetch sobre XHR) resuelve al terminar
     * la respuesta y no da `response.body` como flujo, así que no puede leer `GET /chat/eventos`.
     */
    chat: MotorChat;
    /** «Historial del cliente» del menú de la orden (`GET /ordenes?clienteId=`, solo con señal). */
    historial: (clienteId: number) => Promise<OrdenHistorial[]>;
    /** Órdenes libres y tomar una (solo con señal; nunca por la cola). */
    libres: LibresCampo;
    /** El teléfono de la empresa («Llamar por la empresa», solo con señal; nunca por la cola). */
    telefono: TelefonoApi;
    /**
     * Aviso en vivo de cambios en las órdenes (`GET /campo/eventos` con `expo/fetch`): solo con la
     * app al frente. `null` sin `fetchFlujo` (queda el sondeo de cada minuto).
     */
    vivo: TiempoRealCampo | null;
}

/** El transporte de la API, avisando cada respuesta correcta de paquete o cambios. */
export function conConfirmacion(base: Transporte, alConfirmar: () => void): Transporte {
    return {
        enviarLote: (p) => base.enviarLote(p),
        async obtenerPaquete(fecha) {
            const r = await base.obtenerPaquete(fecha);
            alConfirmar();
            return r;
        },
        async obtenerCambios(cursor, ruta) {
            const r = await base.obtenerCambios(cursor, ruta);
            alConfirmar();
            return r;
        },
    };
}

export async function sha256Hex(datos: Uint8Array): Promise<string> {
    const resumen = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, datos as Uint8Array<ArrayBuffer>);
    return Array.from(new Uint8Array(resumen), (x) => x.toString(16).padStart(2, "0")).join("");
}

/**
 * `alConfirmarServidor` se llama cada vez que la API responde el paquete o los cambios: para el GPS
 * es la única confirmación que abre o renueva su ventana (nunca un lote ni lo guardado).
 */
export async function abrirMotor(clave: ClaveMotor, alSesionAjena: () => void, alConfirmarServidor: () => void = () => undefined): Promise<MotorAbierto> {
    const nombre = nombreBase(clave);
    // Lo sensible de la cola (la clave de un equipo del cliente, datos del titular…) se guarda
    // cifrado con AES-GCM y la llave de esta base en el llavero del sistema (`campo/cifrador.ts`).
    const cifrador = cifradorNativo(clave);
    const almacen = new AlmacenSqlite(await openDatabaseAsync(nombre), { cifrador });
    // La empresa va fija en el cliente: la cola de una empresa nunca sale con la cabecera de otra.
    const api = cliente(clave.empresaId);
    const verificarIdentidad = async () => {
        try {
            await verificarDueno(clave.usuarioId, clave.empresaId);
        } catch (e) {
            if (e instanceof ErrorTransporte && e.codigo === CODIGO_SESION_AJENA) {
                alSesionAjena();
            }
            throw e;
        }
    };
    // X-Iris-Pendientes en cada envío (la cola local); X-Iris-App ya lo pone el cliente.
    let abierto: MotorSync | null = null;
    const app: IdentidadApp = { version: VERSION_APP, plataforma: Platform.OS, pendientes: () => abierto?.obtenerEstado().pendientes ?? null };
    const transporte = crearTransporteApi(api, app);
    const motor = await MotorSync.abrir({
        almacen,
        transporte: conConfirmacion(transporte, alConfirmarServidor),
        subidor: crearSubidorApi(api, app),
        plataforma: Platform.OS,
        sha256: sha256Hex,
        generarId: crearGeneradorUuid7(Date.now, (bytes) => {
            Crypto.getRandomValues(bytes);
        }),
        verificarIdentidad,
    });
    abierto = motor;
    const posiciones = await ColaPosiciones.abrir({
        almacen,
        transporte: crearTransportePosicionesApi(api, app),
        dispositivoId: motor.dispositivoId,
        verificarIdentidad,
    });
    const lecturas = crearInventarioApi(api, app);
    const inventario: InventarioCampo = {
        porRecibir: async () => {
            await verificarIdentidad();
            return lecturas.porRecibir();
        },
        miBodega: async () => {
            await verificarIdentidad();
            return lecturas.miBodega();
        },
    };
    // La agenda va por el transporte sin la confirmación del GPS: no es el paquete del día.
    const agenda = async (hasta: string) => {
        await verificarIdentidad();
        return (await transporte.obtenerPaquete(hasta)).datos.ordenes ?? [];
    };
    const leerHistorial = crearHistorialApi(api, app);
    const historial = async (clienteId: number) => {
        await verificarIdentidad();
        return leerHistorial(clienteId);
    };
    const apiLibres = crearLibresApi(api, app);
    const libres: LibresCampo = {
        listar: async (cursor) => {
            await verificarIdentidad();
            return apiLibres.listar(cursor);
        },
        tomar: async (id) => {
            await verificarIdentidad();
            return apiLibres.tomar(id);
        },
    };
    const chat = await MotorChat.abrir({
        almacen,
        transporte: crearTransporteChatApi(api, app),
        subidor: crearSubidorApi(api, app),
        usuarioId: clave.usuarioId,
        sha256: sha256Hex,
        generarId: crearGeneradorUuid7(Date.now, (bytes) => {
            Crypto.getRandomValues(bytes);
        }),
        verificarIdentidad,
        abrirFlujo: flujoChat(clave.empresaId),
    });
    const telefono = crearTelefonoApi(api, () => Crypto.randomUUID());
    const abrirVivo = vivoCampo(clave.empresaId);
    const vivo = abrirVivo ? new TiempoRealCampo({ abrir: abrirVivo, alAviso: () => motor.avisoDelServidor() }) : null;
    return { motor, posiciones, almacen, cifrador, nombre, inventario, agenda, libres, historial, chat, telefono, vivo };
}

/** Cabeceras de los flujos SSE: las del cliente de la API (canal, app y la empresa fija del motor). */
function cabecerasFlujo(empresaId: number | null): () => Record<string, string> {
    return () => ({
        [CABECERA_CANAL]: "campo",
        [CABECERA_APP]: valorCabeceraApp(VERSION_APP, Platform.OS),
        ...(empresaId !== null ? { [CABECERA_EMPRESA]: String(empresaId) } : {}),
    });
}

/**
 * Aviso en vivo de las órdenes (`GET /campo/eventos`) con `expo/fetch` y la cookie de la sesión:
 * con la app al frente, un cambio del servidor (datos de Argos, despacho) despierta al motor. Sin
 * `fetchFlujo` (pruebas) no hay flujo y queda el sondeo de cada minuto.
 */
export function vivoCampo(empresaId: number | null): AbrirVivoCampo | null {
    const e = entorno();
    if (!e.fetchFlujo) {
        return null;
    }
    return crearVivoCampoFetch({ baseUrl: e.baseUrl, fetch: e.fetchFlujo, cabeceras: cabecerasFlujo(empresaId) });
}

/**
 * Flujo SSE del chat con `expo/fetch`: las mismas cabeceras que el cliente de la API (canal, app y la
 * empresa fija de este motor) y la cookie de la sesión, que `expo/fetch` comparte con `fetch`. Sin
 * `fetchFlujo` (pruebas) no hay flujo y el motor sondea `/cambios` cada 12 s.
 */
export function flujoChat(empresaId: number | null): AbrirFlujoChat | null {
    const e = entorno();
    if (!e.fetchFlujo) {
        return null;
    }
    return crearFlujoFetch({ baseUrl: e.baseUrl, fetch: e.fetchFlujo, cabeceras: cabecerasFlujo(empresaId) });
}

/**
 * «¿No eres tú?»: borra la caché del chat (no la cola) de las bases de ese usuario que existan
 * (`<documentos>/SQLite/<nombre>`, donde las crea `expo-sqlite`).
 */
export async function borrarCachesChat(usuarioId: number, empresas: readonly (number | null)[]): Promise<void> {
    for (const empresaId of empresas) {
        const nombre = nombreBase({ usuarioId, empresaId });
        if (!new File(Paths.document, "SQLite", nombre).exists) {
            continue;
        }
        const almacen = new AlmacenSqlite(await openDatabaseAsync(nombre));
        try {
            await almacen.borrarCacheChat();
        } finally {
            await almacen.cerrar();
        }
    }
}

/** Cierra y borra la base del teléfono y la llave de su cola (cerrar sesión en un teléfono compartido). */
export async function borrarBase(abierto: MotorAbierto): Promise<void> {
    abierto.chat.detener();
    abierto.vivo?.detener();
    abierto.motor.detener();
    abierto.posiciones.detener();
    await abierto.almacen.cerrar();
    await deleteDatabaseAsync(abierto.nombre);
    // La base ya no está: si el llavero falla, la llave sola no abre nada y el cierre sigue.
    await abierto.cifrador.olvidar().catch(() => undefined);
}

/** `iris-campo-<usuario>-<empresa>.db` → su clave (`empresa` 0 = sin conector); otro nombre, `null`. */
export function claveDeBase(nombre: string): ClaveMotor | null {
    const m = /^iris-campo-(\d+)-(\d+)\.db$/.exec(nombre);
    if (!m) {
        return null;
    }
    const empresaId = Number(m[2]);
    return { usuarioId: Number(m[1]), empresaId: empresaId === 0 ? null : empresaId };
}

/**
 * Lo sensible de la cola (la clave de un equipo, datos del titular) de **todas** las bases de campo
 * del teléfono (`<documentos>/SQLite/iris-campo-*.db`, también de otras personas y empresas), con la
 * llave de cada una: al cerrar sesión y en «¿No eres tú?», como la PWA. `excepto`: la base abierta
 * (ya la olvidó su propio almacén). Lo que falla en una base no frena a las demás.
 */
export async function olvidarSensiblesDeTodas(excepto?: string): Promise<void> {
    const carpeta = new Directory(Paths.document, "SQLite");
    if (!carpeta.exists) {
        return;
    }
    for (const item of carpeta.list()) {
        const clave = item instanceof File ? claveDeBase(item.name) : null;
        if (!clave || item.name === excepto) {
            continue;
        }
        try {
            const almacen = new AlmacenSqlite(await openDatabaseAsync(item.name), { cifrador: cifradorNativo(clave) });
            try {
                await almacen.olvidarSensibles();
            } finally {
                await almacen.cerrar();
            }
        } catch {
            // Se reintenta en el próximo cierre de sesión.
        }
    }
}
