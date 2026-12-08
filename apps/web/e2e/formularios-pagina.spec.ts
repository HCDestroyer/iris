import { expect, test, type Locator, type Page } from "@playwright/test";
import { simularAccesos } from "./api-accesos";
import { ADMIN, CON_MFA, ELENA, LECTOR, VENDEDORA, conSesion, simularApi } from "./api-falsa";
import { simularUsuarios } from "./api-usuarios";
import { botonIsla, guardarIsla, islaDinamica, pestana, salidaBloqueada } from "./ayudas";
import { boton, elegirOpcion, esperarOpcion } from "./controles";

/*
 * Fase 2 de la interfaz: los formularios de más de 3 campos van en pantalla propia
 * (`FormularioPagina`). Por cada pantalla: se llega por un enlace, tiene migas, sin tocar nada no
 * hay isla dinámica; al cambiar algo, «Guardar» va en la isla y se explica cuando falta algo; salir
 * con cambios no sale (con «Atrás» y con una miga: la isla se sacude), un 422 se muestra junto a su
 * campo y al guardar hay un aviso y se abre el registro.
 */

const migas = (page: Page) => page.getByRole("navigation", { name: "Ruta de navegación" }).filter({ visible: true });
const avisos = (page: Page) => page.getByRole("region", { name: /notificaci/ });
const descartar = (page: Page) => page.getByRole("alertdialog", { name: "¿Descartar los cambios?" });

/** La próxima petición `POST` a `ruta` responde 422 con un error en `campo`. */
async function un422(page: Page, ruta: string, campo: string, mensaje: string) {
    let hecho = false;
    await page.route(`**${ruta}`, async (route) => {
        if (hecho || route.request().method() !== "POST") return route.fallback();
        hecho = true;
        await route.fulfill({
            status: 422,
            contentType: "application/problem+json",
            body: JSON.stringify({ type: "urn:iris:problema:validacion", title: "Datos inválidos", status: 422, errors: [{ field: campo, message: mensaje }] }),
        });
    });
}

/**
 * Con cambios sin guardar: «Atrás» del navegador y la miga `miga` no salen (la isla se sacude y dice
 * «Tienes cambios sin guardar») y lo escrito en `campo` sigue ahí.
 */
async function protegeLaSalida(page: Page, campo: Locator, valor: string, miga: string) {
    // Un campo de texto se mira con `toHaveValue`; una lista (`Selector`), por su `data-valor`.
    const sigue = async () => ((await campo.getAttribute("data-slot")) === "select-trigger" ? esperarOpcion(campo, valor) : expect(campo).toHaveValue(valor));
    await salidaBloqueada(page, () => page.goBack());
    await sigue();
    await salidaBloqueada(page, () => migas(page).getByRole("link", { name: miga }).click());
    await sigue();
}

/**
 * Los asistentes por pasos (buzón) no llevan isla: con cambios, «Atrás» y la miga `miga` preguntan
 * «¿Descartar los cambios?» y «Seguir editando» conserva lo escrito en `campo`.
 */
async function protegeLaSalidaDelAsistente(page: Page, campo: Locator, valor: string, miga: string) {
    await page.goBack();
    await expect(descartar(page)).toBeVisible();
    await descartar(page).getByRole("button", { name: "Seguir editando" }).click();
    await expect(descartar(page)).toHaveCount(0);
    await expect(campo).toHaveValue(valor);
    await migas(page).getByRole("link", { name: miga }).click();
    await expect(descartar(page)).toBeVisible();
    await descartar(page).getByRole("button", { name: "Seguir editando" }).click();
    await expect(campo).toHaveValue(valor);
}

test.describe("formularios en pantalla propia", () => {
    test("Nuevo ticket: enlace, migas, validación, salida protegida, 422 en su campo y ficha", async ({ page, context, baseURL }) => {
        await simularApi(page);
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/tickets");
        await page.getByRole("link", { name: "Nuevo ticket" }).click();
        await expect(page).toHaveURL(/\/tickets\/nuevo$/);
        const f = page.getByRole("form", { name: "Nuevo ticket" });
        await expect(migas(page)).toContainText("Tickets");

        // Sin tocar nada no hay isla. El asunto vacío se valida al guardar, junto al campo.
        await expect(islaDinamica(page)).toHaveCount(0);
        await f.getByLabel("Descripción").fill("Desde ayer.");
        await guardarIsla(page).click();
        await expect(f.getByText("Escribe el asunto")).toBeVisible();

        await f.getByLabel("Asunto").fill("Sin señal en la colonia");
        await protegeLaSalida(page, f.getByLabel("Asunto"), "Sin señal en la colonia", "Tickets");

        await un422(page, "/api/v1/tickets", "body.asunto", "Ya hay un ticket abierto con ese asunto");
        await guardarIsla(page).click();
        await expect(f.getByText("Ya hay un ticket abierto con ese asunto")).toBeVisible();
        await expect(f.getByLabel("Asunto")).toHaveAttribute("aria-invalid", "true");

        await guardarIsla(page).click();
        await expect(page).toHaveURL(/\/tickets\/1000$/);
        await expect(avisos(page).getByRole("alertdialog").filter({ hasText: /Ticket .+ creado/ })).toBeVisible();
        await expect(page.getByRole("heading", { name: "Sin señal en la colonia" })).toBeVisible();
        // «Atrás» desde la ficha vuelve a la bandeja, no a un formulario vacío.
        await page.goBack();
        await expect(page).toHaveURL(/\/tickets$/);
        await expect(page.getByRole("form", { name: "Nuevo ticket" })).toHaveCount(0);
    });

    test("Nueva orden: «Falta…», salida protegida, 422 en su campo y ficha", async ({ page, context, baseURL }) => {
        await simularApi(page);
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/ordenes");
        await page.getByRole("link", { name: "Nueva orden" }).click();
        await expect(page).toHaveURL(/\/ordenes\/nueva$/);
        const f = page.getByRole("form", { name: "Nueva orden" });
        const crear = botonIsla(page, "Crear orden");
        // Sin tocar nada no hay isla (ni «Crear orden»).
        await expect(islaDinamica(page)).toHaveCount(0);

        await f.getByLabel("Dirección").fill("Lote 5, aldea El Carmen");
        await expect(crear).toBeEnabled();
        await protegeLaSalida(page, f.getByLabel("Dirección"), "Lote 5, aldea El Carmen", "Órdenes");

        await un422(page, "/api/v1/ordenes", "body.direccion", "La dirección es demasiado corta");
        await crear.click();
        await expect(f.getByText("La dirección es demasiado corta")).toBeVisible();
        await crear.click();
        await expect(page).toHaveURL(/\/ordenes\/1000$/);
        await expect(avisos(page).getByRole("alertdialog").filter({ hasText: /Orden .+ creada/ })).toBeVisible();
    });

    test("Nueva orden desde un ticket: el ticket se lee de la API y «Cancelar» vuelve a él", async ({ page, context, baseURL }) => {
        const api = await simularApi(page);
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        // Un `ticket` que no es un id numérico se ignora: orden desde cero, sin leer nada.
        await page.goto("/ordenes/nueva?ticket=1%20OR%201");
        await expect(page.getByRole("form", { name: "Nueva orden" })).toBeVisible();
        expect(api.peticiones.some((p) => /^\/api\/v1\/tickets\/\d/.test(p.ruta))).toBe(false);
        // Un ticket que no existe: lo dice, sin formulario.
        await page.goto("/ordenes/nueva?ticket=999999");
        await expect(page.getByText("Ticket no encontrado")).toBeVisible();
        await expect(page.getByRole("form")).toHaveCount(0);

        await page.goto("/tickets/1");
        await page.getByRole("link", { name: "Crear orden y asignar" }).click();
        await expect(page).toHaveURL(/\/ordenes\/nueva\?ticket=1$/);
        const f = page.getByRole("form", { name: "Crear orden y asignar" });
        // Los datos del ticket vienen de la API (`GET /tickets/1`), no de la URL: número enlazado a
        // su ficha, cliente, servicio y dirección, a la vista antes de guardar.
        await expect(f).toHaveAccessibleDescription("TK-000101 · Sin internet desde la mañana");
        const origen = f.getByTestId("ticket-origen");
        await expect(origen.getByRole("link", { name: "TK-000101" })).toHaveAttribute("href", "/tickets/1");
        await expect(origen).toContainText("María Castillo");
        await expect(origen).toContainText("Servicio");
        await expect(origen).toContainText("Dirección");
        expect(api.peticiones.some((p) => p.metodo === "GET" && p.ruta === "/api/v1/tickets/1")).toBe(true);
        // Lo que la pantalla trae del ticket no cuenta como cambio: sin tocar nada, no hay isla.
        await expect(islaDinamica(page)).toHaveCount(0);

        await elegirOpcion(f.getByLabel("Cuadrilla"), "1");
        await expect(botonIsla(page, "Crear y asignar")).toBeEnabled();
        // «Descartar» (antes «Cancelar» y la pregunta) vuelve al ticket.
        await botonIsla(page, "Descartar").click();
        await expect(page).toHaveURL(/\/tickets\/1$/);
    });

    test("Nuevo usuario y Editar usuario: salida protegida, 422 en su campo, aviso y ficha", async ({ page, context, baseURL }) => {
        await simularApi(page);
        await simularAccesos(page, [ADMIN, CON_MFA, LECTOR, ELENA]);
        await simularUsuarios(page);
        await conSesion(context, baseURL ?? "", ADMIN.correo);

        await page.goto("/usuarios");
        await page.getByRole("link", { name: "Nuevo usuario" }).click();
        await expect(page).toHaveURL(/\/usuarios\/nuevo$/);
        const f = page.getByRole("form", { name: "Nuevo usuario" });
        // (Primero el nombre: salir del campo vacío lo marca en rojo y movería el botón bajo el clic.)
        await f.getByLabel("Nombre", { exact: true }).fill("Inés Ajú");
        await f.getByRole("button", { name: "Agregar rol" }).click();
        await expect(botonIsla(page, "Crear usuario")).toBeDisabled();
        await expect(islaDinamica(page).getByText("Falta elegir el rol de cada fila para guardar.")).toBeVisible();
        await expect(botonIsla(page, "Crear usuario")).toHaveAccessibleDescription("Falta elegir el rol de cada fila para guardar.");
        await elegirOpcion(f.getByLabel("Rol 1", { exact: true }), { label: "Mesa de ayuda" });
        await expect(botonIsla(page, "Crear usuario")).toBeEnabled();
        await protegeLaSalida(page, f.getByLabel("Nombre", { exact: true }), "Inés Ajú", "Usuarios");
        await f.getByLabel("Correo", { exact: true }).fill("ines@iris.test");
        await f.getByLabel("Contraseña temporal").fill("una-clave-temporal");
        await un422(page, "/api/v1/usuarios", "body.nombre", "Ese nombre ya lo usa otra persona");
        await guardarIsla(page).click();
        await expect(f.getByText("Ese nombre ya lo usa otra persona")).toBeVisible();
        await guardarIsla(page).click();
        // La contraseña se muestra una sola vez, en la misma pantalla (nunca en la URL).
        await expect(page.getByTestId("contrasena-creada")).toHaveText("una-clave-temporal");
        await expect(page).toHaveURL(/\/usuarios\/nuevo$/);
        await expect(avisos(page).getByRole("alertdialog").filter({ hasText: "Usuario Inés Ajú creado" })).toBeVisible();
        await page.getByRole("button", { name: "Ver usuario" }).click();
        await expect(page).toHaveURL(/\/usuarios\/500$/);
        // «Atrás» desde la ficha no vuelve a la contraseña ni a un formulario vacío.
        await page.goBack();
        await expect(page).toHaveURL(/\/usuarios$/);
        await expect(page.getByTestId("contrasena-creada")).toHaveCount(0);
        await page.goForward();
        await expect(page).toHaveURL(/\/usuarios\/500$/);

        await page.getByRole("link", { name: "Editar" }).click();
        await expect(page).toHaveURL(/\/usuarios\/500\/editar$/);
        const e = page.getByRole("form", { name: "Editar a Inés Ajú" });
        await expect(migas(page)).toContainText("Inés Ajú");
        // Sin cambios no hay isla (antes, «Guardar cambios» deshabilitado con su explicación).
        await expect(islaDinamica(page)).toHaveCount(0);
        await e.getByLabel("Nombre", { exact: true }).fill("Inés Ajú Tzul");
        await protegeLaSalida(page, e.getByLabel("Nombre", { exact: true }), "Inés Ajú Tzul", "Inés Ajú");
        await un422(page, "/api/v1/usuarios/500/editar", "body.nombre", "El nombre es demasiado largo");
        await guardarIsla(page).click();
        await expect(e.getByText("El nombre es demasiado largo")).toBeVisible();
        await guardarIsla(page).click();
        await expect(page).toHaveURL(/\/usuarios\/500$/);
        await expect(avisos(page).getByRole("alertdialog").filter({ hasText: "Usuario Inés Ajú Tzul guardado" })).toBeVisible();
        await expect(page.getByRole("heading", { name: "Inés Ajú Tzul" })).toBeVisible();
    });

    test("Nuevo técnico, Editar técnico y Nueva ausencia", async ({ page, context, baseURL }) => {
        // Recorre varias pantallas con listas, fechas y horas de HeroUI (abrir, elegir, cerrar): más tiempo.
        test.slow();
        await simularApi(page, { despacho: true });
        await conSesion(context, baseURL ?? "", ADMIN.correo);

        await page.goto("/tecnicos");
        await page.getByRole("link", { name: "Nuevo técnico" }).click();
        const f = page.getByRole("form", { name: "Nuevo técnico" });
        await expect(islaDinamica(page)).toHaveCount(0);
        await elegirOpcion(f.getByLabel("Usuario", { exact: true }), { label: "Pablo Xol · pablo@iris.test" });
        // Con el usuario elegido falta la cuadrilla: «Crear técnico» lo explica.
        await expect(botonIsla(page, "Crear técnico")).toHaveAccessibleDescription("Falta elegir la cuadrilla para guardar.");
        await elegirOpcion(f.getByLabel("Cuadrilla", { exact: true }), { label: "Cuadrilla Sur" });
        await f.getByLabel("Teléfono", { exact: true }).fill("5555 1234");
        await protegeLaSalida(page, f.getByLabel("Teléfono", { exact: true }), "5555 1234", "Técnicos");
        await un422(page, "/api/v1/tecnicos", "body.telefono", "Ese teléfono ya es de otro técnico");
        await guardarIsla(page).click();
        await expect(f.getByText("Ese teléfono ya es de otro técnico")).toBeVisible();
        await guardarIsla(page).click();
        await expect(page).toHaveURL(/\/tecnicos\/\d+$/);
        await expect(avisos(page).getByRole("alertdialog").filter({ hasText: "Técnico Pablo Xol creado" })).toBeVisible();

        // Editar desde la ficha: «Descartar» vuelve a la ficha.
        await page.goto("/tecnicos/21");
        await page.getByRole("link", { name: "Editar", exact: true }).click();
        await expect(page).toHaveURL(/\/tecnicos\/21\/editar$/);
        const e = page.getByRole("form", { name: "Editar a Lucía Ramírez" });
        await expect(islaDinamica(page)).toHaveCount(0);
        await e.getByLabel("Teléfono", { exact: true }).fill("4444 0000");
        await protegeLaSalida(page, e.getByLabel("Teléfono", { exact: true }), "4444 0000", "Lucía Ramírez");
        await un422(page, "/api/v1/tecnicos/21/editar", "body.telefono", "Teléfono inválido para Guatemala");
        await guardarIsla(page).click();
        await expect(e.getByText("Teléfono inválido para Guatemala")).toBeVisible();
        await botonIsla(page, "Descartar").click();
        await expect(page).toHaveURL(/\/tecnicos\/21$/);

        // Nueva ausencia (pestaña «Ausencias» de la ficha).
        await pestana(page, "Ausencias");
        await page.getByRole("link", { name: "Registrar ausencia" }).click();
        await expect(page).toHaveURL(/\/tecnicos\/21\/ausencias\/nueva$/);
        const a = page.getByRole("form", { name: "Ausencia de Lucía Ramírez" });
        await expect(migas(page)).toContainText("Lucía Ramírez");
        await expect(islaDinamica(page)).toHaveCount(0);
        await a.getByLabel("Detalle (opcional)").fill("Viaje familiar");
        await expect(botonIsla(page, "Registrar ausencia")).toHaveAccessibleDescription("Falta elegir el motivo para guardar.");
        await elegirOpcion(a.getByLabel("Motivo", { exact: true }), { label: "Vacaciones" });
        await protegeLaSalida(page, a.getByLabel("Detalle (opcional)"), "Viaje familiar", "Lucía Ramírez");
        await un422(page, "/api/v1/tecnicos/21/ausencias", "body.detalle", "El detalle no puede llevar enlaces");
        await guardarIsla(page).click();
        await expect(a.getByText("El detalle no puede llevar enlaces")).toBeVisible();
        await guardarIsla(page).click();
        await expect(avisos(page).getByRole("alertdialog").filter({ hasText: "Ausencia de Lucía Ramírez registrada" })).toBeVisible();
        // Con citas dentro de la ausencia, la pantalla las lista; «Entendido» vuelve a la ficha.
        await page.getByTestId("ausencia-conflictos").getByRole("button", { name: "Entendido" }).click();
        await expect(page).toHaveURL(/\/tecnicos\/21\?pestana=ausencias$/);
    });

    test("Nuevo prospecto y Cotización", async ({ page, context, baseURL }) => {
        // Recorre varias pantallas con listas, fechas y horas de HeroUI (abrir, elegir, cerrar): más tiempo.
        test.slow();
        await simularApi(page, { comercialConector: true });
        await conSesion(context, baseURL ?? "", VENDEDORA.correo);

        await page.goto("/comercial");
        await page.getByRole("link", { name: "Nuevo prospecto" }).click();
        await expect(page).toHaveURL(/\/comercial\/nuevo$/);
        const f = page.getByRole("form", { name: "Nuevo prospecto" });
        await f.getByLabel("Nombre").fill("Rosa Pérez");
        await protegeLaSalida(page, f.getByLabel("Nombre"), "Rosa Pérez", "Comercial");
        await f.getByLabel("Dirección").fill("4a calle, zona 1");
        await un422(page, "/api/v1/prospectos", "body.telefono", "Ya hay un prospecto con ese teléfono");
        await guardarIsla(page).click();
        await expect(f.getByText("Ya hay un prospecto con ese teléfono")).toBeVisible();
        await guardarIsla(page).click();
        await expect(page).toHaveURL(/\/comercial\/\d+$/);
        await expect(avisos(page).getByRole("alertdialog").filter({ hasText: /Prospecto .+ creado/ })).toBeVisible();
        await expect(page.getByRole("heading", { name: "Rosa Pérez" })).toBeVisible();

        // Cotización con los planes de Argos.
        await page.goto("/comercial/2?pestana=factibilidad");
        await page.getByTestId("factibilidad").getByRole("button", { name: "Evaluar" }).click();
        await expect(page.getByTestId("distancia")).toBeVisible();
        await pestana(page, "Cotización");
        await page.getByTestId("cotizacion").getByRole("link", { name: "Cotizar" }).click();
        await expect(page).toHaveURL(/\/comercial\/2\/cotizacion$/);
        const c = page.getByRole("form", { name: "Cotizar" });
        await expect(migas(page)).toContainText("Bruno Díaz");
        await expect(islaDinamica(page)).toHaveCount(0);
        // Al tocar algo sin plan: «Guardar cotización» deshabilitado y la isla dice qué falta.
        await c.getByLabel("Notas (opcional)").fill("Visita el martes");
        await expect(botonIsla(page, "Guardar cotización")).toBeDisabled();
        await expect(islaDinamica(page).getByText("Falta elegir el plan para guardar.")).toBeVisible();
        await expect(botonIsla(page, "Guardar cotización")).toHaveAccessibleDescription("Falta elegir el plan para guardar.");
        await elegirOpcion(c.getByLabel("Plan"), "72");
        await expect(botonIsla(page, "Guardar cotización")).toBeEnabled();
        await protegeLaSalida(page, boton(c.getByLabel("Plan")), "72", "Bruno Díaz");
        await un422(page, "/api/v1/prospectos/2/cotizaciones", "body.notas", "Las notas no pueden pasar de 2000 caracteres");
        await guardarIsla(page).click();
        await expect(c.getByText("Las notas no pueden pasar de 2000 caracteres")).toBeVisible();
        await guardarIsla(page).click();
        // Vuelve a la ficha, en la pestaña «Cotización».
        await expect(page).toHaveURL(/\/comercial\/2\?pestana=cotizacion$/);
        await expect(avisos(page).getByRole("alertdialog").filter({ hasText: /Cotización .+ creada/ })).toBeVisible();
        await expect(page.getByTestId("total-mensual")).toContainText("400.00");
    });

    test("Buzón por pasos: cada paso valida lo suyo, un 422 de un campo del paso 1 vuelve a ese paso y vuelta a la lista", async ({ page, context, baseURL }) => {
        await simularApi(page);
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/administracion/buzones");
        await page.getByRole("link", { name: "Nuevo buzón" }).click();
        await expect(page).toHaveURL(/\/administracion\/buzones\/nuevo$/);
        const f = page.getByRole("form", { name: "Nuevo buzón" });
        await expect(migas(page)).toContainText("Buzones que abren tickets");
        const paso = f.locator('[data-slot="paso-asistente"]');
        await expect(paso).toHaveAttribute("data-paso", "recibir");
        await expect(page.getByRole("navigation", { name: "Pasos para agregar el buzón" }).locator('[aria-current="step"]')).toContainText("Recibir");

        await f.getByLabel("Nombre").fill("Ventas");
        await f.getByLabel("Dirección").fill("ventas@isp.gt");
        await f.getByLabel("Servidor IMAP").fill("imap.isp.gt");
        await f.getByLabel("Usuario IMAP").fill("ventas@isp.gt");
        await f.getByLabel("Contraseña IMAP").fill("clave-imap");
        await f.getByLabel("authserv-id del servidor de correo").fill("mx.isp.gt");
        await protegeLaSalidaDelAsistente(page, f.getByLabel("Nombre"), "Ventas", "Buzones que abren tickets");

        // Paso 1 completo: «Siguiente» pasa a «Enviar». Ahí falta el SMTP: «Siguiente» lo marca y no avanza.
        await f.getByRole("button", { name: "Siguiente" }).click();
        await expect(paso).toHaveAttribute("data-paso", "enviar");
        await f.getByRole("button", { name: "Siguiente" }).click();
        await expect(f.getByLabel("Servidor SMTP")).toHaveAttribute("aria-invalid", "true");
        await expect(paso).toHaveAttribute("data-paso", "enviar");
        await f.getByLabel("Servidor SMTP").fill("smtp.isp.gt");
        await f.getByLabel("Usuario SMTP").fill("ventas@isp.gt");
        await f.getByLabel("Contraseña SMTP").fill("clave-smtp");

        await f.getByRole("button", { name: "Siguiente" }).click();
        await expect(paso).toHaveAttribute("data-paso", "probar");

        // Un 422 de un campo del paso 1 vuelve a ese paso, con el error junto al campo.
        await un422(page, "/api/v1/buzones", "body.imap.host", "No se pudo resolver el servidor");
        await f.getByRole("button", { name: "Crear y probar" }).click();
        await expect(paso).toHaveAttribute("data-paso", "recibir");
        await expect(f.getByText("No se pudo resolver el servidor")).toBeVisible();

        await f.getByRole("button", { name: "Siguiente" }).click();
        await f.getByRole("button", { name: "Siguiente" }).click();
        await f.getByRole("button", { name: "Crear y probar" }).click();
        await expect(f.getByTestId("resultado-prueba")).toBeVisible();
        await f.getByRole("button", { name: "Terminar sin activar" }).click();
        await expect(page).toHaveURL(/\/administracion\/buzones$/);
        await expect(avisos(page).getByRole("alertdialog").filter({ hasText: "Buzón «Ventas» creado" })).toBeVisible();
        await expect(page.locator("li").filter({ hasText: "ventas@isp.gt" }).first()).toContainText("Inactivo");
    });

    test("«Atrás» con la contraseña temporal a la vista sale a la lista y no la vuelve a mostrar", async ({ page, context, baseURL }) => {
        await simularApi(page);
        await simularAccesos(page, [ADMIN, CON_MFA, LECTOR, ELENA]);
        await simularUsuarios(page);
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/usuarios");
        await page.getByRole("link", { name: "Nuevo usuario" }).click();
        const f = page.getByRole("form", { name: "Nuevo usuario" });
        await f.getByLabel("Nombre", { exact: true }).fill("Inés Ajú");
        await f.getByLabel("Correo", { exact: true }).fill("ines@iris.test");
        await f.getByLabel("Contraseña temporal").fill("una-clave-temporal");
        await expect(f.getByLabel("Contraseña temporal")).toHaveAttribute("autocomplete", "new-password");
        await guardarIsla(page).click();
        await expect(page.getByTestId("contrasena-creada")).toHaveText("una-clave-temporal");

        await page.goBack();
        await expect(page).toHaveURL(/\/usuarios$/);
        await expect(page.getByTestId("contrasena-creada")).toHaveCount(0);
        // Ni volviendo hacia adelante.
        await page.goForward();
        await expect(page.getByTestId("contrasena-creada")).toHaveCount(0);
    });

    test("bfcache: al ocultar la página la contraseña se borra y al volver de la caché sale a la lista", async ({ page, context, baseURL }) => {
        await simularApi(page);
        await simularAccesos(page, [ADMIN, CON_MFA, LECTOR, ELENA]);
        await simularUsuarios(page);
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/usuarios/nuevo");
        const f = page.getByRole("form", { name: "Nuevo usuario" });
        await f.getByLabel("Nombre", { exact: true }).fill("Inés Ajú");
        await f.getByLabel("Correo", { exact: true }).fill("ines@iris.test");
        await f.getByLabel("Contraseña temporal").fill("una-clave-temporal");
        await guardarIsla(page).click();
        await expect(page.getByTestId("contrasena-creada")).toHaveText("una-clave-temporal");
        // La entrada propia del resultado no lleva la marca del formulario.
        expect(await page.evaluate(() => (history.state as Record<string, unknown>).__irisCambiosSinGuardar)).toBeUndefined();

        // Lo que hace el navegador al guardar la página en la caché: el borrado es inmediato (sin esperar a React).
        const quedo = await page.evaluate(() => {
            window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
            return document.querySelector('[data-testid="contrasena-creada"]')?.textContent ?? "";
        });
        expect(quedo).toBe("");
        await expect(page.getByTestId("contrasena-creada")).toHaveCount(0);
        await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
        await expect(page).toHaveURL(/\/usuarios$/);
    });

    test("un error que aparece al salir del campo no se come el clic del botón siguiente", async ({ page, context, baseURL }) => {
        await simularApi(page);
        await simularAccesos(page, [ADMIN, CON_MFA, LECTOR, ELENA]);
        await simularUsuarios(page);
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/usuarios/nuevo");
        const f = page.getByRole("form", { name: "Nuevo usuario" });
        const nombre = f.getByLabel("Nombre", { exact: true });
        // «Nombre» vacío y con el foco; el mismo clic sale del campo (su error aparece al salir) y
        // pulsa «Agregar rol», que está debajo: el clic tiene que llegar.
        await nombre.focus();
        await f.getByRole("button", { name: "Agregar rol" }).click();
        await expect(f.getByLabel("Rol 1", { exact: true })).toBeVisible();
        await expect(f.getByText("Escribe el nombre")).toBeVisible();
        // «Agregar rol» no salta a la fila nueva: el foco se queda en el botón.
        await expect(f.getByRole("button", { name: "Agregar rol" })).toBeFocused();

        // Lo mismo con un error que desaparece: corregir el nombre y pulsar «Quitar el rol 1» en el mismo gesto.
        await nombre.fill("Inés Ajú");
        await nombre.focus();
        await f.getByRole("button", { name: "Quitar el rol 1" }).click();
        await expect(f.getByLabel("Rol 1", { exact: true })).toHaveCount(0);
    });

    test("el aviso tras guardar no tapa la navegación: la miga de la ficha se puede pulsar", async ({ page, context, baseURL }, info) => {
        await simularApi(page);
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/tickets/nuevo");
        const f = page.getByRole("form", { name: "Nuevo ticket" });
        await f.getByLabel("Asunto").fill("Sin señal en la colonia");
        await guardarIsla(page).click();
        await expect(page).toHaveURL(/\/tickets\/1000$/);
        const aviso = avisos(page).getByRole("alertdialog").filter({ hasText: /Ticket .+ creado/ });
        await expect(aviso).toBeVisible();
        if (info.project.name.startsWith("telefono")) {
            // En el teléfono va sobre la fila del encabezado (rediseño: 8 + 44 px): no baja al contenido.
            const caja = await aviso.boundingBox();
            expect(caja && caja.y + caja.height <= 60).toBe(true);
            // Y su contenido tampoco se sale de la caja (ni arriba de la pantalla ni hacia el contenido).
            await expect
                .poll(async () => {
                    const c = await aviso.locator('[data-slot="toast-content"]').boundingBox();
                    return c !== null && c.y >= 0 && c.y + c.height <= 60;
                })
                .toBe(true);
        }
        // Con el aviso a la vista, la miga se pulsa (Playwright falla si algo la tapa).
        await migas(page).getByRole("link", { name: "Tickets" }).click();
        await expect(page).toHaveURL(/\/tickets$/);
    });

    test("sin el permiso de la acción, la pantalla del formulario no se abre", async ({ page, context, baseURL }) => {
        await simularApi(page);
        await conSesion(context, baseURL ?? "", LECTOR.correo);
        for (const ruta of ["/tickets/nuevo", "/ordenes/nueva", "/comercial/nuevo", "/administracion/buzones/nuevo"]) {
            await page.goto(ruta);
            await expect(page.getByText("No tienes permiso para ver esta sección")).toBeVisible();
            await expect(page.getByRole("form")).toHaveCount(0);
        }
    });
});
