import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, conSesion, simularApi } from "./api-falsa";
import { conSesionTecnico, simularApiCampo } from "./api-campo";
import { ordenesDelDia } from "./datos-campo";
import { tvDePrueba } from "./datos-ordenes";

/*
 * TV en la orden de instalación (contrato con Argos 0.17.0 §12.2, B38). En la app de campo, el paso
 * «TV del cliente» con usuario y contraseña opcionales (la contraseña entra cifrada a la cola y nunca
 * queda en el DOM) y el bloque «Servicio del cliente» con «Reintentar TV». En el panel, la tarjeta
 * «Internet y TV» con la causa y su código, y «Reintentar TV» con su Idempotency-Key.
 */

const carpeta = process.env.IRIS_CAPTURAS ?? path.join("test-results", "capturas");
const CONTRASENA = "Tv-Morales-E2E-2026";

/** OT-000101 (instalación) en sitio con la TV disponible (y, si se pide, ya fallida, con cambios). */
function instalacionConTV(fallida = false, cambios: Partial<ReturnType<typeof tvDePrueba>> = {}) {
    const ahora = Date.now();
    return ordenesDelDia().map((o) => {
        if (o.id !== 101) return o;
        const tv = fallida
            ? { ...tvDePrueba(ahora), ...cambios }
            : { ...tvDePrueba(ahora), usuario: null, conContrasena: false, anotadoEn: null, mensaje: "no_aplica" as const, estado: "ninguna" as const, internet: "ninguna" as const, actual: undefined, intentos: [], puedeAnotar: true, puedeReintentar: false };
        if (!fallida) delete (tv as { actual?: unknown }).actual;
        return { ...o, estado: "en_sitio" as const, enSitioEn: new Date().toISOString(), tv };
    });
}

async function sinContrasenaEnPantalla(page: Page) {
    expect(await page.content()).not.toContain(CONTRASENA);
    const valores = await page.locator("input").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
    expect(valores).not.toContain(CONTRASENA);
}

async function sinDesborde(page: Page) {
    const ancho = page.viewportSize()?.width ?? 0;
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(ancho);
}

test.describe("app de campo", () => {
    test.beforeEach(async ({ context, baseURL }, info) => {
        test.skip(!info.project.name.startsWith("telefono"), "La app de campo es para el teléfono (390 px).");
        await conSesionTecnico(context, baseURL ?? "");
    });

    test("paso «TV del cliente»: usuario y contraseña opcionales, la contraseña va cifrada y no queda en el DOM", async ({ page }, info) => {
        const api = await simularApiCampo(page, { ordenes: instalacionConTV() });
        await page.goto("/campo?orden=101&paso=tv");
        await expect(page.getByRole("heading", { level: 1, name: "TV del cliente" })).toBeVisible();
        const paso = page.getByTestId("tv-paso");
        await expect(page.getByTestId("tv-entrega")).toContainText("por mensaje");
        await page.screenshot({ path: path.join(carpeta, `tv-campo-paso-${info.project.name}.png`), fullPage: true });
        await paso.getByLabel("Usuario de TV (opcional)").fill("A.Morales");
        await paso.getByRole("button", { name: "Guardar TV" }).click();
        await expect(paso.getByText("De 4 a 32: minúsculas, números, punto, guion y guion bajo").first()).toBeVisible();
        await paso.getByLabel("Usuario de TV (opcional)").fill("amorales");
        const campo = paso.getByLabel("Contraseña de TV (opcional)", { exact: true });
        await campo.fill(CONTRASENA);
        await expect(campo).toHaveAttribute("data-oculto", "true");
        await paso.getByRole("button", { name: "Guardar TV" }).click();
        await expect(paso).toContainText("Guardada (no se muestra)");
        await expect(page.getByTestId("tv-entrega")).toContainText("WhatsApp");
        await expect.poll(() => api.tvRecibida.length, { timeout: 15_000 }).toBe(1);
        expect(api.tvRecibida[0]).toMatchObject({ tipo: "orden.anotar_tv", usuario: "amorales", contrasena: CONTRASENA });
        await sinContrasenaEnPantalla(page);
        await sinDesborde(page);
    });

    test("la TV falló: Internet activo, «Reintentar TV» con otro usuario y «Puedes cerrar la orden»", async ({ page }, info) => {
        const api = await simularApiCampo(page, { ordenes: instalacionConTV(true) });
        await page.goto("/campo?orden=101");
        const bloque = page.getByTestId("tv-servicio");
        await expect(bloque).toContainText("Activo");
        await expect(bloque).toContainText("La TV no se activó");
        await expect(bloque).toContainText("rechazó el alta");
        await expect(bloque).not.toContainText("Nodo");
        await expect(page.getByTestId("tv-puedes-cerrar")).toBeVisible();
        await bloque.scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(carpeta, `tv-campo-fallida-${info.project.name}.png`), fullPage: true });
        await bloque.getByLabel("Otro usuario de TV").fill("amorales2");
        await bloque.getByRole("button", { name: "Reintentar TV" }).click();
        await expect(bloque).toContainText("Por enviar");
        await expect.poll(() => api.tvRecibida.length, { timeout: 15_000 }).toBe(1);
        expect(api.tvRecibida[0]).toMatchObject({ tipo: "orden.reintentar_tv", usuario: "amorales2" });
        await sinDesborde(page);
    });
});

test.describe("app de campo: lo que no se usó y el mensaje", () => {
    test.beforeEach(async ({ context, baseURL }, info) => {
        test.skip(!info.project.name.startsWith("telefono"), "La app de campo es para el teléfono (390 px).");
        await conSesionTecnico(context, baseURL ?? "");
    });

    test("credenciales reemplazadas: «Tus credenciales no se usaron», sin nombres de sistemas ni el código", async ({ page }, info) => {
        await simularApiCampo(page, { ordenes: instalacionConTV(true, { credencialesDescartadas: true, descarteCodigo: null }) });
        await page.goto("/campo?orden=101");
        const aviso = page.getByTestId("tv-descartadas").first();
        await expect(aviso).toContainText("Tus credenciales no se usaron");
        await expect(aviso).toContainText("no le des al cliente las que escribiste");
        await expect(page.getByTestId("tv-servicio")).not.toContainText(/Nodo|Argos|iptv_usuario_ocupado/);
        await aviso.scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(carpeta, `tv-campo-descartadas-${info.project.name}.png`), fullPage: true });
        await sinDesborde(page);
    });

    test("el mensaje no salió: se ve en el bloque y la firma pide entregarlas en persona", async ({ page }, info) => {
        await simularApiCampo(page, { ordenes: instalacionConTV(true, { estado: "lista", mensaje: "fallido", puedeReintentar: false }) });
        await page.goto("/campo?orden=101");
        await expect(page.getByTestId("tv-mensaje-fallido")).toContainText("entrégaselos en persona");
        await page.goto("/campo?orden=101&paso=cierre");
        await expect(page.getByTestId("tv-al-cerrar")).toContainText("No se le pudo mandar el mensaje");
        await page.screenshot({ path: path.join(carpeta, `tv-campo-mensaje-${info.project.name}.png`), fullPage: true });
        await sinDesborde(page);
    });
});

test.describe("panel", () => {
    test("credenciales del técnico que no se usaron: el aviso con el código y sin el usuario como pedido", async ({ page, context, baseURL }, info) => {
        const api = await simularApi(page);
        const base = tvDePrueba(Date.now());
        const actual = base.actual ? { ...base.actual, usuario: null } : undefined;
        api.ordenes.tv.set(1, { ...base, credencialesDescartadas: true, descarteCodigo: "iptv_usuario_ocupado", ...(actual ? { actual, intentos: [actual] } : {}) });
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/ordenes/1?pestana=argos");
        const aviso = page.getByTestId("tv-orden").getByTestId("tv-descartadas");
        await expect(aviso).toContainText("no se usaron");
        await expect(aviso).toContainText("iptv_usuario_ocupado");
        await expect(page.getByTestId("tv-orden")).not.toContainText("Usuario pedido");
        await aviso.scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(carpeta, `tv-panel-descartadas-${info.project.name}.png`), fullPage: true });
        await sinDesborde(page);
    });

    test("tarjeta «Internet y TV»: la causa con su código y «Reintentar TV» con Idempotency-Key", async ({ page, context, baseURL }, info) => {
        const api = await simularApi(page);
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/ordenes/1?pestana=argos");
        const tarjeta = page.getByTestId("tv-orden");
        await expect(tarjeta).toContainText("Activo");
        await expect(tarjeta).toContainText("La TV no se activó");
        await expect(tarjeta.getByTestId("tv-error")).toContainText("nodo_rechazo · iptv_usuario_ocupado");
        await expect(tarjeta).toContainText("amorales");
        await expect(tarjeta).not.toContainText("Tv-");
        await tarjeta.scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(carpeta, `tv-panel-${info.project.name}.png`), fullPage: true });
        await tarjeta.getByRole("button", { name: "Reintentar TV" }).click();
        const dialogo = page.getByRole("dialog", { name: "Reintentar TV" });
        await dialogo.getByLabel("Usuario de TV", { exact: true }).fill("amorales2");
        await dialogo.getByLabel("Contraseña de TV (opcional)", { exact: true }).fill(CONTRASENA);
        await page.screenshot({ path: path.join(carpeta, `tv-panel-reintentar-${info.project.name}.png`), fullPage: true });
        await dialogo.getByRole("button", { name: "Reintentar TV" }).click();
        await expect(dialogo).toHaveCount(0);
        await expect(tarjeta).toContainText("Activando la TV");
        expect(api.ordenes.reintentosTV).toHaveLength(1);
        expect(api.ordenes.reintentosTV[0]?.cuerpo).toEqual({ usuario: "amorales2", contrasena: CONTRASENA });
        expect(api.ordenes.reintentosTV[0]?.idempotencia).toBeTruthy();
        await sinContrasenaEnPantalla(page);
        await sinDesborde(page);
    });
});
