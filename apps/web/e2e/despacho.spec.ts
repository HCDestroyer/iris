import path from "node:path";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { ADMIN, ASIGNADOR, CONSULTA, LECTOR, conSesion, simularApi, type ApiFalsa } from "./api-falsa";
import { avisoError, enlaceMenu } from "./ayudas";
import { JORGE, LUCIA, ROSA } from "./datos-agenda";
import { simularTeselas } from "./teselas";
import { abrirOpciones, cerrarOpciones, elegirOpcion, escribirHora, esperarOpcion, esperarValorCampo } from "./controles";
import { elegirHora, elegirTecnico, panelProgramar } from "./programar";

const carpeta = process.env.IRIS_CAPTURAS ?? path.join("test-results", "capturas");
const captura = (page: Page, info: TestInfo, que: string) => page.screenshot({ path: path.join(carpeta, `${que}-${info.project.name}.png`), fullPage: true });

const enTelefono = (info: TestInfo) => info.project.name.startsWith("telefono");
const hoyGt = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Guatemala" }).format(new Date());
/** Día y hora de Guatemala (UTC−6) → ISO UTC. */
const utc = (dia: string, hora: string) => new Date(Date.parse(`${dia}T${hora}:00Z`) + 6 * 3_600_000).toISOString().replace(".000Z", "Z");

const cita = (page: Page, numero: string) => page.locator(`[data-cita="${numero}"]`).filter({ visible: true });
const fila = (page: Page, usuarioId: number) => page.locator(`[data-fila-tecnico="${usuarioId}"]`).filter({ visible: true });
const dialogo = (page: Page) => page.getByRole("dialog");
const ultima = (api: ApiFalsa, ruta: string, metodo = "GET") => api.peticiones.filter((p) => p.ruta === ruta && p.metodo === metodo).at(-1);

/** Sin desbordamiento horizontal de la página (390 px en teléfono). */
async function sinDesborde(page: Page) {
    const ancho = page.viewportSize()?.width ?? 0;
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(ancho);
}

/** Horario de la vista de día del escenario (06:00–20:00) → x dentro de la línea del técnico. */
async function soltarEn(page: Page, origen: ReturnType<typeof cita>, usuarioId: number, hora: string) {
    const pista = page.locator(`[data-pista="${usuarioId}"]`).filter({ visible: true });
    const caja = await pista.boundingBox();
    if (!caja) throw new Error("sin línea del técnico");
    const [h, m] = hora.split(":").map(Number);
    const x = (((h ?? 0) * 60 + (m ?? 0) - 360) / 840) * caja.width;
    await origen.dragTo(pista, { targetPosition: { x, y: 10 } });
}

/** Abre «Reprogramar visita» de una cita: en escritorio el bloque, en teléfono el botón de la lista. */
async function abrirMover(page: Page, info: TestInfo, numero: string) {
    if (enTelefono(info)) {
        await page.getByRole("button", { name: `Reprogramar ${numero}` }).click();
    } else {
        await cita(page, numero).click();
    }
    await expect(panelProgramar(page)).toBeVisible();
}

/** La hora elegida en el panel: la franja marcada o la escrita en «Otra hora». */
async function esperarHora(panel: ReturnType<typeof panelProgramar>, hora: string) {
    const franja = panel.getByRole("radiogroup", { name: "Hora" }).getByRole("radio", { name: hora, exact: true });
    if ((await franja.count()) > 0 && (await franja.isChecked())) return;
    await esperarValorCampo(panel, /^(Otra hora|Hora)$/, hora);
}

/** El aviso emergente tras guardar (el mismo texto en todas las pantallas). */
const aviso = (page: Page, texto: string | RegExp) => page.getByText(texto).first();

/**
 * Fija la hora de la página (Guatemala) en el día de hoy: la agenda no depende de cuándo corra la
 * prueba. Por defecto, 10:30, con la línea de «ahora» encima de OT-000003 (10:00–11:00): las
 * pruebas que la tocan o arrastran demuestran que la línea no se queda con el clic.
 */
async function fijarHora(page: Page, hora = "10:30") {
    await page.clock.setFixedTime(new Date(utc(hoyGt(), hora)));
}

async function entrarAgenda(page: Page, baseURL: string | undefined, correo = ADMIN.correo) {
    await fijarHora(page);
    await page.context().clearCookies();
    await conSesion(page.context(), baseURL ?? "", correo);
    await page.goto("/agenda?vista=dia");
    await expect(cita(page, "OT-000003")).toBeVisible();
}

test.describe("agenda", () => {
    test("menú → calendario del día con citas, ventana, ausencia y órdenes sin programar", async ({ page, context, baseURL }, info) => {
        const api = await simularApi(page, { despacho: true });
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/");
        const agenda = await enlaceMenu(page, /^Agenda$/);
        await expect(agenda).toBeVisible();
        await agenda.click();
        await expect(page).toHaveURL(/\/agenda$/);
        await expect(page.getByRole("heading", { name: "Agenda" })).toBeVisible();

        // Abre en el mes; tocar hoy muestra su resumen y «Abrir el día» abre el detalle.
        const hoy = hoyGt();
        await expect(page.getByRole("radio", { name: "Mes" })).toBeChecked();
        // En la cuadrícula el día es un botón; en el teléfono, una fila cuyo botón principal es el primero.
        const diaHoy = page.locator(`[data-dia="${hoy}"]`).filter({ visible: true });
        await ((page.viewportSize()?.width ?? 1280) < 640 ? diaHoy.locator("button").first() : diaHoy).click();
        await page.getByRole("dialog", { name: /^Vista rápida: / }).getByRole("button", { name: "Abrir el día" }).click();
        await expect(page).toHaveURL(/vista=dia/);
        await expect(cita(page, "OT-000003")).toBeVisible();
        const consulta = ultima(api, "/api/v1/agenda")?.query;
        expect(consulta?.get("desde")).toBe(utc(hoy, "00:00"));
        expect(consulta?.get("hasta")).toBe(new Date(Date.parse(utc(hoy, "00:00")) + 86_400_000).toISOString().replace(".000Z", "Z"));

        await expect(fila(page, LUCIA)).toContainText("Lucía Ramírez");
        await expect(fila(page, LUCIA)).toContainText("Cuadrilla Norte");
        for (const n of ["OT-000001", "OT-000003", "OT-000004", "OT-000005", "OT-000006"]) {
            await expect(fila(page, LUCIA).locator(`[data-cita="${n}"]`).filter({ visible: true })).toBeVisible();
        }
        await expect(cita(page, "OT-000004")).toContainText("En camino");
        await expect(cita(page, "OT-000004")).toHaveAttribute("data-estado", "en_camino");
        if (enTelefono(info)) await expect(cita(page, "OT-000001")).toContainText("llegó 08:30");
        else await expect(cita(page, "OT-000001")).toHaveAttribute("title", /llegó 08:30/);
        await expect(fila(page, JORGE).locator('[data-cita="OT-000040"]').filter({ visible: true })).toBeVisible();
        await expect(fila(page, ROSA)).toContainText("Vacaciones");
        if (enTelefono(info)) {
            await expect(cita(page, "OT-000040")).toContainText("ventana 13:00–16:00");
        } else {
            await expect(page.locator('[data-ventana="OT-000040"]')).toBeVisible();
            await expect(cita(page, "OT-000040")).toHaveAttribute("title", /ventana 13:00–16:00/);
        }
        // En sitio y cerradas no se mueven: enlazan a la orden.
        if (!enTelefono(info)) {
            await expect(cita(page, "OT-000005")).toHaveAttribute("href", "/ordenes/5");
            await expect(cita(page, "OT-000003")).toHaveAttribute("draggable", "true");
        }

        const bandeja = page.getByTestId("sin-programar");
        await expect(bandeja.locator('[data-sin-programar="OT-000002"]')).toBeVisible();
        await expect(bandeja.locator("[data-sin-programar]")).toHaveCount(9);
        await bandeja.getByRole("button", { name: /^Ver las \d+$/ }).click();
        await expect(bandeja.locator("[data-sin-programar]")).not.toHaveCount(9);
        // La bandeja lee las dos situaciones con el mismo filtro que Inicio y el Mapa, y las cuenta.
        const situaciones = api.peticiones.filter((p) => p.ruta === "/api/v1/ordenes").map((p) => p.query.get("situacion"));
        expect(situaciones).toEqual(expect.arrayContaining(["sin_tecnico", "asignada_sin_fecha"]));
        await expect(bandeja.locator('[data-contador-situacion="sin_tecnico"]')).toBeVisible();
        await expect(bandeja.locator('[data-contador-situacion="asignada_sin_fecha"]')).toBeVisible();
        await expect(bandeja.locator('[data-sin-programar="OT-000002"] [data-situacion="sin_tecnico"]')).toBeVisible();
        // La tarea de Jorge se ve como un bloque gris «Tarea del técnico».
        await expect(fila(page, JORGE).locator("[data-tarea]").filter({ visible: true })).toContainText("Tarea del técnico");
        await sinDesborde(page);
        await captura(page, info, "40-agenda-dia");
    });

    test("semana desde el lunes y filtros por cuadrilla y zona", async ({ page, baseURL }, info) => {
        const api = await simularApi(page, { despacho: true });
        await entrarAgenda(page, baseURL);
        await page.getByRole("radio", { name: "Semana" }).click();
        const hoy = hoyGt();
        const semana = new Date(`${hoy}T00:00:00Z`).getUTCDay();
        const lunes = new Date(Date.parse(`${hoy}T00:00:00Z`) - ((semana + 6) % 7) * 86_400_000).toISOString().slice(0, 10);
        // Se espera la consulta de 7 días: un lunes la del día también empieza en `lunes`.
        await expect
            .poll(() => {
                const q = ultima(api, "/api/v1/agenda")?.query;
                return Date.parse(q?.get("hasta") ?? "") - Date.parse(q?.get("desde") ?? "");
            })
            .toBe(7 * 86_400_000);
        expect(ultima(api, "/api/v1/agenda")?.query.get("desde")).toBe(utc(lunes, "00:00"));
        await expect(page.getByRole("heading", { name: /^Semana del/ })).toBeVisible();
        await expect(cita(page, "OT-000003")).toBeVisible();
        await captura(page, info, "41-agenda-semana");

        await elegirOpcion(page.getByLabel("Cuadrilla"), { label: "Cuadrilla Sur" });
        await expect.poll(() => ultima(api, "/api/v1/agenda")?.query.get("cuadrillaId")).toBe("2");
        expect(ultima(api, "/api/v1/tecnicos")?.query.get("cuadrillaId")).toBe("2");
        await expect(fila(page, ROSA).first()).toBeVisible();
        await expect(fila(page, LUCIA)).toHaveCount(0);
        await expect(cita(page, "OT-000003")).toHaveCount(0);

        await elegirOpcion(page.getByLabel("Cuadrilla"), { label: "Todas" });
        await elegirOpcion(page.getByLabel("Zona"), { label: "Mixco" });
        await expect.poll(() => ultima(api, "/api/v1/agenda")?.query.get("zonaId")).toBe("5");
        expect(ultima(api, "/api/v1/agenda")?.query.get("cuadrillaId")).toBeNull();
        await expect(page.getByText("No hay técnicos en este filtro")).toHaveCount(0);
        await expect(cita(page, "OT-000003")).toHaveCount(0);
    });

    test("la línea de «ahora» sobre una cita no se queda con el clic ni con el arrastre", async ({ page, baseURL }, info) => {
        test.skip(enTelefono(info), "En el teléfono la agenda es una lista: no hay línea de tiempo");
        await simularApi(page, { despacho: true });
        await entrarAgenda(page, baseURL);
        // A las 10:30 la línea cruza OT-000003 (10:00–11:00).
        const linea = page.locator("[data-ahora]").filter({ visible: true }).first();
        const cajaLinea = await linea.boundingBox();
        const cajaCita = await cita(page, "OT-000003").boundingBox();
        if (!cajaLinea || !cajaCita) throw new Error("sin línea o sin cita");
        expect(cajaLinea.x).toBeGreaterThan(cajaCita.x);
        expect(cajaLinea.x).toBeLessThan(cajaCita.x + cajaCita.width);
        await expect(linea).toHaveCSS("pointer-events", "none");
        // Clic justo sobre la línea: abre la cita en «Reprogramar visita».
        await page.mouse.click(cajaLinea.x + cajaLinea.width / 2, cajaCita.y + cajaCita.height / 2);
        await expect(page.getByRole("dialog", { name: "Reprogramar visita" })).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(dialogo(page)).toHaveCount(0);
        // Arrastrar desde la línea: se mueve la cita (el panel abre con el destino puesto).
        const pista = page.locator(`[data-pista="${JORGE}"]`).filter({ visible: true });
        await cita(page, "OT-000003").dragTo(pista, {
            sourcePosition: { x: cajaLinea.x + cajaLinea.width / 2 - cajaCita.x, y: cajaCita.height / 2 },
            targetPosition: { x: ((15 * 60 - 360) / 840) * ((await pista.boundingBox())?.width ?? 0), y: 10 },
        });
        await expect(panelProgramar(page)).toBeVisible();
        await esperarHora(panelProgramar(page), "15:00");
    });

    test("arrastrar (o «Reprogramar» en el teléfono) abre el mismo panel con otro técnico y hora, con version", async ({ page, baseURL }, info) => {
        const api = await simularApi(page, { despacho: true });
        await entrarAgenda(page, baseURL);
        const hoy = hoyGt();
        const d = panelProgramar(page);
        if (enTelefono(info)) {
            await abrirMover(page, info, "OT-000003");
            await elegirTecnico(d, "Jorge Méndez");
            await elegirHora(d, "15:00");
        } else {
            await soltarEn(page, cita(page, "OT-000003"), JORGE, "15:00");
            await expect(d).toBeVisible();
            await esperarOpcion(d.getByLabel("Técnico", { exact: true }), String(JORGE));
            await esperarHora(d, "15:00");
            await esperarValorCampo(d, "Día", hoy);
        }
        await expect(page.getByRole("dialog", { name: "Reprogramar visita" })).toBeVisible();
        // Las horas que se ofrecen son los huecos libres de Jorge (su tarea de 16:00 los acorta).
        await expect(d.getByRole("radiogroup", { name: "Hora" }).getByRole("radio", { name: "15:00", exact: true })).toBeVisible();
        await expect(d.getByRole("radiogroup", { name: "Hora" }).getByRole("radio", { name: "15:30", exact: true })).toHaveCount(0);
        const asignables = ultima(api, "/api/v1/tecnicos/asignables")?.query;
        expect(asignables?.get("fecha")).toBe(hoy);
        expect(asignables?.get("tipo")).toBe("retiro");
        expect(asignables?.get("zonaId")).toBe("4");
        expect(asignables?.get("ordenId")).toBe("3");

        await d.getByRole("button", { name: "Reprogramar", exact: true }).click();
        await expect(d.getByText("Escribe el motivo")).toBeVisible();
        await d.getByLabel("Motivo", { exact: true }).fill("Lucía no llega a tiempo");
        await captura(page, info, "42-programar-visita");
        await d.getByRole("button", { name: "Reprogramar", exact: true }).click();
        await expect(aviso(page, /^Orden OT-000003 reprogramada: Jorge Méndez, .* 15:00$/)).toBeVisible();
        await expect(page.getByTestId("movida")).toHaveCount(0);
        const post = ultima(api, "/api/v1/ordenes/3/reprogramar", "POST");
        expect(post?.cuerpo).toEqual({ version: 3, tecnicoId: JORGE, inicio: utc(hoy, "15:00"), fin: utc(hoy, "16:00"), motivo: "Lucía no llega a tiempo" });
        expect(post?.idempotencia).toBeTruthy();
        await expect(fila(page, JORGE).locator('[data-cita="OT-000003"]').filter({ visible: true })).toBeVisible();
        await expect(fila(page, LUCIA).locator('[data-cita="OT-000003"]').filter({ visible: true })).toHaveCount(0);
    });

    test("técnicos de asignables (los no disponibles al final, con su motivo) y el 422 de la API sin perder lo elegido", async ({ page, baseURL }, info) => {
        const api = await simularApi(page, { despacho: true });
        await entrarAgenda(page, baseURL);
        await abrirMover(page, info, "OT-000003");
        const d = panelProgramar(page);
        const enviar = d.getByRole("button", { name: "Reprogramar", exact: true });
        await d.getByLabel("Motivo", { exact: true }).fill("Pedido del cliente");

        const tecnicos = await abrirOpciones(d.getByLabel("Técnico", { exact: true }));
        await expect(tecnicos.getByRole("option").last()).toContainText("Rosa Ajú · Está ausente ese día");
        await expect(tecnicos.locator(`[role="option"][data-valor="${JORGE}"]`)).toContainText(/Jorge Méndez · libre \d+ h/);
        await cerrarOpciones(page);
        await elegirOpcion(d.getByLabel("Técnico", { exact: true }), String(ROSA));
        await expect(d.getByText("No está disponible ese día: elige otro técnico u otro día")).toBeVisible();

        await elegirTecnico(d, "Jorge Méndez");
        // «Otra hora» encima de su tarea (16:00–16:30): advierte con sus tramos libres, sin bloquear.
        await elegirHora(d, "15:30");
        await expect(d.getByTestId("advertencia-hora")).toContainText("Esa hora no está libre para Jorge Méndez (60 min). Libre: ");
        await expect(d.getByTestId("advertencia-hora")).toContainText("15:00–16:00");
        await expect(enviar).toBeEnabled();
        await elegirHora(d, "15:00");
        await expect(d.getByTestId("advertencia-hora")).toHaveCount(0);
        await captura(page, info, "43-programar-franjas");
        api.responderProblema(
            "/api/v1/ordenes/3/reprogramar",
            { type: "urn:iris:problema:capacidad_excedida", title: "Capacidad excedida", status: 422, detail: "Jorge Méndez ya tiene 6 retiros ese día (máximo 6)" },
            1,
        );
        await enviar.click();
        await expect(d.getByRole("alert")).toContainText("No se pudo guardar");
        await expect(d.getByRole("alert")).toContainText("Jorge Méndez ya tiene 6 retiros ese día (máximo 6)");
        await esperarOpcion(d.getByLabel("Técnico", { exact: true }), String(JORGE));
        await esperarHora(d, "15:00");
        await expect(d.getByLabel("Motivo", { exact: true })).toHaveValue("Pedido del cliente");
        await captura(page, info, "44-programar-422");
        const primera = ultima(api, "/api/v1/ordenes/3/reprogramar", "POST")?.idempotencia;

        await enviar.click();
        await expect(aviso(page, /^Orden OT-000003 reprogramada/)).toBeVisible();
        const segunda = ultima(api, "/api/v1/ordenes/3/reprogramar", "POST")?.idempotencia;
        expect(segunda).toBeTruthy();
        expect(segunda).not.toBe(primera);
    });

    test("un 422 de la agenda (fuera de turno) y un 409 se explican; «Recargar» trae la versión nueva", async ({ page, baseURL }, info) => {
        const api = await simularApi(page, { despacho: true });
        await entrarAgenda(page, baseURL);
        // La disponibilidad no se pudo leer: se escribe la hora y la API decide.
        api.responderProblema("/api/v1/tecnicos/asignables", { type: "urn:iris:problema:error_interno", title: "Error interno", status: 500 }, 1);
        await abrirMover(page, info, "OT-000003");
        const d = panelProgramar(page);
        await expect(d.getByText("No se pudo comprobar la disponibilidad")).toBeVisible();
        // Sin la lista del día, el técnico se elige de los usuarios con rol técnico.
        const respaldo = await abrirOpciones(d.getByLabel("Técnico", { exact: true }));
        await expect(respaldo.locator(`[role="option"][data-valor="${LUCIA}"]`)).toHaveText("Lucía Ramírez");
        await cerrarOpciones(page);
        await d.getByLabel("Motivo", { exact: true }).fill("Reacomodo de ruta");
        await escribirHora(d, "Hora", "18:00");
        await d.getByRole("button", { name: "Reprogramar", exact: true }).click();
        await expect(d.getByRole("alert")).toContainText("La visita (18:00–19:00) queda fuera del turno de Lucía Ramírez (07:00–17:00)");
        await esperarHora(d, "18:00");
        await d.getByRole("button", { name: "Reintentar" }).click();
        await expect(d.getByRole("radiogroup", { name: "Hora" })).toBeVisible();

        await elegirHora(d, "15:00");
        api.cambiarVersionOrden(3);
        await d.getByRole("button", { name: "Reprogramar", exact: true }).click();
        await expect(d.getByText("Alguien más cambió esta orden")).toBeVisible();
        await expect(d.getByRole("button", { name: "Reprogramar", exact: true })).toBeDisabled();
        await captura(page, info, "45-programar-409");
        await d.getByRole("button", { name: "Recargar" }).click();
        await expect(d.getByText("Alguien más cambió esta orden")).toHaveCount(0);
        await expect(d.getByLabel("Motivo", { exact: true })).toHaveValue("Reacomodo de ruta");
        await d.getByRole("button", { name: "Reprogramar", exact: true }).click();
        await expect(aviso(page, /^Orden OT-000003 reprogramada/)).toBeVisible();
        const posts = api.peticiones.filter((p) => p.ruta === "/api/v1/ordenes/3/reprogramar" && p.metodo === "POST");
        expect((posts.at(-2)?.cuerpo as { version: number }).version).toBe(3);
        expect((posts.at(-1)?.cuerpo as { version: number }).version).toBe(4);
    });

    test("programar una pendiente de la bandeja y dejar otra para el técnico, sin fecha", async ({ page, baseURL }, info) => {
        const api = await simularApi(page, { despacho: true });
        await entrarAgenda(page, baseURL);
        const hoy = hoyGt();
        const bandeja = page.getByTestId("sin-programar");
        const d = panelProgramar(page);
        if (enTelefono(info)) {
            await bandeja.getByRole("button", { name: "Programar OT-000002" }).click();
            await elegirTecnico(d, "Lucía Ramírez");
            await elegirHora(d, "15:00");
        } else {
            await soltarEn(page, bandeja.locator('[data-sin-programar="OT-000002"]'), LUCIA, "15:00");
            await esperarOpcion(d.getByLabel("Técnico", { exact: true }), String(LUCIA));
            await esperarHora(d, "15:00");
        }
        await expect(page.getByRole("dialog", { name: "Programar visita" })).toBeVisible();
        await expect(d.getByLabel("Motivo", { exact: true })).toHaveCount(0);
        await d.getByRole("button", { name: "Programar", exact: true }).click();
        await expect(aviso(page, /^Orden OT-000002 programada: Lucía Ramírez, .* 15:00$/)).toBeVisible();
        expect(ultima(api, "/api/v1/ordenes/2/programar", "POST")?.cuerpo).toEqual({ version: 1, tecnicoId: LUCIA, inicio: utc(hoy, "15:00") });
        await expect(fila(page, LUCIA).locator('[data-cita="OT-000002"]').filter({ visible: true })).toBeVisible();
        await expect(bandeja.locator('[data-sin-programar="OT-000002"]')).toHaveCount(0);

        if (enTelefono(info)) {
            await bandeja.getByRole("button", { name: "Programar OT-000010" }).click();
            await d.getByLabel("Dejar para el técnico, sin fecha todavía").check({ force: true });
            await elegirTecnico(d, "Jorge Méndez");
        } else {
            // Soltar en el nombre del técnico: «Dejar para el técnico, sin fecha todavía».
            await bandeja.locator('[data-sin-programar="OT-000010"]').dragTo(page.locator(`[data-cabecera-tecnico="${JORGE}"]`).filter({ visible: true }));
            await expect(d.getByLabel("Dejar para el técnico, sin fecha todavía")).toBeChecked();
            await esperarOpcion(d.getByLabel("Técnico", { exact: true }), String(JORGE));
        }
        await expect(d.getByRole("radiogroup", { name: "Hora" })).toHaveCount(0);
        await d.getByRole("button", { name: "Asignar sin fecha" }).click();
        await expect(aviso(page, "Orden OT-000010 asignada: Jorge Méndez, sin fecha")).toBeVisible();
        // Nunca se manda la cuadrilla: la pone la API (la del técnico).
        expect(ultima(api, "/api/v1/ordenes/10/asignar", "POST")?.cuerpo).toEqual({ version: 1, tecnicoId: JORGE });
    });

    test("un hueco del calendario: agendar una tarea para el técnico o programar una orden ahí", async ({ page, baseURL }, info) => {
        const api = await simularApi(page, { despacho: true });
        await entrarAgenda(page, baseURL);
        const hoy = hoyGt();
        if (enTelefono(info)) {
            await page.getByRole("button", { name: new RegExp(`^Agendar con Lucía Ramírez`) }).click();
        } else {
            const pista = page.locator(`[data-pista="${LUCIA}"]`).filter({ visible: true });
            const caja = await pista.boundingBox();
            if (!caja) throw new Error("sin línea de Lucía");
            await pista.click({ position: { x: ((16 * 60 - 360) / 840) * caja.width, y: caja.height - 3 } });
        }
        const menu = page.getByTestId("menu-hueco");
        await expect(menu).toContainText("Lucía Ramírez");
        await menu.getByRole("button", { name: "Agendar tarea para el técnico" }).click();
        const tarea = page.getByTestId("agendar-tarea");
        await tarea.getByLabel("Qué hará").fill("Revisar herramienta");
        if (enTelefono(info)) await escribirHora(tarea, "Hora", "16:00");
        else await esperarValorCampo(tarea, "Hora", "16:00");
        await tarea.getByRole("button", { name: "Agendar tarea" }).click();
        await expect(aviso(page, /^Tarea agendada: Lucía Ramírez, .* 16:00$/)).toBeVisible();
        const post = ultima(api, "/api/v1/agenda/tareas", "POST");
        expect(post?.cuerpo).toMatchObject({ tecnicoId: LUCIA, que: "Revisar herramienta", inicio: utc(hoy, "16:00"), duracionMin: 30 });
        await expect(fila(page, LUCIA).locator("[data-tarea]").filter({ visible: true })).toContainText("Revisar herramienta");

        // «Programar una orden aquí»: el mismo panel, con el técnico y el día puestos; la orden se elige ahí.
        if (enTelefono(info)) {
            await page.getByRole("button", { name: new RegExp(`^Agendar con Jorge Méndez`) }).click();
        } else {
            const pista = page.locator(`[data-pista="${JORGE}"]`).filter({ visible: true });
            const caja = await pista.boundingBox();
            if (!caja) throw new Error("sin línea de Jorge");
            await pista.click({ position: { x: ((9 * 60 - 360) / 840) * caja.width, y: 3 } });
        }
        await page.getByTestId("menu-hueco").getByRole("button", { name: "Programar una orden aquí" }).click();
        const d = panelProgramar(page);
        await esperarOpcion(d.getByLabel("Técnico", { exact: true }), String(JORGE));
        await elegirOpcion(d.getByLabel("Orden"), /^OT-000002 /);
        await elegirHora(d, "09:00");
        await d.getByRole("button", { name: "Programar", exact: true }).click();
        await expect(aviso(page, /^Orden OT-000002 programada: Jorge Méndez, .* 09:00$/)).toBeVisible();
        expect(ultima(api, "/api/v1/ordenes/2/programar", "POST")?.cuerpo).toEqual({ version: 1, tecnicoId: JORGE, inicio: utc(hoy, "09:00") });
        await sinDesborde(page);
    });

    test("con solo ordenes.asignar: las citas no se mueven y una pendiente solo se deja para el técnico", async ({ page, baseURL }, info) => {
        const api = await simularApi(page, { despacho: true });
        await entrarAgenda(page, baseURL, ASIGNADOR.correo);
        // Sin reprogramar, la cita no se arrastra ni ofrece «Reprogramar».
        await expect(page.getByRole("button", { name: "Reprogramar OT-000003" })).toHaveCount(0);
        if (!enTelefono(info)) await expect(cita(page, "OT-000003")).toHaveAttribute("href", "/ordenes/3");
        await page.getByTestId("sin-programar").getByRole("button", { name: "Programar OT-000010" }).click();
        const d = panelProgramar(page);
        await expect(d.getByLabel("Día")).toHaveCount(0);
        await expect(d.getByRole("radiogroup", { name: "Hora" })).toHaveCount(0);
        await expect(d.getByRole("checkbox")).toHaveCount(0);
        await expect(d.getByText("Puedes asignar el técnico; para darle día y hora hace falta el permiso «ordenes.programar».")).toBeVisible();
        await elegirTecnico(d, "Jorge Méndez");
        await d.getByRole("button", { name: "Asignar sin fecha" }).click();
        await expect(aviso(page, "Orden OT-000010 asignada: Jorge Méndez, sin fecha")).toBeVisible();
        expect(ultima(api, "/api/v1/ordenes/10/asignar", "POST")?.cuerpo).toEqual({ version: 1, tecnicoId: JORGE });
        expect(api.peticiones.some((p) => p.ruta.endsWith("/programar") || p.ruta.endsWith("/reprogramar"))).toBe(false);
    });

    test("si la agenda no se lee: error con «Reintentar» y ningún calendario a medias", async ({ page, context, baseURL }) => {
        const api = await simularApi(page, { despacho: true });
        api.responderProblema("/api/v1/agenda", { type: "urn:iris:problema:error_interno", title: "Error interno", status: 500 }, 1);
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/agenda?vista=dia");
        await expect(avisoError(page)).toContainText("No se pudo cargar la agenda");
        await expect(page.locator("[data-cita]")).toHaveCount(0);
        await expect(page.locator("[data-fila-tecnico]")).toHaveCount(0);
        await avisoError(page).getByRole("button", { name: "Reintentar" }).click();
        await expect(cita(page, "OT-000003")).toBeVisible();
    });

    test("sin permisos de órdenes: citas de solo lectura y sin bandeja; sin agenda.ver, sin acceso", async ({ page, context, baseURL }, info) => {
        await simularApi(page, { despacho: true });
        await conSesion(context, baseURL ?? "", CONSULTA.correo);
        await page.goto("/agenda?vista=dia");
        await expect(cita(page, "OT-000003")).toBeVisible();
        await expect(page.getByRole("button", { name: /^Reprogramar/ })).toHaveCount(0);
        if (!enTelefono(info)) await expect(cita(page, "OT-000003")).toHaveAttribute("href", "/ordenes/3");
        await expect(page.getByTestId("sin-programar")).toHaveCount(0);

        await page.goto("/despacho");
        await expect(page.getByText("Sin permiso para ver ubicaciones")).toBeVisible();

        await context.clearCookies();
        await conSesion(context, baseURL ?? "", LECTOR.correo);
        for (const ruta of ["/agenda", "/despacho"]) {
            await page.goto(ruta);
            await expect(page.getByText("No tienes permiso para ver esta sección")).toBeVisible();
        }
    });
});

test.describe("despacho", () => {
    test("mapa con órdenes y técnicos en vivo (antigüedad visible), teselas sin red y ruta real", async ({ page, context, baseURL }, info) => {
        const api = await simularApi(page, { despacho: true });
        const suya = api.rutas.find((r) => r.tecnicoId === LUCIA && r.estado === "publicada")?.paradas?.[0];
        if (suya) suya.clienteNombre = "Hotel Arboleda";
        const teselas = await simularTeselas(page);
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        // Despacho ya no tiene entrada propia en la barra lateral: se abre desde el Mapa («Rutas y despacho»).
        await page.goto("/mapa");
        await page.getByRole("link", { name: "Rutas y despacho" }).click();
        await expect(page).toHaveURL(/\/despacho$/);

        await expect(page.getByTestId("mapa")).toHaveAttribute("data-listo", "si", { timeout: 20_000 });
        for (const n of ["OT-000001", "OT-000003", "OT-000004", "OT-000005", "OT-000040", "OT-000041"]) {
            await expect(page.locator(`[data-marcador-orden="${n}"]`)).toBeAttached();
        }
        await expect(page.locator('[data-marcador-orden="OT-000006"]')).toHaveCount(0);
        await expect(page.getByTestId("leyenda-mapa")).toHaveText("6 órdenes en el mapa · 1 sin coordenadas · 3 técnicos con posición");
        await expect(page.locator(`[data-marcador-tecnico="${LUCIA}"]`)).toHaveAttribute("data-frescura", "en_vivo");
        await expect(page.locator(`[data-marcador-tecnico="${JORGE}"]`)).toHaveAttribute("data-frescura", "retrasada");
        await expect(page.locator(`[data-marcador-tecnico="${ROSA}"]`)).toHaveAttribute("aria-label", /Rosa Ajú · Sin señal reciente · hace 5 h/);
        expect(teselas.pedidas()).toBeGreaterThan(0);

        const vivo = page.getByTestId("seccion-en-vivo");
        await expect(vivo.locator(`[data-posicion="${LUCIA}"]`)).toContainText(/En vivo · hace \d+ s/);
        await expect(vivo.locator(`[data-posicion="${LUCIA}"]`)).toContainText("±12 m · 29 km/h");
        await expect(vivo.locator(`[data-posicion="${JORGE}"]`)).toContainText("Retrasada · hace 9 min");
        await expect(vivo.locator(`[data-posicion="${ROSA}"]`)).toContainText("Sin señal reciente · hace 5 h");
        await expect(vivo.getByTestId("posiciones-leidas")).toContainText("se actualizan cada 30 s");
        await vivo.getByRole("button", { name: "Ver a Lucía Ramírez en el mapa" }).click();

        // Ruta publicada de Lucía: llegada estimada frente a la real, desvío y los dos trazos.
        const ruta = page.getByTestId("seccion-ruta");
        await elegirOpcion(ruta.getByLabel("Técnico de la ruta"), { label: "Lucía Ramírez" });
        await expect(ruta.locator('[data-estado-ruta="publicada"]')).toBeVisible();
        expect(ultima(api, "/api/v1/rutas")?.query.get("tecnicoId")).toBe(String(LUCIA));
        expect(ultima(api, "/api/v1/rutas")?.query.get("fecha")).toBe(hoyGt());
        const paradas = ruta.locator("[data-parada]");
        await expect(paradas).toHaveCount(4);
        await expect(paradas.nth(0)).toContainText("OT-000001");
        await expect(paradas.nth(0)).toContainText("Hotel Arboleda");
        await expect(paradas.nth(0)).toContainText("Estimada: 08:00");
        await expect(paradas.nth(0)).toContainText("Real: 08:30");
        await expect(paradas.nth(0)).toContainText("30 min tarde");
        await expect(paradas.nth(0)).toContainText("Fija");
        await expect(ruta.locator('[data-parada="OT-000005"]')).toContainText("6 min tarde");
        await expect(ruta.locator('[data-parada="OT-000003"]')).toContainText("Real: aún no llega");
        await expect(ruta.locator('[data-parada="OT-000003"] [data-desvio]')).toHaveCount(0);
        await expect(ruta.getByTestId("recorrido-real")).toContainText("Recorrido real: 3 posiciones");
        await expect(page.getByTestId("mapa")).toHaveAttribute("data-lineas", "propuesta real");
        await expect(ruta.getByRole("button", { name: "Publicar" })).toHaveCount(0);
        await expect(ruta.getByRole("button", { name: "Volver a proponer" })).toBeVisible();
        // La llegada real también se ve en la agenda (enSitioEn de la cita), sin leer órdenes aparte.
        expect(api.peticiones.some((p) => p.ruta === "/api/v1/ordenes" && p.query.get("tecnicoId"))).toBe(false);

        await expect(page.getByTestId("seccion-calendario").locator('[data-cita="OT-000040"]').filter({ visible: true })).toBeVisible();
        await sinDesborde(page);
        await page.waitForTimeout(500);
        await captura(page, info, "46-despacho");
    });

    test("si las posiciones no se leen: error con «Reintentar» y ningún técnico en el mapa", async ({ page, context, baseURL }, info) => {
        const api = await simularApi(page, { despacho: true });
        await simularTeselas(page);
        api.responderProblema("/api/v1/campo/posiciones/ultimas", { type: "urn:iris:problema:error_interno", title: "Error interno", status: 500 }, 1);
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/despacho");
        const vivo = page.getByTestId("seccion-en-vivo");
        await expect(vivo.getByRole("alert")).toContainText("No se pudo cargar las posiciones de los técnicos");
        await expect(page.getByTestId("mapa")).toHaveAttribute("data-listo", "si", { timeout: 20_000 });
        await expect(page.locator(`[data-marcador-orden="OT-000003"]`)).toBeAttached();
        await expect(page.locator("[data-marcador-tecnico]")).toHaveCount(0);
        await expect(page.getByTestId("leyenda-mapa")).not.toContainText("técnicos con posición");
        await captura(page, info, "47-despacho-error-posiciones");
        await vivo.getByRole("button", { name: "Reintentar" }).click();
        await expect(vivo.locator(`[data-posicion="${LUCIA}"]`)).toBeVisible();
        await expect(page.locator("[data-marcador-tecnico]")).toHaveCount(3);
    });

    test("la antigüedad avanza entre lecturas y las posiciones se vuelven a pedir cada 30 s", async ({ page, context, baseURL }) => {
        const api = await simularApi(page, { despacho: true });
        await simularTeselas(page);
        await page.clock.install();
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/despacho");
        const vivo = page.getByTestId("seccion-en-vivo");
        const lucia = vivo.locator(`[data-posicion="${LUCIA}"]`);
        await expect(lucia).toContainText(/En vivo · hace 4\d s/);
        const lecturas = () => api.peticiones.filter((p) => p.ruta === "/api/v1/campo/posiciones/ultimas").length;
        const antes = lecturas();
        // 25 s después, sin leer otra vez: la antigüedad leída más lo que pasó en el navegador.
        await page.clock.fastForward("00:25");
        await expect(lucia).toContainText("En vivo · hace 1 min");
        expect(lecturas()).toBe(antes);
        await page.clock.fastForward("00:10");
        await expect.poll(lecturas).toBeGreaterThan(antes);
        await expect(lucia).toContainText(/En vivo · hace 4\d s/);
    });

    test("borrador degradado, desactualizado y con parada oculta: sin trazo; volver a proponer, reordenar y publicar (409 + Recargar)", async ({ page, context, baseURL }, info) => {
        const api = await simularApi(page, { despacho: true });
        await simularTeselas(page);
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/despacho");
        const ruta = page.getByTestId("seccion-ruta");
        await elegirOpcion(ruta.getByLabel("Técnico de la ruta"), { label: "Jorge Méndez" });
        await expect(ruta.locator('[data-estado-ruta="borrador"]')).toBeVisible();
        await expect(ruta.getByTestId("ruta-degradada")).toContainText("Tiempos aproximados");
        await expect(ruta.getByTestId("ruta-degradada")).toContainText("no hay servicio de rutas configurado");
        await expect(ruta.getByTestId("ruta-desactualizada")).toContainText("OT-000040 cambió de hora después de proponer la ruta.");
        const oculta = ruta.locator('[data-parada="oculta"]');
        await expect(oculta).toHaveText(/1\s*Parada fuera de tu alcance/);
        await expect(oculta.getByRole("link")).toHaveCount(0);
        await expect(ruta.getByRole("button", { name: "Publicar" })).toBeDisabled();
        await expect(ruta.getByRole("button", { name: /^Subir|^Bajar/ })).toHaveCount(0);
        await expect(ruta.getByTestId("recorrido-real")).toContainText("La app de campo no envió ubicación ese día");
        await expect(page.getByTestId("mapa")).toHaveAttribute("data-listo", "si", { timeout: 20_000 });
        await expect(page.getByTestId("mapa")).toHaveAttribute("data-lineas", "");
        // Con paradas fuera del alcance la API no deja rehacerla: no se ofrece.
        await expect(ruta.getByRole("button", { name: "Volver a proponer" })).toHaveCount(0);
        await captura(page, info, "48-ruta-desactualizada");

        const borrador = api.rutas.find((r) => r.id === 702);
        if (!borrador) throw new Error("sin borrador");
        borrador.paradas = (borrador.paradas ?? []).filter((p) => !p.oculta).map((p, i) => ({ ...p, posicion: i + 1 }));
        await elegirOpcion(ruta.getByLabel("Técnico de la ruta"), { label: "Rosa Ajú" });
        await elegirOpcion(ruta.getByLabel("Técnico de la ruta"), { label: "Jorge Méndez" });
        const hoy = hoyGt();
        await ruta.getByRole("button", { name: "Volver a proponer" }).click();
        await expect(ruta.getByTestId("ruta-hecha")).toContainText("Ruta de Jorge Méndez propuesta.");
        const propuesta = ultima(api, "/api/v1/rutas/proponer", "POST");
        expect(propuesta?.cuerpo).toEqual({ tecnicoId: JORGE, fecha: hoy, version: 1 });
        expect(propuesta?.idempotencia).toBeTruthy();
        await expect(ruta.getByTestId("ruta-desactualizada")).toHaveCount(0);
        await expect(ruta.locator("[data-parada]").nth(0)).toContainText("OT-000041");
        await expect(page.getByTestId("mapa")).toHaveAttribute("data-lineas", "propuesta");

        await ruta.getByRole("button", { name: "Bajar OT-000041" }).click();
        await expect(ruta.getByTestId("ruta-hecha")).toContainText("Orden de las paradas actualizado.");
        expect(ultima(api, "/api/v1/rutas/proponer", "POST")?.cuerpo).toEqual({ tecnicoId: JORGE, fecha: hoy, version: 2, ordenIds: [40, 41] });
        await expect(ruta.locator("[data-parada]").nth(0)).toContainText("OT-000040");
        await expect(ruta).toContainText("orden manual");

        api.responderProblema("/api/v1/rutas/702/publicar", { type: "urn:iris:problema:conflicto_version", title: "Conflicto de versión", status: 409 }, 1);
        await ruta.getByRole("button", { name: "Publicar" }).click();
        await expect(ruta.getByText("La ruta cambió mientras la veías")).toBeVisible();
        await ruta.getByRole("button", { name: "Recargar" }).click();
        await expect(ruta.getByText("La ruta cambió mientras la veías")).toHaveCount(0);
        await ruta.getByRole("button", { name: "Publicar" }).click();
        await expect(ruta.getByTestId("ruta-hecha")).toContainText("Ruta de Jorge Méndez publicada");
        expect(ultima(api, "/api/v1/rutas/702/publicar", "POST")?.cuerpo).toEqual({ version: 3 });
        await expect(ruta.locator('[data-estado-ruta="publicada"]')).toBeVisible();
        await captura(page, info, "49-ruta-publicada");
    });

    test("desde la publicada: el borrador ordenado a mano se confirma y va con su versión; la salida tiene cómo destrabarse", async ({ page, context, baseURL }) => {
        const api = await simularApi(page, { despacho: true });
        await simularTeselas(page);
        const publicada = api.rutas.find((r) => r.tecnicoId === LUCIA);
        if (!publicada) throw new Error("sin publicada");
        publicada.salida = "posicion";
        api.rutas.push({ ...structuredClone(publicada), id: 790, estado: "borrador", modo: "manual", version: 6 });
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/despacho");
        const ruta = page.getByTestId("seccion-ruta");
        await elegirOpcion(ruta.getByLabel("Técnico de la ruta"), { label: "Lucía Ramírez" });
        await ruta.getByRole("radio", { name: "Publicada" }).click();
        await expect(ruta.locator('[data-estado-ruta="publicada"]')).toBeVisible();
        const cuantas = () => api.peticiones.filter((p) => p.ruta === "/api/v1/rutas/proponer").length;

        await ruta.getByRole("button", { name: "Volver a proponer" }).click();
        const pregunta = page.getByRole("alertdialog", { name: "¿Reemplazar el orden puesto a mano?" });
        await pregunta.getByRole("button", { name: "Volver" }).click();
        await expect(pregunta).toHaveCount(0);
        expect(cuantas()).toBe(0);

        api.responderProblema("/api/v1/rutas/proponer", { type: "urn:iris:problema:sin_posicion", title: "Sin posición", status: 422 }, 1);
        await ruta.getByRole("button", { name: "Volver a proponer" }).click();
        await pregunta.getByRole("button", { name: "Reemplazar el orden" }).click();
        await expect(ruta.getByTestId("error-ruta")).toContainText("No se sabe dónde está");
        expect(ultima(api, "/api/v1/rutas/proponer", "POST")?.cuerpo).toMatchObject({ version: 6, salida: "posicion" });
        await ruta.getByTestId("error-ruta").getByRole("button", { name: "Que decida Iris" }).click();
        await expect(ruta.getByTestId("ruta-hecha")).toContainText("Sigues viendo la publicada");
        expect(ultima(api, "/api/v1/rutas/proponer", "POST")?.cuerpo).toEqual({ tecnicoId: LUCIA, fecha: hoyGt(), version: 6 });
        // No salta al borrador: «Publicar» no aparece donde estaba «Volver a proponer».
        await expect(ruta.locator('[data-estado-ruta="publicada"]')).toBeVisible();
        await expect(ruta.getByRole("button", { name: "Publicar", exact: true })).toHaveCount(0);
        // Y el control para elegir de dónde sale también está aquí.
        await expect(ruta.getByTestId("sale-de").getByRole("radio")).toHaveText(["Bodega", "Donde está", "Que decida Iris"]);
    });

    test("otra persona ordenó un borrador a mano después de abrir la pantalla: se confirma antes de borrarlo", async ({ page, context, baseURL }) => {
        const api = await simularApi(page, { despacho: true });
        await simularTeselas(page);
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/despacho");
        const ruta = page.getByTestId("seccion-ruta");
        await elegirOpcion(ruta.getByLabel("Técnico de la ruta"), { label: "Lucía Ramírez" });
        await expect(ruta.locator('[data-estado-ruta="publicada"]')).toBeVisible();
        const publicada = api.rutas.find((r) => r.tecnicoId === LUCIA);
        if (!publicada) throw new Error("sin publicada");
        api.rutas.push({ ...structuredClone(publicada), id: 790, estado: "borrador", modo: "manual", version: 6 });
        const propuestas = () => api.peticiones.filter((p) => p.ruta === "/api/v1/rutas/proponer");

        await ruta.getByRole("button", { name: "Volver a proponer" }).click();
        const pregunta = page.getByRole("alertdialog", { name: "¿Reemplazar el orden puesto a mano?" });
        await pregunta.getByRole("button", { name: "Volver" }).click();
        await expect(pregunta).toHaveCount(0);
        expect(propuestas()).toHaveLength(0);
        // El borrador encontrado ya se puede ver, sin saltar a él.
        await expect(ruta.getByRole("radio", { name: "Publicada" })).toBeChecked();
        await expect(ruta.locator('[data-estado-ruta="publicada"]')).toBeVisible();
        await ruta.getByRole("button", { name: "Volver a proponer" }).click();
        await pregunta.getByRole("button", { name: "Reemplazar el orden" }).click();
        await expect(ruta.getByTestId("ruta-hecha")).toBeVisible();
        expect(propuestas()).toHaveLength(1);
        expect(propuestas()[0]?.cuerpo).toMatchObject({ tecnicoId: LUCIA, version: 6 });
    });

    test("sin ruta: proponer muestra el 422 de la API; con solo rutas.ver no hay botones", async ({ page, context, baseURL }) => {
        await simularApi(page, { despacho: true });
        await simularTeselas(page);
        await conSesion(context, baseURL ?? "", ADMIN.correo);
        await page.goto("/despacho");
        const ruta = page.getByTestId("seccion-ruta");
        await elegirOpcion(ruta.getByLabel("Técnico de la ruta"), { label: "Rosa Ajú" });
        await expect(ruta.getByTestId("sin-ruta")).toContainText("Rosa Ajú no tiene ruta para este día.");
        await ruta.getByRole("button", { name: "Proponer ruta" }).click();
        await expect(ruta.getByRole("alert")).toContainText("Rosa Ajú no tiene citas programadas ese día");

        await context.clearCookies();
        await conSesion(context, baseURL ?? "", CONSULTA.correo);
        await page.goto("/despacho");
        await elegirOpcion(ruta.getByLabel("Técnico de la ruta"), { label: "Jorge Méndez" });
        await expect(ruta.locator('[data-estado-ruta="borrador"]')).toBeVisible();
        await expect(ruta.getByRole("button", { name: /proponer|publicar|subir|bajar/i })).toHaveCount(0);
        await elegirOpcion(ruta.getByLabel("Técnico de la ruta"), { label: "Rosa Ajú" });
        await expect(ruta.getByTestId("sin-ruta")).toBeVisible();
        await expect(ruta.getByRole("button", { name: "Proponer ruta" })).toHaveCount(0);
    });
});
