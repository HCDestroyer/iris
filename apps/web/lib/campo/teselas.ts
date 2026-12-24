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

/** ¿Se pueden guardar teselas? (lo pregunta el service worker antes de guardar cada una). */
export function hayDuenoDelMapa(): Promise<boolean> {
    return caches.has(CACHE_DUENO);
}

/** Borra las anotaciones de `campo-mapa` sin crear la base si no existe. */
function borrarAnotaciones(): Promise<void> {
    return new Promise((resolver, rechazar) => {
        const abrir = indexedDB.open(BASE_CADUCIDAD);
        // No existía: no se crea (Serwist la crea con sus tablas).
        abrir.onupgradeneeded = () => abrir.transaction?.abort();
        abrir.onerror = () => resolver();
        abrir.onsuccess = () => {
            const base = abrir.result;
            if (!base.objectStoreNames.contains(TABLA_CADUCIDAD)) {
                base.close();
                resolver();
                return;
            }
            const t = base.transaction(TABLA_CADUCIDAD, "readwrite");
            const cursor = t.objectStore(TABLA_CADUCIDAD).index("cacheName").openCursor(IDBKeyRange.only(CACHE_TESELAS));
            cursor.onsuccess = () => {
                cursor.result?.delete();
                cursor.result?.continue();
            };
            t.oncomplete = () => {
                base.close();
                resolver();
            };
            t.onabort = () => {
                base.close();
                rechazar(t.error ?? new Error("no se borraron las anotaciones del mapa"));
            };
        };
    });
}

async function borrarTodo(): Promise<void> {
    // Primero la marca: desde aquí no se guarda ninguna más.
    await caches.delete(CACHE_DUENO);
    await caches.delete(CACHE_TESELAS);
    await borrarAnotaciones();
}

/** De una en una: marcar al que entra no se cruza con borrar lo del que salió. */
let enCurso: Promise<void> = Promise.resolve();
function enFila(tarea: () => Promise<void>): Promise<void> {
    // Sin acceso a la caché (modo privado) no hay nada guardado; lo que falle se borra al arrancar sin sesión.
    enCurso = enCurso.then(() => (typeof caches === "undefined" || typeof indexedDB === "undefined" ? undefined : tarea())).catch(() => undefined);
    return enCurso;
}

/** Sin sesión (cerrada, vencida, revocada o «¿No eres tú?»): ni las teselas ni su lista de direcciones quedan en el teléfono. */
export function olvidarTeselas(): Promise<void> {
    return enFila(borrarTodo);
}

/** Entró un técnico: si lo guardado era de otro, se borra; lo suyo se conserva entre aperturas. */
export function prepararTeselas(usuarioId: number): Promise<void> {
    return enFila(async () => {
        const dueno = await (await caches.match(URL_DUENO, { cacheName: CACHE_DUENO }))?.text();
        if (dueno === String(usuarioId)) {
            return;
        }
        await borrarTodo();
        await (await caches.open(CACHE_DUENO)).put(URL_DUENO, new Response(String(usuarioId)));
    });
}
