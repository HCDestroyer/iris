import { expect, test, type Page } from "@playwright/test";
import { conSesion, EMPRESAS, simularApi, SOPORTE } from "./api-falsa";
import { TICKETS } from "./api-sso";
import { esperarSinDesbordes } from "./desbordes";

/*
 * «Abrir en Iris» desde Ajustes → Avisos de Argos (contrato 0.16.1 §6.7 y §1.3): el autologin trae la
 * ficha de la plantilla con `?empresa=<id>`; `/sso/entrar` activa esa empresa solo si es del usuario y
 * navega sin el parámetro. Un enlace directo con `?empresa=` no cambia la empresa activa. Un destino fuera del patrón va al inicio y
 * quien no puede ver plantillas ve «Sin permiso». En los 4 proyectos (escritorio y teléfono).
 */

const FICHA = "/administracion/plantillas-whatsapp/501";

/** Usuario con dos empresas y la 10 elegida antes (la plantilla es de la 20). */
async function preparar(page: Page) {
    const api = await simularApi(page, { plantillasWA: {}, empresas: EMPRESAS });
    await page.addInitScript(() => {
        if (!sessionStorage.getItem("e2e-empresa-inicial")) {
            sessionStorage.setItem("e2e-empresa-inicial", "1");
            localStorage.setItem("iris-empresa", "10");
        }
    });
    return api;
}

const lecturasFicha = (api: Awaited<ReturnType<typeof simularApi>>) =>
    api.peticiones.filter((p) => p.metodo === "GET" && p.ruta === "/api/v1/mensajeria/plantillas-whatsapp/501");

test.describe("Plantilla de WhatsApp abierta desde Argos", () => {
    test("autologin: activa la empresa de la plantilla, limpia la URL y muestra la ficha", async ({ page }) => {
        const api = await preparar(page);
        await page.goto(`/sso/entrar#${TICKETS.plantilla}`);
        await page.getByRole("button", { name: /^Continuar como / }).click();
        await expect(page).toHaveURL(new RegExp(`${FICHA}$`));
        await expect(page.getByRole("heading", { name: "Aviso de corte", level: 1 })).toBeVisible();
        expect(await page.evaluate(() => localStorage.getItem("iris-empresa"))).toBe("20");
        // La ficha se leyó solo con la empresa dueña, nunca con la que estaba elegida.
        const lecturas = lecturasFicha(api);
        expect(lecturas.length).toBeGreaterThan(0);
        expect(lecturas.every((p) => p.empresa === "20")).toBe(true);
        expect(api.sso.sesionesSSO.has(SOPORTE.correo)).toBe(true);
        await esperarSinDesbordes(page);
    });

    test("un destino con algo de más (fuera del patrón) va al inicio", async ({ page }) => {
        const api = await preparar(page);
        await page.goto(`/sso/entrar#${TICKETS.plantillaMala}`);
        await page.getByRole("button", { name: /^Continuar como / }).click();
        await expect(page).toHaveURL(/127\.0\.0\.1:\d+\/$/);
        expect(lecturasFicha(api)).toHaveLength(0);
    });

    test("sin plantillas_whatsapp.ver: «Sin permiso», aunque llegue desde Argos", async ({ page }) => {
        await preparar(page);
        await page.goto(`/sso/entrar#${TICKETS.plantillaSinPermiso}`);
        await page.getByRole("button", { name: /^Continuar como / }).click();
        await expect(page).toHaveURL(new RegExp(`${FICHA}$`));
        await expect(page.getByText("No tienes permiso para ver esta sección")).toBeVisible();
        await esperarSinDesbordes(page);
    });

    test("un enlace directo con ?empresa= no cambia la empresa activa (solo el autologin la aplica)", async ({ page, context, baseURL }) => {
        const api = await preparar(page);
        await conSesion(context, baseURL ?? "", SOPORTE.correo);
        await page.goto(`${FICHA}?empresa=20`);
        await expect(page.getByRole("heading", { name: "Aviso de corte", level: 1 })).toBeVisible();
        expect(await page.evaluate(() => localStorage.getItem("iris-empresa"))).toBe("10");
        expect(lecturasFicha(api).length).toBeGreaterThan(0);
        expect(lecturasFicha(api).every((p) => p.empresa === "10")).toBe(true);
    });

    test("plantilla que no está en la empresa activa: dice dónde la buscó y cómo cambiar", async ({ page, context, baseURL }) => {
        await preparar(page);
        await conSesion(context, baseURL ?? "", SOPORTE.correo);
        await page.goto("/administracion/plantillas-whatsapp/999999");
        await expect(page.getByText("Plantilla no encontrada")).toBeVisible();
        await expect(page.getByText("La buscamos en Cable Norte. Si es de otra de tus empresas, cámbiala con el selector de empresa")).toBeVisible();
        await esperarSinDesbordes(page);
    });
});
