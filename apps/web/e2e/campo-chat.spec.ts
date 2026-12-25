import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { errorHttp, type ServidorChatFalso } from "@iris/sync/pruebas";
import { conSesionTecnico, simularApiCampo, type OpcionesCampo } from "./api-campo";
import { ANDREA, LUIS, simularChat } from "./api-chat";
import { PERMISOS_TECNICO, TECNICO } from "./datos-campo";

/*
 * Chat interno de la app del técnico (`contratos/chat.md`, tablero C-Chat), en teléfono y
 * escritorio, claro y oscuro: lista, conversación con «visto», envío sin señal que sobrevive a
 * recargar, «no enviado — Reintentar», eliminar con el menú del mensaje, chat de la orden, nueva
 * directa y texto plano. Con IRIS_CAPTURAS_CHAT=<carpeta> deja las capturas para el PM.
 */

const CUADRILLA = 40;
const DIRECTA = 41;
const PERMISOS_CHAT = [...PERMISOS_TECNICO, "chat.ver", "chat.enviar"] as OpcionesCampo["permisos"];

test.beforeEach(async ({ context, baseURL }) => {
    await conSesionTecnico(context, baseURL ?? "");
});

/** Cuadrilla Norte con dos mensajes de Andrea (uno sin leer) y una directa con Luis. */
function conversacionesBase(s: ServidorChatFalso) {
    s.crearConversacion({ id: CUADRILLA, tipo: "cuadrilla", titulo: "Cuadrilla Norte", cuadrilla_id: 3 });
    s.crearConversacion({ id: DIRECTA, tipo: "directa", titulo: LUIS.nombre, otro_usuario: LUIS });
    s.recibir(DIRECTA, LUIS, "¿Tienes conectores SC/APC?");
    s.recibir(CUADRILLA, ANDREA, "Buenos días, equipo.");
    s.recibir(CUADRILLA, ANDREA, "La caja NAP 14 tiene la potencia baja, revísenla.");
}

async function montar(page: Page, preparar: (s: ServidorChatFalso) => void = conversacionesBase, opciones: OpcionesCampo = {}) {
    const campo = await simularApiCampo(page, { permisos: PERMISOS_CHAT, ...opciones });
    const chat = await simularChat(page, preparar);
    return { campo, chat };
}

const hilo = (page: Page) => page.locator('[data-slot="hilo-chat"]');
const burbujas = (page: Page) => hilo(page).locator('[data-slot="mensaje-chat"]');
const compositor = (page: Page) => page.getByRole("textbox", { name: "Mensaje" });

async function abrirConversacion(page: Page, nombre: RegExp) {
    await page.goto("/campo?vista=chat");
    await page.getByRole("link", { name: nombre }).click();
    await expect(hilo(page)).toBeVisible();
}

async function escribir(page: Page, texto: string) {
    await compositor(page).fill(texto);
    await page.getByRole("button", { name: "Enviar" }).click();
}

test("«Chat» del encabezado lleva a la lista con los no leídos, vista previa, hora y contador", async ({ page }) => {
    await montar(page);
    await page.goto("/campo");
    const entrada = page.locator('[data-slot="encabezado-campo"]').getByRole("button", { name: "Chat (3 sin leer)" });
    await expect(entrada).toBeVisible();
    await entrada.click();
    await expect(page.getByRole("heading", { level: 1, name: "Chat del equipo" })).toBeVisible();
    const cuadrilla = page.getByRole("link", { name: "Cuadrilla Norte, 2 sin leer" });
    await expect(cuadrilla).toContainText("Andrea: La caja NAP 14 tiene la potencia baja");
    await expect(cuadrilla).toContainText(/\d{2}:\d{2}/);
    await expect(page.getByRole("link", { name: `${LUIS.nombre}, 1 sin leer` })).toContainText("¿Tienes conectores SC/APC?");
    // Los hilos de las órdenes del día se abren solos (idempotente): aparecen aunque no tengan mensajes.
    await expect(page.getByRole("link", { name: "OT-000101" })).toContainText("Sin mensajes todavía");
    // La isla sigue con sus cuatro secciones y el «+»; el chat queda marcado arriba.
    await expect(page.getByRole("navigation", { name: "Secciones de la app" }).getByRole("link", { name: "Agenda" })).toBeVisible();
    await expect(page.locator('[data-slot="encabezado-campo"] [data-slot="boton-chat"]')).toHaveAttribute("aria-current", "page");
});

test("la lista llena no se corta: margen de 18 px a cada lado y sin hueco bajo el encabezado", async ({ page }) => {
    await montar(page);
    await page.goto("/campo?vista=chat");
    await expect(page.getByRole("link", { name: /^Cuadrilla Norte/ })).toBeVisible();
    const ancho = await page.evaluate(() => document.documentElement.clientWidth);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(ancho);
    const cajas = [
        page.getByRole("button", { name: "Nuevo mensaje" }),
        page.getByRole("button", { name: "Actualizar conversaciones" }),
        ...(await page.locator('[data-slot="fila-conversacion"]').all()),
    ];
    for (const caja of cajas) {
        const c = await caja.boundingBox();
        expect(c).not.toBeNull();
        if (c) {
            expect(Math.round(c.x)).toBeGreaterThanOrEqual(18);
            expect(Math.round(ancho - (c.x + c.width))).toBeGreaterThanOrEqual(18);
        }
    }
    // El título va justo bajo el encabezado (el hueco del «tirar para actualizar» no ocupa lugar).
    const encabezado = await page.locator('[data-slot="encabezado-campo"]').boundingBox();
    const titulo = await page.getByRole("heading", { level: 1, name: "Chat del equipo" }).boundingBox();
    expect(encabezado && titulo ? titulo.y - (encabezado.y + encabezado.height) : 999).toBeLessThanOrEqual(24);
});

test("sin conversaciones: estado vacío con «Nuevo mensaje»", async ({ page }) => {
    await montar(page, () => undefined, { ordenes: [] });
    await page.goto("/campo?vista=chat");
    await expect(page.getByText("Todavía no tienes conversaciones")).toBeVisible();
    await expect(page.getByRole("button", { name: "Nuevo mensaje" })).toBeVisible();
});

test("conversación: de otros con autor, propios en índigo, separador de día, leído y «visto»", async ({ page }) => {
    const { chat } = await montar(page);
    await abrirConversacion(page, /^Cuadrilla Norte/);
    await expect(hilo(page).locator('[data-slot="separador-dia"]').first()).toHaveText("Hoy");
    await expect(burbujas(page).first()).toContainText(ANDREA.nombre);
    await expect(burbujas(page)).toHaveCount(2);
    // Mostrar el último mensaje lo marca leído (con el id del último recibido).
    await expect.poll(() => chat.peticiones.filter((p) => p.ruta === `/conversaciones/${CUADRILLA}/leer`).length).toBeGreaterThan(0);

    await escribir(page, "Voy para allá, llego en 20 min.");
    const mio = burbujas(page).last();
    await expect(mio).toHaveAttribute("data-propio", "true");
    await expect(mio).toContainText(/· enviado$/);
    const enviado = chat.servidor.mensajes.get(CUADRILLA)?.at(-1);
    expect(enviado?.texto).toBe("Voy para allá, llego en 20 min.");
    expect(enviado?.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7/);
    // Andrea lo lee: llega por el flujo (o el sondeo) y la burbuja dice «visto».
    chat.servidor.leyo(CUADRILLA, ANDREA, enviado?.id ?? "");
    await expect(mio).toContainText(/· visto$/, { timeout: 20_000 });
    await expect(compositor(page)).toHaveValue("");
});

test("en tiempo real llega el mensaje de otro sin recargar", async ({ page }) => {
    const { chat } = await montar(page);
    await abrirConversacion(page, /^Cuadrilla Norte/);
    chat.servidor.recibir(CUADRILLA, ANDREA, "¿Ya llegaste?");
    await expect(burbujas(page).last()).toContainText("¿Ya llegaste?", { timeout: 20_000 });
});

test("sin señal: se ve «se envía al tener señal» y sale al volver la señal, en orden", async ({ page, context }) => {
    const { chat } = await montar(page);
    await abrirConversacion(page, /^Cuadrilla Norte/);
    await context.setOffline(true);
    await escribir(page, "Primero sin señal");
    await escribir(page, "Segundo sin señal");
    await expect(burbujas(page).last()).toContainText("se envía al tener señal");
    await expect(burbujas(page).nth(-2)).toContainText("se envía al tener señal");
    await context.setOffline(false);
    await expect(burbujas(page).last()).toContainText(/· (enviado|visto)$/, { timeout: 20_000 });
    expect(chat.servidor.mensajes.get(CUADRILLA)?.slice(-2).map((m) => m.texto)).toEqual(["Primero sin señal", "Segundo sin señal"]);
});

test("lo escrito sobrevive a cerrar la app: se recarga y sale con el mismo id", async ({ page }) => {
    const { chat } = await montar(page);
    await abrirConversacion(page, /^Cuadrilla Norte/);
    chat.cortarEnvios = 1000;
    await escribir(page, "Escrito antes de cerrar");
    await expect(burbujas(page).last()).toContainText("Escrito antes de cerrar");
    await page.reload();
    await expect(burbujas(page).last()).toContainText("Escrito antes de cerrar");
    chat.cortarEnvios = 0;
    await expect(burbujas(page).last()).toContainText(/· enviado$/, { timeout: 30_000 });
    expect(chat.servidor.mensajes.get(CUADRILLA)?.filter((m) => m.texto === "Escrito antes de cerrar")).toHaveLength(1);
});

test("422: «no enviado — Reintentar» y al reintentar sale", async ({ page }) => {
    const { chat } = await montar(page);
    await abrirConversacion(page, /^Cuadrilla Norte/);
    chat.servidor.fallar("enviarMensaje", errorHttp(422, "mensaje_vacio"));
    await escribir(page, "Este falla una vez");
    const fallido = burbujas(page).last();
    await expect(fallido).toHaveAttribute("data-envio", "fallido");
    await expect(fallido).toContainText("no enviado");
    await fallido.getByRole("button", { name: "No enviado — Reintentar" }).click();
    await expect(burbujas(page).last()).toContainText(/· enviado$/);
});

const ORDEN_CHAT = 70;
const avisoCerrada = (page: Page) => page.locator('[data-slot="chat-solo-lectura"]');

/** Hilo de una orden ya terminada (o viva, para cerrarla en la prueba). */
function conOrden(estado: "cerrada" | "cancelada" | "en_sitio") {
    return (s: ServidorChatFalso) => {
        conversacionesBase(s);
        s.crearConversacion({ id: ORDEN_CHAT, tipo: "orden", titulo: "OT-000070 · Instalación", orden_id: 70, orden_estado: estado, solo_lectura: estado !== "en_sitio" });
        s.recibir(ORDEN_CHAT, ANDREA, "¿Cómo quedó la potencia?");
    };
}

/** Despacho cierra la orden: el feed del chat no avisa (`contratos/chat.md` §1). */
function cerrarOrden(s: ServidorChatFalso) {
    const c = s.conversaciones.get(ORDEN_CHAT);
    if (c) {
        s.conversaciones.set(ORDEN_CHAT, { ...c, solo_lectura: true, orden_estado: "cerrada" });
    }
}

test("orden cerrada: el chat lo dice con candado y no deja escribir; la lista la marca «Cerrada»", async ({ page }) => {
    const { chat } = await montar(page, conOrden("cerrada"));
    await page.goto("/campo?vista=chat");
    const fila = page.getByRole("link", { name: /^OT-000070 · Instalación, orden cerrada, solo lectura/ });
    await expect(fila).toContainText("Cerrada ·");
    await fila.click();
    await expect(hilo(page)).toBeVisible();
    await expect(burbujas(page).last()).toContainText("¿Cómo quedó la potencia?");
    await expect(avisoCerrada(page)).toContainText("Orden cerrada: ya no se pueden enviar mensajes");
    await expect(avisoCerrada(page)).toContainText("Puedes leer los mensajes, pero ya no escribir en este chat.");
    await expect(avisoCerrada(page).locator("svg").first()).toBeVisible();
    await expect(compositor(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Enviar" })).toHaveCount(0);
    expect(chat.servidor.llamadasA("enviarMensaje")).toHaveLength(0);
    // Sin desbordar a lo ancho.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test("orden cancelada: el aviso dice «Orden cancelada»", async ({ page }) => {
    await montar(page, conOrden("cancelada"));
    await abrirConversacion(page, /^OT-000070/);
    await expect(avisoCerrada(page)).toContainText("Orden cancelada: ya no se pueden enviar mensajes");
    await expect(compositor(page)).toHaveCount(0);
});

test("la orden se cierra mientras escribía: dice por qué no salió, sin «Reintentar», y bloquea el compositor", async ({ page }) => {
    const { chat } = await montar(page, conOrden("en_sitio"));
    await abrirConversacion(page, /^OT-000070/);
    await expect(compositor(page)).toBeVisible();
    // Escribe, despacho cierra la orden y entonces toca «Enviar».
    await compositor(page).fill("Ya quedó, −19 dBm.");
    cerrarOrden(chat.servidor);
    await page.getByRole("button", { name: "Enviar" }).click();
    const fallido = burbujas(page).last();
    await expect(fallido).toHaveAttribute("data-envio", "fallido");
    await expect(fallido).toContainText("No se envió: la orden se cerró y su chat ya no recibe mensajes.");
    await expect(fallido.getByRole("button", { name: "No enviado — Reintentar" })).toHaveCount(0);
    await expect(avisoCerrada(page)).toContainText("Orden cerrada: ya no se pueden enviar mensajes");
    await expect(compositor(page)).toHaveCount(0);
    // El menú del mensaje tampoco ofrece «Reintentar»: solo «Descartar».
    await fallido.locator('[aria-haspopup="dialog"]').click({ button: "right" });
    const menu = page.getByRole("dialog", { name: "Mensaje" });
    await expect(menu.getByRole("button", { name: "Reintentar" })).toHaveCount(0);
    await expect(menu).toContainText("la orden se cerró");
    await menu.getByRole("button", { name: "Descartar" }).click();
    await expect(burbujas(page).last()).toContainText("¿Cómo quedó la potencia?");
    // Un solo intento: el rechazo por estado no se reintenta.
    expect(chat.servidor.llamadasA("enviarMensaje")).toHaveLength(1);
});

test("si «Descartar» no se puede guardar en el teléfono: error en llano con «Reintentar», que lo descarta", async ({ page }) => {
    const { chat } = await montar(page, conOrden("en_sitio"));
    await abrirConversacion(page, /^OT-000070/);
    await compositor(page).fill("Ya quedó, −19 dBm.");
    cerrarOrden(chat.servidor);
    await page.getByRole("button", { name: "Enviar" }).click();
    const fallido = burbujas(page).last();
    await expect(fallido).toContainText("No se envió: la orden se cerró");
    // El próximo borrado de la cola del chat en IndexedDB falla una vez (disco lleno, base bloqueada).
    await page.evaluate(() => {
        const ventana = window as unknown as { __fallasBorrado: number };
        ventana.__fallasBorrado = 1;
        const original = IDBObjectStore.prototype.delete;
        IDBObjectStore.prototype.delete = function (this: IDBObjectStore, clave: IDBValidKey | IDBKeyRange) {
            if (this.name === "chatSalida" && ventana.__fallasBorrado > 0) {
                ventana.__fallasBorrado -= 1;
                throw new DOMException("Falla de prueba", "UnknownError");
            }
            return original.call(this, clave);
        };
    });
    await fallido.getByRole("button", { name: "Descartar" }).click();
    await expect(page.getByText("No se pudo descartar el mensaje en el teléfono.")).toBeVisible();
    await expect(burbujas(page).last()).toContainText("Ya quedó, −19 dBm.");
    await page.getByRole("button", { name: "Reintentar" }).click();
    await expect(burbujas(page).last()).toContainText("¿Cómo quedó la potencia?");
    expect(await page.evaluate(() => (window as unknown as { __fallasBorrado: number }).__fallasBorrado)).toBe(0);
});

test("capturas del chat de una orden cerrada (390 px)", async ({ page }, info) => {
    test.skip(!info.project.name.startsWith("telefono"), "Capturas del teléfono.");
    const carpeta = process.env.IRIS_CAPTURAS_CHAT ?? path.join("test-results", "capturas-chat");
    const tema = info.project.name.endsWith("oscuro") ? "oscuro" : "claro";
    const nombre = (n: string) => path.join(carpeta, `${n}-${tema}.png`);
    const { chat } = await montar(page, conOrden("en_sitio"));
    await abrirConversacion(page, /^OT-000070/);
    // Escribe, despacho cierra la orden y entonces toca «Enviar».
    await compositor(page).fill("Ya quedó, −19 dBm.");
    cerrarOrden(chat.servidor);
    await page.getByRole("button", { name: "Enviar" }).click();
    await expect(burbujas(page).last()).toContainText("No se envió: la orden se cerró");
    await expect(avisoCerrada(page)).toBeVisible();
    await page.screenshot({ path: nombre("05-orden-cerrada-al-enviar") });
    await burbujas(page).last().getByRole("button", { name: "Descartar" }).click();
    await expect(burbujas(page).last()).toContainText("¿Cómo quedó la potencia?");
    await expect(page.getByText("Mensaje descartado")).toBeHidden({ timeout: 15_000 });
    await page.screenshot({ path: nombre("06-orden-cerrada") });
    await page.goto("/campo?vista=chat");
    await expect(page.getByRole("link", { name: /^OT-000070/ })).toContainText("Cerrada ·");
    await page.screenshot({ path: nombre("07-lista-orden-cerrada") });
});

test("eliminar el propio desde el menú del mensaje deja «Mensaje eliminado»", async ({ page }) => {
    const { chat } = await montar(page);
    await abrirConversacion(page, /^Cuadrilla Norte/);
    await escribir(page, "Me equivoqué de chat");
    const mio = burbujas(page).last();
    await expect(mio).toContainText(/· enviado$/);
    // Mantener presionado (o clic derecho en escritorio) abre el menú.
    await mio.locator('[aria-haspopup="dialog"]').click({ button: "right" });
    await page.getByRole("dialog", { name: "Mensaje" }).getByRole("button", { name: "Eliminar para todos" }).click();
    await expect(burbujas(page).last()).toContainText("Mensaje eliminado");
    await expect(burbujas(page).last()).not.toContainText("Me equivoqué");
    await expect.poll(() => chat.servidor.llamadasA("eliminarMensaje").length).toBe(1);
    // Los de otros no se pueden eliminar.
    await burbujas(page).first().locator('[aria-haspopup="dialog"]').click({ button: "right" });
    await expect(page.getByRole("dialog", { name: "Mensaje" }).getByRole("button", { name: "Eliminar para todos" })).toHaveCount(0);
});

test("el texto es plano: HTML no se interpreta y solo http(s) es enlace", async ({ page }) => {
    await montar(page, (s) => {
        conversacionesBase(s);
        s.recibir(CUADRILLA, ANDREA, '<img src=x onerror="window.__xss=1"> mira https://iris.gt/manual. javascript:alert(1)');
    });
    await abrirConversacion(page, /^Cuadrilla Norte/);
    const b = burbujas(page).last();
    await expect(b).toContainText('<img src=x onerror="window.__xss=1">');
    await expect(b.locator("img")).toHaveCount(0);
    await expect(b.getByRole("link")).toHaveAttribute("href", "https://iris.gt/manual");
    await expect(b.getByRole("link")).toHaveAttribute("rel", /noopener/);
    expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
});

test("«Abrir chat de la orden» desde el detalle abre su hilo", async ({ page }) => {
    const { chat } = await montar(page);
    await page.goto("/campo?orden=101");
    await page.getByRole("button", { name: /Abrir chat de la orden/ }).click();
    await expect(page.getByRole("heading", { level: 1, name: "OT-000101" })).toBeVisible();
    await expect(page.getByText("Chat de la orden con despacho · el cliente no lo ve")).toBeVisible();
    await expect(compositor(page)).toHaveAttribute("placeholder", "Escribe a despacho…");
    expect(chat.servidor.llamadasA("abrirOrden").map(([id]) => id)).toContain(101);
});

test("«Chat de la orden» del menú «⋯» va tras «Agregar formulario» y abre su hilo", async ({ page }) => {
    const { chat } = await montar(page);
    await page.goto("/campo?orden=101");
    await page.getByRole("button", { name: "Más acciones de la orden" }).click();
    const opciones = page.getByRole("menuitem");
    const textos = await opciones.allTextContents();
    const formulario = textos.findIndex((t) => t.startsWith("Agregar formulario"));
    expect(formulario).toBeGreaterThanOrEqual(0);
    expect(textos[formulario + 1]).toMatch(/^Chat de la orden/);
    await page.getByRole("menuitem", { name: /Chat de la orden/ }).click();
    await expect(page.getByText("Chat de la orden con despacho · el cliente no lo ve")).toBeVisible();
    expect(chat.servidor.llamadasA("abrirOrden").map(([id]) => id)).toContain(101);
});

test("«Nuevo mensaje» busca en GET /chat/personas (también soporte, sin chat previo) y abre la directa", async ({ page }) => {
    const { chat } = await montar(page);
    chat.servidor.nombres.set(77, "Sofía Soporte");
    await page.goto("/campo?vista=chat");
    await page.getByRole("button", { name: "Nuevo mensaje" }).click();
    // Alguien de soporte con quien nunca habló aparece en la lista (no solo los conocidos).
    await expect(page.getByRole("button", { name: "Sofía Soporte" })).toBeVisible();
    await page.getByRole("searchbox", { name: "Buscar persona" }).fill("andr");
    // Al teclear la lista pasa a «cargando» en el acto y la búsqueda sale tras la espera
    // (ESPERA_BUSQUEDA_MS): se espera al resultado, no solo a que Sofía se oculte.
    await expect(page.getByRole("button", { name: ANDREA.nombre })).toBeVisible();
    await expect(page.getByRole("button", { name: "Sofía Soporte" })).toBeHidden();
    await expect.poll(() => chat.servidor.llamadasA("personas").map(([q]) => q)).toContain("andr");
    await page.getByRole("button", { name: ANDREA.nombre }).click();
    await expect(page.getByRole("heading", { level: 1, name: ANDREA.nombre })).toBeVisible();
    expect(chat.servidor.llamadasA("abrirDirecta")).toEqual([[ANDREA.id]]);
    await escribir(page, "Hola Andrea");
    await expect(burbujas(page).last()).toContainText(/· enviado$/);
});

test("cerrar sesión borra la caché del chat del teléfono", async ({ page }) => {
    await montar(page);
    await abrirConversacion(page, /^Cuadrilla Norte/);
    await page.goto("/campo?vista=yo");
    await page.getByRole("button", { name: "Cerrar sesión" }).click();
    await page.waitForURL(/entrar=1/);
    const restantes = await page.evaluate(async (nombre) => {
        const abierta = await new Promise<IDBDatabase>((ok, mal) => {
            const r = indexedDB.open(nombre);
            r.onsuccess = () => ok(r.result);
            r.onerror = () => mal(r.error);
        });
        const nombres = [...abierta.objectStoreNames];
        abierta.close();
        return nombres;
    }, `iris-campo-${TECNICO.id}-0`);
    // La base se borró entera (o quedó sin tablas): no hay mensajes que leer sin entrar.
    expect(restantes.includes("chatMensajes") ? "con-tabla" : "sin-tabla").toBe("sin-tabla");
});

test("capturas del chat (390 px)", async ({ page, context }, info) => {
    test.skip(!info.project.name.startsWith("telefono"), "Capturas del teléfono.");
    const carpeta = process.env.IRIS_CAPTURAS_CHAT ?? path.join("test-results", "capturas-chat");
    const tema = info.project.name.endsWith("oscuro") ? "oscuro" : "claro";
    const nombre = (n: string) => path.join(carpeta, `${n}-${tema}.png`);
    const { chat } = await montar(page);
    await page.goto("/campo?vista=chat");
    await expect(page.getByRole("link", { name: /^Cuadrilla Norte/ })).toBeVisible();
    await page.screenshot({ path: nombre("01-lista") });

    await page.getByRole("link", { name: /^Cuadrilla Norte/ }).click();
    await escribir(page, "Voy para allá, llego en 20 min.");
    await expect(burbujas(page).last()).toContainText(/· enviado$/);
    chat.servidor.leyo(CUADRILLA, ANDREA, chat.servidor.mensajes.get(CUADRILLA)?.at(-1)?.id ?? "");
    await expect(burbujas(page).last()).toContainText(/· visto$/, { timeout: 20_000 });
    chat.servidor.recibir(CUADRILLA, ANDREA, "Perfecto, avísame la potencia cuando cambies el conector.");
    await expect(burbujas(page).last()).toContainText("Perfecto", { timeout: 20_000 });
    await page.screenshot({ path: nombre("02-conversacion-visto") });

    chat.servidor.fallar("enviarMensaje", errorHttp(422, "mensaje_vacio"));
    await escribir(page, "Este no salió");
    await expect(burbujas(page).last()).toHaveAttribute("data-envio", "fallido");
    await context.setOffline(true);
    await escribir(page, "Listo, −21 dBm. Ya navega.");
    await expect(burbujas(page).last()).toContainText("se envía al tener señal");
    await page.screenshot({ path: nombre("03-enviando-y-fallido") });

    // Teclado abierto: la ventana se encoge (`interactive-widget=resizes-content`) y el compositor queda arriba.
    await page.setViewportSize({ width: 390, height: 520 });
    await compositor(page).focus();
    await compositor(page).fill("Necesito dos conectores");
    await expect(compositor(page)).toBeInViewport();
    await page.screenshot({ path: nombre("04-compositor-teclado") });
    await context.setOffline(false);
});

test("«Volver» de una conversación: desde la lista regresa a ella; por un enlace directo va al chat sin salir de Iris", async ({ page }) => {
    await montar(page);
    await page.goto("/campo?vista=chat");
    await page.getByRole("link", { name: /^Cuadrilla Norte/ }).click();
    await expect(page).toHaveURL(new RegExp(`conversacion=${CUADRILLA}$`));
    await page.getByRole("button", { name: "Volver", exact: true }).click();
    await expect(page).toHaveURL(/\/campo\?vista=chat$/);
    await expect(page.getByRole("heading", { level: 1, name: "Chat del equipo" })).toBeVisible();

    // Enlace directo con otra página antes en el historial (`history.length` > 1).
    await page.goto("about:blank");
    await page.goto(`/campo?conversacion=${CUADRILLA}`);
    await expect(hilo(page)).toBeVisible();
    await page.getByRole("button", { name: "Volver", exact: true }).click();
    await expect(page).toHaveURL(/\/campo\?vista=chat$/);
    await expect(page.getByRole("heading", { level: 1, name: "Chat del equipo" })).toBeVisible();
});
