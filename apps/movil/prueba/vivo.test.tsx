// Datos de Argos en vivo en la app nativa (pedido del PM: «si sincronizo el cliente de Argos, Iris
// también lo debe actualizar en tiempo real en la app»). El flujo `GET /campo/eventos` (en la app,
// `crearVivoCampoFetch` sobre `expo/fetch`; aquí uno falso) solo con la app al frente: al avisar,
// el motor pide `/campo/cambios` al momento y la orden abierta muestra «Datos del cliente
// actualizados» con lo nuevo, sin recargar. En claro y oscuro.
import { ColaPosiciones, TiempoRealCampo, type AbrirVivoCampo, type ClienteCampo, type OyentesVivo } from "@iris/sync";
import { MotorChat } from "@iris/sync/chat";
import { AlmacenChatMemoria, montar, ordenDePrueba, paqueteDePrueba, ServidorChatFalso, TransportePosicionesFalso, vaciarPromesas } from "@iris/sync/pruebas";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { escucharPlano } from "../src/campo/plano";
import { AppCampo, type DependenciasCampo } from "../src/pantallas/AppCampo";
import type { SesionCampo } from "../src/sesion/sesion";
import { abrirCampo, InventarioFalso, LibresFalso, paqueteCon } from "./arnes";
import { clavesMemoria } from "./preparar";
import { TemaDePrueba } from "./raiz";
import { AppState, type AppStateStatus } from "react-native";

jest.mock("expo-camera", () => ({ CameraView: () => null, useCameraPermissions: () => [null, jest.fn()] }));

const CLIENTE: ClienteCampo = {
    id: 101,
    codigo: "C-101",
    nombre: "María Castillo",
    telefono: "5555-1234",
    direccion: "6a avenida 12-34, zona 1",
    lat: 14.64,
    lon: -90.51,
    estado: "activo",
    sincronizadoEn: "2026-10-28T12:00:00Z",
};

describe.each(["light", "dark"] as const)("datos del cliente en vivo (%s)", (esquema) => {
    it("el aviso del servidor trae el nombre nuevo al momento y la orden lo dice; «Entendido» lo quita", async () => {
        const m = await montar({}, false);
        m.transporte.paquete = paqueteCon({ cliente: CLIENTE });
        await m.motor.cargarPaquete("2026-10-28");
        await abrirCampo(m, { esquema, vista: { tipo: "orden", id: 1 } });
        expect(screen.getAllByText("María Castillo").length).toBeGreaterThan(0);
        expect(screen.queryByTestId("campo-datos-cliente")).toBeNull();

        // En Argos se resincronizó el cliente: el siguiente /campo/cambios lo trae.
        m.transporte.cambios = () => ({
            cambios: [{ tipo: "actualizada", ordenId: 1, orden: { ...(paqueteCon({ cliente: { ...CLIENTE, nombre: "María Castillo de León" } })("2026-10-28").ordenes ?? [])[0] ?? ordenDePrueba(1), version: 2 } }],
            cursor: "c2",
            hayMas: false,
        });
        await act(async () => {
            await m.motor.sincronizar();
        });
        expect(screen.getByTestId("campo-datos-cliente")).toBeTruthy();
        expect(screen.getByText("Datos del cliente actualizados")).toBeTruthy();
        expect(screen.getAllByText("María Castillo de León").length).toBeGreaterThan(0);
        await fireEvent.press(screen.getByText("Entendido"));
        expect(screen.queryByTestId("campo-datos-cliente")).toBeNull();
    });
});

type Oyente = (estado: AppStateStatus) => void;

/** AppState simulado: guarda los oyentes y deja cambiar el estado. */
function simularAppState() {
    const oyentes = new Set<Oyente>();
    const espia = jest.spyOn(AppState, "addEventListener").mockImplementation(((evento: string, fn: Oyente) => {
        if (evento === "change") {
            oyentes.add(fn);
        }
        return { remove: () => oyentes.delete(fn) };
    }) as typeof AppState.addEventListener);
    return {
        cambiar: async (estado: AppStateStatus) => {
            await act(async () => {
                for (const fn of [...oyentes]) {
                    fn(estado);
                }
                await vaciarPromesas(20);
            });
        },
        restaurar: () => espia.mockRestore(),
    };
}

/** Flujo falso de `GET /campo/eventos`: cuenta las conexiones y deja avisar. */
function flujoFalso() {
    const abiertos = new Set<OyentesVivo>();
    let aperturas = 0;
    const abrir: AbrirVivoCampo = (oyentes) => {
        aperturas += 1;
        abiertos.add(oyentes);
        queueMicrotask(() => abiertos.has(oyentes) && oyentes.alAbrir());
        return { cerrar: () => abiertos.delete(oyentes) };
    };
    return {
        abrir,
        abiertos: () => abiertos.size,
        aperturas: () => aperturas,
        avisar: () => {
            for (const o of abiertos) {
                o.alAviso();
            }
        },
    };
}

const sesion: SesionCampo = {
    usuarioId: 5,
    nombre: "Téc. Ana",
    correo: "ana@isp.gt",
    empresas: [],
    modoEmpresa: "sin_conector",
    empresaActiva: null,
    verificadoEn: Date.now(),
};

it("la sesión abre un solo flujo con la app al frente, lo cierra en segundo plano y cada aviso pide los cambios", async () => {
    const app = simularAppState();
    try {
        const m = await montar({}, false);
        m.transporte.paquete = (fecha) => ({ ...paqueteDePrueba(fecha), ordenes: [ordenDePrueba(1, { cliente: CLIENTE })] });
        await m.motor.cargarPaquete("2026-10-28");
        const flujo = flujoFalso();
        const vivo = new TiempoRealCampo({ abrir: flujo.abrir, alAviso: () => m.motor.avisoDelServidor() });
        const posiciones = await ColaPosiciones.abrir({ almacen: m.almacen, transporte: new TransportePosicionesFalso(m.reloj), reloj: m.reloj });
        const chat = await MotorChat.abrir({ almacen: new AlmacenChatMemoria(), transporte: new ServidorChatFalso(5), usuarioId: 5, reloj: m.reloj });
        const deps: DependenciasCampo = {
            abrirMotor: async () => ({
                motor: m.motor,
                posiciones,
                inventario: new InventarioFalso(),
                agenda: async () => [],
                libres: new LibresFalso(),
                chat,
                vivo,
                nombre: "iris-campo-5-0.db",
                cerrar: async () => undefined,
                borrar: async () => undefined,
            }),
            gps: { permisos: async () => ({ primerPlano: "concedido", fondo: "concedido" }), pedirPermisos: async () => ({ primerPlano: "concedido", fondo: "concedido" }), iniciar: async () => undefined, detener: async () => undefined, activo: async () => false },
            claves: clavesMemoria(),
            servicios: { tomarFoto: async () => null, posicion: async () => null, enLinea: () => true },
            red: { leer: async () => true, escuchar: () => () => undefined },
            alVolverAlFrente: () => () => undefined,
            alCambiarPlano: escucharPlano,
            cerrarSesionApi: async () => undefined,
            vaciarCacheFotos: jest.fn(),
            olvidarSesionGuardada: jest.fn(),
        };
        await render(
            <TemaDePrueba>
                <AppCampo sesion={sesion} empresa={null} deps={deps} alSalir={jest.fn()} cambiarEmpresa={undefined} />
            </TemaDePrueba>,
        );
        await act(async () => {
            await vaciarPromesas(20);
        });
        expect(flujo.abiertos()).toBe(1);
        expect(vivo.estado).toBe("en_vivo");

        // Argos cambió el cliente: el aviso del servidor hace que el motor pida los cambios ya.
        let pedidas = 0;
        m.transporte.cambios = (cursor) => {
            pedidas += 1;
            return { cambios: [{ tipo: "actualizada", ordenId: 1, orden: ordenDePrueba(1, { version: 2, cliente: { ...CLIENTE, telefono: "5555-9876" } }) }], cursor: `${cursor}+`, hayMas: false };
        };
        await act(async () => {
            flujo.avisar();
            await vaciarPromesas(40);
        });
        expect(pedidas).toBeGreaterThan(0);
        expect(m.motor.obtenerOrden(1)?.cliente?.telefono).toBe("5555-9876");
        expect(m.motor.obtenerOrden(1)?.datosClienteActualizados).toBe(true);

        // Segundo plano: sin conexión abierta; al volver, una (nunca dos).
        await app.cambiar("background");
        expect(flujo.abiertos()).toBe(0);
        await app.cambiar("active");
        expect(flujo.abiertos()).toBe(1);
        expect(flujo.aperturas()).toBe(2);
        m.motor.detener();
        chat.detener();
        vivo.detener();
    } finally {
        app.restaurar();
    }
});
