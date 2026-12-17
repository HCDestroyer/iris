import { expect, test } from "@playwright/test";
import { ADMIN, conSesion, simularApi } from "./api-falsa";

/*
 * La ficha de la orden en el panel se pone al día sin recargar: al volver a la pestaña (y cada
 * minuto mientras se ve) relee la orden de fondo. Así aparece «Dato de Argos cambió» cuando Argos
 * cambia o se resincroniza el cliente con la ficha abierta.
 */
test("al volver a la pestaña la orden trae el aviso nuevo de Argos", async ({ page, context, baseURL }) => {
    const api = await simularApi(page, { argos050: true });
    await conSesion(context, baseURL ?? "", ADMIN.correo);
    await page.goto("/ordenes/3");
    await expect(page.getByRole("heading").first()).toBeVisible();
    await expect(page.getByTestId("datos-argos-cambiados")).toHaveCount(0);

    // Mientras tanto, en Argos cambió la dirección del servicio (webhook → la marca de la orden).
    api.ordenes.datosArgos.set(3, { en: new Date().toISOString(), campos: ["servicio.direccion"] });
    await page.evaluate(() => {
        const fijar = (estado: DocumentVisibilityState) => {
            Object.defineProperty(document, "visibilityState", { configurable: true, get: () => estado });
            document.dispatchEvent(new Event("visibilitychange"));
        };
        fijar("hidden");
        fijar("visible");
    });
    await expect(page.getByTestId("datos-argos-cambiados")).toHaveText("Dato de Argos cambió");
});
