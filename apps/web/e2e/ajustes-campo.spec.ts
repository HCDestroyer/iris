import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { simularAjustesCampo, type OpcionesAjustesCampo } from "./api-ajustes-campo";
import { ADMIN, conSesion, EMPRESAS, simularApi, type OpcionesApi } from "./api-falsa";
import { esTelefono, guardarIsla, listaAjustes } from "./ayudas";
import { esperarSinDesbordes } from "./desbordes";

/*
 * Ajustes › Órdenes y campo › App de campo: los ajustes de la app de campo de la empresa activa
 * (`GET`/`POST /campo/ajustes`): exigir las claves de los equipos al cerrar (contrato 0.16.0 §14), el
 * modo de activación, la bienvenida (solo con «exigir la activación lista») y las órdenes libres.
 * Con `campo.configurar`; aviso tras guardar; 409, error de lectura con «Reintentar». En los 4
 * proyectos (1280 y 390 px, claro y oscuro), sin desbordes.
 */

const carpeta = process.env.IRIS_CAPTURAS ?? path.join("test-results", "capturas-ajustes-campo");
const RUTA = "/administracion/app-campo";
const captura = (page: Page, nombre: string) => page.screenshot({ path: path.join(carpeta, `${nombre}-${test.info().project.name}.png`), fullPage: true });
const [CABLE_NORTE] = EMPRESAS;

async function abrir(page: Page, campo: OpcionesAjustesCampo = {}, opciones: OpcionesApi = {}, ruta = RUTA) {
    await simularApi(page, { empresas: CABLE_NORTE ? [CABLE_NORTE] : [], ajustesCampo: true, ...opciones });
    const api = await simularAjustesCampo(page, campo);
    await conSesion(page.context(), test.info().project.use.baseURL ?? "", ADMIN.correo);
    await page.goto(ruta);
    return api;
}

const formulario = (page: Page) => page.getByRole("form", { name: "App de campo" });
const interruptor = (page: Page, nombre: string) => formulario(page).getByRole("switch", { name: nombre });
const CLAVES = "Exigir las claves de los equipos";
const BIENVENIDA = "Exigir también la bienvenida";
const LIBRES = "Los técnicos toman órdenes libres";

test.describe("Ajustes › App de campo", () => {
    test("de fábrica: encender «Exigir las claves» guarda con aviso y versión 0", async ({ page }) => {
        const api = await abrir(page);
        // FormularioPagina en el marco de Ajustes: título con su «?», pastilla de la empresa y el grupo en las migas.
        await expect(page.getByRole("heading", { level: 1, name: "App de campo" })).toBeVisible();
        await expect(page.getByRole("button", { name: "Manual de esta pantalla" }).filter({ visible: true })).toHaveCount(1);
        await expect(page.getByTestId("pastilla-empresa")).toHaveText("Cable Norte");
        const migas = page.getByRole("navigation", { name: "Ruta de navegación" }).filter({ visible: true });
        await expect(migas.getByRole("link", { name: "Ajustes" })).toBeVisible();
        if (!esTelefono(page)) await expect(migas).toContainText("Órdenes y campo");
        await expect(formulario(page).locator('[data-slot="secciones-formulario"]')).toHaveCount(1);
        await expect(page.getByText("Son los de fábrica")).toBeVisible();
        await expect(interruptor(page, CLAVES)).not.toBeChecked();
        await expect(interruptor(page, LIBRES)).not.toBeChecked();
        await expect(formulario(page).getByRole("radio", { name: /Al cerrar la orden/ })).toBeChecked();
        // La bienvenida solo se ofrece con «Exigir la activación lista».
        await expect(interruptor(page, BIENVENIDA)).toHaveCount(0);
        await esperarSinDesbordes(page);
        await captura(page, "app-campo-fabrica");

        await interruptor(page, CLAVES).click({ force: true });
        await expect(interruptor(page, CLAVES)).toBeChecked();
        await guardarIsla(page).click();
        await expect(page.getByText("Ajustes de campo guardados. Activación: al cerrar la orden; exige las claves al cerrar; sin órdenes libres.").first()).toBeVisible();
        await expect(page.getByText("Son los de fábrica")).toHaveCount(0);
        expect(api.guardados).toHaveLength(1);
        expect(api.guardados[0]?.cuerpo).toEqual({ version: 0, tecnicosTomanLibres: false, activacionModo: "al_cerrar", cierreExigeBienvenida: false, cierreExigeClaves: true });
        expect(api.guardados[0]?.idempotencia).toBeTruthy();
        // Se guarda en la empresa de lo leído (la cabecera va fija con ella).
        expect(api.guardados[0]?.empresa).toBe(String(CABLE_NORTE?.id));
        await expect(page).toHaveURL(/\/administracion\/app-campo$/);
    });

    test("exigir la activación lista muestra la bienvenida; guarda todo con la versión leída", async ({ page }) => {
        const api = await abrir(page, { guardados: { cierreExigeClaves: true, version: 3 } });
        await expect(interruptor(page, CLAVES)).toBeChecked();
        await formulario(page).getByRole("radio", { name: /Exigir la activación lista/ }).click({ force: true });
        await expect(interruptor(page, BIENVENIDA)).toBeVisible();
        await interruptor(page, BIENVENIDA).click({ force: true });
        await interruptor(page, LIBRES).click({ force: true });
        await esperarSinDesbordes(page);
        await captura(page, "app-campo-exigir-lista");
        await guardarIsla(page).click();
        await expect(page.getByText(/exige la bienvenida; exige las claves al cerrar; los técnicos toman órdenes libres\./).first()).toBeVisible();
        expect(api.guardados.map((g) => g.cuerpo)).toEqual([
            { version: 3, tecnicosTomanLibres: true, activacionModo: "exigir_lista", cierreExigeBienvenida: true, cierreExigeClaves: true },
        ]);
        // Otro cambio sin volver a leer: manda la versión que devolvió el guardado.
        await interruptor(page, CLAVES).click({ force: true });
        await guardarIsla(page).click();
        await expect(page.getByText(/las claves se pueden saltar/).first()).toBeVisible();
        expect(api.guardados[1]?.cuerpo).toMatchObject({ version: 4, cierreExigeClaves: false });
    });

    test("al cambiar de empresa se vuelve a leer y se guarda en la nueva, con su versión", async ({ page }) => {
        // Cable Norte elegida (solo si no hay otra elección: la pastilla la cambia).
        await page.addInitScript(() => {
            if (!localStorage.getItem("iris-empresa")) localStorage.setItem("iris-empresa", "10");
        });
        const api = await abrir(page, { otras: { 20: { cierreExigeClaves: true, activacionModo: "pendiente_agente", version: 5 } } }, { empresas: EMPRESAS });
        const empresa = page.getByRole("radiogroup", { name: "Empresa" });
        await expect(empresa.getByRole("radio", { name: "Cable Norte" })).toBeChecked();
        await expect(interruptor(page, CLAVES)).not.toBeChecked();
        await expect(page.getByText("Son los de fábrica")).toBeVisible();
        await esperarSinDesbordes(page);
        await captura(page, "app-campo-dos-empresas");

        await empresa.getByRole("radio", { name: "Fibra Sur" }).click({ force: true });
        await expect(empresa.getByRole("radio", { name: "Fibra Sur" })).toBeChecked();
        // Los de Fibra Sur, leídos de nuevo con su cabecera; nada de Cable Norte queda en pantalla.
        await expect(interruptor(page, CLAVES)).toBeChecked();
        await expect(formulario(page).getByRole("radio", { name: /Dejarla a un agente/ })).toBeChecked();
        await expect(page.getByText("Son los de fábrica")).toHaveCount(0);
        expect(api.lecturas.filter((l) => l.metodo === "GET").map((l) => l.empresa)).toEqual(expect.arrayContaining(["10", "20"]));

        await interruptor(page, LIBRES).click({ force: true });
        await guardarIsla(page).click();
        await expect(page.getByText(/los técnicos toman órdenes libres\./).first()).toBeVisible();
        expect(api.guardados).toHaveLength(1);
        expect(api.guardados[0]?.empresa).toBe("20");
        expect(api.guardados[0]?.cuerpo).toEqual({ version: 5, tecnicosTomanLibres: true, activacionModo: "pendiente_agente", cierreExigeBienvenida: false, cierreExigeClaves: true });
    });

    test("409: alguien más los cambió", async ({ page }) => {
        await abrir(page, { conflicto: true });
        await interruptor(page, LIBRES).click({ force: true });
        await guardarIsla(page).click();
        await expect(page.getByText("Alguien más cambió los ajustes").first()).toBeVisible();
        await esperarSinDesbordes(page);
    });

    test("si no se pudo leer: error con «Reintentar», sin formulario", async ({ page }) => {
        await abrir(page, { fallaLeer: true });
        await expect(formulario(page)).toHaveCount(0);
        await page.getByRole("button", { name: "Reintentar" }).click();
        await expect(interruptor(page, CLAVES)).toBeVisible();
    });

    test("sin campo.configurar: no está en Ajustes y la pantalla dice «Sin permiso»", async ({ page }) => {
        await abrir(page, {}, { sinPermisos: ["campo.configurar"] }, "/administracion");
        await expect(listaAjustes(page).getByRole("link", { name: "Roles y permisos" })).toBeVisible();
        await expect(listaAjustes(page).getByRole("link", { name: "App de campo" })).toHaveCount(0);
        await page.goto(RUTA);
        await expect(formulario(page)).toHaveCount(0);
        await expect(page.getByRole("heading", { name: "No tienes permiso para ver esta sección" })).toBeVisible();
    });
});
