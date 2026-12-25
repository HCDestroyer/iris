// Cambio de tipo de servicio en la app nativa (contrato con Argos 0.15.1 §13.4, B36), espejo de la PWA:
// el bloque dice qué cambia (sin precios), el técnico elige el router sin señal y la firma lo pide
// mientras falte.
import type { OrdenCampo } from "@iris/sync";
import { montar } from "@iris/sync/pruebas";
import { fireEvent, screen, waitFor } from "@testing-library/react-native";
import { abrirCampo, paqueteCon, tipos } from "./arnes";

jest.mock("expo-screen-capture", () => ({ usePreventScreenCapture: jest.fn() }));
jest.mock("expo-camera", () => ({ CameraView: () => null, useCameraPermissions: () => [null, jest.fn()] }));
jest.mock("../src/pantallas/orden/LienzoFirma", () => jest.requireActual("./firma-falsa"));

type Cambio = NonNullable<OrdenCampo["cambioTipo"]>;

const cambio: Cambio = {
    servicioId: 501,
    tipoActual: "cable",
    componentesActuales: ["cable"],
    planActualNombre: "TV Básica",
    planId: 31,
    planNombre: "TV + Internet 50",
    // El servidor no manda el precio al técnico (ni en el paquete).
    precio: null,
    moneda: null,
    tipoDestino: "mixto",
    componentesDestino: ["internet", "cable"],
    motivo: "agregar_internet",
    motivoTexto: null,
    requiereRouter: true,
    routerId: null,
    routerNombre: "",
    routerActualId: null,
    routerActualNombre: "",
    routers: [
        { id: 77, nombre: "Router Centro", deZona: true },
        { id: 79, nombre: "Router Norte", deZona: false },
    ],
    envio: { estado: "sin_enviar", operacion: null, pendienteId: null, codigo: null, detalle: null },
    version: 1,
};

// La descripción que arma el servidor (campo.descripcionCambio): sin precio.
const DESCRIPCION = "Cambiar el servicio de cable (TV) a internet y cable (TV): plan «TV + Internet 50». Configura el equipo y revisa el router en la orden antes de cerrar.";

async function conCambio(extra: Partial<Cambio> = {}) {
    const m = await montar();
    m.transporte.paquete = paqueteCon({
        tipo: "cambio_tipo",
        estado: "en_sitio",
        enSitioEn: "2026-10-28T15:00:00Z",
        descripcion: DESCRIPCION,
        checklist: [],
        cambioTipo: { ...cambio, ...extra },
    });
    await m.motor.cargarPaquete("2026-10-28");
    return m;
}

describe.each(["light", "dark"] as const)("Cambio de tipo de servicio (%s)", (esquema) => {
    it("dice qué cambia sin el precio y elige el router sin señal", async () => {
        const m = await conCambio();
        await abrirCampo(m, { esquema, vista: { tipo: "orden", id: 1 } });
        expect(await screen.findByTestId("cambio-tipo")).toBeTruthy();
        expect(screen.getByText("Cable (TV)")).toBeTruthy();
        expect(screen.getByText("Internet y cable")).toBeTruthy();
        expect(screen.getByTestId("cambio-tipo-router")).toHaveTextContent("Falta elegirlo");
        expect(JSON.stringify(screen.toJSON())).not.toMatch(/275|GTQ|Argos/);
        await fireEvent.press(screen.getByTestId("router-79"));
        await fireEvent.press(screen.getByTestId("guardar-router-cambio"));
        await waitFor(() => expect(tipos(m)).toEqual(["orden.fijar_router_cambio"]));
        expect(m.motor.obtenerEstado().cola[0]?.datos).toEqual({ routerId: 79 });
        await waitFor(() => expect(screen.getByTestId("cambio-tipo-router")).toHaveTextContent("Router Norte"));
    });

    it("con el router actual del servicio no falta elegirlo", async () => {
        const m = await conCambio({ componentesDestino: ["cable", "iptv"], routerActualId: 78, routerActualNombre: "Router Sur" });
        await abrirCampo(m, { esquema, vista: { tipo: "orden", id: 1 } });
        await waitFor(() => expect(screen.getByTestId("cambio-tipo-router")).toHaveTextContent("Router Sur (el actual)"));
        expect(JSON.stringify(screen.toJSON())).not.toMatch(/275|GTQ|Argos/);
    });
});
