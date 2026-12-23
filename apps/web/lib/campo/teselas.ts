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

/** Al cerrar sesión: lo que se vio del mapa dice por dónde anduvo el técnico; no queda en el teléfono. */
export async function olvidarTeselas(caches: Pick<CacheStorage, "delete"> | undefined = globalThis.caches): Promise<void> {
    try {
        await caches?.delete(CACHE_TESELAS);
    } catch {
        // Sin acceso a la caché (modo privado): no hay nada guardado.
    }
}
