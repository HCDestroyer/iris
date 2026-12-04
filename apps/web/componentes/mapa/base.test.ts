import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { COLOR_RESERVA, token } from "./base";

const aqui = path.dirname(fileURLToPath(import.meta.url));
const leerFuente = (archivo: string) => readFileSync(path.join(aqui, "..", archivo), "utf8");

describe("colores de los mapas", () => {
    it("lee el token --iris-* del documento (sin espacios) y usa el gris de reserva sin estilos", () => {
        expect(token("--iris-primario", () => " #4f46e5 ")).toBe("#4f46e5");
        expect(token("--iris-primario", () => "")).toBe(COLOR_RESERVA);
        // En el servidor (sin `document`) no falla.
        expect(token("--iris-exito-punto")).toBe(COLOR_RESERVA);
    });

    it("los mapas no traen colores crudos ni alias --hx-*: solo tokens --iris-*", () => {
        for (const archivo of ["despacho/mapa.tsx", "comercial/mapa-comercial.tsx"]) {
            const fuente = leerFuente(archivo);
            expect(fuente, archivo).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
            expect(fuente, archivo).not.toContain("--hx-");
            expect(fuente, archivo).toMatch(/token\("--iris-/);
        }
    });
});
