import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { ADMIN, CONSULTA, conSesion, EMPRESAS, simularApi, type ApiFalsa } from "./api-falsa";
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
        if (primera) Object.assign(primera, { prioridad: "alta", ventanaInicio: primera.llegadaEstimada, ventanaFin: primera.salidaEstimada });
    });
    await expect(pestana(page, /^Rutas\s*2$/)).toBeVisible();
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
    await expect(ruta.getByTestId("resumen-ruta")).toContainText("2 paradas · 08:00–15:00");
    await expect(ruta.getByRole("radio", { name: "Bodega" })).toBeChecked();
    await expect(page.locator("[data-marcador-parada]")).toHaveText(["1", "2"]);
    await expect(page.locator("[data-marcador-salida]")).toHaveAttribute("aria-label", "Sale de la bodega");
    await expect(page.locator('[data-marcador-parada="1"]')).toHaveAttribute("aria-label", "Parada 1 · OT-000041 · llega 08:00 · prioridad alta");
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
        ["ordenes_cambiaron", 409, "Las órdenes cambiaron mientras se calculaba"],
        ["conflicto_version", 409, "La ruta cambió mientras la veías"],
    ] as const;
    for (const [codigo, status, texto] of casos) {
        api.responderProblema(PROPONER, { type: `urn:iris:problema:${codigo}`, title: "x", status }, 1);
        await ruta.getByRole("radio", { name: "Donde está" }).click();
        await expect(error).toContainText(texto);
        // Un rechazo no mueve la elección: la ruta sigue saliendo de la bodega.
        await expect(ruta.getByRole("radio", { name: "Bodega" })).toBeChecked();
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

test("sin flujo se sondea cada 30 s; un 403 lo detiene y enseña el error", async ({ page }) => {
    await page.clock.install();
    const api = await abrir(page);
    await expect(page.getByTestId("sondeo")).toBeVisible();
    await expect(page.getByTestId("en-vivo")).toHaveCount(0);
    const antes = cuantas(api, ULTIMAS);
    await page.clock.fastForward("00:25");
    expect(cuantas(api, ULTIMAS)).toBe(antes);
    await page.clock.fastForward("00:10");
    await expect.poll(() => cuantas(api, ULTIMAS)).toBeGreaterThan(antes);

    const vivo = await simularVivo(page, 403);
    api.responderProblema(ULTIMAS, { type: "urn:iris:problema:prohibido", title: "Sin permiso", status: 403 }, 50);
    const alRecargar = cuantas(api, ULTIMAS);
    await page.reload();
    await expect(page.locator("#contenido").getByRole("alert")).toContainText("Sin permiso");
    // La lectura de entrar y la que enseña el error al detenerse; ni una más.
    await expect.poll(() => cuantas(api, ULTIMAS)).toBe(alRecargar + 2);
    const paradas = cuantas(api, ULTIMAS);
    await page.clock.fastForward("02:00");
    expect(cuantas(api, ULTIMAS)).toBe(paradas);
    expect(await vivo.empresas()).toHaveLength(1);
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
