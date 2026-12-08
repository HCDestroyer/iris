import type { Page } from "@playwright/test";

/**
 * La próxima petición POST a `patron` se corta sin respuesta (sin red) y se guarda la
 * `Idempotency-Key` de cada intento; las siguientes siguen a la API falsa. Sirve para comprobar
 * que el error queda dentro del modal y que el reintento repite la misma clave.
 */
export async function fallarUnaVez(page: Page, patron: string): Promise<string[]> {
    const claves: string[] = [];
    let fallar = true;
    await page.route(patron, async (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        claves.push(route.request().headers()["idempotency-key"] ?? "");
        if (!fallar) return route.fallback();
        fallar = false;
        await route.abort("failed");
    });
    return claves;
}
