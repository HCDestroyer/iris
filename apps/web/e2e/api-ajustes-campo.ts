import type { Schema } from "@iris/contratos";
import type { Page, Route } from "@playwright/test";
import { CSRF } from "./api-falsa";

/*
 * API falsa de los ajustes de la app de campo (`GET`/`POST /api/v1/campo/ajustes`, campo/libres.go),
 * tipada con packages/contratos. Se registra DESPUÉS de simularApi (con `ajustesCampo: true`, que da
 * `campo.configurar` a Ana): lo que no es de aquí sigue con route.fallback(). Como el servidor: los
 * de fábrica con versión 0, 409 si la versión cambió, 422 `sin_cambios` y lo omitido queda igual.
 */

type Ajustes = Schema<"AjustesCampo">;
type Entrada = Schema<"EntradaFijarAjustes">;
type Problema = Schema<"Problema">;

export type OpcionesAjustesCampo = {
    /** Ajustes ya guardados (sin ellos, los de fábrica). */
    guardados?: Partial<Omit<Ajustes, "porDefecto" | "empresaId">>;
    /** El primer `GET` falla con 500. */
    fallaLeer?: boolean;
    /** El primer `POST` responde 409. */
    conflicto?: boolean;
};

export type ApiAjustesCampo = { guardados: { cuerpo: Entrada; idempotencia: string | undefined; empresa: string | undefined }[] };

const json = (route: Route, cuerpo: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(cuerpo) });
const problema = (route: Route, p: Problema) => route.fulfill({ status: p.status, headers: { "Content-Type": "application/problem+json" }, body: JSON.stringify(p) });
const P = (codigo: string, status: number, title: string): Problema => ({ type: `urn:iris:problema:${codigo}`, title, status });

export async function simularAjustesCampo(page: Page, opciones: OpcionesAjustesCampo = {}): Promise<ApiAjustesCampo> {
    const estado: ApiAjustesCampo = { guardados: [] };
    let fila: Ajustes = {
        empresaId: 10,
        tecnicosTomanLibres: false,
        activacionModo: "al_cerrar",
        cierreExigeBienvenida: false,
        cierreExigeClaves: false,
        porDefecto: !opciones.guardados,
        version: 0,
        ...(opciones.guardados ? { version: 1, ...opciones.guardados } : {}),
    };
    let fallaLeer = opciones.fallaLeer ?? false;
    let conflicto = opciones.conflicto ?? false;

    await page.route("**/api/v1/campo/ajustes", async (route) => {
        const req = route.request();
        const cabeceras = await req.allHeaders();
        if (req.method() === "GET") {
            if (fallaLeer) {
                fallaLeer = false;
                return problema(route, P("error_interno", 500, "Error del servidor"));
            }
            return json(route, fila);
        }
        if (req.method() !== "POST" || cabeceras["x-csrf-token"] !== CSRF) return route.fallback();
        const entrada = req.postDataJSON() as Entrada;
        estado.guardados.push({ cuerpo: entrada, idempotencia: cabeceras["idempotency-key"], empresa: cabeceras["x-iris-empresa"] });
        if (conflicto || entrada.version !== fila.version) {
            conflicto = false;
            return problema(route, P("conflicto_version", 409, "Conflicto de versión"));
        }
        const nueva: Ajustes = {
            ...fila,
            tecnicosTomanLibres: entrada.tecnicosTomanLibres,
            activacionModo: entrada.activacionModo ?? fila.activacionModo,
            cierreExigeBienvenida: entrada.cierreExigeBienvenida ?? fila.cierreExigeBienvenida,
            cierreExigeClaves: entrada.cierreExigeClaves ?? fila.cierreExigeClaves,
        };
        const igual = (["tecnicosTomanLibres", "activacionModo", "cierreExigeBienvenida", "cierreExigeClaves"] as const).every((k) => nueva[k] === fila[k]);
        if (igual && !fila.porDefecto) return problema(route, P("sin_cambios", 422, "Los ajustes ya están así"));
        fila = { ...nueva, porDefecto: false, version: fila.version + 1 };
        return json(route, fila);
    });
    return estado;
}
