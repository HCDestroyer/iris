import path from "node:path";
import type { Schema } from "@iris/contratos";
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
type OpcionesActividad = { filas?: Schema<"ActividadReciente">[]; falla?: boolean };
const hace = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const fila = (id: number, min: number, f: Partial<Schema<"ActividadReciente">>): Schema<"ActividadReciente"> => ({
    id,
    accion: "tickets.crear",
    actorNombre: "Ana López",
    actorTipo: "usuario",
    canal: "panel",
    creadoEn: hace(min),
    entidad: null,
    entidadId: null,
    resultado: "ok",
    ...f,
});
const FILAS = [
    fila(3, 2, { accion: "tickets.crear", entidad: "ticket", entidadId: "41" }),
    fila(2, 15, { accion: "ordenes.cerrar", entidad: "orden", entidadId: "77", actorNombre: "Luis Pérez", resultado: "error" }),
    fila(1, 90, { accion: "roles.crear", entidad: "rol", entidadId: "5" }),
];
const UNA = [EMPRESAS[0] ?? { id: 10, nombre: "Cable Norte" }];

async function abrir(page: Page, usuario = ADMIN, actividad?: OpcionesActividad) {
    await simularApi(page, { empresas: UNA, sistema: {}, ...(actividad ? { actividad } : {}) });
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

    test.describe("Actividad reciente", () => {
        test("con actividad.ver se ve la tarjeta con sus filas, el enlace al ticket o la orden y la marca «Falló»", async ({ page }) => {
            await abrir(page, ADMIN, { filas: FILAS });
            const tarjeta = page.getByTestId("tarjeta-actividad");
            await expect(tarjeta).toBeVisible();
            await expect(tarjeta.getByRole("heading", { name: "Actividad reciente" })).toBeVisible();
            await expect(tarjeta.locator("[data-actividad]")).toHaveCount(3);
            await expect(tarjeta.getByRole("link", { name: /Ana López creó un ticket/ })).toHaveAttribute("href", "/tickets/41");
            const fallida = tarjeta.locator('[data-actividad="2"]');
            await expect(fallida.getByRole("link")).toHaveAttribute("href", "/ordenes/77");
            await expect(fallida).toContainText("Falló");
            await expect(fallida).toContainText("Luis Pérez intentó y falló: cerró una orden");
            // Sin ficha propia (un rol) la fila no es un enlace; y la que salió bien no lleva la marca.
            await expect(tarjeta.locator('[data-actividad="1"]').getByRole("link")).toHaveCount(0);
            await expect(tarjeta.locator('[data-actividad="3"]')).not.toContainText("Falló");
            await esperarSinDesbordes(page);
            await captura(page, "inicio-actividad");
        });

        test("sin actividad.ver no existe la tarjeta ni se pide la lista", async ({ page }) => {
            let pidio = false;
            await page.route("**/api/v1/actividad*", async (ruta) => {
                pidio = true;
                await ruta.fallback();
            });
            await abrir(page, ADMIN);
            await expect(page.getByTestId("tarjeta-actividad")).toHaveCount(0);
            expect(pidio).toBe(false);
        });

        test("si la API falla muestra «Reintentar» y nunca una lista vacía", async ({ page }) => {
            await abrir(page, ADMIN, { falla: true });
            const tarjeta = page.getByTestId("tarjeta-actividad");
            await expect(tarjeta.getByRole("button", { name: "Reintentar" })).toBeVisible();
            await expect(tarjeta.getByText("Todavía no hay actividad")).toHaveCount(0);
            await expect(tarjeta.locator("[data-actividad]")).toHaveCount(0);
            await esperarSinDesbordes(page);
        });

        test("sin actividad dice que todavía no hay", async ({ page }) => {
            await abrir(page, ADMIN, { filas: [] });
            const tarjeta = page.getByTestId("tarjeta-actividad");
            await expect(tarjeta.getByText("Todavía no hay actividad: aquí verás lo que haga tu equipo.")).toBeVisible();
            await expect(tarjeta.getByRole("button", { name: "Reintentar" })).toHaveCount(0);
            await esperarSinDesbordes(page);
        });
    });
});
