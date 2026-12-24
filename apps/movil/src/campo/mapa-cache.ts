// Lo que el mapa guarda en el teléfono. Las calles vistas dicen por dónde anduvo el técnico, así que
// se borran con su sesión. La librería se carga solo aquí y en la vista del mapa: si lo nativo no
// está, nada de esto detiene el cierre de sesión.
import type { OfflineManager as Offline } from "@maplibre/maplibre-react-native";
import { entorno } from "../entorno";

/** Tope de espera al cerrar sesión: el borrado sigue por su cuenta si tarda más. */
export const ESPERA_BORRAR_MAPA_MS = 3000;

/** De quién (id de usuario) pueden ser las calles guardadas; ausente = no hay de nadie. */
export const CLAVE_MAPA_DE = "iris-campo-mapa-de";

// De una en una: un borrado que termina tarde no quita la marca de quien acaba de entrar.
// Un fallo (el almacén del teléfono puede lanzar) se queda en su tarea: ni traba las siguientes ni
// llega al cierre de sesión. Nadie usa un resultado: la marca que queda es la que hace reintentar.
let cola: Promise<void> = Promise.resolve();
function enCola(tarea: () => Promise<void>): Promise<void> {
    cola = cola.then(tarea).catch(() => undefined);
    return cola;
}

/** Borra las calles guardadas. Nunca lanza; si no se confirma, la marca queda y se reintenta después. */
export const vaciarCacheMapa = (): Promise<void> => enCola(vaciar);

async function vaciar(): Promise<void> {
    let reloj: ReturnType<typeof setTimeout> | undefined;
    try {
        // Al usarla, no al abrir la app: sin lo nativo, cargar la librería lanza.
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { OfflineManager } = require("@maplibre/maplibre-react-native") as { OfflineManager: typeof Offline };
        const borrado = await Promise.race([
            OfflineManager.clearAmbientCache().then(() => true),
            new Promise<false>((listo) => {
                reloj = setTimeout(() => listo(false), ESPERA_BORRAR_MAPA_MS);
            }),
        ]);
        if (borrado) {
            entorno().claves.borrar(CLAVE_MAPA_DE);
        }
    } catch {
        // Sin el mapa nativo no hay nada guardado.
    } finally {
        clearTimeout(reloj);
    }
}

/** La app pide entrar sin una sesión que valga: si quedaron calles de alguien, se borran. */
export const olvidarMapaSinSesion = (): Promise<void> =>
    enCola(async () => {
        if (entorno().claves.leer(CLAVE_MAPA_DE) !== null) {
            await vaciar();
        }
    });

/** Entra este técnico: las calles de otra persona no llegan a su sesión (red de seguridad). */
export const mapaDe = (usuarioId: number): Promise<void> =>
    enCola(async () => {
        const { claves } = entorno();
        const de = claves.leer(CLAVE_MAPA_DE);
        if (de !== null && de !== String(usuarioId)) {
            await vaciar();
        }
        // Si no se pudo borrar, la marca sigue siendo de la otra persona y se vuelve a intentar.
        if (claves.leer(CLAVE_MAPA_DE) === null) {
            claves.escribir(CLAVE_MAPA_DE, String(usuarioId));
        }
    });
