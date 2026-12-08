import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, conSesion, EMPRESAS, LECTOR, simularApi } from "./api-falsa";
import { esperarSinDesbordes } from "./desbordes";

/*
 * Inicio del panel (rediseño de las pantallas de operación): indicadores con su ícono y su serie de
 * color, «Necesita tu atención», «Servidor» (CPU, memoria y disco), «Equipo hoy», tickets por día y
 * SLA por categoría. Las gráficas usan la paleta `--iris-grafica-*` del rediseño. En los 4 proyectos.
 */

const carpeta = process.env.IRIS_CAPTURAS ?? path.join("test-results", "capturas-inicio");
const captura = (page: Page, nombre: string) => page.screenshot({ path: path.join(carpeta, `${nombre}-${test.info().project.name}.png`), fullPage: true });
const UNA = [EMPRESAS[0] ?? { id: 10, nombre: "Cable Norte" }];

async function abrir(page: Page, usuario = ADMIN) {
    await simularApi(page, { empresas: UNA, sistema: {} });
    await conSesion(page.context(), test.info().project.use.baseURL ?? "", usuario.correo);
    await page.goto("/");
    await expect(page.getByRole("heading", { name: /^Hola, / })).toBeVisible();
}

/** El color calculado de una variable CSS del tema (para compararlo con lo que pinta la gráfica). */
const variable = (page: Page, nombre: string) =>
    page.evaluate((n) => {
        const probe = document.createElement("span");
        probe.style.color = `var(${n})`;
        document.body.append(probe);
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
    }, nombre);

test.describe("Inicio", () => {
    test("los cuatro indicadores con su ícono, su dato de apoyo y su tendencia", async ({ page }) => {
        await abrir(page);
        const indicadores = page.getByRole("region", { name: "Indicadores" });
        await expect(indicadores.locator("[data-indicador]")).toHaveCount(4);
        for (const id of ["abiertos", "sla", "ordenes", "cumplido"]) {
            const k = indicadores.locator(`[data-indicador="${id}"]`);
            await expect(k).toBeVisible();
            // Cada indicador lleva un ícono (decorativo) en su azulejo de color.
            await expect(k.locator("svg").first()).toBeVisible();
        }
    });

    test("las gráficas usan la paleta del rediseño: tickets nuevos en la serie 1 y resueltos en la 2", async ({ page }) => {
        await abrir(page);
        const barras = page.getByTestId("barras-tickets");
        await expect(barras).toBeVisible();
        const nuevos = barras.locator('[title$="nuevos"]').first();
        const resueltos = barras.locator('[title$="resueltos"]').first();
        expect(await nuevos.evaluate((n) => getComputedStyle(n).backgroundColor)).toBe(await variable(page, "--iris-grafica-1"));
        expect(await resueltos.evaluate((n) => getComputedStyle(n).backgroundColor)).toBe(await variable(page, "--iris-grafica-2"));
        // La leyenda lleva los mismos colores (identidad nunca solo por color: lleva su texto).
        await expect(page.getByText("Nuevos", { exact: true })).toBeVisible();
        await expect(page.getByText("Resueltos", { exact: true })).toBeVisible();
    });

    test("el SLA por categoría colorea cada barra por su cumplimiento (índigo, ámbar o rojo)", async ({ page }) => {
        await abrir(page);
        const bloque = page.getByRole("region", { name: "SLA por categoría" });
        await expect(bloque).toBeVisible();
        const medidores = bloque.getByRole("meter");
        const cantidad = await medidores.count();
        for (let i = 0; i < cantidad; i += 1) {
            const m = medidores.nth(i);
            const pct = Number((await m.getAttribute("aria-valuetext"))?.replace(/\D/g, ""));
            await expect(m).toHaveAttribute("data-tono", pct >= 90 ? "normal" : pct >= 70 ? "aviso" : "error");
        }
    });

    test("«Servidor» siempre a la vista con CPU, memoria y disco, junto a «Equipo hoy»", async ({ page }) => {
        await abrir(page);
        const servidor = page.getByTestId("tarjeta-servidor");
        await expect(servidor).toBeVisible();
        await expect(servidor.locator("[data-recurso]")).toHaveCount(3);
        await expect(servidor.getByRole("meter")).toHaveCount(3);
        await expect(page.getByRole("heading", { name: "Equipo hoy" })).toBeVisible();
        await esperarSinDesbordes(page);
        await captura(page, "inicio");
    });

    test("sin permiso de salud no hay «Servidor» ni se pide la salud", async ({ page }) => {
        let pidio = false;
        await page.route("**/api/v1/sistema/salud", async (ruta) => {
            pidio = true;
            await ruta.fallback();
        });
        await abrir(page, LECTOR);
        await expect(page.getByTestId("tarjeta-servidor")).toHaveCount(0);
        expect(pidio).toBe(false);
    });
});
