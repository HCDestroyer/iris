import { expect, test } from "@playwright/test";
import { conSesionTecnico, simularApiCampo } from "./api-campo";

/*
 * Pedido del PM: «si sincronizo el cliente de Argos, Iris también lo debe actualizar en tiempo real
 * en la app». Con la orden abierta, el servidor avisa por GET /campo/eventos (sin datos), la app
 * pide /campo/cambios al momento y muestra «Datos del cliente actualizados», sin recargar ni esperar
 * el sondeo de cada minuto. En escritorio y teléfono.
 */

test.beforeEach(async ({ context, baseURL }) => {
    await conSesionTecnico(context, baseURL ?? "");
});

test("Argos cambia el cliente: la orden abierta lo muestra al momento, con un aviso discreto", async ({ page }) => {
    const api = await simularApiCampo(page, { vivo: true });
    await page.goto("/campo?orden=101");
    const resumen = page.getByRole("article");
    await expect(resumen.getByText("María Castillo").first()).toBeVisible();
    await expect.poll(() => api.conexionesVivo).toBeGreaterThan(0);
    const pedidasAntes = api.peticiones.filter((p) => p.ruta === "/api/v1/campo/cambios").length;
    // El flujo lleva la sesión y la empresa como cualquier llamada de campo, y nunca datos.
    const flujo = api.peticiones.find((p) => p.ruta === "/api/v1/campo/eventos");
    expect(flujo?.canal).toBe("campo");

    // En Argos se resincroniza el cliente: nombre y teléfono nuevos.
    const orden = api.ordenes.get(101);
    if (!orden?.cliente) throw new Error("falta la orden 101");
    const nueva = structuredClone(orden);
    nueva.cliente = { ...orden.cliente, nombre: "María Castillo de León", telefono: "+502 5555-9876" };
    api.ordenes.set(101, nueva);
    api.cambiar({ tipo: "actualizada", ordenId: 101, orden: nueva });
    api.avisarVivo();

    const aviso = page.getByTestId("campo-datos-cliente");
    await expect(aviso).toBeVisible({ timeout: 10_000 });
    await expect(aviso).toContainText("Datos del cliente actualizados");
    await expect(resumen.getByText("María Castillo de León").first()).toBeVisible();
    // Llegó por el aviso en vivo, no por el sondeo de cada minuto.
    expect(api.peticiones.filter((p) => p.ruta === "/api/v1/campo/cambios").length).toBeGreaterThan(pedidasAntes);

    // «Entendido» lo quita; un cambio sin datos de Argos nuevos no lo vuelve a mostrar.
    await aviso.getByRole("button", { name: "Entendido" }).click();
    await expect(aviso).toBeHidden();
    api.cambiar({ tipo: "actualizada", ordenId: 101, orden: { ...structuredClone(nueva), version: nueva.version + 1 } });
    await expect.poll(() => api.conexionesVivo, { timeout: 15_000 }).toBeGreaterThan(1);
    api.avisarVivo();
    await expect.poll(() => api.peticiones.filter((p) => p.ruta === "/api/v1/campo/cambios").length, { timeout: 10_000 }).toBeGreaterThan(pedidasAntes + 1);
    await expect(aviso).toBeHidden();
});

test("sin el flujo (503) la app sigue con lo guardado y sin aviso", async ({ page }) => {
    const api = await simularApiCampo(page);
    await page.goto("/campo?orden=101");
    await expect(page.getByRole("article").getByText("María Castillo").first()).toBeVisible();
    await expect.poll(() => api.peticiones.filter((p) => p.ruta === "/api/v1/campo/eventos").length).toBe(1);
    await expect(page.getByTestId("campo-datos-cliente")).toBeHidden();
});
