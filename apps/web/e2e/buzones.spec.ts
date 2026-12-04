import path from "node:path";
import type { Schema } from "@iris/contratos";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, CONSULTA, conSesion, simularApi, SUPERVISOR_ZONA } from "./api-falsa";
import { irA } from "./ayudas";
import { elegirOpcion } from "./controles";

const carpeta = process.env.IRIS_CAPTURAS ?? path.join("test-results", "capturas");
const tarjeta = (page: Page, correo: string) => page.locator(`[data-buzon="${correo}"]`);

/** Llena «Recibir» y «Enviar» con lo mínimo y llega al paso «Probar». */
async function llenarHastaProbar(d: ReturnType<Page["getByRole"]>) {
    await d.getByLabel("Nombre").fill("Ventas");
    await d.getByLabel("Dirección").fill("ventas@isp.gt");
    await d.getByLabel("Servidor IMAP").fill("imap.isp.gt");
    await d.getByLabel("Usuario IMAP").fill("ventas@isp.gt");
    await d.getByLabel("Contraseña IMAP").fill("clave-imap");
    await d.getByLabel("authserv-id del servidor de correo").fill("mx.isp.gt");
    await d.getByRole("button", { name: "Siguiente" }).click();
    await expect(d.locator('[data-slot="paso-asistente"]')).toHaveAttribute("data-paso", "enviar");
    await d.getByLabel("Servidor SMTP").fill("smtp.isp.gt");
    await d.getByLabel("Usuario SMTP").fill("ventas@isp.gt");
    await d.getByLabel("Contraseña SMTP").fill("clave-smtp");
    await d.getByRole("button", { name: "Siguiente" }).click();
    await expect(d.locator('[data-slot="paso-asistente"]')).toHaveAttribute("data-paso", "probar");
}

test.describe("buzones de correo", () => {
    test("Administración en el menú con buzones.ver y lista de buzones", async ({ page, context, baseURL }) => {
        await simularApi(page);
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/");
        await irA(page, /Administración/);
        await page.getByRole("link", { name: /Buzones de correo/ }).click();
        await expect(page.getByRole("heading", { name: "Buzones de correo" })).toBeVisible();

        const soporte = tarjeta(page, "soporte@isp.gt");
        await expect(soporte).toContainText("Activo");
        await expect(soporte).toContainText("Verifica remitentes");
        await expect(soporte).toContainText("imap.isp.gt:993");
        await expect(soporte).toContainText("Intermitencia");
        const facturas = tarjeta(page, "facturas@isp.gt");
        await expect(facturas).toContainText("Inactivo");
        await expect(facturas).toContainText("Sin verificación de remitente");
        await expect(facturas).toContainText("Sin salida: las respuestas no se envían por correo");
        await expect(facturas).toContainText("No se pudo iniciar sesión en el servidor IMAP");
        // Nunca se muestra una contraseña (la API no la manda).
        await expect(page.getByText(/contrasena|secreta/)).toHaveCount(0);
    });

    test("sin permisos de escritura: solo lectura", async ({ page, context, baseURL }) => {
        await simularApi(page);
        await conSesion(context, baseURL ?? "", CONSULTA.correo);
        await page.goto("/administracion/buzones");
        await expect(page.getByRole("heading", { name: "No tienes permiso para ver esta sección" })).toBeVisible();
    });

    test("alta por pasos: valida espejo del backend, prueba al crear, activa y manda Idempotency-Key", async ({ page, context, baseURL }, info) => {
        const api = await simularApi(page);
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/administracion/buzones");
        await page.getByRole("link", { name: "Nuevo buzón" }).click();
        await expect(page).toHaveURL(/\/administracion\/buzones\/nuevo$/);
        const d = page.getByRole("form", { name: "Nuevo buzón" });
        await expect(page.getByRole("navigation", { name: "Pasos para agregar el buzón" })).toBeVisible();
        // Paso 1: recibir. Sin lo obligatorio no se avanza.
        await d.getByRole("button", { name: "Siguiente" }).click();
        await expect(d.getByText("Escribe un nombre")).toBeVisible();
        await expect(d.getByText("Escribe la contraseña IMAP")).toBeVisible();
        await expect(d.getByText("Sin authserv-id no se verifica a nadie")).toBeVisible();

        await d.getByLabel("Nombre").fill("Ventas");
        await d.getByLabel("Dirección").fill("ventas@isp.gt");
        await d.getByLabel("Servidor IMAP").fill("https://imap.isp.gt");
        await d.getByLabel("Usuario IMAP").fill("ventas@isp.gt");
        await d.getByLabel("Contraseña IMAP").fill("clave-imap");
        await d.getByRole("button", { name: "Siguiente" }).click();
        await expect(d.getByText(/Servidor inválido/)).toBeVisible();
        await d.getByLabel("Servidor IMAP").fill("IMAP.isp.gt");
        // STARTTLS cambia el puerto habitual (993 → 143).
        await elegirOpcion(d.getByLabel("Cifrado", { exact: true }), "starttls");
        await expect(d.getByLabel("Puerto", { exact: true })).toHaveValue("143");
        await d.getByLabel("authserv-id del servidor de correo").fill("mx.isp.gt");
        await expect(d.getByText("Sin authserv-id no se verifica a nadie")).toHaveCount(0);
        await elegirOpcion(d.getByLabel("Prioridad por defecto"), "alta");
        await page.screenshot({ path: path.join(carpeta, `23-buzon-paso-recibir-${info.project.name}.png`), fullPage: true });
        // Paso 2: la salida por SMTP.
        await d.getByRole("button", { name: "Siguiente" }).click();
        await expect(d.locator('[data-slot="paso-asistente"]')).toHaveAttribute("data-paso", "enviar");
        await d.getByLabel("Servidor SMTP").fill("smtp.isp.gt");
        await d.getByLabel("Usuario SMTP").fill("ventas@isp.gt");
        await d.getByLabel("Contraseña SMTP").fill("clave-smtp");
        await d.getByRole("button", { name: "Siguiente" }).click();
        // Paso 3: el resumen; «Crear y probar» lo crea inactivo y lo prueba.
        await expect(d.locator('[data-slot="resumen-pares"]')).toContainText(/imap\.isp\.gt:143 · STARTTLS/i);
        expect(api.peticiones.some((p) => p.metodo === "POST" && p.ruta === "/api/v1/buzones")).toBe(false);
        await d.getByRole("button", { name: "Crear y probar" }).click();
        await expect(d.getByTestId("resultado-prueba")).toContainText("Conexión correcta");
        await page.screenshot({ path: path.join(carpeta, `24-buzon-paso-probar-${info.project.name}.png`), fullPage: true });
        await d.getByRole("button", { name: "Activar", exact: true }).click();
        await expect(page).toHaveURL(/\/administracion\/buzones$/);

        const nuevo = tarjeta(page, "ventas@isp.gt");
        await expect(nuevo).toContainText("Activo");
        await expect(nuevo).toContainText("imap.isp.gt:143");
        expect(api.peticiones.find((p) => /\/api\/v1\/buzones\/\d+\/activar$/.test(p.ruta))?.cuerpo).toEqual({ version: 1 });
        const alta = api.peticiones.find((p) => p.metodo === "POST" && p.ruta === "/api/v1/buzones");
        expect(alta?.idempotencia).toBeTruthy();
        expect(alta?.cuerpo).toMatchObject({
            nombre: "Ventas",
            imap: { host: "imap.isp.gt", puerto: 143, tls: "starttls", usuario: "ventas@isp.gt", contrasena: "clave-imap" },
            smtp: { host: "smtp.isp.gt", puerto: 587, tls: "starttls", usuario: "ventas@isp.gt", contrasena: "clave-smtp" },
            authservId: "mx.isp.gt",
            prioridad: "alta",
        } satisfies Partial<Schema<"EntradaCrearBuzon">>);
        // La contraseña no aparece en ninguna parte de la pantalla.
        await expect(page.getByText("clave-imap")).toHaveCount(0);
    });

    test("solo con buzones.crear: «Crear», sin probar ni activar, y «Terminar» con la nota", async ({ page, context, baseURL }) => {
        const api = await simularApi(page, { sinPermisos: ["buzones.editar", "buzones.activar"] });
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/administracion/buzones/nuevo");
        const d = page.getByRole("form", { name: "Nuevo buzón" });
        await llenarHastaProbar(d);
        await expect(d.getByRole("button", { name: "Crear y probar" })).toHaveCount(0);
        await expect(d.locator('[data-slot="nota-permiso"]')).toContainText("pídeselo a un administrador");
        await d.getByRole("button", { name: "Crear", exact: true }).click();
        await expect(d.getByText("El buzón quedó creado e inactivo.")).toBeVisible();
        await expect(d.getByRole("button", { name: /Probar|Activar/ })).toHaveCount(0);
        expect(api.peticiones.filter((p) => /\/api\/v1\/buzones\/\d+\/(probar|activar)$/.test(p.ruta))).toHaveLength(0);
        await d.getByRole("button", { name: "Terminar", exact: true }).click();
        await expect(page).toHaveURL(/\/administracion\/buzones$/);
        await expect(tarjeta(page, "ventas@isp.gt")).toContainText("Inactivo");
    });

    test("con buzones.editar pero sin buzones.activar: prueba, y en vez de «Activar», «Terminar» con la nota", async ({ page, context, baseURL }) => {
        const api = await simularApi(page, { sinPermisos: ["buzones.activar"] });
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/administracion/buzones/nuevo");
        const d = page.getByRole("form", { name: "Nuevo buzón" });
        await llenarHastaProbar(d);
        await d.getByRole("button", { name: "Crear y probar" }).click();
        await expect(d.getByTestId("resultado-prueba")).toContainText("Conexión correcta");
        await expect(d.getByRole("button", { name: "Activar", exact: true })).toHaveCount(0);
        await expect(d.locator('[data-slot="nota-permiso"]')).toContainText("Activarlo pide el permiso de activar buzones");
        await d.getByRole("button", { name: "Terminar", exact: true }).click();
        await expect(page).toHaveURL(/\/administracion\/buzones$/);
        expect(api.peticiones.filter((p) => /\/api\/v1\/buzones\/\d+\/activar$/.test(p.ruta))).toHaveLength(0);
    });

    test("edición: conserva la contraseña y exige reescribirla al cambiar el servidor", async ({ page, context, baseURL }) => {
        const api = await simularApi(page);
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/administracion/buzones");
        await tarjeta(page, "soporte@isp.gt").getByRole("link", { name: "Editar" }).click();
        await expect(page).toHaveURL(/\/administracion\/buzones\/1\/editar$/);
        const d = page.getByRole("form", { name: /^Editar / });
        await expect(d.getByLabel("Contraseña IMAP")).toHaveValue("");
        await expect(d.getByText("Déjala vacía para conservar la guardada. Nunca se muestra.").first()).toBeVisible();

        await d.getByLabel("Servidor IMAP").fill("imap2.isp.gt");
        await expect(d.getByText("Cambiaste el servidor, el puerto, el TLS o el usuario: escribe la contraseña IMAP de nuevo.")).toBeVisible();
        await d.getByRole("button", { name: "Guardar cambios" }).click();
        await expect(d.getByText("Cambiaste el servidor, el puerto, el TLS o el usuario: escribe la contraseña de nuevo")).toBeVisible();
        expect(api.peticiones.some((p) => p.ruta === "/api/v1/buzones/1/editar")).toBe(false);

        await d.getByLabel("Contraseña IMAP").fill("nueva-clave");
        await d.getByRole("button", { name: "Guardar cambios" }).click();
        await expect(d).toHaveCount(0);
        await expect(tarjeta(page, "soporte@isp.gt")).toContainText("imap2.isp.gt:993");
        const edicion = api.peticiones.find((p) => p.ruta === "/api/v1/buzones/1/editar");
        expect(edicion?.idempotencia).toBeTruthy();
        expect(edicion?.cuerpo).toMatchObject({ version: 3, imap: { host: "imap2.isp.gt", contrasena: "nueva-clave" } });
        // SMTP sin cambios: su contraseña se omite (se conserva).
        expect((edicion?.cuerpo as Schema<"EntradaEditarBuzon">).smtp?.contrasena).toBeUndefined();
    });

    test("edición con 409: «Recargar» toma la versión nueva", async ({ page, context, baseURL }) => {
        const api = await simularApi(page);
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/administracion/buzones");
        await tarjeta(page, "soporte@isp.gt").getByRole("link", { name: "Editar" }).click();
        await expect(page).toHaveURL(/\/administracion\/buzones\/1\/editar$/);
        const d = page.getByRole("form", { name: /^Editar / });
        // Primero que el formulario lea el buzón; después alguien más lo cambia.
        await expect(d.getByLabel("Nombre")).not.toHaveValue("");
        api.cambiarVersionBuzon(1);
        await d.getByLabel("Nombre").fill("Soporte técnico");
        await d.getByRole("button", { name: "Guardar cambios" }).click();
        await expect(d.getByText("Alguien más cambió este buzón")).toBeVisible();
        await d.getByRole("button", { name: "Recargar" }).click();
        await expect(d.getByText("Alguien más cambió este buzón")).toHaveCount(0);
        await expect(d.getByLabel("Nombre")).toHaveValue("Soporte técnico");
        await d.getByRole("button", { name: "Guardar cambios" }).click();
        await expect(d).toHaveCount(0);
        await expect(tarjeta(page, "soporte@isp.gt")).toContainText("Soporte técnico");
    });

    test("probar conexión: correcta y con error, sin detalles sensibles", async ({ page, context, baseURL }) => {
        const api = await simularApi(page);
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/administracion/buzones");
        const soporte = tarjeta(page, "soporte@isp.gt");
        await soporte.getByRole("button", { name: "Probar conexión" }).click();
        await expect(soporte.getByTestId("resultado-prueba")).toContainText("Conexión correcta");
        await expect(soporte.locator('[data-servidor="IMAP (entrada)"]')).toHaveAttribute("data-ok", "true");
        await expect(soporte.locator('[data-servidor="SMTP (salida)"]')).toHaveAttribute("data-ok", "true");

        const facturas = tarjeta(page, "facturas@isp.gt");
        await facturas.getByRole("button", { name: "Probar conexión" }).click();
        await expect(facturas.getByTestId("resultado-prueba")).toContainText("La prueba encontró problemas");
        await expect(facturas.getByTestId("resultado-prueba")).toContainText("El servidor rechazó el usuario o la contraseña.");
        await expect(facturas.getByTestId("resultado-prueba")).toContainText("no se probó la salida");
        const pruebas = api.peticiones.filter((p) => p.ruta.endsWith("/probar"));
        expect(pruebas).toHaveLength(2);
        expect(pruebas.every((p) => p.idempotencia)).toBe(true);
    });

    test("activar y desactivar con version", async ({ page, context, baseURL }) => {
        const api = await simularApi(page);
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/administracion/buzones");
        const facturas = tarjeta(page, "facturas@isp.gt");
        await facturas.getByRole("button", { name: "Activar" }).click();
        await expect(facturas).toContainText("Activo");
        await expect(facturas.getByRole("button", { name: "Desactivar" })).toBeVisible();
        const activar = api.peticiones.find((p) => p.ruta === "/api/v1/buzones/2/activar");
        expect(activar?.cuerpo).toEqual({ version: 1 });
        expect(activar?.idempotencia).toBeTruthy();

        // Desactivar es destructivo: pide confirmación; «Cancelar» no hace nada.
        await facturas.getByRole("button", { name: "Desactivar" }).click();
        const confirmar = page.getByRole("alertdialog", { name: "¿Desactivar facturas@isp.gt?" });
        await confirmar.getByRole("button", { name: "Cancelar" }).click();
        await expect(confirmar).toHaveCount(0);
        expect(api.peticiones.some((p) => p.ruta === "/api/v1/buzones/2/desactivar")).toBe(false);
        await facturas.getByRole("button", { name: "Desactivar" }).click();
        await confirmar.getByRole("button", { name: "Desactivar" }).click();
        await expect(facturas.getByRole("button", { name: "Activar" })).toBeVisible();
        expect(api.peticiones.find((p) => p.ruta === "/api/v1/buzones/2/desactivar")?.cuerpo).toEqual({ version: 2 });
    });

    test("403 por alcance de zona: mensaje claro", async ({ page, context, baseURL }, info) => {
        await simularApi(page);
        await conSesion(context, baseURL ?? "", SUPERVISOR_ZONA.correo);
        await page.goto("/administracion/buzones");
        const soporte = tarjeta(page, "soporte@isp.gt");
        await soporte.getByRole("button", { name: "Probar conexión" }).click();
        await expect(soporte.getByText("Tu permiso no alcanza para administrar buzones")).toBeVisible();
        await expect(soporte.getByText(/alcance global/)).toBeVisible();
        await page.screenshot({ path: path.join(carpeta, `22-buzon-403-${info.project.name}.png`), fullPage: true });

        await page.getByRole("link", { name: "Nuevo buzón" }).click();
        const d = page.getByRole("form", { name: "Nuevo buzón" });
        await d.getByLabel("Nombre").fill("Ventas");
        await d.getByLabel("Dirección").fill("ventas@isp.gt");
        await d.getByLabel("Servidor IMAP").fill("imap.isp.gt");
        await d.getByLabel("Usuario IMAP").fill("ventas");
        await d.getByLabel("Contraseña IMAP").fill("x");
        await d.getByRole("button", { name: "Siguiente" }).click();
        await d.getByLabel("Enviar las respuestas por correo").uncheck();
        await d.getByRole("button", { name: "Siguiente" }).click();
        await d.getByRole("button", { name: "Crear y probar" }).click();
        await expect(d.getByText("Tu permiso no alcanza para administrar buzones")).toBeVisible();
    });
});

test("capturas de buzones", async ({ page, context, baseURL }, info) => {
    const nombre = (que: string) => path.join(carpeta, `${que}-${info.project.name}.png`);
    await simularApi(page);
    await conSesion(context, baseURL ?? "", ADMIN.correo);
    await page.goto("/administracion");
    await expect(page.getByRole("link", { name: /Buzones de correo/ })).toBeVisible();
    await page.screenshot({ path: nombre("17-administracion"), fullPage: true });

    await page.goto("/administracion/buzones");
    await tarjeta(page, "soporte@isp.gt").getByRole("button", { name: "Probar conexión" }).click();
    await tarjeta(page, "facturas@isp.gt").getByRole("button", { name: "Probar conexión" }).click();
    await expect(tarjeta(page, "facturas@isp.gt").getByTestId("resultado-prueba")).toBeVisible();
    await expect(tarjeta(page, "soporte@isp.gt").getByTestId("resultado-prueba")).toBeVisible();
    await page.screenshot({ path: nombre("18-buzones"), fullPage: true });

    await page.getByRole("link", { name: "Nuevo buzón" }).click();
    await page.getByRole("form", { name: "Nuevo buzón" }).getByRole("button", { name: "Siguiente" }).click();
    await page.screenshot({ path: nombre("19-buzon-alta") });

    await page.goto("/administracion/buzones");
    await tarjeta(page, "soporte@isp.gt").getByRole("link", { name: "Editar" }).click();
    const edicion = page.getByRole("form", { name: /^Editar / });
    await edicion.getByLabel("Usuario IMAP").fill("otro@isp.gt");
    await edicion.getByRole("button", { name: "Guardar cambios" }).click();
    await expect(edicion.getByText("escribe la contraseña de nuevo", { exact: false }).first()).toBeVisible();
    await edicion.getByLabel("Contraseña IMAP").scrollIntoViewIfNeeded();
    await page.screenshot({ path: nombre("20-buzon-edicion") });
});
