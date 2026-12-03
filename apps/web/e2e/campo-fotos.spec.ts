import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { conSesionTecnico, declinarUbicacion, simularApiCampo } from "./api-campo";
import { avisoCampo, empezarTrabajo, irAPaso } from "./ayudas-campo";

/*
 * Compresión de la foto en el teléfono (lib/campo/imagen.ts) con el Chromium de verdad: el JPEG sale
 * de `OffscreenCanvas.convertToBlob`; si esa vía se cuelga (como el `toBlob` de Chromium que a veces
 * nunca llama al callback, #324), al vencer su plazo se usa `toBlob` y, si también se cuelga,
 * `toDataURL`. La foto se guarda y se sube como JPEG en los tres casos.
 */

const FOTO = fileURLToPath(new URL("./fixtures/foto-fachada.jpg", import.meta.url));

type Via = "offscreen" | "toBlob" | "toDataURL";

test.beforeEach(async ({ context, baseURL }, info) => {
    test.skip(!info.project.name.startsWith("telefono"), "La app de campo es para el teléfono (390 px).");
    await conSesionTecnico(context, baseURL ?? "");
});

const casos: { colgadas: Via[]; usa: Via }[] = [
    { colgadas: [], usa: "offscreen" },
    { colgadas: ["offscreen"], usa: "toBlob" },
    { colgadas: ["offscreen", "toBlob"], usa: "toDataURL" },
];

for (const { colgadas, usa } of casos) {
    const titulo = colgadas.length === 0 ? "la foto se comprime con OffscreenCanvas" : `con ${colgadas.join(" y ")} colgado, la foto se comprime con ${usa}`;
    test(`${titulo} y se guarda y sube como JPEG`, async ({ page }) => {
        test.setTimeout(60_000);
        // Cuenta qué vía codificó el JPEG y cuelga las pedidas (la promesa o el callback nunca llegan).
        await page.addInitScript((colgar: string[]) => {
            const w = window as unknown as { __viasFoto: string[] };
            w.__viasFoto = [];
            const convertir = OffscreenCanvas.prototype.convertToBlob;
            OffscreenCanvas.prototype.convertToBlob = function (this: OffscreenCanvas, ...args: Parameters<typeof convertir>) {
                if (args[0]?.type !== "image/jpeg") return convertir.apply(this, args);
                w.__viasFoto.push("offscreen");
                return colgar.includes("offscreen") ? new Promise<Blob>(() => undefined) : convertir.apply(this, args);
            };
            const aBlob = HTMLCanvasElement.prototype.toBlob;
            HTMLCanvasElement.prototype.toBlob = function (this: HTMLCanvasElement, ...args: Parameters<typeof aBlob>) {
                if (args[1] !== "image/jpeg") return aBlob.apply(this, args);
                w.__viasFoto.push("toBlob");
                if (!colgar.includes("toBlob")) aBlob.apply(this, args);
            };
            const aDataUrl = HTMLCanvasElement.prototype.toDataURL;
            HTMLCanvasElement.prototype.toDataURL = function (this: HTMLCanvasElement, ...args: Parameters<typeof aDataUrl>) {
                if (args[0] === "image/jpeg") w.__viasFoto.push("toDataURL");
                return aDataUrl.apply(this, args);
            };
        }, colgadas);
        const api = await simularApiCampo(page);
        await page.goto("/campo");
        await page.getByRole("link", { name: /OT-000101/ }).click();
        await empezarTrabajo(page);
        await page.getByRole("button", { name: "Llegué" }).click();
        await declinarUbicacion(page);
        await irAPaso(page, "Checklist");

        await page.getByLabel("Tomar foto: Foto de la fachada").setInputFiles(FOTO);
        // Cada vía colgada cuesta su plazo una sola vez (4 s), no una vez por calidad.
        await expect(avisoCampo(page)).toContainText("Foto guardada", { timeout: 20_000 });
        await expect(page.getByRole("img", { name: "Foto de la fachada" })).toBeVisible();

        const vias = await page.evaluate(() => (window as unknown as { __viasFoto: string[] }).__viasFoto);
        // Las colgadas se intentan una vez cada una, en orden, y el JPEG sale de la siguiente.
        expect(vias.slice(0, colgadas.length)).toEqual(colgadas);
        expect(vias.slice(colgadas.length).length).toBeGreaterThan(0);
        expect(new Set(vias.slice(colgadas.length))).toEqual(new Set([usa]));

        // Sube como JPEG, completa.
        await expect.poll(() => [...api.subidas.values()].filter((s) => s.entrada.tipo === "foto" && s.recibido === s.entrada.tamano).length, { timeout: 30_000 }).toBe(1);
        const subida = [...api.subidas.values()].find((s) => s.entrada.tipo === "foto");
        expect(subida?.entrada.mime).toBe("image/jpeg");
        expect(subida?.entrada.tamano).toBeGreaterThan(1_000);
        expect(subida?.entrada.tamano).toBeLessThanOrEqual(300 * 1024);
    });
}
