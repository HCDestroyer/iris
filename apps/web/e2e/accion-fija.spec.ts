import { expect, test, type Page } from "@playwright/test";
import { simularAccesos } from "./api-accesos";
import { ADMIN, CON_MFA, ELENA, LECTOR, conSesion, simularApi } from "./api-falsa";
import { simularUsuarios } from "./api-usuarios";

/*
 * Regla 10, «Teléfono»: la acción principal de cada ficha del panel (`FranjaFicha`) va fija abajo
 * (`AccionFija`), encima de la barra de navegación, y el contenido deja su relleno para que no lo
 * tape; en escritorio queda en la franja. Una sola isla por pantalla y la acción una sola vez.
 * Corre en los 4 proyectos (390 px y 1280 px, claro y oscuro).
 */

const FICHAS = [
    { ruta: "/ordenes/2", nombre: "orden" },
    { ruta: "/tickets/1", nombre: "ticket" },
    { ruta: "/tecnicos/21", nombre: "técnico" },
    { ruta: "/usuarios/1", nombre: "usuario" },
    { ruta: "/administracion/plantillas/1", nombre: "plantilla" },
] as const;

const esTelefono = (proyecto: string) => proyecto.startsWith("telefono");

async function temaDelProyecto(page: Page, oscuro: boolean) {
    if (oscuro) await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    else await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
}

async function sinDesbordeHorizontal(page: Page) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

/** Caja de la isla, su posición y lo que el panel reserva abajo. */
async function medir(page: Page) {
    return page.locator('[data-slot="accion-fija"]').evaluate((el) => {
        const caja = el.getBoundingClientRect();
        const barra = document.querySelector('[data-slot="barra-navegacion"]')?.getBoundingClientRect() ?? null;
        return {
            posicion: getComputedStyle(el).position,
            arriba: caja.top,
            abajo: caja.bottom,
            izquierda: caja.left,
            derecha: caja.right,
            alto: caja.height,
            barraArriba: barra && barra.height > 0 ? barra.top : null,
            reserva: Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--iris-barra-accion")) || 0,
            enFranja: el.closest('[data-slot="franja-ficha"]') !== null,
            ancho: document.documentElement.clientWidth,
            altoVentana: window.innerHeight,
        };
    });
}

for (const { ruta, nombre } of FICHAS) {
    test(`${nombre}: acción principal fija abajo en el teléfono, en la franja en escritorio`, async ({ page, context, baseURL }, info) => {
        await simularApi(page, { despacho: true });
        await simularAccesos(page, [ADMIN, CON_MFA, LECTOR, ELENA]);
        await simularUsuarios(page);
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto(ruta);
        await temaDelProyecto(page, info.project.name.endsWith("oscuro"));
        const isla = page.locator('[data-slot="accion-fija"]');
        await expect(isla).toHaveCount(1);
        await expect(isla).toBeVisible();
        // Ninguna otra barra de acción fija en la misma pantalla.
        await expect(page.locator('[data-slot="panel-barra-accion"]')).toHaveCount(0);
        // La acción principal (botón o enlace con forma de botón, como «Editar»).
        await expect(isla.locator("a, button").first()).toBeVisible();

        if (!esTelefono(info.project.name)) {
            const m = await medir(page);
            expect(m.posicion).toBe("static");
            expect(m.enFranja).toBe(true);
            expect(m.reserva).toBe(0);
            await sinDesbordeHorizontal(page);
            return;
        }

        // Teléfono: fija, dentro de la ventana y encima de la barra de navegación.
        await expect.poll(async () => (await medir(page)).reserva).toBeGreaterThan(0);
        const antes = await medir(page);
        expect(antes.posicion).toBe("fixed");
        expect(antes.izquierda).toBeGreaterThanOrEqual(0);
        expect(antes.derecha).toBeLessThanOrEqual(antes.ancho);
        expect(antes.abajo).toBeLessThanOrEqual(antes.altoVentana);
        expect(antes.barraArriba).not.toBeNull();
        expect(antes.abajo).toBeLessThanOrEqual((antes.barraArriba ?? 0) + 0.5);
        // El panel reserva la isla y la barra de navegación: el contenido no queda debajo.
        expect(antes.reserva).toBeGreaterThanOrEqual(Math.floor(antes.altoVentana - antes.arriba));
        await sinDesbordeHorizontal(page);

        // Al final de la página sigue en el mismo lugar (fija, no al pie del contenido) y lo último
        // del contenido queda por encima de ella.
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        await expect.poll(async () => (await medir(page)).arriba).toBeCloseTo(antes.arriba, 0);
        const finContenido = await page.locator("#contenido").evaluate((main) => {
            const relleno = Number.parseFloat(getComputedStyle(main).paddingBottom) || 0;
            return main.getBoundingClientRect().bottom - relleno;
        });
        expect(finContenido).toBeLessThanOrEqual(antes.arriba + 0.5);
        // Lo que se ve en el centro de la isla es la isla (nada la tapa).
        const encima = await isla.evaluate((el) => {
            const c = el.getBoundingClientRect();
            const punto = document.elementFromPoint(c.left + c.width / 2, c.top + c.height / 2);
            return punto !== null && el.contains(punto);
        });
        expect(encima).toBe(true);
    });
}

test("orden: un panel lateral abierto encima tapa la isla de la ficha y muestra sus propios botones a la vista", async ({ page, context, baseURL }, info) => {
    await simularApi(page);
    await conSesion(context, baseURL ?? "", ADMIN.correo);
    await page.goto("/ordenes/2");
    const isla = page.locator('[data-slot="accion-fija"]');
    await expect(isla).toBeVisible();
    await isla.getByRole("button", { name: "Programar visita", exact: true }).click();
    const panel = page.getByRole("dialog", { name: "Programar visita" });
    await expect(panel).toBeVisible();
    const volver = panel.getByRole("button", { name: "Volver" });
    await expect(volver).toBeInViewport();
    const tapada = await isla.evaluate((el) => {
        const c = el.getBoundingClientRect();
        const punto = document.elementFromPoint(c.left + c.width / 2, c.top + c.height / 2);
        return punto === null || !el.contains(punto);
    });
    if (esTelefono(info.project.name)) expect(tapada).toBe(true);
    await volver.click();
    await expect(panel).toHaveCount(0);
    await expect(isla).toBeVisible();
});
