import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { conSesionTecnico, simularApiCampo } from "./api-campo";
import { ADMIN, CONTRASENA, conSesion, simularApi } from "./api-falsa";
import { entrar } from "./ayudas";
import { TESELA } from "./teselas";

/*
 * La CSP con nonce (middleware.ts, lib/seguridad/cabeceras.ts) en los motores que no son Chromium:
 * - /campo en WebKit como Mobile Safari en un iPhone (proyecto `webkit-iphone`): la entrada, el mapa
 *   con MapLibre (hilo de trabajo desde un blob:, teselas) y la ficha de una orden;
 * - el panel en Firefox de escritorio (proyecto `firefox-escritorio`): el inicio de sesión y una ficha.
 * También corren en los proyectos de Chromium (teléfono para /campo, escritorio para el panel).
 * Ninguna pantalla debe disparar una violación de la CSP (`securitypolicyviolation`) ni un aviso de
 * CSP en la consola.
 */

const PROYECTOS_CAMPO = /^(webkit-iphone|telefono-)/;
const PROYECTOS_PANEL = /^(firefox-escritorio|escritorio-)/;

/** Anota cada violación de la CSP que vea la página (antes de que corra su código). */
async function vigilarCsp(page: Page): Promise<() => Promise<string[]>> {
    const consola: string[] = [];
    // Solo lo que el navegador bloqueó: Firefox también avisa en la consola de directivas que ignora
    // (p. ej. 'self' junto a 'strict-dynamic'), y eso no es una violación.
    page.on("console", (m) => {
        const t = m.text();
        if (/Content[- ]Security[- ]Policy/i.test(t) && /refused|blocked|violat/i.test(t)) consola.push(t);
    });
    await page.addInitScript(() => {
        const w = window as unknown as { __violacionesCsp: string[] };
        w.__violacionesCsp = [];
        document.addEventListener("securitypolicyviolation", (e) => {
            w.__violacionesCsp.push(`${e.effectiveDirective} ${e.blockedURI} (${e.sourceFile}:${e.lineNumber})`);
        });
    });
    return async () => {
        const enPagina = await page.evaluate(() => (window as unknown as { __violacionesCsp?: string[] }).__violacionesCsp ?? []).catch(() => []);
        return [...enPagina, ...consola];
    };
}

/**
 * WebKit no deja ver la cabecera `Cookie` en `route.request().allHeaders()` de una petición
 * interceptada, y la API falsa reconoce la sesión por ella. Esta ruta (registrada después, así que va
 * primero) la completa con las cookies del contexto y sigue a la API falsa. En Chromium y Firefox ya
 * viene y no cambia nada.
 */
async function cookiesALaApiFalsa(page: Page, context: BrowserContext) {
    await page.route("**/api/v1/**", async (route) => {
        const cabeceras = await route.request().allHeaders();
        if (cabeceras.cookie) return route.fallback();
        const cookie = (await context.cookies(route.request().url())).map((c) => `${c.name}=${c.value}`).join("; ");
        return route.fallback(cookie ? { headers: { ...cabeceras, cookie } } : undefined);
    });
}

async function simularTeselas(context: BrowserContext) {
    await context.route("https://tile.openstreetmap.org/**", (route) =>
        route.fulfill({ status: 200, contentType: "image/png", headers: { "Access-Control-Allow-Origin": "*" }, body: TESELA }),
    );
}

test.describe("/campo (Mobile Safari en WebKit; Chromium en los proyectos de teléfono)", () => {
    // eslint-disable-next-line no-empty-pattern -- Playwright exige desestructurar los fixtures.
    test.beforeEach(({}, info) => {
        test.skip(!PROYECTOS_CAMPO.test(info.project.name), "La app de campo es para el teléfono.");
    });

    test("la entrada carga sin violaciones de la CSP", async ({ page }) => {
        const violaciones = await vigilarCsp(page);
        await simularApiCampo(page);
        const r = await page.goto("/campo");
        expect(r?.headers()["content-security-policy"]).toContain("'strict-dynamic'");
        await expect(page.getByRole("heading", { level: 1, name: "Iris Campo" })).toBeVisible();
        await expect(page.getByLabel("Correo")).toBeVisible();
        expect(await violaciones()).toEqual([]);
    });

    test("el mapa con MapLibre y la ficha de una orden cargan sin violaciones de la CSP", async ({ page, context, baseURL }) => {
        test.setTimeout(90_000);
        const violaciones = await vigilarCsp(page);
        await conSesionTecnico(context, baseURL ?? "");
        await simularTeselas(context);
        await simularApiCampo(page);
        await cookiesALaApiFalsa(page, context);

        await page.goto("/campo");
        await expect(page.getByRole("heading", { name: "Mis órdenes de hoy" })).toBeVisible();
        await page.getByRole("link", { name: /OT-000101/ }).click();
        await expect(page).toHaveURL(/\/campo\?orden=101$/);
        await expect(page.getByRole("heading", { name: "OT-000101" })).toBeVisible();
        expect(await violaciones()).toEqual([]);

        await page.goto("/campo?vista=mapa");
        await expect(page.getByRole("heading", { level: 1, name: "Mi ruta de hoy" })).toBeVisible();
        // MapLibre listo: su hilo de trabajo (blob:) arrancó y el estilo cargó.
        await expect(page.getByTestId("mapa-ruta")).toHaveAttribute("data-listo", "si", { timeout: 30_000 });
        await expect(page.locator(".maplibregl-canvas")).toBeVisible();
        expect(await violaciones()).toEqual([]);
    });
});

test.describe("panel (Firefox de escritorio; Chromium en los proyectos de escritorio)", () => {
    // eslint-disable-next-line no-empty-pattern -- Playwright exige desestructurar los fixtures.
    test.beforeEach(({}, info) => {
        test.skip(!PROYECTOS_PANEL.test(info.project.name), "El panel se prueba en escritorio.");
    });

    test("el inicio de sesión carga y entra sin violaciones de la CSP", async ({ page }) => {
        const violaciones = await vigilarCsp(page);
        await simularApi(page);
        await page.goto("/entrar");
        await expect(page.getByRole("button", { name: "Entrar" })).toBeVisible();
        await entrar(page, ADMIN.correo, CONTRASENA);
        await expect(page.getByRole("heading", { name: "Hola, Ana" })).toBeVisible();
        expect(await violaciones()).toEqual([]);
    });

    test("la ficha de un ticket carga sin violaciones de la CSP", async ({ page, context, baseURL }) => {
        const violaciones = await vigilarCsp(page);
        await simularApi(page);
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/tickets/1");
        await expect(page.getByRole("tablist", { name: "Secciones del ticket" })).toBeVisible();
        await expect(page.getByRole("complementary", { name: "Datos del ticket" })).toBeVisible();
        expect(await violaciones()).toEqual([]);
    });
});

test("las violaciones se reportan a /csp-reporte (report-uri y report-to), que responde 204 sin sesión", async ({ request }) => {
    const r = await request.get("/entrar");
    expect(r.headers()["content-security-policy"]).toMatch(/report-uri \/csp-reporte; report-to csp/);
    expect(r.headers()["reporting-endpoints"]).toMatch(/^csp="[^"]*\/csp-reporte"$/);

    const uri = await request.post("/csp-reporte", {
        headers: { "Content-Type": "application/csp-report" },
        data: JSON.stringify({ "csp-report": { "document-uri": "http://iris.test/tickets/1?q=x", "effective-directive": "script-src-elem", "blocked-uri": "https://evil.example/x.js?t=1", disposition: "enforce" } }),
    });
    expect(uri.status()).toBe(204);
    const api = await request.post("/csp-reporte", {
        headers: { "Content-Type": "application/reports+json" },
        data: JSON.stringify([{ type: "csp-violation", body: { documentURL: "http://iris.test/campo", effectiveDirective: "img-src", blockedURL: "data", disposition: "enforce" } }]),
    });
    expect(api.status()).toBe(204);
    // Un cuerpo enorme o que no es JSON también: 204, sin decir nada.
    expect((await request.post("/csp-reporte", { headers: { "Content-Type": "application/csp-report" }, data: "x".repeat(40_000) })).status()).toBe(204);
});
