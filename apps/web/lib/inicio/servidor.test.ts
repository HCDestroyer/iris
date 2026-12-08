import { describe, expect, it } from "vitest";
import type { ComponenteSalud, Salud } from "@/lib/sistema/salud";
import { gruposAparte, porcentajeDe, problemasAparte, recursosServidor, tonoBarra } from "./servidor";

const c = (clave: string, estado: ComponenteSalud["estado"], metricas: Record<string, number> = {}): ComponenteSalud => ({
    clave,
    nombre: clave,
    estado,
    detalle: `detalle ${clave}`,
    desde: null,
    latenciaMs: null,
    metricas,
});

const salud = (estado: Salud["estado"], host: ComponenteSalud[], nucleo: ComponenteSalud[] = [c("api", "ok")]): Salud =>
    ({
        estado,
        grupos: [
            { clave: "nucleo", nombre: "Núcleo", estado: "ok", componentes: nucleo },
            { clave: "host", nombre: "Servidor", estado: "ok", componentes: host },
        ],
    }) as Salud;

describe("recursos del servidor", () => {
    it("CPU por la carga por núcleo; memoria y disco por su porcentaje", () => {
        const s = salud("ok", [c("cpu", "ok", { por_nucleo: 0.25 }), c("memoria", "ok", { porcentaje: 31.4 }), c("disco", "degradado", { porcentaje: 88.1 })]);
        expect(recursosServidor(s).map((r) => [r.clave, r.porcentaje, r.estado])).toEqual([
            ["cpu", 25, "ok"],
            ["memoria", 31.4, "ok"],
            ["disco", 88.1, "degradado"],
        ]);
    });

    it("nunca inventa: sin métrica o sin datos no hay porcentaje", () => {
        expect(porcentajeDe(c("memoria", "ok"))).toBeNull();
        expect(porcentajeDe(c("disco", "desconocido", { porcentaje: 50 }))).toBeNull();
        expect(porcentajeDe(c("cpu", "ok", { por_nucleo: Number.NaN }))).toBeNull();
    });

    it("la CPU saturada no pasa de 100 %", () => {
        expect(porcentajeDe(c("cpu", "caido", { por_nucleo: 3.2 }))).toBe(100);
        expect(porcentajeDe(c("cpu", "ok", { por_nucleo: -1 }))).toBe(0);
    });

    it("solo los recursos que el servidor informó, en el orden CPU, memoria, disco", () => {
        const s = salud("ok", [c("disco", "ok", { porcentaje: 40 }), c("cpu", "ok", { por_nucleo: 0.1 })]);
        expect(recursosServidor(s).map((r) => r.clave)).toEqual(["cpu", "disco"]);
    });

    it("el color de la barra sigue al estado", () => {
        expect(tonoBarra("ok")).toBe("normal");
        expect(tonoBarra("degradado")).toBe("aviso");
        expect(tonoBarra("caido")).toBe("error");
        expect(tonoBarra("desconocido")).toBe("normal");
    });

    it("grupos aparte sin el del servidor y problemas sin repetir los recursos", () => {
        const s = salud("degradado", [c("disco", "degradado", { porcentaje: 90 })], [c("api", "ok"), c("redis", "caido"), c("outbox", "degradado")]);
        expect(gruposAparte(s).map((g) => g.clave)).toEqual(["nucleo"]);
        expect(problemasAparte(s).map((x) => x.clave)).toEqual(["redis", "outbox"]);
    });
});
