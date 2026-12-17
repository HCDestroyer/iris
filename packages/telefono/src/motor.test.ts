import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clasificarCierre, clasificarErrorAbrir, MotorTelefono, paquetesAudioRecibidos, tipoCandidato, VIGIA_AUDIO_MS, VIGIA_AUDIO_VECES, type ConfigUa, type EventoSip, type SesionSip, type UaSip } from "./motor";
import { CIERRE_ABRIR, ErrorUrlWebSocket, urlWebSocket } from "./socket";
import type { SesionTelefono } from "./tipos";

/** Un error de la API con la forma del `ErrorApi` del panel (el motor lo distingue por su forma). */
class ErrorApiPrueba extends Error {
    readonly estado: number;
    readonly codigo: string;
    readonly titulo: string;
    readonly detalle: string | undefined;
    readonly reintentarEn: number | undefined;
    constructor(d: { estado: number; codigo: string; titulo: string; detalle?: string; reintentarEn?: number | undefined }) {
        super(d.titulo);
        this.estado = d.estado;
        this.codigo = d.codigo;
        this.titulo = d.titulo;
        this.detalle = d.detalle;
        this.reintentarEn = d.reintentarEn;
    }
}

/** Como el `ErrorMicrofono` del panel. */
class ErrorMicrofono extends Error {
    constructor(readonly estado: "denegado" | "sin_microfono" | "no_disponible") {
        super(estado);
    }
}

/*
 * El motor del teléfono con un agente SIP y un WebSocket falsos: ticket por conexión, contacto con
 * el usuario SIP y `.invalid`, cierres del servidor (4001, 4003, 4502), entrante y saliente con
 * TURN relay, espera, silencio, DTMF de a un dígito y transferencia.
 */

const sesionTel = (n = 1, iceVence = "2099-01-01T00:00:00Z"): SesionTelefono => ({
    ws: "/api/v1/mensajeria/telefono/sip",
    ticket: `t${n}`,
    protocolos: ["sip", `iris-ticket.t${n}`],
    ticketVence: "2099-01-01T00:00:00Z",
    sip: { uri: "sip:204@pbx.oficina", usuario: "204", dominio: "pbx.oficina", nombre: "Ana López" },
    ice: [{ urls: ["turn:iris.prueba:3478?transport=udp"], username: `u${n}`, credential: "c" }],
    politicaIce: "relay",
    iceVence,
});

class WsFalso {
    onopen: (() => void) | null = null;
    onclose: ((e: { code: number; reason: string }) => void) | null = null;
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror: (() => void) | null = null;
    binaryType = "";
    enviados: string[] = [];
    constructor(
        readonly url: string,
        readonly protocolos: string[],
    ) {}
    send(m: string) {
        this.enviados.push(m);
    }
    close() {}
    cerrar(code: number, reason = "") {
        this.onclose?.({ code, reason });
    }
}

class Emisor {
    private oyentes = new Map<string, ((e: EventoSip) => void)[]>();
    on(ev: string, f: (e: EventoSip) => void) {
        this.oyentes.set(ev, [...(this.oyentes.get(ev) ?? []), f]);
    }
    emitir(ev: string, e: EventoSip = {}) {
        for (const f of this.oyentes.get(ev) ?? []) f(e);
    }
}

class SesionFalsa extends Emisor implements SesionSip {
    terminada = false;
    respuestas: Parameters<SesionSip["answer"]>[0][] = [];
    tonos: string[] = [];
    refers: string[] = [];
    terminos: (Parameters<SesionSip["terminate"]>[0] | undefined)[] = [];
    espera = false;
    connection = null;
    constructor(
        readonly direction: "incoming" | "outgoing",
        readonly remote_identity: { uri: { user: string }; display_name?: string },
    ) {
        super();
    }
    answer(o: Parameters<SesionSip["answer"]>[0]) {
        this.respuestas.push(o);
    }
    terminate(o?: Parameters<SesionSip["terminate"]>[0]) {
        this.terminos.push(o);
        this.terminada = true;
        this.emitir("ended", { cause: o?.status_code === 486 ? "Rejected" : "Terminated" });
    }
    mute() {
        this.emitir("muted");
    }
    unmute() {
        this.emitir("unmuted");
    }
    hold() {
        this.espera = true;
        this.emitir("hold", { originator: "local" });
        return true;
    }
    unhold() {
        this.espera = false;
        this.emitir("unhold", { originator: "local" });
        return true;
    }
    sendDTMF(t: string) {
        this.tonos.push(t);
    }
    refer(destino: string, o?: { eventHandlers?: Record<string, (e: EventoSip) => void> }) {
        this.refers.push(destino);
        o?.eventHandlers?.requestSucceeded?.({});
    }
    isEnded() {
        return this.terminada;
    }
}

class UaFalso extends Emisor implements UaSip {
    detenido = false;
    llamadas: { destino: string; o: Parameters<UaSip["call"]>[1]; sesion: SesionFalsa }[] = [];
    constructor(readonly config: ConfigUa) {
        super();
        // Como JsSIP: «connected» al abrir el WebSocket y, si registra, «registered».
        config.socket.onconnect = () => {
            this.emitir("connected");
            if (config.registrar) this.emitir("registered");
        };
        config.socket.ondisconnect = () => undefined;
    }
    start() {
        this.config.socket.connect();
    }
    stop() {
        this.detenido = true;
        this.config.socket.disconnect();
    }
    call(destino: string, o: Parameters<UaSip["call"]>[1]) {
        const sesion = new SesionFalsa("outgoing", { uri: { user: destino } });
        this.llamadas.push({ destino, o, sesion });
        return sesion;
    }
    sonar(numero: string, llamada?: string) {
        const s = new SesionFalsa("incoming", { uri: { user: numero } });
        this.emitir("newRTCSession", { originator: "remote", session: s, request: { getHeader: (n) => (n === "X-Iris-Llamada" ? llamada : undefined) } });
        return s;
    }
}

const micro = () => {
    const pista = { kind: "audio", enabled: true, stop: vi.fn() };
    return { getTracks: () => [pista], getAudioTracks: () => [pista] } as unknown as MediaStream;
};

function armar(o: { abrir?: () => Promise<SesionTelefono>; microfono?: () => Promise<MediaStream>; registrar?: boolean; alFallarEspera?: (que: "espera" | "volver") => void; reproducir?: () => () => void } = {}) {
    const sockets: WsFalso[] = [];
    const uas: UaFalso[] = [];
    let n = 0;
    const abrir = vi.fn(o.abrir ?? (() => Promise.resolve(sesionTel(++n))));
    const timbres = { sonando: 0 };
    const revisar = vi.fn();
    const motor = new MotorTelefono({
        abrir,
        crearUa: (c) => {
            const ua = new UaFalso(c);
            uas.push(ua);
            return ua;
        },
        pedirMicrofono: o.microfono ?? (() => Promise.resolve(micro())),
        reproducir: o.reproducir ?? (() => () => undefined),
        ...(o.alFallarEspera ? { alFallarEspera: o.alFallarEspera } : {}),
        timbre: () => {
            timbres.sonando++;
            return { detener: () => void timbres.sonando-- };
        },
        revisar,
        crearWebSocket: (url, protocolos) => {
            const ws = new WsFalso(url, protocolos);
            sockets.push(ws);
            return ws as unknown as WebSocket;
        },
        origen: "https://iris.prueba",
        ...(o.registrar === undefined ? {} : { registrar: o.registrar }),
        azar: () => "k3j9x",
        ahora: () => Date.parse("2026-11-21T16:00:00Z"),
    });
    return { motor, sockets, uas, abrir, timbres, revisar };
}

const esperar = () => new Promise((r) => setTimeout(r, 0));

async function listo() {
    const a = armar();
    await a.motor.encender("204");
    await esperar();
    a.sockets[0]?.onopen?.();
    return a;
}

beforeEach(() => {
    vi.stubGlobal("MediaStream", function MediaStreamFalso() {});
});
afterEach(() => vi.unstubAllGlobals());

describe("conectar", () => {
    it("ticket como subprotocolo, contacto con el usuario SIP y .invalid, y listo al registrarse", async () => {
        const { motor, sockets, uas } = await listo();
        expect(sockets[0]?.url).toBe("wss://iris.prueba/api/v1/mensajeria/telefono/sip");
        expect(sockets[0]?.protocolos).toEqual(["sip", "iris-ticket.t1"]);
        expect(uas[0]?.config.contacto).toBe("sip:204@k3j9x.invalid;transport=ws");
        expect(uas[0]?.config.uri).toBe("sip:204@pbx.oficina");
        expect(motor.leer().conexion).toEqual({ fase: "listo" });
    });

    it("una ruta del WebSocket de otro host o sin TLS no abre nada: cierra con CIERRE_ABRIR", async () => {
        for (const ws of ["wss://otra.example/api/v1/mensajeria/telefono/sip", "ws://iris.prueba/api/v1/mensajeria/telefono/sip"]) {
            const a = armar({ abrir: () => Promise.resolve({ ...sesionTel(1), ws }) });
            const cierres: number[] = [];
            await a.motor.encender("204");
            const socket = a.uas[0]?.config.socket;
            const antes = socket?.ondisconnect;
            if (socket) socket.ondisconnect = (error, codigo, motivo) => (codigo === undefined ? undefined : cierres.push(codigo), antes?.(error, codigo, motivo));
            socket?.disconnect();
            socket?.connect();
            await esperar();
            expect(a.sockets, ws).toHaveLength(0);
            expect(cierres, ws).toContain(CIERRE_ABRIR);
            expect(a.motor.leer().conexion, ws).not.toEqual({ fase: "listo" });
        }
    });

    it("cada reconexión pide un ticket nuevo", async () => {
        const { motor, sockets, uas, abrir } = await listo();
        sockets[0]?.cerrar(4502, "centralita_no_responde");
        expect(motor.leer().conexion).toMatchObject({ fase: "error", error: { tipo: "sin_conexion" } });
        uas[0]?.config.socket.connect();
        await esperar();
        expect(abrir).toHaveBeenCalledTimes(2);
        expect(sockets[1]?.protocolos).toEqual(["sip", "iris-ticket.t2"]);
        sockets[1]?.onopen?.();
        expect(motor.leer().conexion).toEqual({ fase: "listo" });
    });

    it("4001: otra pestaña o dispositivo; 4003 credenciales: la contraseña. Los dos detienen el agente", async () => {
        const a = await listo();
        a.sockets[0]?.cerrar(4001, "reemplazada");
        expect(a.motor.leer().conexion).toEqual({ fase: "error", error: { tipo: "pestana" } });
        expect(a.uas[0]?.detenido).toBe(true);
        const b = await listo();
        b.sockets[0]?.cerrar(4003, "credenciales");
        expect(b.motor.leer().conexion).toEqual({ fase: "error", error: { tipo: "clave" } });
        expect(b.uas[0]?.detenido).toBe(true);
        // La contraseña rechazada: se vuelve a leer `GET /telefono` (el servidor ya la marcó sin probar).
        expect(b.revisar).toHaveBeenCalledOnce();
        const c = await listo();
        c.sockets[0]?.cerrar(4003, "sin_acceso");
        expect(c.uas[0]?.detenido).toBe(true);
        expect(c.revisar).toHaveBeenCalledOnce();
        // Revisión de #252, punto 3: nunca «Conectando…» para siempre; si `GET /telefono` lo sigue dando
        // por disponible, queda el aviso con «Reintentar».
        expect(c.motor.leer().conexion).toEqual({ fase: "error", error: { tipo: "cortado" } });
    });

    it("registrationFailed 403: igual que 4003 credenciales (detiene el agente y relee GET /telefono)", async () => {
        // Revisión de #252, punto 2: sin detener, JsSIP volvería a registrarse con la misma contraseña.
        const a = await listo();
        a.uas[0]?.emitir("registrationFailed", { response: { status_code: 403 } });
        expect(a.motor.leer().conexion).toEqual({ fase: "error", error: { tipo: "clave" } });
        expect(a.uas[0]?.detenido).toBe(true);
        expect(a.revisar).toHaveBeenCalledOnce();
        // El cierre 4003 que llega después no hace nada más.
        a.sockets[0]?.cerrar(4003, "credenciales");
        expect(a.revisar).toHaveBeenCalledOnce();
        // Otro rechazo (408, 503) no detiene: JsSIP reintenta solo.
        const b = await listo();
        b.uas[0]?.emitir("registrationFailed", { response: { status_code: 503 } });
        expect(b.uas[0]?.detenido).toBe(false);
        expect(b.revisar).not.toHaveBeenCalled();
    });

    it("abrir: motivos del servidor, 429 y la red", () => {
        const ahora = 1000;
        const e = (estado: number, codigo: string, reintentarEn?: number) => new ErrorApiPrueba({ estado, codigo, titulo: "x", reintentarEn });
        expect(clasificarErrorAbrir(e(422, "telefono_apagado"), ahora)).toEqual({ tipo: "no_disponible", motivo: "telefono_apagado" });
        expect(clasificarErrorAbrir(e(422, "registro_sin_probar"), ahora)).toEqual({ tipo: "error", error: { tipo: "clave" } });
        expect(clasificarErrorAbrir(e(429, "demasiados_intentos", 60), ahora)).toEqual({ tipo: "error", error: { tipo: "espera", hasta: 61_000 } });
        // Re-verificación de #252, M1: con varias contraseñas rechazadas espera lo que diga el servidor.
        expect(clasificarErrorAbrir(e(429, "demasiados_rechazos", 540), ahora)).toEqual({ tipo: "error", error: { tipo: "espera", hasta: 541_000, rechazos: true } });
        expect(clasificarErrorAbrir(new Error("red"), ahora)).toEqual({ tipo: "reintentar" });
        expect(clasificarCierre({ codigo: CIERRE_ABRIR, motivo: "abrir", error: e(429, "demasiados_intentos", 60) }, ahora).detener).toBe(true);
        expect(clasificarCierre({ codigo: CIERRE_ABRIR, motivo: "abrir", error: new Error("red") }, ahora)).toMatchObject({ detener: false, error: { tipo: "sin_conexion" } });
        expect(clasificarCierre({ codigo: 1006, motivo: "", error: null }, ahora)).toMatchObject({ detener: false });
        expect(urlWebSocket("/api/v1/mensajeria/telefono/sip", "http://127.0.0.1:3503")).toBe("ws://127.0.0.1:3503/api/v1/mensajeria/telefono/sip");
    });

    it("la URL del WebSocket y el tipo del candidato sin APIs que la app de Android no tiene", () => {
        // La app de Android pasa el origen de la API (con o sin barra final) y no tiene `URL.protocol` asignable.
        expect(urlWebSocket("/api/v1/mensajeria/telefono/sip", "https://iris.kns.gt/")).toBe("wss://iris.kns.gt/api/v1/mensajeria/telefono/sip");
        // Absoluta: solo del mismo host y, desde https, solo wss.
        expect(urlWebSocket("wss://iris.kns.gt/sip", "https://iris.kns.gt")).toBe("wss://iris.kns.gt/sip");
        expect(urlWebSocket("https://IRIS.kns.gt/sip", "https://iris.kns.gt/")).toBe("wss://IRIS.kns.gt/sip");
        expect(urlWebSocket("ws://127.0.0.1:3503/sip", "http://127.0.0.1:3503")).toBe("ws://127.0.0.1:3503/sip");
        expect(() => urlWebSocket("wss://otra.example/sip", "https://iris.kns.gt")).toThrow(ErrorUrlWebSocket);
        expect(() => urlWebSocket("wss://iris.kns.gt.otra.example/sip", "https://iris.kns.gt")).toThrow(ErrorUrlWebSocket);
        expect(() => urlWebSocket("wss://iris.kns.gt:8443/sip", "https://iris.kns.gt")).toThrow(ErrorUrlWebSocket);
        expect(() => urlWebSocket("ws://iris.kns.gt/sip", "https://iris.kns.gt")).toThrow(ErrorUrlWebSocket);
        expect(() => urlWebSocket("http://iris.kns.gt/sip", "https://iris.kns.gt")).toThrow(ErrorUrlWebSocket);
        // El navegador da `type`; react-native-webrtc solo la línea del candidato.
        expect(tipoCandidato({ type: "relay" })).toBe("relay");
        expect(tipoCandidato({ candidate: "candidate:1 1 udp 41885439 10.0.0.9 50123 typ relay raddr 0.0.0.0 rport 0" })).toBe("relay");
        expect(tipoCandidato({ candidate: "candidate:2 1 udp 2122260223 192.168.1.4 50000 typ host" })).toBe("host");
        expect(tipoCandidato(null)).toBeNull();
    });
});

describe("llamadas", () => {
    it("sin audio entrante: se marca tras varias miradas sin paquetes nuevos y se quita al volver", async () => {
        const { motor, uas } = await listo();
        const s = uas[0]?.sonar("+50255123480");
        const id = motor.leer().llamadas[0]?.id ?? "";
        expect(await motor.contestar(id)).toBe(true);
        let paquetes = 10;
        Object.assign(s ?? {}, { connection: { close: vi.fn(), getStats: () => Promise.resolve(new Map([["a", { type: "inbound-rtp", kind: "audio", packetsReceived: paquetes }]])) } });
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        try {
            s?.emitir("accepted");
            const mirar = async () => {
                vi.advanceTimersByTime(VIGIA_AUDIO_MS);
                await esperar();
            };
            await mirar();
            for (let i = 0; i < VIGIA_AUDIO_VECES - 1; i++) await mirar();
            expect(motor.leer().llamadas[0]?.sinAudio).toBeFalsy();
            await mirar();
            expect(motor.leer().llamadas[0]?.sinAudio).toBe(true);
            paquetes = 60;
            await mirar();
            expect(motor.leer().llamadas[0]?.sinAudio).toBe(false);
            // En espera no se avisa (el audio se calla a propósito).
            motor.espera(id, true);
            for (let i = 0; i < VIGIA_AUDIO_VECES + 1; i++) await mirar();
            expect(motor.leer().llamadas[0]?.sinAudio).toBeFalsy();
        } finally {
            vi.useRealTimers();
        }
    });

    it("los paquetes de audio recibidos salen del inbound-rtp de audio; sin estadísticas, null", async () => {
        const pc = { getStats: () => Promise.resolve(new Map<string, object>([["a", { type: "inbound-rtp", kind: "audio", packetsReceived: 7 }], ["v", { type: "inbound-rtp", kind: "video", packetsReceived: 99 }]])) };
        expect(await paquetesAudioRecibidos(pc as unknown as RTCPeerConnection)).toBe(7);
        expect(await paquetesAudioRecibidos(null)).toBeNull();
        expect(await paquetesAudioRecibidos({ getStats: () => Promise.reject(new Error("cerrada")) } as unknown as RTCPeerConnection)).toBeNull();
    });

    it("entrante: suena con su llamada de Iris, se contesta con el micrófono y el TURN relay", async () => {
        const { motor, uas, timbres } = await listo();
        const s = uas[0]?.sonar("+50255123480", "0199aaaa-0000-7000-8000-000000000001");
        expect(motor.leer().llamadas).toMatchObject([{ direccion: "entrante", fase: "sonando", numero: "+50255123480", llamadaId: "0199aaaa-0000-7000-8000-000000000001" }]);
        expect(timbres.sonando).toBe(1);
        const id = motor.leer().llamadas[0]?.id ?? "";
        expect(await motor.contestar(id)).toBe(true);
        expect(s?.respuestas[0]?.pcConfig).toMatchObject({ iceTransportPolicy: "relay", iceServers: [{ urls: ["turn:iris.prueba:3478?transport=udp"], username: "u1" }] });
        s?.emitir("accepted");
        expect(motor.leer().llamadas[0]).toMatchObject({ fase: "en_curso", desde: Date.parse("2026-11-21T16:00:00Z") });
        expect(timbres.sonando).toBe(0);
        motor.silenciar(id, true);
        motor.espera(id, true);
        expect(motor.leer().llamadas[0]).toMatchObject({ silenciada: true, enEspera: true });
        motor.tono(id, "4");
        motor.tono(id, "##");
        expect(s?.tonos).toEqual(["4"]);
        motor.colgar(id);
        expect(motor.leer().llamadas).toEqual([]);
    });

    it("una X-Iris-Llamada que no es un uuid no se usa", async () => {
        const { motor, uas } = await listo();
        uas[0]?.sonar("205", "<script>");
        expect(motor.leer().llamadas[0]?.llamadaId).toBeNull();
    });

    it("rechazar: 486 (la centralita la pasa a otra persona)", async () => {
        const { motor, uas } = await listo();
        const s = uas[0]?.sonar("205");
        motor.rechazar(motor.leer().llamadas[0]?.id ?? "");
        expect(s?.terminos[0]).toEqual({ status_code: 486, reason_phrase: "Busy Here" });
        expect(motor.leer().llamadas).toEqual([]);
    });

    it("sin micrófono no contesta y lo dice", async () => {
        const a = armar({ microfono: () => Promise.reject(new ErrorMicrofono("denegado")) });
        await a.motor.encender("204");
        await esperar();
        a.sockets[0]?.onopen?.();
        const s = a.uas[0]?.sonar("205");
        expect(await a.motor.contestar(a.motor.leer().llamadas[0]?.id ?? "")).toBe(false);
        expect(s?.respuestas).toEqual([]);
        expect(a.motor.leer().conexion).toEqual({ fase: "error", error: { tipo: "microfono", estado: "denegado" } });
    });

    it("contestar una segunda deja la primera en espera", async () => {
        const { motor, uas } = await listo();
        const s1 = uas[0]?.sonar("205");
        await motor.contestar(motor.leer().llamadas[0]?.id ?? "");
        s1?.emitir("accepted");
        uas[0]?.sonar("206");
        await motor.contestar(motor.leer().llamadas[1]?.id ?? "");
        expect(s1?.espera).toBe(true);
    });

    it("detenerUa cuelga, cierra la conexión RTC y suelta el micrófono aunque el WebSocket ya esté caído", async () => {
        // Revisión de #258, M1: al cerrar sesión en la app de campo no queda nada abierto.
        const pista = { stop: vi.fn() };
        const mic = { getTracks: () => [pista] } as unknown as MediaStream;
        const a = armar({ microfono: () => Promise.resolve(mic) });
        await a.motor.encender("204");
        await esperar();
        a.sockets[0]?.onopen?.();
        const id = await a.motor.llamar("sip:iris-0199aaaa-0000-7000-8000-000000000009@pbx.oficina", { numero: "+50255123480", nombre: "María", llamadaId: null, interna: false });
        expect(id).not.toBeNull();
        const sesion = a.uas[0]?.llamadas[0]?.sesion;
        if (!sesion) throw new Error("sin sesión");
        sesion.emitir("accepted");
        // El WebSocket se cae y JsSIP ya no puede mandar el BYE.
        a.sockets[0]?.cerrar(1006);
        sesion.terminate = () => {
            throw new Error("Invalid status");
        };
        const cerrar = vi.fn();
        Object.assign(sesion, { connection: { close: cerrar } });
        a.motor.detenerUa();
        expect(cerrar).toHaveBeenCalledOnce();
        expect(pista.stop).toHaveBeenCalled();
        expect(a.motor.leer().llamadas).toEqual([]);
    });

    it("solo marcar (app de campo): sin REGISTER, listo al conectar y llama igual", async () => {
        const a = armar({ registrar: false });
        await a.motor.encender("311");
        await esperar();
        expect(a.uas[0]?.config.registrar).toBe(false);
        expect(a.motor.leer().conexion).toEqual({ fase: "conectando" });
        a.sockets[0]?.onopen?.();
        expect(a.motor.leer().conexion).toEqual({ fase: "listo" });
        const id = await a.motor.llamar("sip:iris-0199aaaa-0000-7000-8000-000000000009@pbx.oficina", { numero: "+50255123480", nombre: "María", llamadaId: null, interna: false });
        expect(id).not.toBeNull();
        expect(a.uas[0]?.llamadas).toHaveLength(1);
        // El panel sigue registrando (de fábrica).
        const b = await listo();
        expect(b.uas[0]?.config.registrar).toBe(true);
    });

    it("saliente: marca el destino del servidor; credenciales TURN nuevas si vencen pronto", async () => {
        let n = 0;
        const a = armar({ abrir: () => Promise.resolve(sesionTel(++n, n === 1 ? "2026-11-21T16:00:30Z" : "2099-01-01T00:00:00Z")) });
        await a.motor.encender("204");
        await esperar();
        a.sockets[0]?.onopen?.();
        const id = await a.motor.llamar("sip:iris-0199aaaa-0000-7000-8000-000000000009@pbx.oficina", { numero: "+50255123480", nombre: "María", llamadaId: "0199aaaa-0000-7000-8000-000000000009", interna: false });
        const l = a.uas[0]?.llamadas[0];
        expect(l?.destino).toBe("sip:iris-0199aaaa-0000-7000-8000-000000000009@pbx.oficina");
        expect(l?.o.pcConfig.iceServers?.[0]).toMatchObject({ username: "u2" });
        expect(a.motor.leer().llamadas[0]).toMatchObject({ id, fase: "llamando", direccion: "saliente", nombre: "María" });
        l?.sesion.emitir("failed", { cause: "Busy" });
        expect(a.motor.leer().llamadas).toEqual([]);
    });

    it("en espera mientras marca: micrófono cerrado y en espera al contestar (WhatsApp y centralita a la vez, voz.md §3.13)", async () => {
        const pista = { enabled: true, stop: vi.fn() };
        const a = armar({ microfono: () => Promise.resolve({ getTracks: () => [pista], getAudioTracks: () => [pista] } as unknown as MediaStream) });
        await a.motor.encender("204");
        await esperar();
        a.sockets[0]?.onopen?.();
        const id = (await a.motor.llamar("sip:205@pbx.oficina", { numero: "205", nombre: "Luis", llamadaId: null, interna: true })) ?? "";
        const s = a.uas[0]?.llamadas[0]?.sesion;
        a.motor.espera(id, true);
        expect(pista.enabled).toBe(false);
        expect(s?.espera).toBe(false);
        expect(a.motor.leer().llamadas[0]).toMatchObject({ fase: "llamando", enEspera: true });
        s?.emitir("accepted");
        expect(s?.espera).toBe(true);
        expect(a.motor.leer().llamadas[0]).toMatchObject({ fase: "en_curso", enEspera: true });
        // Volver: sale de la espera.
        a.motor.espera(id, false);
        expect(s?.espera).toBe(false);
        expect(a.motor.leer().llamadas[0]?.enEspera).toBe(false);
    });

    it("hold() de JsSIP no se puede (otro re-INVITE en curso): el micrófono se cierra igual y se reintenta; se reabre solo al volver", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout"] });
        try {
            const pista = { enabled: true, stop: vi.fn() };
            const a = armar({ microfono: () => Promise.resolve({ getTracks: () => [pista], getAudioTracks: () => [pista] } as unknown as MediaStream) });
            await a.motor.encender("204");
            await vi.advanceTimersByTimeAsync(0);
            a.sockets[0]?.onopen?.();
            const s = a.uas[0]?.sonar("+50255123480");
            const id = a.motor.leer().llamadas[0]?.id ?? "";
            await a.motor.contestar(id);
            s?.emitir("accepted");
            // JsSIP devuelve false sin tocar el micrófono.
            let ocupado = true;
            const hold = s?.hold.bind(s);
            if (s) s.hold = () => (ocupado ? false : (hold?.() ?? false));
            a.motor.espera(id, true);
            expect(pista.enabled).toBe(false);
            expect(s?.espera).toBe(false);
            expect(a.motor.leer().llamadas[0]?.enEspera).toBe(true);
            // Termina el otro re-INVITE: el reintento la pone en espera de verdad.
            ocupado = false;
            await vi.advanceTimersByTimeAsync(500);
            expect(s?.espera).toBe(true);
            expect(pista.enabled).toBe(false);
            // Volver: el micrófono se reabre con el evento unhold.
            a.motor.espera(id, false);
            expect(s?.espera).toBe(false);
            expect(pista.enabled).toBe(true);
            expect(a.motor.leer().llamadas[0]?.enEspera).toBe(false);
        } finally {
            vi.useRealTimers();
        }
    });

    it("una espera que nunca se aplicó (hold falla al contestar): «Volver» la suelta y reabre el micrófono", async () => {
        const pista = { enabled: true, stop: vi.fn() };
        const a = armar({ microfono: () => Promise.resolve({ getTracks: () => [pista], getAudioTracks: () => [pista] } as unknown as MediaStream) });
        await a.motor.encender("204");
        await esperar();
        a.sockets[0]?.onopen?.();
        const id = (await a.motor.llamar("sip:205@pbx.oficina", { numero: "205", nombre: "Luis", llamadaId: null, interna: true })) ?? "";
        const s = a.uas[0]?.llamadas[0]?.sesion;
        if (s) s.hold = () => false;
        a.motor.espera(id, true);
        s?.emitir("accepted");
        expect(a.motor.leer().llamadas[0]).toMatchObject({ fase: "en_curso", enEspera: true });
        a.motor.espera(id, false);
        expect(pista.enabled).toBe(true);
        expect(a.motor.leer().llamadas[0]?.enEspera).toBe(false);
        a.motor.colgar(id);
    });

    it("con la espera pendiente, JsSIP no reabre el micrófono: ni quitar el silencio ni un unhold del otro lado", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout"] });
        try {
            const pista = { enabled: true, stop: vi.fn() };
            const a = armar({ microfono: () => Promise.resolve({ getTracks: () => [pista], getAudioTracks: () => [pista] } as unknown as MediaStream) });
            await a.motor.encender("204");
            await vi.advanceTimersByTimeAsync(0);
            a.sockets[0]?.onopen?.();
            const s = a.uas[0]?.sonar("+50255123480");
            const id = a.motor.leer().llamadas[0]?.id ?? "";
            await a.motor.contestar(id);
            s?.emitir("accepted");
            if (!s) throw new Error("sin sesión");
            // Como JsSIP con su _localHold en false: hold() no puede, y unmute / unhold remoto reactivan la pista.
            s.hold = () => false;
            const unmute = vi.fn(() => {
                pista.enabled = true;
                s.emitir("unmuted");
            });
            s.unmute = unmute;
            a.motor.silenciar(id, true);
            a.motor.espera(id, true);
            expect(pista.enabled).toBe(false);
            // Quitar el silencio en espera: no se llama a JsSIP y la pista sigue cerrada.
            a.motor.silenciar(id, false);
            expect(unmute).not.toHaveBeenCalled();
            expect(pista.enabled).toBe(false);
            expect(a.motor.leer().llamadas[0]?.silenciada).toBe(false);
            // Un unmuted o un unhold del otro lado que reactivan la pista: se vuelve a cerrar.
            pista.enabled = true;
            s.emitir("unmuted");
            expect(pista.enabled).toBe(false);
            pista.enabled = true;
            s.emitir("unhold", { originator: "remote" });
            expect(pista.enabled).toBe(false);
            a.motor.colgar(id);
        } finally {
            vi.useRealTimers();
        }
    });

    it("la espera no se aplica tras los reintentos: avisa y calla el audio de esa llamada; una sola cadena de reintentos", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout"] });
        try {
            const fallos: string[] = [];
            const parar = vi.fn();
            const reproducir = vi.fn(() => parar);
            const a = armar({ alFallarEspera: (q) => fallos.push(q), reproducir });
            await a.motor.encender("204");
            await vi.advanceTimersByTimeAsync(0);
            a.sockets[0]?.onopen?.();
            const s = a.uas[0]?.sonar("+50255123480");
            const id = a.motor.leer().llamadas[0]?.id ?? "";
            await a.motor.contestar(id);
            s?.emitir("accepted");
            if (!s) throw new Error("sin sesión");
            // El audio remoto llega y suena.
            const pc = new EventTarget();
            s.emitir("peerconnection", { peerconnection: pc as unknown as RTCPeerConnection });
            pc.dispatchEvent(Object.assign(new Event("track"), { streams: [{} as MediaStream], track: {} }));
            expect(reproducir).toHaveBeenCalledTimes(1);
            const hold = vi.fn(() => false);
            s.hold = hold;
            a.motor.espera(id, true);
            a.motor.espera(id, true);
            await vi.advanceTimersByTimeAsync(400 * 25);
            // 1 + 20 intentos, no el doble.
            expect(hold).toHaveBeenCalledTimes(21);
            expect(fallos).toEqual(["espera"]);
            expect(parar).toHaveBeenCalled();
            // Volver: suelta la espera pendiente y el audio vuelve a sonar.
            a.motor.espera(id, false);
            expect(reproducir).toHaveBeenCalledTimes(2);
            expect(a.motor.leer().llamadas[0]?.enEspera).toBe(false);
        } finally {
            vi.useRealTimers();
        }
    });

    it("unhold() no se puede: se reintenta y el micrófono sigue cerrado hasta que vuelve de verdad", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout"] });
        try {
            const pista = { enabled: true, stop: vi.fn() };
            const a = armar({ microfono: () => Promise.resolve({ getTracks: () => [pista], getAudioTracks: () => [pista] } as unknown as MediaStream) });
            await a.motor.encender("204");
            await vi.advanceTimersByTimeAsync(0);
            a.sockets[0]?.onopen?.();
            const s = a.uas[0]?.sonar("+50255123480");
            const id = a.motor.leer().llamadas[0]?.id ?? "";
            await a.motor.contestar(id);
            s?.emitir("accepted");
            if (!s) throw new Error("sin sesión");
            a.motor.espera(id, true);
            expect(s.espera).toBe(true);
            let ocupado = true;
            const unhold = s.unhold.bind(s);
            s.unhold = () => (ocupado ? false : unhold());
            a.motor.espera(id, false);
            expect(pista.enabled).toBe(false);
            expect(a.motor.leer().llamadas[0]?.enEspera).toBe(true);
            ocupado = false;
            await vi.advanceTimersByTimeAsync(500);
            expect(s.espera).toBe(false);
            expect(pista.enabled).toBe(true);
            expect(a.motor.leer().llamadas[0]?.enEspera).toBe(false);
        } finally {
            vi.useRealTimers();
        }
    });

    it("volver de la espera antes de que conteste: no se pone en espera al contestar", async () => {
        const pista = { enabled: true, stop: vi.fn() };
        const a = armar({ microfono: () => Promise.resolve({ getTracks: () => [pista], getAudioTracks: () => [pista] } as unknown as MediaStream) });
        await a.motor.encender("204");
        await esperar();
        a.sockets[0]?.onopen?.();
        const id = (await a.motor.llamar("sip:205@pbx.oficina", { numero: "205", nombre: "Luis", llamadaId: null, interna: true })) ?? "";
        const s = a.uas[0]?.llamadas[0]?.sesion;
        a.motor.espera(id, true);
        a.motor.espera(id, false);
        expect(pista.enabled).toBe(true);
        s?.emitir("accepted");
        expect(s?.espera).toBe(false);
        expect(a.motor.leer().llamadas[0]).toMatchObject({ fase: "en_curso", enEspera: false });
    });

    it("transferir: solo extensiones o grupos (REFER a sip:<numero>@<dominio>)", async () => {
        const { motor, uas } = await listo();
        const s = uas[0]?.sonar("+50255123480");
        const id = motor.leer().llamadas[0]?.id ?? "";
        await motor.contestar(id);
        s?.emitir("accepted");
        await expect(motor.transferir(id, "0019005551234")).rejects.toThrow();
        await motor.transferir(id, "205");
        expect(s?.refers).toEqual(["sip:205@pbx.oficina"]);
    });

    it("apagar cuelga lo que haya", async () => {
        const { motor, uas } = await listo();
        const s = uas[0]?.sonar("205");
        motor.apagado("204");
        expect(s?.terminada).toBe(true);
        expect(uas[0]?.detenido).toBe(true);
        expect(motor.leer()).toMatchObject({ conexion: { fase: "apagado" }, llamadas: [] });
    });
});
