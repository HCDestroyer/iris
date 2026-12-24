import { describe, expect, it } from "vitest";
import { TESELAS_OSM } from "@/componentes/mapa/base";
import { CACHE_TESELAS, esTesela, olvidarTeselas, prepararTeselas, teselaALaVista } from "./teselas";

describe("teselas guardadas en el teléfono", () => {
    it("reconoce las del mapa y nada más de ese sitio ni de otro", () => {
        expect(esTesela(new URL(TESELAS_OSM.replace("{z}/{x}/{y}", "12/1018/1889")))).toBe(true);
        expect(esTesela(new URL("https://tile.openstreetmap.org/copyright"))).toBe(false);
        expect(esTesela(new URL("https://iris.test/12/1/1.png"))).toBe(false);
    });

    it("solo falta en el mapa la que se está viendo", () => {
        const vista = { oeste: -90.56, sur: 14.58, este: -90.48, norte: 14.65 };
        expect(teselaALaVista({ z: 13, x: 2036, y: 3759 }, 12.1, vista)).toBe(true);
        expect(teselaALaVista({ z: 12, x: 1018, y: 1879 }, 12.1, vista)).toBe(false); // de pasada, otro acercamiento
        expect(teselaALaVista({ z: 13, x: 2050, y: 3759 }, 12.1, vista)).toBe(false); // fuera de lo que se ve
    });

    // El borrado de verdad (caché, anotaciones y marca) se prueba en el navegador: e2e/campo-mapa.spec.ts.
    it("sin caché en el navegador (modo privado) no falla", async () => {
        await expect(prepararTeselas(51)).resolves.toBeUndefined();
        await expect(olvidarTeselas()).resolves.toBeUndefined();
    });
});
