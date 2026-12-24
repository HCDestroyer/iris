import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { ADMIN, CONSULTA, conSesion, EMPRESAS, simularApi, type ApiFalsa } from "./api-falsa";
import { cerrarMenu, selectorEmpresa } from "./ayudas";
import { elegirOpcion } from "./controles";
import { JORGE, LUCIA } from "./datos-agenda";
import { esperarSinDesbordes } from "./desbordes";
import { simularTeselas } from "./teselas";
import { simularVivo } from "./vivo";

/*
 * Mapa → Rutas: la ruta de hoy de cada técnico con su ahorro, de dónde sale, reordenar y publicar;
 * «Armar las rutas de hoy», y el flujo en vivo con su respaldo. En los 4 proyectos.
 */

const esTelefono = (info: TestInfo) => info.project.name.startsWith("telefono");
const RUTAS = "/api/v1/rutas";
const PROPONER = "/api/v1/rutas/proponer";
const ULTIMAS = "/api/v1/campo/posiciones/ultimas";
const cuantas = (api: ApiFalsa, ruta: string, metodo = "GET") => api.peticiones.filter((p) => p.ruta === ruta && p.metodo === metodo).length;
const propuestas = (api: ApiFalsa) => api.peticiones.filter((p) => p.ruta === PROPONER && p.metodo === "POST").map((p) => p.cuerpo);
const rutaDe = (api: ApiFalsa, tecnicoId: number) => {
    const r = api.rutas.find((x) => x.tecnicoId === tecnicoId && x.estado !== "reemplazada");
    if (!r) throw new Error(`sin ruta de ${tecnicoId}`);
    return r;
};
/** La ruta de Jorge como la dejaría la API recién propuesta: al día, con OSRM y sin paradas ocultas. */
function sanear(api: ApiFalsa) {
    const r = rutaDe(api, JORGE);
    const paradas = (r.paradas ?? []).filter((p) => !p.oculta).map((p, i) => ({ ...p, posicion: i + 1 }));
    Object.assign(r, {
        degradada: false,
        motor: "osrm",
        motivoMotor: null,
        desactualizada: false,
        desactualizadaEn: null,
        motivoDesactualizada: null,
        paradas,
        totalParadas: paradas.length,
        geometria: { type: "LineString", coordinates: [[-90.52, 14.62], ...paradas.map((p) => [p.lon, p.lat])] },
    });
    return r;
}

async function abrir(page: Page, opciones: Parameters<typeof simularApi>[1] = {}, antes?: (api: ApiFalsa) => void) {
    const api = await simularApi(page, { despacho: true, ...opciones });
    antes?.(api);
    await simularTeselas(page);
    await page.goto("/mapa");
    await expect(page.getByTestId("mapa")).toHaveAttribute("data-listo", "si", { timeout: 20_000 });
    return api;
}
const pestana = (page: Page, nombre: RegExp) => page.getByRole("tab", { name: nombre });
async function verRutas(page: Page) {
    await pestana(page, /^Rutas/).click();
    await expect(page.getByRole("region", { name: "Rutas de hoy" })).toBeVisible();
}
async function abrirRuta(page: Page, nombre: string) {
    await page.getByRole("button", { name: `Ver la ruta de ${nombre}` }).click();
    await expect(page.getByTestId("ruta-elegida")).toBeVisible();
}
async function ampliar(page: Page, info: TestInfo) {
    if (esTelefono(info)) await page.getByTestId("ruta-elegida").getByRole("button", { name: "Paradas" }).click();
}
/** Ni la página ni el área de trabajo se desplazan: solo la lista, por dentro. */
async function sinScroll(page: Page) {
    await expect
        .poll(() =>
            page.evaluate(() => {
                const doc = document.documentElement;
                const c = document.querySelector("#contenido");
                return [doc.scrollHeight - window.innerHeight, doc.scrollWidth - window.innerWidth, c ? c.scrollHeight - c.clientHeight : 0].map((n) => Math.max(0, n));
            }),
        )
        .toEqual([0, 0, 0]);
}

test.beforeEach(async ({ context, baseURL }) => {
    await conSesion(context, baseURL ?? "", ADMIN.correo);
});

test("la ruta de cada técnico: estado, paradas, ahorro, trazo y paradas numeradas en el mapa", async ({ page }, info) => {
    await abrir(page, {}, (api) => {
        const r = sanear(api);
        Object.assign(r, { automatica: true, distanciaM: 23_900, distanciaOriginalM: 54_600, viajeSeg: 4_000, viajeOriginalSeg: 6_400 });
        const primera = r.paradas?.[0];
        if (primera) Object.assign(primera, { clienteNombre: "Hotel Arboleda", prioridad: "alta", ventanaInicio: primera.llegadaEstimada, ventanaFin: primera.salidaEstimada });
        const segunda = r.paradas?.[1];
        if (segunda) segunda.clienteNombre = null;
    });
    await expect(pestana(page, /^Rutas\s*2$/)).toBeVisible();
    await expect(page.getByRole("link", { name: "Colaboradores de OpenStreetMap" })).toHaveAttribute("href", "https://www.openstreetmap.org/copyright");
    await verRutas(page);
    const lista = page.getByRole("region", { name: "Rutas de hoy" });
    const jorge = lista.locator(`[data-ruta-tecnico="${JORGE}"]`);
    await expect(jorge).toContainText("Propuesta");
    await expect(jorge).toContainText("Recalculada por Iris");
    await expect(jorge).toContainText("2 paradas · 23,9 km");
    await expect(lista.locator(`[data-ruta-tecnico="${LUCIA}"]`)).toContainText("Publicada");
    await sinScroll(page);
    await esperarSinDesbordes(page);

    await abrirRuta(page, "Jorge Méndez");
    const ruta = page.getByTestId("ruta-elegida");
    await expect(ruta.getByTestId("ahorro")).toContainText("Ahorra 30,7 km y 40 min de manejo");
    await expect(ruta.getByTestId("ahorro")).toContainText("23,9 km en lugar de 54,6 km por orden de cita");
    await expect(ruta.getByTestId("resumen-ruta")).toContainText("2 paradas · 08:00–15:00 · de la bodega");
    await expect(ruta.getByRole("radio", { name: "Que decida Iris" })).toBeChecked();
    await expect(page.locator("[data-marcador-parada]")).toHaveText(["1", "2"]);
    await expect(page.locator("[data-marcador-salida]")).toHaveAttribute("aria-label", "Sale de la bodega");
    await expect(page.locator('[data-marcador-parada="1"]')).toHaveAttribute("aria-label", "Parada 1 · Hotel Arboleda · OT-000041 · llega 08:00 · prioridad alta");
    await expect(page.getByTestId("mapa")).toHaveAttribute("data-lineas", "propuesta");
    // Las órdenes sin asignar no estorban mientras se ve una ruta.
    await expect(page.locator("[data-sin-asignar]")).toHaveCount(0);
    await sinScroll(page);
    if (esTelefono(info)) {
        // La hoja deja el mapa a la vista; «Paradas» la amplía.
        const mapa = await page.getByTestId("mapa").boundingBox();
        expect(mapa?.height).toBeGreaterThan(200);
        await expect(ruta.locator("[data-parada]")).toHaveCount(0);
        // El encuadre sigue el alto que le deja la hoja: ninguna parada queda debajo de ella.
        const hoja = await page.locator('[data-slot="hoja-fija"]').boundingBox();
        for (const m of await page.locator("[data-marcador-parada]").all()) {
            await expect.poll(async () => { const c = await m.boundingBox(); return c !== null && c.y + c.height <= (hoja?.y ?? 0); }).toBe(true);
        }
    }
    await ampliar(page, info);
    const primera = ruta.locator('[data-parada="OT-000041"]');
    await expect(primera).toContainText("Prioridad alta");
    await expect(primera).toContainText("08:00–09:00");
    // Con el cliente a la vista, él es el título y la orden baja a la segunda línea; sin él (no hay o
    // no se puede ver), la orden sigue de título.
    await expect(primera.getByRole("link")).toHaveText("Hotel Arboleda");
    await expect(primera).toContainText(/OT-000041 · /);
    await expect(ruta.locator('[data-parada="OT-000040"]').getByRole("link")).toHaveText(/^OT-000040 · /);
    await expect(ruta.locator('[data-parada="OT-000040"]')).toContainText("4,2 km");
    await sinScroll(page);
    await esperarSinDesbordes(page, '[data-slot="hoja-fija"]');

    await ruta.getByRole("button", { name: "Volver a las rutas" }).click();
    await expect(page.locator("[data-marcador-parada]")).toHaveCount(0);
    await expect(page.getByTestId("mapa")).toHaveAttribute("data-lineas", "");
});

test("si se maneja más se dice; sin medir no hay franja; con la posición oculta los ceros no son datos", async ({ page }) => {
    const api = await abrir(page, {}, (a) => {
        Object.assign(sanear(a), { distanciaM: 9_100, distanciaOriginalM: 6_000, viajeSeg: 1_800, viajeOriginalSeg: 1_500 });
        Object.assign(rutaDe(a, LUCIA), { distanciaOriginalM: null, viajeOriginalSeg: null });
    });
    await verRutas(page);
    await abrirRuta(page, "Jorge Méndez");
    const ruta = page.getByTestId("ruta-elegida");
    await expect(ruta.getByTestId("ahorro")).toHaveAttribute("data-ahorro", "mas");
    await expect(ruta.getByTestId("ahorro")).toContainText("Maneja 3,1 km y 5 min más para llegar a tiempo");
    await expect(ruta).not.toContainText("Ahorra");
    await ruta.getByRole("button", { name: "Volver a las rutas" }).click();
    await abrirRuta(page, "Lucía Ramírez");
    await expect(ruta.locator('[data-estado-ruta="publicada"]')).toBeVisible();
    await expect(ruta.getByTestId("ahorro")).toHaveCount(0);
    await ruta.getByRole("button", { name: "Volver a las rutas" }).click();

    Object.assign(rutaDe(api, JORGE), {
        posicionOculta: true, origenSalida: "posicion", salidaLat: null, salidaLon: null, terminaEn: null, geometria: null, distanciaM: 0, viajeSeg: 0, distanciaOriginalM: null, viajeOriginalSeg: null,
        paradas: (rutaDe(api, JORGE).paradas ?? []).map((p) => ({ ...p, llegadaEstimada: null, salidaEstimada: null, distanciaM: 0, viajeSeg: 0 })),
    });
    await abrirRuta(page, "Jorge Méndez");
    await expect(ruta.getByTestId("posicion-oculta")).toContainText("tampoco se puede decir si llega a tiempo");
    await expect(ruta).not.toContainText("0 m");
    await expect(ruta).not.toContainText("0,0 km");
    await expect(page.locator("[data-marcador-salida]")).toHaveCount(0);
});

test("«Sale de»: cambia el punto de partida y cada rechazo de la API se entiende", async ({ page }) => {
    const api = await abrir(page, {}, sanear);
    await verRutas(page);
    await abrirRuta(page, "Jorge Méndez");
    const ruta = page.getByTestId("ruta-elegida");
    const version = rutaDe(api, JORGE).version;
    const error = ruta.getByTestId("error-ruta");
    const casos = [
        ["sin_posicion", 422, "No se sabe dónde está"],
        ["prohibido", 403, "No puedes ver dónde está"],
        ["fuera_de_alcance", 403, "No se pudo completar la acción sobre la ruta"],
        ["ordenes_cambiaron", 409, "Las órdenes cambiaron mientras se calculaba"],
        ["conflicto_version", 409, "La ruta cambió mientras la veías"],
    ] as const;
    for (const [codigo, status, texto] of casos) {
        api.responderProblema(PROPONER, { type: `urn:iris:problema:${codigo}`, title: "x", status }, 1);
        await ruta.getByRole("radio", { name: "Donde está" }).click();
        await expect(error).toContainText(texto);
        // Un rechazo no mueve la elección.
        await expect(ruta.getByRole("radio", { name: "Que decida Iris" })).toBeChecked();
    }
    await error.getByRole("button", { name: "Recargar" }).click();
    await expect(error).toHaveCount(0);
    await ruta.getByRole("radio", { name: "Donde está" }).click();
    await expect(ruta.getByRole("radio", { name: "Donde está" })).toBeChecked();
    expect(propuestas(api).at(-1)).toMatchObject({ tecnicoId: JORGE, salida: "posicion", version });
    // Cada intento distinto lleva su clave.
    const claves = api.peticiones.filter((p) => p.ruta === PROPONER).map((p) => p.idempotencia);
    expect(new Set(claves).size).toBe(claves.length);
});

test("sin bodega: el aviso abre el mapa para ponerla y se guarda en la ficha sin tocar lo demás", async ({ page }) => {
    const api = await abrir(page, {}, sanear);
    await verRutas(page);
    await abrirRuta(page, "Jorge Méndez");
    const ruta = page.getByTestId("ruta-elegida");
    await ruta.getByRole("radio", { name: "Donde está" }).click();
    await expect(ruta.getByRole("radio", { name: "Donde está" })).toBeChecked();
    api.responderProblema(PROPONER, { type: "urn:iris:problema:sin_base", title: "Sin base", status: 422 }, 1);
    await ruta.getByRole("radio", { name: "Bodega" }).click();
    await expect(ruta.getByTestId("error-ruta")).toContainText("Falta su punto de partida");
    await ruta.getByRole("button", { name: "Poner la bodega" }).click();
    const dialogo = page.getByRole("dialog", { name: "De dónde sale Jorge Méndez" });
    const mapa = dialogo.getByTestId("elegir-punto");
    await expect(mapa).toHaveAttribute("data-listo", "si", { timeout: 20_000 });
    await expect(dialogo.getByRole("button", { name: "Guardar aquí" })).toBeDisabled();
    await mapa.click({ position: { x: 60, y: 60 } });
    await expect(dialogo.getByRole("button", { name: "Guardar aquí" })).toBeEnabled();
    await dialogo.getByRole("button", { name: "Guardar aquí" }).click();
    await expect(dialogo).toHaveCount(0);
    const cuerpo = api.peticiones.find((p) => p.ruta === "/api/v1/tecnicos/22/editar")?.cuerpo as Record<string, unknown>;
    expect(cuerpo).toMatchObject({ version: 1, cuadrillaId: 1, telefono: "+502 5555-0000", habilidades: ["fibra"] });
    expect(cuerpo.baseLat).toBeGreaterThan(14.6);
    expect(cuerpo.baseLon).toBeLessThan(-90.5);
});

test("reordenar a mano y publicar: publicar es siempre una acción aparte", async ({ page }, info) => {
    const api = await abrir(page, {}, sanear);
    await verRutas(page);
    await abrirRuta(page, "Jorge Méndez");
    await ampliar(page, info);
    const ruta = page.getByTestId("ruta-elegida");
    await expect(ruta.getByRole("button", { name: /^Subir|^Bajar/ })).toHaveCount(0);
    await ruta.getByRole("button", { name: "Cambiar orden" }).click();
    await ruta.getByRole("button", { name: "Bajar OT-000041" }).click();
    await expect(ruta.locator("[data-parada]").first()).toContainText("OT-000040");
    await expect(ruta).toContainText("Orden a mano");
    expect(propuestas(api).at(-1)).toMatchObject({ ordenIds: [40, 41] });
    // Cambiar de dónde sale conserva el orden puesto a mano.
    await ruta.getByRole("radio", { name: "Donde está" }).click();
    await expect(ruta.getByRole("radio", { name: "Donde está" })).toBeChecked();
    expect(propuestas(api).at(-1)).toMatchObject({ salida: "posicion", ordenIds: [40, 41] });
    expect(api.rutas.filter((r) => r.tecnicoId === JORGE && r.estado === "publicada")).toHaveLength(0);
    await ruta.getByRole("button", { name: "Listo" }).click();
    await ruta.getByRole("button", { name: "Publicar al técnico" }).click();
    await expect(ruta.locator('[data-estado-ruta="publicada"]')).toBeVisible();
    await expect(ruta.getByRole("button", { name: "Publicar al técnico" })).toHaveCount(0);
});

test("«Armar las rutas de hoy»: de una en una, con avance, sin pisar un orden a mano ni publicar", async ({ page }) => {
    const api = await abrir(page, {}, (a) => {
        // Lucía: publicada desactualizada (se arma otra). Jorge: borrador con orden a mano (no se toca).
        Object.assign(rutaDe(a, LUCIA), { desactualizada: true });
        Object.assign(sanear(a), { modo: "manual" });
    });
    await verRutas(page);
    const antes = structuredClone(rutaDe(api, JORGE));
    await page.getByRole("button", { name: "Armar las rutas de hoy" }).click();
    const avance = page.getByTestId("avance-armar");
    await expect(avance.getByRole("status")).toHaveText("1 ruta lista para revisar. Ninguna se publicó.");
    await expect(avance.locator('[data-resultado="omitida"]')).toHaveText("Jorge Méndez: Tiene un orden puesto a mano: se deja igual");
    expect(propuestas(api)).toHaveLength(1);
    expect(propuestas(api)[0]).toMatchObject({ tecnicoId: LUCIA });
    expect(rutaDe(api, JORGE)).toEqual(antes);
    expect(api.peticiones.some((p) => p.ruta.endsWith("/publicar"))).toBe(false);
    await expect(page.locator(`[data-ruta-tecnico="${LUCIA}"]`)).toContainText("Propuesta");
    await expect(page.locator(`[data-ruta-tecnico="${LUCIA}"]`)).toContainText("sigue con la publicada");
    await esperarSinDesbordes(page);
    await avance.getByRole("button", { name: "Cerrar el resumen" }).click();
    await expect(avance).toHaveCount(0);
});

test("si una falla, las demás siguen y se puede reintentar solo esa", async ({ page }) => {
    const api = await abrir(page, {}, (a) => {
        Object.assign(rutaDe(a, LUCIA), { desactualizada: true });
        sanear(a);
    });
    await verRutas(page);
    // Van por nombre: la primera (Jorge) falla y Lucía sí sale.
    api.responderProblema(PROPONER, { type: "urn:iris:problema:ordenes_cambiaron", title: "Las órdenes cambiaron", status: 409 }, 1);
    await page.getByRole("button", { name: "Armar las rutas de hoy" }).click();
    const avance = page.getByTestId("avance-armar");
    await expect(avance.getByRole("status")).toHaveText("1 ruta lista para revisar. Ninguna se publicó.");
    await expect(avance.locator('[data-resultado="error"]')).toContainText("Jorge Méndez: Las órdenes cambiaron mientras se calculaba");
    await avance.getByRole("button", { name: "Reintentar la que falló" }).click();
    await expect(avance.locator("[data-resultado]")).toHaveCount(0);
    await expect(avance.getByRole("status")).toHaveText("1 ruta lista para revisar. Ninguna se publicó.");
    expect(propuestas(api).map((c) => (c as { tecnicoId: number }).tecnicoId)).toEqual([JORGE, LUCIA, JORGE]);
});

test("en vivo: solo con el flujo abierto; los avisos releen en silencio y un fallo no borra nada", async ({ page }) => {
    const vivo = await simularVivo(page);
    const api = await abrir(page, { empresas: EMPRESAS.slice(0, 1) }, sanear);
    await expect(page.getByTestId("en-vivo")).toBeVisible();
    expect(await vivo.abiertos()).toBe(1);
    const lucia = page.locator(`[data-marcador-tecnico="${LUCIA}"]`);
    await expect(lucia).toBeVisible();
    const x = (await lucia.boundingBox())?.x ?? 0;
    const p = api.agenda.posiciones.find((q) => q.tecnicoId === LUCIA);
    if (!p) throw new Error("sin posición");
    p.lon += 0.02;
    await vivo.avisar("posiciones");
    await expect.poll(async () => ((await lucia.boundingBox())?.x ?? 0) - x).toBeGreaterThan(5);

    // Un aviso de rutas: la lista se pone al día sin «cargando».
    await verRutas(page);
    Object.assign(rutaDe(api, JORGE), { desactualizada: true, version: 9 });
    await vivo.avisar("rutas");
    await expect(page.locator(`[data-ruta-tecnico="${JORGE}"]`)).toContainText("Desactualizada");

    // La relectura falla: todo sigue en pantalla y sin avisos de error.
    api.responderProblema(ULTIMAS, { type: "urn:iris:problema:error_interno", title: "Error interno", status: 500 }, 1);
    api.responderProblema(RUTAS, { type: "urn:iris:problema:error_interno", title: "Error interno", status: 500 }, 1);
    const [n, m] = [cuantas(api, ULTIMAS), cuantas(api, RUTAS)];
    await vivo.avisar("posiciones");
    await vivo.avisar("rutas");
    await expect.poll(() => [cuantas(api, ULTIMAS) > n, cuantas(api, RUTAS) > m]).toEqual([true, true]);
    await expect(lucia).toBeVisible();
    await expect(page.locator(`[data-ruta-tecnico="${JORGE}"]`)).toBeVisible();
    await expect(page.locator("#contenido").getByRole("alert")).toHaveCount(0);

    // El servidor lo cierra: deja de decir «En vivo» y se reconecta solo.
    await vivo.cerrar();
    await expect(page.getByTestId("en-vivo")).toHaveCount(0);
    await expect(page.getByTestId("sondeo")).toBeVisible();
    await expect(page.getByTestId("en-vivo")).toBeVisible({ timeout: 15_000 });
});

test("sin flujo se sondea cada 30 s", async ({ page }) => {
    await page.clock.install();
    const api = await abrir(page);
    await expect(page.getByTestId("sondeo")).toBeVisible();
    await expect(page.getByTestId("en-vivo")).toHaveCount(0);
    const antes = cuantas(api, ULTIMAS);
    await page.clock.fastForward("00:25");
    expect(cuantas(api, ULTIMAS)).toBe(antes);
    await page.clock.fastForward("00:10");
    await expect.poll(() => cuantas(api, ULTIMAS)).toBeGreaterThan(antes);

});

const DETALLE = (id: number) => `/api/v1/rutas/${id}`;
const problema = (codigo: string, status: number) => ({ type: `urn:iris:problema:${codigo}`, title: "Título", status });

test("M3 · 403 de ubicaciones: «Sin actualizar», fuera del mapa lo que ya no puede ver, y rutas y agenda siguen", async ({ page }) => {
    await page.clock.install();
    const vivo = await simularVivo(page);
    const api = await abrir(page, {}, (a) => {
        Object.assign(rutaDe(a, LUCIA), { origenSalida: "posicion", salida: "posicion" });
    });
    await expect(page.getByTestId("en-vivo")).toBeVisible();
    await verRutas(page);
    await abrirRuta(page, "Lucía Ramírez");
    await expect(page.getByTestId("mapa")).toHaveAttribute("data-lineas", "propuesta real");
    await expect(page.locator("[data-marcador-salida]")).toHaveCount(1);

    await vivo.responder(403);
    api.responderProblema(ULTIMAS, problema("prohibido", 403), 50);
    await vivo.cerrar();
    await page.clock.runFor(4_000);
    await expect(page.getByTestId("sin-actualizar")).toHaveText("Sin actualizar");
    await expect(page.getByTestId("sondeo")).toHaveCount(0);
    await sinScroll(page);
    await expect(page.locator("[data-marcador-tecnico]")).toHaveCount(0);
    await expect(page.locator("[data-marcador-salida]")).toHaveCount(0);
    await expect(page.getByTestId("mapa")).toHaveAttribute("data-lineas", "");
    await expect(page.getByTestId("posicion-oculta")).toBeVisible();
    const [u, r] = [cuantas(api, ULTIMAS), cuantas(api, RUTAS)];
    await page.clock.runFor(31_000);
    await expect.poll(() => cuantas(api, RUTAS)).toBeGreaterThan(r);
    expect(cuantas(api, ULTIMAS)).toBe(u);

    // «Reintentar» con el permiso de vuelta: todo vuelve, flujo incluido.
    await vivo.responder(200);
    api.dejarDeResponder(ULTIMAS);
    let soltar: (() => void) | undefined;
    await page.route(`**${ULTIMAS}*`, async (route) => {
        await new Promise<void>((resolver) => (soltar = resolver));
        await route.fallback();
    });
    // Se anota todo lo dibujado mientras se comprueba: ni un instante con el recorrido o la salida.
    await page.evaluate(() => {
        const w = window as Window & { __visto?: string[] };
        w.__visto = [];
        new MutationObserver(() => {
            const lineas = document.querySelector('[data-testid="mapa"]')?.getAttribute("data-lineas");
            if (lineas) w.__visto?.push(lineas);
            if (document.querySelector("[data-marcador-salida]")) w.__visto?.push("salida");
        }).observe(document.body, { subtree: true, childList: true, attributes: true });
    });
    await page.getByRole("button", { name: "Reintentar" }).click();
    await expect.poll(() => soltar !== undefined).toBe(true);
    await page.clock.runFor(1_000);
    expect(await page.evaluate(() => (window as Window & { __visto?: string[] }).__visto)).toEqual([]);
    await page.unroute(`**${ULTIMAS}*`);
    soltar?.();
    await expect(page.getByTestId("mapa")).toHaveAttribute("data-lineas", "propuesta real");
    await expect(page.locator("[data-marcador-salida]")).toHaveCount(1);
    await expect(page.getByTestId("en-vivo")).toBeVisible();
    await expect(page.locator(`[data-marcador-tecnico="${LUCIA}"]`)).toBeVisible();
});

test("M3 · 401: se detiene todo y lo dice; ninguna lectura más", async ({ page }) => {
    await page.clock.install();
    const vivo = await simularVivo(page);
    const api = await abrir(page);
    await expect(page.getByTestId("en-vivo")).toBeVisible();
    await vivo.responder(401);
    api.responderProblema(ULTIMAS, problema("no_autenticado", 401), 50);
    await vivo.cerrar();
    await page.clock.runFor(4_000);
    await expect(page.getByTestId("sin-actualizar")).toBeVisible();
    await expect(page.locator("[data-marcador-tecnico]")).toHaveCount(0);
    await expect(page.locator("#contenido").getByRole("alert")).toBeVisible();
    const antes = [cuantas(api, ULTIMAS), cuantas(api, RUTAS)];
    await page.clock.runFor(125_000);
    expect([cuantas(api, ULTIMAS), cuantas(api, RUTAS)]).toEqual(antes);
});

test("M1 · B6 · desde la publicada: confirma antes de borrar un orden a mano, manda la versión del borrador y no salta a «Publicar»", async ({ page }, info) => {
    const api = await abrir(page, {}, (a) => {
        const publicada = rutaDe(a, LUCIA);
        a.rutas.push({ ...structuredClone(publicada), id: 790, estado: "borrador", modo: "manual", version: 6 });
    });
    await verRutas(page);
    await abrirRuta(page, "Lucía Ramírez");
    const ruta = page.getByTestId("ruta-elegida");
    await ruta.getByRole("radio", { name: "Publicada" }).click();
    await expect(ruta.locator('[data-estado-ruta="publicada"]')).toBeVisible();
    await ampliar(page, info);
    const pregunta = page.getByRole("alertdialog", { name: "¿Reemplazar el orden puesto a mano?" });
    for (const pedir of [() => ruta.getByRole("button", { name: "Volver a proponer" }).click(), () => ruta.getByRole("radio", { name: "Donde está" }).click()]) {
        await pedir();
        await pregunta.getByRole("button", { name: "Volver" }).click();
        await expect(pregunta).toHaveCount(0);
    }
    expect(propuestas(api)).toHaveLength(0);
    await ruta.getByRole("button", { name: "Volver a proponer" }).click();
    await pregunta.getByRole("button", { name: "Reemplazar el orden" }).click();
    await expect(ruta.getByTestId("propuesta-nueva")).toBeVisible();
    await esperarSinDesbordes(page, '[data-slot="hoja-fija"]');
    expect(propuestas(api)).toEqual([expect.objectContaining({ tecnicoId: LUCIA, version: 6 })]);
    await expect(ruta.locator('[data-estado-ruta="publicada"]')).toBeVisible();
    await expect(ruta.getByRole("button", { name: "Publicar al técnico" })).toHaveCount(0);
    await ruta.getByRole("button", { name: "Verla" }).click();
    await expect(ruta.getByRole("button", { name: "Publicar al técnico" })).toBeEnabled();
});

test("B6 · llega una propuesta en vivo mirando la publicada: no salta a ella y la ofrece", async ({ page }) => {
    const vivo = await simularVivo(page);
    const api = await abrir(page);
    await expect(page.getByTestId("en-vivo")).toBeVisible();
    await verRutas(page);
    await abrirRuta(page, "Lucía Ramírez");
    const ruta = page.getByTestId("ruta-elegida");
    await expect(ruta.getByRole("button", { name: "Volver a proponer" })).toBeVisible();
    await expect(ruta.getByTestId("propuesta-nueva")).toHaveCount(0);
    api.rutas.push({ ...structuredClone(rutaDe(api, LUCIA)), id: 791, estado: "borrador", automatica: true, version: 1, propuestaEn: new Date().toISOString() });
    await vivo.avisar("rutas");
    await expect(ruta.getByTestId("propuesta-nueva")).toContainText("Hay una propuesta nueva");
    await expect(ruta.locator('[data-estado-ruta="publicada"]')).toBeVisible();
    await expect(ruta.getByRole("button", { name: "Publicar al técnico" })).toHaveCount(0);
    await expect(ruta.getByRole("button", { name: "Volver a proponer" })).toBeVisible();
    await ruta.getByRole("button", { name: "Verla" }).click();
    await expect(ruta).toContainText("Recalculada por Iris");
    await expect(ruta.getByRole("button", { name: "Publicar al técnico" })).toBeEnabled();
    // Ya vista: volver a la publicada no la anuncia otra vez.
    await ruta.getByRole("radio", { name: "Publicada" }).click();
    await expect(ruta.locator('[data-estado-ruta="publicada"]')).toBeVisible();
    await expect(ruta.getByTestId("propuesta-nueva")).toHaveCount(0);
});

test("M2 · sin señal y sin bodega: «Que decida Iris» destraba la ruta y «Armar» recurre a eso sola", async ({ page }) => {
    const api = await abrir(page, {}, (a) => {
        Object.assign(sanear(a), { salida: "posicion", origenSalida: "posicion" });
    });
    await verRutas(page);
    const sinPosicion = problema("sin_posicion", 422);
    api.responderProblema(PROPONER, sinPosicion, 1);
    await page.getByRole("button", { name: "Armar las rutas de hoy" }).click();
    const avance = page.getByTestId("avance-armar");
    await expect(avance.getByRole("status")).toHaveText("1 ruta lista para revisar. Ninguna se publicó.");
    expect(propuestas(api)).toEqual([expect.objectContaining({ salida: "posicion" }), expect.not.objectContaining({ salida: expect.anything() })]);
    await avance.getByRole("button", { name: "Cerrar el resumen" }).click();

    await abrirRuta(page, "Jorge Méndez");
    const ruta = page.getByTestId("ruta-elegida");
    api.responderProblema(PROPONER, problema("sin_base", 422), 1);
    await ruta.getByRole("radio", { name: "Bodega" }).click();
    // Los botones van debajo del texto: el aviso no se aplasta en la columna.
    expect((await ruta.getByTestId("error-ruta").boundingBox())?.height).toBeLessThan(220);
    await ruta.getByTestId("error-ruta").getByRole("button", { name: "Que decida Iris" }).click();
    await expect(ruta.getByTestId("error-ruta")).toHaveCount(0);
    await expect(ruta.getByRole("radio", { name: "Que decida Iris" })).toBeChecked();
});

test("M4 · la agenda falla: se dice con «Reintentar», nunca «Nadie tiene órdenes hoy», y «Armar» explica por qué no", async ({ page }) => {
    const api = await abrir(page, {}, (a) => {
        a.rutas.length = 0;
        a.responderProblema("/api/v1/agenda", problema("error_interno", 500), 1);
    });
    await pestana(page, /^Rutas/).click();
    const lista = page.getByRole("region", { name: "Rutas de hoy" });
    await expect(lista.getByRole("alert")).toContainText("No se pudo cargar las órdenes de hoy");
    await expect(lista).not.toContainText("Nadie tiene órdenes hoy");
    const armar = page.getByRole("button", { name: "Armar las rutas de hoy" });
    await expect(armar).toBeDisabled();
    await expect(armar).toHaveAccessibleDescription("No se pudieron leer las órdenes de hoy.");
    await sinScroll(page);
    await lista.getByRole("button", { name: "Reintentar" }).click();
    await expect(lista.locator(`[data-sin-ruta="${JORGE}"]`)).toBeVisible();
    await expect(armar).toBeEnabled();
    expect(api.rutas).toHaveLength(0);
});

test("M4 · sin «agenda.ver» no se afirma que nadie tiene órdenes", async ({ page }) => {
    await abrir(page, { sinPermisos: ["agenda.ver"] }, (a) => {
        a.rutas.length = 0;
    });
    await pestana(page, /^Rutas/).click();
    await expect(page.getByRole("region", { name: "Rutas de hoy" })).toContainText("hace falta el permiso «agenda.ver»");
    await expect(page.getByRole("button", { name: "Armar las rutas de hoy" })).toBeDisabled();
    await expect(page.getByText("Nadie tiene órdenes hoy")).toHaveCount(0);
});

test("B1 · con paradas fuera del alcance no se ofrece proponer ni cambiar la salida", async ({ page }) => {
    await abrir(page);
    await verRutas(page);
    await abrirRuta(page, "Jorge Méndez");
    const ruta = page.getByTestId("ruta-elegida");
    await expect(ruta.getByTestId("ruta-desactualizada")).toBeVisible();
    await expect(ruta.getByRole("button", { name: /proponer/i })).toHaveCount(0);
    await expect(ruta.getByTestId("sale-de")).toHaveCount(0);
    await expect(ruta.getByRole("button", { name: "Publicar al técnico" })).toBeDisabled();
});

test("B3 · un aviso durante la lectura del detalle no se pierde", async ({ page }) => {
    const vivo = await simularVivo(page);
    const api = await abrir(page, {}, sanear);
    const r = rutaDe(api, JORGE);
    let soltar: (() => void) | undefined;
    let n = 0;
    await page.route(`**${DETALLE(r.id)}`, async (route) => {
        if (n++ > 0) return route.fallback();
        // La primera lectura sale con lo de antes y llega después del aviso.
        const vieja = structuredClone(r);
        await new Promise<void>((resolver) => (soltar = resolver));
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(vieja) });
    });
    await verRutas(page);
    await abrirRuta(page, "Jorge Méndez");
    await expect.poll(() => n).toBe(1);
    const antes = cuantas(api, RUTAS);
    Object.assign(r.paradas?.[0] ?? {}, { llegadaReal: r.saleEn, direccion: "Dirección nueva" });
    // Sin versión nueva: solo el aviso dice que hay que volver a leer (una llegada no cambia la versión).
    Object.assign(r, { distanciaOriginalM: r.distanciaM + 9_000 });
    await vivo.avisar("rutas");
    await expect.poll(() => cuantas(api, RUTAS)).toBeGreaterThan(antes);
    // Tiempo de sobra para una relectura que no esperara a la primera: llegaría antes y se perdería.
    await page.waitForTimeout(1_000);
    expect(n).toBe(1);
    soltar?.();
    await expect(page.getByTestId("ahorro")).toContainText("Ahorra 9,0 km");
});

test("B4 · si «Recargar» falla, se dice y se puede reintentar", async ({ page }) => {
    const api = await abrir(page, {}, sanear);
    await verRutas(page);
    await abrirRuta(page, "Jorge Méndez");
    const ruta = page.getByTestId("ruta-elegida");
    api.responderProblema(PROPONER, problema("conflicto_version", 409), 1);
    await ruta.getByRole("radio", { name: "Bodega" }).click();
    const error = ruta.getByTestId("error-ruta");
    api.responderProblema(RUTAS, problema("error_interno", 500), 1, { exacta: true });
    Object.assign(rutaDe(api, JORGE), { distanciaOriginalM: rutaDe(api, JORGE).distanciaM + 9_000, version: 8 });
    await error.getByRole("button", { name: "Recargar" }).click();
    await expect(error).toContainText("No se pudo recargar la ruta");
    await error.getByRole("button", { name: "Reintentar" }).click();
    await expect(error).toHaveCount(0);
    await expect(ruta.getByTestId("ahorro")).toContainText("Ahorra 9,0 km");
    await ruta.getByRole("radio", { name: "Bodega" }).click();
    await expect.poll(() => propuestas(api).at(-1)).toMatchObject({ version: 8, salida: "base" });
});

test("B5 · «Detener» mientras lee las rutas de un técnico: ya no propone", async ({ page }) => {
    const api = await abrir(page, {}, sanear);
    await verRutas(page);
    let soltar: (() => void) | undefined;
    await page.route(/\/api\/v1\/rutas\?.*tecnicoId=/, async (route) => {
        await new Promise<void>((resolver) => (soltar = resolver));
        await route.fallback();
    });
    await page.getByRole("button", { name: "Armar las rutas de hoy" }).click();
    const avance = page.getByTestId("avance-armar");
    await expect.poll(() => soltar !== undefined).toBe(true);
    await avance.getByRole("button", { name: "Detener" }).click();
    soltar?.();
    await expect(avance.getByRole("status")).toContainText("No se armó ninguna ruta, se detuvo en 0 de 2");
    expect(propuestas(api)).toHaveLength(0);
});

/**
 * Abre el Mapa en Cable Norte y retiene la relectura de las rutas del técnico y, al cambiar de empresa,
 * `GET /yo`: el rato en que la cabecera ya es la nueva y la pantalla todavía es la vieja.
 */
async function conRelecturaRetenida(page: Page) {
    const api = await simularApi(page, { despacho: true, empresas: EMPRESAS });
    sanear(api);
    await simularTeselas(page);
    await page.goto("/mapa");
    await page.getByRole("list", { name: "Empresas" }).getByRole("button", { name: "Cable Norte" }).click();
    await verRutas(page);
    const espera: { rutas?: () => void; yo?: () => void } = {};
    await page.route(/\/api\/v1\/rutas\?.*tecnicoId=/, async (route) => {
        await new Promise<void>((resolver) => (espera.rutas = resolver));
        await route.fallback();
    });
    return {
        api,
        relecturaPedida: () => expect.poll(() => espera.rutas !== undefined).toBe(true),
        /** Elige Fibra Sur con `/yo` retenido y suelta la relectura antes que él. */
        async cambiarDeEmpresa() {
            await page.route("**/api/v1/yo", async (route) => {
                await new Promise<void>((resolver) => (espera.yo = resolver));
                await route.fallback();
            });
            await elegirOpcion(await selectorEmpresa(page), { label: "Fibra Sur" });
            await expect.poll(() => espera.yo !== undefined).toBe(true);
            const leida = page.waitForResponse((r) => /\/rutas\?.*tecnicoId=/.test(r.url()));
            espera.rutas?.();
            await leida;
            await page.waitForTimeout(500);
        },
        soltarYo: async () => {
            espera.yo?.();
            await expect.poll(() => api.peticiones.filter((p) => p.ruta === RUTAS).at(-1)?.empresa).toBe("20");
        },
    };
}

test("B5 · cambiar de empresa a mitad de «Armar»: ninguna propuesta, aunque la pantalla siga montada", async ({ page }) => {
    const e = await conRelecturaRetenida(page);
    await page.getByRole("button", { name: "Armar las rutas de hoy" }).click();
    await e.relecturaPedida();
    await e.cambiarDeEmpresa();
    await expect(page.getByTestId("avance-armar").getByRole("status")).toContainText("se detuvo en 0 de 2");
    expect(propuestas(e.api)).toHaveLength(0);
    await e.soltarYo();
    expect(propuestas(e.api)).toHaveLength(0);
});

test("cambiar de empresa mientras se relee antes de proponer: nada se escribe en la otra", async ({ page }) => {
    const e = await conRelecturaRetenida(page);
    await abrirRuta(page, "Jorge Méndez");
    const ruta = page.getByTestId("ruta-elegida");
    await ruta.getByRole("radio", { name: "Bodega" }).click();
    await e.relecturaPedida();
    await e.cambiarDeEmpresa();
    expect(propuestas(e.api)).toHaveLength(0);
    // La pantalla vieja sigue a la vista hasta que responda /yo: publicar desde ella tampoco sale.
    await cerrarMenu(page);
    await ruta.getByRole("button", { name: "Publicar al técnico" }).click();
    await page.waitForTimeout(500);
    expect(e.api.peticiones.filter((p) => p.metodo === "POST" && p.ruta.startsWith(RUTAS))).toHaveLength(0);
    await e.soltarYo();
    expect(e.api.peticiones.filter((p) => p.metodo === "POST" && p.ruta.startsWith(RUTAS))).toHaveLength(0);
});

test("cambiar de empresa con un borrador ordenado a mano: ni siquiera pregunta", async ({ page }) => {
    const e = await conRelecturaRetenida(page);
    Object.assign(rutaDe(e.api, JORGE), { modo: "manual" });
    await abrirRuta(page, "Jorge Méndez");
    await page.getByTestId("ruta-elegida").getByRole("button", { name: /^Acciones de la ruta/ }).click();
    await page.getByRole("menuitem", { name: "Que la ordene Iris" }).click();
    await e.relecturaPedida();
    await e.cambiarDeEmpresa();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    expect(propuestas(e.api)).toHaveLength(0);
});

test("B7 · quitar y guardar el punto de partida llevan claves distintas, y siempre hay «Cancelar»", async ({ page }) => {
    const api = await abrir(page, {}, (a) => {
        const t = a.equipo.tecnicos.find((x) => x.usuarioId === JORGE);
        Object.assign(t ?? {}, { baseLat: 14.61, baseLon: -90.52 });
    });
    await page.goto("/tecnicos/22");
    await page.getByRole("button", { name: "Cambiar", exact: true }).click();
    const dialogo = page.getByRole("dialog", { name: "De dónde sale Jorge Méndez" });
    await expect(dialogo.getByRole("button", { name: "Cancelar" })).toBeVisible();
    const EDITAR = "/api/v1/tecnicos/22/editar";
    // El primer intento de quitarlo no tiene respuesta clara (503): su clave se conserva…
    api.responderProblema(EDITAR, problema("no_disponible", 503), 2);
    await dialogo.getByRole("button", { name: "Quitarlo" }).click();
    await expect(dialogo.getByRole("alert")).toBeVisible();
    await expect(dialogo.getByTestId("elegir-punto")).toHaveAttribute("data-listo", "si", { timeout: 20_000 });
    await dialogo.getByTestId("elegir-punto").click({ position: { x: 60, y: 60 } });
    await dialogo.getByRole("button", { name: "Guardar aquí" }).click();
    await expect.poll(() => cuantas(api, EDITAR, "POST")).toBe(2);
    await dialogo.getByRole("button", { name: "Quitarlo" }).click();
    await expect(dialogo).toHaveCount(0);
    const [a, b, c] = api.peticiones.filter((p) => p.ruta === EDITAR).map((p) => p.idempotencia);
    // …y guardar, que manda otro cuerpo, no la usa.
    expect(b).not.toBe(a);
    expect(c).toBe(a);
});

test("B8 · el foco entra a la ruta, pasa a las paradas al ampliar y vuelve a la fila", async ({ page }, info) => {
    await abrir(page, {}, sanear);
    await verRutas(page);
    await abrirRuta(page, "Jorge Méndez");
    const ruta = page.getByTestId("ruta-elegida");
    await expect(ruta).toBeFocused();
    await expect(ruta.getByTestId("ahorro")).toBeVisible();
    await expect(ruta).toBeFocused();
    if (esTelefono(info)) {
        await ruta.getByRole("button", { name: "Paradas" }).click();
        await expect(ruta.getByRole("list", { name: "Paradas" })).toBeFocused();
    }
    await ruta.getByRole("button", { name: "Volver a las rutas" }).click();
    await expect(page.getByRole("button", { name: "Ver la ruta de Jorge Méndez" })).toBeFocused();
});

test("B9 · al pasar la medianoche de Guatemala no quedan rutas de ayer", async ({ page }) => {
    const hoy = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Guatemala" }).format(new Date());
    await page.clock.install({ time: new Date(`${hoy}T23:58:30-06:00`) });
    const api = await abrir(page, {}, sanear);
    await verRutas(page);
    await expect(page.locator(`[data-ruta-tecnico="${JORGE}"]`)).toBeVisible();
    // La lectura del día nuevo tarda: mientras tanto tampoco se ve lo de ayer.
    await page.route(`**${RUTAS}?**`, () => undefined);
    await page.clock.runFor(120_000);
    await expect(page.locator("[data-ruta-tecnico]")).toHaveCount(0);
    await pestana(page, /^Rutas/).click();
    await expect(page.locator("[data-ruta-tecnico]")).toHaveCount(0);
    expect(api.rutas.length).toBeGreaterThan(0);
});

test("con menos movimiento el técnico se coloca directo", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const vivo = await simularVivo(page);
    const api = await abrir(page);
    await expect(page.getByTestId("en-vivo")).toBeVisible();
    const lucia = page.locator(`[data-marcador-tecnico="${LUCIA}"]`);
    const p = api.agenda.posiciones.find((q) => q.tecnicoId === LUCIA);
    if (!p) throw new Error("sin posición");
    // Cada cuadro en que el marcador está en un sitio distinto: con la preferencia, solo dos.
    await page.evaluate((id) => {
        const w = window as Window & { __sitios?: Set<string> };
        w.__sitios = new Set();
        const mirar = () => {
            const el = document.querySelector(`[data-marcador-tecnico="${id}"]`);
            if (el) w.__sitios?.add(String(Math.round(el.getBoundingClientRect().x)));
            requestAnimationFrame(mirar);
        };
        mirar();
    }, LUCIA);
    const x = (await lucia.boundingBox())?.x ?? 0;
    p.lon += 0.02;
    await vivo.avisar("posiciones");
    await expect.poll(async () => ((await lucia.boundingBox())?.x ?? 0) - x).toBeGreaterThan(5);
    // Lo que duraría el deslizamiento, y más: el que mira anota en su propio cuadro, después de moverse.
    await page.waitForTimeout(1_200);
    expect(await page.evaluate(() => (window as Window & { __sitios?: Set<string> }).__sitios?.size)).toBe(2);
});

test("solo lectura: ve las rutas sin acciones", async ({ page, context, baseURL }) => {
    await context.clearCookies();
    await conSesion(context, baseURL ?? "", CONSULTA.correo);
    await abrir(page, {}, sanear);
    await verRutas(page);
    await expect(page.getByRole("button", { name: "Armar las rutas de hoy" })).toHaveCount(0);
    await abrirRuta(page, "Jorge Méndez");
    const ruta = page.getByTestId("ruta-elegida");
    await expect(ruta.getByTestId("ahorro")).toBeVisible();
    await expect(ruta.getByRole("button", { name: /publicar|proponer|cambiar orden/i })).toHaveCount(0);
    await expect(ruta.getByTestId("sale-de")).toHaveCount(0);
});
