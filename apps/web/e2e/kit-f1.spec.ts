import { expect, test, type Page } from "@playwright/test";
import { conSesion } from "./api-falsa";

// Fase 1 del kit (dic. 2026, reglas de Argos) en /demo-ui/kit, que solo existe con IRIS_DEMO_UI=1:
// pasos con su resumen, secuencia con avance, confirmaciones de nivel 1, 2 y 3, bloques de ajustes
// y la barra de acción del teléfono, en escritorio (1280 px) y teléfono (390 px), claro y oscuro.
// Con IRIS_CAPTURAS_KIT=<carpeta> guarda la página entera de cada proyecto en esa carpeta.

const esTelefono = (nombre: string) => nombre.startsWith("telefono");

async function sinDesborde(page: Page) {
    const ancho = page.viewportSize()?.width ?? 0;
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(ancho);
}

test.beforeEach(async ({ context, baseURL }) => {
    await conSesion(context, baseURL ?? "", "ana@iris.test");
});

test("pasos: progreso arriba, resumen junto a los botones y, en el teléfono, la barra fija", async ({ page }, info) => {
    await page.goto("/demo-ui/kit");
    const pasos = page.getByRole("navigation", { name: "Pasos para agregar el número" });
    const barra = page.getByRole("group", { name: "Acciones del paso" });
    await expect(barra.getByText("API de Meta · +502 5555 0101 · Soporte")).toBeVisible();
    const alto = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--iris-barra-accion").trim());
    if (esTelefono(info.project.name)) {
        await expect(pasos.getByText("Paso 3 de 5")).toBeVisible();
        await expect(pasos.getByRole("progressbar")).toHaveAttribute("aria-valuetext", "Paso 3 de 5: Datos");
        // Isla fija abajo, botones de alto completo, y su alto publicado para el contenido.
        await expect(barra).toHaveCSS("position", "fixed");
        await expect(barra.getByRole("button", { name: "Siguiente" })).toHaveCSS("height", "48px");
        await expect.poll(alto).not.toBe("0px");
    } else {
        await expect(pasos.locator('[aria-current="step"]')).toContainText("Datos");
        await pasos.getByRole("button", { name: /En Meta/ }).click();
        await expect(pasos.locator('[aria-current="step"]')).toContainText("En Meta");
        // Los pasos por venir no son botones.
        await expect(pasos.getByRole("button", { name: /Probar/ })).toHaveCount(0);
        await expect(barra).not.toHaveCSS("position", "fixed");
        await expect.poll(alto).toBe("0px");
    }
    await barra.getByRole("button", { name: "Siguiente" }).click();
    await sinDesborde(page);
});

test("secuencia con avance: N de M, «Completar lo que falta» y nunca un total sin datos", async ({ page }) => {
    await page.goto("/demo-ui/kit");
    const whatsapp = page.getByRole("region", { name: /Lista para atender por WhatsApp/ });
    await expect(whatsapp.getByRole("heading")).toHaveText("Lista para atender por WhatsApp · 2 de 5");
    await expect(whatsapp.getByRole("progressbar")).toHaveAttribute("aria-valuetext", "2 de 5 listos");
    const lista = whatsapp.getByRole("list", { name: /Secciones/ });
    await expect(lista.getByRole("listitem")).toHaveCount(6);
    await expect(lista.getByText("Recomendado")).toBeVisible();
    await expect(whatsapp.getByRole("link", { name: "Completar lo que falta" })).toHaveAttribute("href", "/demo-ui/destino");

    const argos = page.getByRole("region", { name: "Argos listo" });
    await expect(argos.getByRole("alert")).toContainText("No se pudo leer el avance");
    await expect(argos.getByRole("button", { name: "Reintentar" })).toBeVisible();
    await expect(argos.getByRole("progressbar")).toHaveCount(0);
    await sinDesborde(page);
});

test("nivel 1: resumen, consecuencia y el verbo con el número; se cierra al terminar", async ({ page }) => {
    await page.goto("/demo-ui/kit");
    await page.getByRole("button", { name: "Sincronizar con Argos" }).click();
    const modal = page.getByRole("alertdialog", { name: "¿Sincronizar con Argos?" });
    await expect(modal.getByRole("button", { name: "Volver" })).toBeFocused();
    await expect(modal.getByText("1 302")).toBeVisible();
    await expect(modal.getByText("Iris vuelve a leer los datos de Argos; tarda unos minutos.")).toBeVisible();
    await modal.getByRole("button", { name: "Sincronizar 1 240 clientes" }).click();
    await expect(modal).toHaveCount(0);
    await expect(page.getByText("Sincronización pedida")).toBeVisible();
});

test("al cerrar una confirmación, el foco vuelve al botón que la abrió («Volver» y Escape)", async ({ page }) => {
    await page.goto("/demo-ui/kit");
    const sincronizar = page.getByRole("button", { name: "Sincronizar con Argos" });
    await sincronizar.click();
    const modal = page.getByRole("alertdialog", { name: "¿Sincronizar con Argos?" });
    await modal.getByRole("button", { name: "Volver" }).click();
    await expect(modal).toHaveCount(0);
    await expect(sincronizar).toBeFocused();

    // Nivel 2, cerrado con Escape: también vuelve al disparador.
    const revocar = page.getByRole("button", { name: "Revocar token" });
    await revocar.focus();
    await page.keyboard.press("Enter");
    const motivo = page.getByRole("alertdialog", { name: /Revocar el token/ });
    await expect(motivo.getByRole("button", { name: "Volver" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(motivo).toHaveCount(0);
    await expect(revocar).toBeFocused();
});

test("nivel 3: el botón rojo se habilita al escribir la palabra", async ({ page }) => {
    await page.goto("/demo-ui/kit");
    await page.getByRole("button", { name: "Eliminar conector" }).click();
    const modal = page.getByRole("alertdialog", { name: /Eliminar el conector/ });
    const eliminar = modal.getByRole("button", { name: "Eliminar conector" });
    await expect(eliminar).toBeDisabled();
    await expect(eliminar).toHaveClass(/button--danger/);
    const campo = modal.getByRole("textbox", { name: /para confirmar/ });
    await campo.fill("eliminar");
    await expect(eliminar).toBeDisabled();
    await campo.fill("ELIMINAR");
    await expect(eliminar).toBeEnabled();
    await eliminar.click();
    await expect(modal).toHaveCount(0);
});

test("nivel 2: motivo obligatorio, el error se queda en el modal y la clave cambia solo cuando debe", async ({ page }) => {
    await page.goto("/demo-ui/kit");
    const modal = page.getByRole("alertdialog", { name: /Revocar el token/ });
    const revocar = modal.getByRole("button", { name: "Revocar token" });
    const intentos = page.getByRole("list", { name: "Intentos" }).getByRole("listitem");
    const clave = async (i: number) => (await intentos.nth(i).getAttribute("data-clave")) ?? "";

    // Sin conexión: el error propio (nunca el crudo) y el reintento con la MISMA clave.
    await page.getByRole("switch", { name: "Fallar una vez sin conexión" }).click({ force: true });
    await page.getByRole("button", { name: "Revocar token" }).click();
    await expect(revocar).toBeDisabled();
    await modal.getByRole("textbox", { name: "Motivo" }).fill("  Se filtró en un chat  ");
    await revocar.click();
    await expect(modal.getByRole("alert")).toContainText("Sin conexión con Iris. Revisa tu conexión e intenta otra vez.");
    await expect(modal.getByRole("alert")).not.toContainText("Failed to fetch");
    await revocar.click();
    await expect(modal).toHaveCount(0);
    await expect(intentos).toHaveText(["sin conexión · Se filtró en un chat", "hecho · Se filtró en un chat"]);
    expect(await clave(1)).toBe(await clave(0));

    // 409 (definitivo): solo el `detail`, nunca el `title`, y el reintento con una clave NUEVA.
    await page.getByRole("switch", { name: "Fallar una vez con 409" }).click({ force: true });
    await page.getByRole("button", { name: "Revocar token" }).click();
    await expect(modal.getByRole("textbox", { name: "Motivo" })).toHaveValue("");
    await modal.getByRole("textbox", { name: "Motivo" }).fill("Rotación");
    await revocar.click();
    await expect(modal.getByRole("alert")).toContainText("El token cambió mientras tanto.");
    await expect(modal.getByRole("alert")).not.toContainText("Conflicto interno XYZ");
    await revocar.click();
    await expect(modal).toHaveCount(0);
    await expect(intentos).toHaveCount(4);
    // Cada apertura estrena clave, y el 409 también.
    expect(await clave(2)).not.toBe(await clave(1));
    expect(await clave(3)).not.toBe(await clave(2));
    // La clave nunca queda en el DOM del modal.
    await page.getByRole("button", { name: "Revocar token" }).click();
    await expect(modal.locator("[data-clave-idempotencia]")).toHaveCount(0);
    await modal.getByRole("button", { name: "Volver" }).click();
    await expect(modal).toHaveCount(0);
});

test("estilo: aviso con barra, paleta viva, pestañas de un estilo, tarjetas isla y lienzo con degradado", async ({ page }, info) => {
    await page.goto("/demo-ui/kit");
    const oscuro = info.project.name.includes("oscuro");
    const aviso = page.locator('[data-slot="aviso"][data-tono="warning"]');
    await expect(aviso).toHaveCSS("box-shadow", oscuro ? /rgb\(251, 191, 36\) 4px 0px 0px 0px inset/ : /rgb\(217, 119, 6\) 4px 0px 0px 0px inset/);
    await expect(page.locator('[data-slot="insignia-estado"][data-tono="info"]').first()).toHaveCSS("color", oscuro ? "rgb(125, 211, 252)" : "rgb(3, 105, 161)");
    await expect(page.locator('[data-slot="tarjeta"]').first()).toHaveCSS("border-radius", "16px");
    await expect(page.locator("body")).toHaveCSS("background-image", /radial-gradient/);
    await expect(page.getByRole("button", { name: "Eliminar", exact: true })).toHaveClass(/button--danger/);
    await sinDesborde(page);
    const carpeta = process.env.IRIS_CAPTURAS_KIT;
    if (carpeta) {
        await page.screenshot({ path: `${carpeta}/kit-f1-${info.project.name}.png`, fullPage: true });
        await page.screenshot({ path: `${carpeta}/kit-f1-${info.project.name}-pantalla.png` });
    }
});
