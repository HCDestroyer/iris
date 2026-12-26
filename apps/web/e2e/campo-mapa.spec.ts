import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import type { OrdenCampo, RutaCampo } from "@iris/sync";
import { conSesionTecnico, simularApiCampo, type ApiCampo, type OpcionesCampo } from "./api-campo";
import { pestanaCampo } from "./ayudas-campo";
import { ordenesDelDia, TECNICO, TECNICO_B } from "./datos-campo";
import { TESELA } from "./teselas";

/*
 * «Mi ruta de hoy» en el mapa de la app de campo (teléfono, 390 px, claro y oscuro), con la API y las
 * teselas de OpenStreetMap simuladas (en el contexto: también las que pide el service worker).
 * Con IRIS_CAPTURAS_MAPA=<carpeta> deja las capturas; con IRIS_TESELAS=<carpeta> (archivos
 * `z-x-y.png`) se ven con un mapa de verdad, también sin salir a la red.
 */

const carpeta = process.env.IRIS_CAPTURAS_MAPA;
const carpetaTeselas = process.env.IRIS_TESELAS;
const DIA_GT = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Guatemala" }).format(new Date());
const a = (hora: string) => new Date(`${DIA_GT}T${hora}:00-06:00`).toISOString();

const LUGARES = [
    { id: 101, nombre: "Hotel Arboleda", tipo: "mantenimiento", direccion: "20 Calle 8-60, zona 10", lat: 14.5925, lon: -90.5215, llega: "08:09", ventana: null, seg: 660, m: 4400 },
    { id: 102, nombre: "Óscar Pineda", tipo: "retiro", direccion: "12 Calle 1-25, zona 10", lat: 14.597, lon: -90.5105, llega: "09:02", ventana: null, seg: 420, m: 2700 },
    { id: 103, nombre: "Lucía Barrios", tipo: "cambio_equipo", direccion: "Avenida Reforma 9-55, zona 10", lat: 14.6115, lon: -90.515, llega: "09:51", ventana: ["10:00", "12:00"], seg: 240, m: 2600 },
    { id: 104, nombre: "Marta Cifuentes", tipo: "visita", direccion: "6a Avenida 11-20, zona 1", lat: 14.6268, lon: -90.5035, llega: "10:44", ventana: null, seg: 600, m: 3600 },
    { id: 105, nombre: "Familia Reyes", tipo: "instalacion", direccion: "3a Avenida 4-18, zona 2", lat: 14.638, lon: -90.5262, llega: "11:38", ventana: null, seg: 900, m: 5500 },
    { id: 106, nombre: "Colegio San Marcos", tipo: "visita", direccion: "7a Calle 30-12, zona 7", lat: 14.633, lon: -90.543, llega: "12:26", ventana: ["12:00", "14:00"], seg: 540, m: 2900 },
    { id: 107, nombre: "Tienda La Esquina", tipo: "instalacion", direccion: "Calzada Roosevelt 22-41, zona 11", lat: 14.6202, lon: -90.5495, llega: "13:40", ventana: null, seg: 480, m: 3300 },
] as const;
const SALIDA: [number, number] = [-90.5365, 14.6085];

function ordenes(cambios: Record<number, Partial<OrdenCampo>> = {}): OrdenCampo[] {
    const base = ordenesDelDia()[1] as OrdenCampo;
    return LUGARES.map((l) => ({
        ...base,
        id: l.id,
        numero: `OT-000${l.id}`,
        tipo: l.tipo,
        direccion: l.direccion,
        lat: l.lat,
        lon: l.lon,
        contacto: { nombre: l.nombre, telefono: "5555-9876" },
        programadaInicio: a(l.llega),
        programadaFin: null,
        cita: { tecnicoId: base.tecnicoId ?? 0, inicio: a(l.llega), fin: null, ventanaInicio: l.ventana ? a(l.ventana[0]) : null, ventanaFin: l.ventana ? a(l.ventana[1]) : null },
        ...cambios[l.id],
    })) as OrdenCampo[];
}

function rutaPublicada(cambios: Partial<RutaCampo> = {}): RutaCampo {
    // Cuadras entre paradas: un vértice en cada esquina.
    const puntos: [number, number][] = [SALIDA, ...LUGARES.map((l): [number, number] => [l.lon, l.lat])];
    const trazo = puntos.flatMap((p, i): [number, number][] => {
        const antes = puntos[i - 1];
        return antes ? [[(antes[0] + p[0]) / 2, antes[1]], [(antes[0] + p[0]) / 2, p[1]], p] : [p];
    });
    return {
        id: 9,
        version: 1,
        fecha: DIA_GT,
        ordenIds: LUGARES.map((l) => l.id),
        totalParadas: LUGARES.length,
        paradas: LUGARES.map((l, i) => ({ ordenId: l.id, posicion: i + 1, llegadaEstimada: a(l.llega), salidaEstimada: a(l.llega), fueraDeVentana: false, viajeSeg: l.seg, distanciaM: l.m })),
        distanciaM: 25_000,
        terminaEn: a("14:25"),
        salidaLat: SALIDA[1],
        salidaLon: SALIDA[0],
        publicadaEn: a("06:30"),
        trazo,
        ...cambios,
    };
}

/** Las dos primeras ya hechas, con el teléfono abierto (el paquete siguiente ya no las trae). */
function terminar(api: ApiCampo, ids: readonly number[]) {
    for (const id of ids) {
        const orden = { ...(api.ordenes.get(id) as OrdenCampo), estado: "cerrada" as const, finalizadaEn: new Date().toISOString() };
        api.ordenes.set(id, orden);
        api.cambiar({ tipo: "actualizada", ordenId: id, orden } as Parameters<ApiCampo["cambiar"]>[0]);
    }
}

function tesela(url: string): Buffer {
    const [z, x, y] = new URL(url).pathname.split("/").slice(1);
    const archivo = carpetaTeselas ? path.join(carpetaTeselas, `${z}-${x}-${y}`) : null;
    return archivo && existsSync(archivo) ? readFileSync(archivo) : TESELA;
}

async function simularTeselas(context: BrowserContext) {
    const teselas: { pedidas: number; caidas: boolean; enEspera: Promise<void> | null } = { pedidas: 0, caidas: false, enEspera: null };
    await context.route("https://tile.openstreetmap.org/**", async (route) => {
        teselas.pedidas += 1;
        await teselas.enEspera;
        if (teselas.caidas) return route.abort("internetdisconnected");
        return route.fulfill({ status: 200, contentType: "image/png", headers: { "Access-Control-Allow-Origin": "*" }, body: tesela(route.request().url()) });
    });
    return teselas;
}

const mapa = (page: Page) => page.getByTestId("mapa-ruta");
const tarjeta = (page: Page) => page.locator('[data-slot="tarjeta-parada"]');
const marcador = (page: Page, n: number) => page.locator(`[data-marcador-parada="${n}"]`);
const avisos = (page: Page) => page.locator("[data-aviso]");
const claves = (page: Page) => avisos(page).evaluateAll((els) => els.map((e) => e.getAttribute("data-aviso")));

async function abrirMapa(page: Page, opciones: OpcionesCampo): Promise<ApiCampo> {
    const api = await simularApiCampo(page, opciones);
    await page.goto("/campo");
    await page.getByRole("link", { name: /Ruta de hoy.*Ver en el mapa/ }).click();
    await expect(page).toHaveURL(/\/campo\?vista=mapa$/);
    await expect(page.getByRole("heading", { level: 1, name: "Mi ruta de hoy" })).toBeVisible();
    return api;
}

/** Colores de `iris-tokens.css` en el modo del proyecto: lo que falta, lo hecho y el fondo sin teselas. */
const colores = () =>
    test.info().project.name.endsWith("oscuro")
        ? { porHacer: [129, 140, 248], hecho: [203, 213, 225], fondo: [26, 34, 54] }
        : { porHacer: [79, 70, 229], hecho: [51, 65, 85], fondo: [241, 245, 249] };

/**
 * Cuántos píxeles de ese color hay en lo que se ve del mapa (entre los avisos y la hoja, sin los
 * marcadores): comprueba lo dibujado de verdad, no los datos con que se dibujó.
 */
async function pixeles(page: Page, color: number[]): Promise<number> {
    const estilo = await page.addStyleTag({ content: ".maplibregl-marker, [data-slot='centrar-mapa'], .maplibregl-control-container { visibility: hidden !important; }" });
    const arriba = await page.locator('[data-slot="avisos-mapa"]').boundingBox();
    const hoja = await page.locator('[data-slot="hoja-mapa"]').boundingBox();
    const y = Math.ceil((arriba?.y ?? 0) + (arriba?.height ?? 0) + 30);
    const png = await page.screenshot({ clip: { x: 0, y, width: page.viewportSize()?.width ?? 390, height: Math.floor((hoja?.y ?? 0) - y - 20) } });
    await estilo.evaluate((e) => (e as Element).remove());
    return page.evaluate(
        async ([base64, c]) => {
            // Sin `fetch(data:…)`: la CSP de la página (connect-src) no deja pedir un data: URL.
            const mapaBits = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (x) => x.charCodeAt(0))], { type: "image/png" }));
            const lienzo = new OffscreenCanvas(mapaBits.width, mapaBits.height);
            const ctx = lienzo.getContext("2d");
            ctx?.drawImage(mapaBits, 0, 0);
            const d = ctx?.getImageData(0, 0, mapaBits.width, mapaBits.height).data ?? new Uint8ClampedArray();
            let n = 0;
            for (let i = 0; i < d.length; i += 4) if ([0, 1, 2].every((k) => Math.abs((d[i + k] ?? 0) - (c[k] ?? 0)) <= 4)) n += 1;
            return n;
        },
        [png.toString("base64"), color] as const,
    );
}

/** Service worker al mando de la página: lo de antes de quitar la señal. */
async function conServiceWorker(page: Page) {
    await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration("/campo"))?.active?.state === "activated", undefined, { timeout: 60_000 });
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
}

/** Lo que queda del mapa en el teléfono: teselas y la lista de direcciones y fechas de Serwist. */
const guardado = (page: Page) =>
    page.evaluate(async () => {
        const teselas = (await caches.has("campo-mapa")) ? (await (await caches.open("campo-mapa")).keys()).length : 0;
        const anotadas = await new Promise<number>((resolver) => {
            const abrir = indexedDB.open("serwist-expiration");
            abrir.onupgradeneeded = () => abrir.transaction?.abort();
            abrir.onerror = () => resolver(0);
            abrir.onsuccess = () => {
                const cuenta = abrir.result.transaction("cache-entries").objectStore("cache-entries").index("cacheName").count("campo-mapa");
                cuenta.onsuccess = () => {
                    abrir.result.close();
                    resolver(cuenta.result);
                };
            };
        });
        return { teselas, anotadas };
    });

/** Mapa abierto con el service worker al mando y teselas ya guardadas (con su anotación). */
async function conTeselasGuardadas(page: Page, context: BrowserContext, ordenesDia = ordenes()) {
    const teselas = await simularTeselas(context);
    const api = await simularApiCampo(page, { ordenes: ordenesDia, ruta: rutaPublicada() });
    await page.goto("/campo?vista=mapa");
    await conServiceWorker(page);
    await page.reload();
    await expect(mapa(page)).toHaveAttribute("data-listo", "si");
    await expect.poll(async () => (await guardado(page)).teselas).toBeGreaterThan(3);
    await expect.poll(async () => (await guardado(page)).anotadas).toBeGreaterThan(3);
    return { teselas, api };
}

/** Un dedo de verdad (CDP): el navegador decide si el gesto es suyo, cosa que el ratón no prueba. */
async function deslizarDedo(page: Page, desde: Locator, delta: number) {
    const c = await desde.boundingBox();
    if (!c) throw new Error("sin elemento para deslizar");
    const x = Math.round(c.x + c.width / 2);
    const y = Math.round(c.y + c.height / 2);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    for (let i = 1; i <= 8; i += 1) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + (delta * i) / 8 }] });
        await page.waitForTimeout(16);
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await cdp.detach();
}

/** ¿El centro del marcador se ve y se puede tocar? (nada encima) */
const destapado = (m: Locator) =>
    m.evaluate((el) => {
        const c = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(c.x + c.width / 2, c.y + c.height / 2));
    });

async function captura(page: Page, nombre: string) {
    if (!carpeta) return;
    await page.waitForTimeout(900); // teselas y animación de MapLibre
    await page.screenshot({ path: path.join(carpeta, `${nombre}-390-${test.info().project.name.endsWith("oscuro") ? "oscuro" : "claro"}.png`) });
}

test.beforeEach(async ({ context, baseURL }, info) => {
    test.skip(!info.project.name.startsWith("telefono"), "La app de campo es para el teléfono (390 px).");
    await conSesionTecnico(context, baseURL ?? "");
});

test("con ruta: paradas numeradas, recorrido, la siguiente con su manejo y la lista", async ({ page, context }) => {
    test.setTimeout(120_000);
    await simularTeselas(context);
    const api = await abrirMapa(page, { ordenes: ordenes(), ruta: rutaPublicada() });
    await expect(mapa(page)).toHaveAttribute("data-listo", "si");
    await expect(mapa(page)).toHaveAttribute("data-lineas", "por-hacer");
    await expect(page.locator("[data-marcador-parada]")).toHaveText(["1", "2", "3", "4", "5", "6", "7"]);
    // De verdad a la vista: entre el encabezado y la hoja, sin nada encima.
    const hoja = await page.locator('[data-slot="hoja-mapa"]').boundingBox();
    const cabecera = await page.locator('[data-slot="mapa-campo"] header').boundingBox();
    for (const m of await page.locator("[data-marcador-parada], [data-marcador='salida']").all()) {
        await expect(m).toBeInViewport({ ratio: 1 });
        const c = await m.boundingBox();
        expect(c && hoja && c.y + c.height / 2 < hoja.y).toBe(true);
        expect(c && cabecera && c.y + c.height / 2 > cabecera.y + cabecera.height).toBe(true);
    }
    expect((await page.locator(".maplibregl-canvas").boundingBox())?.height).toBeGreaterThan(700);
    await expect(page.getByText("termina 14:25")).toBeVisible();
    // Pantalla completa: sin encabezado ni isla; los créditos del mapa a la vista.
    await expect(page.locator('[data-slot="isla-menu"], [data-slot="encabezado-campo"]')).toHaveCount(0);
    const creditos = page.getByRole("link", { name: "Colaboradores de OpenStreetMap" });
    await expect(creditos).toHaveAttribute("href", "https://www.openstreetmap.org/copyright");
    // Lo que falta está dibujado y, sin nada hecho, no hay línea de lo hecho.
    await expect.poll(() => pixeles(page, colores().porHacer)).toBeGreaterThan(1500);
    expect(await pixeles(page, colores().hecho)).toBeLessThan(50);
    await expect(page.getByRole("button", { name: "Manual de esta pantalla" })).toHaveAttribute("data-href", "/campo/manual/mapa");

    // Cierra dos: pasan a «hechas» y el recorrido se parte.
    terminar(api, [101, 102]);
    await page.evaluate(() => ["offline", "online"].forEach((e) => window.dispatchEvent(new Event(e))));
    await expect(page.locator('[data-slot="resumen-ruta"]')).toHaveText("2 de 7 hechas · faltan 17,9 km", { timeout: 75_000 });
    await expect(mapa(page)).toHaveAttribute("data-lineas", "hecho por-hacer");
    await expect.poll(() => pixeles(page, colores().hecho)).toBeGreaterThan(200);
    await expect(marcador(page, 1)).toHaveAccessibleName("Hecha · parada 1 · Hotel Arboleda");
    await expect(marcador(page, 3)).toHaveAttribute("data-estado", "siguiente");
    await expect(tarjeta(page)).toContainText("Siguiente · parada 3");
    await expect(tarjeta(page)).toContainText("Cita 10:00–12:00");
    await expect(tarjeta(page)).toContainText("Cambio de equipo · Avenida Reforma 9-55");
    await expect(tarjeta(page).locator('[data-slot="manejo"]')).toContainText("2,6 km · llegada estimada 09:51");
    await expect(page.locator('[data-slot="acciones-parada"]').getByRole("link", { name: "Cómo llegar con Google Maps" })).toHaveAttribute("href", /destination=14\.6115,-90\.515/);
    await captura(page, "mapa-con-senal");

    // Los créditos siguen a la vista después de mover el mapa (sin deslizar la hoja).
    await page.mouse.move(120, 420);
    await page.mouse.down();
    await page.mouse.move(150, 440, { steps: 4 });
    await page.mouse.up();
    await expect(creditos).toBeInViewport({ ratio: 1 });
    expect(await destapado(creditos)).toBe(true);

    // Tocar una parada la muestra en la tarjeta; sin desbordes y con zonas táctiles de 44 px.
    await marcador(page, 5).click();
    await expect(tarjeta(page)).toContainText("Familia Reyes");
    await expect(marcador(page, 5)).toHaveAttribute("aria-pressed", "true");
    const caja = await marcador(page, 5).boundingBox();
    expect(Math.min(caja?.width ?? 0, caja?.height ?? 0)).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight)).toBe(true);

    // «Ver orden» abre la orden y «Atrás» vuelve al mapa.
    await page.locator('[data-slot="acciones-parada"]').getByRole("link", { name: "Ver orden" }).click();
    await expect(page).toHaveURL(/orden=105/);
    await page.goBack();
    await expect(tarjeta(page)).toContainText("Familia Reyes");
    await expect(marcador(page, 5)).toHaveAttribute("aria-pressed", "true");
    // Abierto de nuevo desde «Hoy», vuelve a mostrar la siguiente.
    await page.getByRole("button", { name: "Volver a Hoy" }).click();
    await page.getByRole("link", { name: /Ruta de hoy.*Ver en el mapa/ }).click();
    await expect(tarjeta(page)).toContainText("Lucía Barrios");
});

test("la lista: con teclado, con «Atrás» y deslizando la hoja", async ({ page, context }) => {
    await simularTeselas(context);
    await abrirMapa(page, { ordenes: ordenes(), ruta: rutaPublicada() });
    const lista = page.getByRole("list", { name: "Paradas en orden" });
    const ver = page.getByRole("button", { name: "Ver las 7 paradas" });
    await ver.focus();
    await page.keyboard.press("Enter");
    await expect(lista.getByRole("listitem")).toHaveCount(7);
    await expect(page.getByRole("heading", { name: "7 paradas · 25,0 km" })).toBeFocused();
    await captura(page, "mapa-lista");
    await page.keyboard.press("Escape");
    await expect(lista).toHaveCount(0);
    // Elegir en la lista la baja y muestra esa parada.
    await ver.click();
    await lista.getByRole("button", { name: /^Parada 6, Colegio San Marcos/ }).click();
    await expect(tarjeta(page)).toContainText("Colegio San Marcos");
    await expect(page.getByRole("heading", { name: "Colegio San Marcos" })).toBeFocused();
    // «Atrás» del teléfono baja la lista, no sale del mapa.
    await ver.click();
    await page.goBack();
    await expect(lista).toHaveCount(0);
    await expect(page).toHaveURL(/vista=mapa/);
    // Con el dedo: sube desde el texto, los botones o el asa, sin abrir nada; baja desde el asa.
    const hoja = page.locator('[data-slot="hoja-mapa"]');
    const asa = hoja.locator("> div[aria-hidden]");
    await deslizarDedo(page, page.getByRole("heading", { name: "Colegio San Marcos" }), 60); // hacia abajo, nada
    await expect(lista).toHaveCount(0);
    for (const desde of [page.getByRole("heading", { name: "Colegio San Marcos" }), page.getByRole("link", { name: "Cómo llegar con Google Maps" }), ver, asa]) {
        await deslizarDedo(page, desde, -160);
        await expect(lista).toBeVisible();
        await deslizarDedo(page, asa, 160);
        await expect(lista).toHaveCount(0);
    }
    expect(page.context().pages()).toHaveLength(1);
    await expect(page).toHaveURL(/vista=mapa/);
});

test("todo hecho: solo queda el recorrido hecho y la tarjeta lo dice", async ({ page, context }) => {
    test.setTimeout(120_000);
    await simularTeselas(context);
    const api = await abrirMapa(page, { ordenes: ordenes(), ruta: rutaPublicada() });
    await expect(mapa(page)).toHaveAttribute("data-lineas", "por-hacer");
    terminar(api, LUGARES.map((l) => l.id));
    await page.evaluate(() => ["offline", "online"].forEach((e) => window.dispatchEvent(new Event(e))));
    await expect(page.locator('[data-slot="ruta-terminada"]')).toBeVisible({ timeout: 75_000 });
    await expect(page.locator('[data-slot="resumen-ruta"]')).toHaveText("7 paradas hechas");
    await expect(mapa(page)).toHaveAttribute("data-lineas", "hecho");
    await expect.poll(() => pixeles(page, colores().hecho)).toBeGreaterThan(500);
    expect(await pixeles(page, colores().porHacer)).toBeLessThan(50);
    await expect(page.locator('[data-marcador-parada][data-estado="hecha"]')).toHaveCount(7);
    await expect(page.locator('[data-slot="acciones-parada"]')).toHaveCount(0);
});

test("hizo las primeras y las demás se movieron a otro día: no queda nada como por recorrer", async ({ page, context }) => {
    test.setTimeout(120_000);
    await simularTeselas(context);
    const suyas = [101, 102];
    const ruta = rutaPublicada({ ordenIds: suyas, paradas: (rutaPublicada().paradas ?? []).slice(0, 2) });
    const api = await abrirMapa(page, { ordenes: ordenes().slice(0, 2), ruta });
    await expect(page.locator('[data-slot="tarjeta-parada"]')).toContainText("Hotel Arboleda");
    terminar(api, suyas);
    await page.evaluate(() => ["offline", "online"].forEach((e) => window.dispatchEvent(new Event(e))));
    await expect(page.locator('[data-slot="ruta-terminada"]')).toBeVisible({ timeout: 75_000 });
    await expect(page.locator('[data-slot="resumen-ruta"]')).toHaveText("2 paradas hechas");
    await expect(mapa(page)).toHaveAttribute("data-lineas", "hecho");
    await expect.poll(() => pixeles(page, colores().hecho)).toBeGreaterThan(200);
    expect(await pixeles(page, colores().porHacer)).toBeLessThan(50);
    // Los 25 km eran de la ruta de siete paradas.
    await page.getByRole("button", { name: "Ver las 2 paradas" }).click();
    await expect(page.getByRole("heading", { name: "2 paradas", exact: true })).toBeVisible();
});

test("«Cómo llegar» en «Hoy» y en la orden abre el mapa de Iris con esa parada; de ahí, a Google Maps", async ({ page, context }) => {
    await simularTeselas(context);
    // La orden trae solo la latitud: vale la ubicación del cliente completa, no la mezcla de las dos.
    const cliente = { ...(ordenesDelDia()[0]?.cliente as NonNullable<OrdenCampo["cliente"]>), lat: 14.6268, lon: -90.5035 };
    await simularApiCampo(page, { ordenes: ordenes({ 101: { lat: 14.5925, lon: null, cliente } }), ruta: rutaPublicada() });
    const google = page.locator('[data-slot="acciones-parada"]').getByRole("link", { name: "Cómo llegar con Google Maps" });
    await page.goto("/campo");
    await page.locator('[data-slot="acciones-siguiente"]').getByRole("link", { name: "Cómo llegar" }).click();
    await expect(page).toHaveURL(/\/campo\?vista=mapa&parada=101$/);
    await expect(marcador(page, 1)).toBeVisible();
    await expect(google).toHaveAttribute("href", /destination=14\.6268,-90\.5035$/);
    await page.getByRole("button", { name: "Volver", exact: true }).click();
    await expect(page.locator('[data-slot="siguiente-orden"]')).toBeVisible();
    // Desde una orden que no es la siguiente: esa parada en la tarjeta, y «Volver» regresa a la orden.
    await page.goto("/campo?orden=106");
    await page.locator('[data-slot="cliente-orden"]').getByRole("link", { name: "Cómo llegar" }).click();
    await expect(tarjeta(page)).toContainText("Colegio San Marcos");
    const colegio = LUGARES.find((l) => l.id === 106);
    await expect(google).toHaveAttribute("href", `https://www.google.com/maps/dir/?api=1&destination=${colegio?.lat},${colegio?.lon}`);
    // También después de recargar en el mapa.
    await page.reload();
    await expect(tarjeta(page)).toContainText("Colegio San Marcos");
    await page.getByRole("button", { name: "Volver", exact: true }).click();
    await expect(page).toHaveURL(/\/campo\?orden=106$/);
    expect(context.pages()).toHaveLength(1);
});

test("«Volver» desde un enlace al mapa va a Hoy: ni se traba ni sale de Iris; una parada que no está se avisa", async ({ page, context }) => {
    await simularTeselas(context);
    await simularApiCampo(page, { ordenes: ordenes(), ruta: rutaPublicada() });
    // Enlace abierto tal cual, con otra página antes en la misma pestaña.
    await page.goto("/campo/manual/mapa");
    await page.goto("/campo?vista=mapa&parada=106");
    await expect(tarjeta(page)).toContainText("Colegio San Marcos");
    // La orden y «Atrás» dejan una entrada por delante: no cuenta como pantalla de detrás.
    await page.locator('[data-slot="acciones-parada"]').getByRole("link", { name: "Ver orden" }).click();
    await expect(page).toHaveURL(/orden=106$/);
    await page.goBack();
    await expect(tarjeta(page)).toContainText("Colegio San Marcos");
    await page.getByRole("button", { name: "Volver", exact: true }).click();
    await expect(page).toHaveURL(/\/campo$/);
    await expect(page.locator('[data-slot="siguiente-orden"]')).toBeVisible();

    await page.goto("/campo?vista=mapa&parada=999");
    await expect(page.locator('[data-aviso="no_esta"]')).toHaveText("Esa orden ya no está en tu ruta");
});

test("«Cómo llegar» de una orden sin ubicación va directo a Google Maps con la dirección", async ({ page, context }) => {
    await simularTeselas(context);
    await simularApiCampo(page, { ordenes: ordenes({ 101: { lat: null, lon: null } }).slice(0, 1) });
    await page.goto("/campo");
    await expect(page.locator('[data-slot="acciones-siguiente"]').getByRole("link", { name: "Cómo llegar" })).toHaveAttribute("href", /google\.com\/maps\/dir\/\?api=1&destination=20%20Calle/);
});

test("letra grande en un teléfono chico: los avisos y la hoja no tapan la parada ni cortan la tarjeta", async ({ page, context }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 360, height: 640 });
    const teselas = await simularTeselas(context);
    teselas.caidas = true;
    for (const letra of ["130%", "160%"]) {
        await page.unrouteAll({ behavior: "ignoreErrors" });
        await abrirMapa(page, { ordenes: ordenes({ 106: { lat: null, lon: null } }), ruta: rutaPublicada({ desactualizada: true, degradada: true }) });
        await page.addStyleTag({ content: `html { font-size: ${letra} !important; }` });
        await expect(avisos(page)).toHaveCount(4); // cambió, línea recta, sin ubicación y faltan teselas
        await page.getByRole("button", { name: "Ver toda la ruta" }).click();
        await expect.poll(() => destapado(marcador(page, 1)), { message: `parada 1 a la vista con ${letra}` }).toBe(true);
        // La que se elige también queda a la vista.
        await page.getByRole("button", { name: "Ver las 7 paradas" }).click();
        await page.getByRole("button", { name: /^Parada 4, Marta Cifuentes/ }).click();
        await expect.poll(() => destapado(marcador(page, 4)), { message: `parada 4 a la vista con ${letra}` }).toBe(true);
        const medidas = await page.evaluate(() => {
            const caja = (q: string) => document.querySelector(q)?.getBoundingClientRect();
            const hoja = document.querySelector('[data-slot="hoja-mapa"]');
            const recortados = [...document.querySelectorAll('[data-slot="hoja-mapa"] a, [data-slot="hoja-mapa"] button, [data-slot="tarjeta-parada"]')].filter((e) => e.scrollWidth > e.clientWidth + 1 || e.getBoundingClientRect().right > innerWidth || e.getBoundingClientRect().left < 0);
            return { avisos: caja('[data-slot="avisos-mapa"]')?.bottom ?? 0, hoja: hoja?.getBoundingClientRect().top ?? 0, pie: caja('[data-slot="ver-paradas"]')?.bottom ?? 9999, texto: caja("[data-desborda]")?.height ?? 0, recortados: recortados.map((e) => e.textContent), ancho: document.documentElement.scrollWidth };
        });
        expect(medidas.hoja - medidas.avisos).toBeGreaterThanOrEqual(56);
        expect(medidas.texto).toBeGreaterThanOrEqual(60); // el nombre se lee; lo demás se desplaza
        expect(medidas.pie).toBeLessThanOrEqual(640);
        expect(medidas.recortados).toEqual([]);
        expect(medidas.ancho).toBeLessThanOrEqual(360);
        // Lo que no cabe se desplaza con el dedo, sin subir la lista; el asa la sube.
        const texto = page.locator("[data-desborda='true']");
        if ((await texto.count()) > 0) {
            await deslizarDedo(page, texto, -50);
            await expect.poll(() => texto.evaluate((e) => e.scrollTop)).toBeGreaterThan(0);
            await expect(page.getByRole("list", { name: "Paradas en orden" })).toHaveCount(0);
        }
        await captura(page, `mapa-letra-${parseInt(letra)}`);
    }
});

test("sin ruta publicada: por hora de cita y sin trazo; la que no tiene ubicación, solo en la lista", async ({ page, context }) => {
    await simularTeselas(context);
    await abrirMapa(page, { ordenes: ordenes({ 104: { lat: null, lon: null } }) });
    await expect(mapa(page)).toHaveAttribute("data-listo", "si");
    await expect(mapa(page)).toHaveAttribute("data-lineas", "");
    expect(await pixeles(page, colores().porHacer)).toBeLessThan(50);
    expect(await claves(page)).toEqual(["sin_ruta", "sin_ubicacion"]);
    await expect(page.locator("[data-marcador-parada]")).toHaveCount(6);
    await expect(page.locator('[data-slot="resumen-ruta"]')).toHaveText("0 de 7 hechas");
    await expect(tarjeta(page).locator('[data-slot="manejo"]')).toHaveCount(0);
    await captura(page, "mapa-sin-ruta");
    await page.getByRole("button", { name: "Ver las 7 paradas" }).click();
    await expect(page.getByRole("heading", { name: "7 paradas por hora de cita" })).toBeVisible();
    await page.getByRole("button", { name: /^Parada 4, Marta Cifuentes.*sin ubicación en el mapa$/ }).click();
    await expect(tarjeta(page)).toContainText("Sin ubicación en el mapa: guíate por la dirección");
});

test("ruta desactualizada y en línea recta: se dice", async ({ page, context }) => {
    await simularTeselas(context);
    await abrirMapa(page, { ordenes: ordenes(), ruta: rutaPublicada({ desactualizada: true, degradada: true }) });
    await expect(avisos(page)).toHaveText(["Tu ruta cambió · despacho publicará otra", "Recorrido en línea recta · tiempos aproximados"]);
    await expect(page.locator('[data-slot="resumen-ruta"]')).toHaveText(/^0 de 7 hechas · /);
});

test("una parada pasó a otro técnico: las paradas siguen, sin recorrido, y se dice", async ({ page, context }) => {
    await simularTeselas(context);
    await abrirMapa(page, { ordenes: ordenes().slice(1), ruta: rutaPublicada({ desactualizada: true, trazo: null, trazoRetirado: true, ordenIds: LUGARES.slice(1).map((l) => l.id), paradas: (rutaPublicada().paradas ?? []).slice(1) }) });
    await expect(mapa(page)).toHaveAttribute("data-listo", "si");
    await expect(mapa(page)).toHaveAttribute("data-lineas", "");
    await expect(page.locator("[data-marcador-parada]")).toHaveCount(6);
    await expect(avisos(page)).toHaveText(["Tu ruta cambió · despacho publicará otra", "Sin recorrido · una parada pasó a otro técnico"]);
    // Los tramos pasaban por la parada que ya no es suya: ni km, ni minutos, ni «termina».
    await expect(page.locator('[data-slot="resumen-ruta"]')).toHaveText("0 de 6 hechas");
    await expect(page.locator('[data-slot="mapa-campo"]')).not.toContainText(/termina|\d km|\d min/);
    await page.getByRole("button", { name: "Ver las 6 paradas" }).click();
    await expect(page.getByRole("list", { name: "Paradas en orden" }).getByRole("listitem")).toHaveCount(6);
    await expect(page.locator('[data-slot="mapa-campo"]')).not.toContainText(/termina|\d km/);
    await page.keyboard.press("Escape");
    // La segunda sigue siendo la 2 en el mapa, en la tarjeta y en «Hoy».
    await expect(page.locator("[data-marcador-parada]").first()).toHaveAccessibleName("Siguiente · parada 2 · Óscar Pineda");
    await page.getByRole("button", { name: "Volver a Hoy" }).click();
    await expect(page.getByRole("region", { name: "Siguiente orden" }).getByLabel("Parada 2")).toHaveText("2");
    await expect(page.getByRole("list", { name: "Después" }).getByLabel(/^Parada /)).toHaveText(["3", "4", "5", "6", "7"]);
});

test("sin señal: abre de cero con la ruta, el mapa y las teselas ya vistas; sin teselas, sobre fondo liso", async ({ page, context }) => {
    test.setTimeout(120_000);
    const { teselas, api } = await conTeselasGuardadas(page, context, ordenes().slice(2));
    // Solo las que se vieron, nada de zonas enteras.
    await page.waitForLoadState("networkidle");
    expect((await guardado(page)).teselas).toBeLessThan(60);

    // Sin señal y desde cero.
    api.sinRed = true;
    teselas.caidas = true;
    await context.setOffline(true);
    await page.reload();
    await expect(mapa(page)).toHaveAttribute("data-listo", "si");
    await expect(mapa(page)).toHaveAttribute("data-lineas", "hecho por-hacer");
    await expect(page.locator("[data-marcador-parada]")).toHaveCount(5);
    await expect(marcador(page, 3)).toHaveAttribute("data-estado", "siguiente");
    await expect(marcador(page, 3)).toBeInViewport({ ratio: 1 });
    await expect(page.locator('[data-aviso="sin_senal"]')).toHaveText(/^Sin señal · ruta guardada a las \d{2}:\d{2}$/);
    // Lo visto sale del teléfono: no queda fondo liso a la vista y el recorrido está dibujado.
    await expect.poll(() => pixeles(page, colores().porHacer)).toBeGreaterThan(1500);
    await expect.poll(() => pixeles(page, colores().fondo)).toBeLessThan(10_000);
    await expect(page.locator('[data-aviso="teselas"]')).toHaveCount(0);
    await captura(page, "mapa-sin-senal");

    // Sin ninguna tesela: fondo liso, y las paradas y el recorrido siguen ahí.
    await page.evaluate(() => caches.delete("campo-mapa"));
    await page.reload();
    await expect(mapa(page)).toHaveAttribute("data-listo", "si");
    await expect(page.locator('[data-aviso="teselas"]')).toBeVisible();
    await expect(page.locator("[data-marcador-parada]")).toHaveCount(5);
    await expect.poll(() => pixeles(page, colores().fondo)).toBeGreaterThan(50_000);
    expect(await pixeles(page, colores().porHacer)).toBeGreaterThan(1500);
    expect(await pixeles(page, colores().hecho)).toBeGreaterThan(200);
    await captura(page, "mapa-sin-senal-sin-teselas");

    // Vuelve la señal: se piden las que faltaban.
    api.sinRed = false;
    teselas.caidas = false;
    await context.setOffline(false);
    await expect(page.locator('[data-aviso="sin_senal"], [data-aviso="teselas"]')).toHaveCount(0, { timeout: 20_000 });
    await expect.poll(async () => (await guardado(page)).teselas).toBeGreaterThan(3);
    await expect.poll(() => pixeles(page, colores().fondo)).toBeLessThan(10_000);
});

test("en frío: con solo «Hoy» abierta antes, el mapa abre sin señal", async ({ page, context }) => {
    test.setTimeout(120_000);
    const teselas = await simularTeselas(context);
    const api = await simularApiCampo(page, { ordenes: ordenes(), ruta: rutaPublicada() });
    await page.goto("/campo");
    await expect(page.getByRole("link", { name: /Ruta de hoy.*Ver en el mapa/ })).toBeVisible();
    await conServiceWorker(page);
    expect(teselas.pedidas).toBe(0); // nada se precarga
    // Nunca se pidió el código del mapa: solo está en lo precacheado.
    api.sinRed = true;
    teselas.caidas = true;
    await context.setOffline(true);
    await page.getByRole("link", { name: /Ruta de hoy.*Ver en el mapa/ }).click();
    await expect(mapa(page)).toHaveAttribute("data-listo", "si");
    await expect(page.locator("[data-marcador-parada]")).toHaveCount(7);
    await expect.poll(() => pixeles(page, colores().porHacer)).toBeGreaterThan(1500);
    await expect(page.locator('[data-aviso="teselas"]')).toBeVisible();
});

test("una tesela que faltó y se recupera sola: el aviso se quita sin tocar nada", async ({ page, context }) => {
    test.setTimeout(60_000);
    const teselas = await simularTeselas(context);
    teselas.caidas = true;
    await abrirMapa(page, { ordenes: ordenes(), ruta: rutaPublicada() });
    await expect(page.locator('[data-aviso="teselas"]')).toBeVisible();
    teselas.caidas = false;
    await expect(page.locator('[data-aviso="teselas"]')).toHaveCount(0, { timeout: 30_000 });
    await expect.poll(() => pixeles(page, colores().fondo)).toBeLessThan(10_000);
});

const NADA = { teselas: 0, anotadas: 0 };

test("lo visto del mapa se conserva entre aperturas y se borra entero al cerrar sesión", async ({ page, context }) => {
    test.setTimeout(120_000);
    await conTeselasGuardadas(page, context);
    // El mismo técnico abre otra vez: sigue ahí.
    await page.goto("/campo");
    await expect(page.getByRole("heading", { name: "Mis órdenes de hoy" })).toBeVisible();
    await page.waitForTimeout(500);
    expect((await guardado(page)).teselas).toBeGreaterThan(3);
    await pestanaCampo(page, "Yo");
    await page.getByRole("button", { name: "Cerrar sesión" }).click();
    await expect(page).toHaveURL(/entrar=1$/);
    await expect.poll(() => guardado(page)).toEqual(NADA);
});

test("sesión vencida con el mapa abierto: se borra en el momento y no se guarda ninguna más", async ({ page, context }) => {
    test.setTimeout(120_000);
    const { teselas } = await conTeselasGuardadas(page, context);
    await context.clearCookies();
    await page.evaluate(() => ["offline", "online"].forEach((e) => window.dispatchEvent(new Event(e))));
    await expect(page.getByText("Tu sesión terminó")).toBeVisible({ timeout: 75_000 });
    await expect.poll(() => guardado(page)).toEqual(NADA);
    // El mapa sigue abierto: al acercar pide otras, pero no quedan en el teléfono.
    const antes = teselas.pedidas;
    const c = await mapa(page).boundingBox();
    await page.mouse.move(195, (c?.y ?? 0) + 250);
    await page.mouse.wheel(0, -600);
    await expect.poll(() => teselas.pedidas).toBeGreaterThan(antes);
    await page.waitForTimeout(1500);
    expect(await guardado(page)).toEqual(NADA);
});

test("arranque sin sesión, «¿No eres tú?» y otro técnico: no queda nada del anterior", async ({ page, context, baseURL }) => {
    test.setTimeout(120_000);
    await conTeselasGuardadas(page, context);
    // Entra otra persona en el mismo navegador.
    await conSesionTecnico(context, baseURL ?? "", TECNICO_B);
    await page.goto("/campo");
    await expect(page.getByRole("navigation", { name: "Secciones de la app" }).getByRole("link", { name: `Yo · ${TECNICO_B.nombre}` })).toBeVisible();
    await expect.poll(() => guardado(page)).toEqual(NADA);
    // Y vuelve el primero, que ve el mapa y se queda sin sesión con la app cerrada.
    await conSesionTecnico(context, baseURL ?? "", TECNICO);
    await page.goto("/campo?vista=mapa");
    await expect.poll(async () => (await guardado(page)).anotadas, { timeout: 15_000 }).toBeGreaterThan(3);
    await context.clearCookies();
    await page.goto("/campo");
    await expect(page.getByRole("button", { name: "¿No eres tú?" })).toBeVisible();
    await expect.poll(() => guardado(page)).toEqual(NADA);
    // «¿No eres tú?» también borra por su cuenta (algo que hubiera quedado).
    await page.evaluate(async () => (await caches.open("campo-mapa")).put("https://tile.openstreetmap.org/1/1/1.png", new Response("x")));
    expect((await guardado(page)).teselas).toBe(1);
    await page.getByRole("button", { name: "¿No eres tú?" }).click();
    await expect.poll(() => guardado(page)).toEqual(NADA);
});

/** De quién son las teselas del teléfono (la marca que pone la app al entrar). */
const duenoDelMapa = (page: Page) => page.evaluate(async () => (await (await caches.match("/campo/mapa-de"))?.text()) ?? null);

/** Cierra la sesión desde «Yo» y comprueba que se cerró de verdad: en el servidor y al recargar. */
async function salirDeVerdad(page: Page, api: ApiCampo) {
    await pestanaCampo(page, "Yo");
    await page.getByRole("button", { name: "Cerrar sesión" }).click();
    await expect.poll(() => api.peticiones.some((p) => p.metodo === "DELETE" && p.ruta === "/api/v1/sesion"), { timeout: 12_000 }).toBe(true);
    await expect(page).toHaveURL(/entrar=1$/);
    await page.goto("/campo");
    await expect(page.getByRole("button", { name: "¿No eres tú?" })).toBeVisible();
}

test("cerrar sesión no se traba si la base de las anotaciones no contesta, y lo demás se borra", async ({ page, context }) => {
    test.setTimeout(120_000);
    const { api } = await conTeselasGuardadas(page, context);
    // Desde aquí, en la página, esa base se abre y nunca contesta (el service worker sigue igual).
    await page.addInitScript(() => {
        const abrir = IDBFactory.prototype.open;
        IDBFactory.prototype.open = function (nombre: string, version?: number) {
            if (nombre === "serwist-expiration") return new EventTarget() as unknown as IDBOpenDBRequest;
            return version === undefined ? abrir.call(this, nombre) : abrir.call(this, nombre, version);
        };
    });
    await page.goto("/campo");
    await expect(page.getByRole("heading", { name: "Mis órdenes de hoy" })).toBeVisible();
    await salirDeVerdad(page, api);
    expect(await page.evaluate(async () => [await caches.has("campo-mapa"), await caches.has("campo-mapa-de")])).toEqual([false, false]);
});

test("cerrar sesión no se traba si la base de las anotaciones está dañada (sin su índice)", async ({ page, context }) => {
    test.setTimeout(60_000);
    await simularTeselas(context);
    const api = await simularApiCampo(page, { ordenes: ordenes(), ruta: rutaPublicada() });
    await page.goto("/icon.svg");
    await page.evaluate(
        () =>
            new Promise<void>((resolver, rechazar) => {
                const abrir = indexedDB.open("serwist-expiration", 1);
                abrir.onupgradeneeded = () => abrir.result.createObjectStore("cache-entries", { keyPath: "id" });
                abrir.onerror = () => rechazar(abrir.error);
                abrir.onsuccess = () => {
                    abrir.result.close();
                    resolver();
                };
            }),
    );
    await page.goto("/campo");
    await expect(page.getByRole("heading", { name: "Mis órdenes de hoy" })).toBeVisible();
    await salirDeVerdad(page, api);
});

test("una tesela que pidió un técnico y llega cuando ya entró otro no queda en el teléfono", async ({ page, context, baseURL }) => {
    test.setTimeout(120_000);
    const { teselas } = await conTeselasGuardadas(page, context);
    // El primero acerca el mapa y la red tarda.
    let soltar = () => {};
    teselas.enEspera = new Promise((resolver) => (soltar = resolver));
    const antes = teselas.pedidas;
    const c = await mapa(page).boundingBox();
    await page.mouse.move(195, (c?.y ?? 0) + 250);
    await page.mouse.wheel(0, -600);
    await expect.poll(() => teselas.pedidas).toBeGreaterThan(antes);
    // Mientras tanto entra otro en el mismo navegador.
    await conSesionTecnico(context, baseURL ?? "", TECNICO_B);
    const otra = await context.newPage();
    await simularApiCampo(otra);
    await otra.goto("/campo");
    await expect.poll(() => duenoDelMapa(otra)).toBe(String(TECNICO_B.id));
    expect(await guardado(otra)).toEqual(NADA);
    soltar();
    await otra.waitForTimeout(2500);
    expect(await guardado(otra)).toEqual(NADA);
    expect(await duenoDelMapa(otra)).toBe(String(TECNICO_B.id));
    // Tampoco lo que el mapa del primero siguió pidiendo en su pestaña al destrabarse. Lo del segundo, sí.
    teselas.enEspera = null;
    await otra.goto("/campo?vista=mapa");
    await expect.poll(async () => (await guardado(otra)).anotadas, { timeout: 15_000 }).toBeGreaterThan(3);
});

test("se pierde el contexto del mapa: lo dice y «Reintentar» lo dibuja otra vez", async ({ page, context }) => {
    await simularTeselas(context);
    await abrirMapa(page, { ordenes: ordenes(), ruta: rutaPublicada() });
    await expect.poll(() => pixeles(page, colores().porHacer)).toBeGreaterThan(1500);
    await page.locator(".maplibregl-canvas").evaluate((c) => (c as HTMLCanvasElement).getContext("webgl2")?.getExtension("WEBGL_lose_context")?.loseContext());
    await expect(page.getByText("El teléfono cerró el mapa para liberar memoria.")).toBeVisible();
    await page.getByRole("button", { name: "Reintentar" }).click();
    await expect(page.getByText("Mapa no disponible")).toHaveCount(0);
    await expect(page.locator("[data-marcador-parada]")).toHaveCount(7);
    await expect.poll(() => destapado(marcador(page, 1))).toBe(true);
    await expect.poll(() => pixeles(page, colores().porHacer)).toBeGreaterThan(1500);
});

test("sin WebGL: lo dice y la lista, «Google Maps» y «Ver orden» siguen", async ({ page, context }) => {
    await simularTeselas(context);
    await page.addInitScript(() => {
        const original = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, tipo: string, ...resto: unknown[]) {
            return tipo.startsWith("webgl") ? null : (original as (...x: unknown[]) => unknown).call(this, tipo, ...resto);
        } as typeof original;
    });
    await abrirMapa(page, { ordenes: ordenes(), ruta: rutaPublicada() });
    await expect(page.getByText("Este teléfono no puede dibujar el mapa.")).toBeVisible();
    await expect(page.locator('[data-slot="centrar-mapa"]')).toHaveCount(0);
    await expect(page.locator('[data-slot="acciones-parada"]').getByRole("link", { name: "Cómo llegar con Google Maps" })).toBeVisible();
    await page.getByRole("button", { name: "Ver las 7 paradas" }).click();
    await page.getByRole("button", { name: /^Parada 2, Óscar Pineda/ }).click();
    await expect(tarjeta(page)).toContainText("Óscar Pineda");
    await captura(page, "mapa-sin-webgl");
});

test("si el mapa no carga, «Reintentar» lo abre", async ({ page, context }) => {
    await simularTeselas(context);
    let caido = true;
    await context.route(/maplibre-gl-worker/, (route) => (caido ? route.abort() : route.continue()));
    await abrirMapa(page, { ordenes: ordenes(), ruta: rutaPublicada() });
    await expect(page.getByText("No se pudo abrir el mapa.")).toBeVisible();
    caido = false;
    await page.getByRole("button", { name: "Reintentar" }).click();
    await expect(mapa(page)).toHaveAttribute("data-listo", "si");
    await expect(page.locator("[data-marcador-parada]")).toHaveCount(7);
});

test("la ubicación se dibuja con el permiso ya dado, no lo pide y no envía nada fuera de turno", async ({ page, context }) => {
    await simularTeselas(context);
    // Sin permiso: ni punto ni pregunta; el botón encuadra la ruta.
    const api = await abrirMapa(page, { ordenes: ordenes(), ruta: rutaPublicada() });
    await expect(mapa(page)).toHaveAttribute("data-listo", "si");
    await page.getByRole("button", { name: "Ver toda la ruta" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.locator('[data-marcador="yo"]')).toHaveCount(0);

    // Con el permiso del navegador pero sin haber aceptado la explicación, ni se lee el GPS.
    await context.grantPermissions(["geolocation"]);
    await context.setGeolocation({ latitude: 14.601, longitude: -90.5125, accuracy: 12 });
    await page.addInitScript(() => {
        const original = navigator.geolocation.getCurrentPosition.bind(navigator.geolocation);
        const w = window as unknown as { lecturas: number };
        w.lecturas = 0;
        navigator.geolocation.getCurrentPosition = (...x) => {
            w.lecturas += 1;
            original(...x);
        };
    });
    const lecturas = () => page.evaluate(() => (window as unknown as { lecturas: number }).lecturas);
    await page.reload();
    await expect(mapa(page)).toHaveAttribute("data-listo", "si");
    await page.getByRole("button", { name: "Ver toda la ruta" }).click();
    await page.waitForTimeout(500);
    expect(await lecturas()).toBe(0);
    await expect(page.locator('[data-marcador="yo"]')).toHaveCount(0);

    await page.evaluate((id) => localStorage.setItem(`iris-campo-ubicacion-explicada-${id}`, "aceptada"), TECNICO.id);
    await page.clock.install();
    await page.reload();
    await expect(page.locator('[data-marcador="yo"]')).toBeVisible();
    expect(await lecturas()).toBe(1);
    await page.getByRole("button", { name: "Centrar en mi ubicación" }).click();
    await expect(page.getByRole("button", { name: "Ver toda la ruta" })).toBeVisible();
    await expect
        .poll(async () => {
            const yo = await page.locator('[data-marcador="yo"]').boundingBox();
            return Math.abs((yo?.x ?? 0) + (yo?.width ?? 0) / 2 - 195);
        })
        .toBeLessThan(4);
    await captura(page, "mapa-mi-ubicacion");
    // Al volver a la app se lee otra vez; si nadie la lee, a los 15 min el punto se quita.
    const antes = await lecturas();
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect.poll(lecturas).toBe(antes + 1);
    await page.waitForTimeout(500);
    await page.clock.fastForward("14:00");
    await expect(page.locator('[data-marcador="yo"]')).toBeVisible();
    await page.clock.fastForward("02:00");
    await expect(page.locator('[data-marcador="yo"]')).toHaveCount(0);
    // Pasaron 16 min fuera de turno: ni una posición enviada.
    expect(api.intentosPosiciones).toHaveLength(0);
});
