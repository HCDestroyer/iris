/// <reference lib="webworker" />
// Service worker de la app de campo (Serwist). Alcance: /campo (lo registra
// app/campo/registrar-sw.tsx). Cachea el shell para abrir sin señal; la API (/api/*) NUNCA pasa
// por aquí: los datos sin conexión los guarda @iris/sync en IndexedDB y la cola se envía sola.
// Lo único de otro sitio que guarda son las teselas del mapa ya vistas (nunca se precargan).
import type { PrecacheEntry, SerwistGlobalConfig, SerwistPlugin } from "serwist";
import { CacheFirst, ExpirationPlugin, NetworkFirst, Serwist, StaleWhileRevalidate } from "serwist";
import { CACHE_TESELAS, DIAS_TESELAS, duenoDelMapa, esTesela, MAX_TESELAS, quienPidio, quitarTesela } from "../lib/campo/teselas";

declare global {
    interface WorkerGlobalScope extends SerwistGlobalConfig {
        __SW_MANIFEST: (PrecacheEntry | string)[] | undefined;
    }
}

declare const self: ServiceWorkerGlobalScope;

const SHELL = "/campo";

/**
 * Una tesela solo se guarda para el técnico que la pidió: la petición dice de quién es
 * (`teselaDe`), y se compara con el dueño antes de guardar y otra vez después. Si salió, o entró otro
 * mientras la red tardaba (aunque el mapa del primero siga abierto en otra pestaña), no queda ni ella ni
 * su anotación.
 */
const esDeQuienLaPidio = async (url: string): Promise<boolean> => {
    const pidio = quienPidio(url);
    return pidio !== null && (await duenoDelMapa()) === pidio;
};
const soloDeQuienLaPidio: SerwistPlugin = {
    cacheWillUpdate: async ({ request, response }) => (response.status === 200 && (await esDeQuienLaPidio(request.url)) ? response : null),
    cacheDidUpdate: async ({ request }) => {
        if (!(await esDeQuienLaPidio(request.url))) await quitarTesela(request.url);
    },
};

const serwist = new Serwist({
    precacheEntries: self.__SW_MANIFEST,
    skipWaiting: true,
    clientsClaim: true,
    navigationPreload: true,
    runtimeCaching: [
        {
            // Páginas de /campo: red primero (3 s) y, sin señal, el shell precacheado.
            matcher: ({ request, url, sameOrigin }) => sameOrigin && request.mode === "navigate" && url.pathname.startsWith(SHELL),
            handler: new NetworkFirst({ cacheName: "campo-paginas", networkTimeoutSeconds: 3 }),
        },
        {
            // Estáticos con hash del build (ya precacheados; por si faltara alguno).
            matcher: ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith("/_next/static/"),
            handler: new CacheFirst({
                cacheName: "campo-estaticos",
                plugins: [new ExpirationPlugin({ maxEntries: 200, maxAgeSeconds: 30 * 24 * 60 * 60 })],
            }),
        },
        {
            // Manifest e ícono.
            matcher: ({ url, sameOrigin }) => sameOrigin && (url.pathname === "/campo/manifest.webmanifest" || url.pathname === "/icon.svg"),
            handler: new StaleWhileRevalidate({ cacheName: "campo-marca" }),
        },
        {
            // «Mi ruta de hoy»: teselas vistas, con tope de cantidad y de días. Primero la guardada:
            // funciona sin señal y no se vuelve a pedir a OpenStreetMap lo que ya se tiene.
            matcher: ({ request, url }) => request.method === "GET" && esTesela(url),
            handler: new CacheFirst({
                cacheName: CACHE_TESELAS,
                plugins: [
                    soloDeQuienLaPidio,
                    new ExpirationPlugin({ maxEntries: MAX_TESELAS, maxAgeSeconds: DIAS_TESELAS * 24 * 60 * 60, purgeOnQuotaError: true }),
                    // Otra vez, ya con la anotación de `ExpirationPlugin` escrita.
                    soloDeQuienLaPidio,
                ],
            }),
        },
    ],
    fallbacks: {
        entries: [{ url: SHELL, matcher: ({ request }) => request.destination === "document" }],
    },
});

serwist.addEventListeners();
