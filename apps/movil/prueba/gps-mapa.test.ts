// La lectura suelta del GPS (`posicionSiPermitida`): con la ubicación del teléfono apagada, la del mapa
// (que lee sola) no puede sacar el cuadro de Android para encenderla; la de una acción sí.
import * as Location from "expo-location";
import { posicionSiPermitida } from "../src/campo/gps-nativo";

jest.mock("expo-location", () => ({
    Accuracy: { High: 4 },
    getForegroundPermissionsAsync: jest.fn(async () => ({ granted: true })),
    getLastKnownPositionAsync: jest.fn(async () => null),
    getCurrentPositionAsync: jest.fn(async () => ({ coords: { latitude: 14.6, longitude: -90.5, accuracy: 9 } })),
}));

const leer = Location.getCurrentPositionAsync as jest.Mock;
beforeEach(() => leer.mockClear());

describe("lectura suelta del GPS", () => {
    it("la del mapa va con `mayShowUserSettingsDialog: false`", async () => {
        await expect(posicionSiPermitida(undefined, { sinDialogo: true })).resolves.toEqual({ lat: 14.6, lon: -90.5, precision: 9 });
        expect(leer).toHaveBeenCalledWith(expect.objectContaining({ mayShowUserSettingsDialog: false }));
    });

    it("la de una acción del técnico sí puede mostrarlo", async () => {
        await posicionSiPermitida();
        expect(leer).toHaveBeenCalledWith(expect.objectContaining({ mayShowUserSettingsDialog: true }));
    });

    it("si la ubicación está apagada y el sistema rechaza, no hay punto", async () => {
        leer.mockRejectedValueOnce(new Error("Location services are disabled"));
        await expect(posicionSiPermitida(undefined, { sinDialogo: true })).resolves.toBeNull();
    });
});
