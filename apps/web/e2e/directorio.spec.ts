import path from "node:path";
import { expect, test } from "@playwright/test";
import { copiaExterna, ESTE, JUAN_SUR, SUR } from "./api-directorio";
import { ADMIN, conSesion, CSRF, simularApi, SOPORTE, type ApiFalsa } from "./api-falsa";
import { accionFila } from "./ayudas";
import { buscarDesbordes } from "./desbordes";

/*
 * Clientes de otros servidores Argos (contrato con Argos 0.20.0 §16): sus tickets, en la ficha y en
 * la bandeja. Buscarlos y abrirles uno: `directorio-pantalla.spec.ts`. El riesgo es confundir personas: el 877 existe en los tres servidores (e2e/api-directorio.ts).
 */

const carpeta = process.env.IRIS_CAPTURAS ?? path.join("test-results", "capturas");
const HORA = 60 * 60_000;

/** Un ticket del escenario pasa a ser del Juan de Servidor Sur, con la copia leída hace `hace` ms. */
function hacerExterno(api: ApiFalsa, id: number, hace: number) {
    const t = api.tickets.find((x) => x.id === id);
    if (!t) throw new Error(`falta el ticket ${id}`);
    const copia = copiaExterna(JUAN_SUR, 8771, new Date(Date.now() - hace).toISOString());
    Object.assign(t, { clienteId: null, servicioId: null, soloAtencion: true, clienteExterno: copia, contacto: { nombre: copia.nombre, telefono: copia.telefono, correo: copia.correo, verificado: true } });
    delete t.datosArgos;
    return t;
}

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
