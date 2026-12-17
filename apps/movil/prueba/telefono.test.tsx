// «Llamar por la empresa» en la app de Android (E4c, contratos/voz.md §3.12; maqueta: pantallas 23 a
// 36), igual que la app del navegador: el motor real de `@iris/telefono` con un agente SIP falso (sin
// WebRTC ni WebSocket), la API del teléfono falsa y lo nativo falso (micrófono, audio, servicio de la
// llamada). Cubre la hoja, el permiso del micrófono con su explicación, la llamada a pantalla
// completa (estados, silenciar, altavoz, teclado DTMF de a un dígito, colgar), el aviso de la orden
// (no contestó, ocupado, límite, micrófono, no se pudo), la caída a «Llamar desde mi celular» (sin
// extensión, sin señal, sin permiso para anotar), el indicador del encabezado y la tarjeta
// «Llamadas». El ticket del WebSocket nunca sale en un log. Claro y oscuro.
import { montar, type Montaje } from "@iris/sync/pruebas";
import type { Llamada } from "@iris/sync/campo";
import type { ConfigUa, ErrorDeApi, EventoSip, MarcacionTelefono, SesionSip, SesionTelefono, TelefonoMio, UaSip } from "@iris/telefono";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react-native";
import { Linking } from "react-native";
import type { TelefonoApi } from "../src/campo/telefono-api";
import { ErrorMicrofonoNativo, type NativoTelefono, type PermisoMicrofono } from "../src/campo/telefono-nativo";
import { abrirCampo, avisoArriba, paqueteCon, sesion, tipos } from "./arnes";

jest.mock("expo-camera", () => ({ CameraView: () => null, useCameraPermissions: () => [null, jest.fn()] }));

const TICKET = "tk-secreto-del-websocket-123";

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

class UaFalso extends Emisor implements UaSip {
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
}

const sesionTel = (): SesionTelefono => ({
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

const mioListo = (cambio: Partial<TelefonoMio> = {}): TelefonoMio => ({
    disponible: true,
    motivo: null,
    extension: "204",
    dispositivos: ["panel", "app"],
    puede: { llamar: true, transferir: false, recibir: false },
    limite: { porDia: 60, usadasHoy: 0 },
    ...cambio,
});

const errorApi = (estado: number, codigo: string): ErrorDeApi => ({ estado, codigo, titulo: codigo });

class ApiFalsa implements TelefonoApi {
    mio: TelefonoMio = mioListo();
    abiertas = 0;
    llamadas: { cuerpo: unknown; clave: string }[] = [];
    fallarLlamar: unknown = null;
    fallarAbrir: unknown = null;
    deOrden: Llamada[] = [];
    async leer() {
        return this.mio;
    }
    async abrir() {
        this.abiertas += 1;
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

const pista = () => ({ enabled: true, stop: jest.fn() });

class NativoFalso implements NativoTelefono {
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

const conLlamar = { ...sesion, permisos: [...(sesion.permisos ?? []), "centralita.llamar"] };

let abrirUrl: jest.SpyInstance;
let logs: string[];
const espias: jest.SpyInstance[] = [];

beforeEach(() => {
    abrirUrl = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
    logs = [];
    // Todo lo que va a la consola se junta (y no se imprime) para revisar que el ticket no aparezca.
    for (const m of ["log", "info", "warn", "error", "debug"] as const) {
        espias.push(
            jest.spyOn(console, m).mockImplementation((...a: unknown[]) => {
                logs.push(a.map((x) => (typeof x === "string" ? x : (JSON.stringify(x) ?? String(x)))).join(" "));
            }),
        );
    }
});

afterEach(() => {
    abrirUrl.mockRestore();
    for (const e of espias.splice(0)) e.mockRestore();
    // El ticket del WebSocket nunca va a un log.
    expect(logs.filter((l) => l.includes(TICKET))).toEqual([]);
});

async function abrir(o: { esquema?: "light" | "dark"; api?: ApiFalsa; nativo?: NativoFalso; sinRed?: boolean; sinPermiso?: boolean } = {}) {
    const m: Montaje = await montar();
    m.transporte.paquete = paqueteCon({ estado: "en_sitio", enSitioEn: "2026-10-28T15:00:00Z", contacto: { nombre: "María Pérez", telefono: "5512 3480" } });
    await m.motor.cargarPaquete("2026-10-28");
    if (o.sinRed) m.transporte.sinRed = true;
    const api = o.api ?? new ApiFalsa();
    const nativo = o.nativo ?? new NativoFalso();
    await abrirCampo(m, { esquema: o.esquema ?? "light", vista: { tipo: "orden", id: 1 }, enLinea: () => !o.sinRed, sesion: o.sinPermiso ? sesion : conLlamar, telefono: { api, nativo } });
    return { m, api, nativo };
}

async function abrirHoja() {
    await fireEvent.press(await screen.findByTestId("llamar"));
    return screen.findByTestId("hoja-llamar");
}

const ultimaSesion = (n: NativoFalso) => {
    const s = n.uas.at(-1)?.llamadas.at(-1)?.sesion;
    if (!s) throw new Error("sin llamada");
    return s;
};

describe.each(["light", "dark"] as const)("llamar por la empresa (%s)", (esquema) => {
    it("hoja → llamada con la extensión por el puente: sonando, en curso, silenciar, altavoz, teclado y colgar; queda en la orden", async () => {
        const { api, nativo } = await abrir({ esquema });
        const hoja = await abrirHoja();
        expect(within(hoja).getByText("Llamar a María Pérez")).toBeTruthy();
        expect(within(hoja).getByText("El cliente ve el número de la empresa · queda en la orden")).toBeTruthy();
        expect(within(hoja).getByTestId("llamar-celular")).toBeTruthy();
        await fireEvent.press(await within(hoja).findByTestId("llamar-empresa"));

        // Solo marca (`dispositivo: app`): sin REGISTER, con Contact `.invalid` y el TURN de la empresa (relay).
        await waitFor(() => expect(nativo.uas[0]?.llamadas).toHaveLength(1));
        const ua = nativo.uas[0];
        expect(ua?.config).toMatchObject({ registrar: false, uri: "sip:204@pbx.oficina", contacto: "sip:204@a1b2c3d4e5.invalid;transport=ws" });
        expect(ua?.config.socket.url).toBe("ws://iris.prueba/api/v1/mensajeria/telefono/sip");
        const llamada = ua?.llamadas[0];
        expect(llamada?.destino).toBe("sip:iris-0193aaaa-0000-7000-8000-000000000001@pbx.oficina");
        expect(llamada?.ice).toMatchObject({ iceTransportPolicy: "relay", iceServers: [{ urls: ["turn:10.0.0.9:3478?transport=udp"] }, { urls: ["turns:iris.kns.gt:5349?transport=tcp"] }] });
        // El número lo pone el servidor: viaja la orden y la clave del número, nunca el número.
        expect(api.llamadas).toEqual([{ cuerpo: { ordenId: 1, telefono: "contacto" }, clave: expect.any(String) }]);
        expect(nativo.audioIniciado).toBe(1);
        expect(nativo.servicio).toEqual(["iniciar:Llamada en curso"]);

        const pantalla = await screen.findByTestId("pantalla-llamada");
        expect(within(pantalla).getByText("María Pérez")).toBeTruthy();
        expect(within(pantalla).getByTestId("estado-llamada")).toHaveTextContent("Sonando…");
        expect(within(pantalla).getByText("OT-000001")).toBeTruthy();
        expect(within(pantalla).getByText(/Por Iris con tu extensión 204 · el cliente ve el número de la empresa/)).toBeTruthy();
        // El teclado solo con la llamada contestada.
        expect(within(pantalla).getByTestId("teclado")).toBeDisabled();

        const s = ultimaSesion(nativo);
        await act(async () => s.emitir("accepted"));
        expect(await within(pantalla).findByTestId("reloj-llamada")).toHaveTextContent("00:00");

        await fireEvent.press(within(pantalla).getByTestId("silenciar"));
        expect(s.silencios).toEqual([true]);
        expect(within(pantalla).getByRole("button", { name: "Activar micrófono" })).toBeTruthy();

        await fireEvent.press(within(pantalla).getByTestId("altavoz"));
        expect(nativo.altavoces).toEqual([true]);
        expect(within(pantalla).getByTestId("altavoz")).toHaveProp("accessibilityState", expect.objectContaining({ selected: true }));

        await fireEvent.press(within(pantalla).getByTestId("teclado"));
        expect(within(pantalla).getByText("Marca lo que te pida la grabación del otro lado.")).toBeTruthy();
        await fireEvent.press(within(pantalla).getByTestId("tecla-5"));
        await fireEvent.press(within(pantalla).getByTestId("tecla-#"));
        expect(s.tonos).toEqual(["5:INFO", "#:INFO"]);
        expect(within(pantalla).getByTestId("marcado")).toHaveTextContent("5 · #");

        await fireEvent.press(within(pantalla).getByTestId("colgar"));
        await waitFor(() => expect(screen.queryByTestId("pantalla-llamada")).toBeNull());
        expect(avisoArriba()).toHaveTextContent(/Llamada terminada · \d+ s · quedó en la orden/);
        // Se suelta todo: la conexión, el modo llamada y la notificación.
        expect(ua?.detenido).toBe(true);
        expect(nativo.audioTerminado).toBeGreaterThanOrEqual(1);
        expect(nativo.servicio.at(-1)).toBe("detener");
    });
});

describe("el audio de la llamada", () => {
    it("en curso sin paquetes de audio del otro lado: «Sin audio del otro lado» (como la web)", async () => {
        const { nativo } = await abrir();
        await fireEvent.press(within(await abrirHoja()).getByTestId("llamar-empresa"));
        const pantalla = await screen.findByTestId("pantalla-llamada");
        await waitFor(() => expect(nativo.uas[0]?.llamadas).toHaveLength(1));
        const s = ultimaSesion(nativo);
        // react-native-webrtc da `getStats` como un Map de reportes: el contador no se mueve.
        s.connection = { getStats: async () => new Map([["r1", { type: "inbound-rtp", kind: "audio", packetsReceived: 40 }]]) } as unknown as RTCPeerConnection;
        await act(async () => s.emitir("accepted"));
        expect(within(pantalla).queryByTestId("sin-audio")).toBeNull();
        expect(await within(pantalla).findByTestId("sin-audio", {}, { timeout: 12_000 })).toHaveTextContent(/No llega sonido desde hace unos segundos/);
        await fireEvent.press(within(pantalla).getByTestId("colgar"));
    }, 20_000);
});

describe("el micrófono", () => {
    it("primero la explicación y luego el permiso del sistema; «Mejor desde mi celular» llama directo", async () => {
        const nativo = new NativoFalso();
        nativo.permiso = "prompt";
        await abrir({ nativo });
        await fireEvent.press(within(await abrirHoja()).getByTestId("llamar-empresa"));
        const permiso = await screen.findByTestId("hoja-permiso");
        expect(within(permiso).getByText("Iris Campo necesita el micrófono para esta llamada")).toBeTruthy();
        expect(nativo.microfonos).toBe(0);
        await fireEvent.press(within(permiso).getByTestId("permitir-microfono"));
        await waitFor(() => expect(nativo.uas[0]?.llamadas).toHaveLength(1));
        expect(nativo.microfonos).toBeGreaterThanOrEqual(1);
        expect(await screen.findByTestId("pantalla-llamada")).toBeTruthy();
    });

    it("negado: el aviso dice dónde darlo, con «Abrir ajustes», «Reintentar» y «Desde mi celular»", async () => {
        const nativo = new NativoFalso();
        nativo.permiso = "prompt";
        nativo.negarMicrofono = true;
        await abrir({ nativo });
        await fireEvent.press(within(await abrirHoja()).getByTestId("llamar-empresa"));
        await fireEvent.press(within(await screen.findByTestId("hoja-permiso")).getByTestId("permitir-microfono"));
        const aviso = await screen.findByTestId("aviso-llamada-microfono");
        expect(within(aviso).getByText("La app no tiene permiso para usar el micrófono")).toBeTruthy();
        expect(within(aviso).getByText(/Abrir ajustes» › Permisos › Micrófono › Permitir/)).toBeTruthy();
        await fireEvent.press(within(aviso).getByTestId("abrir-ajustes"));
        expect(nativo.ajustes).toBe(1);
        expect(within(aviso).getByTestId("reintentar-llamada")).toHaveTextContent("Reintentar");
        expect(nativo.uas).toHaveLength(0);
    });

    it("negado para siempre: ni la explicación ni la conexión, directo al aviso", async () => {
        const nativo = new NativoFalso();
        nativo.permiso = "denied";
        const { api } = await abrir({ nativo });
        await fireEvent.press(within(await abrirHoja()).getByTestId("llamar-empresa"));
        expect(await screen.findByTestId("aviso-llamada-microfono")).toBeTruthy();
        expect(screen.queryByTestId("hoja-permiso")).toBeNull();
        expect(api.abiertas).toBe(0);
    });
});

describe("cómo terminó", () => {
    it.each([
        ["No Answer", "no_contesto", "No contestó", "Llamar otra vez"],
        ["Busy", "ocupado", "El número está ocupado", "Llamar otra vez"],
        ["Connection Error", "iris", "No se pudo llamar", "Reintentar"],
    ])("sin contestar (%s): aviso «%s» en la orden con «Desde mi celular»", async (causa, tipo, titulo, reintentar) => {
        const { nativo } = await abrir();
        await fireEvent.press(within(await abrirHoja()).getByTestId("llamar-empresa"));
        await screen.findByTestId("pantalla-llamada");
        await waitFor(() => expect(nativo.uas[0]?.llamadas).toHaveLength(1));
        await act(async () => ultimaSesion(nativo).emitir("failed", { cause: causa, originator: "remote" }));
        await waitFor(() => expect(screen.queryByTestId("pantalla-llamada")).toBeNull());
        const aviso = await screen.findByTestId(`aviso-llamada-${tipo}`);
        expect(within(aviso).getByText(titulo)).toBeTruthy();
        expect(within(aviso).getByTestId("reintentar-llamada")).toHaveTextContent(reintentar);
        expect(within(aviso).getByTestId("aviso-celular")).toHaveTextContent("Desde mi celular");
        expect(nativo.servicio.at(-1)).toBe("detener");
    });

    it("el límite del día (422 limite_llamadas): sin «Reintentar», solo desde mi celular", async () => {
        const api = new ApiFalsa();
        api.fallarLlamar = errorApi(422, "limite_llamadas");
        await abrir({ api });
        await fireEvent.press(within(await abrirHoja()).getByTestId("llamar-empresa"));
        const aviso = await screen.findByTestId("aviso-llamada-limite");
        expect(within(aviso).getByText("Llegaste al límite de llamadas de hoy")).toBeTruthy();
        expect(within(aviso).queryByTestId("reintentar-llamada")).toBeNull();
        expect(screen.queryByTestId("pantalla-llamada")).toBeNull();
    });

    it.each([
        ["no carga el WebRTC", (n: NativoFalso) => (n.fallarCarga = true), () => undefined],
        ["el ticket no se pudo abrir (relevo sin configurar)", () => undefined, (a: ApiFalsa) => (a.fallarAbrir = errorApi(503, "turn_no_configurado"))],
    ])("%s: «No se pudo llamar» con el texto de la web", async (_caso, preparar, prepararApi) => {
        const nativo = new NativoFalso();
        const api = new ApiFalsa();
        preparar(nativo);
        prepararApi(api);
        await abrir({ nativo, api });
        await fireEvent.press(within(await abrirHoja()).getByTestId("llamar-empresa"));
        const aviso = await screen.findByTestId("aviso-llamada-iris");
        expect(within(aviso).getByText(/No se pudo conectar con la centralita de la oficina en este momento/)).toBeTruthy();
        // «Desde mi celular» del aviso anota la directa y abre el marcador.
        await fireEvent.press(within(aviso).getByTestId("aviso-celular"));
        expect(abrirUrl).toHaveBeenCalledWith("tel:+50255123480");
    });

    it("colgar mientras conecta: se suelta todo y no queda aviso", async () => {
        const nativo = new NativoFalso();
        nativo.conectar = false;
        const { api } = await abrir({ nativo });
        await fireEvent.press(within(await abrirHoja()).getByTestId("llamar-empresa"));
        const pantalla = await screen.findByTestId("pantalla-llamada");
        expect(within(pantalla).getByText("Llamando…")).toBeTruthy();
        await fireEvent.press(within(pantalla).getByTestId("colgar"));
        await waitFor(() => expect(screen.queryByTestId("pantalla-llamada")).toBeNull());
        await act(async () => new Promise((r) => setTimeout(r, 20)));
        expect(screen.queryByTestId(/aviso-llamada/)).toBeNull();
        expect(api.llamadas).toHaveLength(0);
        expect(nativo.uas[0]?.detenido).toBe(true);
    });
});

describe("cae a «Llamar desde mi celular»", () => {
    it("sin extensión: lo dice y solo ofrece el celular (anota la directa y abre el marcador)", async () => {
        const api = new ApiFalsa();
        api.mio = mioListo({ disponible: false, motivo: "sin_extension", extension: null });
        const { m } = await abrir({ api });
        const hoja = await abrirHoja();
        expect(await within(hoja).findByText("Todavía no tienes extensión de la empresa")).toBeTruthy();
        expect(within(hoja).queryByTestId("llamar-empresa")).toBeNull();
        await fireEvent.press(within(hoja).getByTestId("llamar-celular"));
        await waitFor(() => expect(tipos(m)).toContain("llamada.directa"));
        expect(m.motor.obtenerEstado().cola.find((op) => op.tipo === "llamada.directa")).toMatchObject({ ordenId: 1 });
        expect(abrirUrl).toHaveBeenCalledWith("tel:+50255123480");
        expect(avisoArriba()).toHaveTextContent(/Llamada directa anotada en la orden \(\d\d:\d\d\)/);
    });

    it("con la extensión solo de escritorio (sin «app»): no disponible, desde mi celular", async () => {
        const api = new ApiFalsa();
        api.mio = mioListo({ dispositivos: ["panel"] });
        await abrir({ api });
        const hoja = await abrirHoja();
        expect(await within(hoja).findByText("Llamar por la empresa no está disponible por ahora")).toBeTruthy();
        expect(within(hoja).queryByTestId("llamar-empresa")).toBeNull();
    });

    it("sin señal: «Sin señal», y la directa queda guardada para anotarse al volver", async () => {
        const { m } = await abrir({ sinRed: true });
        await act(async () => {
            await m.motor.sincronizar().catch(() => undefined);
        });
        const hoja = await abrirHoja();
        expect(await within(hoja).findByText("Sin señal")).toBeTruthy();
        expect(within(hoja).getByText(/La llamada directa se anota en la orden en cuanto vuelva la señal/)).toBeTruthy();
        await fireEvent.press(within(hoja).getByTestId("llamar-celular"));
        await waitFor(() => expect(tipos(m)).toContain("llamada.directa"));
        expect(avisoArriba()).toHaveTextContent("Llamada directa guardada en el teléfono: se anota en la orden al volver la señal");
        expect(screen.getByTestId("llamadas-orden")).toHaveTextContent(/Se anota al volver la señal/);
    });

    it("sin permiso para anotar (sin centralita.llamar): «Llamar» es el `tel:` de siempre, sin hoja", async () => {
        const { api } = await abrir({ sinPermiso: true });
        await fireEvent.press(await screen.findByTestId("llamar"));
        expect(abrirUrl).toHaveBeenCalledWith("tel:+50255123480");
        expect(screen.queryByTestId("hoja-llamar")).toBeNull();
        expect(screen.queryByTestId("indicador-telefono")).toBeNull();
        expect(api.abiertas).toBe(0);
    });
});

describe("el teléfono en la orden y en el encabezado", () => {
    it("el indicador dice si se puede llamar por la empresa y su hoja explica el consumo de datos", async () => {
        await abrir();
        const indicador = await screen.findByTestId("indicador-telefono");
        await waitFor(() => expect(indicador).toHaveProp("accessibilityLabel", "Teléfono listo para llamar"));
        await fireEvent.press(indicador);
        const hoja = await screen.findByTestId("hoja-telefono");
        expect(within(hoja).getByText("Extensión 204, por Iris. El cliente ve el número de la empresa.")).toBeTruthy();
        expect(within(hoja).getByText("Por ahora solo llamas tú: las llamadas a tu extensión no suenan en la app.")).toBeTruthy();
        expect(within(hoja).getByText(/0,5 MB por minuto/)).toBeTruthy();
    });

    it("la tarjeta «Llamadas» lee las de la orden (por la empresa y directas)", async () => {
        const api = new ApiFalsa();
        api.deOrden = [
            { id: "0193aaaa-0000-7000-8000-000000000001", origen: "centralita", estado: "terminada", sonoEn: "2026-10-28T16:05:00Z", contestadaEn: "2026-10-28T16:05:10Z", duracionSeg: 192 },
            { id: "0193aaaa-0000-7000-8000-000000000002", origen: "celular", estado: "terminada", sonoEn: "2026-10-28T15:30:00Z" },
        ] as unknown as Llamada[];
        await abrir({ api });
        const tarjeta = await screen.findByTestId("llamadas-orden");
        expect(within(tarjeta).getByText("Por la empresa · tú (ext. 204)")).toBeTruthy();
        expect(within(tarjeta).getByText("10:05 · 3 min 12 s · Contestó")).toBeTruthy();
        expect(within(tarjeta).getByText("Llamada directa desde tu celular")).toBeTruthy();
    });
});
