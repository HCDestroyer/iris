// Llamadas entrantes en la app (contratos/voz.md §3.12, E4c fase 4; push.md, tipo `llamada`). Sin
// dibujo ni módulos nativos: lo usan la tarea del push, el teléfono (`telefono.tsx`), «Yo» y las pruebas.
//  - El teléfono no tiene el WebSocket abierto todo el día: Iris tiene la extensión registrada por el
//    técnico («guardia») mientras no tiene el teléfono abierto en el panel o en /campo.
//  - Cuando entra una llamada, llega un push de alta prioridad (`llamada`, `estado: sonando`) con quién
//    llama y la clave para «Rechazar» sin abrir la app; la app muestra la llamada del sistema a pantalla
//    completa. Al contestar, pide el ticket con el timbre y hereda la llamada.
//  - El push `estado: terminado` apaga el timbre (colgaron, la contestó otra persona, venció).
import type { GuardiaTelefono, MotorTelefono, TelefonoMio } from "@iris/telefono";
import type { TonoEstado } from "@iris/sync/campo";
import type { AlmacenClaves } from "../entorno";

/** Una llamada que suena en la app. */
export interface TimbreApp {
    id: string;
    /** Quién llama: el nombre que da la centralita o el número. */
    titulo: string;
    numero: string;
    /** La clave del push: solo sirve para rechazar esta llamada mientras suena. */
    clave: string;
    /** Hasta cuándo suena (milisegundos desde 1970). */
    venceEn: number;
}

export type PushLlamada =
    | { estado: "sonando"; usuarioId: number; timbre: TimbreApp }
    | { estado: "terminado"; usuarioId: number; id: string; motivo: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CLAVE = /^[A-Za-z0-9_-]{20,100}$/;
const MAX_TEXTO = 80;

function texto(v: unknown): string {
    if (typeof v !== "string") return "";
    // eslint-disable-next-line no-control-regex
    const limpio = v.replace(/[\u0000-\u001f\u007f]/g, "").trim();
    return limpio.length > MAX_TEXTO ? `${limpio.slice(0, MAX_TEXTO - 1)}…` : limpio;
}

/** `+502 5555 1234` para un número de Guatemala; si no, como vino. */
export function numeroLegible(n: string): string {
    const d = n.replace(/\D/g, "");
    const ocho = d.length === 11 && d.startsWith("502") ? d.slice(3) : d.length === 8 ? d : null;
    return ocho ? `+502 ${ocho.slice(0, 4)} ${ocho.slice(4)}` : n;
}

/** El push `llamada` (solo datos, todo texto) leído y validado; `null` si no es uno o no sirve. */
export function leerPushLlamada(data: Record<string, unknown>): PushLlamada | null {
    if (data.tipo !== "llamada") return null;
    const usuarioId = Number(data.usuarioId);
    if (!Number.isSafeInteger(usuarioId) || usuarioId <= 0) return null;
    let datos: Record<string, unknown>;
    try {
        datos = typeof data.datos === "string" ? (JSON.parse(data.datos) as Record<string, unknown>) : {};
    } catch {
        return null;
    }
    const id = typeof datos.timbreId === "string" && UUID.test(datos.timbreId) ? datos.timbreId : null;
    if (!id) return null;
    if (datos.estado === "terminado") {
        return { estado: "terminado", usuarioId, id, motivo: texto(datos.motivo) };
    }
    if (datos.estado !== "sonando") return null;
    const clave = typeof datos.clave === "string" && CLAVE.test(datos.clave) ? datos.clave : null;
    const venceEn = typeof datos.venceEn === "string" ? Date.parse(datos.venceEn) : NaN;
    if (!clave || !Number.isFinite(venceEn)) return null;
    const numero = numeroLegible(texto(datos.numero));
    const titulo = texto(datos.nombre) || numero || "Llamada de la empresa";
    return { estado: "sonando", usuarioId, timbre: { id, titulo, numero, clave, venceEn } };
}

/** `POST …/telefono/timbres/{id}/rechazar` (sin sesión, con la clave): lo usa el botón de la notificación. */
export function urlRechazo(baseUrl: string, id: string): string {
    return `${baseUrl.replace(/\/+$/, "")}/api/v1/mensajeria/telefono/timbres/${id}/rechazar`;
}

// Avisos dentro de la app (push con la app al frente → el teléfono) -------------------------------

type Oyente = (p: PushLlamada) => void;
const oyentes = new Set<Oyente>();

export function avisarPushLlamada(p: PushLlamada): void {
    for (const f of oyentes) f(p);
}

export function escucharPushLlamada(f: Oyente): () => void {
    oyentes.add(f);
    return () => void oyentes.delete(f);
}

// «Recibir llamadas en este teléfono» -------------------------------------------------------------

const claveRecibir = (usuarioId: number) => `iris-campo-recibir-llamadas-${usuarioId}`;

/** Encendido de fábrica: el técnico lo apaga en «Yo». */
export function leerRecibir(claves: AlmacenClaves | null, usuarioId: number): boolean {
    return claves?.leer(claveRecibir(usuarioId)) !== "no";
}

export function guardarRecibir(claves: AlmacenClaves | null, usuarioId: number, si: boolean): void {
    claves?.escribir(claveRecibir(usuarioId), si ? "si" : "no");
}

/** La app renueva la guardia al volver al frente, como mucho cada 10 min (vale 24 h). */
export const RENOVAR_GUARDIA_MS = 10 * 60_000;

/** Lo que el técnico ve de «Recibir llamadas» (ícono + texto + color). */
export interface EstadoRecibir {
    tono: TonoEstado;
    icono: "ok" | "navegador" | "aviso" | "apagado" | "conectando";
    texto: string;
    detalle: string;
}

const MOTIVOS: Record<string, string> = {
    credenciales: "La centralita no aceptó la contraseña de tu extensión. Avisa a tu supervisor.",
    demasiados_rechazos: "La centralita rechazó varias contraseñas seguidas: espera unos minutos.",
    centralita_no_responde: "La centralita no responde. Se reintenta sola.",
    tope_centralita: "La central tiene demasiados teléfonos esperando llamadas. Avisa a tu supervisor.",
    desafio_no_soportado: "La centralita pide una seguridad que el teléfono no maneja. Avisa a tu supervisor.",
};

export function estadoRecibir(p: {
    recibir: boolean;
    enLinea: boolean;
    pushListo: boolean;
    mio: TelefonoMio | null;
    guardia: GuardiaTelefono | null;
}): EstadoRecibir {
    if (!p.recibir) {
        return { tono: "neutral", icono: "apagado", texto: "No recibes llamadas", detalle: "Quien llame a tu extensión escucha que no estás disponible." };
    }
    if (!p.pushListo) {
        return { tono: "warning", icono: "aviso", texto: "Activa las notificaciones", detalle: "Sin notificaciones el teléfono no puede avisarte de una llamada." };
    }
    if (!p.enLinea && !p.guardia?.activa) {
        return { tono: "neutral", icono: "conectando", texto: "Sin señal", detalle: "Al volver la señal tu extensión queda disponible aquí." };
    }
    if (p.mio && !p.mio.disponible) {
        return { tono: "neutral", icono: "apagado", texto: "Sin teléfono de la empresa", detalle: "Tu extensión no está lista para el teléfono de Iris." };
    }
    const g = p.guardia;
    if (!g?.activa || g.estado === "conectando" || g.estado === null) {
        return { tono: "neutral", icono: "conectando", texto: "Conectando tu extensión…", detalle: "En unos segundos suena aquí." };
    }
    if (g.estado === "en_navegador") {
        return { tono: "info", icono: "navegador", texto: "Suena en el navegador", detalle: "Tienes el teléfono abierto en el panel: ahí suena. Al cerrarlo, vuelve a sonar aquí." };
    }
    if (g.estado === "sin_registro") {
        return {
            tono: "warning",
            icono: "aviso",
            texto: "Tu extensión no está disponible",
            detalle: (g.motivo && MOTIVOS[g.motivo]) ?? "No se pudo conectar tu extensión. Se reintenta sola.",
        };
    }
    return { tono: "success", icono: "ok", texto: "Disponible · suena aquí", detalle: "También con la app cerrada o la pantalla bloqueada." };
}

/** Espera la entrante que llega por el WebSocket recién abierto (la que heredó de la guardia). */
export function esperarEntrante(motor: MotorTelefono, ms = 10_000): Promise<string | null> {
    return new Promise((resolver) => {
        const revisar = () => {
            const l = motor.leer().llamadas.find((x) => x.direccion === "entrante" && x.fase === "sonando");
            if (l) fin(l.id);
            else if (motor.leer().conexion.fase === "error" || motor.leer().conexion.fase === "apagado") fin(null);
        };
        const fin = (id: string | null) => {
            quitar();
            globalThis.clearTimeout(t);
            resolver(id);
        };
        const quitar = motor.suscribir(revisar);
        const t = globalThis.setTimeout(() => fin(null), ms);
        revisar();
    });
}

/** Textos de la llamada entrante. */
export const TEXTOS_ENTRANTE = {
    etiqueta: "Llamada de la empresa",
    contestar: "Contestar",
    rechazar: "Rechazar",
    silenciar: "Silenciar timbre",
    silenciado: "Timbre silenciado",
    conectando: "Conectando…",
    recibida: "Llamada recibida",
    noSePudo: "No se pudo contestar: la llamada ya terminó o se cortó la conexión.",
    microfono: "Para contestar, permite el micrófono en los ajustes del teléfono.",
    perdida: (quien: string) => `Llamada perdida de ${quien}`,
    rechazada: "Rechazaste la llamada.",
    aTuExtension: (ext: string | null) => (ext ? `A tu extensión ${ext}` : "A tu extensión"),
    pantallaCompletaTitulo: "Falta un permiso",
    pantallaCompleta: "Para ver la llamada con el teléfono bloqueado, permite «Notificaciones a pantalla completa».",
} as const;
