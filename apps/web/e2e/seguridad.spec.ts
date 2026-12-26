import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { CODIGO_ACTIVAR } from "./api-cuenta";
import { ADMIN, CONTRASENA, ELENA, SOPORTE, conSesion, simularApi } from "./api-falsa";
import { entrar } from "./ayudas";

/*
 * Seguridad del acceso (auditoría de identidad, B4): Administración › Seguridad («exigir la
 * verificación en dos pasos a los administradores») y la pantalla obligatoria `/configurar-mfa`
 * de un administrador sin MFA cuando la instalación la exige.
 */

const carpeta = process.env.IRIS_CAPTURAS ?? path.join("test-results", "capturas");

async function sinDesbordar(page: Page) {
    const ancho = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(ancho).toBeLessThanOrEqual(0);
}

test.describe("Administración › Seguridad", () => {
    test("muestra cuántos administradores no tienen MFA, lo enciende con versión e Idempotency-Key y lo confirma", async ({ page, context, baseURL }, info) => {
        const api = await simularApi(page, { seguridad: { adminsSinMfa: 3 } });
        await conSesion(context, baseURL ?? "", ELENA.correo);
        await page.goto("/administracion/seguridad");
        await expect(page.getByRole("heading", { name: "Seguridad", level: 1 })).toBeVisible();
        await expect(page.getByTestId("seguridad-admins")).toContainText("3 administradores todavía no tienen la verificación en dos pasos.");
        const interruptor = page.getByRole("switch", { name: "Exigir la verificación en dos pasos a los administradores" });
        await expect(interruptor).not.toBeChecked();
        await sinDesbordar(page);
        await page.screenshot({ path: path.join(carpeta, `seguridad-${info.project.name}.png`) });
        await interruptor.click({ force: true });
        await page.getByRole("button", { name: "Guardar", exact: true }).click();
        await expect(page.getByText("Ahora se exige la verificación en dos pasos a los administradores")).toBeVisible();
        expect(api.seguridad.ediciones).toHaveLength(1);
        expect(api.seguridad.ediciones[0]?.cuerpo).toEqual({ version: 1, mfaObligatorioAdmins: true });
        expect(api.seguridad.ediciones[0]?.idempotencia).toBeTruthy();
        expect(api.seguridad.ajustes().mfaObligatorioAdmins).toBe(true);
    });

    test("encenderlo sin tu propio MFA: lo explica y no cambia nada", async ({ page, context, baseURL }) => {
        const api = await simularApi(page, { seguridad: {} });
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/administracion/seguridad");
        await page.getByRole("switch", { name: "Exigir la verificación en dos pasos a los administradores" }).click({ force: true });
        await page.getByRole("button", { name: "Guardar", exact: true }).click();
        await expect(page.getByRole("form", { name: "Seguridad" }).getByText("Primero activa tu verificación en dos pasos")).toBeVisible();
        expect(api.seguridad.ajustes().mfaObligatorioAdmins).toBe(false);
    });

    test("sin el permiso no aparece la pantalla", async ({ page, context, baseURL }) => {
        await simularApi(page, { seguridad: {} });
        await conSesion(context, baseURL ?? "", SOPORTE.correo);
        await page.goto("/administracion/seguridad");
        await expect(page.getByRole("heading", { name: "Seguridad", level: 1 })).toHaveCount(0);
    });
});

test.describe("MFA obligatorio para administradores", () => {
    test("un administrador sin MFA va a /configurar-mfa, solo puede activarlo y vuelve a donde iba", async ({ page }, info) => {
        const api = await simularApi(page, { seguridad: { mfaObligatorio: true } });
        await page.goto("/entrar?siguiente=%2Fusuarios");
        await entrar(page, ADMIN.correo, CONTRASENA);
        await expect(page).toHaveURL(/\/configurar-mfa\?siguiente=%2Fusuarios$/);
        await expect(page.getByRole("heading", { name: "Activa la verificación en dos pasos" })).toBeVisible();
        // Ni menú ni «Ahora no»: solo activarla o cerrar sesión.
        await expect(page.getByRole("navigation", { name: "Principal" })).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Ahora no" })).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Cerrar sesión" })).toBeVisible();
        await sinDesbordar(page);
        await page.screenshot({ path: path.join(carpeta, `mfa-obligatorio-${info.project.name}.png`) });
        await page.getByRole("button", { name: "Empezar" }).click();
        await expect(page.getByTestId("secreto-mfa")).toBeVisible();
        await page.getByLabel("Código de verificación").fill(CODIGO_ACTIVAR);
        await page.getByRole("button", { name: "Activar" }).click();
        await expect(page.getByRole("heading", { name: /Verificación activada|Tu verificación en dos pasos está activa/ })).toBeVisible();
        await page.getByRole("button", { name: "Continuar" }).click();
        await expect(page).toHaveURL(/\/usuarios$/);
        // Mientras no la tenía, lo demás respondía 403 mfa_requerido (nunca se leyó la lista).
        const antes = api.peticiones.findIndex((p) => p.ruta === "/api/v1/yo/mfa/activar");
        expect(api.peticiones.slice(0, antes).some((p) => p.ruta === "/api/v1/usuarios")).toBe(false);
    });

    test("un 403 mfa_requerido en cualquier petición lleva a la pantalla; «Cerrar sesión» sale", async ({ page, context, baseURL }) => {
        await simularApi(page, { seguridad: { mfaObligatorio: true } });
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/tickets");
        await expect(page).toHaveURL(/\/configurar-mfa\?siguiente=%2Ftickets$/);
        await page.getByRole("button", { name: "Cerrar sesión" }).click();
        await expect(page).toHaveURL(/\/entrar/);
    });

    test("quien no administra no cambia", async ({ page, context, baseURL }) => {
        await simularApi(page, { seguridad: { mfaObligatorio: true } });
        await conSesion(context, baseURL ?? "", SOPORTE.correo);
        await page.goto("/tickets");
        await expect(page).toHaveURL(/\/tickets$/);
    });
});
