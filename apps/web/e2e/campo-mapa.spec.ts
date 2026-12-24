import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { OrdenCampo, RutaCampo } from "@iris/sync";
import { conSesionTecnico, simularApiCampo, type ApiCampo, type OpcionesCampo } from "./api-campo";
import { ordenesDelDia } from "./datos-campo";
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
    const teselas = { pedidas: 0, caidas: false };
    await context.route("https://tile.openstreetmap.org/**", (route) => {
        if (teselas.caidas) return route.abort("internetdisconnected");
        teselas.pedidas += 1;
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
    await expect(page.getByText("© Colaboradores de OpenStreetMap")).toBeVisible();
    await expect(page.getByRole("button", { name: "Manual de esta pantalla" })).toHaveAttribute("data-href", "/campo/manual/mapa");

    // Cierra dos: pasan a «hechas» y el recorrido se parte.
    terminar(api, [101, 102]);
    await page.evaluate(() => ["offline", "online"].forEach((e) => window.dispatchEvent(new Event(e))));
    await expect(page.locator('[data-slot="resumen-ruta"]')).toHaveText("2 de 7 hechas · faltan 17,9 km", { timeout: 75_000 });
    await expect(mapa(page)).toHaveAttribute("data-lineas", "hecho por-hacer");
    await expect(marcador(page, 1)).toHaveAccessibleName("Hecha · parada 1 · Hotel Arboleda");
    await expect(marcador(page, 3)).toHaveAttribute("data-estado", "siguiente");
    await expect(tarjeta(page)).toContainText("Siguiente · parada 3");
    await expect(tarjeta(page)).toContainText("Cita 10:00–12:00");
    await expect(tarjeta(page)).toContainText("Cambio de equipo · Avenida Reforma 9-55");
    await expect(tarjeta(page).locator('[data-slot="manejo"]')).toContainText("2,6 km · llegada estimada 09:51");
    await expect(tarjeta(page).getByRole("link", { name: "Cómo llegar" })).toHaveAttribute("href", /destination=14\.6115,-90\.515/);
    await captura(page, "mapa-con-senal");

    // Tocar una parada la muestra en la tarjeta; sin desbordes y con zonas táctiles de 44 px.
    await marcador(page, 5).click();
    await expect(tarjeta(page)).toContainText("Familia Reyes");
    await expect(marcador(page, 5)).toHaveAttribute("aria-pressed", "true");
    const caja = await marcador(page, 5).boundingBox();
    expect(Math.min(caja?.width ?? 0, caja?.height ?? 0)).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight)).toBe(true);

    // «Ver orden» abre la orden y «Atrás» vuelve al mapa.
    await tarjeta(page).getByRole("link", { name: "Ver orden" }).click();
    await expect(page).toHaveURL(/orden=105/);
    await page.goBack();
    await expect(tarjeta(page)).toBeVisible();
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
    // Deslizar hacia arriba la sube; hacia abajo, desde el asa, la baja.
    const hoja = page.locator('[data-slot="hoja-mapa"]');
    const deslizar = async (delta: number) => {
        const c = await hoja.boundingBox();
        const y = (c?.y ?? 0) + 12;
        await page.mouse.move(195, y);
        await page.mouse.down();
        await page.mouse.move(195, y + delta, { steps: 5 });
        await page.mouse.up();
    };
    await deslizar(60); // sin lista, hacia abajo no hace nada
    await expect(lista).toHaveCount(0);
    const titulo = await page.getByRole("heading", { name: "Colegio San Marcos" }).boundingBox();
    await page.mouse.move(195, (titulo?.y ?? 0) + 5);
    await page.mouse.down();
    await page.mouse.move(195, (titulo?.y ?? 0) - 60, { steps: 5 });
    // El gesto cuenta aunque el dedo termine fuera de la hoja.
    await page.mouse.move(195, 300, { steps: 3 });
    await page.mouse.up();
    await expect(lista).toBeVisible();
    await deslizar(80);
    await expect(lista).toHaveCount(0);
});

test("sin ruta publicada: por hora de cita y sin trazo; la que no tiene ubicación, solo en la lista", async ({ page, context }) => {
    await simularTeselas(context);
    await abrirMapa(page, { ordenes: ordenes({ 104: { lat: null, lon: null } }) });
    await expect(mapa(page)).toHaveAttribute("data-listo", "si");
    await expect(mapa(page)).toHaveAttribute("data-lineas", "");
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
    // La segunda sigue siendo la 2 en el mapa, en la tarjeta y en «Hoy».
    await expect(page.locator("[data-marcador-parada]").first()).toHaveAccessibleName("Siguiente · parada 2 · Óscar Pineda");
    await page.getByRole("button", { name: "Volver a Hoy" }).click();
    await expect(page.getByRole("region", { name: "Siguiente orden" }).getByLabel("Parada 2")).toHaveText("2");
    await expect(page.getByRole("list", { name: "Después" }).getByLabel(/^Parada /)).toHaveText(["3", "4", "5", "6", "7"]);
});

test("sin señal: abre de cero con la ruta, el mapa y las teselas ya vistas; sin teselas, sobre fondo liso", async ({ page, context }) => {
    test.setTimeout(120_000);
    const teselas = await simularTeselas(context);
    const api = await simularApiCampo(page, { ordenes: ordenes().slice(2), ruta: rutaPublicada() });
    await page.goto("/campo?vista=mapa");
    await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration("/campo"))?.active?.state === "activated", undefined, { timeout: 60_000 });
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    await page.reload();
    await expect(mapa(page)).toHaveAttribute("data-listo", "si");
    const guardadas = () => page.evaluate(async () => (await (await caches.open("campo-mapa")).keys()).length);
    // Solo las que se vieron, nada de zonas enteras.
    await expect.poll(guardadas).toBeGreaterThan(3);
    await page.waitForLoadState("networkidle");
    expect(await guardadas()).toBeLessThan(60);

    // Sin señal y desde cero.
    const pedidas = teselas.pedidas;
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
    // Lo visto sale del teléfono: no falta nada del fondo.
    await page.waitForTimeout(800);
    await expect(page.locator('[data-aviso="teselas"]')).toHaveCount(0);
    expect(teselas.pedidas).toBe(pedidas);
    await captura(page, "mapa-sin-senal");

    // Sin ninguna tesela: fondo liso, y las paradas y el recorrido siguen ahí.
    await page.evaluate(() => caches.delete("campo-mapa"));
    await page.reload();
    await expect(mapa(page)).toHaveAttribute("data-listo", "si");
    await expect(page.locator('[data-aviso="teselas"]')).toBeVisible();
    await expect(page.locator("[data-marcador-parada]")).toHaveCount(5);
    await expect(mapa(page)).toHaveAttribute("data-lineas", "hecho por-hacer");
    await captura(page, "mapa-sin-senal-sin-teselas");

    // Vuelve la señal: se piden las que faltaban.
    api.sinRed = false;
    teselas.caidas = false;
    await context.setOffline(false);
    await expect(page.locator('[data-aviso="sin_senal"], [data-aviso="teselas"]')).toHaveCount(0, { timeout: 20_000 });
    await expect.poll(guardadas).toBeGreaterThan(3);
});

test("sin WebGL: lo dice y la lista, «Cómo llegar» y «Ver orden» siguen", async ({ page, context }) => {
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
    await expect(tarjeta(page).getByRole("link", { name: "Cómo llegar" })).toBeVisible();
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

    await context.grantPermissions(["geolocation"]);
    await context.setGeolocation({ latitude: 14.601, longitude: -90.5125, accuracy: 12 });
    await page.reload();
    await expect(page.locator('[data-marcador="yo"]')).toBeVisible();
    await page.getByRole("button", { name: "Centrar en mi ubicación" }).click();
    await expect(page.getByRole("button", { name: "Ver toda la ruta" })).toBeVisible();
    await expect
        .poll(async () => {
            const yo = await page.locator('[data-marcador="yo"]').boundingBox();
            return Math.abs((yo?.x ?? 0) + (yo?.width ?? 0) / 2 - 195);
        })
        .toBeLessThan(4);
    await captura(page, "mapa-mi-ubicacion");
    expect(api.intentosPosiciones).toHaveLength(0);
});
