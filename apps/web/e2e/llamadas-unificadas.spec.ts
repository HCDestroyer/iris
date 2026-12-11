import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { llamadaCentralita } from "./api-centralita";
import { ADMIN, conSesion, EMPRESAS, simularApi } from "./api-falsa";
import { esperarSinDesbordes } from "./desbordes";
import { instalarDobleVoz } from "./doble-webrtc";
import { simularSip, type SipFalso } from "./sip-falso";

/*
 * Llamadas de WhatsApp y de la centralita a la vez (contratos/voz.md §3.13): un solo «ocupado»
 * («Estás en otra llamada» + «Pausar y contestar», sea del sistema que sea), los avisos apilados (el
 * segundo debajo del primero), una sola barra con las que esperan y «Volver con …», y nunca dos
 * micrófonos abiertos a la vez. El teléfono habla SIP de verdad con la Issabel falsa; la voz de
 * WhatsApp usa el doble de WebRTC. En los 4 proyectos (1280 y 390, claro y oscuro) y sin desbordes.
 */

test.use({
    permissions: ["microphone"],
    launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"] },
});

const carpeta = process.env.IRIS_CAPTURAS ?? path.join("test-results", "capturas-llamadas-unificadas");
const UNA = [EMPRESAS[0] ?? { id: 10, nombre: "Cable Norte" }];
const ID_CENTRALITA = "0193f0aa-0000-7000-8000-000000000001";
const slot = (page: Page, nombre: string) => page.locator(`[data-slot="${nombre}"]`);
const captura = (page: Page, nombre: string) => page.screenshot({ path: path.join(carpeta, `${nombre}-${test.info().project.name}.png`) });
const avisoWhatsApp = (page: Page) => slot(page, "aviso-llamada");
const ventanaCentralita = (page: Page) => slot(page, "entrante-telefono");
const microfonos = (page: Page) => page.evaluate(() => window.__voz.microfonosActivos());
const audioWhatsAppCallado = (page: Page) => page.evaluate(() => window.__voz.audioCallado());

async function abrir(page: Page, ruta: string, { telefono = true }: { telefono?: boolean } = {}) {
    const sip = await simularSip(page, {});
    await page.addInitScript(() => window.localStorage.setItem("iris-telefono-1", "encendido"));
    await instalarDobleVoz(page, { permiso: "granted", conSip: true });
    const api = await simularApi(page, {
        centralita: { conectada: true, extensiones: { 1: "204", 14: "205" }, navegador: [1] },
        telefono: { encendido: true },
        voz: { recibe: true },
        empresas: UNA,
        conversaciones: { flujoLargo: true },
    });
    await conSesion(page.context(), test.info().project.use.baseURL ?? "", ADMIN.correo);
    await page.goto(ruta);
    if (telefono) await expect(slot(page, "boton-telefono")).toHaveAttribute("data-estado", "listo", { timeout: 20_000 });
    await expect.poll(() => api.flujoAbierto(), { timeout: 15_000 }).toBe(true);
    return { api, sip };
}

/** Suena la centralita en el teléfono de Iris (la llamada de Iris por el feed y el INVITE por SIP). */
function suenaCentralita(api: Awaited<ReturnType<typeof abrir>>["api"], sip: SipFalso, numero = "+50255123480", id = ID_CENTRALITA) {
    api.centralita.sonar(llamadaCentralita({ id, numero }));
    return sip.llamar(numero, id);
}

/** Los re-INVITE del navegador con esa dirección (`sendonly`: en espera; `sendrecv`: volver). */
const reinvites = (sip: SipFalso, direccion: "sendonly" | "sendrecv") => sip.de("INVITE").filter((m) => /To: [^\r\n]*;tag=/.test(m) && m.includes(`a=${direccion}`)).length;

/**
 * Sin desbordes en lo de las llamadas: la pila de avisos y la barra. (Lo de la pantalla de abajo lo
 * revisa su propia prueba: en el teléfono, las pestañas de «Tickets» se desplazan a lo ancho a propósito.)
 */
async function sinDesbordes(page: Page) {
    await esperarSinDesbordes(page, '[data-slot="pila-avisos-llamada"]');
    for (const nombre of ["barra-llamada", "barra-telefono"]) if ((await slot(page, nombre).count()) > 0) await esperarSinDesbordes(page, `[data-slot="${nombre}"]`);
}

/** La caja de un aviso (en el teléfono, ancho completo). */
async function caja(l: Locator) {
    const b = await l.boundingBox();
    if (!b) throw new Error("sin caja");
    return b;
}

test.describe("WhatsApp y centralita a la vez", () => {
    test("suenan las dos: los avisos se apilan; hablando por WhatsApp, la centralita se contesta con «Pausar y contestar» y se cambia entre las dos", async ({ page }) => {
        const { api, sip } = await abrir(page, "/tickets");
        // 1. Suena la centralita y después WhatsApp: el segundo aviso va debajo del primero, sin taparlo.
        suenaCentralita(api, sip);
        await expect(ventanaCentralita(page)).toContainText("María Fernanda Pérez López");
        api.voz.entrante(41);
        await expect(avisoWhatsApp(page)).toHaveAttribute("data-fase", "sonando");
        const arriba = await caja(ventanaCentralita(page));
        const abajo = await caja(avisoWhatsApp(page));
        expect(abajo.y).toBeGreaterThanOrEqual(arriba.y + arriba.height);
        // Las dos en la misma pila, en el orden en que llegaron.
        await expect(slot(page, "pila-avisos-llamada").locator(':scope > [data-slot]')).toHaveCount(2);
        // Ninguna ocupa a la persona todavía: las dos ofrecen solo «Contestar».
        await expect(avisoWhatsApp(page).getByRole("button", { name: "Contestar", exact: true })).toBeVisible();
        await expect(ventanaCentralita(page).getByRole("button", { name: "Contestar", exact: true })).toBeVisible();
        await sinDesbordes(page);
        await captura(page, "01-dos-avisos-apilados");

        // 2. Contesta WhatsApp: la ventana de la centralita, que sigue sonando, dice que está en otra llamada.
        await avisoWhatsApp(page).getByRole("button", { name: "Contestar", exact: true }).click();
        const barraWa = slot(page, "barra-llamada");
        await expect(barraWa).toBeVisible({ timeout: 15_000 });
        await expect(avisoWhatsApp(page)).toHaveCount(0);
        const ventana = ventanaCentralita(page);
        await expect(ventana).toHaveAttribute("data-otra-llamada", "pausar");
        await expect(ventana).toContainText("Estás en otra llamada");
        expect(await microfonos(page)).toBe(1);
        await sinDesbordes(page);
        await captura(page, "02-centralita-sobre-whatsapp");

        // 3. «Pausar y contestar»: WhatsApp queda en espera (micrófono cerrado y el cliente callado aquí).
        await ventana.getByRole("button", { name: "Pausar y contestar" }).click();
        const barraTel = slot(page, "barra-telefono");
        await expect(barraTel).toHaveAttribute("data-fase", "en_curso", { timeout: 15_000 });
        await expect(barraWa).toHaveCount(0);
        await expect.poll(() => audioWhatsAppCallado(page)).toBe(true);
        await expect.poll(() => microfonos(page)).toBe(1);
        const enEspera = barraTel.locator('[data-slot="llamadas-en-espera"]');
        await expect(enEspera).toContainText("1");
        await sinDesbordes(page);
        await captura(page, "03-una-barra-whatsapp-en-espera");

        // 4. «Volver con Carlos Ruiz»: la centralita entra en espera (re-INVITE sendonly) y WhatsApp vuelve.
        await enEspera.click();
        await page.getByRole("menuitem", { name: /Volver con Carlos Ruiz · WhatsApp/ }).click();
        await expect.poll(() => reinvites(sip, "sendonly"), { timeout: 10_000 }).toBe(1);
        await expect(barraWa).toBeVisible();
        await expect(barraWa).not.toHaveAttribute("data-en-espera", "true");
        await expect.poll(() => audioWhatsAppCallado(page)).toBe(false);
        await expect.poll(() => microfonos(page)).toBe(1);
        await expect(barraWa.locator('[data-slot="llamadas-en-espera"]')).toContainText("1");
        // El panel de la centralita no se abre encima de la llamada de WhatsApp.
        await expect(slot(page, "panel-llamada")).toHaveCount(0);

        // 5. Colgar WhatsApp: queda la de la centralita en espera, con «Volver».
        await barraWa.getByRole("button", { name: "Colgar" }).click();
        await page.getByRole("dialog", { name: "Terminó la llamada" }).getByRole("button", { name: "Ahora no" }).click();
        await expect(barraTel).toHaveAttribute("data-en-espera", "true");
        await barraTel.getByRole("button", { name: "Volver" }).click();
        await expect.poll(() => reinvites(sip, "sendrecv"), { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
        await expect(barraTel).not.toHaveAttribute("data-en-espera", "true");
        await expect.poll(() => microfonos(page)).toBe(1);
    });

    test("hablando por la centralita, suena WhatsApp: «Pausar y contestar» pone la centralita en espera", async ({ page }) => {
        const { api, sip } = await abrir(page, "/tickets");
        suenaCentralita(api, sip);
        await ventanaCentralita(page).getByRole("button", { name: "Contestar", exact: true }).click();
        const barraTel = slot(page, "barra-telefono");
        await expect(barraTel).toHaveAttribute("data-fase", "en_curso", { timeout: 15_000 });

        api.voz.entrante(41);
        const aviso = avisoWhatsApp(page);
        await expect(aviso).toHaveAttribute("data-fase", "sonando");
        await expect(aviso).toHaveAttribute("data-otra-llamada", "pausar");
        await expect(aviso).toContainText("Estás en otra llamada");
        await sinDesbordes(page);
        await captura(page, "04-whatsapp-sobre-centralita");

        await aviso.getByRole("button", { name: "Pausar y contestar" }).click();
        await expect.poll(() => reinvites(sip, "sendonly"), { timeout: 10_000 }).toBe(1);
        const barraWa = slot(page, "barra-llamada");
        await expect(barraWa).toBeVisible({ timeout: 15_000 });
        await expect(barraTel).toHaveCount(0);
        await expect.poll(() => microfonos(page)).toBe(1);
        await expect(barraWa.locator('[data-slot="llamadas-en-espera"]')).toContainText("1");
        // Una sola barra en la pantalla.
        await expect(page.locator('[data-slot="barra-llamada"], [data-slot="barra-telefono"]')).toHaveCount(1);
        await sinDesbordes(page);
        await captura(page, "05-una-barra-centralita-en-espera");
    });

    test("con la centralita en curso en otra pestaña: WhatsApp aquí dice «en otra pestaña» y al contestar esa pestaña la pone en espera", async ({ page, context }) => {
        const { api, sip } = await abrir(page, "/tickets");
        suenaCentralita(api, sip);
        await ventanaCentralita(page).getByRole("button", { name: "Contestar", exact: true }).click();
        await expect(slot(page, "barra-telefono")).toHaveAttribute("data-fase", "en_curso", { timeout: 15_000 });
        expect(await microfonos(page)).toBe(1);

        // La segunda pestaña (el teléfono de Iris vive en la primera).
        const otra = await context.newPage();
        const { api: api2 } = await abrir(otra, "/tickets", { telefono: false });
        api2.voz.entrante(41);
        const aviso = avisoWhatsApp(otra);
        await expect(aviso).toHaveAttribute("data-fase", "sonando");
        await expect(aviso).toHaveAttribute("data-otra-llamada", "pausar");
        await expect(aviso).toContainText("Estás en una llamada en otra pestaña");
        // La llamada de la otra pestaña no va en la barra de esta.
        await expect(slot(otra, "barra-telefono")).toHaveCount(0);
        await sinDesbordes(otra);
        await captura(otra, "06-whatsapp-con-llamada-en-otra-pestana");

        await aviso.getByRole("button", { name: "Pausar y contestar" }).click();
        // La primera pestaña pone la de la centralita en espera (re-INVITE sendonly) y cierra su micrófono.
        await expect.poll(() => reinvites(sip, "sendonly"), { timeout: 10_000 }).toBe(1);
        await expect.poll(() => microfonos(page)).toBe(0);
        await expect(slot(page, "barra-telefono")).toHaveAttribute("data-en-espera", "true");
        await expect(slot(otra, "barra-llamada")).toBeVisible({ timeout: 15_000 });
        await expect.poll(() => microfonos(otra)).toBe(1);
    });
});
