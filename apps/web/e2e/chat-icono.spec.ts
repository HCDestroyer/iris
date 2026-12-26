import path from "node:path";
import { expect as expectBase, test, type Page } from "@playwright/test";
import { ADMIN, conSesion, EMPRESAS, simularApi, type OpcionesApi } from "./api-falsa";
import { esTelefono } from "./ayudas";
import { buscarDesbordes } from "./desbordes";

const expect = expectBase.configure({ timeout: 10_000 });

/*
 * El ícono del chat del equipo en el encabezado (reporte del PM: «no se ve»). Con `chat.ver` se ve
 * siempre: listo con su insignia, o apagado y diciendo por qué (sin empresa activa) con la manera
 * de arreglarlo. Nunca desaparece sin explicación. En escritorio (1280 px) y teléfono (390 px).
 */

const carpeta = process.env.IRIS_CAPTURAS ?? path.join("test-results", "capturas-chat-icono");
const UNA = [EMPRESAS[0] ?? { id: 10, nombre: "Cable Norte" }];
/** Sin desbordes (espera a que termine la animación de entrada de los diálogos). */
const esperarSinDesbordes = (page: Page, selector = "body") => expect.poll(() => buscarDesbordes(page, selector), { message: "nada se desborda ni queda fuera de pantalla" }).toEqual([]);
const botonChat = (page: Page) => page.locator('[data-slot="boton-chat-equipo"]');

async function abrir(page: Page, ruta: string, opciones: OpcionesApi) {
    const api = await simularApi(page, { chat: true, ...opciones });
    await conSesion(page.context(), test.info().project.use.baseURL ?? "", ADMIN.correo);
    await page.goto(ruta);
    return api;
}

/** Visible, dentro de la pantalla y sin otro elemento encima de su centro. */
async function esperarAlaVista(page: Page) {
    const boton = botonChat(page);
    await expect(boton).toBeVisible();
    await expect(boton).toBeInViewport({ ratio: 1 });
    await expect
        .poll(() =>
            boton.evaluate((b) => {
                const r = b.getBoundingClientRect();
                const encima = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
                return encima !== null && b.contains(encima);
            }),
        )
        .toBe(true);
}

test.describe("ícono del chat del equipo en el encabezado", () => {
    test("admin con empresa activa y todo el encabezado: se ve, no lo tapa nada y abre el chat", async ({ page }) => {
        await abrir(page, "/", {
            empresas: UNA,
            voz: { recibe: true },
            centralita: { conectada: true, extensiones: { 1: "204" }, navegador: [1] },
            telefono: { encendido: true },
        });
        await esperarAlaVista(page);
        await expect(botonChat(page)).toHaveAttribute("data-estado", "listo");
        await expect(botonChat(page)).toHaveAccessibleName("Chat del equipo: 3 piden tu respuesta");
        await esperarSinDesbordes(page, '[data-slot="encabezado-panel"]');
        await botonChat(page).click();
        await expect(page.getByRole("dialog", { name: "Chat del equipo" })).toBeVisible();
    });

    test("sin empresa elegida: se ve apagado, dice por qué y deja elegir la empresa", async ({ page }) => {
        await abrir(page, "/administracion", { empresas: EMPRESAS });
        await esperarAlaVista(page);
        const boton = botonChat(page);
        await expect(boton).toHaveAttribute("data-estado", "sin_empresa");
        await expect(boton).toHaveAccessibleName("Chat del equipo: elige una empresa para usarlo");
        if (!esTelefono(page)) {
            // React Aria muestra el globo al pasar el puntero una vez que la persona usó el puntero.
            await page.locator("#contenido").click({ position: { x: 2, y: 2 } });
            await boton.hover();
            await expect(page.getByRole("tooltip")).toHaveText("Chat del equipo: elige una empresa para usarlo");
            await page.mouse.move(0, 400);
        }
        await page.screenshot({ path: path.join(carpeta, `sin-empresa-${test.info().project.name}.png`) });
        await boton.click();
        const dialogo = page.getByRole("dialog", { name: "Elige la empresa" });
        await expect(dialogo).toContainText("El chat del equipo es de cada empresa");
        await esperarSinDesbordes(page);
        await page.screenshot({ path: path.join(carpeta, `elegir-empresa-${test.info().project.name}.png`) });
        await dialogo.getByRole("button", { name: "Cable Norte" }).click();
        await expect(dialogo).toBeHidden();
        await expect(boton).toHaveAttribute("data-estado", "listo");
        await expect(boton).toHaveAccessibleName("Chat del equipo: 3 piden tu respuesta");
        await esperarAlaVista(page);
        await page.screenshot({ path: path.join(carpeta, `con-empresa-${test.info().project.name}.png`) });
    });

    test("sin empresas asignadas: se ve apagado y explica a quién pedirla", async ({ page }) => {
        await abrir(page, "/cuenta", { sinEmpresa: true });
        await esperarAlaVista(page);
        await expect(botonChat(page)).toHaveAttribute("data-estado", "sin_empresa");
        await botonChat(page).click();
        const dialogo = page.getByRole("dialog", { name: "Chat del equipo" });
        await expect(dialogo).toContainText("No tienes empresas asignadas");
        await expect(dialogo).toContainText("Pide a un administrador de Iris");
    });
});

// El chat arranca después de la pantalla. Al arrancar no puede volver a montarla: se perdía lo escrito en ese rato.
test("al arrancar el chat, la pantalla no se monta otra vez y lo escrito se queda", async ({ page, baseURL }) => {
    await simularApi(page, { chat: true });
    await conSesion(page.context(), baseURL ?? "", ADMIN.correo);
    await page.addInitScript(() => {
        const escribir = () => {
            const campo = document.querySelector<HTMLInputElement>("input[name=asunto]");
            if (!campo) return void requestAnimationFrame(escribir);
            campo.dataset.primero = "";
            campo.focus();
            document.execCommand("insertText", false, "Sin internet");
        };
        requestAnimationFrame(escribir);
    });
    await page.goto("/tickets/nuevo");
    await expect(botonChat(page)).toHaveAttribute("data-estado", "listo");
    const asunto = page.getByLabel("Asunto");
    await expect(asunto).toHaveAttribute("data-primero", "");
    await expect(asunto).toHaveValue("Sin internet");
});
