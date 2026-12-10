import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, conSesion, EMPRESAS, simularApi, type OpcionesApi } from "./api-falsa";
import { COPIABLE_FIBRA_SUR, HUELLA_NUEVA, llamadaCentralita, PERSONAS_CENTRALITA, type OpcionesCentralita } from "./api-centralita";
import { elegirOpcion } from "./controles";
import { buscarDesbordes } from "./desbordes";

/*
 * Centralita Issabel, E4a (contratos/voz.md §3.12): conectar con prueba antes de guardar (huella y
 * solo lectura), el estado de la conexión, las extensiones, el aviso cuando suena tu extensión
 * (reconocido, varios posibles, desconocido, contestó otra persona, al colgar la nota) y las
 * llamadas en el ticket. En los 4 proyectos y sin desbordes en 390 px ni en 1280 px.
 */

const carpeta = process.env.IRIS_CAPTURAS ?? path.join("test-results", "capturas-centralita");
const RUTA = "/administracion/integraciones/centralita";
const UNA = [EMPRESAS[0] ?? { id: 10, nombre: "Cable Norte" }];

async function abrir(page: Page, ruta: string, centralita: OpcionesCentralita = {}, extra: Partial<OpcionesApi> = {}) {
    const api = await simularApi(page, { centralita, empresas: UNA, conversaciones: { flujoLargo: true }, ...extra });
    await conSesion(page.context(), test.info().project.use.baseURL ?? "", ADMIN.correo);
    await page.goto(ruta);
    return api;
}

// Las de la ventana, sin la página entera de fondo (la ventana flota arriba).
const captura = (page: Page, nombre: string) =>
    page.screenshot({ path: path.join(carpeta, `${nombre}-${test.info().project.name}.png`), fullPage: !/^[4-7]/.test(nombre) });
// Se reintenta mientras un modal o un aviso emergente terminan de entrar (se animan con escala).
const esperarSinDesbordes = (page: Page, selector = "body") => expect.poll(() => buscarDesbordes(page, selector), { message: "nada se desborda ni queda fuera de pantalla", timeout: 5_000 }).toEqual([]);
const slot = (page: Page, nombre: string) => page.locator(`[data-slot="${nombre}"]`);

test.describe("Centralita: administración", () => {
    test("conectar por pasos: datos, probar, comparar la huella y encender", async ({ page }) => {
        const api = await abrir(page, RUTA);
        // Sin centralita: «Centralita lista · 0 de 5» y «Conectar centralita» lleva al primer paso.
        const secuencia = slot(page, "secuencia-avance");
        await expect(secuencia.getByRole("heading", { name: "Centralita lista · 0 de 5" })).toBeVisible();
        await expect(page.getByRole("heading", { level: 1 })).toHaveText("Centralita · Cable Norte");
        await expect(page.getByText("docs/runbooks")).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Copiar la conexión de otra empresa" })).toHaveCount(0);
        await esperarSinDesbordes(page);
        await captura(page, "1-sin-centralita");
        await page.getByRole("link", { name: "Crear la centralita de Cable Norte" }).click();
        await expect(page.getByRole("heading", { name: "Conectar la centralita" })).toBeVisible();
        const pasos = page.getByRole("navigation", { name: "Pasos para conectar la centralita" });
        await expect(pasos).toBeVisible();
        // Paso 1: los datos. Sin ellos no se avanza.
        await page.getByRole("button", { name: "Siguiente" }).click();
        await expect(page.getByText("Ponle un nombre")).toBeVisible();
        await page.getByLabel("Nombre").fill("Oficina central");
        await page.getByLabel("Dirección").fill("10.20.0.5");
        await page.getByLabel("Usuario").fill("iris_lectura");
        await page.getByLabel("Contraseña", { exact: true }).fill("una-contrasena-larga");
        await esperarSinDesbordes(page);
        await captura(page, "1b-paso-datos");
        await page.getByRole("button", { name: "Siguiente" }).click();
        // Paso 2: probar. Sin la prueba no se sigue.
        await expect(slot(page, "paso-asistente")).toHaveAttribute("data-paso", "probar");
        await expect(page.getByRole("button", { name: "Siguiente" })).toBeDisabled();
        await page.getByRole("button", { name: "Probar conexión" }).click();
        await expect(slot(page, "resultado-prueba")).toHaveAttribute("data-estado", "ok");
        await expect(page.locator('[data-slot="resumen-paso"]').first()).toContainText("Oficina central · 10.20.0.5 · iris_lectura · Probada");
        await page.getByRole("button", { name: "Siguiente" }).click();
        // Paso 3: la huella.
        await expect(slot(page, "huella")).toContainText("4F:9A:21:C0");
        await expect(page.getByRole("button", { name: "Siguiente" })).toBeDisabled();
        await page.getByText("Es la misma que muestra mi Issabel").click();
        await esperarSinDesbordes(page);
        await captura(page, "2-conexion-probada");
        await page.getByRole("button", { name: "Siguiente" }).click();
        // Paso 4: el resumen y «Guardar y encender». Se puede volver a un paso hecho (escritorio).
        await expect(slot(page, "resumen-pares")).toContainText("Solo lectura, comprobado");
        if (test.info().project.name.startsWith("escritorio")) {
            await pasos.getByRole("button", { name: /Conectar/ }).click();
            await expect(page.getByLabel("Nombre")).toHaveValue("Oficina central");
            await page.getByRole("button", { name: "Siguiente" }).click();
            await page.getByRole("button", { name: "Siguiente" }).click();
            await page.getByRole("button", { name: "Siguiente" }).click();
        }
        await captura(page, "2c-paso-encender");
        await page.getByRole("button", { name: "Guardar y encender" }).click();
        await expect(page.getByText("Centralita guardada y encendida")).toBeVisible();
        await expect(page).toHaveURL(new RegExp(`${RUTA}$`));
        await expect(slot(page, "estado-centralita")).toHaveAttribute("data-estado", "conectada");
        expect(api.centralita.recibido.creadas).toHaveLength(1);
        expect(api.centralita.recibido.creadas[0]).toMatchObject({ host: "10.20.0.5", usuario: "iris_lectura", secreto: "una-contrasena-larga" });
        expect(api.centralita.recibido.activaciones).toBe(1);
        // Conectada y encendida, sin teléfono ni extensiones: 3 de 5, y lo que falta lleva a hacerlo.
        await expect(slot(page, "secuencia-avance").getByRole("heading", { name: "Centralita lista · 3 de 5" })).toBeVisible();
        await expect(page.locator("#verificacion-telefono")).toHaveAttribute("data-estado", "falta");
        await expect(page.locator("#verificacion-extensiones")).toContainText("Nadie tiene extensión todavía");
    });

    test("guardada pero sin poder encenderla: vuelve a la centralita con el error y no la crea otra vez", async ({ page }) => {
        const api = await abrir(page, `${RUTA}/conexion`, { activarFalla: true });
        await page.getByLabel("Nombre").fill("Oficina central");
        await page.getByLabel("Dirección").fill("10.20.0.5");
        await page.getByLabel("Usuario").fill("iris_lectura");
        await page.getByLabel("Contraseña", { exact: true }).fill("una-contrasena-larga");
        await page.getByRole("button", { name: "Siguiente" }).click();
        await page.getByRole("button", { name: "Probar conexión" }).click();
        await expect(slot(page, "resultado-prueba")).toHaveAttribute("data-estado", "ok");
        await page.getByRole("button", { name: "Siguiente" }).click();
        await page.getByText("Es la misma que muestra mi Issabel").click();
        await page.getByRole("button", { name: "Siguiente" }).click();
        // En el último paso el resumen va una sola vez: la barra no lo repite.
        await expect(slot(page, "resumen-pares")).toContainText("Solo lectura, comprobado");
        await expect(page.locator('[data-slot="resumen-paso"]')).toHaveCount(0);
        await page.getByRole("button", { name: "Guardar y encender" }).click();
        await expect(page).toHaveURL(new RegExp(`${RUTA}$`));
        await expect(page.getByText("Centralita guardada, pero no se pudo encender")).toBeVisible();
        await expect(page.locator("#verificacion-encender")).toHaveAttribute("data-estado", "falta");
        expect(api.centralita.recibido.creadas).toHaveLength(1);
    });

    test("guardada pero la prueba no sale bien: aviso de advertencia, nunca de éxito, y sigue apagada", async ({ page }) => {
        const api = await abrir(page, `${RUTA}/conexion`, { pruebaGuardada: "no_conecta" });
        await page.getByLabel("Nombre").fill("Oficina central");
        await page.getByLabel("Dirección").fill("10.20.0.5");
        await page.getByLabel("Usuario").fill("iris_lectura");
        await page.getByLabel("Contraseña", { exact: true }).fill("una-contrasena-larga");
        await page.getByRole("button", { name: "Siguiente" }).click();
        await page.getByRole("button", { name: "Probar conexión" }).click();
        await expect(slot(page, "resultado-prueba")).toHaveAttribute("data-estado", "ok");
        await page.getByRole("button", { name: "Siguiente" }).click();
        await page.getByText("Es la misma que muestra mi Issabel").click();
        await page.getByRole("button", { name: "Siguiente" }).click();
        await page.getByRole("button", { name: "Guardar y encender" }).click();
        await expect(page).toHaveURL(new RegExp(`${RUTA}$`));
        // Advertencia (ícono de alerta en amarillo), no el verde de éxito.
        const aviso = page.locator('[data-region="avisos-emergentes"] [data-slot="toast"]').filter({ hasText: "Guardada, falta probarla" });
        await expect(aviso).toBeVisible();
        await expect(aviso.locator("svg.text-warning")).toHaveCount(1);
        await expect(aviso.locator("svg.text-success")).toHaveCount(0);
        await expect(page.getByText("Centralita guardada y encendida")).toHaveCount(0);
        await expect(page.getByText(/^Centralita guardada$/)).toHaveCount(0);
        await expect(page.locator("#verificacion-encender")).toHaveAttribute("data-estado", "falta");
        expect(api.centralita.recibido.creadas).toHaveLength(1);
        expect(api.centralita.recibido.activaciones).toBe(0);
    });

    test("sin centralita y sin permiso para conectarla: sin «Completar», con la nota para pedírsela a un administrador", async ({ page }) => {
        await abrir(page, RUTA, { sinConfigurar: true });
        await expect(page.locator('[data-slot="secuencia-avance"]').first()).toContainText("Centralita lista");
        await expect(page.locator('[data-slot="completar"]')).toHaveCount(0);
        await expect(slot(page, "nota-sin-permiso")).toHaveText("Pide a un administrador que conecte la centralita.");
        await expect(slot(page, "sin-centralita")).toContainText("Cable Norte no tiene centralita");
        await expect(slot(page, "sin-centralita").getByRole("link")).toHaveCount(0);
        // Los pasos quedan como texto: ninguno lleva a la conexión.
        await expect(page.locator(`a[href="${RUTA}/conexion"]`)).toHaveCount(0);
        await esperarSinDesbordes(page);
    });

    test("sin centralita en la empresa activa: lo dice con su nombre y copia la conexión de otra empresa sin mover la contraseña", async ({ page }) => {
        const api = await abrir(page, RUTA, { copiables: [COPIABLE_FIBRA_SUR] });
        await expect(page.getByRole("heading", { level: 1 })).toHaveText("Centralita · Cable Norte");
        const vacio = slot(page, "sin-centralita");
        await expect(vacio.getByRole("heading", { name: "Cable Norte no tiene centralita" })).toBeVisible();
        await expect(vacio).toContainText("Cada empresa tiene la suya, aunque varias usen la misma Issabel");
        await expect(vacio.getByRole("link", { name: "Crear la centralita de Cable Norte" })).toHaveAttribute("href", `${RUTA}/conexion`);
        await esperarSinDesbordes(page);
        await captura(page, "1c-sin-centralita-empresa");
        await vacio.getByRole("button", { name: "Copiar la conexión de otra empresa" }).click();
        const dialogo = page.getByRole("dialog", { name: "Copiar la conexión a Cable Norte" });
        // Una sola empresa de origen: ya viene elegida y se ve a dónde apunta, sin la contraseña.
        const origen = slot(page, "origen-copia");
        await expect(origen).toContainText("10.20.0.5 · puerto 5039");
        await expect(origen).toContainText("iris_lectura");
        await expect(origen).toContainText("Se copia en el servidor");
        await expect(dialogo).toContainText("Queda apagada");
        await expect(dialogo).toContainText("La de Fibra Sur no cambia");
        await esperarSinDesbordes(page, '[role="dialog"]');
        await captura(page, "1d-copiar-conexion");
        await dialogo.getByRole("button", { name: "Copiar y crear" }).click();
        await expect(page.getByText("Centralita creada con la conexión de Fibra Sur")).toBeVisible();
        // Ahora la empresa tiene la suya, apagada: hay que probarla y encenderla.
        await expect(slot(page, "estado-centralita")).toHaveAttribute("data-estado", "desactivada");
        await expect(page.getByRole("heading", { level: 1 })).toHaveText("Centralita · Cable Norte");
        await expect(slot(page, "conexion-centralita")).toContainText("10.20.0.5");
        await expect(page.getByRole("button", { name: "Encender" })).toBeDisabled();
        // Al servidor solo viaja la empresa de origen y la clave de idempotencia: ni contraseña ni huella.
        expect(api.centralita.recibido.copias).toHaveLength(1);
        expect(api.centralita.recibido.copias[0]).toMatchObject({ empresaId: 20 });
        expect(api.centralita.recibido.copias[0]?.clave).not.toBe("");
        const peticion = api.peticiones.find((q) => q.ruta.includes("copiar-desde"));
        expect(peticion?.cuerpo ?? {}).toEqual({});
        expect(api.centralita.recibido.creadas).toHaveLength(0);
        expect(api.centralita.recibido.pruebas).toHaveLength(0);
        await esperarSinDesbordes(page);
        await captura(page, "1e-copiada");
    });

    test("copiar la conexión: si otra pestaña ya creó la centralita, lo dice y no crea otra", async ({ page }) => {
        await abrir(page, RUTA, { copiables: [COPIABLE_FIBRA_SUR], copiaConflicto: true });
        await page.getByRole("button", { name: "Copiar la conexión de otra empresa" }).click();
        const dialogo = page.getByRole("dialog", { name: "Copiar la conexión a Cable Norte" });
        await dialogo.getByRole("button", { name: "Copiar y crear" }).click();
        await expect(dialogo.getByText("Ya tiene centralita")).toBeVisible();
        await expect(dialogo).toContainText("La empresa ya tiene una centralita");
    });

    test("un usuario con permisos de escritura no se puede guardar", async ({ page }) => {
        await abrir(page, `${RUTA}/conexion`, { prueba: "permisos_de_mas" });
        await page.getByLabel("Nombre").fill("Oficina");
        await page.getByLabel("Dirección").fill("10.20.0.5");
        await page.getByLabel("Usuario").fill("admin");
        await page.getByLabel("Contraseña", { exact: true }).fill("una-contrasena-larga");
        await page.getByRole("button", { name: "Siguiente" }).click();
        await page.getByRole("button", { name: "Probar conexión" }).click();
        await expect(slot(page, "resultado-prueba")).toContainText("Este usuario puede hacer cambios");
        await expect(slot(page, "resultado-prueba")).toContainText("Originate");
        await expect(page.getByRole("button", { name: "Siguiente" })).toBeDisabled();
        await captura(page, "2b-permisos-de-mas");
    });

    test("conectada: estado, extensiones, asignar y quitar", async ({ page }) => {
        const api = await abrir(page, RUTA, { conectada: true, extensiones: { 14: "205" } });
        await expect(slot(page, "estado-centralita")).toHaveAttribute("data-estado", "conectada");
        await expect(page.getByRole("heading", { level: 1 })).toHaveText("Centralita · Cable Norte");
        await expect(slot(page, "extensiones-centralita")).toContainText("Rosa Pop");
        // Todas de escritorio: el teléfono en Iris solo se recomienda (no cuenta) y está lista.
        await expect(slot(page, "secuencia-avance").getByRole("heading", { name: "Centralita lista · 4 de 4" })).toBeVisible();
        await expect(page.locator("#verificacion-telefono")).toHaveAttribute("data-estado", "recomendado");
        await expect(slot(page, "extension").filter({ hasText: "Rosa Pop" })).toContainText("Solo ve quién llama");
        await esperarSinDesbordes(page);
        await captura(page, "3-conectada");
        // El selector lista a los usuarios de la empresa (`GET /usuarios`), no a las personas del chat.
        // El servidor trae a las personas de todas tus empresas: «Pedro Otro» es solo de Fibra Sur y no se ofrece.
        const usuarios = [...PERSONAS_CENTRALITA.map((p) => ({ id: p.id, nombre: p.nombre, empresas: [10] })), { id: 16, nombre: "Pedro Otro", empresas: [20] }];
        await page.route("**/api/v1/usuarios?*", (r) => r.fulfill({ json: { data: usuarios, nextCursor: null } }));
        await page.getByRole("button", { name: "Asignar extensión" }).click();
        const dialogo = page.getByRole("dialog", { name: "Asignar extensión en Cable Norte" });
        await expect(dialogo.getByText("Solo aparecen las personas de Cable Norte.")).toBeVisible();
        await dialogo.getByLabel("Persona").click();
        await expect(page.getByRole("option", { name: "Pedro Otro" })).toHaveCount(0);
        await expect(page.getByRole("option", { name: "Luis Chávez" })).toBeVisible();
        await page.keyboard.press("Escape");
        await captura(page, "3a-asignar-en-empresa");
        // La lista es la de usuarios de la empresa: incluye al propio administrador (Ana López), no solo a quien usa el chat.
        await elegirOpcion(dialogo.getByLabel("Persona"), "Ana López");
        await elegirOpcion(dialogo.getByLabel("Persona"), "Luis Chávez");
        await dialogo.getByLabel("Extensión").fill("206");
        await dialogo.getByRole("button", { name: "Asignar" }).click();
        await expect(page.getByText("Extensión 206 asignada a Luis Chávez")).toBeVisible();
        await expect(slot(page, "extensiones-centralita")).toContainText("206");
        // Las extensiones dicen su estado con ícono + texto + color.
        await expect(slot(page, "extension").first().locator("svg").first()).toBeVisible();
        // Quitar va en el `⋯` de la fila, al final y en rojo.
        await page.getByRole("button", { name: "Acciones de la extensión 205 de Rosa Pop" }).click();
        await page.getByRole("menuitem", { name: "Quitar extensión" }).click();
        const quitar = page.getByRole("alertdialog", { name: "¿Quitar la extensión 205 de Rosa Pop?" });
        await expect(quitar.getByRole("term")).toHaveText(["Persona", "Extensión", "Dónde contesta"]);
        await expect(quitar.getByRole("button", { name: "Volver" })).toBeFocused();
        await esperarSinDesbordes(page);
        await captura(page, "3b-quitar-extension");
        // El primer intento se corta sin red; la clave es de cada extensión: otra extensión estrena la suya.
        const claves: string[] = [];
        let cortar = true;
        await page.route("**/api/v1/mensajeria/centralitas/*/extensiones/*/quitar", async (route) => {
            claves.push(route.request().headers()["idempotency-key"] ?? "");
            if (!cortar) return route.fallback();
            cortar = false;
            await route.abort("failed");
        });
        await quitar.getByRole("button", { name: "Quitar extensión" }).click();
        await expect(quitar).toContainText("Sin conexión con Iris");
        await quitar.getByRole("button", { name: "Volver" }).click();
        await expect(quitar).toHaveCount(0);
        await page.getByRole("button", { name: "Acciones de la extensión 206 de Luis Chávez" }).click();
        await page.getByRole("menuitem", { name: "Quitar extensión" }).click();
        await page.getByRole("alertdialog", { name: "¿Quitar la extensión 206 de Luis Chávez?" }).getByRole("button", { name: "Quitar extensión" }).click();
        await expect(slot(page, "extensiones-centralita")).not.toContainText("Luis Chávez");
        await page.getByRole("button", { name: "Acciones de la extensión 205 de Rosa Pop" }).click();
        await page.getByRole("menuitem", { name: "Quitar extensión" }).click();
        await quitar.getByRole("button", { name: "Quitar extensión" }).click();
        await expect(slot(page, "extensiones-centralita")).not.toContainText("Rosa Pop");
        expect(claves).toHaveLength(3);
        expect(claves[1]).not.toBe(claves[0]);
        expect(claves[2]).not.toBe(claves[1]);
        expect(api.centralita.recibido.asignaciones).toEqual([{ usuarioId: 15, extension: "206" }]);
        expect(api.centralita.recibido.quitadas).toBe(2);
    });

    test("apagar (en rojo, sin motivo: la API no lo recibe) y encender (nivel 1) confirman con su resumen; sin red, el error queda en el modal y se reintenta con la misma clave", async ({ page }) => {
        const api = await abrir(page, RUTA, { conectada: true });
        const conexion = slot(page, "conexion-centralita");
        await conexion.getByRole("button", { name: "Apagar" }).click();
        const apagar = page.getByRole("alertdialog", { name: /^¿Apagar .* en Iris\?$/ });
        await expect(apagar.getByRole("term")).toHaveText(["Dirección", "Estado"]);
        await expect(apagar).toContainText("Issabel sigue funcionando igual");
        await expect(apagar.getByRole("button", { name: "Volver" })).toBeFocused();
        await esperarSinDesbordes(page);
        await captura(page, "3c-apagar");
        // El primer intento se corta sin respuesta: el error queda dentro y el reintento repite la clave.
        const claves: string[] = [];
        let cortar = true;
        await page.route("**/api/v1/mensajeria/centralitas/*/desactivar", async (route) => {
            claves.push(route.request().headers()["idempotency-key"] ?? "");
            if (!cortar) return route.fallback();
            cortar = false;
            await route.abort("failed");
        });
        await apagar.getByRole("button", { name: "Apagar" }).click();
        await expect(apagar).toContainText("Sin conexión con Iris");
        await apagar.getByRole("button", { name: "Apagar" }).click();
        await expect(page.getByText("Centralita apagada")).toBeVisible();
        expect(claves).toHaveLength(2);
        expect(claves[1]).toBe(claves[0]);
        await expect(slot(page, "estado-centralita")).toHaveAttribute("data-estado", "desactivada");

        await conexion.getByRole("button", { name: "Encender" }).click();
        const encender = page.getByRole("alertdialog", { name: /^¿Encender .* en Iris\?$/ });
        await expect(encender.getByRole("term")).toHaveText(["Dirección", "Usuario AMI", "Permisos"]);
        await encender.getByRole("button", { name: "Volver" }).click();
        expect(api.centralita.recibido.activaciones).toBe(0);
        await conexion.getByRole("button", { name: "Encender" }).click();
        await encender.getByRole("button", { name: "Encender" }).click();
        await expect(page.getByText("Centralita encendida")).toBeVisible();
        expect(api.centralita.recibido.activaciones).toBe(1);
    });

    test("si no se pueden leer las extensiones, no hay total: «Reintentar»", async ({ page }) => {
        await abrir(page, RUTA, { conectada: true, extensiones: { 14: "205" }, extensionesFallan: 1 });
        const secuencia = slot(page, "secuencia-avance");
        await expect(secuencia).toHaveAttribute("data-estado", "incompleto");
        await expect(secuencia.getByRole("heading", { name: "Centralita lista", exact: true })).toBeVisible();
        await expect(page.locator("#verificacion-extensiones")).toHaveAttribute("data-estado", "no_leido");
        await esperarSinDesbordes(page);
        await captura(page, "3d-sin-leer");
        await secuencia.getByRole("button", { name: "Reintentar" }).click();
        await expect(secuencia.getByRole("heading", { name: "Centralita lista · 4 de 4" })).toBeVisible();
    });

    test("sin conexión y certificado cambiado: lo dice en llano y se confirma la huella", async ({ page }) => {
        await abrir(page, RUTA, { conectada: true, estado: "desconectada" });
        await expect(slot(page, "aviso-centralita-estado")).toContainText("las llamadas de ese rato no quedan en Iris");
        await captura(page, "3b-sin-conexion");
        await page.unrouteAll({ behavior: "ignoreErrors" });
        await abrir(page, RUTA, { conectada: true, estado: "huella_cambiada" });
        await expect(slot(page, "aviso-centralita-estado")).toContainText("El certificado de la centralita cambió");
        await expect(page.locator("#verificacion-probar")).toHaveAttribute("data-estado", "falta");
        await captura(page, "3c-huella-cambiada");
        await page.getByRole("button", { name: "Comparar y confirmar" }).click();
        await expect(slot(page, "huella-nueva")).toContainText(HUELLA_NUEVA.slice(0, 2).toUpperCase());
        await expect(page.getByRole("button", { name: "Confirmar y conectar" })).toBeDisabled();
        await page.getByText("Es la nueva huella de mi Issabel").click();
        await page.getByRole("button", { name: "Confirmar y conectar" }).click();
        await expect(slot(page, "estado-centralita")).toHaveAttribute("data-estado", "conectada");
    });
});

test.describe("Centralita: cuando suena tu extensión", () => {
    test("cliente reconocido: el mismo aviso de llamada, sin «Contestar», y agregar al ticket", async ({ page }) => {
        const api = await abrir(page, "/tickets", { conectada: true, extensiones: { 1: "204" } });
        await expect(page.getByRole("heading", { name: "Tickets" })).toBeVisible();
        // El panel abrió el flujo de la bandeja (con su extensión): lo que suene desde aquí le llega.
        await expect.poll(() => api.flujoAbierto(), { timeout: 15_000 }).toBe(true);
        api.centralita.sonar(llamadaCentralita());
        const aviso = slot(page, "aviso-centralita");
        await expect(aviso).toContainText("María Fernanda Pérez López");
        await expect(aviso).toContainText("Suena tu extensión 204");
        await expect(aviso.locator('[data-slot="servicio-llamada"]')).toContainText("Fibra 50 Mbps");
        await expect(aviso.getByRole("button", { name: "Contestar" })).toHaveCount(0);
        await esperarSinDesbordes(page, '[data-slot="aviso-centralita"]');
        await captura(page, "4-suena-reconocido");
        await aviso.getByRole("button", { name: "Agregar a #4812" }).click();
        await expect(page.getByText("Llamada agregada al ticket #4812")).toBeVisible();
        expect(api.centralita.recibido.vinculos).toEqual([{ ticketId: 4812 }]);
        // Contestó: en llamada; al colgar, «¿Cómo quedó?» y la nota.
        const base = llamadaCentralita({ ticketId: 4812 });
        api.centralita.actualizar({ ...base, estado: "en_curso", contestadaEn: new Date().toISOString(), usuario: { id: 1, nombre: "Ana" } });
        await expect(aviso).toContainText("En llamada", { timeout: 15_000 });
        api.centralita.actualizar({ ...base, estado: "terminada", duracionSeg: 240, usuario: { id: 1, nombre: "Ana" } }, "llamada_terminada");
        const nota = slot(page, "nota-centralita");
        await expect(nota).toBeVisible({ timeout: 15_000 });
        await captura(page, "4b-al-colgar");
        await nota.getByRole("radio", { name: "Resuelto" }).check({ force: true });
        await nota.getByLabel("Nota (opcional)").fill("Se reinició la ONT");
        await page.getByRole("dialog").getByRole("button", { name: "Guardar", exact: true }).click();
        await expect(page.getByText("Nota guardada")).toBeVisible();
        expect(api.centralita.recibido.anotaciones[0]).toMatchObject({ resultado: "resuelto", nota: "Se reinició la ONT" });
    });

    test("varios posibles: elegir quién llama", async ({ page }) => {
        const api = await abrir(page, "/tickets", { conectada: true, extensiones: { 1: "204" } });
        await expect(page.getByRole("heading", { name: "Tickets" })).toBeVisible();
        // El panel abrió el flujo de la bandeja (con su extensión): lo que suene desde aquí le llega.
        await expect.poll(() => api.flujoAbierto(), { timeout: 15_000 }).toBe(true);
        api.centralita.sonar(
            llamadaCentralita({
                titulo: "+50222451100",
                numero: "+50222451100",
                contacto: { tipo: "desconocido" },
                senales: undefined,
                centralita: {
                    id: 7, tuExtension: "204", receptores: [{ usuarioId: 1, nombre: "Ana", extension: "204" }], coincidencias: 2, asociar: true,
                    candidatos: [{ clienteId: 51, nombre: "Comercial El Roble, S.A.", codigo: "C-51" }, { clienteId: 52, nombre: "Roberto Gómez", codigo: "C-52" }],
                },
            }),
        );
        const aviso = slot(page, "aviso-centralita");
        await expect(aviso.getByRole("radiogroup", { name: "¿Quién llama?" })).toBeVisible();
        await esperarSinDesbordes(page, '[data-slot="aviso-centralita"]');
        await captura(page, "5-suena-varios");
        await aviso.getByRole("radio", { name: "Comercial El Roble, S.A." }).check({ force: true });
        await aviso.getByRole("button", { name: "Es este" }).click();
        await expect(page.getByText("La llamada quedó en el cliente")).toBeVisible();
        expect(api.centralita.recibido.asociaciones).toEqual([{ clienteId: 51 }]);
    });

    test("número desconocido: buscar o crear ticket con la llamada", async ({ page }) => {
        const api = await abrir(page, "/tickets", { conectada: true, extensiones: { 1: "204" } });
        await expect(page.getByRole("heading", { name: "Tickets" })).toBeVisible();
        // El panel abrió el flujo de la bandeja (con su extensión): lo que suene desde aquí le llega.
        await expect.poll(() => api.flujoAbierto(), { timeout: 15_000 }).toBe(true);
        api.centralita.sonar(llamadaCentralita({ titulo: "+50244107788", numero: "+50244107788", contacto: { tipo: "desconocido" }, senales: undefined,
            centralita: { id: 7, tuExtension: "204", receptores: [], coincidencias: 0, candidatos: [], asociar: true } }));
        const aviso = slot(page, "aviso-centralita");
        await expect(aviso).toContainText("Número desconocido");
        await expect(aviso.getByRole("button", { name: "Buscar cliente" })).toBeVisible();
        await esperarSinDesbordes(page, '[data-slot="aviso-centralita"]');
        await captura(page, "6-suena-desconocido");
        await aviso.getByRole("button", { name: "Crear ticket" }).click();
        await expect(page).toHaveURL(/\/tickets\/nuevo\?llamada=/);
        await expect(slot(page, "ticket-desde-llamada")).toBeVisible();
    });

    test("contestó otra persona: lo dice y se cierra sola", async ({ page }) => {
        const api = await abrir(page, "/tickets", { conectada: true, extensiones: { 1: "204" } });
        await expect(page.getByRole("heading", { name: "Tickets" })).toBeVisible();
        // El panel abrió el flujo de la bandeja (con su extensión): lo que suene desde aquí le llega.
        await expect.poll(() => api.flujoAbierto(), { timeout: 15_000 }).toBe(true);
        const l = llamadaCentralita();
        api.centralita.sonar(l);
        await expect(slot(page, "aviso-centralita")).toBeVisible();
        const ext = { id: 7, tuExtension: "204", receptores: [], coincidencias: 1, candidatos: [], asociar: true, extension: "205" };
        api.centralita.actualizar({ ...l, estado: "en_curso", usuario: { id: 15, nombre: "Luis" }, centralita: ext });
        await expect(slot(page, "aviso-centralita")).toContainText("Contestó Luis (ext. 205)", { timeout: 15_000 });
        await captura(page, "7-contesto-otro");
    });

    test("sin extensión no se escucha nada", async ({ page }) => {
        const api = await abrir(page, "/tickets", { conectada: true, extensiones: { 14: "205" } });
        await expect(page.getByRole("heading", { name: "Tickets" })).toBeVisible();
        // Sin extensión el panel no abre el flujo de la centralita.
        await page.waitForTimeout(1000);
        expect(api.flujoAbierto()).toBe(false);
        api.centralita.sonar(llamadaCentralita());
        await page.waitForTimeout(1500);
        await expect(slot(page, "aviso-centralita")).toHaveCount(0);
    });
});
