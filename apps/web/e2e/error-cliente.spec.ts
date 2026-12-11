import { expect, test } from "@playwright/test";
import { ADMIN, conSesion, simularApi } from "./api-falsa";
import { esperarSinDesbordes } from "./desbordes";

/*
 * Un error de cliente ya no deja la pantalla «Application error» de Next sin datos: se explica, se
 * muestra su texto (para reportarlo desde el teléfono) y se puede reintentar o recargar.
 */

test.beforeEach(async ({ context, baseURL }) => {
    await conSesion(context, baseURL ?? "", ADMIN.correo);
});

test("un fallo al pintar Inicio muestra su texto con «Reintentar» y «Recargar la página»", async ({ page }) => {
    await simularApi(page);
    // Inicio usa `.at(-1)` al pintar: así se fuerza un fallo de cliente real, sin tocar el código.
    await page.addInitScript(() => {
        Array.prototype.at = function () {
            throw new TypeError("fallo de prueba al pintar");
        };
    });
    await page.goto("/");
    const pantalla = page.getByTestId("error-aplicacion");
    await expect(pantalla).toBeVisible();
    await expect(pantalla.getByText("Algo salió mal en esta pantalla")).toBeVisible();
    await expect(page.getByTestId("error-detalle")).toContainText("TypeError: fallo de prueba al pintar");
    await expect(pantalla.getByRole("button", { name: "Reintentar" })).toBeVisible();
    await expect(pantalla.getByRole("button", { name: "Recargar la página" })).toBeVisible();
    await expect(page.getByText("Application error")).toHaveCount(0);
    await esperarSinDesbordes(page);
});

test("un error de carga de una versión nueva recarga la página una sola vez", async ({ page }) => {
    await simularApi(page);
    await page.addInitScript(() => {
        Array.prototype.at = function () {
            const e = new Error("Loading chunk 4521 failed.");
            e.name = "ChunkLoadError";
            throw e;
        };
    });
    let cargas = 0;
    page.on("load", () => {
        cargas += 1;
    });
    await page.goto("/");
    // Recarga sola una vez; como el fallo sigue, la segunda vez ya no recarga y avisa.
    await expect(page.getByTestId("error-aplicacion")).toBeVisible();
    await expect(page.getByText("Hay una versión nueva de Iris")).toBeVisible();
    await page.waitForTimeout(1500);
    expect(cargas).toBe(2);
});
