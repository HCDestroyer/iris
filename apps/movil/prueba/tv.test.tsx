// TV del cliente en la app nativa (contrato con Argos 0.17.0 §12.2, B38), espejo de la PWA: el paso
// aparece antes de la firma solo con TV disponible; usuario y contraseña opcionales, la contraseña en un
// campo secreto que entra cifrada a la cola y nunca queda en la pantalla; el bloque «Servicio del
// cliente» con Internet y la TV, «Reintentar TV» con otro usuario y el aviso «Puedes cerrar la orden».
import type { OrdenCampo } from "@iris/sync";
import { montar } from "@iris/sync/pruebas";
import { fireEvent, screen, waitFor } from "@testing-library/react-native";
import { usePreventScreenCapture } from "expo-screen-capture";
import { abrirCampo, paqueteCon, tipos } from "./arnes";

jest.mock("expo-screen-capture", () => ({ usePreventScreenCapture: jest.fn() }));
jest.mock("expo-camera", () => ({ CameraView: () => null, useCameraPermissions: () => [null, jest.fn()] }));
jest.mock("../src/pantallas/orden/LienzoFirma", () => jest.requireActual("./firma-falsa"));

const CONTRASENA = "Tv-Morales-2026";

type TV = NonNullable<OrdenCampo["tv"]>;

const tvBase: TV = {
    disponible: true,
    noDisponible: null,
    entrega: "iris",
    usuario: null,
    conContrasena: false,
    anotadoEn: null,
    mensaje: "no_aplica",
    estado: "ninguna",
    internet: "ninguna",
    intentos: [],
    puedeAnotar: true,
    puedeReintentar: false,
    pedidaAlCerrar: false,
    credencialesDescartadas: false,
    descarteCodigo: null,
};

/** Instalación en sitio, sin checklist pendiente, con un equipo instalado y TV. */
async function conTV(tv: Partial<TV> = {}) {
    const m = await montar();
    m.transporte.paquete = paqueteCon({
        tipo: "instalacion",
        estado: "en_sitio",
        enSitioEn: "2026-10-28T15:00:00Z",
        checklist: [],
        equipos: [{ id: "e1", accion: "instalar", serie: "HWTC1234", mac: null, modelo: "HG8145", condicion: null, unidadId: null } as unknown as NonNullable<OrdenCampo["equipos"]>[number]],
        tv: { ...tvBase, ...tv },
    });
    await m.motor.cargarPaquete("2026-10-28");
    return m;
}

const fallida = (causa: string): Partial<TV> => {
    const actual = {
        id: "0190f000-0000-7000-8000-0000000000aa",
        intento: 1,
        origen: "activacion" as const,
        estado: "fallida" as const,
        usuario: "amorales",
        conContrasena: false,
        aprovisionamientoId: 7001,
        causa,
        causaTexto: "Ese usuario de TV ya lo tiene otro cliente: escribe otro y reintenta",
        codigoNodo: "iptv_usuario_ocupado",
        reintentable: false,
        detalle: null,
        abonadoEstado: null,
        equipos: null,
        creadoEn: "2026-10-28T15:10:00Z",
        actualizadoEn: "2026-10-28T15:12:00Z",
        resueltoEn: "2026-10-28T15:12:00Z",
    };
    return { estado: "fallida", internet: "listo", actual, intentos: [actual], puedeAnotar: false, puedeReintentar: true };
};

afterEach(() => {
    jest.clearAllMocks();
});

describe.each(["light", "dark"] as const)("TV del cliente (%s)", (esquema) => {
    it("va antes de la firma; la contraseña se escribe oculta, entra cifrada a la cola y el formulario se vacía", async () => {
        const m = await conTV();
        await abrirCampo(m, { esquema, vista: { tipo: "orden", id: 1, paso: "tv" } });
        expect(await screen.findByTestId("tv-paso")).toBeTruthy();
        expect(screen.getByTestId("chip-paso-tv")).toBeTruthy();
        expect(usePreventScreenCapture).toHaveBeenCalledWith("tv-cliente");
        const contrasena = screen.getByLabelText("Contraseña de TV (opcional)");
        expect(contrasena.props.secureTextEntry).toBe(true);
        expect(contrasena.props.autoComplete).toBe("off");
        expect(screen.getByTestId("tv-entrega")).toHaveTextContent(/WhatsApp/);

        await fireEvent.changeText(screen.getByLabelText("Usuario de TV (opcional)"), "A.Morales");
        await fireEvent.press(screen.getByTestId("guardar-tv"));
        expect(await screen.findByText("De 4 a 32: minúsculas, números, punto, guion y guion bajo")).toBeTruthy();
        expect(tipos(m)).toEqual([]);

        await fireEvent.changeText(screen.getByLabelText("Usuario de TV (opcional)"), "amorales");
        await fireEvent.changeText(screen.getByLabelText("Contraseña de TV (opcional)"), CONTRASENA);
        await fireEvent.press(screen.getByTestId("guardar-tv"));
        await waitFor(() => expect(tipos(m)).toEqual(["orden.anotar_tv"]));
        expect(m.motor.obtenerEstado().cola[0]?.datos).toEqual({ usuario: "amorales", contrasena: CONTRASENA });
        await waitFor(() => expect(screen.getByLabelText("Contraseña de TV (opcional)").props.value).toBe(""));
        expect(JSON.stringify(screen.toJSON())).not.toContain(CONTRASENA);
        expect(screen.getByTestId("tv-anotada")).toHaveTextContent(/amorales/);
    });

    it("la TV falló: Internet activo, «Reintentar TV» con otro usuario y «Puedes cerrar la orden»", async () => {
        const m = await conTV(fallida("nodo_rechazo"));
        await abrirCampo(m, { esquema, vista: { tipo: "orden", id: 1 } });
        expect(await screen.findByTestId("tv-servicio")).toBeTruthy();
        expect(screen.getByTestId("tv-internet")).toHaveTextContent("Activo");
        expect(screen.getByTestId("tv-estado")).toHaveTextContent("La TV no se activó");
        expect(screen.getByTestId("tv-puedes-cerrar")).toBeTruthy();
        await fireEvent.changeText(screen.getByTestId("tv-otro-usuario"), "amorales2");
        await fireEvent.press(screen.getByTestId("boton-reintentar-tv"));
        await waitFor(() => expect(tipos(m)).toEqual(["orden.reintentar_tv"]));
        expect(m.motor.obtenerEstado().cola[0]?.datos).toEqual({ usuario: "amorales2" });
        await waitFor(() => expect(screen.getByTestId("tv-estado")).toHaveTextContent("Por enviar"));
    });

    it("las credenciales que escribió no se usaron: el aviso, sin nombres de sistemas ni el código", async () => {
        const m = await conTV({ ...fallida("nodo_rechazo"), usuario: "amorales", conContrasena: true, anotadoEn: "2026-10-28T15:05:00Z", credencialesDescartadas: true });
        await abrirCampo(m, { esquema, vista: { tipo: "orden", id: 1 } });
        const avisos = await screen.findAllByTestId("tv-descartadas");
        expect(avisos[0]).toHaveTextContent(/Tus credenciales no se usaron/);
        expect(avisos[0]).toHaveTextContent(/no le des al cliente las que escribiste/);
        expect(JSON.stringify(screen.toJSON())).not.toMatch(/Nodo|Argos|iptv_usuario_ocupado/);
    });

    it("el mensaje no salió: se ve en el bloque y antes de la firma pide entregarlas en persona", async () => {
        const m = await conTV({ estado: "lista", internet: "listo", usuario: "amorales", conContrasena: true, anotadoEn: "2026-10-28T15:05:00Z", mensaje: "fallido" });
        await abrirCampo(m, { esquema, vista: { tipo: "orden", id: 1 } });
        expect(await screen.findByTestId("tv-mensaje-fallido")).toHaveTextContent(/entrégaselos en persona/);
    });

    it("sin TV en el servicio no aparece el paso ni el bloque", async () => {
        const m = await conTV({ disponible: false, noDisponible: "sin_iptv" });
        await abrirCampo(m, { esquema, vista: { tipo: "orden", id: 1 } });
        expect(await screen.findByTestId("avance-orden")).toHaveTextContent(/de 4 pasos/);
        expect(screen.queryByTestId("tv-servicio")).toBeNull();
    });
});
