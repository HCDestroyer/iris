/*
 * Teselas del mapa guardadas en el teléfono (service worker de /campo, `app/sw.ts`). Solo las que el
 * técnico ya vio: la política de OpenStreetMap prohíbe descargar zonas enteras, así que nada se
 * precarga. Sin las que falten, las paradas y el recorrido se dibujan sobre fondo liso.
 */
export const ORIGEN_TESELAS = "https://tile.openstreetmap.org";
export const CACHE_TESELAS = "campo-mapa";
/** Unos 15 a 20 MB como mucho: varios días de rutas en una ciudad. */
export const MAX_TESELAS = 700;
export const DIAS_TESELAS = 30;

/** ¿Es una tesela del mapa? (lo único de otro sitio que guarda el service worker). */
export function esTesela(url: URL): boolean {
    return url.origin === ORIGEN_TESELAS && url.pathname.endsWith(".png");
}

export type Tesela = { z: number; x: number; y: number };
type Zona = { oeste: number; sur: number; este: number; norte: number };

/**
 * ¿Esa tesela es de lo que se está viendo? MapLibre también pide las de pasada (al acercar o mover);
 * si falla una de esas, al mapa no le falta nada. `zoom` es el de MapLibre (teselas de 256 px: +1).
 */
export function teselaALaVista({ z, x, y }: Tesela, zoom: number, vista: Zona): boolean {
    if (z !== Math.min(19, Math.round(zoom + 1))) {
        return false;
    }
    const n = 2 ** z;
    const lon = (columna: number) => (columna / n) * 360 - 180;
    const lat = (fila: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * fila) / n))) * 180) / Math.PI;
    return lon(x) < vista.este && lon(x + 1) > vista.oeste && lat(y + 1) < vista.norte && lat(y) > vista.sur;
}

/*
 * Lo que se vio del mapa dice por dónde anduvo el técnico: es de una sola persona. `campo-mapa-de`
 * guarda de quién es y, a la vez, da permiso de guardar: sin esa marca (sin sesión) el service worker
 * no guarda ninguna, aunque el mapa siga abierto.
 */
const CACHE_DUENO = "campo-mapa-de";
const URL_DUENO = "/campo/mapa-de";
/** Base donde Serwist anota la URL y la fecha de cada tesela (para el tope de cantidad y de días). */
const BASE_CADUCIDAD = "serwist-expiration";
const TABLA_CADUCIDAD = "cache-entries";

/** De quién son las teselas del teléfono; `null`: de nadie, y no se guarda ninguna. */
export async function duenoDelMapa(): Promise<string | null> {
    return (await (await caches.match(URL_DUENO, { cacheName: CACHE_DUENO }))?.text()) ?? null;
}

/**
 * La dirección de una tesela con quién la pide, para el service worker. Va en el fragmento (`#51`): el
 * navegador nunca lo manda por la red, así que OpenStreetMap no lo ve, y la caché no lo distingue.
 */
export function teselaDe(url: string, usuarioId: number): string {
    return esTesela(new URL(url)) ? `${url}#${usuarioId}` : url;
}

export function quienPidio(url: string): string | null {
    return new URL(url).hash.slice(1) || null;
}

/** ¿La tarea sigue en su tiempo? Una vencida que contesta tarde no debe tocar lo del siguiente. */
type Vigente = () => boolean;

/**
 * Trabaja sobre las anotaciones de Serwist, sin crear la base si no existe. Todo lo que falle, también
 * una base dañada (sin su tabla o su índice), rechaza: nunca queda esperando por un error.
 */
function enAnotaciones(trabajo: (tabla: IDBObjectStore) => void, vigente: Vigente): Promise<void> {
    return new Promise((resolver, rechazar) => {
        let nueva = false;
        const abrir = indexedDB.open(BASE_CADUCIDAD);
        // No existía: no se crea (Serwist la crea con sus tablas) y no hay nada que hacer.
        abrir.onupgradeneeded = () => {
            nueva = true;
            abrir.transaction?.abort();
        };
        abrir.onerror = () => (nueva ? resolver() : rechazar(abrir.error));
        abrir.onsuccess = () => {
            const base = abrir.result;
            const fallar = (e: unknown) => {
                base.close();
                rechazar(e);
            };
            if (!vigente()) {
                fallar(new Error("la tarea del mapa venció"));
                return;
            }
            try {
                const t = base.transaction(TABLA_CADUCIDAD, "readwrite");
                t.oncomplete = () => {
                    base.close();
                    resolver();
                };
                t.onabort = () => fallar(t.error);
                trabajo(t.objectStore(TABLA_CADUCIDAD));
            } catch (e) {
                fallar(e);
            }
        };
    });
}

function borrarAnotaciones(vigente: Vigente): Promise<void> {
    return enAnotaciones((tabla) => {
        const cursor = tabla.index("cacheName").openCursor(IDBKeyRange.only(CACHE_TESELAS));
        cursor.onsuccess = () => {
            cursor.result?.delete();
            cursor.result?.continue();
        };
    }, vigente);
}

/**
 * Quita una tesela y su anotación: la pidió un técnico y llegó cuando ya no era el dueño (la llama el
 * service worker). Cada borrado se intenta aunque el otro falle.
 */
export async function quitarTesela(url: string): Promise<void> {
    await Promise.allSettled([
        caches.has(CACHE_TESELAS).then(async (hay) => hay && (await caches.open(CACHE_TESELAS)).delete(url)),
        enAnotaciones((tabla) => tabla.delete(`${CACHE_TESELAS}|${url.split("#")[0]}`), () => true),
    ]);
}

/**
 * Los tres borrados salen juntos, la marca primero (desde ahí no se guarda ninguna más): si uno falla o
 * no contesta, los otros ya van en camino. Falla si alguno falló.
 */
async function borrarTodo(vigente: Vigente): Promise<void> {
    const r = await Promise.allSettled([caches.delete(CACHE_DUENO), caches.delete(CACHE_TESELAS), borrarAnotaciones(vigente)]);
    const mal = r.find((x) => x.status === "rejected");
    if (mal) {
        throw mal.reason;
    }
}

/** Lo que puede tardar cada tarea: «Cerrar sesión» la espera, y el almacenamiento puede no contestar nunca. */
export const LIMITE_TAREA_MS = 2500;

/** De una en una: marcar al que entra no se cruza con borrar lo del que salió. */
let enCurso: Promise<void> = Promise.resolve();
function enFila(tarea: (vigente: Vigente) => Promise<void>): Promise<void> {
    enCurso = enCurso.then(async () => {
        // Sin acceso a la caché (modo privado) no hay nada guardado.
        if (typeof caches === "undefined" || typeof indexedDB === "undefined") {
            return;
        }
        let vigente = true;
        let limite: ReturnType<typeof setTimeout> | undefined;
        const vencer = new Promise<void>((resolver) => {
            limite = setTimeout(resolver, LIMITE_TAREA_MS);
        });
        try {
            await Promise.race([tarea(() => vigente), vencer]);
        } catch {
            // Lo que falle se vuelve a intentar al arrancar sin sesión o al entrar otro técnico.
        } finally {
            vigente = false;
            clearTimeout(limite);
        }
    });
    return enCurso;
}

/** Sin sesión (cerrada, vencida, revocada o «¿No eres tú?»): ni las teselas ni su lista de direcciones quedan en el teléfono. */
export function olvidarTeselas(): Promise<void> {
    return enFila(borrarTodo);
}

/**
 * Entró un técnico: si lo guardado era de otro, se borra; lo suyo se conserva entre aperturas. Si no se
 * pudo borrar (o venció), no se marca: hasta la próxima apertura no se guardan teselas, pero lo del
 * anterior no pasa a ser suyo.
 */
export function prepararTeselas(usuarioId: number): Promise<void> {
    return enFila(async (vigente) => {
        const id = String(usuarioId);
        if ((await duenoDelMapa()) === id) {
            return;
        }
        await borrarTodo(vigente);
        const marca = await caches.open(CACHE_DUENO);
        if (!vigente()) {
            return;
        }
        await marca.put(URL_DUENO, new Response(id));
        // Venció mientras se escribía: la marca pudo pisar la del siguiente. Sin marca no se guarda nada.
        if (!vigente() && (await duenoDelMapa()) === id) {
            await caches.delete(CACHE_DUENO);
        }
    });
}
