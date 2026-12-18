// Textos del corte manual en /campo: la descripción y la dirección que ve el técnico, sin nombres de
// sistemas y sin repetir lo que dice el aviso del corte (también en las órdenes ya abiertas).
import { describe, expect, it } from "vitest";
import { descripcionCampo, direccionCampo } from "./campo";

const SISTEMAS = /smartolt|\bacs\b|genieacs|argos|tr-069/i;
const VIEJA = "Cortar el cable (TV) a mano en campo o en la OLT: Argos no pudo hacerlo por SmartOLT (el servicio no tiene ONU registrada en SmartOLT). Solicitud 7001 de Argos.";
const MIXTO = " Es un servicio mixto: solo se toca el cable; el internet sigue igual.";
const NUEVA = "Reconectar el cable (TV) a mano en campo o en la OLT: no se pudo hacer a distancia (la ONU no respondió al cambio a distancia). Solicitud 7002.";

describe("descripcionCampo", () => {
    it("quita lo que Iris escribió en una orden de corte, vieja o nueva, mixta o no", () => {
        for (const d of [VIEJA, VIEJA + MIXTO, NUEVA, NUEVA + MIXTO]) expect(descripcionCampo(d, true)).toBe("");
    });

    it("conserva lo que alguien agregó después, sin sistemas", () => {
        const d = descripcionCampo(`${VIEJA + MIXTO}\nLlamar antes de llegar.`, true);
        expect(d).toBe("Llamar antes de llegar.");
        expect(d).not.toMatch(SISTEMAS);
    });

    it("una orden que no es de corte se muestra tal cual", () => {
        expect(descripcionCampo(VIEJA, false)).toBe(VIEJA);
        expect(descripcionCampo("Revisar la antena", false)).toBe("Revisar la antena");
        expect(descripcionCampo(null, true)).toBe("");
    });
});

describe("direccionCampo", () => {
    it("la dirección por confirmar no nombra sistemas", () => {
        expect(direccionCampo("Por confirmar (servicio 8821 de Argos)")).toBe("Por confirmar (servicio 8821)");
        expect(direccionCampo("Por confirmar (servicio 8821)")).toBe("Por confirmar (servicio 8821)");
        expect(direccionCampo("Zona 5, casa de Argos López")).toBe("Zona 5, casa de Argos López");
        expect(direccionCampo(null)).toBe("");
    });
});
