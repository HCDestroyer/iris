// Llamadas entrantes en la app de Android (E4c fase 4, contratos/voz.md §3.12 y push.md tipo
// `llamada`; maqueta del 17 dic 2026): el push con la app al frente muestra «Llamada de la empresa»;
// «Contestar» abre el teléfono con el timbre (la app hereda la llamada de su guardia) y contesta la
// entrante que llega por el WebSocket; «Rechazar» usa la clave del push; «Silenciar timbre»; el fin
// del timbre (colgaron) cierra la pantalla con «Llamada perdida»; la notificación tocada con la app
// cerrada («Contestar») contesta sola al abrir; la guardia se enciende con las notificaciones listas y
// se apaga desde «Yo»; el permiso de pantalla completa. Claro y oscuro. Con el motor real de
// `@iris/telefono` y lo nativo falso.
import { montar } from "@iris/sync/pruebas";
import type { Vista } from "@iris/sync/campo";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react-native";
import { estadoRecibir, leerPushLlamada, numeroLegible, urlRechazo } from "../src/campo/entrantes";
import type { ApiPush, PreferenciasPush } from "../src/push/api";
import { atenderPushLlamada } from "../src/push/llamada";
import { RegistroDispositivo } from "../src/push/registro";
import type { PermisoPush } from "../src/push/servicio";
import { abrirCampo, avisoArriba, paqueteCon, sesion } from "./arnes";
import { clavesMemoria } from "./preparar";
import { preferencias, ServicioPushFalso } from "./push-falso";
import { ApiFalsa, mioListo, NativoFalso, SesionEntranteFalsa } from "./telefono-falso";

jest.mock("expo-camera", () => ({ CameraView: () => null, useCameraPermissions: () => [null, jest.fn()] }));

const TIMBRE = "0193bbbb-0000-7000-8000-000000000042";
const CLAVE = "clave-del-push-0123456789abcdefghijk";
const conLlamar = { ...sesion, permisos: [...(sesion.permisos ?? []), "centralita.llamar"] };

function dataLlamada(datos: Record<string, unknown>, usuarioId = sesion.usuarioId): Record<string, string> {
    return {
        v: "1",
        id: "77",
        tipo: "llamada",
        canal: "llamada",
        usuarioId: String(usuarioId),
        empresaId: "",
        titulo: "Familia Morales",
        cuerpo: "Llamada de la empresa",
        publicoTitulo: "Llamada entrante",
        grupo: `llamada-${TIMBRE}`,
        etiqueta: `llamada-${TIMBRE}`,
        enlace: "",
        acciones: "",
        ocurridoEn: "2026-12-17T20:00:00Z",
        datos: JSON.stringify(datos),
    };
}

const sonando = (extra: Record<string, unknown> = {}) =>
    dataLlamada({ timbreId: TIMBRE, estado: "sonando", numero: "55551234", nombre: "Familia Morales", clave: CLAVE, venceEn: new Date(Date.now() + 25_000).toISOString(), ...extra });

class ApiPushFalsa implements ApiPush {
    constructor(private readonly prefs: PreferenciasPush = preferencias()) {}
    async registrarDispositivo(empresa: number | null) {
        return { id: 9, plataforma: "android" as const, appVersion: "0.54.0", tokenFin: "tttttt", empresaId: empresa, registradoEn: "", actualizadoEn: "", ultimoEnvioEn: null };
    }
    async quitarDispositivo() {}
    async leerPreferencias() {
        return this.prefs;
    }
    async guardarPreferencias() {
        return this.prefs;
    }
    async responderChat() {}
    async leerChat() {}
    async notaBandeja() {}
    async leerBandeja() {}
}

async function abrir(o: { esquema?: "light" | "dark"; vista?: Vista; permisoPush?: PermisoPush; nativo?: NativoFalso; api?: ApiFalsa } = {}) {
    const m = await montar();
    m.transporte.paquete = paqueteCon({});
    await m.motor.cargarPaquete("2026-10-28");
    const servicio = new ServicioPushFalso(o.permisoPush ?? "concedido");
    const apiPush = new ApiPushFalsa();
    const claves = clavesMemoria();
    const registro = new RegistroDispositivo({ api: apiPush, claves, obtenerToken: () => servicio.token(), appVersion: "0.54.0", generarClave: () => "k" });
    const api = o.api ?? new ApiFalsa();
    const nativo = o.nativo ?? new NativoFalso();
    const frente: (() => void)[] = [];
    const alVolverAlFrente = (fn: () => void) => {
        frente.push(fn);
        return () => undefined;
    };
    await abrirCampo(m, {
        esquema: o.esquema ?? "light",
        vista: o.vista ?? { tipo: "lista" },
        sesion: conLlamar,
        push: { servicio, api: apiPush, registro, claves, generarId: () => "0193-id", chat: null },
        telefono: { api, nativo, claves, alVolverAlFrente },
    });
    await act(async () => {
        await Promise.resolve();
    });
    return { servicio, api, nativo, claves, volverAlFrente: () => act(() => frente.forEach((f) => f())) };
}

describe.each(["light", "dark"] as const)("llamada entrante en la app (%s)", (esquema) => {
    it("suena con la app abierta y se contesta: el teléfono hereda la llamada con el timbre; colgar la termina", async () => {
        const { servicio, api, nativo } = await abrir({ esquema });
        await act(async () => servicio.llega(sonando()));
        const pantalla = await screen.findByTestId("pantalla-entrante");
        expect(within(pantalla).getByText("Llamada de la empresa")).toBeTruthy();
        expect(within(pantalla).getByText("Familia Morales")).toBeTruthy();
        expect(within(pantalla).getByText("+502 5555 1234")).toBeTruthy();
        expect(within(pantalla).getByText("A tu extensión 204")).toBeTruthy();
        // Sobre la pantalla bloqueada mientras suena.
        expect(nativo.entrantes.bloqueo.at(-1)).toBe(true);

        await fireEvent.press(within(pantalla).getByTestId("contestar-entrante"));
        // El ticket lleva el timbre: sin REGISTER (la app no se registra) y con el TURN relay.
        await waitFor(() => expect(nativo.uas).toHaveLength(1));
        expect(api.timbres).toEqual([TIMBRE]);
        expect(nativo.uas[0]?.config).toMatchObject({ registrar: false });
        expect(nativo.entrantes.quitados).toContain(TIMBRE);
        const llamada = await screen.findByTestId("pantalla-llamada");
        expect(within(llamada).getByText("Llamada recibida")).toBeTruthy();
        // La Issabel (por el puente) manda la entrante por el WebSocket: la app la contesta sola.
        const s = new SesionEntranteFalsa();
        await act(async () => nativo.uas[0]?.entrante(s));
        await waitFor(() => expect(s.contestada).not.toBeNull());
        expect(s.contestada?.pcConfig).toMatchObject({ iceTransportPolicy: "relay" });
        await act(async () => s.emitir("accepted"));
        expect(await within(llamada).findByTestId("reloj-llamada")).toHaveTextContent("00:00");
        await fireEvent.press(within(llamada).getByTestId("colgar"));
        await waitFor(() => expect(screen.queryByTestId("pantalla-llamada")).toBeNull());
        expect(avisoArriba()).toHaveTextContent(/Llamada terminada/);
        expect(nativo.entrantes.bloqueo.at(-1)).toBe(false);
        expect(nativo.uas[0]?.detenido).toBe(true);
    });

    it("rechazar (con la clave del push) y silenciar el timbre", async () => {
        const { servicio, api, nativo } = await abrir({ esquema });
        await act(async () => servicio.llega(sonando()));
        const pantalla = await screen.findByTestId("pantalla-entrante");
        await fireEvent.press(within(pantalla).getByTestId("silenciar-timbre"));
        expect(nativo.entrantes.silenciados).toEqual([TIMBRE]);
        expect(within(pantalla).getByText("Timbre silenciado")).toBeTruthy();
        expect(within(pantalla).getByTestId("silenciar-timbre")).toBeDisabled();
        await fireEvent.press(within(pantalla).getByTestId("rechazar-entrante"));
        await waitFor(() => expect(screen.queryByTestId("pantalla-entrante")).toBeNull());
        expect(api.rechazos).toEqual([{ id: TIMBRE, clave: CLAVE }]);
        expect(api.abiertas).toBe(0);
        expect(avisoArriba()).toHaveTextContent("Rechazaste la llamada.");
    });
});

describe("cuándo suena y cuándo no", () => {
    it("colgaron antes de contestar: la pantalla se va con «Llamada perdida»", async () => {
        const { servicio } = await abrir();
        await act(async () => servicio.llega(sonando()));
        await screen.findByTestId("pantalla-entrante");
        await act(async () => servicio.llega(dataLlamada({ timbreId: TIMBRE, estado: "terminado", motivo: "cancelado" })));
        await waitFor(() => expect(screen.queryByTestId("pantalla-entrante")).toBeNull());
        expect(avisoArriba()).toHaveTextContent("Llamada perdida de Familia Morales");
    });

    it("la de otra persona, la vencida y la mal formada no suenan", async () => {
        const { servicio } = await abrir();
        await act(async () => servicio.llega(dataLlamada(JSON.parse(sonando().datos ?? "{}") as Record<string, unknown>, 99)));
        await act(async () => servicio.llega(sonando({ venceEn: new Date(Date.now() - 1000).toISOString() })));
        await act(async () => servicio.llega(sonando({ clave: "corta" })));
        expect(screen.queryByTestId("pantalla-entrante")).toBeNull();
        expect(servicio.presentadas).toEqual([]);
    });

    it("«Contestar» de la notificación con la app cerrada: al abrir, contesta sola", async () => {
        const nativo = new NativoFalso();
        nativo.entrantes.actual = { id: TIMBRE, titulo: "Familia Morales", numero: "+502 5555 1234", clave: CLAVE, venceEn: Date.now() + 20_000, accion: "contestar" };
        const { api } = await abrir({ nativo });
        await waitFor(() => expect(api.timbres).toEqual([TIMBRE]));
        await screen.findByTestId("pantalla-llamada");
        const s = new SesionEntranteFalsa();
        await waitFor(() => expect(nativo.uas).toHaveLength(1));
        await act(async () => nativo.uas[0]?.entrante(s));
        await waitFor(() => expect(s.contestada).not.toBeNull());
        await fireEvent.press(screen.getByTestId("colgar"));
    });

    it("«Rechazar» de la notificación con la pantalla abierta: se cierra sin llamar a la API (lo hizo el nativo)", async () => {
        const { servicio, nativo, api } = await abrir();
        await act(async () => servicio.llega(sonando()));
        await screen.findByTestId("pantalla-entrante");
        await act(async () => nativo.entrantes.toca({ id: TIMBRE, titulo: "Familia Morales", numero: "", clave: CLAVE, venceEn: Date.now() + 20_000, accion: "rechazado" }));
        await waitFor(() => expect(screen.queryByTestId("pantalla-entrante")).toBeNull());
        expect(api.rechazos).toEqual([]);
    });

    it("sin la llamada en el WebSocket (ya terminó): no queda colgada la pantalla", async () => {
        jest.useFakeTimers({ doNotFake: ["queueMicrotask", "nextTick", "setImmediate"] });
        try {
            const { servicio, nativo } = await abrir();
            await act(async () => servicio.llega(sonando()));
            await fireEvent.press(await screen.findByTestId("contestar-entrante"));
            await waitFor(() => expect(nativo.uas).toHaveLength(1));
            await act(async () => {
                jest.advanceTimersByTime(11_000);
            });
            await waitFor(() => expect(screen.queryByTestId("pantalla-llamada")).toBeNull());
            expect(avisoArriba()).toHaveTextContent("No se pudo contestar: la llamada ya terminó o se cortó la conexión.");
        } finally {
            jest.useRealTimers();
        }
    });
});

describe.each(["light", "dark"] as const)("recibir llamadas en este teléfono (%s)", (esquema) => {
    it("con las notificaciones listas enciende la guardia; «Yo» muestra el estado y la apaga", async () => {
        const { api, volverAlFrente } = await abrir({ esquema, vista: { tipo: "yo" } });
        await waitFor(() => expect(api.guardias).toEqual([true]));
        const estado = await screen.findByTestId("estado-recibir");
        await waitFor(() => expect(within(estado).getByText("Disponible · suena aquí")).toBeTruthy());
        expect(screen.getByText("Extensión 204 · también con la app cerrada")).toBeTruthy();
        // Volver al frente enseguida no la renueva otra vez (vale 24 h; se renueva cada 10 min como mucho).
        await volverAlFrente();
        expect(api.guardias).toEqual([true]);
        await fireEvent.press(screen.getByTestId("interruptor-recibir"));
        await waitFor(() => expect(api.guardias).toEqual([true, false]));
        expect(within(screen.getByTestId("estado-recibir")).getByText("No recibes llamadas")).toBeTruthy();
    });

    it("con el teléfono abierto en el panel: «Suena en el navegador»", async () => {
        const api = new ApiFalsa();
        api.estadoGuardia = "en_navegador";
        await abrir({ esquema, vista: { tipo: "yo" }, api });
        const estado = await screen.findByTestId("estado-recibir");
        await waitFor(() => expect(within(estado).getByText("Suena en el navegador")).toBeTruthy());
    });

    it("sin notificaciones no se enciende (no habría cómo avisar) y lo dice", async () => {
        const { api } = await abrir({ esquema, vista: { tipo: "yo" }, permisoPush: "denegado" });
        const estado = await screen.findByTestId("estado-recibir");
        await waitFor(() => expect(within(estado).getByText("Activa las notificaciones")).toBeTruthy());
        expect(api.guardias).toEqual([]);
    });

    it("Android 14 sin pantalla completa: el aviso con «Permitir»", async () => {
        const nativo = new NativoFalso();
        nativo.entrantes.pantallaCompleta = false;
        await abrir({ esquema, vista: { tipo: "yo" }, nativo });
        const aviso = await screen.findByTestId("aviso-pantalla-completa");
        expect(within(aviso).getByText(/Notificaciones a pantalla completa/)).toBeTruthy();
        await fireEvent.press(within(aviso).getByTestId("permitir-pantalla-completa"));
        expect(nativo.entrantes.ajustesPantallaCompleta).toBe(1);
    });
});

describe("lógica de las entrantes", () => {
    it("lee el push `llamada` y descarta lo que no sirve", () => {
        const p = leerPushLlamada(sonando());
        expect(p).toMatchObject({ estado: "sonando", usuarioId: 5, timbre: { id: TIMBRE, titulo: "Familia Morales", numero: "+502 5555 1234", clave: CLAVE } });
        expect(leerPushLlamada(dataLlamada({ timbreId: TIMBRE, estado: "terminado", motivo: "contestado" }))).toEqual({ estado: "terminado", usuarioId: 5, id: TIMBRE, motivo: "contestado" });
        expect(leerPushLlamada(sonando({ timbreId: "otro" }))).toBeNull();
        expect(leerPushLlamada(sonando({ clave: "x" }))).toBeNull();
        expect(leerPushLlamada({ ...sonando(), tipo: "chat" })).toBeNull();
        // Sin nombre, el número legible.
        expect(leerPushLlamada(sonando({ nombre: "" }))).toMatchObject({ timbre: { titulo: "+502 5555 1234" } });
        expect(numeroLegible("50255551234")).toBe("+502 5555 1234");
        expect(numeroLegible("201")).toBe("201");
        expect(urlRechazo("https://iris.kns.gt/", TIMBRE)).toBe(`https://iris.kns.gt/api/v1/mensajeria/telefono/timbres/${TIMBRE}/rechazar`);
    });

    it("el push suena con la notificación del sistema solo para quien tiene la sesión", () => {
        const mostrar = jest.fn();
        const quitar = jest.fn();
        expect(atenderPushLlamada(sonando(), { usuarioId: 5, baseUrl: "https://iris.kns.gt", mostrar, quitar })).toBe(true);
        expect(mostrar).toHaveBeenCalledWith(expect.objectContaining({ id: TIMBRE, clave: CLAVE }), `https://iris.kns.gt/api/v1/mensajeria/telefono/timbres/${TIMBRE}/rechazar`);
        expect(atenderPushLlamada(sonando(), { usuarioId: 6, baseUrl: "https://iris.kns.gt", mostrar, quitar })).toBe(true);
        expect(atenderPushLlamada(sonando(), { usuarioId: null, baseUrl: "https://iris.kns.gt", mostrar, quitar })).toBe(true);
        expect(mostrar).toHaveBeenCalledTimes(1);
        expect(atenderPushLlamada(dataLlamada({ timbreId: TIMBRE, estado: "terminado", motivo: "cancelado" }), { usuarioId: 5, baseUrl: "", mostrar, quitar })).toBe(true);
        expect(quitar).toHaveBeenCalledWith(TIMBRE);
        // Otro tipo sigue como un push cualquiera.
        expect(atenderPushLlamada({ tipo: "chat" }, { usuarioId: 5, baseUrl: "", mostrar, quitar })).toBe(false);
    });

    it("el estado de «Recibir llamadas» (ícono + texto + color)", () => {
        const base = { recibir: true, enLinea: true, pushListo: true, mio: mioListo() };
        expect(estadoRecibir({ ...base, guardia: { activa: true, estado: "registrada", motivo: null, venceEn: null } })).toMatchObject({ tono: "success", texto: "Disponible · suena aquí" });
        expect(estadoRecibir({ ...base, guardia: { activa: true, estado: "en_navegador", motivo: null, venceEn: null } })).toMatchObject({ tono: "info" });
        expect(estadoRecibir({ ...base, guardia: { activa: true, estado: "sin_registro", motivo: "credenciales", venceEn: null } })).toMatchObject({
            tono: "warning",
            detalle: "La centralita no aceptó la contraseña de tu extensión. Avisa a tu supervisor.",
        });
        expect(estadoRecibir({ ...base, recibir: false, guardia: null })).toMatchObject({ tono: "neutral", texto: "No recibes llamadas" });
        expect(estadoRecibir({ ...base, pushListo: false, guardia: null })).toMatchObject({ tono: "warning", texto: "Activa las notificaciones" });
    });
});
