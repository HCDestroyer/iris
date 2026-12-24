// Las calles que guardó el mapa dicen por dónde anduvo el técnico: con la app entera (`<App />`), no
// quedan cuando se pide entrar sin una sesión que valga ni pasan a otra persona; y siguen ahí mientras
// la sesión guardada pueda volver a abrir.
import { ColaPosiciones } from "@iris/sync";
import { MotorChat } from "@iris/sync/chat";
import { AlmacenChatMemoria, montar, ServidorChatFalso, TransportePosicionesFalso } from "@iris/sync/pruebas";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import App from "../src/App";
import { CLAVE_MAPA_DE, mapaDe, olvidarMapaSinSesion, vaciarCacheMapa } from "../src/campo/mapa-cache";
import { abrirMotor } from "../src/campo/motor";
import { configurarEntorno, entorno } from "../src/entorno";
import { CLAVE_CSRF, guardarSesion, recordarUsuario, sesionDesdeYo } from "../src/sesion/sesion";
import { ApiFalsa, problema, yo } from "./api-falsa";
import { InventarioFalso, LibresFalso } from "./arnes";
import { mapa, reiniciarMapa } from "./mapa-falso";
import { clavesMemoria, secretoMemoria } from "./preparar";

jest.mock("../src/global.css", () => ({}));
jest.mock("expo-camera", () => ({ CameraView: () => null, useCameraPermissions: () => [null, jest.fn()] }));
jest.mock("expo-network", () => ({
    getNetworkStateAsync: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })),
    addNetworkStateListener: jest.fn(() => ({ remove: () => undefined })),
}));
jest.mock("../src/campo/foto", () => ({ ...jest.requireActual<object>("../src/campo/foto"), vaciarCacheFotos: jest.fn() }));
jest.mock("../src/push", () => ({ pushNativo: () => undefined }));
jest.mock("../src/campo/gps-nativo", () => ({
    gpsNativo: { permisos: async () => ({ primerPlano: "negado", fondo: "negado" }), pedirPermisos: async () => ({ primerPlano: "negado", fondo: "negado" }), iniciar: async () => undefined, detener: async () => undefined, activo: async () => false },
    posicionSiPermitida: async () => null,
    ubicacionPermitida: async () => false,
}));
jest.mock("../src/campo/motor", () => ({ abrirMotor: jest.fn(), borrarBase: jest.fn(), borrarCachesChat: jest.fn(async () => undefined), olvidarSensiblesDeTodas: jest.fn(async () => undefined) }));

const HORA = 60 * 60 * 1000;
const dueno = () => entorno().claves.leer(CLAVE_MAPA_DE);
const guardar = (horas: number, id = 5) => guardarSesion(sesionDesdeYo(yo(id), Date.now() - horas * HORA));
const pideEntrar = () => screen.findByRole("header", { name: /Iris Campo|Hola/ });

function api(responder: () => ReturnType<typeof problema>) {
    return new ApiFalsa().en("GET", "/api/v1/yo", responder).instalar();
}

beforeEach(async () => {
    reiniciarMapa();
    configurarEntorno({ ...entorno(), claves: clavesMemoria(), secreto: secretoMemoria() });
    await entorno().secreto.escribir(CLAVE_CSRF, "csrf");
    const m = await montar();
    const posiciones = await ColaPosiciones.abrir({ almacen: m.almacen, transporte: new TransportePosicionesFalso(m.reloj), reloj: m.reloj });
    const chat = await MotorChat.abrir({ almacen: new AlmacenChatMemoria(), transporte: new ServidorChatFalso(5), usuarioId: 5, reloj: m.reloj });
    (abrirMotor as jest.Mock).mockImplementation(async (_clave: unknown, alSesionAjena: () => void) => {
        perder = alSesionAjena;
        const almacen = { cerrar: async () => undefined, olvidarSensibles: async () => undefined, borradasPorSeguridad: () => 0 };
        return { motor: m.motor, posiciones, almacen, nombre: "x.db", inventario: new InventarioFalso(), agenda: async () => [], libres: new LibresFalso(), historial: undefined, chat, telefono: undefined, vivo: null };
    });
});
/** El motor avisa que la sesión del teléfono ya no es la suya: `alSalir("expirada")`. */
let perder: () => void = () => undefined;

describe("las calles guardadas y la sesión", () => {
    it("vence con la app abierta: al pedir entrar ya no están", async () => {
        guardar(1);
        api(() => ({ status: 200, cuerpo: yo(5) }));
        await render(<App />);
        await screen.findByTestId("mosaico-ruta");
        await waitFor(() => expect(dueno()).toBe("5"));
        expect(mapa.borrados).toBe(0);
        await act(async () => perder());
        await pideEntrar();
        await waitFor(() => expect(mapa.borrados).toBe(1));
        expect(dueno()).toBeNull();
    });

    it("se descubre vencida al abrir (401): se borran", async () => {
        guardar(1);
        await mapaDe(5);
        api(() => problema(401, "no_autenticado"));
        await render(<App />);
        await pideEntrar();
        await waitFor(() => expect(mapa.borrados).toBe(1));
        expect(dueno()).toBeNull();
    });

    it("la guardada tiene más de 7 días y no hay señal: se borran", async () => {
        guardar(8 * 24);
        await mapaDe(5);
        api(() => problema(500, "x")).sinRed = true;
        await render(<App />);
        await pideEntrar();
        await waitFor(() => expect(mapa.borrados).toBe(1));
    });

    it("sin señal y con la guardada de ayer: es del mismo técnico, siguen", async () => {
        guardar(20);
        await mapaDe(5);
        api(() => problema(500, "x")).sinRed = true;
        await render(<App />);
        await pideEntrar();
        await act(async () => undefined);
        expect(mapa.borrados).toBe(0);
        expect(dueno()).toBe("5");
    });

    it("el servidor falla al abrir (500): la sesión puede seguir valiendo, siguen", async () => {
        guardar(1);
        await mapaDe(5);
        api(() => problema(500, "interno"));
        await render(<App />);
        await pideEntrar();
        await act(async () => undefined);
        expect(mapa.borrados).toBe(0);
        expect(dueno()).toBe("5");
    });

    it("«¿No eres tú?» sin sesión en el teléfono: si no se pudieron borrar antes, lo vuelve a intentar", async () => {
        recordarUsuario({ nombre: "Ana", correo: "ana@isp.gt" });
        await mapaDe(5);
        await entorno().secreto.borrar(CLAVE_CSRF);
        mapa.borrar = () => Promise.reject(new Error("ocupado"));
        api(() => problema(401, "no_autenticado"));
        await render(<App />);
        await waitFor(() => expect(mapa.borrados).toBe(1));
        expect(dueno()).toBe("5");
        mapa.borrar = async () => undefined;
        await fireEvent.press(await screen.findByRole("button", { name: /No eres tú/ }));
        await waitFor(() => expect(mapa.borrados).toBe(2));
        await waitFor(() => expect(dueno()).toBeNull());
    });

    it("entra otra persona y quedaron las de la anterior: se borran antes de ser suyas", async () => {
        guardar(1, 5);
        await mapaDe(99);
        api(() => ({ status: 200, cuerpo: yo(5) }));
        await render(<App />);
        await screen.findByTestId("mosaico-ruta");
        await waitFor(() => expect(dueno()).toBe("5"));
        expect(mapa.borrados).toBe(1);
    });

    it.each(["escribir", "leer"] as const)("si el teléfono falla una vez al %s, no lanza y el siguiente cierre sí borra", async (que) => {
        const { claves } = entorno();
        jest.spyOn(claves, que).mockImplementationOnce(() => {
            throw new Error("database is locked");
        });
        await expect(que === "escribir" ? mapaDe(5) : olvidarMapaSinSesion()).resolves.toBeUndefined();
        await expect(vaciarCacheMapa()).resolves.toBeUndefined();
        expect(mapa.borrados).toBe(1);
        // Y la marca vuelve a funcionar para quien entre.
        await mapaDe(5);
        expect(dueno()).toBe("5");
    });

    it("sin poder borrar, la marca sigue siendo de la otra persona; y un borrado lento no quita la del que entra", async () => {
        await mapaDe(99);
        mapa.borrar = () => Promise.reject(new Error("ocupado"));
        await mapaDe(5);
        expect(dueno()).toBe("99");
        let terminar: () => void = () => undefined;
        mapa.borrar = () => new Promise((listo) => (terminar = () => listo()));
        const borrando = vaciarCacheMapa();
        const entrando = mapaDe(5);
        await waitFor(() => expect(mapa.borrados).toBe(2));
        terminar();
        await borrando;
        await entrando;
        expect(dueno()).toBe("5");
    });
});
