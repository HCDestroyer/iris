import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, DESPACHO, conSesion, simularApi } from "./api-falsa";
import { conSesionTecnico, simularApiCampo } from "./api-campo";
import { irAPaso } from "./ayudas-campo";
import { elegirOpcion } from "./controles";
import { ordenesDelDia } from "./datos-campo";

/*
 * Claves de los equipos del cliente (contrato con Argos 0.16.0 §14). En la app de campo, el técnico
 * las anota sin señal: la clave entra cifrada a la cola, sale a Iris en el lote al volver la señal y
 * nunca vuelve por la red ni queda en el DOM. En el panel, el estado por equipo con «Reintentar» y
 * «Reemplazar equipo» (nivel 2, con motivo), sin mostrar nunca la clave.
 */

const carpeta = process.env.IRIS_CAPTURAS ?? path.join("test-results", "capturas");
const CLAVE = "Clave-Router-E2E-2026";
const USUARIO = "admin-cliente-e2e";

/** OT-000102 (visita) en sitio, con el paso de las claves disponible (Argos en 0.16.0). */
function visitaConClaves(disponible = true) {
    return ordenesDelDia().map((o) =>
        o.id === 102 ? { ...o, estado: "en_sitio" as const, enSitioEn: new Date().toISOString(), clavesEquipo: { disponible, exigidas: false, equipos: [] } } : o,
    );
}

/** Ni el DOM ni el texto visible tienen la clave o el usuario. */
async function sinSecretoEnPantalla(page: Page) {
    const html = await page.content();
    expect(html).not.toContain(CLAVE);
    expect(html).not.toContain(USUARIO);
    const valores = await page.locator("input").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
    expect(valores).not.toContain(CLAVE);
}

test.describe("app de campo", () => {
    test.beforeEach(async ({ context, baseURL }, info) => {
        test.skip(!info.project.name.startsWith("telefono"), "La app de campo es para el teléfono (390 px).");
        await conSesionTecnico(context, baseURL ?? "");
    });

    test("sin conexión: anota la clave, sincroniza y la clave no vuelve por la red ni queda en el DOM", async ({ page, context }, info) => {
        const api = await simularApiCampo(page, { ordenes: visitaConClaves() });
        const respuestas: Promise<string>[] = [];
        page.on("response", (r) => {
            if (r.url().includes("/api/")) {
                respuestas.push(r.text().catch(() => ""));
            }
        });
        await page.goto("/campo?orden=102&paso=checklist");
        const checklist = page.getByRole("radiogroup", { name: "Señal restablecida" });
        await expect(checklist).toBeVisible();
        // Sin señal desde antes de la primera acción: cada `registrar` despierta la cola y manda un lote
        // en el acto; si se corta la señal después de tocar, ese lote puede llegar a la API (carrera).
        api.sinRed = true;
        await context.setOffline(true);
        await checklist.getByRole("radio", { name: "Sí" }).click();
        await irAPaso(page, "Claves de los equipos");
        await expect(page.getByText("OT-000102 · Paso 5 de 6")).toBeVisible();
        const paso = page.getByTestId("claves-equipos");
        await elegirOpcion(paso.getByLabel("Equipo", { exact: true }), "router_cliente");
        await paso.getByLabel("Número de serie").fill("hwtc1234");
        await paso.getByLabel("Usuario (opcional)").fill(USUARIO);
        const campoClave = paso.getByLabel("Clave", { exact: true });
        await campoClave.fill(CLAVE);
        // Oculta mientras se escribe (el ojo la muestra solo a pedido).
        await expect(campoClave).toHaveAttribute("data-oculto", "true");
        await paso.getByRole("button", { name: "Guardar clave" }).click();

        const fila = paso.locator('[data-clave="router_cliente"]');
        await expect(fila).toContainText("Router del cliente");
        await expect(fila).toContainText("HWTC1234");
        await expect(fila).toContainText("Con usuario");
        await expect(fila).toContainText("Se envía al cerrar");
        await expect(campoClave).toHaveValue("");
        await sinSecretoEnPantalla(page);
        await page.screenshot({ path: path.join(carpeta, `claves-equipos-campo-${info.project.name}.png`), fullPage: true });
        // Sin señal no salió ninguna operación del trabajo.
        expect(api.lotes.flatMap((l) => l.operaciones ?? [])).toHaveLength(0);

        // Firma y cierre sin señal; luego vuelve la señal y se manda todo.
        await page.getByRole("navigation", { name: "Pasos", exact: true }).getByRole("button", { name: "Ir a firma y cierre" }).click();
        await expect(page.getByRole("heading", { level: 1, name: "Firma del cliente y cierre" })).toBeVisible();
        await page.getByRole("button", { name: "Cerrar orden" }).click();
        // El cierre se encola después de esperar la ubicación (si hay permiso): la señal vuelve solo con
        // `orden.cerrar` ya en la cola, como en la calle.
        await expect(page.getByText("Orden cerrada", { exact: true }).first()).toBeVisible();
        api.sinRed = false;
        await context.setOffline(false);
        await expect.poll(() => api.clavesRecibidas.length, { timeout: 20_000 }).toBe(1);
        await expect.poll(() => api.ordenes.get(102)?.estado, { timeout: 20_000 }).toBe("cerrada");
        expect(api.clavesRecibidas[0]?.clave).toBe(CLAVE);
        const ops = api.lotes.flatMap((l) => l.operaciones ?? []);
        const anotar = ops.find((o) => o.tipo === "equipo.anotar_clave");
        expect(anotar?.datos).toMatchObject({ rol: "router_cliente", serie: "HWTC1234", usuario: USUARIO, clave: CLAVE });
        // La clave va antes del cierre en la cola (los dos ya llegaron: ninguno da -1).
        const iClave = ops.findIndex((o) => o.tipo === "equipo.anotar_clave");
        const iCierre = ops.findIndex((o) => o.tipo === "orden.cerrar");
        expect(iClave).toBeGreaterThanOrEqual(0);
        expect(iCierre).toBeGreaterThan(iClave);

        // Nada de lo que respondió la API la trae, y la pantalla tampoco.
        const cuerpos = await Promise.all(respuestas);
        expect(cuerpos.some((c) => c.includes(CLAVE) || c.includes(USUARIO))).toBe(false);
        await sinSecretoEnPantalla(page);
    });

    test("saltar el paso con motivo; sin Argos 0.16.0 el paso no aparece y dice «Anota las claves en Argos»", async ({ page }) => {
        const api = await simularApiCampo(page, { ordenes: visitaConClaves() });
        await page.goto("/campo?orden=102&paso=claves");
        await page.getByRole("button", { name: "Saltar este paso" }).click();
        const hoja = page.getByRole("dialog", { name: "Saltar las claves de los equipos" });
        await elegirOpcion(hoja.getByLabel("Motivo"), "equipo_sin_clave");
        await hoja.getByRole("button", { name: "Saltar el paso" }).click();
        await expect(page.getByText("Paso saltado")).toBeVisible();
        await expect.poll(() => api.lotes.flatMap((l) => l.operaciones ?? []).some((o) => o.tipo === "orden.omitir_claves"), { timeout: 15_000 }).toBe(true);

        await simularApiCampo(page, { ordenes: visitaConClaves(false) });
        await page.goto("/campo?orden=102&paso=checklist");
        await expect(page.getByText("OT-000102 · Paso 2 de 5")).toBeVisible();
        await expect(page.getByRole("navigation", { name: "Pasos de la orden" }).getByRole("link", { name: /Claves de los equipos/ })).toHaveCount(0);
    });
});

test.describe("panel", () => {
    test("estado por equipo sin la clave: «Reintentar» y «Reemplazar equipo» (nivel 2 con motivo)", async ({ page, context, baseURL }, info) => {
        const api = await simularApi(page);
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/ordenes/1?pestana=argos");
        const tarjeta = page.getByTestId("claves-equipo");
        await expect(tarjeta.locator('[data-clave="router_cliente"]')).toContainText("Clave registrada en Argos");
        await expect(tarjeta.locator('[data-clave="router_cliente"]')).toContainText("Con usuario");
        const antena = tarjeta.locator('[data-clave="antena_cliente"]');
        await expect(antena).toContainText("Error");
        await expect(antena.getByRole("button", { name: "Reintentar" })).toBeVisible();
        const onu = tarjeta.locator('[data-clave="onu"]');
        await expect(onu).toContainText("equipo_cliente_distinto");
        await expect(onu).toContainText("ZTEG-VIEJA-11");
        await page.screenshot({ path: path.join(carpeta, `claves-equipos-panel-${info.project.name}.png`), fullPage: true });

        await onu.getByRole("button", { name: "Reemplazar equipo" }).click();
        const modal = page.getByRole("alertdialog", { name: "¿Reemplazar el equipo en Argos?" });
        await expect(modal).toContainText("ZTEG-VIEJA-11");
        await expect(modal).toContainText("ZTEG-NUEVA-77");
        await expect(modal.getByRole("button", { name: "Reemplazar equipo" })).toBeDisabled();
        await modal.getByLabel("Motivo").fill("El técnico cambió la ONU del cliente");
        await modal.getByRole("button", { name: "Reemplazar equipo" }).click();
        await expect(modal).toHaveCount(0);
        await expect(onu).toContainText("Pendiente");
        await expect(onu).toContainText("Reemplaza en Argos a ZTEG-VIEJA-11");
        const r = api.ordenes.reemplazos.at(-1);
        expect(r?.cuerpo).toEqual({ version: 2, motivo: "El técnico cambió la ONU del cliente" });
        expect(r?.idempotencia).toBeTruthy();
        expect(await page.content()).not.toMatch(/clave":\s*"/);
    });

    test("sin permisos no hay «Reintentar» ni «Reemplazar»; sin Argos 0.16.0, «Anota las claves en Argos»", async ({ page, context, baseURL }) => {
        const api = await simularApi(page);
        await conSesion(context, baseURL ?? "", DESPACHO.correo);
        await page.goto("/ordenes/1?pestana=argos");
        const tarjeta = page.getByTestId("claves-equipo");
        await expect(tarjeta.locator('[data-clave="onu"]')).toContainText("Error");
        await expect(tarjeta.getByRole("button", { name: /Reintentar|Reemplazar equipo/ })).toHaveCount(0);

        api.ordenes.claves.delete(1);
        await page.reload();
        await expect(page.getByTestId("claves-equipo")).toContainText("Anota las claves en Argos");
    });
});
