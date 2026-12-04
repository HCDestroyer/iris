// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { ErrorApi } from "./api/errores";
import { conClave, useClaveIdempotencia, type ClaveIdempotencia } from "./idempotencia";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Monta el hook en un componente de prueba y devuelve lo que entrega. */
function montar(): ClaveIdempotencia {
    let clave: ClaveIdempotencia | null = null;
    function Prueba() {
        clave = useClaveIdempotencia();
        return null;
    }
    const raiz = createRoot(document.createElement("div"));
    act(() => raiz.render(createElement(Prueba)));
    if (!clave) throw new Error("el hook no se montó");
    return clave;
}

const error = (estado: number, codigo = "x") => new ErrorApi({ estado, codigo, titulo: "x" });

describe("useClaveIdempotencia().trasError: la regla del kit (nueva solo tras un 4xx definitivo)", () => {
    it.each([
        ["400", error(400)],
        ["409", error(409, "conflicto_version")],
        ["422", error(422, "validacion")],
    ])("%s: el reintento lleva clave nueva", (_, e) => {
        const clave = montar();
        const antes = clave.actual();
        clave.trasError(e);
        expect(clave.actual()).not.toBe(antes);
    });

    it.each([
        ["408", error(408)],
        ["429", error(429, "demasiadas_peticiones")],
        ["500", error(500, "error_interno")],
        ["503", error(503, "argos_no_disponible")],
        ["sin red (estado 0)", error(0, "sin_conexion")],
        ["sin red (TypeError de fetch)", new TypeError("Failed to fetch")],
        ["409 idempotencia_en_proceso", error(409, "idempotencia_en_proceso")],
        ["409 idempotencia_no_repetible", error(409, "idempotencia_no_repetible")],
    ])("%s: el reintento lleva la misma clave", (_, e) => {
        const clave = montar();
        const antes = clave.actual();
        clave.trasError(e);
        expect(clave.actual()).toBe(antes);
    });

    it("tras un envío bien terminado, `renovar` da otra clave", () => {
        const clave = montar();
        const antes = clave.actual();
        clave.renovar();
        expect(clave.actual()).not.toBe(antes);
    });
});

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
        // Como `claveTrasError`: otra solo tras un 4xx definitivo; la misma sin respuesta.
        trasError: (e: unknown) => {
            if (e instanceof ErrorApi && e.estado >= 400 && e.estado < 500 && e.estado !== 408 && e.estado !== 429) actual = nueva();
        },
    };
}

const sinRedConClave = new ErrorApi({ estado: 0, codigo: "sin_conexion", titulo: "Sin conexión" });
const conflictoConClave = new ErrorApi({ estado: 409, codigo: "conflicto_version", titulo: "Cambió" });

describe("conClave", () => {
    it("sin respuesta, el reintento repite la clave y vuelve a lanzar el error", async () => {
        const clave = claveFalsa();
        const usadas: string[] = [];
        await expect(
            conClave(clave, async (k) => {
                usadas.push(k);
                throw sinRedConClave;
            }),
        ).rejects.toBe(sinRedConClave);
        await conClave(clave, async (k) => {
            usadas.push(k);
        });
        expect(usadas).toEqual(["k1", "k1"]);
        // Tras salir bien, el próximo envío es otro intento.
        expect(clave.actual()).toBe("k2");
    });

    it("con un 4xx definitivo, el reintento estrena clave", async () => {
        const clave = claveFalsa();
        await expect(conClave(clave, async () => Promise.reject(conflictoConClave))).rejects.toBe(conflictoConClave);
        expect(clave.actual()).toBe("k2");
    });
});
