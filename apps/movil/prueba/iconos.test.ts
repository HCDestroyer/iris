// El ícono, el ícono adaptable, el splash y el ícono de notificación (`assets/`, de
// `scripts/generar-iconos.js`) existen, tienen el tamaño que pide Android y app.json los usa: sin ellos
// el APK sale con el ícono genérico de Expo y la cuadrícula gris de la plantilla en el arranque.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CLARO, OSCURO } from "../src/tema/tokens";

const raiz = join(__dirname, "..");

/** Ancho, alto y si lleva canal alfa, del encabezado IHDR del PNG. */
function png(ruta: string) {
    const b = readFileSync(join(raiz, ruta));
    expect(b.subarray(1, 4).toString("latin1")).toBe("PNG");
    const tipoColor = b[25];
    return { ancho: b.readUInt32BE(16), alto: b.readUInt32BE(20), alfa: tipoColor === 4 || tipoColor === 6 };
}

interface AppJson {
    expo: {
        icon: string;
        android: { adaptiveIcon: { foregroundImage: string; backgroundImage: string; monochromeImage: string } };
        plugins: (string | [string, Record<string, string>])[];
    };
}

const app = (JSON.parse(readFileSync(join(raiz, "app.json"), "utf8")) as AppJson).expo;
const plugin = (nombre: string) => {
    const p = app.plugins.find((x) => Array.isArray(x) && x[0] === nombre);
    if (!Array.isArray(p)) throw new Error(`falta el plugin ${nombre}`);
    return p[1];
};

describe("ícono y splash de la app", () => {
    it("el ícono es de 1024 px sin transparencia (iOS y Android antiguo le ponen su máscara)", () => {
        expect(png(app.icon)).toEqual({ ancho: 1024, alto: 1024, alfa: false });
    });

    it("el adaptable lleva primer plano transparente, fondo de marca y monocromo de 1024 px", () => {
        const { foregroundImage, backgroundImage, monochromeImage } = app.android.adaptiveIcon;
        expect(png(foregroundImage)).toEqual({ ancho: 1024, alto: 1024, alfa: true });
        expect(png(backgroundImage)).toMatchObject({ ancho: 1024, alto: 1024 });
        expect(png(monochromeImage)).toEqual({ ancho: 1024, alto: 1024, alfa: true });
    });

    it("la notificación es de 96 px y transparente (Android solo usa el alfa)", () => {
        expect(png(plugin("expo-notifications").icon ?? "")).toEqual({ ancho: 96, alto: 96, alfa: true });
    });

    it("el splash usa el logo y el lienzo de la app en claro y oscuro", () => {
        const splash = plugin("./plugins/splash-android");
        expect(png(splash.imagen ?? "")).toEqual({ ancho: 1024, alto: 1024, alfa: true });
        expect(splash.fondo?.toLowerCase()).toBe(CLARO.fondoSuave.toLowerCase());
        expect(splash.fondoOscuro?.toLowerCase()).toBe(OSCURO.fondoSuave.toLowerCase());
        expect(existsSync(join(raiz, "plugins/splash-android.js"))).toBe(true);
    });
});
