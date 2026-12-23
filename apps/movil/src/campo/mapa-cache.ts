// Lo que el mapa guarda en el teléfono. Las calles vistas dicen por dónde anduvo el técnico, así que
// se borran con su sesión. La librería se carga solo aquí y en la vista del mapa: si lo nativo no
// está, nada de esto detiene el cierre de sesión.

import type { OfflineManager as Offline } from "@maplibre/maplibre-react-native";

/** Tope de espera al cerrar sesión: el borrado sigue por su cuenta si tarda más. */
export const ESPERA_BORRAR_MAPA_MS = 3000;

export async function vaciarCacheMapa(): Promise<void> {
    let reloj: ReturnType<typeof setTimeout> | undefined;
    try {
        // Al usarla, no al abrir la app: sin lo nativo, cargar la librería lanza.
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { OfflineManager } = require("@maplibre/maplibre-react-native") as { OfflineManager: typeof Offline };
        await Promise.race([
            OfflineManager.clearAmbientCache(),
            new Promise<void>((listo) => {
                reloj = setTimeout(listo, ESPERA_BORRAR_MAPA_MS);
            }),
        ]);
    } catch {
        // Sin el mapa nativo no hay nada guardado.
    } finally {
        clearTimeout(reloj);
    }
}
