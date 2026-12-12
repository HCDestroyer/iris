// Paso «Claves de los equipos» en la app nativa (contrato con Argos 0.16.0 §14), espejo del de la PWA:
// aparece antes de la firma solo con Argos en 0.16.0, campo secreto (oculto, sin autocompletar ni
// sugerencias, con «Mostrar la clave»), validación espejo del backend, saltar con motivo salvo que la
// empresa lo exija, y sin 0.16.0 el aviso «Las claves no se anotan en la app». Motor real sobre memoria.
import type { OrdenCampo } from "@iris/sync";
import { montar } from "@iris/sync/pruebas";
import { fireEvent, screen, waitFor, within } from "@testing-library/react-native";
import { usePreventScreenCapture } from "expo-screen-capture";
import { abrirCampo, paqueteCon, tipos } from "./arnes";

jest.mock("expo-screen-capture", () => ({ usePreventScreenCapture: jest.fn() }));
jest.mock("expo-camera", () => ({ CameraView: () => null, useCameraPermissions: () => [null, jest.fn()] }));
jest.mock("../src/pantallas/orden/LienzoFirma", () => jest.requireActual("./firma-falsa"));

const CLAVE = "Secreta-Router-77";
const USUARIO = "admin-casa";

type Claves = NonNullable<OrdenCampo["clavesEquipo"]>;

/** Visita en sitio, sin checklist pendiente, con un equipo instalado y el paso de las claves. */
async function conClaves(claves: Partial<Claves> | null = {}) {
    const m = await montar();
    m.transporte.paquete = paqueteCon({
        estado: "en_sitio",
        enSitioEn: "2026-10-28T15:00:00Z",
        checklist: [],
        equipos: [{ id: "e1", accion: "instalar", serie: "HWTC1234", mac: null, modelo: "HG8145", condicion: null, unidadId: null } as unknown as NonNullable<OrdenCampo["equipos"]>[number]],
        ...(claves ? { clavesEquipo: { disponible: true, exigidas: false, equipos: [], ...claves } } : {}),
    });
    await m.motor.cargarPaquete("2026-10-28");
    return m;
}

afterEach(() => {
    jest.clearAllMocks();
});

describe.each(["light", "dark"] as const)("Claves de los equipos (%s)", (esquema) => {
    it("va antes de la firma; la clave se escribe oculta, entra cifrada a la cola y el formulario se vacía", async () => {
        const m = await conClaves();
        await abrirCampo(m, { esquema, vista: { tipo: "orden", id: 1, paso: "claves" } });

        expect(await screen.findByText("Paso 5 de 6", { exact: false })).toBeTruthy();
        expect(screen.getByTestId("chip-paso-claves")).toBeTruthy();
        expect(screen.getByTestId("claves-equipos")).toHaveTextContent(/salta el paso con su motivo/);
        // La pantalla no se deja capturar mientras el formulario está abierto.
        expect(usePreventScreenCapture).toHaveBeenCalledWith("claves-equipos");

        const clave = screen.getByLabelText("Clave");
        expect(clave.props.secureTextEntry).toBe(true);
        expect(clave.props.autoComplete).toBe("off");
        expect(clave.props.autoCorrect).toBe(false);
        expect(clave.props.spellCheck).toBe(false);
        expect(clave.props.importantForAutofill).toBe("no");
        expect(screen.getByLabelText("Usuario (opcional)").props.autoComplete).toBe("off");

        await fireEvent.press(screen.getByRole("radio", { name: "Router del cliente" }));
        // El equipo instalado precarga la serie.
        await fireEvent.press(screen.getByRole("radio", { name: "HG8145 · HWTC1234" }));
        expect(screen.getByLabelText("Número de serie").props.value).toBe("HWTC1234");
        await fireEvent.changeText(screen.getByLabelText("Usuario (opcional)"), USUARIO);
        await fireEvent.changeText(screen.getByLabelText("Clave"), CLAVE);
        // «Mostrar la clave» la deja ver y la vuelve a ocultar.
        await fireEvent.press(screen.getByRole("button", { name: "Mostrar la clave" }));
        expect(screen.getByLabelText("Clave").props.secureTextEntry).toBe(false);
        await fireEvent.press(screen.getByRole("button", { name: "Ocultar la clave" }));
        expect(screen.getByLabelText("Clave").props.secureTextEntry).toBe(true);

        await fireEvent.press(screen.getByTestId("guardar-clave"));
        await waitFor(() => expect(tipos(m)).toEqual(["equipo.anotar_clave"]));
        expect(m.motor.obtenerEstado().cola[0]?.datos).toEqual({ rol: "router_cliente", serie: "HWTC1234", usuario: USUARIO, clave: CLAVE });
        // Vacío y sin la clave en ningún lado de la pantalla; la fila dice el equipo y su estado.
        await waitFor(() => expect(screen.getByLabelText("Clave").props.value).toBe(""));
        expect(screen.getByLabelText("Usuario (opcional)").props.value).toBe("");
        expect(JSON.stringify(screen.toJSON())).not.toContain(CLAVE);
        expect(JSON.stringify(screen.toJSON())).not.toContain(USUARIO);
        const fila = screen.getByTestId("clave-router_cliente");
        expect(fila).toHaveTextContent(/Router del cliente/);
        expect(fila).toHaveTextContent(/HWTC1234/);
        expect(fila).toHaveTextContent(/Con usuario/);
        expect(within(fila).getByTestId("estado-clave-router_cliente")).toHaveTextContent("Se envía al cerrar");
        // Con una clave anotada ya no se ofrece saltar, y el paso queda listo.
        expect(screen.queryByTestId("saltar-claves")).toBeNull();
        expect(screen.getByTestId("estado-paso")).toHaveTextContent("Opcional");
    });

    it("valida como el backend: equipo, serie o MAC, clave de 1 a 128 sin saltos de línea", async () => {
        const m = await conClaves();
        await abrirCampo(m, { esquema, vista: { tipo: "orden", id: 1, paso: "claves" } });
        await fireEvent.press(await screen.findByTestId("guardar-clave"));
        expect(await screen.findByText("Elige qué equipo es")).toBeTruthy();
        expect(screen.getByText("Escribe o escanea la serie")).toBeTruthy();
        expect(screen.getByText("Escribe la clave que dejaste en el equipo")).toBeTruthy();

        await fireEvent.press(screen.getByRole("radio", { name: "ONU" }));
        await fireEvent.press(screen.getByRole("radio", { name: "MAC" }));
        await fireEvent.changeText(screen.getByTestId("clave-mac"), "zz:11");
        await fireEvent.changeText(screen.getByLabelText("Clave"), "con\nsalto");
        await fireEvent.press(screen.getByTestId("guardar-clave"));
        expect(await screen.findByText("MAC no válida (12 dígitos hexadecimales)")).toBeTruthy();
        expect(screen.getByText("Sin saltos de línea ni tabuladores")).toBeTruthy();
        await fireEvent.changeText(screen.getByLabelText("Clave"), "x".repeat(129));
        await fireEvent.press(screen.getByTestId("guardar-clave"));
        expect(await screen.findByText("Máximo 128 caracteres")).toBeTruthy();
        expect(tipos(m)).toEqual([]);

        // Con la MAC buena y sin usuario: la MAC normalizada, sin el campo `usuario`.
        await fireEvent.changeText(screen.getByTestId("clave-mac"), "aa-bb-cc-dd-ee-ff");
        await fireEvent.changeText(screen.getByLabelText("Clave"), CLAVE);
        await fireEvent.press(screen.getByTestId("guardar-clave"));
        await waitFor(() => expect(tipos(m)).toEqual(["equipo.anotar_clave"]));
        expect(m.motor.obtenerEstado().cola[0]?.datos).toEqual({ rol: "onu", mac: "AA:BB:CC:DD:EE:FF", clave: CLAVE });
    });

    it("saltar el paso pide el motivo (y el detalle con «Otro motivo»)", async () => {
        const m = await conClaves();
        await abrirCampo(m, { esquema, vista: { tipo: "orden", id: 1, paso: "claves" } });
        await fireEvent.press(await screen.findByTestId("saltar-claves"));
        const dialogo = await screen.findByTestId("dialogo-saltar-claves");
        await fireEvent.press(within(dialogo).getByTestId("confirmar-saltar-claves"));
        expect(await within(dialogo).findByText("Elige el motivo")).toBeTruthy();
        await fireEvent.press(within(dialogo).getByRole("radio", { name: "Otro motivo" }));
        await fireEvent.press(within(dialogo).getByTestId("confirmar-saltar-claves"));
        expect(await within(dialogo).findByText("Cuenta el motivo")).toBeTruthy();
        await fireEvent.changeText(within(dialogo).getByLabelText("Detalle"), "El cliente no estaba");
        await fireEvent.press(within(dialogo).getByTestId("confirmar-saltar-claves"));
        await waitFor(() => expect(tipos(m)).toEqual(["orden.omitir_claves"]));
        expect(m.motor.obtenerEstado().cola[0]?.datos).toEqual({ motivo: "otro", detalle: "El cliente no estaba" });
        expect(await screen.findByTestId("claves-saltadas")).toHaveTextContent(/Otro motivo: El cliente no estaba/);
    });

    it("si la empresa las exige no se puede saltar y la firma espera una clave", async () => {
        const m = await conClaves({ exigidas: true });
        await abrirCampo(m, { esquema, vista: { tipo: "orden", id: 1, paso: "claves" } });
        expect(await screen.findByTestId("claves-equipos")).toHaveTextContent(/La empresa pide anotar la clave de al menos un equipo/);
        expect(screen.queryByTestId("saltar-claves")).toBeNull();
        expect(screen.getByTestId("estado-paso")).toHaveTextContent("Falta 1");
        await fireEvent.press(screen.getByTestId("chip-paso-cierre"));
        expect(await screen.findByText("Anota la clave de al menos un equipo del cliente.", { exact: false })).toBeTruthy();
    });

    it("sin Argos 0.16.0 no hay paso de claves y el cierre dice «Las claves no se anotan en la app»", async () => {
        const m = await conClaves({ disponible: false });
        await abrirCampo(m, { esquema, vista: { tipo: "orden", id: 1, paso: "cierre" } });
        expect(await screen.findByTestId("claves-no-disponibles")).toHaveTextContent(/Las claves no se anotan en la app.*pásaselos a tu supervisor/);
        expect(screen.getByTestId("claves-no-disponibles")).not.toHaveTextContent(/Argos|Iris/);
        expect(screen.queryByTestId("chip-paso-claves")).toBeNull();
        expect(usePreventScreenCapture).not.toHaveBeenCalled();
    });

    it("sin datos de claves (servidor anterior) la orden sigue con sus 5 pasos", async () => {
        const m = await conClaves(null);
        await abrirCampo(m, { esquema, vista: { tipo: "orden", id: 1, paso: "fotos" } });
        expect(await screen.findByText("Paso 4 de 5", { exact: false })).toBeTruthy();
        expect(screen.queryByTestId("chip-paso-claves")).toBeNull();
        expect(screen.queryByTestId("claves-no-disponibles")).toBeNull();
    });
});
