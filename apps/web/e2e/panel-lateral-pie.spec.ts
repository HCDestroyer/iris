import { expect, test, type Locator, type Page } from "@playwright/test";
import { simularAccesos } from "./api-accesos";
import { ADMIN, CON_MFA, ELENA, LECTOR, conSesion, simularApi } from "./api-falsa";
import { simularUsuarios } from "./api-usuarios";
import { AHORA_CONV } from "./datos-conversaciones";

/*
 * Panel lateral con formulario (pedido del PM, dic. 2026: «los botones quedan hasta abajo y no
 * fijos»; luego «debe seguir el diseño, tipo isla»): el encabezado queda fijo, solo el cuerpo se
 * desplaza y las acciones van en la isla flotante, a la vista sin hacer scroll, en escritorio y
 * teléfono y sin desbordar la página. También la isla de guardar de los formularios en página.
 */

/** El elemento está entero dentro de la ventana. */
async function enLaVentana(page: Page, elemento: Locator) {
    const caja = await elemento.boundingBox();
    const vista = page.viewportSize();
    expect(caja).not.toBeNull();
    expect(vista).not.toBeNull();
    if (!caja || !vista) return;
    expect(caja.y).toBeGreaterThanOrEqual(0);
    expect(caja.y + caja.height).toBeLessThanOrEqual(vista.height + 0.5);
    expect(caja.x).toBeGreaterThanOrEqual(0);
    expect(caja.x + caja.width).toBeLessThanOrEqual(vista.width + 0.5);
}

/**
 * Guardia de la isla `sticky` (causa raíz que encontró Argos en su isla): un ancestro con `overflow`
 * distinto de `visible` (aunque solo recorte, como una tarjeta con `overflow: hidden`) se vuelve el
 * contenedor del `sticky` y la isla se queda al final del contenido. Entre la isla y el cuerpo que se
 * desplaza no puede haber ninguno, y la isla tiene que caber en la ventana al 0, al 50 y al 100 %.
 */
async function islaPegadaAlDesplazar(page: Page, panel: Locator, isla: Locator) {
    const cuerpo = panel.locator('[data-slot="hoja-cuerpo"]');
    const recortan = await isla.evaluate((n) => {
        const malos: string[] = [];
        for (let e = n.parentElement; e && e.getAttribute("data-slot") !== "hoja-cuerpo"; e = e.parentElement) {
            const c = getComputedStyle(e);
            if (c.overflowX !== "visible" || c.overflowY !== "visible") malos.push(`${e.tagName.toLowerCase()} (${c.overflowX}/${c.overflowY})`);
        }
        return malos;
    });
    expect(recortan, "ningún ancestro recorta entre la isla y el cuerpo").toEqual([]);
    const medidas = await cuerpo.evaluate((n) => ({ alto: n.scrollHeight, visible: n.clientHeight }));
    expect(medidas.alto, "el contenido desborda").toBeGreaterThan(medidas.visible);
    for (const fraccion of [0, 0.5, 1]) {
        await cuerpo.evaluate((n, f) => n.scrollTo({ top: (n.scrollHeight - n.clientHeight) * f }), fraccion);
        await enLaVentana(page, isla);
    }
}

/** Espera a que el panel termine de entrar (se desliza desde la derecha). */
async function entro(page: Page, panel: Locator) {
    await expect(panel).toBeVisible();
    const ancho = page.viewportSize()?.width ?? 0;
    await expect.poll(async () => {
        const caja = await panel.boundingBox();
        return caja ? caja.x + caja.width : Number.POSITIVE_INFINITY;
    }).toBeLessThanOrEqual(ancho + 0.5);
}

/** El cuerpo es el que se desplaza; el panel no, y la página tampoco se ensancha. */
async function soloElCuerpoSeDesplaza(page: Page, panel: Locator, desborda = true) {
    const cuerpo = panel.locator('[data-slot="hoja-cuerpo"]');
    const medidas = await cuerpo.evaluate((n) => ({ alto: n.scrollHeight, visible: n.clientHeight, overflow: getComputedStyle(n).overflowY }));
    expect(medidas.overflow).toBe("auto");
    if (desborda) expect(medidas.alto).toBeGreaterThan(medidas.visible);
    const dialogo = await panel.evaluate((n) => ({ alto: n.scrollHeight, visible: n.clientHeight }));
    expect(dialogo.alto).toBeLessThanOrEqual(dialogo.visible + 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    return cuerpo;
}

test("formulario largo: «Guardar» se ve sin desplazar y queda fijo al desplazar el cuerpo", async ({ page, context, baseURL }) => {
    await simularApi(page);
    await conSesion(context, baseURL ?? "", ADMIN.correo);
    await page.goto("/demo-ui/panel-lateral");
    await page.getByRole("button", { name: "Abrir panel lateral" }).click();
    const panel = page.getByRole("dialog", { name: "Registrar visita" });
    await entro(page, panel);
    const guardar = panel.getByRole("button", { name: "Guardar" });
    const titulo = panel.getByRole("heading", { name: "Registrar visita" });

    await enLaVentana(page, guardar);
    await enLaVentana(page, panel.getByRole("button", { name: "Volver" }));
    // Isla: separada de los bordes del panel, con esquinas redondeadas y sombra.
    const isla = panel.locator('[data-slot="dialogo-pie"]');
    const cajaIsla = await isla.boundingBox();
    const cajaPanel = await panel.boundingBox();
    expect((cajaIsla?.x ?? 0) - (cajaPanel?.x ?? 0)).toBeGreaterThanOrEqual(8);
    expect((cajaPanel?.x ?? 0) + (cajaPanel?.width ?? 0) - (cajaIsla?.x ?? 0) - (cajaIsla?.width ?? 0)).toBeGreaterThanOrEqual(8);
    expect((cajaPanel?.y ?? 0) + (cajaPanel?.height ?? 0) - (cajaIsla?.y ?? 0) - (cajaIsla?.height ?? 0)).toBeGreaterThanOrEqual(8);
    const estilo = await isla.evaluate((n) => ({ radio: Number.parseFloat(getComputedStyle(n).borderTopLeftRadius), sombra: getComputedStyle(n).boxShadow }));
    expect(estilo.radio).toBeGreaterThanOrEqual(16);
    expect(estilo.sombra).not.toBe("none");
    await expect(panel.getByLabel("Notas")).not.toBeInViewport();
    const cuerpo = await soloElCuerpoSeDesplaza(page, panel);
    await islaPegadaAlDesplazar(page, panel, isla);
    await cuerpo.evaluate((n) => n.scrollTo({ top: 0 }));

    // Al bajar hasta el final, el título y «Guardar» siguen en su lugar.
    const antes = await guardar.boundingBox();
    await cuerpo.evaluate((n) => n.scrollTo({ top: n.scrollHeight }));
    await expect(panel.getByLabel("Notas")).toBeInViewport();
    const despues = await guardar.boundingBox();
    expect(Math.abs((despues?.y ?? 0) - (antes?.y ?? 0))).toBeLessThan(1);
    await enLaVentana(page, titulo);
    // Lo último del formulario no queda tapado por la isla.
    const notas = await panel.getByLabel("Notas").boundingBox();
    expect((notas?.y ?? 0) + (notas?.height ?? 0)).toBeLessThanOrEqual((await isla.boundingBox())?.y ?? 0);

    // El pie sigue dentro del formulario: «Guardar» lo envía.
    await guardar.click();
    await expect(panel).toHaveCount(0);
    await expect(page.getByRole("status")).toHaveText("Formulario enviado");
});

test("orden: el panel «Programar visita» deja «Programar» a la vista en una ventana baja", async ({ page, context, baseURL }) => {
    const vista = page.viewportSize();
    await page.setViewportSize({ width: vista?.width ?? 390, height: 380 });
    await simularApi(page);
    await conSesion(context, baseURL ?? "", ADMIN.correo);
    await page.goto("/ordenes/2");
    await page.getByRole("button", { name: "Programar visita", exact: true }).filter({ visible: true }).first().click();
    const panel = page.getByRole("dialog", { name: "Programar visita" });
    await entro(page, panel);
    await enLaVentana(page, panel.getByRole("button", { name: "Programar", exact: true }));
    await enLaVentana(page, panel.getByRole("button", { name: "Volver" }));
    // En el teléfono el formulario no cabe y se desplaza; en escritorio puede caber entero.
    const telefono = test.info().project.name.startsWith("telefono");
    await soloElCuerpoSeDesplaza(page, panel, telefono);
    if (telefono) await islaPegadaAlDesplazar(page, panel, panel.locator('[data-slot="dialogo-pie"]'));
});

/*
 * Teclado virtual emulado: Playwright no abre uno, así que se cambia `window.visualViewport` (antes
 * de cargar la página: React Aria lo lee al importar) por uno que se puede achicar. Es lo que hace
 * Chrome en Android sin `interactive-widget`: el viewport visual se encoge y el de diseño no.
 */
async function conTecladoEmulado(page: Page) {
    await page.addInitScript(() => {
        const vista = new EventTarget() as EventTarget & Record<string, number>;
        Object.assign(vista, { width: window.innerWidth, height: window.innerHeight, scale: 1, offsetTop: 0, offsetLeft: 0, pageTop: 0, pageLeft: 0 });
        Object.defineProperty(window, "visualViewport", { configurable: true, get: () => vista });
        (window as unknown as { tecladoEmulado: (alto: number) => void }).tecladoEmulado = (alto: number) => {
            vista.height = window.innerHeight - alto;
            vista.dispatchEvent(new Event("resize"));
        };
    });
}

const abrirTeclado = (page: Page, alto: number) => page.evaluate((a) => (window as unknown as { tecladoEmulado: (alto: number) => void }).tecladoEmulado(a), alto);

test("teléfono con el teclado abierto: la hoja se acorta y «Guardar» queda encima del teclado", async ({ page, context, baseURL }, info) => {
    test.skip(!info.project.name.startsWith("telefono"), "El teclado virtual es del teléfono.");
    await conTecladoEmulado(page);
    await simularApi(page);
    await conSesion(context, baseURL ?? "", ADMIN.correo);
    await page.goto("/demo-ui/panel-lateral");
    await page.getByRole("button", { name: "Abrir panel lateral" }).click();
    const panel = page.getByRole("dialog", { name: "Registrar visita" });
    await entro(page, panel);
    await panel.getByLabel("Cliente").focus();
    const visible = (page.viewportSize()?.height ?? 844) - 336;
    await abrirTeclado(page, 336);
    const guardar = panel.getByRole("button", { name: "Guardar" });
    await expect.poll(async () => {
        const caja = await guardar.boundingBox();
        return caja ? caja.y + caja.height : Number.POSITIVE_INFINITY;
    }).toBeLessThanOrEqual(visible);
    await expect(panel.getByRole("heading", { name: "Registrar visita" })).toBeInViewport();
    await soloElCuerpoSeDesplaza(page, panel);
});

test("teléfono con el teclado abierto: la barra de navegación no sube sobre el compositor ni sobre el buscador", async ({ page, context, baseURL }, info) => {
    test.skip(!info.project.name.startsWith("telefono"), "El teclado virtual es del teléfono.");
    await page.clock.setFixedTime(new Date(AHORA_CONV));
    await conTecladoEmulado(page);
    await simularApi(page);
    await conSesion(context, baseURL ?? "", ADMIN.correo);
    // Sin `interactive-widget=resizes-content` fuera de la app de campo: el teclado no encoge la
    // ventana ni sube lo fijo abajo (barra de navegación, barra de acción, acción fija).
    for (const [ruta, campo] of [
        ["/conversaciones?c=41", page.getByRole("textbox", { name: /Mensaje para|Nota interna/ })],
        ["/tickets", page.getByRole("searchbox", { name: "Buscar" })],
    ] as const) {
        await page.goto(ruta);
        await expect(campo).toBeVisible();
        expect(await page.locator('meta[name="viewport"]').getAttribute("content")).not.toContain("interactive-widget");
        const barra = page.locator('[data-slot="barra-navegacion"]').filter({ visible: true });
        const antes = (await barra.count()) > 0 ? await barra.first().boundingBox() : null;
        const altoCampo = (await campo.boundingBox())?.height ?? 0;
        await campo.focus();
        await abrirTeclado(page, 336);
        await page.waitForTimeout(150);
        if (antes) expect((await barra.first().boundingBox())?.y).toBe(antes.y);
        // El campo no pierde altura.
        expect((await campo.boundingBox())?.height).toBe(altoCampo);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
        await abrirTeclado(page, 0);
    }
});

/*
 * Formularios en página (`FormularioPagina`): con cambios, «Descartar / Guardar» van en la isla
 * dinámica, fija abajo y a la vista sin bajar, aunque el formulario sea más largo que la pantalla.
 */
test.describe("isla de guardar de los formularios en página", () => {
    for (const ruta of ["/usuarios/1/editar", "/tecnicos/21/editar", "/administracion/horarios/nuevo", "/tickets/nuevo", "/ordenes/nueva", "/conversaciones/41/boleta"]) {
        test(`${ruta}: la isla flota a la vista sin desplazar`, async ({ page, context, baseURL }) => {
            await simularApi(page, { despacho: true });
            await simularAccesos(page, [ADMIN, CON_MFA, LECTOR, ELENA]);
            await simularUsuarios(page);
            await conSesion(context, baseURL ?? "", ADMIN.correo);
            await page.goto(ruta);
            const formulario = page.locator('[data-slot="formulario-pagina"] form');
            const campo = formulario.locator('input[type="text"]:not([readonly]):not([disabled]), textarea:not([readonly]):not([disabled])').filter({ visible: true }).first();
            await campo.click();
            await campo.pressSequentially("x");
            const isla = page.locator('[data-slot="isla-dinamica-capsula"]');
            await expect(isla).toBeVisible();
            await expect(isla.getByRole("button", { name: /Guardar|Crear|Registrar|Enviar/ }).first()).toBeVisible();
            // Termina de entrar (la isla aparece con una animación corta).
            await isla.evaluate((n) => Promise.all(n.getAnimations({ subtree: true }).map((a) => a.finished)));
            await enLaVentana(page, isla);
            // Fija: al desplazar la página hasta el final no se mueve.
            const antes = await isla.boundingBox();
            await page.evaluate(() => {
                for (const n of [document.scrollingElement, ...document.querySelectorAll("main, [data-slot=marco-panel] *")]) {
                    if (n instanceof HTMLElement && n.scrollHeight > n.clientHeight + 1) n.scrollTop = n.scrollHeight;
                }
            });
            await expect.poll(async () => Math.abs(((await isla.boundingBox())?.y ?? 0) - (antes?.y ?? 0))).toBeLessThan(1);
            expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
        });
    }
});
