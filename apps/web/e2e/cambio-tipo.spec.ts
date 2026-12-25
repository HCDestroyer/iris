import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, conSesion, simularApi } from "./api-falsa";
import { conSesionTecnico, simularApiCampo } from "./api-campo";
import { descripcionCambio } from "./api-ordenes";
import { elegirOpcion, esperarOpcion } from "./controles";
import { ordenesDelDia } from "./datos-campo";

/*
 * Cambio de tipo de servicio (contrato con Argos 0.15.1 §13.4, B36). En el panel, la página propia del
 * pedido (plan destino con su precio, motivo y router opcional) abre la orden cambio_tipo, y la ficha
 * de la orden muestra el cambio y deja elegir el router. Sin ordenes.crear_cambio_tipo no hay enlace ni
 * página. En la app de campo, el técnico elige el router sin señal (o va el actual del servicio), el
 * cierre lo pide mientras falte y el precio no aparece en ninguna parte (el servidor no lo manda).
 */

const carpeta = process.env.IRIS_CAPTURAS ?? path.join("test-results", "capturas");

async function sinDesborde(page: Page) {
    const ancho = page.viewportSize()?.width ?? 0;
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(ancho);
}

test.describe("panel", () => {
    test("pedir el cambio: plan con su precio, motivo sugerido y router; la orden muestra el cambio", async ({ page, context, baseURL }, info) => {
        const api = await simularApi(page);
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/ordenes/cambio-tipo?cliente=990&servicio=501");
        await expect(page.getByRole("heading", { level: 1, name: "Cambiar tipo de servicio" })).toBeVisible();
        await expect(page.getByText("TV Básica")).toBeVisible();
        await expect(page.getByText("sin prorrateo")).toBeVisible();
        const plan = page.getByRole("radio", { name: "TV + Internet 50" });
        await expect(page.getByTestId("cambio-tipo-plan").first()).toContainText("Q275.00 al mes");
        await page.screenshot({ path: path.join(carpeta, `cambio-tipo-pedir-${info.project.name}.png`), fullPage: true });
        await plan.check({ force: true });
        await expect(page.getByLabel("Motivo")).toBeVisible();
        await elegirOpcion(page.getByLabel("Router (opcional)"), "77");
        await esperarOpcion(page.getByLabel("Router (opcional)"), "77");
        await sinDesborde(page);
        await page.getByRole("button", { name: "Crear orden de cambio" }).click();
        await expect(page).toHaveURL(/\/ordenes\/\d+$/);
        expect(api.ordenes.pedidosCambio).toHaveLength(1);
        expect(api.ordenes.pedidosCambio[0]?.cuerpo).toEqual({ clienteId: 990, servicioId: 501, planId: 31, routerId: 77 });
        expect(api.ordenes.pedidosCambio[0]?.idempotencia).toBeTruthy();
        const tarjeta = page.getByTestId("cambio-tipo");
        await expect(tarjeta).toContainText("Cable (TV)");
        await expect(tarjeta).toContainText("Internet y cable");
        await expect(tarjeta).toContainText("Q275.00 al mes");
        await esperarOpcion(tarjeta.getByLabel("Router"), "77");
        await expect(tarjeta.getByTestId("cambio-tipo-envio")).toContainText("Sin enviar");
        await tarjeta.scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(carpeta, `cambio-tipo-orden-${info.project.name}.png`), fullPage: true });
        // Otro router desde la ficha (con la versión de la orden).
        await elegirOpcion(tarjeta.getByLabel("Router"), "79");
        await tarjeta.getByRole("button", { name: "Guardar router" }).click();
        await expect(tarjeta.getByRole("button", { name: "Guardar router" })).toBeDisabled();
        await esperarOpcion(tarjeta.getByLabel("Router"), "79");
        expect(api.ordenes.routersCambio).toHaveLength(1);
        expect(api.ordenes.routersCambio[0]?.cuerpo).toMatchObject({ routerId: 79, version: 1 });
        await sinDesborde(page);
    });

    test("con Argos en una versión anterior no se ofrece: lo dice y no hay formulario", async ({ page, context, baseURL }, info) => {
        await simularApi(page);
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/ordenes/cambio-tipo?cliente=990&servicio=999");
        await expect(page.getByTestId("cambio-tipo-no-disponible")).toContainText("Argos todavía no acepta el cambio desde Iris");
        await expect(page.getByRole("button", { name: "Crear orden de cambio" })).toHaveCount(0);
        await page.screenshot({ path: path.join(carpeta, `cambio-tipo-anterior-${info.project.name}.png`), fullPage: true });
        await sinDesborde(page);
    });
});

/** OT-000101 como cambio de tipo en sitio que agrega internet, sin router todavía (o con el actual). */
function cambioEnSitio(routerActual: { id: number; nombre: string } | null = null) {
    return ordenesDelDia().map((o) => {
        if (o.id !== 101) return o;
        return {
            ...o,
            // La descripción tal como la arma el servidor (sin precio).
            descripcion: descripcionCambio(["cable"], ["internet", "cable"], "TV + Internet 50", true),
            tipo: "cambio_tipo" as const,
            estado: "en_sitio" as const,
            enSitioEn: new Date().toISOString(),
            requiereFirma: false,
            checklist: [],
            formularios: [],
            equipos: [],
            cambioTipo: {
                servicioId: 501,
                tipoActual: "cable" as const,
                componentesActuales: ["cable"],
                planActualNombre: "TV Básica",
                planId: 31,
                planNombre: "TV + Internet 50",
                // El paquete de campo nunca trae el precio.
                precio: null,
                moneda: null,
                tipoDestino: "mixto" as const,
                componentesDestino: ["internet", "cable"],
                motivo: "agregar_internet" as const,
                motivoTexto: null,
                requiereRouter: true,
                routerId: null,
                routerNombre: "",
                routerActualId: routerActual?.id ?? null,
                routerActualNombre: routerActual?.nombre ?? "",
                routers: [
                    { id: 77, nombre: "Router Centro", deZona: true },
                    { id: 79, nombre: "Router Norte", deZona: false },
                ],
                envio: { estado: "sin_enviar" as const, operacion: null, pendienteId: null, codigo: null, detalle: null },
                version: 1,
            },
        };
    });
}

test.describe("app de campo", () => {
    test.beforeEach(async ({ context, baseURL }, info) => {
        test.skip(!info.project.name.startsWith("telefono"), "La app de campo es para el teléfono (390 px).");
        await conSesionTecnico(context, baseURL ?? "");
    });

    test("el técnico elige el router (sin precios) y el cierre lo pide mientras falte", async ({ page }, info) => {
        const api = await simularApiCampo(page, { ordenes: cambioEnSitio() });
        await page.goto("/campo?orden=101&paso=cierre");
        await expect(page.getByText("Elige el router del cambio de tipo (agrega internet o IPTV).").first()).toBeVisible();
        await page.goto("/campo?orden=101");
        const bloque = page.getByTestId("campo-cambio-tipo");
        await expect(bloque).toContainText("Cable (TV)");
        await expect(bloque).toContainText("Internet y cable");
        await expect(bloque).toContainText("Falta elegirlo");
        await expect(page.getByText(descripcionCambio(["cable"], ["internet", "cable"], "TV + Internet 50", true))).toBeVisible();
        // Ni el precio ni la moneda en toda la página.
        await expect(page.locator("body")).not.toContainText("275");
        await expect(page.locator("body")).not.toContainText("GTQ");
        await bloque.scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(carpeta, `cambio-tipo-campo-${info.project.name}.png`), fullPage: true });
        await bloque.getByRole("radio", { name: "Router Centro" }).check({ force: true });
        await bloque.getByRole("button", { name: "Guardar router" }).click();
        await expect(bloque.getByTestId("campo-cambio-router")).toContainText("Router Centro");
        await expect
            .poll(() => api.lotes.flatMap((l) => l.operaciones ?? []).filter((op) => op.tipo === "orden.fijar_router_cambio").length, { timeout: 15_000 })
            .toBe(1);
        const op = api.lotes.flatMap((l) => l.operaciones ?? []).find((x) => x.tipo === "orden.fijar_router_cambio");
        expect(op?.datos).toEqual({ routerId: 77 });
        await sinDesborde(page);
    });

    test("con el router actual del servicio no falta elegirlo y el cierre no lo pide", async ({ page }) => {
        await simularApiCampo(page, { ordenes: cambioEnSitio({ id: 78, nombre: "Router Sur" }) });
        await page.goto("/campo?orden=101");
        const bloque = page.getByTestId("campo-cambio-tipo");
        await expect(bloque.getByTestId("campo-cambio-router")).toContainText("Router Sur (el actual)");
        await expect(page.locator("body")).not.toContainText("275");
        await page.goto("/campo?orden=101&paso=cierre");
        await expect(page.getByText("Elige el router del cambio de tipo (agrega internet o IPTV).")).toHaveCount(0);
        await sinDesborde(page);
    });
});
