import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { copiaExterna, ESTE, JUAN_SUR, SUR } from "./api-directorio";
import { ADMIN, conSesion, CSRF, EMPRESAS, simularApi, SOPORTE, type ApiFalsa, type OpcionesApi } from "./api-falsa";
import { abrirCuenta, accionFila, guardarIsla, selectorEmpresa } from "./ayudas";
import { abrirSugerencias, buscarSugerencias, elegirOpcion } from "./controles";
import { buscarDesbordes } from "./desbordes";

/*
 * Clientes de otros servidores Argos (contrato con Argos 0.20.0 §16): buscarlos al crear un ticket, abrirles
 * uno y verlo. El riesgo es confundir personas: el 877 existe en los tres servidores (e2e/api-directorio.ts).
 */

const carpeta = process.env.IRIS_CAPTURAS ?? path.join("test-results", "capturas");
const HORA = 60 * 60_000;

async function nuevoTicket(page: Page, baseURL: string | undefined, opciones: OpcionesApi = {}, correo = ADMIN.correo): Promise<{ api: ApiFalsa; formulario: Locator; campo: Locator }> {
    const api = await simularApi(page, { directorio: {}, ...opciones });
    await conSesion(page.context(), baseURL ?? "", correo);
    await page.goto("/tickets/nuevo");
    const formulario = page.getByRole("form", { name: "Nuevo ticket" });
    await expect(formulario).toBeVisible();
    return { api, formulario, campo: formulario.getByRole("combobox", { name: "Cliente en Argos" }) };
}

/** Escribe, cierra la lista propia y pulsa «Buscar en otros Argos» bajo el campo. */
async function buscarEnOtros(page: Page, formulario: Locator, campo: Locator, texto: string) {
    await campo.fill(texto);
    await expect(campo).toHaveValue(texto);
    await campo.press("Escape");
    await formulario.getByTestId("otros-argos").getByRole("button", { name: "Buscar en otros Argos" }).click();
}

const grupo = (formulario: Locator, nombre: string) => formulario.getByRole("region", { name: nombre, exact: true });

/** Un ticket del escenario pasa a ser del Juan de Servidor Sur, con la copia leída hace `hace` ms. */
function hacerExterno(api: ApiFalsa, id: number, hace: number) {
    const t = api.tickets.find((x) => x.id === id);
    if (!t) throw new Error(`falta el ticket ${id}`);
    const copia = copiaExterna(JUAN_SUR, 8771, new Date(Date.now() - hace).toISOString());
    Object.assign(t, { clienteId: null, servicioId: null, soloAtencion: true, clienteExterno: copia, contacto: { nombre: copia.nombre, telefono: copia.telefono, correo: copia.correo, verificado: true } });
    delete t.datosArgos;
    return t;
}

test("busca solo al pulsar, agrupa por servidor, elige y crea el ticket con el trío", async ({ page, baseURL }, info) => {
    const { api, formulario, campo } = await nuevoTicket(page, baseURL, { directorio: { caidos: [ESTE.id] } });
    const foto = async (que: string, desde: Locator) => {
        await desde.evaluate((e) => e.scrollIntoView({ block: "start" }));
        await page.screenshot({ path: path.join(carpeta, `directorio-${que}-${info.project.name}.png`) });
    };
    const seccion = formulario.getByText("2. Cliente", { exact: true });
    await formulario.getByLabel("Asunto").fill("Sin internet desde anoche");
    await campo.pressSequentially("Juan Pérez");
    // Al escribir se buscan solo los propios; el teléfono y la dirección de los otros ni se piden.
    await expect(page.getByRole("option", { name: /Juan Pérez García/ })).toBeVisible();
    await campo.press("Escape");
    await expect(formulario.getByTestId("otros-argos")).toContainText("Puede ser cliente de Servidor Sur o Servidor Este.");
    expect(api.directorio.busquedas).toHaveLength(0);
    await foto("0-boton", seccion);

    await formulario.getByRole("button", { name: "Buscar en otros Argos" }).click();
    await expect(grupo(formulario, "Este Argos")).toContainText("Juan Pérez García");
    const sur = grupo(formulario, "Servidor Sur");
    await expect(sur.getByRole("option")).toHaveCount(2);
    // Dos filas del mismo cliente en dos empresas: cuenta una vez y lo dice.
    await expect(sur).toContainText("1 o más clientes");
    await expect(sur.getByText("Mismo cliente en otra empresa")).toHaveCount(2);
    await expect(sur.getByRole("option").first()).toContainText("•••• 3321");
    await expect(formulario).not.toContainText("5512 3321");
    await expect(formulario).not.toContainText("3a avenida");
    // El que falla lo dice y nadie afirma que no hay resultados.
    const este = grupo(formulario, "Servidor Este");
    await expect(este).toContainText("No respondió");
    await expect(formulario).not.toContainText("Ningún cliente coincide");
    expect(await buscarDesbordes(page)).toEqual([]);
    await foto("1-buscar", seccion);

    // «Reintentar» repite solo ese servidor y no toca los demás.
    api.directorio.revivir(ESTE.id);
    await este.getByRole("button", { name: /Reintentar/ }).click();
    await expect(este).toContainText("Juan Pérez Tzoc");
    await expect(este).toContainText("Zona: Centro");
    expect(api.directorio.busquedas).toEqual([{ q: "Juan Pérez" }, { q: "Juan Pérez", servidores: [ESTE.id] }]);
    await expect(sur.getByRole("option")).toHaveCount(2);

    await sur.getByRole("option", { name: /Fibra Sur/ }).click();
    const servicios = formulario.getByRole("listbox", { name: "Servicios del cliente" });
    await servicios.getByRole("option", { name: /Fibra 50/ }).click();
    const elegido = formulario.getByTestId("cliente-externo");
    for (const t of ["Juan Pérez López", "Servidor Sur", "Solo atención", "CL-0877", "Fibra Sur", "5512 3321", "3a avenida 8-15, zona 2, Escuintla", "Fibra 50 Mb/s", "Suspendido"]) await expect(elegido).toContainText(t);
    await expect(formulario.getByTestId("aviso-solo-atencion")).toContainText("Las visitas, los cobros, las activaciones y los equipos");
    await expect(formulario.getByRole("group", { name: /Contacto/ })).toHaveCount(0);
    expect(await buscarDesbordes(page)).toEqual([]);
    await foto("2-elegido", seccion);

    // Nada del cliente externo queda en el navegador (ni en los recientes).
    const guardado = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
    for (const t of ["3a avenida", "Portón verde", "Juan Pérez", "877", "3321"]) expect(guardado).not.toContain(t);

    await guardarIsla(page).click();
    await expect(page).toHaveURL(/\/tickets\/1000$/);
    const alta = api.peticiones.find((p) => p.metodo === "POST" && p.ruta === "/api/v1/tickets");
    expect(alta?.cuerpo).toEqual({ asunto: "Sin internet desde anoche", prioridad: "media", clienteExterno: { servidorUid: SUR.servidorUid, empresaId: 1, clienteId: 877, servicioId: 8771 } });
    await expect(page.getByTestId("ficha-externa")).toContainText("Juan Pérez López");
    // La copia es de ahora: no se pide otra lectura al abrir.
    expect(api.directorio.refrescos).toEqual([]);
});

test("el mismo número de cliente en dos servidores y en este: se elige a la persona correcta", async ({ page, baseURL }) => {
    const { api, formulario, campo } = await nuevoTicket(page, baseURL);
    await formulario.getByLabel("Asunto").fill("Consulta");
    await buscarEnOtros(page, formulario, campo, "Pérez");
    await grupo(formulario, "Servidor Este").getByRole("option", { name: /Juana Pérez Cuc/ }).click();
    await expect(formulario.getByTestId("cliente-externo")).toContainText("Juana Pérez Cuc");
    expect(api.directorio.lecturas).toEqual([{ servidorUid: ESTE.servidorUid, empresaId: 1, clienteId: 877 }]);

    // Cambiar por el 877 de otra empresa de Servidor Sur, y luego por el 877 propio.
    await formulario.getByRole("button", { name: "Cambiar cliente" }).click();
    await expect(formulario.getByTestId("cliente-anterior")).toContainText("Juana Pérez Cuc");
    await buscarEnOtros(page, formulario, campo, "Pérez");
    await grupo(formulario, "Servidor Sur").getByRole("option", { name: /Cable Costa/ }).click();
    await expect(formulario.getByTestId("cliente-externo")).toContainText("Cable Costa");
    expect(api.directorio.lecturas.at(-1)).toEqual({ servidorUid: SUR.servidorUid, empresaId: 2, clienteId: 877 });

    await formulario.getByRole("button", { name: "Cambiar cliente" }).click();
    await buscarEnOtros(page, formulario, campo, "Pérez");
    await grupo(formulario, "Este Argos").getByRole("option", { name: /Juan Pérez García/ }).click();
    await expect(formulario.getByTestId("cliente-elegido")).toContainText("Juan Pérez García");
    await expect(formulario.getByTestId("cliente-externo")).toHaveCount(0);
    await guardarIsla(page).click();
    await expect(page).toHaveURL(/\/tickets\/1000$/);
    expect(api.peticiones.find((p) => p.metodo === "POST" && p.ruta === "/api/v1/tickets")?.cuerpo).toEqual({ asunto: "Consulta", prioridad: "media", clienteId: 877 });
});

test("desde la lista: la última línea busca en otros Argos; Enter sin elegirla no busca", async ({ page, baseURL }) => {
    const { api, formulario, campo } = await nuevoTicket(page, baseURL);
    await campo.pressSequentially("Juana");
    const ultima = page.getByRole("option", { name: "Buscar en otros Argos" });
    await expect(page.getByText("Ningún cliente coincide con «Juana»")).toBeVisible();
    await expect(ultima).not.toHaveAttribute("data-focused", "true");
    await campo.press("Enter");
    expect(api.directorio.busquedas).toHaveLength(0);
    // Con el teclado: la flecha llega a la última línea y Enter la elige (en el teléfono, un desplazamiento
    // tardío puede cerrar la lista antes: se vuelve a abrir).
    await expect(async () => {
        await abrirSugerencias(campo);
        if ((await ultima.getAttribute("data-focused", { timeout: 1000 })) !== "true") await campo.press("ArrowDown");
        await expect(ultima).toHaveAttribute("data-focused", "true", { timeout: 1000 });
    }).toPass();
    await campo.press("Enter");
    await expect(ultima).toHaveCount(0);
    await expect(grupo(formulario, "Servidor Este")).toContainText("Juana Pérez Cuc");
    await expect(grupo(formulario, "Servidor Sur")).toContainText("Ningún cliente coincide en este servidor.");
    await expect(campo).toHaveValue("Juana");
    expect(api.directorio.busquedas).toEqual([{ q: "Juana" }]);
});

test("un reintento que llega incompleto lo dice y no da el total por bueno", async ({ page, baseURL }) => {
    const { api, formulario, campo } = await nuevoTicket(page, baseURL, { directorio: { caidos: [ESTE.id] } });
    await buscarEnOtros(page, formulario, campo, "Juana");
    const este = grupo(formulario, "Servidor Este");
    await expect(este).toContainText("No respondió");
    api.directorio.revivir(ESTE.id);
    api.directorio.estropear(ESTE.id);
    await este.getByRole("button", { name: /Reintentar/ }).click();
    await expect(este).toContainText("Juana Pérez Cuc");
    await expect(este).toContainText("1 o más clientes");
    await expect(formulario.getByText("Puede faltar algún cliente")).toBeVisible();
    api.directorio.estropear(ESTE.id, false);
    await formulario.getByRole("button", { name: "Buscar otra vez" }).click();
    await expect(este).toContainText("1 cliente");
    await expect(formulario.getByText("Puede faltar algún cliente")).toHaveCount(0);
});

test("con un servidor caído, el total del otro no se da por completo hasta buscar otra vez", async ({ page, baseURL }) => {
    const { api, formulario, campo } = await nuevoTicket(page, baseURL, { directorio: { caidos: [ESTE.id] } });
    await buscarEnOtros(page, formulario, campo, "Juan Pérez");
    const sur = grupo(formulario, "Servidor Sur");
    const este = grupo(formulario, "Servidor Este");
    const aviso = formulario.getByText("Puede faltar algún cliente");
    await expect(sur).toContainText("1 o más clientes");
    await expect(aviso).toHaveCount(0);
    // El que faltaba llega completo: su total vale, y el aviso nombra solo al otro.
    api.directorio.revivir(ESTE.id);
    await este.getByRole("button", { name: /Reintentar/ }).click();
    await expect(este).toContainText("1 cliente");
    await expect(sur).toContainText("1 o más clientes");
    await expect(aviso).toBeVisible();
    await expect(formulario.getByText("La respuesta de Servidor Sur puede no estar completa.")).toBeVisible();
    await formulario.getByRole("button", { name: "Buscar otra vez" }).click();
    await expect(sur).toContainText("1 cliente");
    await expect(aviso).toHaveCount(0);
});

test("429 al crear: dice cuánto falta y no deja insistir hasta entonces", async ({ page, baseURL }) => {
    const { api, formulario, campo } = await nuevoTicket(page, baseURL);
    await formulario.getByLabel("Asunto").fill("Sin internet");
    await buscarEnOtros(page, formulario, campo, "Juana");
    await grupo(formulario, "Servidor Este").getByRole("option", { name: /Juana/ }).click();
    await expect(formulario.getByTestId("cliente-externo")).toBeVisible();
    let limitadas = 0;
    await page.route(
        (url) => url.pathname === "/api/v1/tickets",
        (ruta) => {
            if (ruta.request().method() !== "POST" || limitadas > 0) return ruta.fallback();
            limitadas += 1;
            return ruta.fulfill({ status: 429, headers: { "Content-Type": "application/problem+json", "Retry-After": "4" }, body: JSON.stringify({ type: "urn:iris:problema:limite_busquedas", title: "Demasiados intentos", status: 429, detail: "Hiciste demasiadas búsquedas en otros servidores; espera un momento" }) });
        },
    );
    await guardarIsla(page).click();
    const enPagina = formulario.locator('[data-slot="error-formulario"]').getByRole("button", { name: /Reintentar/ });
    await expect(enPagina).toHaveText(/Reintentar en \d s/);
    await expect(enPagina).toBeDisabled();
    await expect(guardarIsla(page)).toBeDisabled();
    expect(api.peticiones.filter((p) => p.metodo === "POST" && p.ruta === "/api/v1/tickets")).toHaveLength(0);
    await expect(enPagina).toBeEnabled({ timeout: 8000 });
    await enPagina.click();
    await expect(page).toHaveURL(/\/tickets\/1000$/);
});

test("sin el permiso, o si la instalación no lo tiene, no aparece nada", async ({ page, baseURL }) => {
    const { api, formulario, campo } = await nuevoTicket(page, baseURL, {}, SOPORTE.correo);
    await buscarSugerencias(campo, "Pérez");
    await expect(page.getByText(/Ningún cliente coincide|Juan Pérez García/).first()).toBeVisible();
    await expect(page.getByText("Buscar en otros Argos")).toHaveCount(0);
    await expect(formulario.getByTestId("otros-argos")).toHaveCount(0);
    expect(api.peticiones.some((p) => p.ruta.startsWith("/api/v1/directorio"))).toBe(false);
});

for (const motivo of ["sin_conector", "contrato", "capacidad_apagada"] as const) {
    test(`motivo ${motivo}: la opción no se muestra`, async ({ page, baseURL }) => {
        const { api, formulario, campo } = await nuevoTicket(page, baseURL, { directorio: { motivo, detalle: "No debe verse" } });
        await expect.poll(() => api.peticiones.filter((p) => p.ruta === "/api/v1/directorio/servidores").length).toBeGreaterThan(0);
        await buscarSugerencias(campo, "Pérez");
        await expect(page.getByRole("option", { name: /Juan Pérez García/ })).toBeVisible();
        await expect(page.getByText("Buscar en otros Argos")).toHaveCount(0);
        await expect(formulario).not.toContainText("No debe verse");
    });
}

test("con otro motivo dice qué hacer y no ofrece buscar", async ({ page, baseURL }) => {
    const detalle = "Tu usuario de Argos no tiene servidores asignados en el directorio: pide a un administrador de Argos que te dé el alcance";
    const { formulario, campo } = await nuevoTicket(page, baseURL, { directorio: { motivo: "sin_alcance", detalle } });
    await campo.fill("Pérez");
    await campo.press("Escape");
    await expect(formulario.getByTestId("otros-argos")).toContainText(detalle);
    await expect(formulario.getByRole("button", { name: "Buscar en otros Argos" })).toHaveCount(0);
});

test("una respuesta atrasada de la búsqueda anterior se descarta", async ({ page, baseURL }) => {
    const { api, formulario, campo } = await nuevoTicket(page, baseURL);
    const soltar = api.directorio.retener("Juan Pérez");
    await buscarEnOtros(page, formulario, campo, "Juan Pérez");
    await expect(formulario.getByText("Buscando en Servidor Sur y Servidor Este…").first()).toBeVisible();
    // Escribir otra cosa quita lo anterior y no busca sola en los otros.
    await campo.fill("Juana");
    await expect(formulario.getByTestId("resultados-directorio")).toHaveCount(0);
    soltar();
    await campo.press("Escape");
    await formulario.getByTestId("otros-argos").getByRole("button", { name: "Buscar en otros Argos" }).click();
    await expect(grupo(formulario, "Servidor Este")).toContainText("Juana Pérez Cuc");
    await expect(formulario).not.toContainText("Juan Pérez López");
    expect(api.directorio.busquedas.map((b) => b.q)).toEqual(["Juan Pérez", "Juana"]);
});

test("cambiar de empresa a media búsqueda limpia todo y no crea nada en la otra", async ({ page, baseURL }) => {
    const api = await simularApi(page, { directorio: {}, empresas: EMPRESAS });
    await conSesion(page.context(), baseURL ?? "", ADMIN.correo);
    await page.goto("/tickets");
    await page.getByRole("list", { name: "Empresas" }).getByRole("button", { name: "Cable Norte" }).click();
    await page.getByRole("link", { name: "Nuevo ticket" }).click();
    const formulario = page.getByRole("form", { name: "Nuevo ticket" });
    const campo = formulario.getByRole("combobox", { name: "Cliente en Argos" });
    const soltar = api.directorio.retener("Juan Pérez");
    await buscarEnOtros(page, formulario, campo, "Juan Pérez");
    await expect(formulario.getByTestId("resultados-directorio")).toBeVisible();
    await abrirCuenta(page);
    await elegirOpcion(await selectorEmpresa(page), { label: "Fibra Sur" });
    await expect.poll(() => api.peticiones.filter((p) => p.ruta === "/api/v1/directorio/servidores" && p.empresa === "20").length).toBeGreaterThan(0);
    soltar();
    await expect(campo).toHaveValue("");
    await expect(formulario.getByTestId("resultados-directorio")).toHaveCount(0);
    await expect(formulario).not.toContainText("Juan Pérez López");
    expect(api.peticiones.filter((p) => p.ruta === "/api/v1/directorio/buscar").map((p) => p.empresa)).toEqual(["10"]);
});

test("con el cliente elegido no se cambia de empresa sin descartar, y el ticket va a la empresa de la pantalla", async ({ page, baseURL }) => {
    const api = await simularApi(page, { directorio: {}, empresas: EMPRESAS });
    await conSesion(page.context(), baseURL ?? "", ADMIN.correo);
    await page.goto("/tickets");
    await page.getByRole("list", { name: "Empresas" }).getByRole("button", { name: "Cable Norte" }).click();
    await page.getByRole("link", { name: "Nuevo ticket" }).click();
    const formulario = page.getByRole("form", { name: "Nuevo ticket" });
    const campo = formulario.getByRole("combobox", { name: "Cliente en Argos" });
    await formulario.getByLabel("Asunto").fill("Sin internet");
    await buscarEnOtros(page, formulario, campo, "Juana");
    await grupo(formulario, "Servidor Este").getByRole("option", { name: /Juana/ }).click();
    await expect(formulario.getByTestId("cliente-externo")).toBeVisible();
    await abrirCuenta(page);
    await elegirOpcion(await selectorEmpresa(page), { label: "Fibra Sur" });
    await page.keyboard.press("Escape");
    await expect(formulario.getByTestId("cliente-externo")).toContainText("Juana Pérez Cuc");
    await guardarIsla(page).click();
    await expect(page).toHaveURL(/\/tickets\/1000$/);
    const altas = api.peticiones.filter((p) => p.metodo === "POST" && p.ruta === "/api/v1/tickets");
    expect(altas.map((p) => p.empresa)).toEqual(["10"]);
});

test("429: dice cuánto esperar y no deja insistir hasta entonces", async ({ page, baseURL }) => {
    const { api, formulario, campo } = await nuevoTicket(page, baseURL);
    api.directorio.limitar("buscar", 3);
    await buscarEnOtros(page, formulario, campo, "Juana");
    const aviso = formulario.getByTestId("error-directorio");
    await expect(aviso).toContainText("Hiciste demasiadas búsquedas en otros servidores");
    const boton = aviso.getByRole("button", { name: /Reintentar/ });
    await expect(boton).toBeDisabled();
    await expect(boton).toContainText(/Reintentar en \d s/);
    // La espera sigue aunque se escriba otra cosa.
    await campo.fill("Juana P");
    await campo.press("Escape");
    await expect(formulario.getByRole("button", { name: /Podrás buscar en/ })).toBeDisabled();
    expect(api.directorio.busquedas).toHaveLength(1);
    await formulario.getByRole("button", { name: "Buscar en otros Argos" }).click();
    await expect(grupo(formulario, "Servidor Este")).toContainText("Juana Pérez Cuc");
});

test("al crear: el servidor del cliente no responde → «Reintentar» con la misma clave; ya no existe → elegir otro", async ({ page, baseURL }) => {
    const { api, formulario, campo } = await nuevoTicket(page, baseURL);
    await formulario.getByLabel("Asunto").fill("Sin internet");
    await buscarEnOtros(page, formulario, campo, "Juana");
    await grupo(formulario, "Servidor Este").getByRole("option", { name: /Juana/ }).click();
    await expect(formulario.getByTestId("cliente-externo")).toBeVisible();
    api.responderProblema("/api/v1/tickets", { type: "urn:iris:problema:directorio_servidor_sin_respuesta", title: "Servidor no disponible", status: 503, detail: "El servidor del cliente no respondió; vuelve a intentar en unos minutos" }, 1, { exacta: true });
    await guardarIsla(page).click();
    await expect(page.getByText(/El servidor del cliente no respondió/).first()).toBeVisible();
    api.responderProblema("/api/v1/tickets", { type: "urn:iris:problema:cliente_externo_no_encontrado", title: "El cliente ya no existe", status: 404, detail: "Ese cliente ya no existe en su servidor" }, 1, { exacta: true });
    await guardarIsla(page).click();
    await expect(formulario.getByText("No se puede abrir el ticket con este cliente: elige otro.")).toBeVisible();
    const claves = api.peticiones.filter((p) => p.metodo === "POST" && p.ruta === "/api/v1/tickets").map((p) => p.idempotencia);
    expect(claves).toHaveLength(2);
    expect(claves[0]).toBe(claves[1]);
});

test.describe("ficha y bandeja", () => {
    test("ticket externo: refresca al abrir, lee la dirección al pedirla y no ofrece órdenes", async ({ page, baseURL }, info) => {
        const api = await simularApi(page, { directorio: {} });
        hacerExterno(api, 5, 2 * HORA);
        hacerExterno(api, 6, 2 * HORA);
        hacerExterno(api, 4, 2 * HORA);
        // Otro 877, de Servidor Este: no es del mismo cliente.
        const ajeno = hacerExterno(api, 7, HORA);
        if (ajeno.clienteExterno) ajeno.clienteExterno = { ...ajeno.clienteExterno, servidorUid: ESTE.servidorUid, servidorNombre: ESTE.nombre };
        // Ni el 877 de otra empresa del mismo servidor.
        const otraEmpresa = hacerExterno(api, 8, HORA);
        if (otraEmpresa.clienteExterno) otraEmpresa.clienteExterno = { ...otraEmpresa.clienteExterno, empresaId: 2, empresaNombre: "Cable Costa" };
        await conSesion(page.context(), baseURL ?? "", ADMIN.correo);
        await page.goto("/tickets/6");
        const ficha = page.getByTestId("ficha-externa");
        await expect(ficha.getByTestId("datos-leidos")).toHaveText("Datos leídos hace un momento");
        expect(api.directorio.refrescos).toEqual([6]);
        await expect(ficha).toContainText("Solo atención");
        await expect(ficha.getByRole("link", { name: "Llamar" })).toHaveAttribute("href", "tel:+50255123321");
        await expect(ficha.getByTestId("tickets-anteriores")).toHaveText("2 tickets anteriores");
        await expect(page.getByRole("link", { name: /Crear orden/ })).toHaveCount(0);
        await expect(page.getByRole("tab", { name: "Órdenes" })).toHaveCount(0);
        // La dirección no está en la copia: solo al pedirla.
        await expect(ficha).not.toContainText("3a avenida");
        expect(api.directorio.lecturas).toEqual([]);
        await ficha.getByRole("button", { name: "Ver dirección" }).click();
        await expect(ficha.getByTestId("direccion-externa")).toContainText("3a avenida 8-15, zona 2, Escuintla");
        expect(api.directorio.lecturas).toEqual([{ servidorUid: SUR.servidorUid, empresaId: 1, clienteId: 877, nivel: "basica" }]);
        expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))).not.toContain("3a avenida");
        expect(await buscarDesbordes(page)).toEqual([]);
        await ficha.evaluate((e) => e.scrollIntoView({ block: "start" }));
        await page.screenshot({ path: path.join(carpeta, `directorio-3-ticket-${info.project.name}.png`) });

        await ficha.getByRole("button", { name: "Actualizar" }).click();
        await expect(ficha.getByTestId("nota-refresco")).toContainText("Ya estaba al día");
        await ficha.getByTestId("tickets-anteriores").click();
        await expect(page).toHaveURL(new RegExp(`servidorUid=${SUR.servidorUid}&clienteExternoEmpresaId=1&clienteExternoId=877`));
        await expect(page.getByTestId("filtro-cliente")).toContainText("Tickets de Juan Pérez López (Servidor Sur)");
        await expect(page.locator("[data-ticket]").filter({ visible: true })).toHaveCount(3);
    });

    test("la bandeja dice de qué servidor es cada uno", async ({ page, baseURL }, info) => {
        const api = await simularApi(page, { directorio: {} });
        hacerExterno(api, 5, HORA);
        await conSesion(page.context(), baseURL ?? "", ADMIN.correo);
        await page.goto("/tickets");
        const fila = (n: string) => page.locator(`[data-ticket="${n}"]`).filter({ visible: true });
        await expect(fila("TK-000105").locator('[data-servidor="Servidor Sur"]')).toBeVisible();
        await expect(fila("TK-000101").locator("[data-servidor]")).toHaveCount(0);
        expect(await buscarDesbordes(page, '[data-ticket="TK-000105"]')).toEqual([]);
        await fila("TK-000105").evaluate((e) => e.scrollIntoView({ block: "center" }));
        await page.screenshot({ path: path.join(carpeta, `directorio-4-lista-${info.project.name}.png`) });
    });

    test("un rechazo no se repite al volver al ticket; «Actualizar» sí lo intenta", async ({ page, baseURL }) => {
        const api = await simularApi(page, { directorio: {} });
        const t = hacerExterno(api, 5, HORA);
        hacerExterno(api, 6, HORA);
        const detalle = "Vincula tu usuario de Argos para buscar en otros servidores («Vincular mi usuario de Argos» en tu cuenta)";
        api.directorio.alRefrescar({ resultado: "sin_permiso", detalle });
        await conSesion(page.context(), baseURL ?? "", ADMIN.correo);
        await page.goto("/tickets/5");
        const ficha = page.getByTestId("ficha-externa");
        await expect(ficha.getByTestId("nota-refresco")).toContainText(detalle);
        await expect(ficha).toContainText("Juan Pérez López");
        // Otro ticket del mismo servidor, sin recargar la página: se dice lo mismo sin volver a pedirlo.
        await ficha.getByTestId("tickets-anteriores").click();
        await page.locator('[data-ticket="TK-000106"]').filter({ visible: true }).getByRole("link").first().click();
        await expect(page).toHaveURL(/\/tickets\/6$/);
        await expect(ficha.getByTestId("nota-refresco")).toContainText(detalle);
        expect(api.directorio.refrescos).toEqual([t.id]);
        await ficha.getByRole("button", { name: "Actualizar" }).click();
        await expect(ficha.getByTestId("nota-refresco")).toHaveCount(0);
        expect(api.directorio.refrescos).toEqual([5, 6]);
    });

    test("ya no existe en su servidor: se borran sus datos y no quedan acciones sobre él", async ({ page, baseURL }) => {
        const api = await simularApi(page, { directorio: {} });
        hacerExterno(api, 5, HORA);
        api.directorio.alRefrescar({ resultado: "anonimizado" });
        await conSesion(page.context(), baseURL ?? "", ADMIN.correo);
        await page.goto("/tickets/5");
        const ficha = page.getByTestId("ficha-externa");
        await expect(ficha.getByTestId("cliente-anonimizado")).toContainText("Iris borró sus datos de este ticket");
        await expect(ficha).toContainText("Servidor Sur");
        await expect(page.getByText("Juan Pérez López")).toHaveCount(0);
        await expect(page.getByText(/5512 3321/)).toHaveCount(0);
        for (const n of ["Llamar", "Actualizar", "Ver dirección"]) await expect(ficha.getByRole("button", { name: n }).or(ficha.getByRole("link", { name: n }))).toHaveCount(0);
        await page.reload();
        await expect(ficha.getByTestId("cliente-anonimizado")).toBeVisible();
        expect(api.directorio.refrescos).toEqual([5]);
    });

    test("ya no está en esa empresa: se queda la copia, se dice una vez y no se vuelve a pedir solo", async ({ page, baseURL }) => {
        const api = await simularApi(page, { directorio: {} });
        hacerExterno(api, 5, HORA);
        hacerExterno(api, 6, HORA);
        const detalle = "Este cliente ya no está en esa empresa de su servidor. Los datos son los últimos que leyó Iris";
        api.directorio.alRefrescar({ resultado: "fuera_de_empresa", detalle });
        await conSesion(page.context(), baseURL ?? "", ADMIN.correo);
        await page.goto("/tickets/5");
        const ficha = page.getByTestId("ficha-externa");
        await expect(ficha.getByTestId("nota-refresco")).toHaveText(`${detalle}.`);
        await expect(ficha).toContainText("Juan Pérez López");
        await expect(ficha.getByTestId("cliente-anonimizado")).toHaveCount(0);
        // Otro ticket del mismo cliente, sin recargar: lo dice sin volver a leer.
        await ficha.getByTestId("tickets-anteriores").click();
        await page.locator('[data-ticket="TK-000106"]').filter({ visible: true }).getByRole("link").first().click();
        await expect(page).toHaveURL(/\/tickets\/6$/);
        await expect(ficha.getByTestId("nota-refresco")).toHaveText(`${detalle}.`);
        expect(api.directorio.refrescos).toEqual([5]);
    });

    test("una acción repetida con la misma clave llega sin los datos del cliente: se relee el ticket", async ({ page, baseURL }) => {
        const api = await simularApi(page, { directorio: {} });
        hacerExterno(api, 5, 0);
        await conSesion(page.context(), baseURL ?? "", ADMIN.correo);
        await page.goto("/tickets/5");
        const ficha = page.getByTestId("ficha-externa");
        await expect(ficha).toContainText("Juan Pérez López");
        const claves: (string | undefined)[] = [];
        await page.route("**/api/v1/tickets/5/escalar", async (ruta) => {
            claves.push(ruta.request().headers()["idempotency-key"]);
            // La primera llegó, pero su respuesta se perdió; al repetir, la API contesta la guardada, recortada.
            if (claves.length === 1) return ruta.abort();
            const t = api.tickets.find((x) => x.id === 5);
            if (!t) throw new Error("falta el ticket");
            Object.assign(t, { version: t.version + 1, prioridad: "alta", nivelEscalamiento: 1 });
            // `undefined` no viaja en el JSON: la respuesta va sin la copia.
            return ruta.fulfill({ json: { ...t, clienteExterno: undefined, contacto: { nombre: null, telefono: null, correo: null, verificado: true } } });
        });
        await page.getByRole("toolbar", { name: "Acciones del ticket" }).getByRole("button", { name: "Escalar" }).click();
        const dialogo = page.getByRole("dialog", { name: "Escalar ticket" });
        await dialogo.getByLabel("Motivo").fill("Sigue sin servicio");
        await dialogo.getByRole("button", { name: "Escalar" }).click();
        await expect(dialogo.getByText(/No se pudo escalar/)).toBeVisible();
        await dialogo.getByRole("button", { name: "Escalar" }).click();
        await expect(dialogo).toHaveCount(0);
        await expect(page.getByText("Escalado 1 vez")).toBeVisible();
        await expect(ficha).toContainText("Juan Pérez López");
        expect(claves).toHaveLength(2);
        expect(claves[0]).toBe(claves[1]);
    });

    test("el nombre es el de la ficha, no el del contacto escrito a mano", async ({ page, baseURL }) => {
        const api = await simularApi(page, { directorio: {} });
        const t = hacerExterno(api, 5, 0);
        t.contacto = { ...t.contacto, nombre: "Vecina del segundo" };
        await conSesion(page.context(), baseURL ?? "", ADMIN.correo);
        await page.goto(`/tickets?servidorUid=${SUR.servidorUid}&clienteExternoEmpresaId=1&clienteExternoId=877`);
        await expect(page.getByTestId("filtro-cliente")).toContainText("Tickets de Juan Pérez López (Servidor Sur)");
        await accionFila(page, "TK-000105", "Vista rápida");
        const vista = page.getByRole("dialog", { name: "Router reinicia solo" });
        await expect(vista).toContainText("Juan Pérez López");
        await expect(vista).not.toContainText("Vecina del segundo");
    });

    test("fusionar: un ticket externo no se ofrece dentro de uno de este Argos", async ({ page, baseURL }) => {
        const api = await simularApi(page, { directorio: {} });
        hacerExterno(api, 5, 0);
        await conSesion(page.context(), baseURL ?? "", ADMIN.correo);
        await page.goto("/tickets/5");
        await page.getByRole("button", { name: "Más acciones" }).click();
        await page.getByRole("menuitem", { name: "Fusionar" }).click();
        const dialogo = page.getByRole("dialog", { name: "Fusionar con otro ticket" });
        await dialogo.getByLabel("Ticket que se queda").fill("TK-000101");
        await dialogo.getByRole("button", { name: "Fusionar" }).click();
        await expect(dialogo.getByText(/Este ticket es de un cliente de otro servidor Argos/)).toBeVisible();
        expect(api.peticiones.some((p) => p.ruta === "/api/v1/tickets/5/fusionar")).toBe(false);
    });

    test("sin teléfono ni correo en la copia no hay «Llamar»", async ({ page, baseURL }) => {
        const api = await simularApi(page, { directorio: {} });
        const t = hacerExterno(api, 5, 0);
        if (t.clienteExterno) t.clienteExterno = { ...t.clienteExterno, telefono: "", correo: null };
        t.contacto = { nombre: t.contacto.nombre, telefono: "", correo: null, verificado: true };
        await conSesion(page.context(), baseURL ?? "", ADMIN.correo);
        await page.goto("/tickets/5");
        const ficha = page.getByTestId("ficha-externa");
        await expect(ficha.getByRole("button", { name: "Actualizar" })).toBeVisible();
        await expect(ficha.getByRole("link", { name: "Llamar" }).or(ficha.getByRole("button", { name: "Llamar" }))).toHaveCount(0);
        await expect(ficha.getByTestId("contacto-del-ticket")).toHaveCount(0);
    });

    test("sin clientes.directorio se ve la copia, sin pedir nada a los otros servidores", async ({ page, baseURL }) => {
        const api = await simularApi(page, { directorio: {} });
        const t = hacerExterno(api, 5, HORA);
        await conSesion(page.context(), baseURL ?? "", SOPORTE.correo);
        await page.goto("/tickets/5");
        const ficha = page.getByTestId("ficha-externa");
        await expect(ficha).toContainText("Juan Pérez López");
        await expect(ficha.getByTestId("datos-leidos")).toHaveText("Datos leídos hace 1 h");
        await expect(ficha.getByRole("button", { name: /Actualizar|Ver dirección/ })).toHaveCount(0);
        expect(api.directorio.refrescos).toEqual([]);
        expect(api.directorio.lecturas).toEqual([]);
        // Aunque alguien llame a la ruta a mano, la copia no cambia (igual que la API real).
        const { estado, cuerpo } = await page.evaluate(async (csrf) => {
            const r = await fetch("/api/v1/tickets/5/refrescar-cliente-externo", { method: "POST", headers: { "X-CSRF-Token": csrf } });
            return { estado: r.status, cuerpo: (await r.json()) as { resultado: string; ticket: { clienteExterno?: { leidoEn: string } } } };
        }, CSRF);
        expect([estado, cuerpo.resultado, cuerpo.ticket.clienteExterno?.leidoEn]).toEqual([200, "sin_permiso", t.clienteExterno?.leidoEn]);
    });

    test("/ordenes/nueva desde un ticket externo no deja crear la orden", async ({ page, baseURL }) => {
        const api = await simularApi(page, { directorio: {} });
        hacerExterno(api, 5, HORA);
        await conSesion(page.context(), baseURL ?? "", ADMIN.correo);
        await page.goto("/ordenes/nueva?ticket=5");
        await expect(page.getByText("El ticket TK-000105 es de un cliente de otro servidor Argos")).toBeVisible();
        await expect(page.getByRole("form")).toHaveCount(0);
    });
});
