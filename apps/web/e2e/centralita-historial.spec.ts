import path from "node:path";
import type { Schema } from "@iris/contratos";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, conSesion, EMPRESAS, simularApi, type OpcionesApi } from "./api-falsa";
import { llamadaCentralita, type OpcionesCentralita } from "./api-centralita";
import { campoSegmentos, elegirOpcion } from "./controles";
import { buscarDesbordes } from "./desbordes";

/*
 * Historial de llamadas de la centralita (`/administracion/integraciones/centralita/llamadas`): lo que
 * devuelve `GET /centralitas/llamadas?todas=true` en lista, con buscador, filtros (dirección, resultado,
 * extensión y fechas), vista rápida, «Cargar más» por cursor y el error con «Reintentar». En los 4
 * proyectos y sin desbordes en 390 px ni en 1280 px.
 */

type Llamada = Schema<"Llamada">;

const carpeta = process.env.IRIS_CAPTURAS ?? path.join("test-results", "capturas-historial");
const RUTA = "/administracion/integraciones/centralita/llamadas";
const UNA = [EMPRESAS[0] ?? { id: 10, nombre: "Cable Norte" }];
const HORA = 3_600_000;
const AHORA = Date.now();

const ANA = { id: 1, nombre: "Ana" };
const ROSA = { id: 14, nombre: "Rosa" };

/** 34 llamadas, de la más nueva a la más vieja, una cada 2 horas, con de todo un poco. */
function historial(): Llamada[] {
    return Array.from({ length: 34 }, (_, i) => {
        const id = `0193f0aa-0000-7000-8000-${String(i + 1).padStart(12, "0")}`;
        const sonoEn = new Date(AHORA - (i + 1) * 2 * HORA).toISOString();
        const numero = `+5025512${String(3000 + i)}`;
        const cliente = i % 3 === 0 ? { titulo: `Cliente ${String(i).padStart(2, "0")} Pérez`, contacto: { tipo: "cliente" as const, clienteId: 4000 + i } } : {};
        const comun = { id, sonoEn, numero, titulo: numero, puede: { contestar: false, rechazar: false, colgar: false, tomar: false, transferir: false, anotar: false, escucharGrabacion: false }, ...cliente };
        if (i % 5 === 4) {
            return llamadaCentralita({
                ...comun, direccion: "entrante", estado: "perdida", motivoFin: "nadie_contesto", terminadaEn: sonoEn,
                centralita: { id: 7, receptores: [{ usuarioId: 1, nombre: "Ana", extension: "201" }, { usuarioId: 14, nombre: "Rosa", extension: "205" }], coincidencias: 1, candidatos: [], asociar: false },
            });
        }
        if (i % 4 === 3) {
            return llamadaCentralita({
                ...comun, direccion: "saliente", estado: "terminada", usuario: ANA, duracionSeg: 95 + i, contestadaEn: sonoEn, terminadaEn: sonoEn,
                centralita: { id: 7, extension: "201", receptores: [], coincidencias: 1, candidatos: [], asociar: false },
            });
        }
        return llamadaCentralita({
            ...comun, direccion: "entrante", estado: "terminada", usuario: i % 2 ? ROSA : ANA, duracionSeg: 30 + i * 7, contestadaEn: sonoEn, terminadaEn: sonoEn,
            ticketId: i === 0 ? 4812 : undefined, resultado: i === 0 ? "resuelto" : undefined, nota: i === 0 ? "Se reinició la ONT." : undefined,
            centralita: { id: 7, extension: i % 2 ? "205" : "201", receptores: [{ usuarioId: i % 2 ? 14 : 1, nombre: i % 2 ? "Rosa" : "Ana", extension: i % 2 ? "205" : "201" }], coincidencias: 1, candidatos: [], asociar: false },
        });
    });
}

async function abrir(page: Page, centralita: OpcionesCentralita = {}, extra: Partial<OpcionesApi> = {}, ruta = RUTA) {
    const api = await simularApi(page, {
        centralita: { conectada: true, estado: "conectada", extensiones: { 1: "201", 14: "205" }, llamadas: historial(), ...centralita },
        empresas: UNA,
        ...extra,
    });
    await conSesion(page.context(), test.info().project.use.baseURL ?? "", ADMIN.correo);
    await page.goto(ruta);
    return api;
}

const captura = (page: Page, nombre: string, completa = false) => page.screenshot({ path: path.join(carpeta, `${nombre}-${test.info().project.name}.png`), fullPage: completa });
const sinDesbordes = (page: Page, selector = "body") => expect.poll(() => buscarDesbordes(page, selector), { message: "nada se desborda", timeout: 5_000 }).toEqual([]);
const filas = (page: Page) => page.getByRole("list", { name: "Llamadas de la centralita" }).locator("[data-llamada]");
const filtros = (page: Page) => page.locator('[data-slot="filtros-historial"]');
const ultimaConsulta = (api: Awaited<ReturnType<typeof abrir>>) => api.centralita.consultasHistorial.at(-1);

test.describe("Centralita: historial de llamadas", () => {
    test("la lista dice quién, a quién, cómo terminó, cuánto duró y cuándo; «Cargar más» sigue el cursor", async ({ page }) => {
        const api = await abrir(page);
        await expect(page.getByRole("heading", { name: "Historial de llamadas" })).toBeVisible();
        await expect(page.locator('[data-slot^="migas"]:visible')).toContainText("Historial de llamadas");
        await expect(page.getByRole("button", { name: "Manual de esta pantalla" })).toBeVisible();
        await expect(filas(page)).toHaveCount(30);
        expect(api.centralita.consultasHistorial[0]).toMatchObject({ todas: "true", limit: "30" });
        // La primera: entrante contestada por Ana (cliente conocido), con duración.
        const primera = filas(page).first();
        await expect(primera).toContainText("Cliente 00 Pérez");
        await expect(primera).toContainText("Entrante · a Ana (201)");
        await expect(primera).toContainText("Contestada");
        await expect(primera).toContainText("30 s");
        // Una perdida: a quiénes les sonó, sin duración.
        const perdida = filas(page).filter({ hasText: "Perdida" }).first();
        await expect(perdida).toContainText("a Ana (201) y Rosa (205)");
        await expect(perdida).toContainText("Perdida");
        // Una saliente: quién marcó.
        await expect(filas(page).filter({ hasText: "Saliente" }).first()).toContainText("de Ana (201)");
        await expect(page.getByText("Mostrando 30 llamadas")).toBeVisible();
        await sinDesbordes(page);
        await captura(page, "1-lista");
        await page.getByRole("button", { name: "Cargar más" }).click();
        await expect(filas(page)).toHaveCount(34);
        expect(api.centralita.consultasHistorial.at(-1)).toMatchObject({ cursor: "30" });
        await expect(page.getByText("No hay más llamadas.")).toBeVisible();
        await expect(page.getByRole("button", { name: "Cargar más" })).toHaveCount(0);
        await sinDesbordes(page);
    });

    test("buscar y filtrar por dirección, resultado, extensión y fechas", async ({ page }) => {
        const api = await abrir(page);
        await expect(filas(page)).toHaveCount(30);
        // Dirección.
        await elegirOpcion(filtros(page).getByLabel("Dirección"), { label: "Salientes" });
        await expect(filas(page).first()).toContainText("Saliente");
        expect(ultimaConsulta(api)).toMatchObject({ todas: "true", direccion: "saliente" });
        await expect(filas(page).filter({ hasText: "Entrante" })).toHaveCount(0);
        await page.getByRole("button", { name: "Quitar filtros" }).click();
        await expect(filas(page)).toHaveCount(30);
        // Resultado.
        await elegirOpcion(filtros(page).getByLabel("Resultado"), { label: "Perdidas" });
        await expect(filas(page).first()).toContainText("Perdida");
        expect(ultimaConsulta(api)).toMatchObject({ estado: "perdida" });
        await expect(filas(page).filter({ hasNotText: "Perdida" })).toHaveCount(0);
        await page.getByRole("button", { name: "Quitar filtros" }).click();
        // Extensión (de la lista de extensiones de la centralita).
        await elegirOpcion(filtros(page).getByLabel("Extensión"), { label: "205 · Rosa Pop" });
        expect(ultimaConsulta(api)).toMatchObject({ extension: "205" });
        await expect(filas(page).first()).toContainText("205");
        await page.getByRole("button", { name: "Quitar filtros" }).click();
        // Buscar por número y por nombre del cliente.
        await filtros(page).getByLabel("Buscar").fill("55123003");
        await expect(filas(page)).toHaveCount(1);
        expect(ultimaConsulta(api)).toMatchObject({ buscar: "55123003" });
        await filtros(page).getByLabel("Buscar").fill("Cliente 03");
        await expect(filas(page)).toHaveCount(1);
        await expect(filas(page).first()).toContainText("Cliente 03 Pérez");
        // Con menos de 3 dígitos no se pide: se explica.
        await filtros(page).getByLabel("Buscar").fill("55");
        await expect(page.getByText("Escribe al menos 3 dígitos")).toBeVisible();
        await filtros(page).getByLabel("Buscar").fill("");
        // Sin resultados: se dice y se puede quitar el filtro.
        await filtros(page).getByLabel("Buscar").fill("Nadie se llama así");
        await expect(page.getByText("Ninguna llamada coincide con los filtros")).toBeVisible();
        await sinDesbordes(page);
        await captura(page, "2-sin-resultados");
        await page.getByRole("button", { name: "Quitar filtros" }).click();
        await expect(filas(page)).toHaveCount(30);
        // Fechas: el rango se manda a la API como días de Guatemala. El día es el de la llamada más
        // reciente de los datos de prueba (no «hoy»): pasada la medianoche de Guatemala, la de hace 2 h
        // ya es de ayer y el filtro de «hoy» quedaría vacío según la hora a la que corre la prueba.
        const hoy = new Date(AHORA - 2 * HORA).toLocaleDateString("en-CA", { timeZone: "America/Guatemala" });
        const [a, m, d] = hoy.split("-");
        const grupo = campoSegmentos(page, "Fechas");
        await grupo.getByRole("spinbutton").first().click();
        await page.keyboard.type(`${d}${m}${a}${d}${m}${a}`);
        await expect.poll(() => ultimaConsulta(api)).toMatchObject({ desde: hoy, hasta: hoy });
        await expect(filas(page).first()).toBeVisible();
        expect(await filas(page).count()).toBeLessThanOrEqual(12);
        await captura(page, "3-filtros");
        await sinDesbordes(page);
    });

    test("la vista rápida muestra el detalle sin salir de la lista", async ({ page }) => {
        await abrir(page);
        await filas(page).first().getByRole("button").first().click();
        const vista = page.getByRole("dialog");
        await expect(vista).toBeVisible();
        await expect(vista).toContainText("Cliente 00 Pérez");
        await expect(vista).toContainText("Contestada");
        await expect(vista.locator('[data-slot="datos-llamada"]')).toContainText("Contestó");
        await expect(vista.locator('[data-slot="datos-llamada"]')).not.toContainText("Le sonó a");
        await expect(vista.locator('[data-slot="datos-llamada"]')).toContainText("Quedó resuelto");
        await expect(vista).toContainText("Se reinició la ONT.");
        await expect(vista.getByRole("link", { name: "Abrir el ticket" })).toHaveAttribute("href", "/tickets/4812");
        await sinDesbordes(page);
        await captura(page, "4-vista-rapida");
        await page.keyboard.press("Escape");
        await expect(vista).toBeHidden();
        await expect(filas(page)).toHaveCount(30);
        // Una perdida: a quiénes les sonó y por qué no se contestó.
        await filas(page).filter({ hasText: "Perdida" }).first().getByRole("button").first().click();
        await expect(vista.locator('[data-slot="datos-llamada"]')).toContainText("Le sonó a");
        await expect(vista.locator('[data-slot="datos-llamada"]')).toContainText("Ana (201), Rosa (205)");
        await expect(vista.locator('[data-slot="datos-llamada"]')).toContainText("Nadie contestó");
        await expect(vista.locator('[data-slot="datos-llamada"]')).not.toContainText("Duración");
    });

    test("si falla la lectura no hay lista ni total: dice el error y «Reintentar» la vuelve a pedir", async ({ page }) => {
        await abrir(page, { historialFalla: 1 });
        await expect(page.getByText(/No se pudo cargar las llamadas/).first()).toBeVisible();
        await expect(page.getByText(/Mostrando|No hay más llamadas/)).toHaveCount(0);
        await expect(filas(page)).toHaveCount(0);
        await sinDesbordes(page);
        await captura(page, "5-error");
        await page.getByRole("button", { name: "Reintentar" }).click();
        await expect(filas(page)).toHaveCount(30);
    });

    test("sin llamadas: lo dice; se llega desde la pantalla de la centralita", async ({ page }) => {
        await abrir(page, { llamadas: [] }, {}, "/administracion/integraciones/centralita");
        await page.getByRole("link", { name: "Historial de llamadas" }).click();
        await expect(page).toHaveURL(/\/centralita\/llamadas$/);
        await expect(page.getByText("Todavía no hay llamadas")).toBeVisible();
        await expect(page.getByText(/Mostrando/)).toHaveCount(0);
        await sinDesbordes(page);
    });
});
