import { describe, expect, it } from "vitest";
import { leerReportes, LimiteReportes, limpiarUrl, lineaDeLog } from "./reporte-csp";

describe("leerReportes", () => {
    it("report-uri (application/csp-report): directiva, origen bloqueado y ruta, sin consulta ni muestra", () => {
        const [v, ...resto] = leerReportes(
            JSON.stringify({
                "csp-report": {
                    "document-uri": "https://iris.isp.gt/encuesta?id=9#token-secreto",
                    "violated-directive": "script-src-elem 'self'",
                    "effective-directive": "script-src-elem",
                    "blocked-uri": "https://evil.example/robar.js?cookie=abc",
                    "source-file": "https://iris.isp.gt/_next/static/chunks/a.js?v=1",
                    "line-number": 12,
                    "script-sample": "alert(document.cookie)",
                    disposition: "enforce",
                },
            }),
        );
        expect(resto).toEqual([]);
        expect(v).toEqual({
            directiva: "script-src-elem",
            bloqueado: "https://evil.example",
            documento: "/encuesta",
            disposicion: "enforce",
            fuente: "https://iris.isp.gt/_next/static/chunks/a.js",
            linea: 12,
        });
        expect(JSON.stringify(v)).not.toMatch(/token-secreto|cookie|alert|id=9/);
    });
    it("Reporting API (application/reports+json): solo los csp-violation, como mucho 10 por cuerpo", () => {
        const uno = { type: "csp-violation", body: { documentURL: "https://iris.isp.gt/campo?orden=1", effectiveDirective: "img-src", blockedURL: "data", disposition: "report" } };
        const lista = [{ type: "deprecation", body: {} }, ...Array.from({ length: 15 }, () => uno)];
        const r = leerReportes(JSON.stringify(lista));
        expect(r).toHaveLength(10);
        expect(r[0]).toEqual({ directiva: "img-src", bloqueado: "data", documento: "/campo", disposicion: "report", fuente: "", linea: null });
    });
    it("sin directiva efectiva usa la primera palabra de la violada", () => {
        expect(leerReportes(JSON.stringify({ "csp-report": { "violated-directive": "connect-src 'self'" } }))[0]?.directiva).toBe("connect-src");
    });
    it("lo que no se entiende se descarta sin lanzar", () => {
        for (const crudo of ["", "no json", "null", "42", "{}", '{"csp-report":"x"}', "[1,2]"]) {
            expect(leerReportes(crudo), crudo).toEqual([]);
        }
    });
});

describe("limpiarUrl", () => {
    it("palabras de la CSP tal cual; data:, blob: y extensiones solo con su esquema", () => {
        expect(limpiarUrl("inline")).toBe("inline");
        expect(limpiarUrl("EVAL")).toBe("eval");
        expect(limpiarUrl("data:image/png;base64,AAAA")).toBe("data");
        expect(limpiarUrl("blob:https://iris.isp.gt/1234")).toBe("blob");
        expect(limpiarUrl("chrome-extension://abc/x.js")).toBe("chrome-extension");
        expect(limpiarUrl("wss://iris.isp.gt/api/v1/telefono/ws?t=1", true)).toBe("wss://iris.isp.gt");
        expect(limpiarUrl("::raro::")).toBe("otro");
        expect(limpiarUrl(undefined)).toBe("");
    });
});

describe("LimiteReportes", () => {
    it("como mucho el tope por ventana; los omitidos se dicen en el primero de la siguiente", () => {
        const l = new LimiteReportes(2, 1000);
        expect(l.tomar(0)).toEqual({ registrar: true, omitidosAntes: 0 });
        expect(l.tomar(10)).toEqual({ registrar: true, omitidosAntes: 0 });
        expect(l.tomar(20).registrar).toBe(false);
        expect(l.tomar(30).registrar).toBe(false);
        expect(l.tomar(1000)).toEqual({ registrar: true, omitidosAntes: 2 });
        expect(l.tomar(1001)).toEqual({ registrar: true, omitidosAntes: 0 });
    });
});

describe("lineaDeLog", () => {
    it("JSON de una línea con omitidos_antes solo si hubo", () => {
        const v = { directiva: "img-src", bloqueado: "data", documento: "/", disposicion: "enforce" as const, fuente: "", linea: null };
        expect(JSON.parse(lineaDeLog(v, 0))).toEqual({ msg: "csp_violacion", ...v });
        expect(JSON.parse(lineaDeLog(v, 3))).toMatchObject({ omitidos_antes: 3 });
    });
});
