import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, conSesion, EMPRESAS, simularApi, SUPERVISOR_ZONA } from "./api-falsa";
import type { OpcionesSistema } from "./api-sistema";
import { esperarSinDesbordes } from "./desbordes";

/*
 * Salud del sistema (decisión del PM: el botón «Sistema» reemplaza al de integraciones del
 * encabezado), Administración › Salud y › Almacenamiento, la tarjeta de Inicio y el estado de cada
 * conector en Integraciones. En los 4 proyectos (escritorio y teléfono, claro y oscuro).
 */

const carpeta = process.env.IRIS_CAPTURAS ?? path.join("test-results", "capturas-sistema");
const captura = (page: Page, nombre: string) => page.screenshot({ path: path.join(carpeta, `${nombre}-${test.info().project.name}.png`), fullPage: false });

const UNA = [EMPRESAS[0] ?? { id: 10, nombre: "Cable Norte" }];

async function abrir(page: Page, ruta: string, sistema: OpcionesSistema | null = {}) {
    const api = await simularApi(page, { ...(sistema ? { sistema } : {}), empresas: UNA });
    await conSesion(page.context(), test.info().project.use.baseURL ?? "", ADMIN.correo);
    await page.goto(ruta);
    return api;
}

const boton = (page: Page) => page.locator('[data-slot="indicador-estado"]').filter({ has: page.locator('[data-slot="icono-sistema"]') });

test.describe("Botón «Sistema» del encabezado", () => {
    test("degradado: punto ámbar, globo «Sistema: con problemas» y lleva a la página de Salud", async ({ page }) => {
        await abrir(page, "/", { estado: "degradado" });
        const b = boton(page);
        await expect(b).toHaveAttribute("data-tono", "atencion");
        await expect(b).toHaveAccessibleName("Sistema: con problemas");
        await expect(b.locator('[data-slot="punto-estado"]')).toBeVisible();
        await captura(page, "boton-degradado");
        await b.click();
        await expect(page).toHaveURL(/\/administracion\/salud$/);
        await expect(page.getByRole("heading", { level: 1, name: "Salud del sistema" })).toBeVisible();
    });

    test("caído: punto rojo", async ({ page }) => {
        await abrir(page, "/", { estado: "caido" });
        await expect(boton(page)).toHaveAttribute("data-tono", "peligro");
        await expect(boton(page)).toHaveAccessibleName("Sistema: caído");
    });

    test("todo bien: neutro y sin punto; si la lectura falla, tampoco hay punto (no se inventa un estado)", async ({ page }) => {
        await abrir(page, "/", { estado: "ok" });
        await expect(boton(page)).toHaveAccessibleName("Sistema: todo bien");
        await expect(boton(page).locator('[data-slot="punto-estado"]')).toHaveCount(0);
        // Inicio muestra siempre «Servidor»: con todo bien, sin filas de problemas.
        const tarjeta = page.getByTestId("tarjeta-servidor");
        await expect(tarjeta).toHaveAttribute("data-estado", "ok");
        await expect(tarjeta.getByRole("list", { name: "Lo que no está bien en el servidor" })).toHaveCount(0);
    });

    test("la lectura falla: sin punto y el globo lo dice", async ({ page }) => {
        await abrir(page, "/", { fallaSalud: true });
        await expect(boton(page)).toHaveAccessibleName("Sistema: no se pudo leer el estado");
        await expect(boton(page)).toHaveAttribute("data-tono", "ninguno");
        await expect(boton(page).locator('[data-slot="punto-estado"]')).toHaveCount(0);
    });

    test("sin sistema.ver_salud no aparece ni se lee", async ({ page }) => {
        const api = await abrir(page, "/", null);
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await expect(boton(page)).toHaveCount(0);
        expect(api.peticiones.some((p) => p.ruta.startsWith("/api/v1/sistema/"))).toBe(false);
    });

    test("con sistema.ver_salud pero sin operar en todas las empresas no aparece (la API respondería 403)", async ({ page }) => {
        const api = await simularApi(page, { sistema: {}, empresas: UNA });
        await conSesion(page.context(), test.info().project.use.baseURL ?? "", SUPERVISOR_ZONA.correo);
        await page.goto("/administracion/salud");
        await expect(page.getByText("Es de toda la instalación")).toBeVisible();
        await expect(boton(page)).toHaveCount(0);
        expect(api.peticiones.some((p) => p.ruta.startsWith("/api/v1/sistema/"))).toBe(false);
    });

    test("vuelve a leer cada minuto", async ({ page }) => {
        await page.clock.install();
        const api = await abrir(page, "/administracion", { estado: "ok" });
        await expect(boton(page)).toHaveAccessibleName("Sistema: todo bien");
        const antes = api.sistema.lecturasSalud;
        await page.clock.runFor(61_000);
        await expect.poll(() => api.sistema.lecturasSalud).toBeGreaterThan(antes);
    });
});

test.describe("Administración › Salud", () => {
    test("por grupos, con ícono + texto + color, detalle, latencia y desde", async ({ page }) => {
        await abrir(page, "/administracion/salud", { estado: "degradado" });
        await expect(page.getByTestId("salud-general")).toHaveAttribute("data-estado", "degradado");
        for (const g of ["Núcleo", "Colas y eventos", "Servicios", "Procesos", "Servidor"]) {
            await expect(page.getByRole("region", { name: g })).toBeVisible();
        }
        const disco = page.locator('[data-componente="disco"]');
        await expect(disco).toHaveAttribute("data-estado", "degradado");
        await expect(disco).toContainText("88,1 %");
        await expect(disco).toContainText("Con problemas");
        const worker = page.locator('[data-componente="worker"]');
        await expect(worker).toContainText("3 ms");
        await expect(worker).toContainText("desde hace");
        await expect(page.getByText(/versión 0\.42\.0 \(a1b2c3d\)/)).toBeVisible();
        await esperarSinDesbordes(page);
        await captura(page, "salud");
    });

    test("Inicio: «Servidor» siempre a la vista, con CPU, memoria y disco, y aparte lo que no está bien", async ({ page }) => {
        await abrir(page, "/", { estado: "degradado" });
        const tarjeta = page.getByTestId("tarjeta-servidor");
        await expect(tarjeta).toBeVisible();
        await expect(tarjeta).toHaveAttribute("data-estado", "degradado");
        // Los tres recursos, cada uno con su porcentaje y su barra; el disco, en ámbar con su texto.
        await expect(tarjeta.locator("[data-recurso]")).toHaveCount(3);
        await expect(tarjeta.locator('[data-recurso="cpu"]')).toContainText("15 %");
        await expect(tarjeta.locator('[data-recurso="memoria"]')).toContainText("31,4 %");
        const disco = tarjeta.locator('[data-recurso="disco"]');
        await expect(disco).toContainText("88,1 %");
        await expect(disco).toContainText("Con problemas");
        await expect(disco.getByRole("meter")).toHaveAttribute("data-tono", "aviso");
        await expect(tarjeta.locator('[data-recurso="cpu"]').getByRole("meter")).toHaveAttribute("data-tono", "normal");
        // Lo que no está bien fuera de los recursos (respaldos) va aparte; el disco no se repite.
        const problemas = tarjeta.getByRole("list", { name: "Lo que no está bien en el servidor" });
        await expect(problemas.locator('[data-componente="respaldos"]')).toBeVisible();
        await expect(problemas.locator('[data-componente="disco"]')).toHaveCount(0);
        await esperarSinDesbordes(page);
        await captura(page, "inicio-servidor");
    });

    test("Inicio: si la salud no se puede leer, «Servidor» lo dice con «Reintentar» y sin números", async ({ page }) => {
        await abrir(page, "/", { fallaSalud: true });
        const tarjeta = page.getByTestId("tarjeta-servidor");
        await expect(tarjeta.getByRole("button", { name: "Reintentar" })).toBeVisible();
        await expect(tarjeta.locator("[data-recurso]")).toHaveCount(0);
    });
});

test.describe("Administración › Almacenamiento", () => {
    test("barras, adjuntos, base, Redis y «Calculado hace …»; recalcular deja el cálculo en el historial", async ({ page }) => {
        const api = await abrir(page, "/administracion/almacenamiento", {});
        await expect(page.getByText(/Calculado hace 5 h \(cálculo diario\)/)).toBeVisible();
        const volumen = page.locator('[data-volumen="datos"]');
        await expect(volumen.getByRole("meter")).toBeVisible();
        await expect(volumen).toContainText("88,1 % usado");
        await expect(page.getByTestId("adjuntos")).toContainText("Órdenes: fotos");
        await expect(page.getByTestId("base")).toContainText("river.river_job");
        await expect(page.getByTestId("redis")).toContainText("su pico fue 61 MB");
        await expect(page.getByTestId("historial").locator("li")).toHaveCount(3);
        await esperarSinDesbordes(page);
        await captura(page, "almacenamiento");

        await page.getByTestId("recalcular").click();
        await expect(page.locator('[data-slot="isla-dinamica-capsula"]').getByText("Almacenamiento recalculado", { exact: true })).toBeVisible();
        await expect(page.getByTestId("historial").locator("li")).toHaveCount(4);
        await expect(page.getByTestId("historial")).toContainText("Recalculado por Ana López");
        expect(api.sistema.recalculos[0]?.idempotencia).toBeTruthy();
    });

    test("parcial: dice qué no alcanzó; uno a la vez: 409 «Ya se está calculando»", async ({ page }) => {
        await abrir(page, "/administracion/almacenamiento", { parcial: true });
        await page.getByTestId("recalcular").click();
        await expect(page.getByTestId("parcial")).toContainText("el recorrido del almacén de adjuntos");
        await expect(page.getByTestId("recorrido")).toContainText("hasta donde alcanzó el tiempo");

        await abrir(page, "/administracion/almacenamiento", { enCurso: true });
        await page.getByTestId("recalcular").click();
        await expect(page.getByText("Ya se está calculando", { exact: true })).toBeVisible();

        // Desde el botón, como mucho uno cada 2 min: la API responde 429 con cuánto falta.
        await abrir(page, "/administracion/almacenamiento", { pronto: 95 });
        await page.getByTestId("recalcular").click();
        await expect(page.getByText("Se acaba de calcular", { exact: true })).toBeVisible();
        await expect(page.getByText(/Espera 95 s/)).toBeVisible();
    });

    test("sin cálculos todavía", async ({ page }) => {
        await abrir(page, "/administracion/almacenamiento", { sinCalculo: true });
        await expect(page.getByText("Todavía no se ha calculado")).toBeVisible();
    });
});

test.describe("Integraciones (lo que mostraba el botón de conexiones)", () => {
    test("cada conector con Probada, Falla, Sin probar o Apagada; el sistema sin conectar lo dice", async ({ page }) => {
        await abrir(page, "/administracion/integraciones", null);
        await expect(page.locator('[data-conector="1"] [data-estado-conector="probada"]')).toContainText("Probada");
        await expect(page.locator('[data-conector="2"] [data-estado-conector="apagada"]')).toContainText("Apagada");
        await expect(page.getByTestId("sin-conectar")).toContainText("Sin conectar con Horus Flow");
        await expect(page.getByTestId("sin-conectar")).toContainText("Iris trabaja con sus datos");
        await esperarSinDesbordes(page);
    });
});
