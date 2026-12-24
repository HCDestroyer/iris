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

/** Al cerrar sesión: lo que se vio del mapa dice por dónde anduvo el técnico; no queda en el teléfono. */
export async function olvidarTeselas(caches: Pick<CacheStorage, "delete"> | undefined = globalThis.caches): Promise<void> {
    try {
        await caches?.delete(CACHE_TESELAS);
    } catch {
        // Sin acceso a la caché (modo privado): no hay nada guardado.
    }
}
