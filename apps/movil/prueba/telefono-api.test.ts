// La API del teléfono de la empresa con el cliente de la app: `abrir` con `dispositivo: app` y su
// `Idempotency-Key`, el número que nunca viaja (solo la orden y la clave del número), y los errores
// con la forma que reconoce el motor (`esErrorDeApi`, `clasificarErrorAbrir`).
import { esErrorDeApi, clasificarErrorAbrir } from "@iris/telefono";
import { crearClienteMovil } from "../src/api/cliente";
import { crearTelefonoApi } from "../src/campo/telefono-api";

type Peticion = { url: string; metodo: string; cabeceras: Headers; cuerpo: unknown };

function conRespuesta(status: number, cuerpo: unknown, cabeceras: Record<string, string> = {}) {
    const peticiones: Peticion[] = [];
    const fetch = (async (entrada: Request) => {
        const texto = await entrada.text();
        peticiones.push({ url: entrada.url, metodo: entrada.method, cabeceras: entrada.headers, cuerpo: texto ? JSON.parse(texto) : null });
        const tipo = status >= 400 ? "application/problem+json" : "application/json";
        return new Response(JSON.stringify(cuerpo), { status, headers: { "Content-Type": tipo, ...cabeceras } });
    }) as unknown as typeof globalThis.fetch;
    const cliente = crearClienteMovil({ baseUrl: "http://iris.prueba", fetch, leerCsrf: () => "csrf-1", empresa: 3 });
    return { api: crearTelefonoApi(cliente, () => "clave-abrir-1"), peticiones };
}

describe("API del teléfono de la empresa", () => {
    it("abrir: dispositivo app, Idempotency-Key, CSRF y la empresa de la cola", async () => {
        const { api, peticiones } = conRespuesta(201, { ws: "/api/v1/mensajeria/telefono/sip", ticket: "t", protocolos: ["sip", "iris-ticket.t"] });
        await api.abrir();
        const p = peticiones[0];
        expect(p?.url).toBe("http://iris.prueba/api/v1/mensajeria/telefono/abrir");
        expect(p?.metodo).toBe("POST");
        expect(p?.cuerpo).toEqual({ dispositivo: "app" });
        expect(p?.cabeceras.get("Idempotency-Key")).toBe("clave-abrir-1");
        expect(p?.cabeceras.get("X-CSRF-Token")).toBe("csrf-1");
        expect(p?.cabeceras.get("X-Iris-Empresa")).toBe("3");
    });

    it("llamar: solo la orden y la clave del número (el número lo pone el servidor)", async () => {
        const { api, peticiones } = conRespuesta(201, { destino: "sip:iris-x@pbx", vence: "2099-01-01T00:00:00Z" });
        await api.llamar({ ordenId: 7, telefono: "movil" }, "clave-7");
        expect(peticiones[0]?.cuerpo).toEqual({ ordenId: 7, telefono: "movil" });
        expect(peticiones[0]?.cabeceras.get("Idempotency-Key")).toBe("clave-7");
    });

    it("los errores salen con la forma del motor: 422 sin_extension → no disponible; 429 con Retry-After → espera", async () => {
        const sin = conRespuesta(422, { type: "urn:iris:problema:sin_extension", title: "Sin extensión", status: 422 });
        const e1 = await sin.api.abrir().catch((e: unknown) => e);
        expect(esErrorDeApi(e1)).toBe(true);
        expect(clasificarErrorAbrir(e1, 0)).toEqual({ tipo: "no_disponible", motivo: "sin_extension" });

        const tope = conRespuesta(429, { type: "urn:iris:problema:demasiados_intentos", title: "Espera", status: 429 }, { "Retry-After": "40" });
        const e2 = await tope.api.abrir().catch((e: unknown) => e);
        expect(clasificarErrorAbrir(e2, 1_000)).toEqual({ tipo: "error", error: { tipo: "espera", hasta: 41_000 } });

        const limite = conRespuesta(422, { type: "urn:iris:problema:limite_llamadas", title: "Límite", status: 422 });
        await expect(limite.api.llamar({ ordenId: 1 }, "k")).rejects.toMatchObject({ estado: 422, codigo: "limite_llamadas" });
    });

    it("las llamadas de la orden: la lista de `data`", async () => {
        const { api, peticiones } = conRespuesta(200, { data: [{ id: "a" }], nextCursor: null });
        expect(await api.llamadasDeOrden(9)).toEqual([{ id: "a" }]);
        expect(peticiones[0]?.url).toBe("http://iris.prueba/api/v1/mensajeria/centralitas/llamadas?ordenId=9");
    });
});
