import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, CONSULTA, conSesion, EMPRESAS, simularApi } from "./api-falsa";
import { FONDO_SVG, LOGO_SVG, TEMAS, type OpcionesApariencia } from "./api-apariencia";
import { buscarDesbordes, esperarSinDesbordes } from "./desbordes";
import { botonIsla, guardarIsla, islaDinamica, listaAjustes } from "./ayudas";

/*
 * Administración › Apariencia y su efecto en el panel y en el inicio de sesión
 * (internal/nucleo/apariencia). En los 4 proyectos: escritorio (1280 px) y teléfono (390 px), en
 * claro y en oscuro. La apariencia pública la sirve la API falsa al navegador: el servidor web no
 * llega a la API en estas pruebas (pinta la de fábrica) y el panel la relee al abrir.
 */

const carpeta = process.env.IRIS_CAPTURAS ?? path.join("test-results", "capturas-apariencia");
const captura = (page: Page, nombre: string) => page.screenshot({ path: path.join(carpeta, `${nombre}-${test.info().project.name}.png`), fullPage: true });

const RUTA = "/administracion/apariencia";
const UNA = [EMPRESAS[0] ?? { id: 10, nombre: "Cable Norte" }];
const oscuro = () => test.info().project.name.includes("oscuro");
const telefono = () => test.info().project.name.startsWith("telefono");

/** «#rrggbb» → «rgb(r, g, b)», como lo devuelve getComputedStyle. */
function rgb(hex: string): string {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    return `rgb(${r}, ${g}, ${b})`;
}

const color = (codigo: string) => TEMAS.find((t) => t.codigo === codigo) ?? TEMAS[0] ?? { codigo: "indigo", nombre: "Índigo", claro: "#4f46e5", claroHover: "#4338ca", oscuro: "#818cf8", oscuroHover: "#a5b4fc" };
/** El primario del tema en el modo del proyecto. */
const primario = (codigo: string) => (oscuro() ? color(codigo).oscuro : color(codigo).claro);

async function primarioDeLaPagina(page: Page): Promise<string> {
    return page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--iris-primario").trim().toLowerCase());
}

async function abrir(page: Page, apariencia: OpcionesApariencia = {}, usuario = ADMIN) {
    const api = await simularApi(page, { apariencia, empresas: UNA });
    await conSesion(page.context(), test.info().project.use.baseURL ?? "", usuario.correo);
    await page.goto(RUTA);
    await expect(page.getByRole("heading", { level: 1, name: "Apariencia" })).toBeVisible();
    return api;
}

const formulario = (page: Page) => page.getByRole("form", { name: "Apariencia", exact: true });
const vistaPrevia = (page: Page) => page.getByTestId("vista-previa");

test.describe("Administración › Apariencia", () => {
    test("el tema y la marca se ven en la vista previa antes de guardar; al guardar, cambia el color de todo el panel", async ({ page }) => {
        const api = await abrir(page);
        const f = formulario(page);
        await expect(vistaPrevia(page)).toHaveAttribute("data-tema", "indigo");
        expect(await primarioDeLaPagina(page)).toBe(primario("indigo"));
        // Los 7 temas, cada uno con su nombre.
        await expect(f.getByRole("radiogroup", { name: "Tema" }).getByRole("radio")).toHaveCount(7);

        await f.getByRole("radio", { name: "Rosa" }).click();
        await f.getByRole("textbox", { name: "Nombre de la marca" }).fill("RedSur");
        await f.getByRole("textbox", { name: "Eslogan (opcional)" }).fill("Internet que llega a tu casa");
        // Vista previa en vivo: el botón «Entrar» en rosa, la marca y el eslogan, sin guardar nada.
        await expect(vistaPrevia(page)).toHaveAttribute("data-tema", "rosa");
        await expect(vistaPrevia(page).getByTestId("marca-inicio")).toHaveText("RedSur");
        await expect(vistaPrevia(page).getByTestId("eslogan-inicio")).toHaveText("Internet que llega a tu casa");
        await expect(page.getByTestId("boton-vista-previa")).toHaveCSS("background-color", rgb(primario("rosa")));
        expect(api.apariencia.guardados).toHaveLength(0);
        // El panel sigue en índigo hasta guardar.
        expect(await primarioDeLaPagina(page)).toBe(primario("indigo"));

        // La vista previa se puede ver en el otro modo.
        await page.getByRole("radiogroup", { name: "Modo de la vista previa" }).getByRole("radio", { name: oscuro() ? "Claro" : "Oscuro" }).click();
        await expect(page.getByTestId("boton-vista-previa")).toHaveCSS("background-color", rgb(oscuro() ? color("rosa").claro : color("rosa").oscuro));

        await guardarIsla(page).click();
        await expect(page.getByText("Apariencia guardada")).toBeVisible();
        expect(api.apariencia.guardados[0]?.cuerpo).toEqual({ version: 1, tema: "rosa", modoPredeterminado: "sistema", marca: "RedSur", eslogan: "Internet que llega a tu casa" });
        expect(api.apariencia.guardados[0]?.idempotencia).toBeTruthy();
        // Todo el panel cambió de color, sin recargar.
        await expect.poll(() => primarioDeLaPagina(page)).toBe(primario("rosa"));
        // Guardado: la isla dice «Guardado» y se va (sin cambios no hay nada que descartar).
        await expect(islaDinamica(page)).toHaveCount(0, { timeout: 5000 });
        await expect.poll(() => buscarDesbordes(page)).toEqual([]);
    });

    test("«Descartar» vuelve a lo guardado sin salir", async ({ page }) => {
        await abrir(page, { tema: "violeta", marca: "RedSur" });
        const f = formulario(page);
        await expect(f.getByRole("radio", { name: "Violeta" })).toBeChecked();
        await f.getByRole("radio", { name: "Naranja" }).click();
        await f.getByRole("textbox", { name: "Nombre de la marca" }).fill("Otra");
        await expect(vistaPrevia(page)).toHaveAttribute("data-tema", "naranja");
        await botonIsla(page, "Descartar").click();
        await expect(f.getByRole("radio", { name: "Violeta" })).toBeChecked();
        await expect(f.getByRole("textbox", { name: "Nombre de la marca" })).toHaveValue("RedSur");
        await expect(vistaPrevia(page)).toHaveAttribute("data-tema", "violeta");
        await expect(page).toHaveURL(RUTA);
    });

    test("el logo y el fondo se ven antes de subir, suben al guardar y quitarlos pide confirmación", async ({ page }) => {
        const api = await abrir(page);
        const logo = page.locator('[data-archivo="logo"]');
        const fondo = page.locator('[data-archivo="fondo"]');
        await expect(page.getByTestId("estado-logo")).toHaveText("Sin logo: se ve el de Iris.");
        // Un JPEG no sirve de logo: se avisa sin subir nada.
        await logo.locator('input[type="file"]').setInputFiles({ name: "foto.jpg", mimeType: "image/jpeg", buffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]) });
        await expect(page.getByTestId("error-logo")).toContainText("El logo debe ser PNG o SVG.");

        await logo.locator('input[type="file"]').setInputFiles({ name: "logo.svg", mimeType: "image/svg+xml", buffer: Buffer.from(LOGO_SVG) });
        await fondo.locator('input[type="file"]').setInputFiles({ name: "fondo.svg", mimeType: "image/svg+xml", buffer: Buffer.from(FONDO_SVG) });
        await expect(page.getByTestId("estado-logo")).toContainText("logo.svg");
        await expect(page.getByTestId("estado-logo")).toContainText("sube al guardar");
        await expect(vistaPrevia(page).getByTestId("logo-inicio")).toHaveAttribute("src", /^blob:/);
        await expect(vistaPrevia(page)).toHaveCSS("background-image", /blob:/);
        expect(api.apariencia.subidas).toHaveLength(0);

        await guardarIsla(page).click();
        await expect(page.getByText("Apariencia guardada")).toBeVisible();
        expect(api.apariencia.subidas.map((s) => s.uso)).toEqual(["logo", "fondo"]);
        // Sin cambios en el color ni la marca, no se manda el PUT.
        expect(api.apariencia.guardados).toHaveLength(0);
        await expect(page.getByTestId("estado-logo")).toHaveText(/^SVG · /);
        await expect(vistaPrevia(page).getByTestId("logo-inicio")).toHaveAttribute("src", /^\/api\/v1\/apariencia\/archivos\/logo-login-/);

        // Quitar el logo: confirmación de nivel 1; «Cancelar» no quita nada.
        await logo.getByRole("button", { name: "Quitar" }).click();
        const dialogo = page.getByRole("alertdialog", { name: "¿Quitar el logo del inicio de sesión?" });
        await expect(dialogo).toBeVisible();
        await dialogo.getByRole("button", { name: "Cancelar" }).click();
        expect(api.apariencia.quitados).toHaveLength(0);
        await logo.getByRole("button", { name: "Quitar" }).click();
        await dialogo.getByRole("button", { name: "Quitar logo" }).click();
        await expect(page.getByText("Logo quitado")).toBeVisible();
        expect(api.apariencia.quitados).toEqual(["logo"]);
        await expect(page.getByTestId("estado-logo")).toHaveText("Sin logo: se ve el de Iris.");
        await expect(vistaPrevia(page).getByTestId("logo-inicio")).toHaveCount(0);
    });

    test("«Restablecer de fábrica» confirma y vuelve todo al índigo", async ({ page }) => {
        const api = await abrir(page, { tema: "naranja", marca: "RedSur", eslogan: "Hola", conArchivos: true });
        await expect.poll(() => primarioDeLaPagina(page)).toBe(primario("naranja"));
        await page.getByRole("button", { name: "Restablecer de fábrica" }).click();
        const dialogo = page.getByRole("alertdialog", { name: "¿Restablecer la apariencia de fábrica?" });
        await dialogo.getByRole("button", { name: "Restablecer" }).click();
        await expect(page.getByText("Apariencia de fábrica")).toBeVisible();
        expect(api.apariencia.restablecidos).toBe(1);
        await expect(formulario(page).getByRole("radio", { name: "Índigo" })).toBeChecked();
        await expect(page.getByText("Ya está de fábrica")).toBeVisible();
        await expect(page.getByRole("button", { name: "Restablecer de fábrica" })).toBeDisabled();
        await expect.poll(() => primarioDeLaPagina(page)).toBe(primario("indigo"));
    });

    test("409 con «Recargar»", async ({ page }) => {
        await abrir(page, { conflicto: true });
        await formulario(page).getByRole("radio", { name: "Azul" }).click();
        await guardarIsla(page).click();
        await expect(page.getByTestId("error-apariencia")).toContainText("Alguien más cambió la apariencia");
        await expect(page.getByRole("button", { name: "Recargar" })).toBeVisible();
    });

    test("con solo «ver» no se puede cambiar nada", async ({ page }) => {
        await abrir(page, { tema: "pizarra" }, CONSULTA);
        const f = formulario(page);
        await expect(f.getByRole("radio", { name: "Pizarra" })).toBeChecked();
        await expect(f.getByRole("radio", { name: "Azul" })).toBeDisabled();
        await expect(f.getByRole("textbox", { name: "Nombre de la marca" })).toBeDisabled();
        await expect(page.getByRole("button", { name: "Restablecer de fábrica" })).toHaveCount(0);
        await expect(page.locator('[data-archivo="logo"] input[type="file"]')).toHaveCount(0);
        // Sin poder cambiar nada, nunca hay isla (ni «Guardar»).
        await expect(islaDinamica(page)).toHaveCount(0);
    });

    test("está en la lista de Ajustes", async ({ page }) => {
        await simularApi(page, { apariencia: {}, empresas: UNA });
        await conSesion(page.context(), test.info().project.use.baseURL ?? "", ADMIN.correo);
        await page.goto("/administracion");
        await listaAjustes(page).getByRole("link", { name: /Apariencia/ }).click();
        await expect(page).toHaveURL(RUTA);
    });
});

test.describe("Inicio de sesión con la apariencia", () => {
    test("muestra la marca, el eslogan, el logo y el fondo, con el color del tema", async ({ page }) => {
        await simularApi(page, { apariencia: { tema: "esmeralda", marca: "RedSur", eslogan: "Internet que llega a tu casa", conArchivos: true } });
        await page.goto("/entrar");
        await expect(page.getByTestId("marca-inicio")).toHaveText("RedSur");
        await expect(page.getByTestId("eslogan-inicio")).toHaveText("Internet que llega a tu casa");
        await expect(page.getByTestId("logo-inicio")).toHaveAttribute("src", /^\/api\/v1\/apariencia\/archivos\/logo-login-/);
        await expect(page.getByTestId("fondo-inicio")).toHaveAttribute("data-con-fondo", "true");
        await expect.poll(() => primarioDeLaPagina(page)).toBe(primario("esmeralda"));
        await expect(page.getByRole("button", { name: "Entrar" })).toHaveCSS("background-color", rgb(primario("esmeralda")));
        await esperarSinDesbordes(page);
    });

    test("si la API no responde, queda el índigo de fábrica y la marca Iris", async ({ page }) => {
        await simularApi(page, { apariencia: { tema: "rosa", fallaPublica: true } });
        await page.goto("/entrar");
        await expect(page.getByTestId("marca-inicio")).toHaveText("Iris");
        await expect(page.getByTestId("fondo-inicio")).toHaveAttribute("data-con-fondo", "false");
        expect(await primarioDeLaPagina(page)).toBe(primario("indigo"));
    });
});

/** Capturas para el PM: dos temas, la pantalla Apariencia y el inicio de sesión (los 4 proyectos). */
test.describe("Capturas de la apariencia", () => {
    const PRESETS: { nombre: string; opciones: OpcionesApariencia }[] = [
        { nombre: "esmeralda", opciones: { tema: "esmeralda", marca: "RedSur", eslogan: "Internet que llega a tu casa", conArchivos: true } },
        { nombre: "naranja", opciones: { tema: "naranja", marca: "Cable Norte", eslogan: "Conectados contigo" } },
    ];
    for (const preset of PRESETS) {
        test(`tema ${preset.nombre}: Apariencia e inicio de sesión`, async ({ page }) => {
            await abrir(page, preset.opciones);
            await expect.poll(() => primarioDeLaPagina(page)).toBe(primario(preset.opciones.tema ?? "indigo"));
            await expect(vistaPrevia(page)).toHaveAttribute("data-tema", preset.opciones.tema ?? "indigo");
            await esperarSinDesbordes(page);
            await captura(page, `apariencia-${preset.nombre}`);
            if (telefono()) {
                // En el teléfono la pantalla es larga: también lo de abajo (archivos y pie).
                await page.locator('[data-archivo="fondo"]').scrollIntoViewIfNeeded();
                await captura(page, `apariencia-${preset.nombre}-abajo`);
            }
            await page.context().clearCookies();
            await page.goto("/entrar");
            await expect(page.getByTestId("marca-inicio")).toHaveText(preset.opciones.marca ?? "Iris");
            await expect.poll(() => primarioDeLaPagina(page)).toBe(primario(preset.opciones.tema ?? "indigo"));
            await esperarSinDesbordes(page);
            await captura(page, `inicio-sesion-${preset.nombre}`);
        });
    }
});
