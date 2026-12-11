import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, DESPACHO, EMPRESAS, conSesion, simularApi } from "./api-falsa";
import { barraInferior, esTelefono, hojaMas, menu, panelCuenta } from "./ayudas";
import { esperarSinDesbordes } from "./desbordes";

/*
 * Fase 4 del rediseño (menú): grupos por tarea (Inicio · Atención · Campo · Negocio · Ajustes al pie,
 * «Equipo» fuera del menú porque tiene su botón arriba); en la isla compacta, Atención y Campo a la
 * vista. En el teléfono, «Más» a pantalla completa con buscador, la fila de la cuenta y el resto del
 * menú sin repetir lo de la barra; la fila abre el cajón del perfil desde abajo (filas de 48 px,
 * «Cerrar sesión» aparte y en rojo). Todo filtrado por permisos. Con MENU_CAPTURAS=<carpeta> guarda
 * capturas.
 */

const carpeta = process.env.MENU_CAPTURAS;
async function capturar(page: Page, que: string) {
    if (!carpeta) return;
    const [dispositivo, tema] = test.info().project.name.split("-");
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(carpeta, `${que}-${dispositivo}-${tema}.png`) });
}

async function abrir(page: Page, correo = ADMIN.correo) {
    await simularApi(page, { empresas: [EMPRESAS[0] ?? { id: 10, nombre: "Cable Norte" }], despacho: true });
    await conSesion(page.context(), test.info().project.use.baseURL ?? "", correo);
    await page.goto("/");
    await expect(page.getByRole("heading", { name: /^Hola, / })).toBeVisible();
}

test("escritorio: grupos por tarea; compacta con Atención y Campo a la vista y Negocio en su grupo", async ({ page }) => {
    test.skip(esTelefono(page), "Solo en escritorio");
    await abrir(page);
    const nav = menu(page);
    await expect(nav.getByRole("list", { name: "Atención" }).getByRole("link")).toHaveText([/^Tickets/, /^Conversaciones/]);
    await expect(nav.getByRole("list", { name: "Campo" }).getByRole("link")).toHaveText(["Órdenes y tareas", "Agenda", "Mapa", "Técnicos"]);
    await expect(nav.getByRole("link", { name: /^Equipo/ })).toHaveCount(0);
    await capturar(page, "menu-expandido");
    await page.getByRole("button", { name: "Contraer menú" }).click();
    // Compacta: los de todos los días a un clic, separados por una línea; Negocio abre su grupo al lado.
    await expect(menu(page).getByRole("link", { name: /^Órdenes y tareas/ })).toBeVisible();
    await expect(menu(page).getByRole("link", { name: /^Conversaciones/ })).toBeVisible();
    await expect(page.locator('[data-slot="grupo-diario-riel"]')).toHaveCount(2);
    await expect(page.getByRole("button", { name: "Negocio: abrir el grupo" })).toBeVisible();
    await esperarSinDesbordes(page);
    await capturar(page, "menu-compacto");
    await page.getByRole("button", { name: "Expandir menú" }).click();
});

test("teléfono: «Más» a pantalla completa, sin repetir la barra, con buscador y la fila de la cuenta", async ({ page }) => {
    test.skip(!esTelefono(page), "Solo en el teléfono");
    await abrir(page);
    await expect(barraInferior(page).getByRole("link")).toHaveText(["Inicio", "Tickets", "Órdenes"]);
    await barraInferior(page).getByRole("button", { name: "Más" }).click();
    const mas = hojaMas(page);
    await expect(mas).toBeVisible();
    // Entra con su animación: se espera a que ocupe toda la pantalla.
    await expect.poll(async () => JSON.stringify(await mas.boundingBox())).toBe(JSON.stringify({ x: 0, y: 0, width: 390, height: 844 }));
    const nav = mas.getByRole("navigation", { name: "Principal" });
    // Lo de la barra no se repite; el resto, por grupos, y «Ajustes» al final.
    for (const n of [/^Inicio$/, /^Tickets/, /^Órdenes/]) await expect(nav.getByRole("link", { name: n })).toHaveCount(0);
    await expect(nav.getByRole("list", { name: "Atención" }).getByRole("link")).toHaveText([/^Conversaciones/]);
    await expect(nav.getByRole("list", { name: "Campo" }).getByRole("link")).toHaveText(["Agenda", "Mapa", "Técnicos"]);
    await expect(nav.getByRole("list", { name: "Negocio" }).getByRole("link")).toHaveText(["Comercial", "Encuestas", "Reportes"]);
    await expect(nav.getByRole("link").last()).toHaveText("Ajustes");
    // Filas de 48 px.
    const alto = await nav.getByRole("link", { name: "Mapa" }).boundingBox();
    expect(alto?.height).toBeGreaterThanOrEqual(48);
    await esperarSinDesbordes(page);
    await capturar(page, "mas");
    // Buscar: el menú y las pantallas de Ajustes, en una lista plana.
    const buscar = mas.getByRole("searchbox", { name: "Buscar en el menú" });
    await buscar.fill("whatsapp");
    await expect(nav.getByRole("link", { name: /Números de WhatsApp/ })).toBeVisible();
    await capturar(page, "mas-buscando");
    await buscar.fill("zzz");
    await expect(mas.getByRole("status")).toHaveText("Nada coincide con «zzz».");
    await buscar.fill("mapa");
    await nav.getByRole("link", { name: /^Mapa/ }).click();
    await expect(mas).toHaveCount(0);
    await expect(page).toHaveURL(/\/mapa$/);
});

test("teléfono: la fila de la cuenta cierra «Más» y abre el cajón del perfil", async ({ page }) => {
    test.skip(!esTelefono(page), "Solo en el teléfono");
    await abrir(page);
    await barraInferior(page).getByRole("button", { name: "Más" }).click();
    await hojaMas(page).getByRole("button", { name: /^Tu perfil: Ana López/ }).click();
    await expect(hojaMas(page)).toHaveCount(0);
    const cajon = panelCuenta(page);
    await expect(cajon).toBeVisible();
    // Sube desde abajo y llega al borde.
    await expect.poll(async () => Math.round(((await cajon.boundingBox())?.y ?? 0) + ((await cajon.boundingBox())?.height ?? 0))).toBe(844);
    await expect(cajon).toContainText(ADMIN.correo);
    await expect(cajon).toContainText("Cable Norte");
    await expect(cajon.getByRole("menuitem", { name: "Ayuda de esta pantalla" })).toBeVisible();
    const salir = cajon.getByRole("menuitem", { name: "Cerrar sesión" });
    expect((await salir.boundingBox())?.height).toBeGreaterThanOrEqual(48);
    await expect(salir).toHaveClass(/text-danger/);
    await esperarSinDesbordes(page);
    await capturar(page, "cajon-perfil");
    await page.keyboard.press("Escape");
    await expect(cajon).toHaveCount(0);
    // El avatar del encabezado abre el mismo cajón.
    await page.getByRole("button", { name: /^Tu cuenta/ }).click();
    await expect(panelCuenta(page).getByRole("menuitem", { name: "Mi perfil" })).toBeVisible();
});

test("filtrado por permisos: despacho ve Campo y no ve Negocio", async ({ page }) => {
    await abrir(page, DESPACHO.correo);
    if (esTelefono(page)) {
        await barraInferior(page).getByRole("button", { name: "Más" }).click();
        const nav = hojaMas(page).getByRole("navigation", { name: "Principal" });
        await expect(nav.getByRole("link", { name: "Mapa" })).toBeVisible();
        await expect(nav.getByRole("list", { name: "Negocio" })).toHaveCount(0);
        return;
    }
    const nav = menu(page);
    await expect(nav.getByRole("list", { name: "Campo" })).toBeVisible();
    await expect(nav.getByRole("list", { name: "Negocio" })).toHaveCount(0);
});
