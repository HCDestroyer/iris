import { describe, expect, it } from "vitest";
import { cabeceraHsts, cabeceraReportes, nuevoNonce, origenPublico, politicaContenido } from "./cabeceras";

const directivas = (csp: string) => new Map(csp.split("; ").map((d) => [d.split(" ")[0] ?? "", d.split(" ").slice(1)]));

describe("politicaContenido", () => {
    it("scripts solo con el nonce y strict-dynamic; nada de unsafe-inline ni eval en producción", () => {
        const d = directivas(politicaContenido({ nonce: "abc" }));
        expect(d.get("script-src")).toEqual(["'self'", "'nonce-abc'", "'strict-dynamic'"]);
        expect(d.get("object-src")).toEqual(["'none'"]);
        expect(d.get("base-uri")).toEqual(["'self'"]);
        expect(d.get("frame-ancestors")).toEqual(["'none'"]);
        expect(d.get("form-action")).toEqual(["'self'"]);
    });
    it("lo que usa la app: teselas de OSM, workers blob: de MapLibre, blob: de fotos y audio, SDK de Meta", () => {
        const d = directivas(politicaContenido({ nonce: "n" }));
        expect(d.get("connect-src")).toEqual(expect.arrayContaining(["'self'", "https://tile.openstreetmap.org", "https://connect.facebook.net"]));
        expect(d.get("img-src")).toEqual(expect.arrayContaining(["'self'", "blob:", "data:", "https://tile.openstreetmap.org"]));
        expect(d.get("worker-src")).toEqual(["'self'", "blob:"]);
        expect(d.get("media-src")).toEqual(["'self'", "blob:", "data:"]);
        expect(d.get("frame-src")).toEqual(["https://*.facebook.com"]);
    });
    it("el WebSocket del origen público, ws: con http y wss: con https", () => {
        expect(directivas(politicaContenido({ nonce: "n", publico: new URL("https://iris.isp.gt") })).get("connect-src")).toContain("wss://iris.isp.gt");
        expect(directivas(politicaContenido({ nonce: "n", publico: new URL("http://iris-lab:3000") })).get("connect-src")).toContain("ws://iris-lab:3000");
    });
    it("reporta las violaciones a /csp-reporte con report-uri y report-to", () => {
        const d = directivas(politicaContenido({ nonce: "n" }));
        expect(d.get("report-uri")).toEqual(["/csp-reporte"]);
        expect(d.get("report-to")).toEqual(["csp"]);
    });
    it("Reporting-Endpoints: absoluto con el origen público, relativo sin él", () => {
        expect(cabeceraReportes(new URL("https://iris.isp.gt"))).toBe('csp="https://iris.isp.gt/csp-reporte"');
        expect(cabeceraReportes(null)).toBe('csp="/csp-reporte"');
    });
    it("en desarrollo permite eval y el WebSocket de la recarga en caliente", () => {
        const d = directivas(politicaContenido({ nonce: "n", desarrollo: true }));
        expect(d.get("script-src")).toContain("'unsafe-eval'");
        expect(d.get("connect-src")).toContain("ws:");
    });
});

describe("nuevoNonce", () => {
    it("128 bits en base64, distinto cada vez", () => {
        const a = nuevoNonce();
        expect(a).toMatch(/^[A-Za-z0-9+/]{22}==$/);
        expect(nuevoNonce()).not.toBe(a);
    });
});

describe("origenPublico y HSTS", () => {
    it("solo http(s) y sin ruta", () => {
        expect(origenPublico("https://iris.isp.gt/panel/")?.href).toBe("https://iris.isp.gt/");
        expect(origenPublico("ftp://iris")).toBeNull();
        expect(origenPublico("no es url")).toBeNull();
        expect(origenPublico(undefined)).toBeNull();
    });
    it("HSTS de un año sin subdominios, solo por https", () => {
        expect(cabeceraHsts(new URL("https://iris.isp.gt"), undefined)).toBe("max-age=31536000");
        expect(cabeceraHsts(new URL("https://iris.isp.gt"), "false")).toBeNull();
        expect(cabeceraHsts(new URL("http://iris-lab"), undefined)).toBeNull();
        expect(cabeceraHsts(null, undefined)).toBeNull();
    });
});
