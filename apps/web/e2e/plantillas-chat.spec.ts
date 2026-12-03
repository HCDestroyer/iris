import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, conSesion, simularApi } from "./api-falsa";
import { esTelefono } from "./ayudas";
import { AHORA_CONV } from "./datos-conversaciones";
import { esperarSinDesbordes } from "./desbordes";

/*
 * Plantillas en la conversación (reporte del PM, dic. 2026): la conversación 44 pasó las 24 h y se
 * le escribe con una plantilla. Antes: un recuadro chico con una sola plantilla (el catálogo de
 * Iris) y «Datos inválidos» sin causa. Ahora: todas las de la cuenta, buscador, sugeridas arriba,
 * no disponibles con su motivo, ventana amplia (pantalla completa en el teléfono), vista previa con
 * los datos y cada rechazo con su causa, también el que llega después de Meta.
 */

const carpeta = process.env.IRIS_CAPTURAS ?? path.join("test-results", "capturas");

async function abrirPlantillas(page: Page, confirmado = true) {
    await page.clock.setFixedTime(new Date(AHORA_CONV));
    const api = await simularApi(page, { conversaciones: { confirmar44: confirmado } });
    await conSesion(page.context(), test.info().project.use.baseURL ?? "", ADMIN.correo);
    await page.goto("/conversaciones?c=44");
    await expect(page.getByText("WhatsApp solo deja mandarle una plantilla aprobada en este número")).toBeVisible();
    await page.getByRole("button", { name: "Elegir plantilla" }).click();
    const dialogo = page.getByRole("dialog", { name: "Enviar una plantilla" });
    await expect(dialogo).toBeVisible();
    return { api, dialogo };
}

const opcion = (dialogo: ReturnType<Page["getByRole"]>, nombre: string) => dialogo.locator(`[data-plantilla="${nombre}"]`);

test.describe("plantillas en la conversación", () => {
    test("se listan todas: sugeridas arriba, buscador, una fila por plantilla y las no disponibles con su motivo", async ({ page }, info) => {
        const { dialogo } = await abrirPlantillas(page);
        // Ventana amplia en escritorio; a pantalla completa en el teléfono.
        const caja = await dialogo.boundingBox();
        const vista = page.viewportSize();
        if (esTelefono(page)) expect(caja && vista ? caja.height >= vista.height - 2 && caja.width >= vista.width - 2 : false).toBe(true);
        else expect(caja?.width ?? 0).toBeGreaterThan(900);

        const sugeridas = dialogo.getByRole("radiogroup", { name: "Sugeridas" });
        await expect(sugeridas.getByRole("radio")).toHaveCount(2);
        await expect(sugeridas).toContainText("Seguimiento del reporte");
        await expect(sugeridas).toContainText("2 idiomas");
        const otras = dialogo.getByRole("radiogroup", { name: "Otras plantillas" });
        await expect(otras.getByRole("radio")).toHaveCount(4);
        const no = dialogo.getByRole("radiogroup", { name: "No disponibles" });
        for (const r of await no.getByRole("radio").all()) await expect(r).toBeDisabled();
        await expect(no).toContainText("Pausada por calidad: Meta la reactiva a las 15:00");
        await expect(no).toContainText("En revisión en Meta");
        await expect(no).toContainText("Lleva datos del cliente (Nombre del cliente)");
        // El nombre para personas, nunca el técnico de Meta.
        await expect(dialogo).not.toContainText("aviso_factura_v1");
        await page.screenshot({ path: path.join(carpeta, `despues-selector-${info.project.name}.png`) });

        // Buscador (sin acentos).
        await dialogo.getByRole("searchbox", { name: "Buscar plantilla" }).fill("aviso de factura");
        await expect(dialogo.getByRole("radio")).toHaveCount(1);
        await expect(opcion(dialogo, "aviso_factura_v1")).toBeVisible();
        await dialogo.getByRole("searchbox", { name: "Buscar plantilla" }).fill("encuésta");
        await expect(opcion(dialogo, "encuesta_servicio")).toBeVisible();
        await esperarSinDesbordes(page);
    });

    test("la vista previa pone los datos; falta uno: la causa junto al campo; enviada, va al hilo", async ({ page }, info) => {
        const { api, dialogo } = await abrirPlantillas(page);
        await opcion(dialogo, "seguimiento_reporte").click();
        const form = dialogo.getByRole("form", { name: "Plantilla Seguimiento del reporte" });
        await expect(form).toContainText("Aprobada · Servicio · Español (MX)");
        await expect(form.getByLabel("Idioma")).toBeVisible();
        const previa = form.getByRole("region", { name: "Vista previa" });
        await expect(previa).toContainText("Hola, te escribimos de [Dato 1] por tu reporte [Dato 2].");
        await expect(previa).toContainText("Ya está bien");
        await form.getByRole("textbox", { name: "Dato 1" }).fill("Kingnet");
        await expect(previa).toContainText("te escribimos de Kingnet por tu reporte [Dato 2]");
        await form.getByRole("button", { name: "Enviar plantilla" }).click();
        await expect(form.getByText("Escribe «Dato 2»")).toBeVisible();
        await form.getByRole("textbox", { name: "Dato 2" }).fill("TK-2040");
        await expect(previa).toContainText("Hola, te escribimos de Kingnet por tu reporte TK-2040. ¿Sigues con el problema?");
        await page.screenshot({ path: path.join(carpeta, `despues-datos-${info.project.name}.png`) });
        await form.getByRole("button", { name: "Enviar plantilla" }).click();
        await expect(dialogo).toBeHidden();
        await expect(page.getByRole("log", { name: "Mensajes" })).toContainText("Hola, te escribimos de Kingnet por tu reporte TK-2040.");
        const envio = api.conversaciones.enviados.find((e) => e.ruta.endsWith("/conversaciones/44/mensajes"));
        expect(envio?.cuerpo).toMatchObject({ plantilla: { plantillaId: 511, variables: { "1": "Kingnet", "2": "TK-2040" } } });
    });

    test("el servidor la rechaza (Meta la pausó al enviar): el error dice la causa", async ({ page }, info) => {
        const { dialogo } = await abrirPlantillas(page);
        await opcion(dialogo, "cambio_horario").click();
        const form = dialogo.getByRole("form", { name: "Plantilla Cambio de horario de atención" });
        await form.getByRole("button", { name: "Enviar plantilla" }).click();
        const error = form.locator('[data-slot="error-plantilla"]');
        await expect(error).toContainText("No se puede usar esta plantilla");
        await expect(error).toContainText("«Cambio de horario de atención»: Pausada por calidad: Meta la reactiva a las 15:00 (03/12)");
        await expect(error).not.toContainText("Datos inválidos");
        await page.screenshot({ path: path.join(carpeta, `despues-error-${info.project.name}.png`) });
        await esperarSinDesbordes(page);
    });

    test("cliente sin confirmar fuera de la ventana: lo dice antes de elegir, no al enviar", async ({ page }, info) => {
        const { dialogo } = await abrirPlantillas(page, false);
        const aviso = dialogo.locator('[data-slot="bloqueo-plantillas"]');
        await expect(aviso).toContainText("No se le puede mandar una plantilla ahora");
        await expect(aviso).toContainText("el cliente de esta conversación no está confirmado: un supervisor debe confirmarlo");
        await opcion(dialogo, "seguimiento_reporte").click();
        await expect(dialogo.getByRole("button", { name: "Enviar plantilla" })).toBeDisabled();
        await page.screenshot({ path: path.join(carpeta, `despues-bloqueo-${info.project.name}.png`) });
        await esperarSinDesbordes(page);
    });

    test("Meta la rechaza después: bajo la burbuja, la causa traducida y qué hacer", async ({ page }, info) => {
        const { dialogo } = await abrirPlantillas(page);
        await opcion(dialogo, "aviso_factura_v1").click();
        const form = dialogo.getByRole("form", { name: "Plantilla Aviso de factura (versión vieja)" });
        await form.getByRole("textbox", { name: "Dato 1" }).fill("Q250.00");
        await form.getByRole("button", { name: "Enviar plantilla" }).click();
        await expect(dialogo).toBeHidden();
        const falla = page.getByRole("log", { name: "Mensajes" }).locator('[data-slot="falla-mensaje"]').last();
        await expect(falla).toContainText("No se envió: Meta rechazó la plantilla: la cantidad de datos no coincide con la plantilla aprobada.");
        await expect(falla).toContainText("Un administrador debe sincronizar las plantillas con Meta");
        await expect(falla).not.toContainText("Number of parameters");
        await page.screenshot({ path: path.join(carpeta, `despues-falla-meta-${info.project.name}.png`) });
    });
});
