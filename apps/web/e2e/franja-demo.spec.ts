import { expect, test, type Page } from "@playwright/test";
import { conSesionTecnico, simularApiCampo } from "./api-campo";
import { ADMIN, conSesion, simularApi } from "./api-falsa";

// Empresa de prueba (docs/runbooks/demo.md): `GET /yo` trae `empresaActiva.demo` y el panel y
// /campo muestran «Demo» en el encabezado, sin desbordar, en escritorio (1280) y teléfono (390),
// claro y oscuro (los cuatro proyectos de Playwright). Con una empresa real, no.

const DEMO = { id: 12, nombre: "Fibra Demo", demo: true };
const REAL = { id: 11, nombre: "ISP Real" };

async function sinDesborde(page: Page) {
    const ancho = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(ancho).toBeLessThanOrEqual(0);
}

const chip = (page: Page) => page.locator('[data-slot="franja-demo"]');

test("panel: «Demo» en el encabezado cuando la empresa activa es de prueba", async ({ page, context, baseURL }) => {
    await simularApi(page, { empresas: [DEMO] });
    await conSesion(context, baseURL ?? "", ADMIN.correo);
    await page.goto("/");
    await expect(chip(page)).toBeVisible();
    await expect(chip(page)).toHaveText("Demo");
    await expect(page.getByRole("status", { name: /Instalación de demostración\. Datos ficticios/ })).toBeVisible();
    await sinDesborde(page);
});

test("panel: con una empresa real no hay «Demo»", async ({ page, context, baseURL }) => {
    await simularApi(page, { empresas: [REAL] });
    await conSesion(context, baseURL ?? "", ADMIN.correo);
    await page.goto("/");
    await expect(page.locator('[data-slot="encabezado-panel"]').first()).toBeVisible();
    await expect(chip(page)).toHaveCount(0);
});

test("campo: «Demo» junto a la fecha", async ({ page, context, baseURL }, info) => {
    test.skip(!info.project.name.startsWith("telefono"), "La app de campo es para el teléfono (390 px).");
    await conSesionTecnico(context, baseURL ?? "");
    await simularApiCampo(page, { empresas: [DEMO] });
    await page.goto("/campo");
    const encabezado = page.locator('[data-slot="encabezado-campo"]');
    await expect(encabezado.locator('[data-slot="franja-demo"]')).toBeVisible();
    await sinDesborde(page);
});
