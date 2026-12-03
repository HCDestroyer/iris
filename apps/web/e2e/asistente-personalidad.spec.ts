import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, conSesion, simularApi } from "./api-falsa";
import type { OpcionesFase3 } from "./api-asistente3";
import { AHORA_CONV } from "./datos-conversaciones";
import { esperarSinDesbordes } from "./desbordes";

/*
 * Personalidad y trato del asistente, por perfil (contratos/conversaciones.md §17.12): la sección en
 * el perfil, la vista previa del saludo sin IA, la política ante faltas de respeto con su
 * explicación, «Pruébalo» con lo del formulario sin guardar y lo que viaja al guardar. En los 4
 * proyectos y sin desbordes en 390 px ni en 1280 px.
 */

const carpeta = process.env.IRIS_CAPTURAS ?? path.join("test-results", "capturas-personalidad");
const RUTA = "/administracion/asistente/perfiles/noche/editar";
const TRES_B: OpcionesFase3 = { autonomoDisponible: true, ajustes: { modoAutonomo: "sin_nadie" } };

async function abrir(page: Page) {
    await page.clock.setFixedTime(new Date(AHORA_CONV));
    const api = await simularApi(page, { conversaciones: { asistente: { fase3: TRES_B } } });
    await conSesion(page.context(), test.info().project.use.baseURL ?? "", ADMIN.correo);
    await page.goto(RUTA);
    return api;
}

const captura = (page: Page, nombre: string) => page.screenshot({ path: path.join(carpeta, `${nombre}-${test.info().project.name}.png`), fullPage: true });

test.describe("Asistente › personalidad y trato", () => {
    test("de fábrica, vista previa sin IA, política con su explicación, «Pruébalo» y lo que se guarda", async ({ page }) => {
        const api = await abrir(page);
        const f = page.getByRole("form", { name: "Editar el perfil «Noche»" });
        await expect(f.getByRole("heading", { name: "Personalidad y trato" })).toBeVisible();
        const previa = f.locator('[data-slot="vista-previa"]');
        // De fábrica: tú, sin nombre, pasa a una persona (sin mensaje de límite).
        await expect(previa.locator('[data-previa="saludo"]')).toHaveText("Hola, soy el asistente virtual. ¿En qué te puedo ayudar?");
        await expect(previa.locator('[data-previa="limite"]')).toHaveCount(0);
        await expect(f.getByRole("radio", { name: "Pasar a una persona" }).first()).toBeChecked();

        await f.getByRole("textbox", { name: /Cómo se llama el asistente/ }).fill("Iri");
        await f.getByRole("radio", { name: /Usted/ }).click({ force: true });
        await f.getByRole("textbox", { name: /Saludo propio/ }).fill("¡Buen día {nombre_cliente}!");
        await expect(previa.locator('[data-previa="saludo"]')).toHaveText("¡Buen día Ana! Soy Iri, el asistente virtual. ¿En qué le puedo ayudar?");

        // La política, con su explicación; con «cerrar» aparecen los dos mensajes.
        await expect(f.getByText("Igual, pero si se repite cierra la conversación")).toBeVisible();
        await f.getByRole("radio", { name: "Pedir respeto y, si sigue, cerrar" }).click({ force: true });
        await expect(previa.locator('[data-previa="limite"]')).toHaveText("Con gusto le ayudo, pero le pido que mantengamos el respeto.");
        await expect(previa.locator('[data-previa="cierre"]')).toContainText("Voy a cerrar esta conversación");
        await expect(f.getByText("Amenazas y acoso: siempre a una persona")).toBeVisible();

        // Validación espejo del servidor.
        await f.getByRole("textbox", { name: /Instrucciones adicionales/ }).fill("Manda a https://estafa.example");
        await page.getByRole("button", { name: "Guardar cambios" }).click();
        await expect(f.getByText("Sin enlaces ni direcciones web")).toBeVisible();
        expect(api.conversaciones.asistente.guardados).toHaveLength(0);
        await f.getByRole("textbox", { name: /Instrucciones adicionales/ }).fill("Sugiere reiniciar el router antes de abrir un ticket.");
        await expect(f.getByText("Sin enlaces ni direcciones web")).toHaveCount(0);

        // «Pruébalo» con lo del formulario, sin guardar.
        const probar = page.locator('[data-slot="probar-estilo"]');
        await probar.getByRole("textbox", { name: "Mensaje de prueba" }).fill("Son unos inútiles");
        await probar.getByRole("button", { name: "Probar" }).click();
        const resultado = probar.getByRole("status", { name: "Resultado de la prueba" });
        await expect(resultado).toContainText("Pediría respeto y, si se repite, cerraría la conversación");
        await expect(resultado).toContainText("Hola, soy Iri, el asistente virtual. Con gusto le ayudo");
        const enviada = api.conversaciones.fase3.pruebas.at(-1);
        expect(enviada?.ajustes?.perfil).toMatchObject({
            personalidad: { nombre: "Iri", tratamiento: "usted", saludo: "¡Buen día {nombre_cliente}!" },
            trato: { politica: "limite_y_cerrar", quejas: "pasar" },
        });
        expect(api.conversaciones.asistente.guardados).toHaveLength(0);

        await esperarSinDesbordes(page);
        await f.getByRole("heading", { name: "Personalidad y trato" }).evaluate((e) => e.scrollIntoView({ block: "start" }));
        await captura(page, "personalidad");
        await f.getByRole("heading", { name: "Si el cliente falta el respeto" }).evaluate((e) => e.scrollIntoView({ block: "start" }));
        await captura(page, "trato");

        await page.getByRole("button", { name: "Guardar cambios" }).click();
        await expect(page.getByText("Perfil «Noche» guardado")).toBeVisible();
        const cuerpo = api.conversaciones.asistente.guardados[0] as { perfiles: Record<string, unknown>[] };
        expect(cuerpo.perfiles[1]).toMatchObject({
            codigo: "noche",
            personalidad: { nombre: "Iri", tono: "cercano", tratamiento: "usted", emojis: "no", largo: "corto", instrucciones: "Sugiere reiniciar el router antes de abrir un ticket." },
            trato: { politica: "limite_y_cerrar", quejas: "pasar" },
        });
        // Los textos vacíos no viajan (ausente = de fábrica).
        expect(cuerpo.perfiles[1]?.trato).not.toHaveProperty("mensajeLimite");
    });
});
