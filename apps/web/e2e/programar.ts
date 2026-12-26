import { expect, type Locator, type Page } from "@playwright/test";
import { elegirOpcion, escribirFecha, escribirHora, esperarValorCampo } from "./controles";

/*
 * «Programar visita» (docs/ui/programar-visita.md): el mismo panel en la ficha, la lista, la Agenda,
 * el Despacho y el Mapa. Día, técnico (de asignables), hora (franja libre u «Otra hora»), ventana
 * plegada y motivo al reprogramar.
 */

/** El panel abierto («Programar visita» o «Reprogramar visita»). */
export function panelProgramar(page: Page): Locator {
    return page.getByRole("dialog", { name: /^(Programar|Reprogramar) visita$/ });
}

/** La acción principal de la ficha: va en su franja (en escritorio y en el teléfono). */
export function accionPrincipal(page: Page, nombre: string | RegExp): Locator {
    return page.getByRole("button", { name: nombre, exact: typeof nombre === "string" }).filter({ visible: true }).first();
}

/** Elige el técnico por su nombre (la opción dice además «libre 3 h» o el motivo). */
export async function elegirTecnico(panel: Locator, nombre: string): Promise<void> {
    await elegirOpcion(panel.getByLabel("Técnico"), new RegExp(`^${nombre}`));
}

/**
 * Espera a que el panel tenga las horas libres del día elegido. Mientras las busca no hay franjas y la
 * hora se ve como un campo «Hora»; si la respuesta llega entre que se mira y se hace clic, ese campo
 * desaparece (lo reemplaza el grupo de franjas) y el clic espera para siempre. Cada cifra del año
 * escrito es otra fecha y otra consulta, así que esto pasa justo después de `escribirFecha`.
 */
async function esperarHorasLibres(panel: Locator): Promise<void> {
    await expect(panel.getByText("Buscando sus horas libres…")).toHaveCount(0);
}

/** Elige la hora: la franja libre si está; si no, «Otra hora» y la escribe. */
export async function elegirHora(panel: Locator, hora: string): Promise<void> {
    await esperarHorasLibres(panel);
    const grupo = panel.getByRole("radiogroup", { name: "Hora" });
    if ((await grupo.count()) > 0) {
        const franja = grupo.getByRole("radio", { name: hora, exact: true });
        if ((await franja.count()) > 0) {
            await franja.click({ force: true });
            await expect(franja).toBeChecked();
            return;
        }
        await grupo.getByRole("radio", { name: "Otra hora" }).click({ force: true });
        await escribirHora(panel, "Otra hora", hora);
        return;
    }
    await escribirHora(panel, "Hora", hora);
}

/** Día, técnico y hora en el orden del panel. */
export async function programarEn(panel: Locator, d: { dia?: string; tecnico?: string; hora?: string }): Promise<void> {
    if (d.dia) {
        await escribirFecha(panel, "Día", d.dia);
        await esperarValorCampo(panel, "Día", d.dia);
    }
    if (d.tecnico) await elegirTecnico(panel, d.tecnico);
    if (d.hora) await elegirHora(panel, d.hora);
}

/** «Más» de la franja de la ficha (el de la isla del menú se llama igual). */
export function masFicha(page: Page): Locator {
    return page.locator('[data-slot="acciones-ficha"]').getByRole("button", { name: "Más", exact: true });
}
