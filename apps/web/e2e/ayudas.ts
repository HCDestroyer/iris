import { expect, type Locator, type Page } from "@playwright/test";

type Nombre = string | RegExp;

/**
 * La isla dinámica (solo existe con algo pendiente): en los formularios del panel lleva «Cambios
 * sin guardar», «Descartar» y «Guardar» (o su texto: «Crear orden»…), y el error del envío.
 */
export function islaDinamica(page: Page) {
    return page.locator('[data-slot="isla-dinamica-capsula"]');
}

/** Un botón de la isla dinámica («Guardar», «Crear orden», «Descartar», «Reintentar»…). */
export function botonIsla(page: Page, nombre: Nombre) {
    return islaDinamica(page).getByRole("button", { name: nombre, exact: typeof nombre === "string" });
}

/**
 * El botón principal de la isla: «Guardar» (o su texto, «Crear orden»…) o, tras un error del envío,
 * «Reintentar». Lo que la persona pulsa para enviar el formulario.
 */
export function guardarIsla(page: Page) {
    return islaDinamica(page).locator('[data-slot="boton-isla"][data-tono="principal"]');
}

/**
 * Salir con cambios sin guardar no sale: se queda en la misma pantalla, la isla se sacude y dice
 * «Tienes cambios sin guardar» (sin diálogo).
 */
export async function salidaBloqueada(page: Page, intentar: () => Promise<unknown>) {
    const antes = page.url();
    await intentar();
    await expect(islaDinamica(page)).toContainText("Tienes cambios sin guardar");
    await expect(page).toHaveURL(antes);
    await expect(page.getByRole("alertdialog", { name: "¿Descartar los cambios?" })).toHaveCount(0);
    // Se espera a que deje de sacudirse: al volver a «N cambios sin guardar» cambia de ancho y sus
    // botones se mueven (un clic en ese momento podría caer en otro botón).
    await expect(islaDinamica(page)).not.toHaveAttribute("data-sacude", /.*/, { timeout: 5_000 });
}

/** Por debajo de `lg` (1024 px) no hay barra lateral: barra inferior y «Más». */
export function esTelefono(page: Page): boolean {
    return (page.viewportSize()?.width ?? 0) < 1024;
}

/** Barra inferior del teléfono (Inicio, Tickets, Órdenes, Agenda y «Más»). */
export function barraInferior(page: Page) {
    return page.getByRole("navigation", { name: "Accesos rápidos" });
}

/** «Más» del teléfono a pantalla completa (el resto del menú, con buscador y la fila de la cuenta). */
export function hojaMas(page: Page) {
    return page.getByRole("dialog", { name: "Más" });
}

/** En el teléfono abre «Más»; en escritorio no hace nada (el menú está en la barra lateral). */
export async function abrirMenu(page: Page) {
    if (esTelefono(page) && (await hojaMas(page).count()) === 0) {
        await barraInferior(page).getByRole("button", { name: "Más" }).click();
        await expect(hojaMas(page)).toBeVisible();
    }
}

/**
 * La cuenta: en escritorio el panel del encabezado; en el teléfono el cajón del perfil (desde abajo).
 * Identidad, disponibilidad, «Recibir llamadas» (teléfono), empresa, tema y las opciones.
 */
export function panelCuenta(page: Page) {
    return page.getByRole("dialog", { name: /^Tu cuenta/ });
}

/** Cierra «Más» (teléfono) o la cuenta (panel o cajón) si está abierto. */
export async function cerrarMenu(page: Page) {
    if (esTelefono(page) && (await hojaMas(page).count()) > 0) {
        await page.keyboard.press("Escape");
        await expect(hojaMas(page)).toHaveCount(0);
    } else if ((await panelCuenta(page).count()) > 0) {
        await page.keyboard.press("Escape");
        await expect(panelCuenta(page)).toHaveCount(0);
    }
}

/** Menú principal visible (barra lateral, o en el teléfono la lista de «Más»). */
export function menu(page: Page) {
    return page.getByRole("navigation", { name: "Principal" }).filter({ visible: true });
}

/**
 * Enlace de una entrada del menú: en escritorio, la barra lateral; en el teléfono, la barra
 * inferior si está ahí y, si no, la lista de «Más» (que deja abierta).
 */
export async function enlaceMenu(page: Page, nombre: Nombre) {
    if (!esTelefono(page)) return menu(page).getByRole("link", { name: nombre });
    if ((await hojaMas(page).count()) === 0) {
        await expect(barraInferior(page)).toBeVisible();
        const enBarra = barraInferior(page).getByRole("link", { name: nombre });
        if ((await enBarra.count()) > 0) return enBarra;
        await abrirMenu(page);
    }
    return menu(page).getByRole("link", { name: nombre });
}

/** Va a una entrada del menú, esté donde esté según el tamaño de la pantalla. */
export async function irA(page: Page, nombre: Nombre) {
    await (await enlaceMenu(page, nombre)).click();
}

/**
 * La lista de Ajustes (catálogo único): la isla de la izquierda en escritorio; en el teléfono, el
 * índice a pantalla completa de «Ajustes».
 */
export function listaAjustes(page: Page) {
    return page.getByRole("navigation", { name: "Ajustes", exact: true }).filter({ visible: true });
}

/** Entra a «Ajustes» desde el menú y abre una pantalla de su lista (escritorio y teléfono). */
export async function irAAjuste(page: Page, nombre: Nombre) {
    await irA(page, "Ajustes");
    await listaAjustes(page).getByRole("link", { name: nombre }).click();
}

/** Ninguna de estas entradas está en el menú (en el teléfono: ni en la barra inferior ni en «Más»). */
export async function sinEntradas(page: Page, nombres: readonly Nombre[]) {
    if (!esTelefono(page)) {
        for (const n of nombres) await expect(menu(page).getByRole("link", { name: n })).toHaveCount(0);
        return;
    }
    await cerrarMenu(page);
    await expect(barraInferior(page)).toBeVisible();
    for (const n of nombres) await expect(barraInferior(page).getByRole("link", { name: n })).toHaveCount(0);
    await abrirMenu(page);
    for (const n of nombres) await expect(hojaMas(page).getByRole("link", { name: n })).toHaveCount(0);
    await cerrarMenu(page);
}

/** Abre la cuenta: el panel de «Tu cuenta» en escritorio, el cajón del perfil en el teléfono (mismo botón). */
export async function abrirCuenta(page: Page) {
    await cerrarMenu(page);
    await page.getByRole("button", { name: /^Tu cuenta/ }).click();
    await expect(panelCuenta(page).getByRole("menu", { name: "Tu cuenta" })).toBeVisible();
}

/** Selector de la empresa activa: en la cuenta (panel en escritorio, cajón del perfil en el teléfono). */
export async function selectorEmpresa(page: Page) {
    if (esTelefono(page) && (await hojaMas(page).count()) > 0) await cerrarMenu(page);
    if ((await panelCuenta(page).count()) === 0) {
        await page.getByRole("button", { name: /^Tu cuenta/ }).click();
        await expect(panelCuenta(page)).toBeVisible();
    }
    return page.getByLabel("Empresa activa").filter({ visible: true });
}

export async function entrar(page: Page, correo: string, contrasena: string) {
    await page.getByLabel("Correo").fill(correo);
    await page.getByLabel("Contraseña").fill(contrasena);
    await page.getByRole("button", { name: "Entrar" }).click();
}

/**
 * Confirmación abierta (`role="alertdialog"`), sin contar los avisos emergentes: HeroUI los
 * anuncia también como `alertdialog` (no modales) dentro de la región de notificaciones.
 */
export function confirmacion(page: Page) {
    return page.getByRole("alertdialog").and(page.locator(':not([data-slot="toast"])'));
}

/** Aviso de error de la pantalla (no el anunciador de rutas de Next, que también es role=alert). */
export function avisoError(page: Page) {
    return page.locator('[data-slot="aviso"][role="alert"]');
}

/** Abre la pestaña `nombre` de una ficha (Resumen, Conversación, Argos…). */
export async function pestana(page: Page, nombre: string) {
    await page.getByRole("tab", { name: nombre, exact: true }).click();
    await expect(page.getByRole("tab", { name: nombre, exact: true })).toHaveAttribute("aria-selected", "true");
}

/** Abre el menú `⋯` de una fila de `ListaFilas` («Acciones de <nombre>») y lo devuelve. */
export async function abrirMenuFila(page: Page, nombre: string) {
    await page.getByRole("button", { name: `Acciones de ${nombre}`, exact: true }).filter({ visible: true }).click();
    const menu = page.getByRole("menu", { name: `Acciones de ${nombre}`, exact: true });
    await expect(menu).toBeVisible();
    return menu;
}

/** Elige `accion` en el menú `⋯` de la fila. */
export async function accionFila(page: Page, nombre: string, accion: string) {
    const menu = await abrirMenuFila(page, nombre);
    await menu.getByRole("menuitem", { name: accion, exact: true }).click();
}

/** Comprueba si el menú `⋯` de la fila ofrece `accion` (lo abre, mira y lo cierra con Escape). */
export async function ofreceAccionFila(page: Page, nombre: string, accion: string, ofrece: boolean) {
    const menu = await abrirMenuFila(page, nombre);
    await expect(menu.getByRole("menuitem", { name: accion, exact: true })).toHaveCount(ofrece ? 1 : 0);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
}

/**
 * Ningún menú `⋯` de las filas visibles de `lista` ofrece `accion`: abre cada uno, mira y lo cierra.
 * Exige que haya al menos una fila con menú (si no, la prueba no probaría nada).
 */
export async function ningunaFilaOfrece(page: Page, lista: Locator, accion: string) {
    const botones = lista.getByRole("button", { name: /^Acciones de / }).filter({ visible: true });
    await expect(botones.first()).toBeVisible();
    const n = await botones.count();
    for (let i = 0; i < n; i++) {
        await botones.nth(i).click();
        const menu = page.getByRole("menu").filter({ visible: true });
        await expect(menu).toBeVisible();
        await expect(menu.getByRole("menuitem", { name: accion, exact: true })).toHaveCount(0);
        await page.keyboard.press("Escape");
        await expect(menu).toHaveCount(0);
    }
}

/**
 * Retiene la primera respuesta de la API a `metodo` + `url` hasta `soltar()`, y luego la deja seguir a
 * la API simulada (`route.fallback`). Sirve para afirmar un estado de carga: la API simulada contesta
 * al instante y, sin retenerla, «Cargando…» puede no llegar a verse nunca. Se registra después de
 * `simularApi`, así que se consulta antes que ella. Los pedidos siguientes pasan sin esperar.
 */
export async function retenerRespuesta(page: Page, url: RegExp, metodo = "POST") {
    let soltar: () => void = () => undefined;
    const suelta = new Promise<void>((r) => (soltar = r));
    let retenida = false;
    await page.route(url, async (route) => {
        if (route.request().method() !== metodo || retenida) return route.fallback();
        retenida = true;
        await suelta;
        // La página pudo irse mientras se retenía.
        await route.fallback().catch(() => undefined);
    });
    return { soltar: () => soltar() };
}
