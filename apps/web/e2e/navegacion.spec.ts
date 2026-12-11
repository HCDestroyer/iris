import { expect, test, type Page } from "@playwright/test";
import { ADMIN, EMPRESAS, conSesion, simularApi } from "./api-falsa";
import { abrirMenu, barraInferior, cerrarMenu, esTelefono, hojaMas, menu, selectorEmpresa } from "./ayudas";
import { elegirOpcion } from "./controles";

// Fase 1 de la interfaz: barra lateral agrupada y contraíble, migas, buscador global (Ctrl/⌘ + K),
// avisos emergentes tras una acción y, en el teléfono, barra inferior con «Más».

const migas = (page: Page) => page.getByRole("navigation", { name: "Ruta de navegación" }).filter({ visible: true });
const avisos = (page: Page) => page.getByRole("region", { name: /notificaci/ });

test.beforeEach(async ({ context, baseURL }) => {
    await conSesion(context, baseURL ?? "", ADMIN.correo);
});

test("menú isla agrupado; en escritorio se compacta a ícono y nombre corto y lo recuerda; en el teléfono hay barra de navegación", async ({ page }) => {
    await simularApi(page);
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Hola, Ana" })).toBeVisible();
    if (esTelefono(page)) {
        // Sin barra lateral: la barra inferior y «Más» la reemplazan.
        await expect(page.getByRole("complementary", { name: "Barra lateral" })).toBeHidden();
        await expect(barraInferior(page)).toBeVisible();
        await expect(page.getByRole("button", { name: "Contraer menú" })).toBeHidden();
        return;
    }
    const nav = menu(page);
    // Grupos por tarea (fase 4): Inicio sin título, Atención y Campo (todos los días), Negocio y «Ajustes».
    for (const grupo of ["Inicio", "Atención", "Campo", "Negocio", "Ajustes"]) {
        await expect(nav.getByRole("list", { name: grupo })).toBeVisible();
    }
    await expect(nav.getByRole("list", { name: "Inicio" }).getByRole("link")).toHaveText(["Inicio"]);
    // Tickets lleva su contador (del resumen de la bandeja). «Equipo» no está: tiene su botón arriba.
    await expect(nav.getByRole("list", { name: "Atención" }).getByRole("link")).toHaveText([/^Tickets\d+$/, /^Conversaciones\d*$/]);
    await expect(nav.getByRole("list", { name: "Campo" }).getByRole("link")).toHaveText([/^Órdenes y tareas$/, /^Agenda$/, /^Mapa$/, /^Técnicos$/]);
    await expect(nav.getByRole("link", { name: /^Equipo/ })).toHaveCount(0);
    await expect(nav.getByRole("link", { name: /^Tickets/ }).locator('[data-slot="contador"]')).toHaveText(/^\d+$/);
    await expect(nav.getByRole("list", { name: "Negocio" }).getByRole("link")).toHaveText(["Comercial", "Encuestas", "Reportes"]);
    // «Ajustes» (antes «Usuarios» y «Administración»): una sola entrada fija al pie, sin acordeón.
    await expect(nav.getByRole("list", { name: "Ajustes" }).getByRole("link")).toHaveText(["Ajustes"]);
    await expect(nav.locator('[data-slot="pie-isla"]').getByRole("link")).toHaveText(["Ajustes"]);
    await expect(nav.getByRole("link", { name: "Inicio" })).toHaveAttribute("aria-current", "page");
    // En escritorio no hay barra de navegación abajo: el menú lateral ya lleva todo.
    await expect(barraInferior(page)).toHaveCount(0);

    // La isla flota a 16 px de los bordes; expandida mide 248 px.
    const barra = page.getByRole("complementary", { name: "Barra lateral" });
    const caja = await barra.boundingBox();
    expect(caja?.x).toBe(16);
    expect(caja?.y).toBe(16);
    expect(caja?.width).toBe(248);
    // El botón ‹ › de 28 px va sobre el borde derecho, a la altura del logo.
    const contraer = page.getByRole("button", { name: "Contraer menú" });
    await expect(contraer).toHaveAttribute("aria-expanded", "true");
    const boton = await contraer.boundingBox();
    expect(boton?.width).toBe(28);
    expect(Math.abs((boton?.x ?? 0) + 14 - (16 + 248))).toBeLessThanOrEqual(1);
    await contraer.click();
    await expect(barra).toHaveAttribute("data-contraida", "true");
    // Compacta (80 px): ícono y nombre corto; el contador va en el nombre accesible.
    const tickets = menu(page).getByRole("link", { name: /^Tickets/ });
    await expect(tickets).toBeVisible();
    await expect(tickets).toContainText("Tickets");
    expect((await barra.boundingBox())?.width).toBe(80);
    // El botón queda en el mismo lugar respecto al borde de la isla.
    const botonCompacta = await page.getByRole("button", { name: "Expandir menú" }).boundingBox();
    expect(Math.abs((botonCompacta?.x ?? 0) + 14 - (16 + 80))).toBeLessThanOrEqual(1);
    expect(botonCompacta?.y).toBe(boton?.y);

    // La preferencia se queda en este navegador.
    await page.reload();
    await expect(page.getByRole("complementary", { name: "Barra lateral" })).toHaveAttribute("data-contraida", "true");
    await page.getByRole("button", { name: "Expandir menú" }).click();
    await expect(page.getByRole("complementary", { name: "Barra lateral" })).not.toHaveAttribute("data-contraida", "true");
    await expect(menu(page).getByRole("link", { name: /^Tickets/ })).toContainText("Tickets");
});

test("migas en cada pantalla: sección, ficha con su número y regreso; en el teléfono solo «‹ anterior»", async ({ page }) => {
    await simularApi(page);
    await page.goto("/tickets");
    await expect(page.getByRole("heading", { name: "Tickets", exact: true })).toBeVisible();
    if (esTelefono(page)) {
        // Una sección no tiene «anterior»: en el teléfono no se ocupa espacio con migas.
        await expect(migas(page)).toHaveCount(0);
    } else {
        await expect(migas(page).locator('[aria-current="page"]')).toHaveText("Tickets");
    }
    await page.goto("/tickets/1");
    await expect(page.getByRole("heading", { name: "Sin internet desde la mañana" })).toBeVisible();
    // La ficha conoce su número: «Tickets › TK-000101».
    await expect(migas(page).locator('[aria-current="page"]')).toHaveText("TK-000101");
    const anterior = migas(page).getByRole("link", { name: "Tickets" });
    await expect(anterior).toHaveAttribute("href", "/tickets");
    if (esTelefono(page)) {
        await expect(migas(page).getByRole("link")).toHaveCount(1);
    }
    await anterior.click();
    await expect(page).toHaveURL(/\/tickets$/);
    await expect(page.getByRole("heading", { name: "Tickets", exact: true })).toBeVisible();

    // Varios niveles: Ajustes › Equipo y accesos › Roles y permisos (el grupo no es enlace).
    await page.goto("/administracion/roles");
    await expect(migas(page).locator('[aria-current="page"]')).toHaveText("Roles y permisos");
    if (!esTelefono(page)) await expect(migas(page).locator("a[href]")).toHaveText(["Ajustes"]);
    await migas(page).getByRole("link", { name: "Ajustes" }).click();
    // En escritorio «Ajustes» abre la última pantalla visitada; en el teléfono, el índice.
    await expect(page).toHaveURL(esTelefono(page) ? /\/administracion$/ : /\/administracion\/roles$/);
});

test("Ctrl + K: pantallas por permiso y un ticket por número; errores con «Reintentar»", async ({ page }) => {
    const api = await simularApi(page);
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Hola, Ana" })).toBeVisible();

    await page.keyboard.press("Control+k");
    const buscador = page.getByRole("dialog", { name: "Buscar en Iris" });
    await expect(buscador).toBeVisible();
    const campo = buscador.getByRole("searchbox", { name: "Buscar en Iris" });
    await expect(campo).toBeFocused();
    await campo.fill("roles");
    await expect(buscador.getByRole("option", { name: /Roles y permisos/ })).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/administracion\/roles$/);
    await expect(buscador).toHaveCount(0);

    // Escape cierra aunque haya texto escrito.
    await page.keyboard.press("Control+k");
    await buscador.getByRole("searchbox").fill("tick");
    await page.keyboard.press("Escape");
    await expect(buscador).toHaveCount(0);

    // Un ticket por su número; si la búsqueda falla, «Reintentar» la repite.
    api.responderProblema("/api/v1/tickets", { type: "urn:iris:problema:error_interno", title: "Error interno", status: 500 }, 1);
    await page.getByRole("button", { name: "Buscador global" }).filter({ visible: true }).click();
    await buscador.getByRole("searchbox").fill("TK-000101");
    await expect(buscador.getByRole("alert")).toContainText("No se pudo buscar en tickets");
    await buscador.getByRole("button", { name: "Reintentar" }).click();
    const ticket = buscador.getByRole("option", { name: /TK-000101/ });
    await expect(ticket).toBeVisible();
    await ticket.click();
    await expect(page).toHaveURL(/\/tickets\/1$/);
    await expect(page.getByRole("heading", { name: "Sin internet desde la mañana" })).toBeVisible();
});

test("Ctrl + K: un cliente lleva a sus tickets; el nombre sale de la API, nunca de la URL", async ({ page }) => {
    await simularApi(page);
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Hola, Ana" })).toBeVisible();
    await page.keyboard.press("Control+k");
    const buscador = page.getByRole("dialog", { name: "Buscar en Iris" });
    await buscador.getByRole("searchbox").fill("Castillo");
    await buscador.getByRole("option", { name: /María Castillo/ }).click();
    await expect(page).toHaveURL(/\/tickets\?clienteId=501$/);
    await expect(page.getByTestId("filtro-cliente")).toContainText("Tickets de María Castillo");

    // Un enlace armado con `cliente=` no pone su texto en el aviso: se usa el nombre de la ficha.
    await page.goto("/tickets?clienteId=501&cliente=URGENTE%3A+llame+al+5555+0000");
    await expect(page.getByTestId("filtro-cliente")).toContainText("Tickets de María Castillo");
    await expect(page.getByText(/URGENTE/)).toHaveCount(0);

    // Si la ficha no se puede leer (otra empresa, no existe), queda «Cliente #id».
    await page.goto("/tickets?clienteId=999999&cliente=Banco+Central");
    await expect(page.getByTestId("filtro-cliente")).toContainText("Tickets de Cliente #999999");
    await expect(page.getByText(/Banco Central/)).toHaveCount(0);
});

test("Ctrl + K: al cambiar de empresa no quedan resultados de la anterior", async ({ page }) => {
    const api = await simularApi(page, { empresas: EMPRESAS });
    await page.goto("/tickets");
    await page.getByRole("list", { name: "Empresas" }).getByRole("button", { name: "Cable Norte" }).click();
    await expect(page.getByText("Sin internet desde la mañana").filter({ visible: true })).toBeVisible();

    const buscador = page.getByRole("dialog", { name: "Buscar en Iris" });
    await page.keyboard.press("Control+k");
    await buscador.getByRole("searchbox").fill("sin internet");
    await expect(buscador.getByRole("option", { name: /Sin internet desde la mañana/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(buscador).toHaveCount(0);

    await elegirOpcion(await selectorEmpresa(page), { label: "Fibra Sur" });
    await cerrarMenu(page);
    await expect(page.getByText("Antena desalineada (Fibra Sur)").filter({ visible: true })).toBeVisible();

    const busquedas = () => api.peticiones.filter((p) => p.metodo === "GET" && p.ruta === "/api/v1/tickets" && p.query.get("q") === "sin internet");
    const antes = busquedas().length;
    // La búsqueda con la empresa nueva tarda: mientras tanto no puede verse lo de Cable Norte.
    let soltar = () => {};
    const espera = new Promise<void>((r) => (soltar = r));
    await page.route(/\/api\/v1\/tickets\?.*q=sin/, async (route) => {
        await espera;
        await route.fallback();
    });
    await page.keyboard.press("Control+k");
    await buscador.getByRole("searchbox").fill("sin internet");
    // Ninguna respuesta guardada de Cable Norte: se espera la de la empresa nueva…
    await expect(buscador.getByText("Buscando…")).toBeVisible();
    await expect(buscador.getByRole("option", { name: /Sin internet desde la mañana/ })).toHaveCount(0);
    soltar();
    await expect.poll(() => busquedas().slice(antes).length).toBeGreaterThan(0);
    expect(busquedas().slice(antes).every((p) => p.empresa === "20")).toBe(true);
    await expect(buscador.getByText("Buscando…")).toHaveCount(0);
    await expect(buscador.getByRole("option", { name: /Sin internet desde la mañana/ })).toHaveCount(0);
    // …y la misma búsqueda otra vez no repite la petición.
    const yaHechas = busquedas().length;
    await buscador.getByRole("searchbox").fill("antena");
    await expect(buscador.getByRole("option", { name: /Antena desalineada/ })).toBeVisible();
    await buscador.getByRole("searchbox").fill("sin internet");
    // La respuesta guardada sale al pasar la espera entre teclas (sin «Antena» ni «Buscando…»).
    await expect(buscador.getByRole("option", { name: /Antena desalineada/ })).toHaveCount(0);
    await expect(buscador.getByText("Buscando…")).toHaveCount(0);
    expect(busquedas()).toHaveLength(yaHechas);
});

test("aviso emergente después de una acción", async ({ page }) => {
    await simularApi(page);
    await page.goto("/tickets/1");
    const redactor = page.getByRole("form", { name: "Redactar" });
    await redactor.getByLabel("Respuesta").fill("Ya revisamos la línea.");
    await redactor.getByRole("button", { name: "Enviar respuesta" }).click();
    await expect(redactor.getByLabel("Respuesta")).toHaveValue("");
    await expect(avisos(page).getByRole("alertdialog").filter({ hasText: "Respuesta enviada en el ticket TK-000101" })).toBeVisible();
});

test("teléfono: barra inferior con lo principal y «Más» a pantalla completa con el resto; la cuenta en su cajón", async ({ page }) => {
    await simularApi(page);
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Hola, Ana" })).toBeVisible();
    if (!esTelefono(page)) {
        // En escritorio no hay barra abajo; los avisos y la cuenta van en el encabezado.
        await expect(barraInferior(page)).toHaveCount(0);
        await expect(page.getByRole("button", { name: /^Avisos/ })).toHaveCount(1);
        await expect(page.getByRole("button", { name: /^Tu cuenta/ })).toBeVisible();
        return;
    }
    const barra = barraInferior(page);
    // Admin: Inicio y sus dos accesos (Tickets · Órdenes).
    await expect(barra.getByRole("link")).toHaveText(["Inicio", "Tickets", "Órdenes"]);
    // Avisos va en la barra (no en el encabezado) y «Más» al final; «Crear» es la acción de Inicio, aparte.
    await expect(barra.getByRole("button")).toHaveText([/^Avisos/, "Más"]);
    await expect(page.getByRole("button", { name: /^Avisos/ })).toHaveCount(1);
    await expect(page.getByRole("group", { name: "Acción principal" }).getByRole("button", { name: "Crear" })).toBeVisible();
    await expect(barra.getByRole("link", { name: "Inicio" })).toHaveAttribute("aria-current", "page");
    await barra.getByRole("link", { name: "Tickets" }).click();
    await expect(page).toHaveURL(/\/tickets$/);
    await expect(barra.getByRole("link", { name: "Tickets" })).toHaveAttribute("aria-current", "page");
    // Sin hamburguesa: «Más» la reemplaza.
    await expect(page.getByRole("button", { name: "Abrir menú" })).toHaveCount(0);

    await abrirMenu(page);
    const mas = hojaMas(page);
    // «Más» a pantalla completa: el resto del menú (sin lo que ya está en la barra: Inicio, Tickets y
    // Órdenes para el admin), con la fila de la cuenta arriba; la cuenta no está adentro.
    // Entra con su animación: se espera a que ocupe toda la pantalla.
    await expect.poll(async () => JSON.stringify(await mas.boundingBox())).toBe(JSON.stringify({ x: 0, y: 0, width: 390, height: 844 }));
    await expect(mas.getByRole("navigation", { name: "Principal" }).getByRole("link", { name: "Mapa" })).toBeVisible();
    await expect(mas.getByRole("navigation", { name: "Principal" }).getByRole("link", { name: /^Tickets/ })).toHaveCount(0);
    await expect(mas.getByRole("navigation", { name: "Principal" }).getByRole("link", { name: "Despacho" })).toHaveCount(0);
    await expect(mas.getByRole("menu", { name: "Tu cuenta" })).toHaveCount(0);
    // El buscador encuentra también las pantallas de Ajustes.
    await mas.getByRole("searchbox", { name: "Buscar en el menú" }).fill("roles");
    await expect(mas.getByRole("link", { name: /Roles y permisos/ })).toBeVisible();
    await mas.getByRole("searchbox", { name: "Buscar en el menú" }).fill("");
    // La fila de la cuenta cierra «Más» y abre el cajón del perfil (nunca un panel sobre otro).
    await mas.getByRole("button", { name: /^Tu perfil: Ana López/ }).click();
    await expect(mas).toHaveCount(0);
    const cajon = page.getByRole("dialog", { name: /^Tu cuenta/ });
    await expect(cajon).toContainText(ADMIN.correo);
    await cajon.getByRole("menuitem", { name: "Mi perfil" }).click();
    await expect(cajon).toHaveCount(0);
    await expect(page).toHaveURL(/\/cuenta$/);

    // La barra flota a 12 px del borde de abajo, o sobre el área segura si es mayor (medido con el
    // estilo calculado, no con el texto de la clase).
    const abajo = () => barra.evaluate((n) => getComputedStyle(n).bottom);
    expect(await abajo()).toBe("12px");
    // Con un área segura de 34 px (Chromium la puede simular), sube encima de ella.
    // (Comando de CDP reciente: si este Chromium no lo trae, queda solo la medida de arriba.)
    const cdp = (await page.context().newCDPSession(page)) as unknown as { send: (metodo: string, parametros: object) => Promise<unknown> };
    const simulada = await cdp
        .send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 0, left: 0, right: 0, bottom: 34 } })
        .then(() => true)
        .catch(() => false);
    if (simulada) await expect.poll(abajo).toBe("34px");
});
