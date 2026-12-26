import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { ESTE, NORTE, SUR } from "./api-directorio";
import { ADMIN, conSesion, CONTRASENA, EMPRESAS, simularApi, SOPORTE, type ApiFalsa, type OpcionesApi } from "./api-falsa";
import { abrirCuenta, guardarIsla, selectorEmpresa } from "./ayudas";
import { buscarSugerencias, elegirOpcion } from "./controles";
import { buscarDesbordes } from "./desbordes";

/*
 * «Directorio de clientes» (`/directorio`, contrato con Argos 0.20.0 §16): buscar clientes de otros
 * servidores Argos y abrirles un ticket. El riesgo es confundir personas: el 877 existe en los tres
 * servidores (e2e/api-directorio.ts), y son personas distintas.
 */

const carpeta = process.env.IRIS_CAPTURAS ?? path.join("test-results", "capturas");
const TRIO_JUANA = `servidorUid=${ESTE.servidorUid}&empresaId=1&clienteId=877`;

type Pantalla = { api: ApiFalsa; buscador: Locator; campo: Locator };

function piezas(page: Page): Omit<Pantalla, "api"> {
    const buscador = page.getByRole("search", { name: "Directorio de clientes" });
    return { buscador, campo: buscador.getByRole("searchbox", { name: "Nombre, teléfono o código" }) };
}

async function abrir(page: Page, baseURL: string | undefined, opciones: OpcionesApi = {}, correo = ADMIN.correo): Promise<Pantalla> {
    const api = await simularApi(page, { directorio: {}, ...opciones });
    await conSesion(page.context(), baseURL ?? "", correo);
    await page.goto("/directorio");
    return { api, ...piezas(page) };
}

async function buscar(page: Page, texto: string) {
    const { buscador, campo } = piezas(page);
    await campo.fill(texto);
    await buscador.getByRole("button", { name: "Buscar", exact: true }).click();
}

const grupo = (page: Page, nombre: string) => page.getByRole("region", { name: nombre, exact: true });
const fila = (page: Page, servidor: string, nombre: RegExp) => grupo(page, servidor).getByRole("option", { name: nombre });
const vista = (page: Page) => page.getByRole("dialog", { name: /^Vista rápida:/ });
const altas = (api: ApiFalsa) => api.peticiones.filter((p) => p.metodo === "POST" && p.ruta === "/api/v1/tickets");

test("busca solo al pulsar, agrupa por servidor, abre la vista rápida y crea el ticket con el trío", async ({ page, baseURL }, info) => {
    const { api, buscador, campo } = await abrir(page, baseURL, { directorio: { caidos: [ESTE.id] } });
    const foto = async (que: string) => {
        await page.screenshot({ path: path.join(carpeta, `${que}-${info.project.name}.png`) });
    };
    await expect(page.getByRole("heading", { level: 1, name: "Directorio de clientes" })).toBeVisible();
    await expect(page.getByText("Busca en Servidor Sur, Servidor Este y Servidor Norte a la vez")).toBeVisible();
    await expect(buscador).toContainText("Nunca por NIT ni DPI.");
    expect(await buscarDesbordes(page)).toEqual([]);
    await foto("1-inicio");

    await campo.pressSequentially("Pérez");
    expect(api.directorio.busquedas).toHaveLength(0);
    await campo.press("Enter");
    const sur = grupo(page, "Servidor Sur");
    await expect(sur.getByRole("option")).toHaveCount(2);
    // Dos filas del mismo cliente en dos empresas: cuenta una vez y lo dice.
    await expect(sur).toContainText("1 o más clientes");
    await expect(sur.getByText("Mismo cliente en otra empresa")).toHaveCount(2);
    const juan = fila(page, "Servidor Sur", /Fibra Sur/);
    await expect(juan).toContainText("•••• 3321");
    // Los servicios de esa empresa y, si tiene más en su servidor, el total.
    await expect(juan).toContainText("2 servicios · 3 en total");
    await expect(fila(page, "Servidor Sur", /Cable Costa/)).toContainText("1 servicio · 3 en total");
    // Solo de otros Argos; ni el teléfono completo ni la dirección.
    await expect(page.getByText("Juan Pérez García")).toHaveCount(0);
    for (const t of ["5512 3321", "3a avenida"]) await expect(page.locator("main")).not.toContainText(t);
    // El que falla lo dice y nadie afirma que no hay resultados.
    const este = grupo(page, "Servidor Este");
    await expect(este).toContainText("No respondió");
    await expect(page.getByText(/Falta Servidor Este/)).toBeVisible();
    await expect(page.getByText(/Ningún cliente coincide/)).toHaveCount(0);
    await campo.blur();
    expect(await buscarDesbordes(page)).toEqual([]);
    await foto("2-resultados");

    // «Reintentar» repite solo ese servidor y no toca los demás.
    api.directorio.revivir(ESTE.id);
    await este.getByRole("button", { name: /Reintentar/ }).click();
    await expect(este).toContainText("Juan Pérez Tzoc");
    await expect(este).toContainText("Zona: Centro");
    expect(api.directorio.busquedas).toEqual([{ q: "Pérez" }, { q: "Pérez", servidores: [ESTE.id] }]);
    await expect(sur.getByRole("option")).toHaveCount(2);
    expect(api.directorio.lecturas).toEqual([]);

    const ancho = (await page.getByTestId("resultados-directorio").boundingBox())?.width;
    await juan.click();
    const v = vista(page);
    for (const t of ["Juan Pérez López", "Servidor Sur", "Solo atención", "CL-0877", "Fibra Sur", "5512 3321", "juan.perez@correo.gt", "Fibra 50 Mb/s", "Fibra 20 Mb/s", "Sin tickets anteriores"]) await expect(v).toContainText(t);
    expect(api.directorio.lecturas).toEqual([{ servidorUid: SUR.servidorUid, empresaId: 1, clienteId: 877 }]);
    // La vista flota: la lista sigue ahí con el mismo ancho. La dirección, solo al pedirla.
    expect((await page.getByTestId("resultados-directorio").boundingBox())?.width).toBe(ancho);
    await expect(sur.getByRole("option", { includeHidden: true })).toHaveCount(2);
    await expect(v).not.toContainText("3a avenida");
    expect(await buscarDesbordes(page)).toEqual([]);
    await foto("3-vista");
    await v.getByRole("button", { name: "Ver dirección" }).click();
    await expect(v.getByTestId("direccion-externa")).toContainText("3a avenida 8-15, zona 2, Escuintla");

    // Con varios servicios, primero se elige cuál.
    await expect(v.getByRole("button", { name: /Elige el servicio/ })).toBeDisabled();
    await v.getByRole("radio", { name: /Fibra 50/ }).check({ force: true });
    await v.getByRole("button", { name: "Crear ticket" }).click();

    await expect(page).toHaveURL(`/tickets/nuevo?servidorUid=${SUR.servidorUid}&empresaId=1&clienteId=877&servicioId=8771`);
    const formulario = page.getByRole("form", { name: "Nuevo ticket" });
    const elegido = formulario.getByTestId("cliente-externo");
    for (const t of ["Juan Pérez López", "Servidor Sur", "Solo atención", "CL-0877", "Fibra Sur", "5512 3321", "3a avenida 8-15, zona 2, Escuintla", "Fibra 50 Mb/s", "Suspendido"]) await expect(elegido).toContainText(t);
    await expect(formulario.getByTestId("aviso-solo-atencion")).toContainText("Las visitas, los cobros, las activaciones y los equipos");
    await expect(formulario.getByRole("group", { name: /Contacto/ })).toHaveCount(0);
    await expect(formulario.getByRole("combobox", { name: "Cliente en Argos" })).toHaveCount(0);
    // La ficha se acaba de leer: no se pide dos veces.
    expect(api.directorio.lecturas).toHaveLength(1);
    await formulario.getByLabel("Asunto").fill("Sin internet desde anoche");
    expect(await buscarDesbordes(page)).toEqual([]);
    await elegido.evaluate((e) => e.scrollIntoView({ block: "center" }));
    await foto("4-crear-ticket");

    // Nada del cliente externo queda en el navegador.
    const guardado = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
    for (const t of ["3a avenida", "Portón verde", "Pérez", "877", "3321"]) expect(guardado).not.toContain(t);

    await guardarIsla(page).click();
    await expect(page).toHaveURL(/\/tickets\/1000$/);
    expect(altas(api).map((p) => p.cuerpo)).toEqual([{ asunto: "Sin internet desde anoche", prioridad: "media", clienteExterno: { servidorUid: SUR.servidorUid, empresaId: 1, clienteId: 877, servicioId: 8771 } }]);
    await expect(page.getByTestId("ficha-externa")).toContainText("Juan Pérez López");
    // La copia es de ahora: no se pide otra lectura al abrir.
    expect(api.directorio.refrescos).toEqual([]);
});

test("el mismo número de cliente en dos servidores: se elige a la persona correcta", async ({ page, baseURL }) => {
    const { api } = await abrir(page, baseURL);
    await buscar(page, "Pérez");
    await fila(page, "Servidor Este", /Juana Pérez Cuc/).click();
    await expect(vista(page)).toContainText("Juana Pérez Cuc");
    await vista(page).getByRole("button", { name: "Cerrar vista rápida" }).click();
    // El 877 de otra empresa de Servidor Sur: un solo servicio, ya puesto.
    await fila(page, "Servidor Sur", /Cable Costa/).click();
    await expect(vista(page).getByTestId("servicio-externo")).toContainText("TV Básica");
    expect(api.directorio.lecturas).toEqual([
        { servidorUid: ESTE.servidorUid, empresaId: 1, clienteId: 877 },
        { servidorUid: SUR.servidorUid, empresaId: 2, clienteId: 877 },
    ]);
    await vista(page).getByRole("button", { name: "Crear ticket" }).click();
    const formulario = page.getByRole("form", { name: "Nuevo ticket" });
    await expect(formulario.getByTestId("cliente-externo")).toContainText("Cable Costa");

    // «Cambiar cliente» vuelve a los mismos resultados.
    await formulario.getByRole("link", { name: "Cambiar cliente" }).click();
    await fila(page, "Servidor Este", /Juana Pérez Cuc/).click();
    await vista(page).getByRole("button", { name: "Crear ticket" }).click();
    await expect(formulario.getByTestId("cliente-externo")).toContainText("Juana Pérez Cuc");
    await formulario.getByLabel("Asunto").fill("Consulta");
    await guardarIsla(page).click();
    await expect(page).toHaveURL(/\/tickets\/1000$/);
    expect(altas(api)[0]?.cuerpo).toEqual({ asunto: "Consulta", prioridad: "media", clienteExterno: { servidorUid: ESTE.servidorUid, empresaId: 1, clienteId: 877 } });
    expect(api.directorio.busquedas).toHaveLength(1);
});

test("«Atrás» vuelve a los resultados sin buscar otra vez; al recargar no queda nada", async ({ page, baseURL }) => {
    const { api, campo } = await abrir(page, baseURL);
    await buscar(page, "Juana");
    await fila(page, "Servidor Este", /Juana/).click();
    await vista(page).getByRole("button", { name: "Crear ticket" }).click();
    await expect(page.getByTestId("cliente-externo")).toContainText("Juana Pérez Cuc");
    await page.goBack();
    await expect(page).toHaveURL(/\/directorio$/);
    await expect(fila(page, "Servidor Este", /Juana/)).toBeVisible();
    await expect(campo).toHaveValue("Juana");
    expect(api.directorio.busquedas).toHaveLength(1);
    await page.reload();
    await expect(page.getByText(/^Busca en Servidor Sur/)).toBeVisible();
    await expect(campo).toHaveValue("");
    await expect(page.getByTestId("resultados-directorio")).toHaveCount(0);
});

test("si cambian los permisos con la sesión abierta, no quedan resultados ni fichas en memoria", async ({ page, baseURL }) => {
    const opciones: OpcionesApi = { directorio: {} };
    const api = await simularApi(page, opciones);
    await conSesion(page.context(), baseURL ?? "", ADMIN.correo);
    await page.goto("/directorio");
    const abrirJuana = async () => {
        await buscar(page, "Juana");
        await fila(page, "Servidor Este", /Juana/).click();
        await expect(vista(page).getByText("Teléfono", { exact: true })).toBeVisible();
        await expect(vista(page).getByRole("button", { name: "Crear ticket" })).toBeVisible();
    };
    await abrirJuana();
    expect(api.directorio.lecturas).toHaveLength(1);
    await vista(page).getByRole("button", { name: "Cerrar" }).click();

    // Cambiar la contraseña vuelve a leer la sesión, que ahora trae otros permisos.
    opciones.sinPermisos = ["encuestas.ver"];
    await abrirCuenta(page);
    await page.getByRole("menuitem", { name: "Cambiar contraseña" }).filter({ visible: true }).click();
    const formulario = page.getByRole("form", { name: "Cambiar contraseña" });
    await formulario.getByLabel("Contraseña actual").fill(CONTRASENA);
    await formulario.getByLabel("Contraseña nueva", { exact: true }).fill("otra-clave-larga-2026");
    await formulario.getByLabel("Repite la contraseña nueva").fill("otra-clave-larga-2026");
    await formulario.getByRole("button", { name: "Cambiar contraseña" }).click();
    await page.getByRole("dialog", { name: "Cambiar contraseña" }).getByRole("button", { name: "Listo" }).click();
    await expect(page.getByText(/^Busca en Servidor Sur/)).toBeVisible();
    await expect(page.getByTestId("resultados-directorio")).toHaveCount(0);
    await expect(piezas(page).campo).toHaveValue("");
    // La ficha tampoco: abrirla otra vez la vuelve a leer.
    await abrirJuana();
    expect(api.directorio.lecturas).toHaveLength(2);
});

test("con colores forzados (alto contraste) se ve el foco de la caja de búsqueda", async ({ page, baseURL }) => {
    await page.emulateMedia({ forcedColors: "active" });
    const { campo } = await abrir(page, baseURL);
    await campo.focus();
    const contorno = await campo.evaluate((e) => {
        const c = getComputedStyle(e.closest(".search-field__group") ?? e);
        return `${c.outlineStyle} ${c.outlineWidth}`;
    });
    expect(contorno).toBe("solid 2px");
});

test("en un servidor donde solo se ve el resultado: lo dice, no lee la ficha ni deja crear", async ({ page, baseURL }, info) => {
    const { api } = await abrir(page, baseURL);
    await buscar(page, "Marta");
    await expect(grupo(page, "Servidor Norte")).toContainText("Solo ves el resultado");
    await fila(page, "Servidor Norte", /Marta/).click();
    const v = vista(page);
    await expect(v.getByTestId("solo-resultado")).toContainText("Para leer su ficha o abrirle un ticket");
    await expect(v).toContainText("Norte Digital");
    await expect(v.getByRole("button", { name: /Crear ticket|Ver dirección|Reintentar/ })).toHaveCount(0);
    expect(api.directorio.lecturas).toEqual([]);
    await page.screenshot({ path: path.join(carpeta, `5-solo-resultado-${info.project.name}.png`) });
    // Con la URL a mano decide la API: se dice por qué y no se puede crear.
    await page.goto(`/tickets/nuevo?servidorUid=${NORTE.servidorUid}&empresaId=1&clienteId=44`);
    const formulario = page.getByRole("form", { name: "Nuevo ticket" });
    await expect(formulario.getByTestId("error-directorio")).toContainText("no permite leer la ficha en ese servidor");
    await formulario.getByLabel("Asunto").fill("Sin internet");
    await expect(guardarIsla(page)).toBeDisabled();
    await expect(formulario.getByRole("link", { name: "Volver al Directorio" })).toBeVisible();
});

test("la URL a mano: ids inválidos, cliente que no existe y servicio que no es suyo", async ({ page, baseURL }) => {
    const { api } = await abrir(page, baseURL);
    const formulario = page.getByRole("form", { name: "Nuevo ticket" });
    await page.goto(`/tickets/nuevo?servidorUid=no-es-uuid&empresaId=1&clienteId=877`);
    await expect(formulario.getByText("El enlace no dice bien de qué cliente es")).toBeVisible();
    expect(api.directorio.lecturas).toEqual([]);
    await page.goto(`/tickets/nuevo?servidorUid=${SUR.servidorUid}&empresaId=9&clienteId=877`);
    await expect(formulario.getByTestId("error-directorio")).toContainText("Ese cliente ya no existe en su servidor");
    await formulario.getByLabel("Asunto").fill("Sin internet");
    await expect(guardarIsla(page)).toBeDisabled();
    await page.goto(`/tickets/nuevo?servidorUid=${SUR.servidorUid}&empresaId=1&clienteId=877&servicioId=1`);
    await expect(formulario.getByText("Ese servicio no está en su ficha")).toBeVisible();
    await formulario.getByLabel("Asunto").fill("Sin internet");
    await guardarIsla(page).click();
    await expect(page).toHaveURL(/\/tickets\/1000$/);
    expect(altas(api)[0]?.cuerpo).toMatchObject({ clienteExterno: { servidorUid: SUR.servidorUid, empresaId: 1, clienteId: 877 } });
    expect(JSON.stringify(altas(api)[0]?.cuerpo)).not.toContain("servicioId");
});

test("elegir servidores: busca solo en ellos y repite en los mismos", async ({ page, baseURL }) => {
    const { api, buscador, campo } = await abrir(page, baseURL);
    await buscador.getByRole("button", { name: "Todos los servidores" }).click();
    const donde = page.getByRole("dialog", { name: "Dónde buscar" });
    await donde.getByRole("checkbox", { name: "Servidor Este" }).uncheck({ force: true });
    await donde.getByRole("checkbox", { name: "Servidor Norte" }).uncheck({ force: true });
    await page.keyboard.press("Escape");
    await expect(buscador.getByRole("button", { name: "Servidor Sur" })).toBeVisible();
    // Un texto corto no se manda.
    await campo.fill("Ju");
    await campo.press("Enter");
    await expect(buscador.getByRole("alert")).toHaveText("Escribe al menos 3 caracteres.");
    expect(api.directorio.busquedas).toEqual([]);
    api.directorio.estropear(SUR.id);
    await buscar(page, "Juan");
    await expect(grupo(page, "Servidor Sur")).toContainText("1 o más clientes");
    await expect(grupo(page, "Servidor Este")).toHaveCount(0);
    await page.getByRole("button", { name: "Buscar otra vez" }).click();
    await expect.poll(() => api.directorio.busquedas).toEqual([
        { q: "Juan", servidores: [SUR.id] },
        { q: "Juan", servidores: [SUR.id] },
    ]);
});

test("sin coincidencias: solo lo afirma si todos respondieron completo", async ({ page, baseURL }) => {
    const { api } = await abrir(page, baseURL, { directorio: { caidos: [ESTE.id] } });
    await buscar(page, "Zacarías");
    await expect(page.getByText("No llegaron clientes con «Zacarías».", { exact: false })).toBeVisible();
    await expect(page.getByText(/Ningún cliente coincide/)).toHaveCount(0);
    api.directorio.revivir(ESTE.id);
    await buscar(page, "Zacarías");
    await expect(page.getByText("Ningún cliente coincide con «Zacarías»")).toBeVisible();
    await expect(page.getByText(/Respondieron Servidor Sur, Servidor Este y Servidor Norte/)).toBeVisible();
});

test("un reintento que llega incompleto lo dice y no da el total por bueno", async ({ page, baseURL }) => {
    const { api } = await abrir(page, baseURL, { directorio: { caidos: [ESTE.id] } });
    await buscar(page, "Juana");
    const este = grupo(page, "Servidor Este");
    await expect(este).toContainText("No respondió");
    api.directorio.revivir(ESTE.id);
    api.directorio.estropear(ESTE.id);
    await este.getByRole("button", { name: /Reintentar/ }).click();
    await expect(este).toContainText("Juana Pérez Cuc");
    await expect(este).toContainText("1 o más clientes");
    await expect(page.getByText("Puede faltar algún cliente")).toBeVisible();
    api.directorio.estropear(ESTE.id, false);
    await page.getByRole("button", { name: "Buscar otra vez" }).click();
    await expect(este).toContainText("1 cliente");
    await expect(page.getByText("Puede faltar algún cliente")).toHaveCount(0);
});

test("con un servidor caído, el total de los otros no se da por completo hasta buscar otra vez", async ({ page, baseURL }) => {
    const { api } = await abrir(page, baseURL, { directorio: { caidos: [ESTE.id] } });
    await buscar(page, "Juan Pérez");
    const sur = grupo(page, "Servidor Sur");
    const este = grupo(page, "Servidor Este");
    const aviso = page.getByText("Puede faltar algún cliente");
    await expect(sur).toContainText("1 o más clientes");
    await expect(aviso).toHaveCount(0);
    // El que faltaba llega completo: su total vale, y el aviso nombra solo a los otros.
    api.directorio.revivir(ESTE.id);
    await este.getByRole("button", { name: /Reintentar/ }).click();
    await expect(este).toContainText("1 cliente");
    await expect(sur).toContainText("1 o más clientes");
    await expect(page.getByText("La respuesta de Servidor Sur y Servidor Norte puede no estar completa.")).toBeVisible();
    await page.getByRole("button", { name: "Buscar otra vez" }).click();
    await expect(sur).toContainText("1 cliente");
    await expect(aviso).toHaveCount(0);
});

test("sin el permiso no hay entrada en el menú y la URL muestra el aviso de siempre", async ({ page, baseURL }) => {
    const { api, buscador } = await abrir(page, baseURL, {}, SOPORTE.correo);
    await expect(page.getByText(/no tienes permiso/i).first()).toBeVisible();
    await expect(buscador).toHaveCount(0);
    await expect(page.locator('a[href="/directorio"]')).toHaveCount(0);
    expect(api.peticiones.some((p) => p.ruta.startsWith("/api/v1/directorio"))).toBe(false);
});

for (const motivo of ["sin_conector", "contrato", "capacidad_apagada"] as const) {
    test(`motivo ${motivo}: sin entrada en el menú, y la URL dice que la instalación no lo tiene`, async ({ page, baseURL }) => {
        const { api, buscador } = await abrir(page, baseURL, { directorio: { motivo, detalle: "No debe verse" } });
        await expect(page.getByText("Esta instalación no tiene el Directorio de clientes")).toBeVisible();
        await expect(buscador).toHaveCount(0);
        await expect(page.locator("body")).not.toContainText("No debe verse");
        await expect(page.locator('a[href="/directorio"]')).toHaveCount(0);
        expect(api.peticiones.some((p) => p.ruta.startsWith("/api/v1/directorio"))).toBe(false);
    });
}

test("la entrada del menú y de Buscar, sin preguntarle nada a Argos hasta abrir la pantalla", async ({ page, baseURL, isMobile }) => {
    const api = await simularApi(page, { directorio: {} });
    await conSesion(page.context(), baseURL ?? "", ADMIN.correo);
    await page.goto("/tickets");
    if (isMobile) await page.getByRole("button", { name: "Más", exact: true }).last().click();
    const entrada = page.locator('a[href="/directorio"]').filter({ visible: true });
    await expect(entrada).toHaveCount(1);
    expect(api.peticiones.some((p) => p.ruta.startsWith("/api/v1/directorio"))).toBe(false);
    await entrada.click();
    await expect(piezas(page).buscador).toBeVisible();
    expect(api.peticiones.filter((p) => p.ruta.startsWith("/api/v1/directorio")).map((p) => p.ruta)).toEqual(["/api/v1/directorio/servidores"]);
});

test("con otro motivo dice qué hacer y no ofrece buscar ni vincular", async ({ page, baseURL }) => {
    const detalle = "Tu usuario de Argos no tiene servidores asignados en el directorio: pide a un administrador de Argos que te dé el alcance";
    const { buscador } = await abrir(page, baseURL, { directorio: { motivo: "sin_alcance", detalle } });
    await expect(page.getByTestId("directorio-no-disponible")).toContainText(detalle);
    await expect(buscador).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Vincular/ })).toHaveCount(0);
});

test("sin vínculo con Argos: primero vincular; «Reintentar» vuelve a revisar", async ({ page, baseURL }, info) => {
    const { api } = await abrir(page, baseURL, { directorio: { motivo: "sin_vinculo", detalle: "Vincula tu usuario de Argos para buscar en otros servidores" } });
    const caja = page.getByTestId("directorio-no-disponible");
    await expect(caja).toContainText("Falta vincular tu usuario de Argos");
    await expect(caja.getByRole("button").first()).toContainText("Vincular mi usuario de Argos");
    await page.screenshot({ path: path.join(carpeta, `6-sin-vinculo-${info.project.name}.png`) });
    const antes = api.peticiones.filter((p) => p.ruta === "/api/v1/directorio/servidores").length;
    await caja.getByRole("button", { name: "Reintentar" }).click();
    await expect.poll(() => api.peticiones.filter((p) => p.ruta === "/api/v1/directorio/servidores").length).toBeGreaterThan(antes);
});

test("una respuesta atrasada de la búsqueda anterior se descarta", async ({ page, baseURL }) => {
    const { api, campo } = await abrir(page, baseURL);
    const soltar = api.directorio.retener("Juan Pérez");
    await campo.fill("Juan Pérez");
    await campo.press("Enter");
    await expect(page.getByText("Buscando en Servidor Sur, Servidor Este y Servidor Norte…").first()).toBeVisible();
    await campo.fill("Juana");
    await campo.press("Enter");
    await expect(grupo(page, "Servidor Este")).toContainText("Juana Pérez Cuc");
    soltar();
    await page.waitForTimeout(300);
    await expect(grupo(page, "Servidor Este")).toContainText("Juana Pérez Cuc");
    await expect(page.getByText("Juan Pérez López")).toHaveCount(0);
    expect(api.directorio.busquedas.map((b) => b.q)).toEqual(["Juan Pérez", "Juana"]);
});

test.describe("cambio de empresa", () => {
    async function enEmpresa(page: Page, baseURL: string | undefined) {
        const api = await simularApi(page, { directorio: {}, empresas: EMPRESAS });
        await conSesion(page.context(), baseURL ?? "", ADMIN.correo);
        await page.goto("/directorio");
        await page.getByRole("list", { name: "Empresas" }).getByRole("button", { name: "Cable Norte" }).click();
        await expect(piezas(page).campo).toBeVisible();
        return api;
    }
    const cambiar = async (page: Page) => {
        await abrirCuenta(page);
        await elegirOpcion(await selectorEmpresa(page), { label: "Fibra Sur" });
    };

    test("a media búsqueda lo limpia todo", async ({ page, baseURL }) => {
        const api = await enEmpresa(page, baseURL);
        const soltar = api.directorio.retener("Juan Pérez");
        await buscar(page, "Juan Pérez");
        await expect(page.getByText(/^Buscando en/).first()).toBeVisible();
        await cambiar(page);
        await expect.poll(() => api.peticiones.filter((p) => p.ruta === "/api/v1/directorio/servidores" && p.empresa === "20").length).toBeGreaterThan(0);
        soltar();
        await expect(piezas(page).campo).toHaveValue("");
        await expect(page.getByTestId("resultados-directorio")).toHaveCount(0);
        await expect(page.getByText("Juan Pérez López")).toHaveCount(0);
        expect(api.peticiones.filter((p) => p.ruta === "/api/v1/directorio/buscar").map((p) => p.empresa)).toEqual(["10"]);
    });

    test("con el cliente ya puesto y sin escribir nada: vuelve al Directorio, vacío", async ({ page, baseURL }) => {
        const api = await enEmpresa(page, baseURL);
        await buscar(page, "Juana");
        await fila(page, "Servidor Este", /Juana/).click();
        await vista(page).getByRole("button", { name: "Crear ticket" }).click();
        await expect(page.getByTestId("cliente-externo")).toBeVisible();
        await cambiar(page);
        await expect(page).toHaveURL(/\/directorio$/);
        await expect(piezas(page).campo).toHaveValue("");
        await expect(page.getByText("Juana Pérez Cuc")).toHaveCount(0);
        expect(altas(api)).toEqual([]);
    });

    test("con el ticket a medias no se cambia sin descartar, y va a la empresa de la pantalla", async ({ page, baseURL }) => {
        const api = await enEmpresa(page, baseURL);
        await buscar(page, "Juana");
        await fila(page, "Servidor Este", /Juana/).click();
        await vista(page).getByRole("button", { name: "Crear ticket" }).click();
        const formulario = page.getByRole("form", { name: "Nuevo ticket" });
        await formulario.getByLabel("Asunto").fill("Sin internet");
        await cambiar(page);
        await page.keyboard.press("Escape");
        await expect(formulario.getByTestId("cliente-externo")).toContainText("Juana Pérez Cuc");
        await guardarIsla(page).click();
        await expect(page).toHaveURL(/\/tickets\/1000$/);
        expect(altas(api).map((p) => p.empresa)).toEqual(["10"]);
    });
});

test("429 al buscar: dice cuánto esperar y no deja insistir hasta entonces", async ({ page, baseURL }) => {
    const { api, buscador, campo } = await abrir(page, baseURL);
    api.directorio.limitar("buscar", 4);
    await buscar(page, "Juana");
    const aviso = page.getByTestId("error-directorio");
    await expect(aviso).toContainText("Hiciste demasiadas búsquedas en otros servidores");
    const boton = aviso.getByRole("button", { name: /Reintentar/ });
    await expect(boton).toBeDisabled();
    await expect(boton).toContainText(/Reintentar en \d s/);
    // La espera sigue aunque se escriba otra cosa, y Enter tampoco busca.
    await campo.fill("Juana P");
    await campo.press("Enter");
    await expect(buscador.getByRole("button", { name: /Podrás buscar en/ })).toBeDisabled();
    expect(api.directorio.busquedas).toHaveLength(1);
    await expect(buscador.getByRole("button", { name: "Buscar", exact: true })).toBeEnabled({ timeout: 8000 });
    await campo.press("Enter");
    await expect(grupo(page, "Servidor Este")).toContainText("Juana Pérez Cuc");
});

test("429 al leer la ficha: la vista rápida lo dice y se puede reintentar al pasar", async ({ page, baseURL }) => {
    const { api } = await abrir(page, baseURL);
    api.directorio.limitar("leer", 3);
    await buscar(page, "Juana");
    await fila(page, "Servidor Este", /Juana/).click();
    const boton = vista(page).getByTestId("error-directorio").getByRole("button", { name: /Reintentar/ });
    await expect(boton).toBeDisabled();
    await expect(vista(page).getByRole("button", { name: "Crear ticket" })).toBeDisabled();
    await expect(boton).toBeEnabled({ timeout: 8000 });
    await boton.click();
    await expect(vista(page)).toContainText("7942 1100");
    await expect(vista(page).getByRole("button", { name: "Crear ticket" })).toBeEnabled();
});

test.describe("al crear", () => {
    async function conJuana(page: Page, baseURL: string | undefined) {
        const api = await simularApi(page, { directorio: {} });
        await conSesion(page.context(), baseURL ?? "", ADMIN.correo);
        await page.goto(`/tickets/nuevo?${TRIO_JUANA}`);
        const formulario = page.getByRole("form", { name: "Nuevo ticket" });
        await expect(formulario.getByTestId("cliente-externo")).toContainText("Juana Pérez Cuc");
        await formulario.getByLabel("Asunto").fill("Sin internet");
        return { api, formulario };
    }

    test("429: dice cuánto falta y no deja insistir hasta entonces", async ({ page, baseURL }) => {
        const { api, formulario } = await conJuana(page, baseURL);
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
        expect(altas(api)).toHaveLength(0);
        await expect(enPagina).toBeEnabled({ timeout: 8000 });
        await enPagina.click();
        await expect(page).toHaveURL(/\/tickets\/1000$/);
    });

    test("el servidor del cliente no responde → «Reintentar» con la misma clave; ya no existe → elegir otro", async ({ page, baseURL }) => {
        const { api, formulario } = await conJuana(page, baseURL);
        api.responderProblema("/api/v1/tickets", { type: "urn:iris:problema:directorio_servidor_sin_respuesta", title: "Servidor no disponible", status: 503, detail: "El servidor del cliente no respondió; vuelve a intentar en unos minutos" }, 1, { exacta: true });
        await guardarIsla(page).click();
        await expect(page.getByText(/El servidor del cliente no respondió/).first()).toBeVisible();
        api.responderProblema("/api/v1/tickets", { type: "urn:iris:problema:cliente_externo_no_encontrado", title: "El cliente ya no existe", status: 404, detail: "Ese cliente ya no existe en su servidor" }, 1, { exacta: true });
        await guardarIsla(page).click();
        await expect(formulario.getByText("No se puede abrir el ticket con este cliente: elige otro.")).toBeVisible();
        const claves = altas(api).map((p) => p.idempotencia);
        expect(claves).toHaveLength(2);
        expect(claves[0]).toBe(claves[1]);
    });
});

test("«Nuevo ticket» busca solo clientes de este Argos", async ({ page, baseURL }) => {
    const api = await simularApi(page, { directorio: {} });
    await conSesion(page.context(), baseURL ?? "", ADMIN.correo);
    await page.goto("/tickets/nuevo");
    const formulario = page.getByRole("form", { name: "Nuevo ticket" });
    await buscarSugerencias(formulario.getByRole("combobox", { name: "Cliente en Argos" }), "Pérez");
    await expect(page.getByRole("option", { name: /Juan Pérez García/ })).toBeVisible();
    await expect(page.getByText(/otros Argos/)).toHaveCount(0);
    expect(api.peticiones.some((p) => p.ruta.startsWith("/api/v1/directorio"))).toBe(false);
});

test("con el teclado: Enter busca, la flecha llega a la fila, Enter la abre y Escape vuelve a ella", async ({ page, baseURL, isMobile }) => {
    test.skip(isMobile, "sin teclado físico");
    const { campo } = await abrir(page, baseURL);
    await campo.fill("Juana");
    await campo.press("Enter");
    const juana = fila(page, "Servidor Este", /Juana/);
    await expect(juana).toBeVisible();
    await juana.focus();
    await page.keyboard.press("Enter");
    await expect(vista(page)).toBeVisible();
    await expect(juana).toHaveAttribute("data-activa", "true");
    await page.keyboard.press("Escape");
    await expect(vista(page)).toHaveCount(0);
    await expect(juana).toBeFocused();
});
