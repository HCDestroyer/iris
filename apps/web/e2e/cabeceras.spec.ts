import { expect, test } from "@playwright/test";
import { ADMIN, conSesion, simularApi } from "./api-falsa";

/*
 * Cabeceras de seguridad (next.config.ts y middleware.ts): nadie embebe Iris en un iframe
 * (clickjacking), en el panel, la encuesta pública, la entrada y el proxy de /api; nosniff en todo;
 * las páginas con una CSP de scripts con nonce por respuesta; el service worker sigue sin caché.
 */

const sinIframe = (h: Record<string, string>) => {
    expect(h["x-frame-options"]).toBe("DENY");
    expect(h["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(h["permissions-policy"]).toBe("microphone=(self), camera=(self), geolocation=(self)");
    expect(h["x-content-type-options"]).toBe("nosniff");
    expect(h["referrer-policy"]).toBe("strict-origin-when-cross-origin");
};

const nonceDe = (csp: string | undefined) => /'nonce-([^']+)'/.exec(csp ?? "")?.[1];

const conCsp = (h: Record<string, string>) => {
    sinIframe(h);
    const csp = h["content-security-policy"] ?? "";
    expect(csp).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/]+=*' 'strict-dynamic'/);
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).not.toContain("unsafe-eval");
};

test("X-Frame-Options, frame-ancestors, nosniff y CSP en /, /encuesta, /entrar, /campo y /api", async ({ page, context, baseURL, request }) => {
    await simularApi(page);
    await conSesion(context, baseURL ?? "", ADMIN.correo);
    const panel = await page.goto("/");
    conCsp(panel?.headers() ?? {});

    for (const ruta of ["/encuesta", "/entrar", "/campo"]) {
        const r = await request.get(ruta);
        expect(r.status()).toBe(200);
        conCsp(r.headers());
    }
    // Sin sesión, / redirige a /entrar: la redirección también lleva las cabeceras.
    const redireccion = await request.get("/", { maxRedirects: 0 });
    expect(redireccion.status()).toBe(307);
    conCsp(redireccion.headers());
    // El proxy de /api (aquí sin API detrás: 502) también.
    sinIframe((await request.get("/api/v1/yo")).headers());

    const sw = await request.get("/sw.js");
    expect(sw.headers()["cache-control"]).toBe("no-cache, no-store, must-revalidate");
    sinIframe(sw.headers());
});

test("cada respuesta trae su nonce y los scripts del HTML lo llevan", async ({ request }) => {
    const a = await request.get("/entrar");
    const b = await request.get("/entrar");
    const nonce = nonceDe(a.headers()["content-security-policy"]);
    expect(nonce).toBeTruthy();
    expect(nonce).not.toBe(nonceDe(b.headers()["content-security-policy"]));
    const html = await a.text();
    const scripts = [...html.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]);
    expect(scripts.length).toBeGreaterThan(0);
    for (const s of scripts) {
        expect(s, s).toContain(`nonce="${nonce}"`);
    }
});

test("la página carga sin violaciones de CSP", async ({ page }) => {
    const violaciones: string[] = [];
    page.on("console", (m) => {
        if (/Content Security Policy/i.test(m.text())) violaciones.push(m.text());
    });
    await page.goto("/entrar");
    await expect(page.getByRole("button", { name: /Entrar/ }).first()).toBeVisible();
    expect(violaciones).toEqual([]);
});

test("la redirección a /entrar no usa el X-Forwarded-Host ni el Host del cliente (B1)", async ({ request, baseURL }) => {
    const r = await request.get("/tickets", { maxRedirects: 0, headers: { "X-Forwarded-Host": "evil.example", "X-Forwarded-Proto": "https" } });
    expect(r.status()).toBe(307);
    const destino = new URL(r.headers()["location"] ?? "");
    const base = new URL(baseURL ?? "");
    // El origen de IRIS_BASE_URL (Next escribe 127.0.0.1 como localhost al normalizar la redirección).
    expect(destino.hostname.replace("localhost", "127.0.0.1")).toBe(base.hostname);
    expect(destino.port).toBe(base.port);
    expect(destino.protocol).toBe(base.protocol);
    expect(destino.pathname).toBe("/entrar");
    expect(r.headers()["location"]).not.toContain("evil.example");
});

test("el optimizador de imágenes de Next está apagado", async ({ request }) => {
    const r = await request.get("/_next/image?url=%2Ficon.svg&w=64&q=75");
    expect(r.status()).not.toBe(200);
});
