import type { Page } from "@playwright/test";

/*
 * Flujo en vivo del Mapa (`GET /campo/posiciones/eventos`) que se queda abierto, como el del
 * servidor: `route.fulfill` entrega el cuerpo de una vez y lo cierra, así que se simula dentro de la
 * página con un `ReadableStream`. Sin esto, la API falsa responde 503 `flujos_agotados` (el panel sondea).
 */

type Ventana = Window & { __vivo?: { abiertos: ReadableStreamDefaultController<Uint8Array>[]; empresas: (string | null)[]; estado: number } };

export type VivoFalso = {
    /** Manda un aviso por los flujos abiertos. */
    avisar: (que: "posiciones" | "rutas") => Promise<void>;
    /** El servidor cierra los flujos abiertos. */
    cerrar: () => Promise<void>;
    abiertos: () => Promise<number>;
    /** `X-Iris-Empresa` de cada apertura. */
    empresas: () => Promise<(string | null)[]>;
    /** Con qué estado HTTP responde la siguiente apertura (200 por omisión). */
    responder: (estado: number) => Promise<void>;
};

export async function simularVivo(page: Page, estadoInicial = 200): Promise<VivoFalso> {
    await page.addInitScript((estado) => {
        const w = window as Ventana;
        w.__vivo = { abiertos: [], empresas: [], estado };
        const original = window.fetch.bind(window);
        window.fetch = (entrada, init) => {
            const url = typeof entrada === "string" ? entrada : entrada instanceof URL ? entrada.href : entrada.url;
            if (!url.includes("/api/v1/campo/posiciones/eventos")) return original(entrada, init);
            const v = w.__vivo;
            if (!v) return original(entrada, init);
            v.empresas.push(new Headers(init?.headers).get("X-Iris-Empresa"));
            if (v.estado !== 200) return Promise.resolve(new Response("{}", { status: v.estado }));
            let control: ReadableStreamDefaultController<Uint8Array>;
            const cuerpo = new ReadableStream<Uint8Array>({
                start(c) {
                    control = c;
                    v.abiertos.push(c);
                    const t = new TextEncoder();
                    c.enqueue(t.encode("retry: 3000\n\n"));
                    for (const que of ["posiciones", "rutas"]) c.enqueue(t.encode(`event: ${que}\ndata: {}\n\n`));
                },
            });
            init?.signal?.addEventListener("abort", () => {
                v.abiertos = v.abiertos.filter((x) => x !== control);
                try {
                    control.error(new DOMException("Aborted", "AbortError"));
                } catch {
                    // Ya estaba cerrado.
                }
            });
            return Promise.resolve(new Response(cuerpo, { status: 200, headers: { "Content-Type": "text/event-stream" } }));
        };
    }, estadoInicial);
    return {
        avisar: (que) => page.evaluate((q) => (window as Ventana).__vivo?.abiertos.forEach((c) => c.enqueue(new TextEncoder().encode(`event: ${q}\ndata: {}\n\n`))), que),
        cerrar: () =>
            page.evaluate(() => {
                const v = (window as Ventana).__vivo;
                for (const c of v?.abiertos.splice(0) ?? []) c.close();
            }),
        abiertos: () => page.evaluate(() => (window as Ventana).__vivo?.abiertos.length ?? 0),
        empresas: () => page.evaluate(() => (window as Ventana).__vivo?.empresas ?? []),
        responder: (estado) =>
            page.evaluate((e) => {
                const v = (window as Ventana).__vivo;
                if (v) v.estado = e;
            }, estado),
    };
}
