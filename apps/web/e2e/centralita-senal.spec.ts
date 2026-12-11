import { expect, test } from "@playwright/test";
import { ADMIN, conSesion, EMPRESAS, simularApi } from "./api-falsa";
import { llamadaCentralita } from "./api-centralita";
import { buscarDesbordes } from "./desbordes";

/*
 * «Motivo cuando no suena» (.claude/integration/asistente-ventas.md, parte 2; contratos/voz.md §2.10):
 * en las llamadas de la centralita del ticket, una que nadie contestó dice lo que informó la
 * centralita de cada extensión, tal como lo manda el servidor, con un «?» que explica que Iris no
 * distingue otra llamada, No molestar ni un rechazo. Sin señal, «Sin respuesta» a secas. En los 4
 * proyectos y sin desbordes.
 */

const UNA = [EMPRESAS[0] ?? { id: 10, nombre: "Cable Norte" }];

test("una llamada perdida dice lo que informó la centralita por extensión, con su ayuda", async ({ page }) => {
    const conSenal = llamadaCentralita({
        id: "0193f0aa-0000-7000-8000-0000000000a1", estado: "perdida", ticketId: 1, sonoEn: "2026-10-28T16:30:00Z",
        centralita: { id: 7, receptores: [
            { usuarioId: 1, nombre: "Ana", extension: "204", senal: "busy", causa: 17, senalTexto: "ocupado (causa 17)" },
            { usuarioId: 2, nombre: "Luis", extension: "205", senal: "noanswer", causa: null, senalTexto: "no contestó" },
        ], coincidencias: 1, candidatos: [], asociar: true },
    });
    const sinSenal = llamadaCentralita({
        id: "0193f0aa-0000-7000-8000-0000000000a2", estado: "perdida", ticketId: 1, sonoEn: "2026-10-28T15:30:00Z",
        centralita: { id: 7, receptores: [{ usuarioId: 1, nombre: "Ana", extension: "204" }], coincidencias: 1, candidatos: [], asociar: true },
    });
    await simularApi(page, { centralita: { conectada: true, llamadas: [conSenal, sinSenal] }, empresas: UNA });
    await conSesion(page.context(), test.info().project.use.baseURL ?? "", ADMIN.correo);
    await page.goto("/tickets/1");
    await page.getByRole("tab", { name: /Historial/ }).click();
    const lista = page.getByRole("list", { name: "Llamadas de este ticket" });
    const con = lista.locator(`[data-llamada="${conSenal.id}"]`);
    await expect(con).toContainText("Sin respuesta");
    await expect(con).toContainText("sonó en 204: ocupado (causa 17) y 205: no contestó");
    await expect(con.getByRole("button", { name: /Qué significa: Iris solo ve lo que informa la centralita/ })).toBeVisible();
    const sin = lista.locator(`[data-llamada="${sinSenal.id}"]`);
    await expect(sin).toContainText("Sin respuesta");
    await expect(sin).toContainText("sonó en 204");
    await expect(sin.getByRole("button", { name: /Qué significa/ })).toHaveCount(0);
    await expect.poll(() => buscarDesbordes(page, "body"), { timeout: 5_000 }).toEqual([]);
});
