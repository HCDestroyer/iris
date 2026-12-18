// El teléfono de la empresa en la API (contratos/voz.md §3.12, E4c) con el cliente de la app y la
// empresa fija de la cola, igual que `lib/telefono/api.ts` de la app del navegador. Los errores salen
// con la forma que el motor del teléfono reconoce (`ErrorDeApi` de `@iris/telefono`): estado HTTP,
// código del problema y `Retry-After`. Sin señal, el error de red sale como vino (se reintenta).
import type { ClienteIris } from "@iris/contratos";
import { codigoProblema, type Problema } from "@iris/sync";
import type { Llamada } from "@iris/sync/campo";
import type { EntradaLlamarTelefono, ErrorDeApi, GuardiaTelefono, MarcacionTelefono, SesionTelefono, TelefonoMio } from "@iris/telefono";

const BASE = "/api/v1/mensajeria";

export interface TelefonoApi {
    /** `GET /telefono`: si el teléfono de la empresa está disponible para mí y por qué no. */
    leer(): Promise<TelefonoMio>;
    /**
     * `POST /telefono/abrir` con `dispositivo: app` (la app no se registra: lo hace su guardia en el
     * servidor): el ticket de un uso para el WebSocket y el TURN. Nunca trae la contraseña SIP. Con
     * `timbreId`, el ticket hereda la llamada que suena (410 `timbre_terminado` si ya no suena).
     */
    abrir(timbreId?: string): Promise<SesionTelefono>;
    /** `POST /telefono/guardia`: recibir llamadas en la app (encender o renovar, o apagar). */
    guardia(activa: boolean): Promise<GuardiaTelefono>;
    /** `POST /telefono/timbres/{id}/rechazar` con la clave del push (la Issabel recibe «ocupado»). */
    rechazarTimbre(id: string, clave: string): Promise<void>;
    /** `POST /telefono/llamar`: el destino que marca el teléfono (el número lo pone el servidor). */
    llamar(cuerpo: EntradaLlamarTelefono, clave: string): Promise<MarcacionTelefono>;
    /** `GET /centralitas/llamadas?ordenId=`: las llamadas de la orden (por la empresa y directas). */
    llamadasDeOrden(ordenId: number): Promise<Llamada[]>;
}

type Resultado<D> = { data?: D; error?: unknown; response: Response };

/** El cuerpo de una respuesta correcta; si no, un `ErrorDeApi`. */
export async function datosDe<D>(llamada: Promise<Resultado<D>>): Promise<D> {
    const r = await llamada;
    if (!r.response.ok) {
        const problema = typeof r.error === "object" && r.error !== null ? (r.error as Problema) : null;
        const espera = Number(r.response.headers.get("Retry-After"));
        const error: ErrorDeApi = {
            estado: r.response.status,
            codigo: codigoProblema(problema) ?? "",
            titulo: problema?.title ?? `HTTP ${r.response.status}`,
            reintentarEn: Number.isFinite(espera) && espera > 0 ? espera : undefined,
        };
        throw error;
    }
    return r.data as D;
}

/** `generarClave`: la `Idempotency-Key` de cada `abrir` (Hermes no trae `crypto.randomUUID`: la da `expo-crypto`). */
export function crearTelefonoApi(cliente: ClienteIris, generarClave: () => string): TelefonoApi {
    return {
        leer: () => datosDe(cliente.GET(`${BASE}/telefono`, {})),
        abrir: (timbreId) =>
            datosDe(cliente.POST(`${BASE}/telefono/abrir`, { params: { header: { "Idempotency-Key": generarClave() } }, body: timbreId ? { dispositivo: "app", timbreId } : { dispositivo: "app" } })),
        guardia: (activa) => datosDe(cliente.POST(`${BASE}/telefono/guardia`, { params: { header: { "Idempotency-Key": generarClave() } }, body: { activa } })),
        rechazarTimbre: async (id, clave) => {
            await datosDe(cliente.POST(`${BASE}/telefono/timbres/{id}/rechazar`, { params: { path: { id } }, body: { clave } }));
        },
        llamar: (cuerpo, clave) => datosDe(cliente.POST(`${BASE}/telefono/llamar`, { params: { header: { "Idempotency-Key": clave } }, body: cuerpo })),
        llamadasDeOrden: async (ordenId) => (await datosDe(cliente.GET(`${BASE}/centralitas/llamadas`, { params: { query: { ordenId } } }))).data ?? [],
    };
}
