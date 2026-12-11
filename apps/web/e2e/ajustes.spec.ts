import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { simularAccesos } from "./api-accesos";
import { ADMIN, conSesion, EMPRESAS, simularApi, type OpcionesApi } from "./api-falsa";
import type { OpcionesFase3 } from "./api-asistente3";
import { simularTokens } from "./api-tokens";
import { esTelefono, irA, listaAjustes, menu } from "./ayudas";
import { AHORA_CONV } from "./datos-conversaciones";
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

async function abrir(page: Page, ruta = "/", opciones: OpcionesApi = {}) {
    const api = await simularApi(page, opciones);
    await conSesion(page.context(), test.info().project.use.baseURL ?? "", ADMIN.correo);
    await page.goto(ruta);
    return api;
}

/** El asistente de la fase 3b (perfiles por horario, autónomo), como en las pruebas del asistente. */
const TRES_B: OpcionesFase3 = { autonomoDisponible: true, ajustes: { modoAutonomo: "sin_nadie" } };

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
            await expect(listaAjustes(page).getByRole("link", { name: "Roles y permisos" })).toBeVisible();
            return;
        }
        // Escritorio: sin índice de tarjetas; la primera vez, la primera pantalla permitida.
        await expect(page).toHaveURL(/\/usuarios$/);
        await expect(menu(page).getByRole("link", { name: "Ajustes" })).toHaveAttribute("aria-current", "page");
        await expect(page.getByRole("list", { name: "Secciones de administración" })).toHaveCount(0);
        const lista = listaAjustes(page);
        // Los grupos de sus permisos, en el orden del catálogo (un grupo sin pantallas permitidas no aparece).
        await expect(lista.getByRole("heading", { level: 2 }).first()).toHaveText("Equipo y accesos");
        for (const grupo of ["Equipo y accesos", "Atención y bandeja", "WhatsApp", "Correo", "Conexiones y sistema"]) {
            await expect(lista.getByRole("heading", { level: 2, name: grupo, exact: true })).toBeVisible();
        }
        await lista.getByRole("link", { name: "Roles y permisos" }).click();
        await expect(page).toHaveURL(/\/administracion\/roles$/);
        await expect(lista.getByRole("link", { name: "Roles y permisos" })).toHaveAttribute("aria-current", "page");
        // Migas «Ajustes › Grupo › Pantalla»: el grupo no es enlace.
        await expect(migas(page)).toContainText("Equipo y accesos");
        await expect(migas(page).locator("a[href]")).toHaveText(["Ajustes"]);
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
        // En escritorio «Ajustes» abre una pantalla (la primera permitida): se busca ya en ella.
        if (!esTelefono(page)) await expect(page).toHaveURL(/\/usuarios$/);
        const campo = page.getByRole("searchbox", { name: "Buscar en Ajustes" }).filter({ visible: true });
        await expect(campo).toHaveCount(1);
        await campo.fill("IMÁP");
        const lista = listaAjustes(page);
        // Lista plana, con el grupo de cada pantalla.
        await expect(lista.getByRole("link")).toHaveCount(1);
        await expect(lista.getByRole("link")).toContainText("Buzones que abren tickets");
        await expect(lista.getByRole("link")).toContainText("Correo");
        await campo.fill("TÓKENS de api");
        await expect(lista.getByRole("link")).toHaveText([/Tokens de API/]);
        await captura(page, "buscar");
        await campo.press("Enter");
        await expect(page).toHaveURL(/\/administracion\/tokens$/);

        // En el teléfono el buscador está en el índice; en escritorio, en la lista de al lado.
        if (esTelefono(page)) await page.goto("/administracion");
        // Esc en la lista sin búsqueda no se lo queda: sigue su camino (p. ej. cerrar lo de encima).
        const enlace = listaAjustes(page).getByRole("link", { name: "Tokens de API" });
        await enlace.focus();
        await page.evaluate(() => {
            const w = window as Window & { escPrevenido?: boolean };
            delete w.escPrevenido;
            window.addEventListener("keydown", (e) => setTimeout(() => (w.escPrevenido = e.defaultPrevented)), { once: true });
        });
        await page.keyboard.press("Escape");
        await expect.poll(() => page.evaluate(() => (window as Window & { escPrevenido?: boolean }).escPrevenido)).toBe(false);
        await page.getByRole("searchbox", { name: "Buscar en Ajustes" }).filter({ visible: true }).fill("zzz");
        await expect(page.getByText("Nada coincide con «zzz»")).toBeVisible();
        await page.getByRole("button", { name: "Borrar búsqueda" }).click();
        await expect(listaAjustes(page).getByRole("heading", { level: 2, name: "Equipo y accesos" })).toBeVisible();
        await esperarSinDesbordes(page);
    });

    test("la lista sale completa: «Cómo agenda visitas» no entra después y nada se corre bajo el puntero", async ({ page }) => {
        // Antes la lista salía sin «Visitas» y la fila entraba al llegar los ajustes del asistente:
        // todo lo de abajo bajaba una fila y el clic en «Argos y Horus» abría «Usuarios».
        const api = await simularApi(page);
        await page.route("**/api/v1/mensajeria/asistente/ajustes", async (ruta) => {
            await new Promise((listo) => setTimeout(listo, 800));
            await ruta.fallback();
        });
        await conSesion(page.context(), test.info().project.use.baseURL ?? "", ADMIN.correo);
        // En escritorio, una pantalla del marco (sin la redirección del índice); en el teléfono, el índice.
        await page.goto(esTelefono(page) ? "/administracion" : "/administracion/tokens");
        const lista = listaAjustes(page);
        const argos = lista.getByRole("link", { name: /Argos y Horus/ });
        await expect(argos).toBeVisible();
        // Ya está desde el primer cuadro con enlaces (count no espera).
        expect(await lista.getByRole("link", { name: /Cómo agenda visitas/ }).count()).toBe(1);
        const antes = await argos.boundingBox();
        await page.waitForTimeout(300);
        expect(await argos.boundingBox()).toEqual(antes);
        await argos.click();
        await expect(page).toHaveURL(/\/administracion\/integraciones$/);
        expect(api.peticiones.filter((p) => p.ruta === "/api/v1/mensajeria/asistente/ajustes" && p.metodo === "GET")).toHaveLength(1);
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

    test("primer grupo en el marco: Roles, Tokens, Zonas y Cuadrillas en una sola tarjeta; pastillas solo por empresa", async ({ page }) => {
        await abrir(page, "/administracion/zonas", { despacho: true, empresas: EMPRESAS });
        await simularAccesos(page);
        await simularTokens(page);
        const pantalla = page.locator('[data-slot="pantalla-ajustes"]');
        await expect(pantalla.getByRole("heading", { level: 1, name: "Zonas" })).toBeVisible();
        await expect(pantalla.getByRole("button", { name: "Manual de esta pantalla" })).toBeVisible();
        // Por empresa: una pastilla por empresa (la activa elegida).
        await expect(pantalla.getByRole("radiogroup", { name: "Empresa" }).getByRole("radio")).toHaveText(["Cable Norte", "Fibra Sur"]);
        // Un solo nivel de tarjeta: la lista es la tarjeta, sin tarjetas adentro.
        await expect(pantalla.locator('[data-slot="lista-filas"]')).toHaveCount(1);
        await expect(pantalla.locator('[data-slot="lista-filas"] .surface-card')).toHaveCount(0);
        if (esTelefono(page)) await expect(pantalla.locator('[data-slot="grupo-pantalla-ajustes"]')).toHaveText("Equipo y accesos");
        await esperarSinDesbordes(page);
        await captura(page, "zonas");
        for (const [ruta, titulo, porEmpresa] of [
            ["/administracion/cuadrillas", "Cuadrillas", true],
            ["/administracion/roles", "Roles y permisos", false],
            ["/administracion/tokens", "Tokens de API", false],
        ] as const) {
            await page.goto(ruta);
            await expect(pantalla.getByRole("heading", { level: 1, name: titulo })).toBeVisible();
            await expect(pantalla.getByRole("radiogroup", { name: "Empresa" })).toHaveCount(porEmpresa ? 1 : 0);
            await expect(pantalla.locator('[data-slot="lista-filas"]')).toHaveCount(1, { timeout: 10_000 });
            await expect(pantalla.locator('[data-slot="lista-filas"] .surface-card')).toHaveCount(0);
            await esperarSinDesbordes(page);
            await captura(page, ruta.split("/").at(-1) ?? "pantalla");
        }
    });

    test("segundo grupo en el marco: Horarios, Respuestas, Manuales y Colas en una sola tarjeta; la bandeja con tarjeta única", async ({ page }) => {
        await page.clock.setFixedTime(new Date(AHORA_CONV));
        // Una sola empresa (activa): su pastilla. Con varias y ninguna elegida, la pantalla pide elegir.
        const [unaEmpresa] = EMPRESAS;
        await abrir(page, "/administracion/horarios", { empresas: unaEmpresa ? [unaEmpresa] : [] });
        const pantalla = page.locator('[data-slot="pantalla-ajustes"]');
        for (const [ruta, titulo, lista] of [
            ["/administracion/horarios", "Horarios", "Horarios"],
            ["/administracion/respuestas-rapidas", "Respuestas rápidas", "Respuestas rápidas"],
            ["/administracion/manuales", "Biblioteca de manuales", "Manuales"],
            ["/administracion/colas", "Colas", "Colas"],
        ] as const) {
            if (page.url() !== new URL(ruta, page.url()).href) await page.goto(ruta);
            await expect(pantalla.getByRole("heading", { level: 1, name: titulo })).toBeVisible();
            await expect(pantalla.getByRole("button", { name: "Manual de esta pantalla" })).toBeVisible();
            // Por empresa: la pastilla de su empresa.
            await expect(pantalla.getByTestId("pastilla-empresa")).toHaveText("Cable Norte");
            // Una sola tarjeta y las filas sin caja propia adentro.
            const tarjeta = pantalla.locator('[data-slot="tarjeta-ajustes"]');
            await expect(tarjeta).toHaveCount(1);
            await expect(tarjeta.getByRole("list", { name: lista })).toBeVisible();
            await expect(tarjeta.locator(".surface-card, .rounded-xl.border")).toHaveCount(0);
            if (esTelefono(page)) await expect(pantalla.locator('[data-slot="grupo-pantalla-ajustes"]')).toHaveText("Atención y bandeja");
            await esperarSinDesbordes(page);
            // Las acciones de la cabecera nunca ensanchan la página (Manuales lleva dos en el teléfono).
            expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
            await captura(page, ruta.split("/").at(-1) ?? "pantalla");
        }
        // «Ajustes de la bandeja» no se repite como botón en Colas: está en la lista de Ajustes.
        await expect(pantalla.getByRole("link", { name: "Ajustes de la bandeja" })).toHaveCount(0);
        await page.goto("/administracion/bandeja");
        const formulario = page.getByRole("form", { name: "Ajustes de la bandeja" });
        await expect(formulario.locator('[data-slot="secciones-formulario"]')).toHaveCount(1);
        await esperarSinDesbordes(page);
        await captura(page, "bandeja");
    });

    test("tercer grupo en el marco: Accesos y Actividad en una sola tarjeta, Datos legales y Correo con tarjeta única, Buzones en el marco", async ({ page }) => {
        const [unaEmpresa] = EMPRESAS;
        await abrir(page, "/administracion/accesos", { empresas: unaEmpresa ? [unaEmpresa] : [], legal: {}, correo: {} });
        await simularAccesos(page);
        const pantalla = page.locator('[data-slot="pantalla-ajustes"]');
        const sinDesbordes = async () => {
            await esperarSinDesbordes(page);
            expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
        };
        // Accesos y Actividad: los filtros y la lista en la misma tarjeta, filas sin caja propia; de toda la instalación (sin pastillas).
        for (const [ruta, titulo, lista, fila] of [
            ["/administracion/accesos", "Accesos", "Accesos", "[data-acceso]"],
            ["/administracion/actividad-app", "Actividad de la app", "Técnicos", "[data-tecnico]"],
        ] as const) {
            await page.goto(ruta);
            await expect(pantalla.getByRole("heading", { level: 1, name: titulo, exact: true })).toBeVisible();
            await expect(pantalla.getByRole("button", { name: "Manual de esta pantalla" })).toBeVisible();
            await expect(pantalla.getByTestId("pastilla-empresa")).toHaveCount(0);
            const tarjeta = pantalla.locator('[data-slot="tarjeta-ajustes"]');
            await expect(tarjeta).toHaveCount(1);
            await expect(tarjeta.getByRole("list", { name: lista }).locator(fila).first()).toBeVisible();
            await expect(tarjeta.locator(".surface-card")).toHaveCount(0);
            if (esTelefono(page)) await expect(pantalla.locator('[data-slot="grupo-pantalla-ajustes"]')).toHaveText("Equipo y accesos");
            await sinDesbordes();
            await captura(page, ruta.split("/").at(-1) ?? "pantalla");
        }
        // Datos legales y Correo: un formulario en una sola tarjeta; los bloques de adentro sin caja propia.
        for (const [ruta, nombre] of [
            ["/administracion/datos-legales", "Datos legales"],
            ["/administracion/correo", "Correo de avisos del sistema"],
        ] as const) {
            await page.goto(ruta);
            const secciones = page.getByRole("form", { name: nombre, exact: true }).locator('[data-slot="secciones-formulario"]');
            await expect(secciones).toHaveCount(1);
            await expect(secciones.locator(".surface-card")).toHaveCount(0);
            await sinDesbordes();
            await captura(page, ruta.split("/").at(-1) ?? "pantalla");
        }
        // Buzones: en el marco, con el título del catálogo y la pastilla de su empresa.
        await page.goto("/administracion/buzones");
        await expect(pantalla.getByRole("heading", { level: 1, name: "Buzones que abren tickets" })).toBeVisible();
        await expect(pantalla.getByTestId("pastilla-empresa")).toHaveText("Cable Norte");
        await sinDesbordes();
        await captura(page, "buzones");
    });

    test("cuarto grupo en el marco: el asistente y sus subpantallas con la cabecera del catálogo o la tarjeta única", async ({ page }) => {
        await page.clock.setFixedTime(new Date(AHORA_CONV));
        await abrir(page, "/administracion/asistente/perfiles", { conversaciones: { asistente: { fase3: TRES_B } } });
        const pantalla = page.locator('[data-slot="pantalla-ajustes"]');
        const sinDesbordes = async () => {
            await esperarSinDesbordes(page);
            expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
        };
        // Las listas: solo el marco (título del catálogo con su «?»); sus filas las rehace el frente del asistente.
        for (const [ruta, titulo, lista] of [
            ["/administracion/asistente/perfiles", "Perfiles por horario", "Perfiles"],
            ["/administracion/asistente/categorias", "Categorías de mensajes", "Categorías"],
        ] as const) {
            if (!page.url().endsWith(ruta)) await page.goto(ruta);
            await expect(pantalla.getByRole("heading", { level: 1, name: titulo })).toBeVisible();
            await expect(pantalla.getByRole("button", { name: "Manual de esta pantalla" })).toBeVisible();
            await expect(pantalla.getByRole("list", { name: lista })).toBeVisible();
            if (esTelefono(page)) await expect(pantalla.locator('[data-slot="grupo-pantalla-ajustes"]')).toHaveText("Asistente de IA");
            await sinDesbordes();
            await captura(page, ruta.split("/").at(-1) ?? "pantalla");
        }
        // Los formularios hechos solo de secciones: una sola tarjeta, sin cajas adentro.
        for (const [ruta, nombre] of [
            ["/administracion/asistente/conexion", "Conexión con la IA"],
            ["/administracion/asistente/reconexion", "Reconexión temporal"],
            ["/administracion/asistente/categorias/nueva", "Nueva categoría"],
            ["/administracion/asistente/perfiles/nuevo", "Nuevo perfil"],
        ] as const) {
            await page.goto(ruta);
            const secciones = page.getByRole("form", { name: nombre, exact: true }).locator('[data-slot="secciones-formulario"]');
            await expect(secciones).toHaveCount(1);
            await expect(secciones.locator(".surface-card")).toHaveCount(0);
            await sinDesbordes();
            await captura(page, ruta.split("/").slice(-2).join("-"));
        }
    });
});
