// Lo falso del teléfono de la empresa para las pruebas de la app (`telefono.test.tsx` y
// `entrantes.test.tsx`): el agente SIP (sin WebRTC ni WebSocket), la API del teléfono y lo nativo
// (micrófono, audio, servicio de la llamada y la llamada entrante del sistema).
import type { Llamada } from "@iris/sync/campo";
import type { ConfigUa, ErrorDeApi, EventoSip, GuardiaTelefono, MarcacionTelefono, SesionSip, SesionTelefono, TelefonoMio, UaSip } from "@iris/telefono";
import type { TimbreNativo } from "../modules/llamada-activa";
import type { TelefonoApi } from "../src/campo/telefono-api";
import { ErrorMicrofonoNativo, type EntrantesNativo, type NativoTelefono, type PermisoMicrofono } from "../src/campo/telefono-nativo";

export const TICKET = "tk-secreto-del-websocket-123";

export class Emisor {
    private oyentes = new Map<string, ((e: EventoSip) => void)[]>();
    on(ev: string, f: (e: EventoSip) => void) {
        this.oyentes.set(ev, [...(this.oyentes.get(ev) ?? []), f]);
    }
    emitir(ev: string, e: EventoSip = {}) {
        for (const f of this.oyentes.get(ev) ?? []) f(e);
    }
}

export class SesionFalsa extends Emisor implements SesionSip {
    readonly direction = "outgoing" as const;
    readonly remote_identity = { uri: { user: "iris-llamada" } };
    connection: RTCPeerConnection | null = null;
    terminada = false;
    tonos: string[] = [];
    silencios: boolean[] = [];
    answer() {}
    terminate() {
        if (this.terminada) return;
        this.terminada = true;
        this.emitir("ended", { cause: "Terminated", originator: "local" });
    }
    mute() {
        this.silencios.push(true);
        this.emitir("muted");
    }
    unmute() {
        this.silencios.push(false);
        this.emitir("unmuted");
    }
    hold() {
        return true;
    }
    unhold() {
        return true;
    }
    sendDTMF(t: string, o?: { transportType?: string }) {
        this.tonos.push(`${t}:${o?.transportType ?? ""}`);
    }
    refer() {}
    isEnded() {
        return this.terminada;
    }
}

/** Una entrante que llega por el WebSocket (la que la app heredó de su guardia). */
export class SesionEntranteFalsa extends SesionFalsa {
    override readonly direction = "incoming" as unknown as "outgoing";
    override readonly remote_identity = { uri: { user: "55551234" }, display_name: "Familia Morales" };
    contestada: { pcConfig?: RTCConfiguration } | null = null;
    override answer(o?: { pcConfig?: RTCConfiguration }) {
        this.contestada = o ?? {};
    }
}

export class UaFalso extends Emisor implements UaSip {
    llamadas: { destino: string; sesion: SesionFalsa; ice: RTCConfiguration }[] = [];
    detenido = false;
    constructor(
        readonly config: ConfigUa,
        private readonly conectar: boolean,
    ) {
        super();
    }
    start() {
        if (this.conectar) queueMicrotask(() => this.emitir("connected"));
    }
    stop() {
        this.detenido = true;
    }
    call(destino: string, o: { pcConfig: RTCConfiguration }) {
        const s = new SesionFalsa();
        this.llamadas.push({ destino, sesion: s, ice: o.pcConfig });
        return s;
    }
    /** La Issabel (por el puente) manda la entrante al WebSocket recién abierto. */
    entrante(s: SesionEntranteFalsa) {
        this.emitir("newRTCSession", { originator: "remote", session: s, request: { getHeader: () => undefined } });
    }
}

export const sesionTel = (): SesionTelefono => ({
    ws: "/api/v1/mensajeria/telefono/sip",
    ticket: TICKET,
    protocolos: ["sip", `iris-ticket.${TICKET}`],
    ticketVence: "2099-01-01T00:00:00Z",
    sip: { uri: "sip:204@pbx.oficina", usuario: "204", dominio: "pbx.oficina", nombre: "Ana López" },
    ice: [
        { urls: ["turn:10.0.0.9:3478?transport=udp"], username: "u", credential: "c" },
        { urls: ["turns:iris.kns.gt:5349?transport=tcp"], username: "u", credential: "c" },
    ],
    politicaIce: "relay",
    iceVence: "2099-01-01T00:00:00Z",
});

export const mioListo = (cambio: Partial<TelefonoMio> = {}): TelefonoMio => ({
    disponible: true,
    motivo: null,
    extension: "204",
    dispositivos: ["panel", "app"],
    puede: { llamar: true, transferir: false, recibir: true },
    limite: { porDia: 60, usadasHoy: 0 },
    guardia: { activa: false, estado: null, motivo: null, venceEn: null },
    ...cambio,
});

export const errorApi = (estado: number, codigo: string): ErrorDeApi => ({ estado, codigo, titulo: codigo });

export class ApiFalsa implements TelefonoApi {
    mio: TelefonoMio = mioListo();
    abiertas = 0;
    /** El timbre de cada `abrir` (null: para marcar). */
    timbres: (string | null)[] = [];
    guardias: boolean[] = [];
    estadoGuardia: GuardiaTelefono["estado"] = "registrada";
    rechazos: { id: string; clave: string }[] = [];
    llamadas: { cuerpo: unknown; clave: string }[] = [];
    fallarLlamar: unknown = null;
    fallarAbrir: unknown = null;
    deOrden: Llamada[] = [];
    async leer() {
        return this.mio;
    }
    async guardia(activa: boolean): Promise<GuardiaTelefono> {
        this.guardias.push(activa);
        // Como el servidor: `GET /telefono` la devuelve después.
        const g: GuardiaTelefono = activa ? { activa, estado: this.estadoGuardia, motivo: null, venceEn: "2099-01-01T00:00:00Z" } : { activa, estado: null, motivo: null, venceEn: null };
        this.mio = { ...this.mio, guardia: g };
        return g;
    }
    async rechazarTimbre(id: string, clave: string) {
        this.rechazos.push({ id, clave });
    }
    async abrir(timbreId?: string) {
        this.abiertas += 1;
        this.timbres.push(timbreId ?? null);
        if (this.fallarAbrir) throw this.fallarAbrir;
        return sesionTel();
    }
    async llamar(cuerpo: unknown, clave: string): Promise<MarcacionTelefono> {
        this.llamadas.push({ cuerpo, clave });
        if (this.fallarLlamar) throw this.fallarLlamar;
        return { destino: "sip:iris-0193aaaa-0000-7000-8000-000000000001@pbx.oficina", vence: "2099-01-01T00:00:00Z", llamada: { id: "0193aaaa-0000-7000-8000-000000000001" } } as unknown as MarcacionTelefono;
    }
    async llamadasDeOrden() {
        return this.deOrden;
    }
}

export const pista = () => ({ enabled: true, stop: jest.fn() });

/** La llamada entrante del sistema (módulo `llamada-activa`) falsa. */
export class EntrantesFalsos implements EntrantesNativo {
    actual: TimbreNativo | null = null;
    private oyente: ((t: TimbreNativo) => void) | null = null;
    quitados: string[] = [];
    silenciados: string[] = [];
    bloqueo: boolean[] = [];
    pantallaCompleta = true;
    ajustesPantallaCompleta = 0;
    pendiente = () => this.actual;
    escuchar = (fn: (t: TimbreNativo) => void) => {
        this.oyente = fn;
        return () => {
            this.oyente = null;
        };
    };
    quitar = (id: string) => {
        this.quitados.push(id);
        if (this.actual?.id === id) this.actual = null;
    };
    silenciar = (id: string) => {
        this.silenciados.push(id);
    };
    sobreBloqueo = (si: boolean) => {
        if (this.bloqueo.at(-1) !== si) this.bloqueo.push(si);
    };
    puedePantallaCompleta = () => this.pantallaCompleta;
    abrirAjustesPantallaCompleta = () => {
        this.ajustesPantallaCompleta += 1;
    };
    /** El técnico tocó la notificación (o «Contestar», o «Rechazar» de la notificación). */
    toca(t: TimbreNativo) {
        this.actual = t.accion === "rechazado" ? null : t;
        this.oyente?.(t);
    }
}

export class NativoFalso implements NativoTelefono {
    entrantes = new EntrantesFalsos();
    permiso: PermisoMicrofono = "granted";
    negarMicrofono = false;
    conectar = true;
    fallarCarga = false;
    uas: UaFalso[] = [];
    microfonos = 0;
    audioIniciado = 0;
    audioTerminado = 0;
    altavoces: boolean[] = [];
    servicio: string[] = [];
    ajustes = 0;
    async cargarUa() {
        if (this.fallarCarga) throw new Error("sin WebRTC");
        return (c: ConfigUa) => {
            const ua = new UaFalso(c, this.conectar);
            this.uas.push(ua);
            return ua;
        };
    }
    async permisoMicrofono() {
        return this.permiso;
    }
    async pedirMicrofono() {
        this.microfonos += 1;
        if (this.negarMicrofono) throw new ErrorMicrofonoNativo("denegado");
        this.permiso = "granted";
        const p = pista();
        return { getTracks: () => [p], getAudioTracks: () => [p] } as unknown as MediaStream;
    }
    reproducir() {
        return () => undefined;
    }
    audio = {
        iniciar: () => {
            this.audioIniciado += 1;
        },
        altavoz: (si: boolean) => {
            this.altavoces.push(si);
        },
        terminar: () => {
            this.audioTerminado += 1;
        },
    };
    llamadaActiva = {
        iniciar: (titulo: string) => {
            this.servicio.push(`iniciar:${titulo}`);
        },
        detener: () => {
            this.servicio.push("detener");
        },
    };
    abrirAjustes() {
        this.ajustes += 1;
    }
    azar() {
        return "a1b2c3d4e5";
    }
}

