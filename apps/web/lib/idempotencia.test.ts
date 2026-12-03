import { describe, expect, it } from "vitest";
import { ErrorApi } from "./api/errores";
import { conClave } from "./idempotencia";

/** Una clave falsa que anota lo que pasa (como `useClaveIdempotencia`, sin React). */
function claveFalsa() {
    let actual = "k1";
    let n = 1;
    const nueva = () => `k${++n}`;
    return {
        actual: () => actual,
        renovar: () => {
            actual = nueva();
        },
        // Como `claveTrasError`: la misma sin respuesta (estado 0), otra si la API respondió.
        trasError: (e: unknown) => {
            if (!(e instanceof ErrorApi && e.estado === 0)) actual = nueva();
        },
    };
}

const sinRed = new ErrorApi({ estado: 0, codigo: "sin_conexion", titulo: "Sin conexión" });
const conflicto = new ErrorApi({ estado: 409, codigo: "conflicto_version", titulo: "Cambió" });

describe("conClave", () => {
    it("sin respuesta, el reintento repite la clave y vuelve a lanzar el error", async () => {
        const clave = claveFalsa();
        const usadas: string[] = [];
        await expect(
            conClave(clave, async (k) => {
                usadas.push(k);
                throw sinRed;
            }),
        ).rejects.toBe(sinRed);
        await conClave(clave, async (k) => {
            usadas.push(k);
        });
        expect(usadas).toEqual(["k1", "k1"]);
        // Tras salir bien, el próximo envío es otro intento.
        expect(clave.actual()).toBe("k2");
    });

    it("con una respuesta de error, el reintento estrena clave", async () => {
        const clave = claveFalsa();
        await expect(conClave(clave, async () => Promise.reject(conflicto))).rejects.toBe(conflicto);
        expect(clave.actual()).toBe("k2");
    });
});
