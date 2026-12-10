import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, conSesion, simularApi } from "./api-falsa";
import type { OpcionesAsistente } from "./api-asistente";
import type { OpcionesFase3 } from "./api-asistente3";
import { AHORA_CONV } from "./datos-conversaciones";
import { esperarSinDesbordes } from "./desbordes";
import { guardarIsla } from "./ayudas";

/*
 * El asistente vende (.claude/integration/asistente-ventas.md, contratos/conversaciones.md §17.13):
 * el interruptor «Vender» (apagado de fábrica) con «Cómo vende» en llano, sus topes en Límites
 * (espejo del servidor y su 422 junto al campo) y un servidor anterior sin el bloque `ventas`. En los
 * 4 proyectos (escritorio y teléfono) y sin desbordes.
 */

const carpeta = process.env.IRIS_CAPTURAS ?? path.join("test-results", "capturas-asistente-ventas");
const BASE = "/administracion/asistente";
const TRES_B: OpcionesFase3 = { autonomoDisponible: true, ajustes: { modoAutonomo: "sin_nadie" } };

async function abrir(page: Page, ruta: string, fase3: OpcionesFase3 = TRES_B, asistente: OpcionesAsistente = {}) {
    await page.clock.setFixedTime(new Date(AHORA_CONV));
    const api = await simularApi(page, { conversaciones: { asistente: { ...asistente, fase3 } } });
    await conSesion(page.context(), test.info().project.use.baseURL ?? "", ADMIN.correo);
    await page.goto(ruta);
    return api;
}

type Api = Awaited<ReturnType<typeof abrir>>;
const guardado = (api: Api, n = 0) => api.conversaciones.asistente.guardados[n] as Record<string, unknown>;
const captura = (page: Page, nombre: string) => page.screenshot({ path: path.join(carpeta, `${nombre}-${test.info().project.name}.png`), fullPage: true });
const principal = (page: Page) => page.getByRole("form", { name: "Asistente", exact: true });
const limites = (page: Page) => page.getByRole("form", { name: "Límites del asistente" });

test.describe("Asistente › vende", () => {
    test("«Vender» viene apagado; encendido explica cómo vende y se guarda en el perfil general sin mandar `ventas`", async ({ page }) => {
        const api = await abrir(page, BASE);
        const fila = principal(page).locator('[data-accion="vender"]');
        const interruptor = fila.getByRole("switch", { name: /Vender/ });
        await expect(interruptor).not.toBeChecked();
        await expect(fila).toContainText("ventas cotiza y cierra");
        await expect(fila.locator('[data-slot="como-vende"]')).toHaveCount(0);
        await interruptor.click();
        const bloque = fila.locator('[data-slot="como-vende"]');
        await expect(bloque).toContainText("No cotiza ni promete plazos: ventas cierra.");
        await expect(bloque).toContainText("Registra hasta 30 interesados al día y revisa la cobertura hasta 3 veces por conversación.");
        await expect(bloque).toContainText("«Responde solo»");
        await esperarSinDesbordes(page);
        await captura(page, "vender-principal");
        await guardarIsla(page).click();
        await expect(page.getByText("Asistente guardado y encendido")).toBeVisible();
        const cuerpo = guardado(api);
        expect(cuerpo).not.toHaveProperty("ventas");
        expect(cuerpo).toMatchObject({ perfiles: [{ codigo: "defecto", acciones: { vender: true, agendar_visita: true, pasar_a_persona: true } }, { codigo: "noche" }] });
    });

    test("«Cambiar los topes» lleva a Límites: se guardan completos y el 422 del servidor sale junto al campo", async ({ page }) => {
        const general = { codigo: "defecto", nombre: "General", acciones: { responder_dudas: true, avisar_fallas: true, dar_saldo: false, crear_ticket: true, agendar_visita: false, vender: true, recibir_boleta: false, promesa_pago: false, reconexion_temporal: false, pasar_a_persona: true }, limites: { prioridadMaxima: "alta" as const, diasAdelanteMax: 7 } };
        const api = await abrir(page, BASE, { ...TRES_B, ajustes: { modoAutonomo: "sin_nadie", perfiles: [general], ventas: { prospectosPorDiaEmpresa: 12, coberturasPorDia: 2 } } }, { topeProspectosEmpresa: 100 });
        const bloque = principal(page).locator('[data-slot="como-vende"]');
        await expect(bloque).toContainText("Registra hasta 12 interesados al día y revisa la cobertura hasta 2 veces por conversación.");
        await bloque.getByRole("link", { name: "Cambiar los topes" }).click();
        await expect(page).toHaveURL(/\/asistente\/limites$/);
        const f = limites(page);
        const interesados = f.getByRole("textbox", { name: /Interesados que registra al día/ });
        const coberturas = f.getByRole("textbox", { name: /revisa la cobertura en una conversación/ });
        await expect(interesados).toHaveValue("12");
        await expect(coberturas).toHaveValue("2");
        // El espejo del servidor: fuera de rango no se manda.
        await coberturas.fill("11");
        await guardarIsla(page).click();
        await expect(f.getByText("Entre 1 y 10", { exact: true })).toBeVisible();
        expect(api.conversaciones.asistente.guardados).toHaveLength(0);
        // El tope del servidor (más bajo que el del esquema) sale junto al campo.
        await coberturas.fill("4");
        await interesados.fill("300");
        await guardarIsla(page).click();
        await expect(f.getByText("Entre 1 y 100")).toBeVisible();
        await expect(page).toHaveURL(/\/asistente\/limites$/);
        await esperarSinDesbordes(page);
        await captura(page, "vender-limites");
        await interesados.fill("80");
        await guardarIsla(page).click();
        await expect(page.getByText("Límites del asistente guardados")).toBeVisible();
        expect(guardado(api, 1).ventas).toEqual({ prospectosPorDiaEmpresa: 80, coberturasPorDia: 4 });
        // «No vender» se apaga por cola como las demás.
        await expect(page).toHaveURL(/\/asistente$/);
    });

    test("un servidor sin el bloque `ventas` no muestra los topes ni los manda", async ({ page }) => {
        const api = await abrir(page, `${BASE}/limites`, { ...TRES_B, sinVentas: true });
        const f = limites(page);
        await expect(f.getByRole("textbox", { name: /Interesados que registra al día/ })).toHaveCount(0);
        await expect(f.locator('[data-cola="4"]').getByRole("checkbox", { name: "No vender" })).toBeVisible();
        await f.locator('[data-cola="4"]').getByRole("checkbox", { name: "No vender" }).click();
        await guardarIsla(page).click();
        await expect(page.getByText("Límites del asistente guardados")).toBeVisible();
        const cuerpo = guardado(api);
        expect(cuerpo).not.toHaveProperty("ventas");
        expect(cuerpo).toMatchObject({ porCola: [{ colaId: 4, accionesApagadas: ["promesa_pago", "vender"] }] });
    });
});
