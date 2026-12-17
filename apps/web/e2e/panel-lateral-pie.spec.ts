import { expect, test, type Locator, type Page } from "@playwright/test";
import { ADMIN, conSesion, simularApi } from "./api-falsa";

/*
 * Panel lateral con formulario (pedido del PM, dic. 2026: «los botones quedan hasta abajo y no
 * fijos»): el encabezado y el pie de acciones quedan fijos y solo el cuerpo se desplaza, en
 * escritorio y teléfono, sin hacer scroll para ver «Guardar» y sin desbordar la página.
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
    await expect(panel.getByLabel("Notas")).not.toBeInViewport();
    const cuerpo = await soloElCuerpoSeDesplaza(page, panel);

    // Al bajar hasta el final, el título y «Guardar» siguen en su lugar.
    const antes = await guardar.boundingBox();
    await cuerpo.evaluate((n) => n.scrollTo({ top: n.scrollHeight }));
    await expect(panel.getByLabel("Notas")).toBeInViewport();
    const despues = await guardar.boundingBox();
    expect(Math.abs((despues?.y ?? 0) - (antes?.y ?? 0))).toBeLessThan(1);
    await enLaVentana(page, titulo);
    // Lo último del formulario no queda tapado por el pie.
    const notas = await panel.getByLabel("Notas").boundingBox();
    expect((notas?.y ?? 0) + (notas?.height ?? 0)).toBeLessThanOrEqual(despues?.y ?? 0);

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
    await page.getByRole("group", { name: "Acciones de la orden" }).getByRole("button", { name: "Programar" }).click();
    const panel = page.getByRole("dialog", { name: "Programar visita" });
    await entro(page, panel);
    await enLaVentana(page, panel.getByRole("button", { name: "Programar" }));
    await enLaVentana(page, panel.getByRole("button", { name: "Volver" }));
    // En el teléfono el formulario no cabe y se desplaza; en escritorio puede caber entero.
    await soloElCuerpoSeDesplaza(page, panel, test.info().project.name.startsWith("telefono"));
});
