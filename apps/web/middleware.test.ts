import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RUTAS_PUBLICAS } from "./lib/legal/paginas";
import { config, exigeSesion, middleware } from "./middleware";

const pedir = (ruta: string, cabeceras: Record<string, string> = {}) => new NextRequest(`http://iris.test${ruta}`, { headers: cabeceras });
const conCookie = (ruta: string, cookies: string) => pedir(ruta, { cookie: cookies });
/** ¿El middleware corre en esa ruta? (el matcher de Next, como expresión regular). */
const corre = (ruta: string) => config.matcher.some((m) => new RegExp(`^${m}$`).test(ruta));

beforeEach(() => {
    vi.stubEnv("IRIS_BASE_URL", "");
    vi.stubEnv("IRIS_HSTS", "");
});
afterEach(() => {
    vi.unstubAllEnvs();
});

describe("middleware: sesión", () => {
    it("el panel sin iris_sesion va a /entrar", () => {
        expect(middleware(pedir("/tickets")).headers.get("location")).toBe("http://iris.test/entrar?siguiente=%2Ftickets");
    });
    it("/soporte no exige iris_sesion: con iris_portal pasa", () => {
        expect(middleware(conCookie("/soporte", "iris_portal=p")).headers.get("location")).toBeNull();
        expect(middleware(conCookie("/soporte/12", "iris_portal=p")).headers.get("location")).toBeNull();
    });
    it("/soporte sin iris_portal va a la entrada del portal (aunque haya sesión del panel)", () => {
        expect(middleware(conCookie("/soporte/nuevo", "iris_sesion=s")).headers.get("location")).toBe("http://iris.test/soporte/entrar");
    });
    it("/soporte/entrar no exige nada; la API no pasa por el middleware", () => {
        expect(middleware(pedir("/soporte/entrar")).headers.get("location")).toBeNull();
        expect(corre("/api/v1/portal/sesion")).toBe(false);
        expect(exigeSesion("/soporte")).toBe(true);
        expect(exigeSesion("/tickets")).toBe(true);
    });
    it("la encuesta pública no exige sesión; la lista del panel sí", () => {
        expect(exigeSesion("/encuesta")).toBe(false);
        expect(exigeSesion("/encuestas")).toBe(true);
    });
    it("el autologin desde Argos no exige sesión", () => {
        expect(exigeSesion("/sso/entrar")).toBe(false);
        expect(exigeSesion("/sso")).toBe(true);
    });
    it("las páginas legales públicas no exigen sesión (Meta las abre sin sesión)", () => {
        for (const ruta of RUTAS_PUBLICAS) {
            expect(exigeSesion(ruta), ruta).toBe(false);
            expect(middleware(pedir(ruta)).headers.get("location"), ruta).toBeNull();
        }
        expect(exigeSesion("/robots.txt")).toBe(false);
        // Lo parecido sigue pidiendo sesión.
        expect(exigeSesion("/privacidades")).toBe(true);
        expect(exigeSesion("/en")).toBe(true);
        expect(exigeSesion("/en/tickets")).toBe(true);
        expect(exigeSesion("/terminos-internos")).toBe(true);
    });
    it("los reportes de la CSP no exigen sesión (el navegador los manda sin cookies)", () => {
        expect(exigeSesion("/csp-reporte")).toBe(false);
        expect(exigeSesion("/csp-reporte/x")).toBe(true);
        expect(exigeSesion("/csp-reportes")).toBe(true);
    });
    it("/campo y su manifest no exigen sesión (abren sin señal); el service worker no pasa por el middleware", () => {
        expect(exigeSesion("/campo")).toBe(false);
        expect(exigeSesion("/campo/manifest.webmanifest")).toBe(false);
        expect(middleware(pedir("/campo")).headers.get("location")).toBeNull();
        expect(corre("/sw.js")).toBe(false);
        expect(exigeSesion("/campos")).toBe(true);
    });
});

describe("middleware: redirecciones sin el host del cliente (B1)", () => {
    it("ignora X-Forwarded-Host y Host: redirige al origen público configurado", () => {
        vi.stubEnv("IRIS_BASE_URL", "https://iris.isp.gt/");
        const r = middleware(pedir("/tickets", { "x-forwarded-host": "evil.example", "x-forwarded-proto": "http", host: "evil.example" }));
        expect(r.headers.get("location")).toBe("https://iris.isp.gt/entrar?siguiente=%2Ftickets");
        const portal = middleware(pedir("/soporte", { "x-forwarded-host": "evil.example" }));
        expect(portal.headers.get("location")).toBe("https://iris.isp.gt/soporte/entrar");
    });
    it("sin IRIS_BASE_URL tampoco usa X-Forwarded-Host (ni falla con una lista encadenada)", () => {
        expect(middleware(pedir("/tickets", { "x-forwarded-host": "evil.example" })).headers.get("location")).toBe("http://iris.test/entrar?siguiente=%2Ftickets");
        const encadenado = middleware(pedir("/", { "x-forwarded-host": "evil.example, iris.local" }));
        expect(encadenado.status).toBe(307);
        expect(encadenado.headers.get("location")).toBe("http://iris.test/entrar");
    });
    it("una IRIS_BASE_URL que no es http(s) no cuenta", () => {
        vi.stubEnv("IRIS_BASE_URL", "javascript:alert(1)");
        expect(middleware(pedir("/tickets")).headers.get("location")).toBe("http://iris.test/entrar?siguiente=%2Ftickets");
    });
});

describe("middleware: CSP y HSTS", () => {
    const csp = (r: Response) => r.headers.get("content-security-policy") ?? "";
    const nonce = (valor: string) => /'nonce-([^']+)'/.exec(valor)?.[1];

    it("cada respuesta lleva su CSP con un nonce nuevo, también las redirecciones", () => {
        const a = middleware(conCookie("/tickets", "iris_sesion=s"));
        const b = middleware(conCookie("/tickets", "iris_sesion=s"));
        expect(nonce(csp(a))).toMatch(/^[A-Za-z0-9+/]{22}==$/);
        expect(nonce(csp(a))).not.toBe(nonce(csp(b)));
        expect(csp(a)).toContain("'strict-dynamic'");
        expect(csp(a)).toContain("frame-ancestors 'none'");
        expect(csp(middleware(pedir("/tickets")))).toContain("frame-ancestors 'none'");
    });
    it("pasa el nonce a Next en la petición (CSP y x-nonce), el mismo de la respuesta", () => {
        const r = middleware(conCookie("/tickets", "iris_sesion=s"));
        expect(r.headers.get("x-middleware-request-x-nonce")).toBe(nonce(csp(r)));
        expect(r.headers.get("x-middleware-request-content-security-policy")).toBe(csp(r));
    });
    it("corre en las páginas, /campo y las públicas; no en la API, los estáticos ni el service worker", () => {
        for (const ruta of ["/", "/tickets", "/campo", "/campo/manual/orden", "/entrar", "/encuesta", "/soporte/entrar", "/privacidad"]) {
            expect(corre(ruta), ruta).toBe(true);
        }
        for (const ruta of ["/api/v1/yo", "/_next/static/chunks/main.js", "/_next/image", "/sw.js"]) {
            expect(corre(ruta), ruta).toBe(false);
        }
    });
    it("HSTS solo con IRIS_BASE_URL https (sin subdominios) y salvo IRIS_HSTS=false", () => {
        expect(middleware(pedir("/entrar")).headers.get("strict-transport-security")).toBeNull();
        vi.stubEnv("IRIS_BASE_URL", "http://iris-lab:3000");
        expect(middleware(pedir("/entrar")).headers.get("strict-transport-security")).toBeNull();
        vi.stubEnv("IRIS_BASE_URL", "https://iris.isp.gt");
        expect(middleware(pedir("/entrar")).headers.get("strict-transport-security")).toBe("max-age=31536000");
        vi.stubEnv("IRIS_HSTS", "false");
        expect(middleware(pedir("/entrar")).headers.get("strict-transport-security")).toBeNull();
    });
    it("Reporting-Endpoints para report-to en cada respuesta, también las redirecciones", () => {
        expect(middleware(pedir("/entrar")).headers.get("reporting-endpoints")).toBe('csp="/csp-reporte"');
        expect(middleware(pedir("/tickets")).headers.get("reporting-endpoints")).toBe('csp="/csp-reporte"');
        vi.stubEnv("IRIS_BASE_URL", "https://iris.isp.gt");
        expect(middleware(pedir("/entrar")).headers.get("reporting-endpoints")).toBe('csp="https://iris.isp.gt/csp-reporte"');
    });
    it("con IRIS_BASE_URL, el WebSocket del mismo origen se nombra en connect-src", () => {
        vi.stubEnv("IRIS_BASE_URL", "https://iris.isp.gt");
        expect(csp(middleware(pedir("/entrar")))).toMatch(/connect-src 'self' wss:\/\/iris\.isp\.gt /);
    });
});
