import path from "node:path";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { ADMIN, CONSULTA, DESPACHO, conSesion, simularApi, type ApiFalsa } from "./api-falsa";
import { botonIsla, confirmacion, enlaceMenu, guardarIsla, irA, islaDinamica, listaAjustes, pestana, salidaBloqueada, sinEntradas } from "./ayudas";
import { JORGE, LUCIA } from "./datos-agenda";
import { elegirOpcion, escribirHora, esperarValorCampo, textosOpciones } from "./controles";
import { elegirHora, elegirTecnico, panelProgramar } from "./programar";

/*
 * Agenda de mes (conteos por estado, conflictos, filtros y detalle del día) y la administración de
 * técnicos, cuadrillas y zonas, en escritorio (1280 px) y teléfono (390 px), claro y oscuro.
 */

const carpeta = process.env.IRIS_CAPTURAS ?? path.join("test-results", "capturas");
const captura = (page: Page, info: TestInfo, que: string) => page.screenshot({ path: path.join(carpeta, `${que}-${info.project.name}.png`), fullPage: true });
const enTelefono = (info: TestInfo) => info.project.name.startsWith("telefono");
const hoyGt = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Guatemala" }).format(new Date());
const utc = (dia: string, hora: string) => new Date(Date.parse(`${dia}T${hora}:00Z`) + 6 * 3_600_000).toISOString().replace(".000Z", "Z");
const dialogo = (page: Page) => page.getByRole("dialog").filter({ has: page.locator("form") });
/** Formulario en pantalla propia (ficha del técnico, ausencia). */
const pantalla = (page: Page, nombre: string | RegExp) => page.getByRole("form", { name: nombre });
const ultima = (api: ApiFalsa, ruta: string, metodo = "GET") => api.peticiones.filter((p) => p.ruta === ruta && p.metodo === metodo).at(-1);
const visible = (page: Page, selector: string) => page.locator(selector).filter({ visible: true });

async function sinDesborde(page: Page) {
    const ancho = page.viewportSize()?.width ?? 0;
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(ancho);
}

/** El control del día: en la cuadrícula es el propio botón; en la lista del teléfono, el botón principal de la fila. */
const principalDia = (celda: Locator, info: TestInfo) => (enTelefono(info) ? celda.locator("button").first() : celda);
/** Vista rápida del día elegido (se abre al tocar el día). */
const vistaDia = (page: Page) => page.getByRole("dialog", { name: /^Vista rápida: / });

const migas = (page: Page) => page.getByRole("navigation", { name: "Ruta de navegación" }).filter({ visible: true });

test.describe("agenda de mes", () => {
    test("mes con órdenes por estado y conflictos; tocar un día abre su detalle y programa ahí", async ({ page, context, baseURL }, info) => {
        const api = await simularApi(page, { despacho: true });
        const hoy = hoyGt();
        // Lucía se ausenta de 09:30 a 10:30: su cita OT-000003 (10:00–11:00) queda en conflicto.
        api.agenda.ausencias.push({ id: 777, tecnicoId: LUCIA, fichaId: 21, motivo: "permiso", inicio: utc(hoy, "09:30"), fin: utc(hoy, "10:30") });
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/agenda");

        await expect(page.getByRole("radio", { name: "Mes" })).toBeChecked();
        const celda = visible(page, `[data-dia="${hoy}"]`);
        await expect(celda).toBeVisible();
        await expect(celda).toContainText(/\d+ órdenes/);
        // El día dice cuántas órdenes tiene, conflictos y ausencias; el detalle por estado va en su resumen y en el nombre.
        await expect(celda.locator("[data-conflictos]")).toContainText("1 conflicto");
        await expect(celda.locator("[data-ausencias]")).toContainText(/ausencia/i);
        await expect(principalDia(celda, info)).toHaveAttribute("aria-label", /\d+ programadas?, 1 en camino.*1 con conflicto.*Ver el resumen del día$/);
        await expect(page.getByTestId("resumen-mes")).toContainText(/\d+ órdenes con cita este mes\..*con conflicto/);
        // El mes visible se pide en trozos de hasta 31 días.
        const pedidos = api.peticiones.filter((p) => p.ruta === "/api/v1/agenda");
        expect(pedidos.length).toBeGreaterThanOrEqual(2);
        for (const p of pedidos) {
            expect(Date.parse(p.query.get("hasta") ?? "") - Date.parse(p.query.get("desde") ?? "")).toBeLessThanOrEqual(31 * 86_400_000);
        }
        if (enTelefono(info)) await expect(page.getByTestId("lista-mes")).toBeVisible();
        else await expect(page.getByTestId("cuadricula-mes")).toBeVisible();
        await sinDesborde(page);
        await captura(page, info, "50-agenda-mes");

        // Filtro por técnico: va a la URL y a GET /agenda.
        await elegirOpcion(page.getByLabel("Técnico", { exact: true }), String(JORGE));
        await expect(page).toHaveURL(new RegExp(`tecnico=${JORGE}`));
        await expect.poll(() => ultima(api, "/api/v1/agenda")?.query.get("tecnicoId")).toBe(String(JORGE));
        await expect(visible(page, `[data-dia="${hoy}"]`).locator("[data-conflictos]")).toHaveCount(0);
        await elegirOpcion(page.getByLabel("Técnico", { exact: true }), "");

        // Al elegir el día, su resumen aparece al lado: las citas por hora con su técnico y la ausencia.
        await expect(vistaDia(page)).toHaveCount(0);
        await principalDia(visible(page, `[data-dia="${hoy}"]`), info).click();
        await expect(vistaDia(page)).toBeVisible();
        const resumen = visible(page, '[data-testid="resumen-dia"]');
        await expect(resumen.locator('[data-cita-resumen="OT-000003"]')).toContainText("Lucía Ramírez · con conflicto");
        await expect(resumen).toContainText("Ausencia · Permiso");
        if (enTelefono(info)) await expect(visible(page, `[data-dia="${hoy}"]`)).toHaveAttribute("data-activa", "true");
        else await expect(visible(page, `[data-dia="${hoy}"]`)).toHaveAttribute("aria-pressed", "true");
        await captura(page, info, "50b-agenda-mes-resumen");

        // Detalle del día: conflictos explicados y la cita marcada.
        await vistaDia(page).getByRole("button", { name: "Abrir el día" }).click();
        await expect(page).toHaveURL(/vista=dia/);
        await expect(page.getByRole("radio", { name: "Día" })).toBeChecked();
        await expect(visible(page, '[data-cita="OT-000003"]')).toBeVisible();
        await expect(page.getByTestId("conflictos")).toContainText("OT-000003");
        await expect(page.getByTestId("conflictos")).toContainText("cae en una ausencia del técnico (Permiso");
        await expect(visible(page, '[data-cita="OT-000003"]')).toHaveAttribute("data-conflicto", "");
        await captura(page, info, "51-agenda-dia-conflictos");

        // Programar una pendiente desde el día: el día viene puesto; sin técnico ni hora no se puede.
        await page.getByTestId("sin-programar").getByRole("button", { name: "Programar OT-000002" }).click();
        const d = panelProgramar(page);
        await esperarValorCampo(d, "Día", hoy);
        const programar = d.getByRole("button", { name: "Programar", exact: true });
        await expect(programar).toBeDisabled();
        await expect(programar).toHaveAccessibleDescription(/Falta elegir el técnico/);
        await elegirTecnico(d, "Jorge Méndez");
        await elegirHora(d, "10:00");
        await expect(programar).toBeEnabled();
        await captura(page, info, "52-agenda-programar-dia");

        // Cerrar con cambios pide confirmación; «Seguir editando» conserva lo elegido.
        await page.keyboard.press("Escape");
        const confirmar = confirmacion(page);
        await expect(confirmar).toBeVisible();
        await confirmar.getByRole("button", { name: "Seguir editando" }).click();
        await expect(d.getByRole("radio", { name: "10:00", exact: true })).toBeChecked();

        await programar.click();
        await expect(page.getByText(/^Orden OT-000002 programada: Jorge Méndez, .* 10:00$/).first()).toBeVisible();
        expect(ultima(api, "/api/v1/ordenes/2/programar", "POST")?.cuerpo).toEqual({ version: 1, tecnicoId: JORGE, inicio: utc(hoy, "10:00") });

        // «Programar» del mes abre el mismo panel con el día puesto: la orden se elige ahí.
        await page.goBack();
        await expect(page.getByRole("radio", { name: "Mes" })).toBeChecked();
        await principalDia(visible(page, `[data-dia="${hoy}"]`), info).click();
        await vistaDia(page).getByRole("button", { name: "Programar", exact: true }).click();
        const delMes = panelProgramar(page);
        await esperarValorCampo(delMes, "Día", hoy);
        await expect(delMes.getByLabel("Orden")).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(delMes).toHaveCount(0);
    });

    test("si la API corta la respuesta: aviso y ningún total ni día «Sin órdenes»", async ({ page, context, baseURL }, info) => {
        const api = await simularApi(page, { despacho: true });
        api.agenda.truncado = true;
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/agenda");
        await expect(page.getByTestId("agenda-truncada")).toContainText("Demasiadas citas");
        await expect(page.getByTestId("agenda-truncada")).toContainText("Filtra por técnico, cuadrilla o zona");
        await expect(page.locator("[data-dia]")).toHaveCount(0);
        await expect(page.getByTestId("resumen-mes")).toHaveCount(0);
        await expect(page.getByText("Sin órdenes")).toHaveCount(0);
        await captura(page, info, "60-agenda-truncada");
        await page.goto("/agenda?vista=dia");
        await expect(page.getByTestId("agenda-truncada")).toBeVisible();
        await expect(page.locator("[data-cita]")).toHaveCount(0);
        await expect(page.locator("[data-fila-tecnico]")).toHaveCount(0);
        await expect(page.getByTestId("conflictos")).toHaveCount(0);
        // La bandeja es otra lectura (no truncada): sigue a la vista y programa con el día puesto.
        const bandeja = page.getByTestId("sin-programar");
        await expect(bandeja.locator('[data-sin-programar="OT-000002"]')).toBeVisible();
        await bandeja.getByRole("button", { name: "Programar OT-000002" }).click();
        await esperarValorCampo(panelProgramar(page), "Día", hoyGt());
        await captura(page, info, "61-agenda-dia-truncada");
    });

    test("navegación por mes, semana y día", async ({ page, context, baseURL }) => {
        await simularApi(page, { despacho: true });
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/agenda?dia=2026-01-31");
        await expect(page.getByRole("heading", { name: "enero de 2026" })).toBeVisible();
        await page.getByRole("button", { name: "Mes siguiente" }).click();
        await expect(page.getByRole("heading", { name: "febrero de 2026" })).toBeVisible();
        await expect(page).toHaveURL(/dia=2026-02-28/);
        await page.getByRole("radio", { name: "Semana" }).click();
        await expect(page.getByRole("heading", { name: /^Semana del lun 23\/02 al dom 01\/03/ })).toBeVisible();
        await page.getByRole("radio", { name: "Día" }).click();
        await expect(page.getByRole("heading", { name: "sábado 28 de febrero" })).toBeVisible();
    });
});

test.describe("técnicos", () => {
    test("alta: sin usuario ni cuadrilla no se guarda; con cambios pide confirmar; crea con teléfono", async ({ page, context, baseURL }, info) => {
        const api = await simularApi(page, { despacho: true });
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/");
        await irA(page, /^Técnicos/);
        await expect(page.getByRole("heading", { name: "Técnicos", exact: true })).toBeVisible();
        await expect(page.locator("[data-tecnico]")).toHaveCount(3);
        await expect(page.locator("[data-tecnico]").first()).toContainText("Cuadrilla");
        await sinDesborde(page);
        await captura(page, info, "53-tecnicos");

        await page.getByRole("link", { name: "Nuevo técnico" }).click();
        await expect(page).toHaveURL(/\/tecnicos\/nuevo$/);
        const d = pantalla(page, "Nuevo técnico");
        const crear = botonIsla(page, "Crear técnico");
        // Sin tocar nada no hay isla (ni «Crear técnico»).
        await expect(islaDinamica(page)).toHaveCount(0);
        await expect(d.getByText("Elige el usuario del técnico")).toBeVisible();
        await expect(d.getByText("Elige la cuadrilla: define las zonas que atiende")).toBeVisible();
        // El usuario se busca en el servidor con `q`.
        await d.getByLabel("Buscar usuario", { exact: true }).fill("marta");
        await expect.poll(() => ultima(api, "/api/v1/tecnicos/candidatos")?.query.get("q")).toBe("marta");
        await expect.poll(() => textosOpciones(d.getByLabel("Usuario", { exact: true }))).toEqual(["Elige el usuario", "Marta Cux · marta@iris.test"]);
        await d.getByLabel("Buscar usuario", { exact: true }).fill("");
        // Se espera la lectura sin `q` antes de abrir la lista: si los resultados llegan con la lista
        // abierta, se rehace debajo del dedo.
        await expect.poll(() => ultima(api, "/api/v1/tecnicos/candidatos")?.query.has("q")).toBe(false);
        await expect.poll(async () => (await textosOpciones(d.getByLabel("Usuario", { exact: true }))).length).toBe(3);
        await elegirOpcion(d.getByLabel("Usuario", { exact: true }), { label: "Pablo Xol · pablo@iris.test" });
        await expect(crear).toBeDisabled();
        await expect(crear).toHaveAccessibleDescription("Falta elegir la cuadrilla para guardar.");
        await elegirOpcion(d.getByLabel("Cuadrilla", { exact: true }), { label: "Cuadrilla Sur" });
        await expect(d.getByText("Atiende: Centro, Mixco")).toBeVisible();
        await d.getByLabel("Teléfono", { exact: true }).fill("llámame");
        await d.getByLabel("Habilidades", { exact: true }).click();
        await expect(d.getByText("Usa solo dígitos, espacios, +, -, paréntesis y puntos")).toBeVisible();
        await expect(crear).toBeDisabled();
        await d.getByLabel("Teléfono", { exact: true }).fill("+502 5555-1234");
        await d.getByLabel("Habilidades", { exact: true }).fill("Fibra, altura");
        await expect(crear).toBeEnabled();
        await captura(page, info, "54-tecnico-nuevo");

        // Salir con cambios no sale (la isla se sacude); «Descartar» vuelve a la lista sin crear.
        await salidaBloqueada(page, () => migas(page).getByRole("link", { name: "Técnicos" }).click());
        await botonIsla(page, "Descartar").click();
        await expect(page).toHaveURL(/\/tecnicos$/);
        expect(api.peticiones.some((p) => p.ruta === "/api/v1/tecnicos" && p.metodo === "POST")).toBe(false);

        // Sin cambios, salir sale sin más (y no hay isla).
        await page.getByRole("link", { name: "Nuevo técnico" }).click();
        await expect(d).toBeVisible();
        await migas(page).getByRole("link", { name: "Técnicos" }).click();
        await expect(islaDinamica(page)).toHaveCount(0);
        await expect(page).toHaveURL(/\/tecnicos$/);

        await page.getByRole("link", { name: "Nuevo técnico" }).click();
        await elegirOpcion(d.getByLabel("Usuario", { exact: true }), { label: "Pablo Xol · pablo@iris.test" });
        await elegirOpcion(d.getByLabel("Cuadrilla", { exact: true }), { label: "Cuadrilla Sur" });
        await d.getByLabel("Teléfono", { exact: true }).fill("+502 5555-1234");
        await d.getByLabel("Habilidades", { exact: true }).fill("Fibra, altura");
        await crear.click();
        await expect(d).toHaveCount(0);
        const post = ultima(api, "/api/v1/tecnicos", "POST");
        expect(post?.cuerpo).toEqual({ usuarioId: 14, cuadrillaId: 2, habilidades: ["altura", "fibra"], telefono: "+502 5555-1234" });
        expect(post?.idempotencia).toBeTruthy();
        // Aviso y ficha del técnico nuevo.
        await expect(page.getByRole("alertdialog").filter({ hasText: "Técnico Pablo Xol creado" })).toBeVisible();
        await expect(page.getByRole("heading", { name: "Pablo Xol" })).toBeVisible();
        await expect(page.getByText("+502 5555-1234")).toBeVisible();
    });

    test("editar, desactivar y la ficha con turnos y ausencias", async ({ page, context, baseURL }, info) => {
        // Recorre varias pantallas con listas, fechas y horas de HeroUI (abrir, elegir, cerrar): más tiempo.
        test.slow();
        const api = await simularApi(page, { despacho: true });
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/tecnicos");
        const lucia = page.locator('[data-tecnico="21"]');
        await lucia.getByRole("link", { name: "Editar a Lucía Ramírez" }).click();
        await expect(page).toHaveURL(/\/tecnicos\/21\/editar\?desde=lista$/);
        const d = pantalla(page, "Editar a Lucía Ramírez");
        const guardar = botonIsla(page, "Guardar cambios");
        await expect(islaDinamica(page)).toHaveCount(0);
        await d.getByLabel("Teléfono", { exact: true }).fill("4444 0000");
        await guardar.click();
        await expect(d).toHaveCount(0);
        await expect.poll(() => ultima(api, "/api/v1/tecnicos/21/editar", "POST")?.cuerpo).toEqual({ version: 1, cuadrillaId: 1, telefono: "4444 0000", habilidades: ["fibra"] });
        // Al guardar, la ficha del técnico.
        await expect(page).toHaveURL(/\/tecnicos\/21$/);
        await expect(page.getByText("4444 0000")).toBeVisible();
        await page.goto("/tecnicos");
        await expect(lucia).toContainText("4444 0000");

        // Desactivar pide confirmación y manda la versión.
        await page.locator('[data-tecnico="22"]').getByRole("button", { name: "Desactivar Jorge Méndez" }).click();
        await expect(confirmacion(page)).toContainText("Deja de ser asignable");
        // Nivel 2: desactivar algo con historial pide el motivo (queda en la auditoría).
        await expect(confirmacion(page).getByRole("button", { name: "Desactivar" })).toBeDisabled();
        await confirmacion(page).getByRole("textbox", { name: "Motivo" }).fill("Dejó la empresa");
        await confirmacion(page).getByRole("button", { name: "Desactivar" }).click();
        await expect(confirmacion(page)).toHaveCount(0);
        expect(ultima(api, "/api/v1/tecnicos/22/desactivar", "POST")?.cuerpo).toEqual({ version: 1, motivo: "Dejó la empresa" });
        await expect(page.locator('[data-tecnico="22"]')).toHaveCount(0);
        await page.getByRole("radio", { name: "Inactivos" }).click();
        await expect(page.locator('[data-tecnico="22"]')).toContainText("Inactivo");

        // Ficha: turnos.
        await page.goto("/tecnicos/21");
        await expect(page.getByRole("heading", { name: "Lucía Ramírez" })).toBeVisible();
        await pestana(page, "Agenda");
        await expect(page).toHaveURL(/\/tecnicos\/21\?pestana=agenda$/);
        await expect(page.getByRole("list", { name: "Turnos" })).toContainText("Lunes");
        await sinDesborde(page);
        await captura(page, info, "55-ficha-tecnico");
        await page.getByRole("button", { name: "Editar turnos" }).click();
        const t = dialogo(page);
        await t.getByRole("button", { name: "Lunes a viernes, 08:00–17:00" }).click();
        await t.getByRole("button", { name: "Agregar turno" }).click();
        const guardarTurnos = t.getByRole("button", { name: "Guardar turnos" });
        await expect(t.getByText("Elige el día")).toBeVisible();
        await expect(guardarTurnos).toBeDisabled();
        await elegirOpcion(t.locator('[data-turno="5"]').getByLabel("Día"), { label: "Lunes" });
        await expect(t.getByText("Se cruza con otro turno del lunes")).toBeVisible();
        await expect(guardarTurnos).toBeDisabled();
        await elegirOpcion(t.locator('[data-turno="5"]').getByLabel("Día"), { label: "Sábado" });
        // Las horas de los turnos son `CampoHora` (TimeField), no un texto «08:00».
        await escribirHora(t.locator('[data-turno="5"]'), "Hasta", "12:00");
        await expect(guardarTurnos).toBeEnabled();
        await captura(page, info, "56-turnos");
        await guardarTurnos.click();
        await expect(dialogo(page)).toHaveCount(0);
        const turnos = (ultima(api, "/api/v1/tecnicos/21/turnos", "POST")?.cuerpo as { turnos: unknown[]; version: number }) ?? { turnos: [], version: 0 };
        expect(turnos.version).toBe(2);
        expect(turnos.turnos).toHaveLength(6);
        expect(turnos.turnos.at(-1)).toEqual({ dia: 6, inicio: "08:00", fin: "12:00" });
        await expect(page.getByRole("list", { name: "Turnos" })).toContainText("Sábado");

        // Ausencia: sin motivo no se registra; las citas que caen dentro se listan.
        await pestana(page, "Ausencias");
        await page.getByRole("link", { name: "Registrar ausencia" }).click();
        await expect(page).toHaveURL(/\/tecnicos\/21\/ausencias\/nueva$/);
        const a = pantalla(page, "Ausencia de Lucía Ramírez");
        const registrar = botonIsla(page, "Registrar ausencia");
        // Sin tocar nada no hay isla; el motivo que falta se dice junto al campo.
        await expect(islaDinamica(page)).toHaveCount(0);
        await expect(a.getByText("Elige el motivo de la ausencia")).toBeVisible();
        await elegirOpcion(a.getByLabel("Motivo", { exact: true }), { label: "Enfermedad" });
        await expect(registrar).toBeEnabled();
        await captura(page, info, "57-ausencia");
        await registrar.click();
        const hoy = hoyGt();
        // La petición sale tras el clic: se espera a que llegue en lugar de leerla en el acto.
        await expect
            .poll(() => ultima(api, "/api/v1/tecnicos/21/ausencias", "POST")?.cuerpo)
            .toEqual({ motivo: "enfermedad", inicio: utc(hoy, "00:00"), fin: new Date(Date.parse(utc(hoy, "00:00")) + 86_400_000).toISOString().replace(".000Z", "Z") });
        await expect(page.getByTestId("ausencia-conflictos")).toContainText("OT-000003");
        await page.getByTestId("ausencia-conflictos").getByRole("button", { name: "Entendido" }).click();
        // De vuelta en la ficha, en la pestaña «Ausencias».
        await expect(page).toHaveURL(/\/tecnicos\/21\?pestana=ausencias$/);
        const fila = page.locator("[data-ausencia]").filter({ hasText: "Enfermedad" });
        await expect(fila).toBeVisible();

        // Anular la ausencia.
        await fila.getByRole("button", { name: /Anular la ausencia/ }).click();
        await confirmacion(page).getByRole("button", { name: "Anular ausencia" }).click();
        await expect(page.locator("[data-ausencia]").filter({ hasText: "Enfermedad" })).toHaveCount(0);
    });

    test("un 409 al editar se explica y «Recargar» toma la versión nueva", async ({ page, context, baseURL }) => {
        const api = await simularApi(page, { despacho: true });
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/tecnicos");
        await page.locator('[data-tecnico="21"]').getByRole("link", { name: "Editar a Lucía Ramírez" }).click();
        const d = pantalla(page, "Editar a Lucía Ramírez");
        await d.getByLabel("Teléfono", { exact: true }).fill("4444 0000");
        api.equipo.cambiarVersionTecnico(21);
        await guardarIsla(page).click();
        await expect(d.getByText("Alguien más cambió esta ficha")).toBeVisible();
        await d.getByRole("button", { name: "Recargar" }).click();
        await expect(d.getByText("Alguien más cambió esta ficha")).toHaveCount(0);
        await expect(d.getByLabel("Teléfono", { exact: true })).toHaveValue("4444 0000");
        await guardarIsla(page).click();
        await expect(d).toHaveCount(0);
        expect((ultima(api, "/api/v1/tecnicos/21/editar", "POST")?.cuerpo as { version: number }).version).toBe(2);
    });

    test("permisos: despacho ve Técnicos sin alta; con solo agenda.ver no hay menú ni pantalla", async ({ page, context, baseURL }) => {
        await simularApi(page, { despacho: true });
        await conSesion(context, baseURL ?? "", DESPACHO.correo);
        await page.goto("/tecnicos");
        await expect(page.getByRole("heading", { name: "Técnicos", exact: true })).toBeVisible();
        await expect(page.getByRole("link", { name: "Nuevo técnico" })).toHaveCount(0);
        await expect(page.getByRole("link", { name: /^Editar a/ })).toHaveCount(0);
        await expect(page.getByRole("link", { name: "Cuadrillas" })).toHaveCount(0);

        await context.clearCookies();
        await conSesion(context, baseURL ?? "", CONSULTA.correo);
        await page.goto("/");
        await expect(await enlaceMenu(page, /^Agenda/)).toBeVisible();
        await sinEntradas(page, [/^Técnicos/]);
        await page.goto("/tecnicos");
        await expect(page.getByText("No tienes permiso para ver esta sección")).toBeVisible();
    });
});

test.describe("cuadrillas y zonas", () => {
    test("crear una zona local, una cuadrilla que la atiende y desactivarla", async ({ page, context, baseURL }, info) => {
        const api = await simularApi(page, { despacho: true });
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/administracion");
        await listaAjustes(page).getByRole("link", { name: /Zonas/ }).click();
        await expect(page.getByRole("heading", { name: "Zonas", exact: true })).toBeVisible();
        await page.getByRole("button", { name: "Nueva zona" }).click();
        const z = dialogo(page);
        await expect(z.getByRole("button", { name: "Crear zona" })).toBeDisabled();
        await z.getByLabel("Nombre", { exact: true }).fill("Villa Nueva");
        await z.getByRole("button", { name: "Crear zona" }).click();
        await expect(page.locator("[data-zona]").filter({ hasText: "Villa Nueva" })).toContainText("Local");
        await sinDesborde(page);
        await captura(page, info, "58-zonas");

        await page.goto("/administracion/cuadrillas");
        await page.getByRole("button", { name: "Nueva cuadrilla" }).click();
        const c = dialogo(page);
        await c.getByLabel("Nombre", { exact: true }).fill("Cuadrilla Oeste");
        await c.getByLabel("Villa Nueva").check();
        await c.getByLabel("Mixco").check();
        await captura(page, info, "59-cuadrilla-nueva");
        await c.getByRole("button", { name: "Crear cuadrilla" }).click();
        await expect(dialogo(page)).toHaveCount(0);
        const zona = api.equipo.zonas.find((x) => x.nombre === "Villa Nueva");
        expect(ultima(api, "/api/v1/cuadrillas", "POST")?.cuerpo).toEqual({ nombre: "Cuadrilla Oeste", zonaIds: [5, zona?.id] });
        const tarjeta = page.locator("[data-cuadrilla]").filter({ hasText: "Cuadrilla Oeste" });
        await expect(tarjeta).toContainText("Atiende: Mixco, Villa Nueva");

        await tarjeta.getByRole("button", { name: "Desactivar Cuadrilla Oeste" }).click();
        await confirmacion(page).getByRole("textbox", { name: "Motivo" }).fill("Se juntó con la Cuadrilla Norte");
        await confirmacion(page).getByRole("button", { name: "Desactivar" }).click();
        await expect(tarjeta).toContainText("Inactiva");
    });
});
