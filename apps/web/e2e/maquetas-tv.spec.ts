import { expect, test } from "@playwright/test";
import { conSesion } from "./api-falsa";

// Maquetas de B38 (no es una prueba del producto): captura cada vista de /demo-ui/tv-orden en el
// teléfono, claro y oscuro, en IRIS_CAPTURAS_TV.
const VISTAS = [
    "campo-paso",
    "campo-paso-escrito",
    "campo-tv-pendiente",
    "campo-tv-lista",
    "campo-tv-fallo",
    "campo-tv-rechazo",
    "panel-tv-fallo",
    "panel-tv-lista",
    "panel-reintentar",
    "movil-paso",
    "movil-tv-fallo",
    "movil-tv-lista",
];

test.beforeEach(async ({ context, baseURL }) => {
    await conSesion(context, baseURL ?? "", "ana@iris.test");
});

for (const vista of VISTAS) {
    test(`maqueta ${vista}`, async ({ page }, info) => {
        await page.goto(`/demo-ui/tv-orden?vista=${vista}`);
        await expect(page.getByText("Vista desconocida")).toHaveCount(0);
        await page.waitForTimeout(400);
        const ancho = page.viewportSize()?.width ?? 0;
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(ancho);
        const carpeta = process.env.IRIS_CAPTURAS_TV;
        if (carpeta) {
            const tema = info.project.name.endsWith("oscuro") ? "oscuro" : "claro";
            await page.screenshot({ path: `${carpeta}/${vista}-${tema}.png`, fullPage: true });
        }
    });
}
