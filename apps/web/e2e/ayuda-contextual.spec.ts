import path from "node:path";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { ADMIN, conSesion, simularApi } from "./api-falsa";
import { conSesionTecnico, simularApiCampo } from "./api-campo";

/*
 * Ayuda en contexto (pedido del PM, dic. 2026): el «?» del manual abre la sección de la pantalla
 * sin salir de ella. En escritorio, panel lateral sin telón a la derecha (la pantalla sigue a la
 * vista); en el teléfono, hoja que sube desde abajo. Título, buscador del manual y «Abrir el manual
 * completo». Escape y «Cerrar la ayuda» la cierran y el foco vuelve al «?»; cambiar de ruta también.
 * En /campo abre sin señal (el manual va en un pedazo del build que precachea el service worker).
 * En los 4 proyectos. Con IRIS_CAPTURAS_AYUDA=<carpeta> guarda las capturas para el PM.
 */

const carpeta = process.env.IRIS_CAPTURAS_AYUDA;

async function capturar(page: Page, info: TestInfo, que: string) {
    if (!carpeta) return;
    const tema = info.project.name.split("-")[1];
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(carpeta, `${que}-${page.viewportSize()?.width ?? 0}-${tema}.png`) });
}

const escritorio = (page: Page) => (page.viewportSize()?.width ?? 0) >= 640;
const ayuda = (page: Page) => page.locator('[data-slot="panel-ayuda"]');

/** Sin desplazamiento horizontal de la página. */
async function sinDesbordeHorizontal(page: Page) {
    const { ancho, visible } = await page.evaluate(() => ({ ancho: document.documentElement.scrollWidth, visible: document.documentElement.clientWidth }));
    expect(ancho).toBeLessThanOrEqual(visible);
}

/** Panel lateral sin telón (escritorio) u hoja inferior a pantalla casi completa (teléfono). */
async function formaSegunPantalla(page: Page) {
    const panel = ayuda(page);
    if (escritorio(page)) {
        await expect(panel).toHaveAttribute("aria-modal", "false");
        await expect(page.locator(".drawer__backdrop")).toHaveCount(0);
        const caja = await panel.boundingBox();
        const ancho = page.viewportSize()?.width ?? 0;
        // A la derecha, a 16 px del borde.
        expect(Math.round((caja?.x ?? 0) + (caja?.width ?? 0))).toBe(ancho - 16);
    } else {
        await expect(panel).toHaveAttribute("data-hoja", "inferior");
        const alto = page.viewportSize()?.height ?? 0;
        // Sube desde abajo (cuando termina de subir) y ocupa casi toda la pantalla.
        await expect.poll(async () => Math.round(((await panel.boundingBox())?.y ?? 0) + ((await panel.boundingBox())?.height ?? 0))).toBe(alto);
        expect((await panel.boundingBox())?.height ?? 0).toBeGreaterThan(alto * 0.85);
    }
}

test.describe("panel", () => {
    test.beforeEach(async ({ context, baseURL }) => {
        await conSesion(context, baseURL ?? "", ADMIN.correo);
    });

    test("el «?» abre la sección del manual sin salir; buscador, manual completo, Escape y foco de vuelta", async ({ page }, info) => {
        await simularApi(page, { despacho: true });
        await page.goto("/tickets");
        await expect(page.getByRole("heading", { name: "Tickets", exact: true })).toBeVisible();
        const boton = page.getByRole("button", { name: "Manual de esta pantalla" });
        await expect(boton).toHaveAttribute("aria-haspopup", "dialog");

        await boton.click();
        const panel = page.getByRole("dialog", { name: "Ayuda: Bandeja de tickets" });
        await expect(panel).toBeVisible();
        await expect(page).toHaveURL(/\/tickets$/);
        await expect(panel.getByRole("heading", { name: "Bandeja de tickets" })).toBeVisible();
        await expect(panel.getByRole("heading", { level: 2, name: "Para qué sirve" })).toBeVisible();
        await expect(panel.getByRole("searchbox", { name: "Buscar en el manual" })).toBeVisible();
        await expect(panel.getByRole("link", { name: "Abrir el manual completo" })).toHaveAttribute("href", "/manual/tickets/lista");
        await formaSegunPantalla(page);
        await sinDesbordeHorizontal(page);
        // Sin telón, la pantalla sigue a la vista.
        if (escritorio(page)) await expect(page.getByRole("heading", { name: "Tickets", exact: true })).toBeVisible();
        await capturar(page, info, "ayuda-panel");

        // El buscador abre otra sección dentro del mismo panel; «Volver» regresa a la de la pantalla.
        await panel.getByRole("searchbox", { name: "Buscar en el manual" }).fill("firma del cliente");
        await panel.getByRole("list", { name: "Resultados de la búsqueda" }).getByRole("link", { name: "Firma del cliente y cierre", exact: true }).click();
        await expect(page.getByRole("dialog", { name: "Ayuda: Firma del cliente y cierre" })).toBeVisible();
        await expect(page).toHaveURL(/\/tickets$/);
        await page.getByRole("button", { name: "Volver a la ayuda de esta pantalla" }).click();
        await expect(page.getByRole("dialog", { name: "Ayuda: Bandeja de tickets" })).toBeVisible();

        // Escape la cierra y el foco vuelve al «?».
        await page.keyboard.press("Escape");
        await expect(ayuda(page)).toHaveCount(0);
        await expect(boton).toBeFocused();

        // «Cerrar la ayuda» también.
        await boton.click();
        await page.getByRole("button", { name: "Cerrar la ayuda" }).click();
        await expect(ayuda(page)).toHaveCount(0);
        await expect(boton).toBeFocused();

        // «Abrir el manual completo» lleva a la página de siempre.
        await boton.click();
        await page.getByRole("link", { name: "Abrir el manual completo" }).click();
        await expect(page).toHaveURL(/\/manual\/tickets\/lista$/);
        await expect(page.getByRole("heading", { level: 1, name: "Bandeja de tickets" })).toBeVisible();
    });

    test("al cambiar de ruta se cierra (escritorio: la pantalla de atrás sigue usable)", async ({ page }) => {
        test.skip(!escritorio(page), "En el teléfono la hoja tapa la pantalla: se cierra antes de navegar.");
        await simularApi(page, { despacho: true });
        await page.goto("/tickets");
        await page.getByRole("button", { name: "Manual de esta pantalla" }).click();
        await expect(page.getByRole("dialog", { name: "Ayuda: Bandeja de tickets" })).toBeVisible();
        await page.getByRole("link", { name: "Iris, inicio" }).click();
        await expect(page.getByRole("heading", { name: "Hola, Ana" })).toBeVisible();
        await expect(ayuda(page)).toHaveCount(0);
    });

    test("si la sección no carga: error visible con «Reintentar»", async ({ page }) => {
        await simularApi(page, { despacho: true });
        await page.goto("/tickets");
        await expect(page.getByRole("heading", { name: "Tickets", exact: true })).toBeVisible();
        // El manual es un pedazo aparte del build: sin él, la ayuda lo dice.
        await page.route("**/_next/static/chunks/**", (ruta) => ruta.abort());
        await page.getByRole("button", { name: "Manual de esta pantalla" }).click();
        const panel = ayuda(page);
        await expect(panel.getByRole("alert")).toContainText("No se pudo cargar la ayuda");
        await expect(panel.getByRole("link", { name: "Abrir el manual completo" })).toHaveAttribute("href", "/manual/tickets/lista");
        await page.unroute("**/_next/static/chunks/**");
        await panel.getByRole("button", { name: "Reintentar" }).click();
        await expect(page.getByRole("dialog", { name: "Ayuda: Bandeja de tickets" })).toBeVisible();
        await expect(panel.getByRole("alert")).toHaveCount(0);
    });
});

test.describe("app del técnico", () => {
    test.beforeEach(async ({ context, baseURL }) => {
        await conSesionTecnico(context, baseURL ?? "");
    });

    test("el «?» de Hoy abre su ayuda, también sin señal", async ({ page }, info) => {
        const api = await simularApiCampo(page);
        await page.goto("/campo");
        await expect(page.getByRole("link", { name: /OT-000101/ })).toBeVisible();
        // El service worker de /campo activo y al mando (guarda el manual para leerlo sin señal).
        await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration("/campo"))?.active?.state === "activated");
        if (!(await page.evaluate(() => navigator.serviceWorker.controller !== null))) {
            await page.reload();
            await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
        }
        await expect(page.getByRole("link", { name: /OT-000101/ })).toBeVisible();

        api.sinRed = true;
        await page.context().setOffline(true);
        const boton = page.locator('[data-slot="encabezado-campo"]').getByRole("button", { name: "Manual de esta pantalla" });
        await boton.click();
        const panel = page.getByRole("dialog", { name: "Ayuda: Hoy" });
        await expect(panel).toBeVisible();
        await expect(panel.getByRole("heading", { level: 2, name: "Para qué sirve" })).toBeVisible();
        await expect(panel.getByRole("link", { name: "Abrir el manual completo" })).toHaveAttribute("href", "/campo/manual/hoy");
        await expect(panel.getByRole("alert")).toHaveCount(0);
        await formaSegunPantalla(page);
        await sinDesbordeHorizontal(page);
        await capturar(page, info, "ayuda-campo");

        // El buscador busca en la sección de la app del técnico, sin señal.
        await panel.getByRole("searchbox", { name: "Buscar en el manual" }).fill("sin senal");
        await panel.getByRole("list", { name: "Resultados de la búsqueda" }).getByRole("link", { name: "Trabajar sin señal", exact: true }).click();
        await expect(page.getByRole("dialog", { name: "Ayuda: Trabajar sin señal" })).toBeVisible();

        await page.getByRole("button", { name: "Cerrar la ayuda" }).click();
        await expect(ayuda(page)).toHaveCount(0);
        await expect(boton).toBeFocused();
        await page.context().setOffline(false);
        api.sinRed = false;
    });
});
