import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { ADMIN, DESPACHO, EMPRESAS, SOPORTE, VENDEDORA, conSesion, simularApi } from "./api-falsa";
import { esTelefono } from "./ayudas";

/*
 * Isla dinámica (decisión del PM, dic. 2026; Argos IslaDinamica): una cápsula oscura que solo
 * existe cuando hay algo pendiente: cambios sin guardar (guardando, guardado, error), una selección
 * en una lista y un proceso largo. Y, aparte, la barra de navegación del teléfono (Inicio · 2
 * accesos del rol · Avisos · Más) y el encabezado en dos cápsulas. En los 4 proyectos (escritorio y
 * teléfono, claro y oscuro). Con ISLA_CAPTURAS=<carpeta> guarda las capturas de cada estado.
 */

const carpeta = process.env.ISLA_CAPTURAS;
async function capturar(page: Page, que: string) {
    if (!carpeta) return;
    const [dispositivo, tema] = test.info().project.name.split("-");
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(carpeta, `${que}-${dispositivo}-${tema}.png`) });
}

const UNA = [EMPRESAS[0] ?? { id: 10, nombre: "Cable Norte" }];
const isla = (page: Page) => page.locator('[data-slot="isla-dinamica-capsula"]');
const region = (page: Page) => page.locator('[data-slot="isla-dinamica"]');
const nav = (page: Page) => page.getByRole("navigation", { name: "Accesos rápidos" });

async function abrir(page: Page, ruta: string, usuario = ADMIN) {
    const api = await simularApi(page, { empresas: UNA, apariencia: {} });
    await conSesion(page.context(), test.info().project.use.baseURL ?? "", usuario.correo);
    await page.goto(ruta);
    return api;
}

/** Contraste WCAG entre el color del texto de `objetivo` y el fondo de `fondo` (opacos). */
async function contraste(objetivo: Locator, fondo: Locator): Promise<number> {
    const color = (l: Locator, p: "color" | "backgroundColor") => l.evaluate((n, prop) => getComputedStyle(n)[prop], p);
    const [a, b] = [await color(objetivo, "color"), await color(fondo, "backgroundColor")];
    const lum = (c: string) => {
        const [r = 0, g = 0, bl = 0] = (c.match(/[\d.]+/g) ?? []).map(Number).map((v) => {
            const s = v / 255;
            return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
    };
    const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m) as [number, number];
    return (x + 0.05) / (y + 0.05);
}

const formulario = (page: Page) => page.getByRole("form", { name: "Apariencia", exact: true });

test.describe("cambios sin guardar", () => {
    test("abrir y salir sin tocar nada nunca muestra la isla (lo que la pantalla ajusta sola no cuenta)", async ({ page }) => {
        await abrir(page, "/administracion/apariencia");
        await expect(formulario(page)).toBeVisible();
        // La pantalla reinicia el formulario con lo leído: no cuenta como cambio.
        await page.waitForTimeout(800);
        await expect(isla(page)).toHaveCount(0);
        await expect(region(page)).toBeHidden();
        // Moverse con el teclado tampoco.
        await formulario(page).getByRole("textbox", { name: "Nombre de la marca" }).focus();
        await page.keyboard.press("Tab");
        await expect(isla(page)).toHaveCount(0);
        // Y sale sin preguntar nada.
        await page.goto("/tickets");
        await expect(page.getByRole("heading", { name: "Tickets", exact: true })).toBeVisible();
        await expect(isla(page)).toHaveCount(0);
    });

    test("al tocar: «Cambios sin guardar», Descartar y Guardar; salir no sale y la isla se sacude; Guardando… y Guardado", async ({ page }) => {
        const api = await abrir(page, "/administracion/apariencia");
        const f = formulario(page);
        const marca = f.getByRole("textbox", { name: "Nombre de la marca" });
        await expect(marca).toBeVisible();
        const original = await marca.inputValue();
        await marca.fill("RedSur");
        await expect(isla(page)).toBeVisible();
        await expect(region(page)).toHaveAttribute("role", "status");
        await expect(region(page)).toHaveAttribute("aria-live", "polite");
        await expect(isla(page)).toContainText("Cambios sin guardar");
        const guardar = isla(page).getByRole("button", { name: "Guardar" });
        const descartar = isla(page).getByRole("button", { name: "Descartar" });
        await expect(guardar).toBeVisible();
        await expect(descartar).toBeVisible();
        // Sin barra fija al pie: «Guardar» va solo en la isla.
        await expect(page.locator('[data-slot="barra-guardar"]')).toHaveCount(0);
        // Botones de 44 px en el teléfono y 36 px en escritorio; «Guardar» en índigo y pasa 4,5:1.
        await expect.poll(async () => Math.round((await guardar.boundingBox())?.height ?? 0)).toBe(esTelefono(page) ? 44 : 36);
        expect(await guardar.evaluate((n) => getComputedStyle(n).backgroundColor)).toBe("rgb(79, 70, 229)");
        expect(await contraste(guardar, guardar)).toBeGreaterThanOrEqual(4.5);
        expect(await contraste(isla(page).locator('[data-slot="texto-cambios"]'), isla(page))).toBeGreaterThanOrEqual(4.5);
        // Cápsula oscura igual en los dos temas.
        expect(await isla(page).evaluate((n) => getComputedStyle(n).backgroundColor)).toBe("rgb(15, 23, 42)");
        await capturar(page, "cambios");

        // Dónde va: escritorio, centrada sobre el área de trabajo a 24 px del borde; teléfono, justo
        // encima de la barra de navegación. Se mide ya asentada (la entrada es un resorte corto).
        await isla(page).evaluate((n) => Promise.all(n.getAnimations().map((a) => a.finished)));
        const caja = await isla(page).boundingBox();
        const ancho = page.viewportSize()?.width ?? 1280;
        const alto = page.viewportSize()?.height ?? 800;
        if (esTelefono(page)) {
            const barra = await nav(page).boundingBox();
            expect((caja?.y ?? 0) + (caja?.height ?? 0)).toBeLessThanOrEqual((barra?.y ?? 0) - 4);
        } else {
            // (Se mide ya asentada: la entrada es un resorte corto.)
            await expect.poll(async () => { const c = await isla(page).boundingBox(); return Math.round(alto - (c?.y ?? 0) - (c?.height ?? 0)); }).toBe(24);
            expect(Math.abs((caja?.x ?? 0) + (caja?.width ?? 0) / 2 - (296 + ancho - 16) / 2)).toBeLessThanOrEqual(2);
        }
        // Mientras se ve, reserva lo que ocupa abajo (para que nada quede tapado al final de la pantalla).
        const reserva = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--iris-isla-dinamica-reserva")));
        expect(reserva).toBeGreaterThanOrEqual(Math.floor(alto - (caja?.y ?? 0)));

        // Descartar: vuelve a lo guardado y la isla se va.
        await descartar.click();
        await expect(marca).toHaveValue(original);
        await expect(isla(page)).toHaveCount(0);

        // Salir con cambios: no sale; la isla se sacude y lo dice.
        await marca.fill("RedSur");
        if (esTelefono(page)) await nav(page).getByRole("link", { name: /^Tickets/ }).click();
        else await page.getByRole("navigation", { name: "Principal" }).getByRole("link", { name: /^Tickets/ }).click();
        await expect(page).toHaveURL(/\/administracion\/apariencia$/);
        await expect(isla(page)).toHaveAttribute("data-sacude", "");
        await expect(isla(page)).toContainText("Tienes cambios sin guardar");
        await capturar(page, "salir");
        await expect(page.getByRole("alertdialog")).toHaveCount(0);

        // Guardar: «Guardando…» con el indicador y luego «Guardado» (2 s) y se va.
        await page.route("**/api/v1/apariencia", async (route) => {
            if (route.request().method() === "PUT") await new Promise((r) => setTimeout(r, 900));
            await route.fallback();
        });
        await guardar.click();
        await expect(isla(page)).toContainText("Guardando…");
        await capturar(page, "guardando");
        await expect(isla(page)).toContainText("Guardado");
        await expect(isla(page).getByRole("button", { name: "Deshacer" })).toHaveCount(0);
        await capturar(page, "guardado");
        await expect(isla(page)).toHaveCount(0, { timeout: 4000 });
        expect(api.apariencia.guardados.length).toBeGreaterThan(0);
    });

    test("error al guardar: el mensaje de la API, «Reintentar» y la ✕; los cambios se conservan", async ({ page }) => {
        await abrir(page, "/administracion/apariencia");
        const marca = formulario(page).getByRole("textbox", { name: "Nombre de la marca" });
        await marca.fill("RedSur");
        let fallo = true;
        await page.route("**/api/v1/apariencia", async (route) => {
            if (route.request().method() !== "PUT" || !fallo) return route.fallback();
            fallo = false;
            await route.fulfill({
                status: 503,
                contentType: "application/problem+json",
                body: JSON.stringify({ type: "about:blank", title: "No disponible", status: 503, detail: "El almacenamiento no respondió" }),
            });
        });
        await isla(page).getByRole("button", { name: "Guardar" }).click();
        // El mensaje de la API (el `detail`), el mismo que la pantalla da arriba.
        await expect(isla(page).locator('[data-slot="error-isla"]')).toContainText("El almacenamiento no respondió");
        await expect(isla(page).getByRole("button", { name: "Reintentar" })).toBeVisible();
        await expect(marca).toHaveValue("RedSur");
        await capturar(page, "error");
        await isla(page).getByRole("button", { name: "Cerrar el error" }).click();
        await expect(isla(page)).toContainText("Cambios sin guardar");
        await isla(page).getByRole("button", { name: "Guardar" }).click();
        await expect(isla(page)).toContainText("Guardado");
    });

    test("409 al guardar: la isla dice que otra persona lo cambió y no deja guardar encima", async ({ page }) => {
        await abrir(page, "/administracion/apariencia");
        await formulario(page).getByRole("textbox", { name: "Nombre de la marca" }).fill("RedSur");
        await page.route("**/api/v1/apariencia", async (route) => {
            if (route.request().method() !== "PUT") return route.fallback();
            await route.fulfill({
                status: 409,
                contentType: "application/problem+json",
                body: JSON.stringify({ type: "urn:iris:problema:version", title: "Conflicto", status: 409, detail: "Otra persona cambió la apariencia" }),
            });
        });
        await isla(page).getByRole("button", { name: "Guardar" }).click();
        await expect(isla(page).locator('[data-slot="error-isla"]')).toHaveText("Alguien más cambió la apariencia");
        await isla(page).getByRole("button", { name: "Cerrar el error" }).click();
        await expect(isla(page)).toContainText("Alguien más cambió la apariencia: recarga para ver el cambio.");
        await expect(isla(page).getByRole("button", { name: "Guardar" })).toBeDisabled();
    });
});

test.describe("selección en una lista", () => {
    test("Tickets: «N tickets seleccionados», «Asignar…» y la ✕ para quitarla", async ({ page }) => {
        await abrir(page, "/tickets");
        const fila = (n: string) => page.locator(`[data-ticket="${n}"]`).filter({ visible: true });
        await fila("TK-000101").getByLabel("Seleccionar TK-000101").check();
        await fila("TK-000105").getByLabel("Seleccionar TK-000105").check();
        const barra = isla(page).getByRole("toolbar", { name: "Acciones con la selección" });
        await expect(barra).toContainText("2 tickets seleccionados");
        await expect(barra.getByRole("button", { name: "Asignar…" })).toBeVisible();
        await capturar(page, "seleccion");
        await barra.getByRole("button", { name: "Quitar selección" }).click();
        await expect(isla(page)).toHaveCount(0);
        await expect(fila("TK-000101").getByLabel("Seleccionar TK-000101")).not.toBeChecked();
    });
});

test.describe("proceso largo", () => {
    test("Recalcular el almacenamiento: sigue al cambiar de pantalla y al terminar dice «Listo · Ver»", async ({ page }) => {
        const api = await simularApi(page, { empresas: UNA, sistema: {} });
        await conSesion(page.context(), test.info().project.use.baseURL ?? "", ADMIN.correo);
        await page.goto("/administracion/almacenamiento");
        let soltar: () => void = () => undefined;
        const espera = new Promise<void>((r) => (soltar = r));
        await page.route("**/api/v1/sistema/almacenamiento/recalcular", async (route) => {
            await espera;
            await route.fallback();
        });
        await page.getByTestId("recalcular").click();
        await expect(isla(page)).toContainText("Recalculando el almacenamiento…");
        await capturar(page, "proceso");
        // Otra pantalla: el proceso sigue a la vista.
        await page.getByRole("link", { name: "Salud" }).click();
        await expect(page).toHaveURL(/\/administracion\/salud$/);
        await expect(isla(page)).toContainText("Recalculando el almacenamiento…");
        soltar();
        await expect(isla(page)).toContainText("Almacenamiento recalculado");
        await capturar(page, "proceso-listo");
        await isla(page).getByRole("button", { name: "Ver" }).click();
        await expect(page).toHaveURL(/\/administracion\/almacenamiento$/);
        await isla(page).getByRole("button", { name: "Cerrar" }).click();
        await expect(isla(page)).toHaveCount(0);
        expect(api.sistema.recalculos).toHaveLength(1);
    });
});

test.describe("barra de navegación del teléfono", () => {
    test.beforeEach(({ page }) => {
        test.skip(!esTelefono(page), "Solo en el teléfono: en escritorio manda el menú lateral");
    });

    for (const { usuario, accesos, perfil } of [
        { usuario: ADMIN, accesos: ["Inicio", "Tickets", "Órdenes"], perfil: "supervisor o admin" },
        { usuario: DESPACHO, accesos: ["Inicio", "Órdenes", "Agenda"], perfil: "técnico o despacho" },
        { usuario: VENDEDORA, accesos: ["Inicio", "Comercial", "Agenda"], perfil: "ventas" },
        { usuario: SOPORTE, accesos: ["Inicio", "Tickets"], perfil: "soporte (sin la bandeja: no la ve)" },
    ]) {
        test(`Inicio · accesos del rol · Avisos · Más: ${perfil}`, async ({ page }) => {
            await abrir(page, "/", usuario);
            await expect(nav(page).getByRole("link")).toHaveText(accesos);
            await expect(nav(page).getByRole("button")).toHaveText(["Avisos", "Más"]);
            // Avisos, una sola vez: en la barra y no en el encabezado.
            await expect(page.getByRole("button", { name: /^Avisos/ })).toHaveCount(1);
            await expect(page.getByRole("group", { name: "Lo que vigilas" }).getByRole("button", { name: /^Avisos/ })).toHaveCount(0);
        });
    }

    test("flota a 12 px y ya no se compacta al desplazar", async ({ page }) => {
        await abrir(page, "/tickets");
        await expect(page.locator("[data-ticket]").filter({ visible: true }).first()).toBeVisible();
        const caja = await nav(page).boundingBox();
        expect(Math.round(caja?.x ?? 0)).toBe(12);
        await page.evaluate(() => window.scrollTo(0, 600));
        await page.waitForTimeout(400);
        expect((await nav(page).boundingBox())?.height).toBe(caja?.height);
        await expect(nav(page)).not.toHaveAttribute("data-compacta");
    });

    test("los botones de las cápsulas del encabezado miden 44 px", async ({ page }) => {
        await abrir(page, "/");
        await expect(page.getByRole("heading", { name: "Hola, Ana" })).toBeVisible();
        for (const nombre of ["Buscador global", /^Tu cuenta/]) {
            expect((await page.getByRole("button", { name: nombre }).boundingBox())?.height).toBe(44);
        }
    });
});

test.describe("escritorio", () => {
    test.beforeEach(({ page }) => {
        test.skip(esTelefono(page), "Solo en escritorio");
    });

    test("sin barra de navegación abajo (manda el menú lateral) y la isla no reserva espacio si no está", async ({ page }) => {
        await abrir(page, "/");
        await expect(page.getByRole("heading", { name: "Hola, Ana" })).toBeVisible();
        await expect(nav(page)).toHaveCount(0);
        expect(await page.locator("#contenido").evaluate((n) => getComputedStyle(n).paddingBottom)).toBe("16px");
        // El mapa no se desplaza por un espacio reservado de más.
        await page.goto("/mapa");
        await page.waitForTimeout(800);
        // Sin isla no hay espacio de más abajo (el relleno de siempre, 16 px).
        expect(await page.locator("#contenido").evaluate((n) => getComputedStyle(n).paddingBottom)).toBe("16px");
        expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--iris-isla-dinamica-reserva").trim())).toBe("0px");
    });

    test("encabezado en dos cápsulas de vidrio", async ({ page }) => {
        await abrir(page, "/");
        const haces = page.getByRole("group", { name: "Lo que haces" });
        const vigilas = page.getByRole("group", { name: "Lo que vigilas" });
        await expect(haces.getByRole("button", { name: "Buscador global" })).toBeVisible();
        await expect(haces.getByRole("link", { name: "Ticket", exact: true })).toBeVisible();
        await expect(vigilas.getByRole("button", { name: /^Avisos/ })).toBeVisible();
        for (const capsula of [haces, vigilas]) {
            const caja = await capsula.boundingBox();
            expect(caja?.y).toBe(16);
            expect(caja?.height).toBe(52);
            expect(await capsula.evaluate((n) => getComputedStyle(n).backdropFilter)).toMatch(/blur/);
        }
    });
});

test("con menos movimiento la isla entra sin animación", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await abrir(page, "/administracion/apariencia");
    await formulario(page).getByRole("textbox", { name: "Nombre de la marca" }).fill("RedSur");
    await expect(isla(page)).toBeVisible();
    expect(await isla(page).evaluate((n) => getComputedStyle(n).animationName)).toBe("none");
});
