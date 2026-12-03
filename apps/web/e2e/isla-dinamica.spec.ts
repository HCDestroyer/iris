import { expect, test, type Locator, type Page } from "@playwright/test";
import { ADMIN, DESPACHO, SOPORTE, VENDEDORA, conSesion, simularApi } from "./api-falsa";
import { esTelefono } from "./ayudas";

/*
 * Isla dinámica y encabezado en cápsulas (decisión del PM, dic. 2026). La misma isla en el teléfono y
 * en escritorio: la acción principal de la pantalla, los dos accesos del rol (e Inicio en el
 * teléfono, donde no hay menú lateral) y «Más»; flota, se compacta al bajar y vuelve al subir. Los
 * avisos van en la cápsula «lo que vigilas» del encabezado. En los 4 proyectos (claro y oscuro).
 */

const isla = (page: Page) => page.getByRole("navigation", { name: "Accesos rápidos" });

/** Contraste WCAG del texto sobre la isla (su fondo, con su alfa, compuesto sobre blanco o negro). */
async function contrasteSobre(objetivo: Locator, detras: "blanco" | "negro"): Promise<number> {
    return objetivo.evaluate((nodo, fondoDetras) => {
        const numeros = (c: string) => (c.match(/[\d.]+/g) ?? []).map(Number);
        const contenedor = nodo.closest('[data-slot="isla-dinamica"]') as HTMLElement;
        const [fr = 0, fg = 0, fb = 0, fa = 1] = numeros(getComputedStyle(contenedor).backgroundColor);
        const base = fondoDetras === "blanco" ? 255 : 0;
        const fondo = [fr, fg, fb].map((v) => v * fa + base * (1 - fa));
        const texto = numeros(getComputedStyle(nodo).color).slice(0, 3);
        const lum = (rgb: number[]) => {
            const [r = 0, g = 0, b = 0] = rgb.map((v) => {
                const s = v / 255;
                return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const [a, b] = [lum(fondo), lum(texto)].sort((x, y) => y - x) as [number, number];
        return (a + 0.05) / (b + 0.05);
    }, detras);
}

/** Lo último del contenido de la pantalla nunca queda debajo de la isla. */
async function sinTapar(page: Page, ultimo: Locator) {
    const fondo = await ultimo.boundingBox();
    const tapa = await isla(page).boundingBox();
    expect(fondo).not.toBeNull();
    expect((fondo?.y ?? 0) + (fondo?.height ?? 0)).toBeLessThanOrEqual(tapa?.y ?? 0);
}

/** Lista larga de prueba (como la de cualquier pantalla con muchas filas) al final del contenido. */
async function alargar(page: Page) {
    await page.locator("#contenido").evaluate((n) => {
        const relleno = document.createElement("div");
        relleno.style.height = "2400px";
        n.firstElementChild?.append(relleno);
    });
}

/** Desplaza lo que se desplaza en cada tamaño: la página en el teléfono, el área de trabajo en escritorio. */
async function desplazar(page: Page, y: number | "fondo") {
    await page.evaluate(
        ([destino, telefono]) => {
            const caja = telefono ? document.documentElement : (document.getElementById("contenido") as HTMLElement);
            const top = destino === "fondo" ? caja.scrollHeight : Number(destino);
            if (telefono) window.scrollTo(0, top);
            else caja.scrollTo(0, top);
        },
        [y, esTelefono(page)] as const,
    );
}

for (const { usuario, accesos, perfil } of [
    { usuario: ADMIN, accesos: ["Tickets", "Órdenes"], perfil: "supervisor o admin" },
    { usuario: DESPACHO, accesos: ["Órdenes", "Agenda"], perfil: "técnico o despacho" },
    { usuario: VENDEDORA, accesos: ["Comercial", "Agenda"], perfil: "ventas" },
    { usuario: SOPORTE, accesos: ["Tickets"], perfil: "soporte (sin la bandeja: no la ve)" },
]) {
    test(`accesos de la isla por rol, en los dos tamaños: ${perfil}`, async ({ page, context, baseURL }) => {
        await conSesion(context, baseURL ?? "", usuario.correo);
        await simularApi(page);
        await page.goto("/");
        const nav = isla(page);
        // Inicio solo en el teléfono: en escritorio ya está en el menú lateral.
        await expect(nav.getByRole("link")).toHaveText(esTelefono(page) ? ["Inicio", ...accesos] : accesos);
        if (esTelefono(page)) await expect(nav.getByRole("link", { name: "Inicio" })).toHaveAttribute("aria-current", "page");
        await expect(nav.getByRole("button").last()).toHaveText("Más");
        // Los avisos van una sola vez: en la cápsula del encabezado, no en la isla.
        await expect(page.getByRole("button", { name: /^Avisos/ })).toHaveCount(1);
        await expect(page.getByRole("group", { name: "Lo que vigilas" }).getByRole("button", { name: /^Avisos/ })).toBeVisible();
        await expect(nav.getByRole("button", { name: /^Avisos/ })).toHaveCount(0);
    });
}

test("flota a 12 px sin barra de fondo; se compacta al bajar, vuelve al subir y no tapa el contenido", async ({ page, context, baseURL }) => {
    await conSesion(context, baseURL ?? "", ADMIN.correo);
    await simularApi(page);
    await page.goto("/tickets");
    await expect(page.locator("[data-ticket]").filter({ visible: true }).first()).toBeVisible();
    await alargar(page);
    const nav = isla(page);
    const caja = await nav.boundingBox();
    const ancho = page.viewportSize()?.width ?? 390;
    const alto = page.viewportSize()?.height ?? 844;
    expect(Math.round(alto - (caja?.y ?? 0) - (caja?.height ?? 0))).toBe(12);
    if (esTelefono(page)) {
        expect(Math.round(caja?.x ?? 0)).toBe(12);
        expect(Math.round((caja?.x ?? 0) + (caja?.width ?? 0))).toBe(ancho - 12);
    } else {
        // Centrada entre el menú (296 px) y el borde derecho (16 px).
        expect(Math.abs((caja?.x ?? 0) + (caja?.width ?? 0) / 2 - (296 + ancho - 16) / 2)).toBeLessThanOrEqual(2);
    }
    expect(await nav.evaluate((n) => getComputedStyle(n).backdropFilter)).toMatch(/blur/);
    await expect(nav).not.toHaveAttribute("data-compacta");
    // Arriba se ve «Nuevo ticket» de la pantalla: la isla no lo repite.
    await expect(nav.getByRole("button", { name: "Nuevo ticket" })).toHaveCount(0);

    // Al bajar: compacta (solo íconos y más baja).
    await desplazar(page, 600);
    await expect(nav).toHaveAttribute("data-compacta", "true");
    await expect.poll(async () => (await nav.boundingBox())?.height ?? 0).toBeLessThan(caja?.height ?? 0);
    await expect(nav.getByText("Órdenes", { exact: true })).toHaveClass(/sr-only/);
    // En el teléfono, el «Nuevo ticket» de la pantalla ya no se ve: la isla lo ofrece. En escritorio
    // no: «Ticket» sigue en el encabezado.
    await expect(nav.getByRole("button", { name: "Nuevo ticket" })).toHaveCount(esTelefono(page) ? 1 : 0);

    // Al subir vuelve a su tamaño.
    await desplazar(page, 400);
    await expect(nav).not.toHaveAttribute("data-compacta");
    await expect.poll(async () => Math.round((await nav.boundingBox())?.height ?? 0)).toBe(Math.round(caja?.height ?? 0));

    // Hasta abajo: lo último queda por encima de la isla.
    await desplazar(page, "fondo");
    await page.waitForTimeout(400);
    await sinTapar(page, page.locator("#contenido > div > *").last());
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test("con menos movimiento no se compacta ni anima", async ({ page, context, baseURL }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await conSesion(context, baseURL ?? "", ADMIN.correo);
    await simularApi(page);
    await page.goto("/tickets");
    await expect(page.locator("[data-ticket]").filter({ visible: true }).first()).toBeVisible();
    await alargar(page);
    await desplazar(page, 600);
    await page.waitForTimeout(300);
    await expect(isla(page)).not.toHaveAttribute("data-compacta");
    expect(Number.parseFloat(await isla(page).evaluate((n) => getComputedStyle(n).transitionDuration))).toBeLessThan(0.01);
});

test("foco: con el teclado adentro está completa, el foco se ve y el texto pasa 4,5:1 con lo claro u oscuro detrás", async ({ page, context, baseURL }) => {
    await conSesion(context, baseURL ?? "", ADMIN.correo);
    await simularApi(page);
    await page.goto("/tickets");
    await expect(page.locator("[data-ticket]").filter({ visible: true }).first()).toBeVisible();
    await alargar(page);
    await desplazar(page, 600);
    const nav = isla(page);
    await expect(nav).toHaveAttribute("data-compacta", "true");
    const tickets = nav.getByRole("link", { name: /^Tickets/ });
    const ordenes = nav.getByRole("link", { name: "Órdenes y tareas" });
    await tickets.focus();
    await page.keyboard.press("Tab");
    await expect(ordenes).toBeFocused();
    await expect(ordenes).toHaveAttribute("data-focus-visible", "true");
    expect(await ordenes.evaluate((n) => getComputedStyle(n).outlineStyle)).toBe("solid");
    await expect(nav).not.toHaveAttribute("data-compacta");
    for (const detras of ["blanco", "negro"] as const) {
        expect(await contrasteSobre(nav.getByText("Órdenes", { exact: true }), detras)).toBeGreaterThanOrEqual(4.5);
        expect(await contrasteSobre(nav.getByText("Más", { exact: true }), detras)).toBeGreaterThanOrEqual(4.5);
    }
});

test("«Más»: en el teléfono, el menú completo en una hoja; en escritorio, las fichas recientes", async ({ page, context, baseURL }) => {
    await conSesion(context, baseURL ?? "", ADMIN.correo);
    await simularApi(page);
    await page.goto("/tickets/1");
    await expect(page.getByTestId("ficha-cliente")).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Ruta de navegación" }).filter({ visible: true })).toContainText("TK-000101");
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Hola, Ana" })).toBeVisible();
    await isla(page).getByRole("button", { name: /^Más/ }).click();
    if (esTelefono(page)) {
        const hoja = page.getByRole("dialog", { name: "Más" });
        await expect(hoja.getByRole("navigation", { name: "Principal" }).getByRole("link", { name: "Mapa" })).toBeVisible();
    } else {
        await expect(page.getByRole("menuitem", { name: "Ticket TK-000101" })).toBeVisible();
        await page.getByRole("menuitem", { name: "Ticket TK-000101" }).click();
        await expect(page).toHaveURL(/\/tickets\/1$/);
    }
});

test("Inicio: la acción principal «Crear» va en la isla (en escritorio, en el encabezado)", async ({ page, context, baseURL }) => {
    await conSesion(context, baseURL ?? "", ADMIN.correo);
    await simularApi(page);
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Hola, Ana" })).toBeVisible();
    const crear = isla(page).getByRole("button", { name: "Crear" });
    if (!esTelefono(page)) {
        await expect(crear).toHaveCount(0);
        await expect(page.getByRole("group", { name: "Lo que haces" }).getByRole("button", { name: "Crear" })).toBeVisible();
        return;
    }
    await crear.click();
    await expect(page.getByRole("menuitem")).toHaveText(["Nuevo ticket", "Nueva orden", "Nuevo prospecto"]);
    await page.keyboard.press("Escape");
    await desplazar(page, "fondo");
    await page.waitForTimeout(400);
    await sinTapar(page, page.locator("#contenido > div > *").last());
});

test("lista sin acceso en el encabezado: su acción principal aparece en la isla al perder de vista la de la pantalla", async ({ page, context, baseURL }) => {
    await conSesion(context, baseURL ?? "", ADMIN.correo);
    await simularApi(page);
    await page.goto("/comercial");
    await expect(page.getByRole("heading", { name: "Comercial" })).toBeVisible();
    const nav = isla(page);
    await expect(page.getByRole("link", { name: "Nuevo prospecto" })).toBeVisible();
    await expect(nav.getByRole("button", { name: "Nuevo prospecto" })).toHaveCount(0);
    // Se esconde el botón de la pantalla (como al bajar por una lista larga): la isla lo ofrece.
    await page.getByRole("link", { name: "Nuevo prospecto" }).evaluate((n) => {
        (n as HTMLElement).style.display = "none";
        window.dispatchEvent(new Event("resize"));
    });
    const accion = nav.getByRole("button", { name: "Nuevo prospecto" });
    await expect(accion).toBeVisible();
    await accion.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/comercial\/nuevo$/);
    // En un formulario la isla se va (la acción es «Guardar»).
    await expect(page.locator('[data-slot="isla-dinamica"]')).toBeHidden();
});

test.describe("escritorio", () => {
    test.beforeEach(({ page }) => {
        test.skip(esTelefono(page), "Solo en escritorio");
    });

    test("encabezado en dos cápsulas de vidrio: lo que haces a la izquierda, lo que vigilas a la derecha", async ({ page, context, baseURL }) => {
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await simularApi(page);
        await page.goto("/");
        await expect(page.getByRole("heading", { name: "Hola, Ana" })).toBeVisible();
        const haces = page.getByRole("group", { name: "Lo que haces" });
        const vigilas = page.getByRole("group", { name: "Lo que vigilas" });
        await expect(haces.getByRole("button", { name: "Buscador global" })).toBeVisible();
        await expect(haces.getByRole("link", { name: "Ticket", exact: true })).toBeVisible();
        await expect(haces.getByRole("link", { name: "Orden", exact: true })).toBeVisible();
        await expect(haces.getByRole("button", { name: "Crear" })).toBeVisible();
        await expect(vigilas.getByRole("button", { name: /^Avisos/ })).toBeVisible();
        await expect(vigilas.getByRole("button", { name: /^Tu cuenta/ })).toBeVisible();
        for (const capsula of [haces, vigilas]) {
            const caja = await capsula.boundingBox();
            expect(caja?.y).toBe(16);
            expect(caja?.height).toBe(52);
            expect(await capsula.evaluate((n) => getComputedStyle(n).backdropFilter)).toMatch(/blur/);
        }
        // Los botones de adentro no son islas sueltas: sin sombra propia.
        expect(await haces.getByRole("button", { name: "Buscador global" }).evaluate((n) => getComputedStyle(n).boxShadow)).toMatch(/^(none|(rgba\(0, 0, 0, 0\)[^,]*(, )?)+)$/);
        // Entre las dos cápsulas, el lienzo (sin barra de fondo).
        const a = await haces.boundingBox();
        const b = await vigilas.boundingBox();
        expect((b?.x ?? 0) - ((a?.x ?? 0) + (a?.width ?? 0))).toBeGreaterThan(100);
    });

    test("en la bandeja no hay isla (su redactor va abajo)", async ({ page, context, baseURL }) => {
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await simularApi(page);
        await page.goto("/conversaciones");
        await expect(page.locator('[data-slot="bandeja"]')).toBeVisible();
        await expect(page.locator('[data-slot="isla-dinamica"]')).toHaveCount(0);
    });
});
