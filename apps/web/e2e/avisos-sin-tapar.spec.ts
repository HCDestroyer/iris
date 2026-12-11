import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { EMPRESAS, conSesion, simularApi } from "./api-falsa";
import { buscarSugerencias, elegirSugerencia } from "./controles";

/*
 * Los avisos emergentes (`avisar`) nunca tapan las acciones de la página: en el teléfono, ni la barra
 * de acción (`PanelBarraAccion` / `AccionFija`) ni la barra de navegación; en escritorio, ni la
 * franja de la ficha, ni la barra de guardar al pie, ni la isla dinámica. Se mide la caja de cada
 * aviso contra las piezas marcadas (`data-avisos-evitar`) y se comprueba que los botones de esas
 * piezas siguen recibiendo el toque. En los 4 proyectos (1280 y 390 px, claro y oscuro). Con
 * AVISOS_CAPTURAS=<carpeta> guarda capturas.
 */

const carpeta = process.env.AVISOS_CAPTURAS;
async function capturar(page: Page, que: string) {
    if (!carpeta) return;
    const [dispositivo, tema] = test.info().project.name.split("-");
    await page.screenshot({ path: path.join(carpeta, `${que}-${dispositivo}-${tema}.png`) });
}

const aviso = (page: Page) => page.locator('[data-region="avisos-emergentes"] [data-slot="toast"]').first();

/** Espera a que el aviso deje de moverse (entra con animación y la región se corre). */
async function avisoQuieto(page: Page): Promise<{ x: number; y: number; width: number; height: number }> {
    let anterior = "";
    await expect
        .poll(
            async () => {
                const caja = await aviso(page).boundingBox();
                const ahora = JSON.stringify(caja);
                const quieto = caja !== null && ahora === anterior;
                anterior = ahora;
                return quieto;
            },
            { intervals: [400] },
        )
        .toBe(true);
    const caja = await aviso(page).boundingBox();
    if (!caja) throw new Error("sin aviso");
    return caja;
}

/** El aviso no se cruza con ninguna pieza marcada a la vista. */
async function sinCruces(page: Page) {
    const a = await avisoQuieto(page);
    const alto = page.viewportSize()?.height ?? 0;
    expect(a.y, "el aviso queda dentro de la pantalla").toBeGreaterThanOrEqual(0);
    expect(a.y + a.height).toBeLessThanOrEqual(alto);
    const piezas = await page.locator("[data-avisos-evitar]").evaluateAll((nodos) =>
        nodos
            .map((n) => ({ slot: n.getAttribute("data-slot"), caja: n.getBoundingClientRect() }))
            .filter(({ caja }) => caja.width > 0 && caja.height > 0 && caja.bottom > 0 && caja.top < window.innerHeight)
            .map(({ slot, caja }) => ({ slot, x: caja.left, y: caja.top, width: caja.width, height: caja.height })),
    );
    expect(piezas.length, "hay piezas que evitar a la vista").toBeGreaterThan(0);
    for (const p of piezas) {
        const cruza = a.x < p.x + p.width && a.x + a.width > p.x && a.y < p.y + p.height && a.y + a.height > p.y;
        expect(cruza, `el aviso ${JSON.stringify(a)} tapa ${p.slot} ${JSON.stringify(p)}`).toBe(false);
    }
}

/** El centro del botón recibe el toque (nada encima). */
async function tocable(boton: Locator) {
    await expect(boton).toBeVisible();
    const libre = await boton.evaluate((b) => {
        const c = b.getBoundingClientRect();
        const arriba = document.elementFromPoint(c.left + c.width / 2, c.top + c.height / 2);
        return arriba !== null && (arriba === b || b.contains(arriba));
    });
    expect(libre).toBe(true);
}

test.describe("página de demostración", () => {
    test.beforeEach(async ({ context, baseURL }) => {
        await conSesion(context, baseURL ?? "", "ana@iris.test");
    });

    for (const ubicacion of ["bottom end", "bottom", "top"] as const) {
        test(`avisos «${ubicacion}»: no tapan la franja, la barra de guardar, la de acción ni la de navegación`, async ({ page }) => {
            await page.goto(`/demo-ui/avisos?ubicacion=${encodeURIComponent(ubicacion)}`);
            const telefono = (page.viewportSize()?.width ?? 0) < 1024;
            const disparador = telefono ? page.getByTestId("avisar-barra") : page.getByTestId("avisar-franja");
            await disparador.click();
            await expect(aviso(page)).toBeVisible();
            await sinCruces(page);
            if (telefono) {
                await tocable(page.getByTestId("avisar-barra"));
                await tocable(page.getByRole("navigation", { name: "Accesos rápidos" }).getByRole("link", { name: "Órdenes" }));
            } else {
                await tocable(page.getByRole("button", { name: "Guardar cambios" }));
                await tocable(page.getByTestId("avisar-franja"));
            }
            // Al desplazarse hasta el final (la barra de guardar queda en su lugar, al pie) tampoco.
            if (!telefono) {
                await page.mouse.move(10, 10);
                await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
                await sinCruces(page);
            }
            await capturar(page, `demo-${ubicacion.replace(" ", "-")}`);
        });
    }
});

test.describe("marco del panel", () => {
    test("con cambios sin guardar el aviso no tapa la isla dinámica ni la barra de navegación", async ({ page }) => {
        await simularApi(page, { empresas: [EMPRESAS[0] ?? { id: 10, nombre: "Cable Norte" }], apariencia: {} });
        await conSesion(page.context(), test.info().project.use.baseURL ?? "", "ana@iris.test");
        await page.goto("/tickets/nuevo");
        const f = page.getByRole("form", { name: "Nuevo ticket" });
        await f.getByLabel("Asunto").fill("Sin señal en todo el sector");
        const combo = f.getByRole("combobox", { name: "Cliente en Argos" });
        await buscarSugerencias(combo, "Castillo");
        await elegirSugerencia(combo, /María Castillo/);
        const isla = page.locator('[data-slot="isla-dinamica-capsula"]');
        await isla.getByRole("button", { name: "Descartar" }).click();
        await isla.getByRole("button", { name: "Deshacer" }).click();
        await expect(page.locator('[data-region="avisos-emergentes"]').getByText("Vuelve a elegir el cliente")).toBeVisible();
        await expect(isla.getByRole("button", { name: "Crear ticket" })).toBeVisible();
        await page.mouse.move(10, 400);
        await sinCruces(page);
        await tocable(isla.getByRole("button", { name: "Crear ticket" }));
        await tocable(isla.getByRole("button", { name: "Descartar" }));
        await capturar(page, "panel-isla");
    });
});
