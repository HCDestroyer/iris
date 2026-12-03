import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, conSesion, simularApi } from "./api-falsa";
import { esTelefono, irA, listaAjustes, menu } from "./ayudas";
import { esperarSinDesbordes } from "./desbordes";

/*
 * Fase 2 del rediseño: Ajustes con un solo catálogo y un marco, como en Argos. «Ajustes» (antes
 * «Usuarios» y «Administración») es una sola entrada fija al pie del menú; adentro, la lista agrupada
 * con un solo buscador. En escritorio abre la última pantalla visitada (sin índice de tarjetas); en
 * el teléfono la lista es el índice a pantalla completa. En los 4 proyectos (1280 y 390 px, claro y
 * oscuro), sin desbordes.
 */

const carpeta = process.env.IRIS_CAPTURAS ?? path.join("test-results", "capturas");
const captura = (page: Page, nombre: string) => page.screenshot({ path: path.join(carpeta, `ajustes-${nombre}-${test.info().project.name}.png`) });

async function abrir(page: Page, ruta = "/") {
    const api = await simularApi(page);
    await conSesion(page.context(), test.info().project.use.baseURL ?? "", ADMIN.correo);
    await page.goto(ruta);
    return api;
}

const migas = (page: Page) => page.getByRole("navigation", { name: "Ruta de navegación" }).filter({ visible: true });

test.describe("Ajustes: un solo catálogo y un marco", () => {
    test("una sola entrada en el menú; escritorio abre una pantalla y recuerda la última; teléfono, el índice", async ({ page }) => {
        await abrir(page);
        await irA(page, "Ajustes");
        if (esTelefono(page)) {
            // El índice: título con su «?» y la lista agrupada a pantalla completa, con buscador.
            await expect(page).toHaveURL(/\/administracion$/);
            await expect(page.getByRole("heading", { level: 1, name: "Ajustes" })).toBeVisible();
            await expect(page.getByRole("button", { name: "Manual de esta pantalla" })).toBeVisible();
            await expect(listaAjustes(page)).toBeVisible();
            await expect(page.getByRole("searchbox", { name: "Buscar en Ajustes" })).toHaveCount(1);
            await esperarSinDesbordes(page);
            await captura(page, "indice");
            await listaAjustes(page).getByRole("link", { name: "Roles y permisos" }).click();
            await expect(page).toHaveURL(/\/administracion\/roles$/);
            // La pantalla a pantalla completa, sin la lista, con «‹ Ajustes» para volver.
            await expect(listaAjustes(page)).toHaveCount(0);
            await expect(migas(page).getByRole("link", { name: "Ajustes" })).toBeVisible();
            await migas(page).getByRole("link", { name: "Ajustes" }).click();
            await expect(page).toHaveURL(/\/administracion$/);
            await expect(listaAjustes(page).getByRole("link", { name: "Roles y permisos" })).toHaveAttribute("aria-current", "page");
            return;
        }
        // Escritorio: sin índice de tarjetas; la primera vez, la primera pantalla permitida.
        await expect(page).toHaveURL(/\/usuarios$/);
        await expect(menu(page).getByRole("link", { name: "Ajustes" })).toHaveAttribute("aria-current", "page");
        await expect(page.getByRole("list", { name: "Secciones de administración" })).toHaveCount(0);
        const lista = listaAjustes(page);
        for (const grupo of ["Equipo y accesos", "Atención y bandeja", "WhatsApp", "Teléfono y llamadas", "Correo", "Asistente de IA", "Órdenes y campo", "Conexiones y sistema"]) {
            await expect(lista.getByRole("heading", { level: 2, name: grupo, exact: true })).toBeVisible();
        }
        await lista.getByRole("link", { name: "Roles y permisos" }).click();
        await expect(page).toHaveURL(/\/administracion\/roles$/);
        await expect(lista.getByRole("link", { name: "Roles y permisos" })).toHaveAttribute("aria-current", "page");
        // Migas «Ajustes › Grupo › Pantalla»: el grupo no es enlace.
        await expect(migas(page)).toContainText("Equipo y accesos");
        await expect(migas(page).getByRole("link")).toHaveText(["Ajustes"]);
        await esperarSinDesbordes(page);
        await captura(page, "roles");
        // Al volver a «Ajustes», la última pantalla visitada.
        await page.goto("/");
        await irA(page, "Ajustes");
        await expect(page).toHaveURL(/\/administracion\/roles$/);
        // La lista tiene su propio scroll: la página no se desplaza.
        const desplaza = await page.evaluate(() => document.documentElement.scrollHeight > document.documentElement.clientHeight);
        expect(desplaza).toBe(false);
    });

    test("un solo buscador: sin tildes ni mayúsculas, Enter abre el primero y sin resultados lo dice", async ({ page }) => {
        await abrir(page, "/administracion");
        const campo = page.getByRole("searchbox", { name: "Buscar en Ajustes" }).filter({ visible: true });
        await expect(campo).toHaveCount(1);
        await campo.fill("ISSABEL");
        const lista = listaAjustes(page);
        // Lista plana, con el grupo de cada pantalla.
        await expect(lista.getByRole("link")).toHaveCount(1);
        await expect(lista.getByRole("link")).toContainText("Centralita Issabel");
        await expect(lista.getByRole("link")).toContainText("Teléfono y llamadas");
        await campo.fill("conexion meta servicio central");
        await expect(lista.getByRole("link")).toHaveText([/Conexión con Meta/]);
        await captura(page, "buscar");
        await campo.press("Enter");
        await expect(page).toHaveURL(/\/administracion\/conexion-meta$/);

        await page.goto("/administracion/tokens");
        const otro = page.getByRole("searchbox", { name: "Buscar en Ajustes" }).filter({ visible: true });
        if (esTelefono(page)) {
            // En el teléfono el buscador está en el índice.
            await page.goto("/administracion");
        }
        await (esTelefono(page) ? page.getByRole("searchbox", { name: "Buscar en Ajustes" }).filter({ visible: true }) : otro).fill("zzz");
        await expect(page.getByText("Nada coincide con «zzz»")).toBeVisible();
        await page.getByRole("button", { name: "Borrar búsqueda" }).click();
        await expect(listaAjustes(page).getByRole("heading", { level: 2, name: "Equipo y accesos" })).toBeVisible();
        await esperarSinDesbordes(page);
    });

    test("Ctrl K encuentra las pantallas de Ajustes del mismo catálogo, con su grupo", async ({ page }) => {
        await abrir(page);
        await expect(page.getByRole("heading", { name: "Hola, Ana" })).toBeVisible();
        await page.keyboard.press("Control+k");
        const dialogo = page.getByRole("dialog", { name: "Buscar en Iris" });
        await dialogo.getByRole("searchbox", { name: "Buscar en Iris" }).fill("imap");
        await expect(dialogo.getByRole("option", { name: /Buzones que abren tickets/ })).toBeVisible();
        await expect(dialogo.getByRole("option", { name: /Buzones que abren tickets/ })).toContainText("Ajustes › Correo");
    });
});
