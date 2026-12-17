// Pantalla de inicio de Android con el logo de Iris, sin `expo-splash-screen`: en el SDK 58 la clave
// `splash` de app.json ya no existe y la plantilla de prebuild deja como fondo de la ventana la imagen
// de ejemplo de Expo (una cuadrícula gris estirada). Este plugin la cambia por:
//   - `drawable-xxxhdpi/splashscreen_logo.png` ← `assets/splash-icon.png` (lo genera
//     `scripts/generar-iconos.js`; logo de 128 dp centrado) y borra las copias de la plantilla en las
//     otras densidades (Android escala la de xxxhdpi);
//   - `drawable/splashscreen.xml`: el color de fondo con el logo centrado, sin estirar (Android ≤ 11);
//   - `splashscreen_background`: el lienzo de la app, `--iris-fondo` (#F4F6FB en claro, #0B0F1A en
//     oscuro, en `values-night`);
//   - en `Theme.App.SplashScreen`, la ventana con ese drawable y, en Android 12+, el fondo y el ícono
//     de la pantalla de inicio del sistema.
// La plantilla ya pone `Theme.App.SplashScreen` en MainActivity y vuelve a `AppTheme` en `onCreate`.
//
// Uso en app.json: ["./plugins/splash-android", { "imagen": "./assets/splash-icon.png",
//   "fondo": "#F4F6FB", "fondoOscuro": "#0B0F1A" }]
const fs = require("node:fs");
const path = require("node:path");
const { AndroidConfig, withAndroidColors, withAndroidColorsNight, withAndroidStyles, withDangerousMod } = require("expo/config-plugins");

const COLOR = "splashscreen_background";
const DENSIDADES = ["mdpi", "hdpi", "xhdpi", "xxhdpi", "xxxhdpi"];
const LAYER_LIST = `<?xml version="1.0" encoding="utf-8"?>
<!-- Generado por apps/movil/plugins/splash-android.js -->
<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
  <item android:drawable="@color/${COLOR}"/>
  <item>
    <bitmap android:gravity="center" android:src="@drawable/splashscreen_logo"/>
  </item>
</layer-list>
`;

function color(config, nombre, valor) {
    return AndroidConfig.Colors.assignColorValue(config, { name: nombre, value: valor });
}

/** @type {import('expo/config-plugins').ConfigPlugin<{ imagen: string, fondo: string, fondoOscuro: string }>} */
module.exports = function conSplashAndroid(config, { imagen, fondo, fondoOscuro }) {
    if (!imagen || !fondo || !fondoOscuro) {
        throw new Error("splash-android: faltan «imagen», «fondo» o «fondoOscuro».");
    }
    config = withAndroidColors(config, (c) => {
        c.modResults = color(c.modResults, COLOR, fondo);
        return c;
    });
    config = withAndroidColorsNight(config, (c) => {
        c.modResults = color(c.modResults, COLOR, fondoOscuro);
        return c;
    });
    config = withAndroidStyles(config, (c) => {
        const tema = { name: "Theme.App.SplashScreen", parent: "AppTheme" };
        const items = [
            ["android:windowBackground", "@drawable/splashscreen"],
            ["android:windowSplashScreenBackground", `@color/${COLOR}`],
            ["android:windowSplashScreenAnimatedIcon", "@drawable/splashscreen_logo"],
        ];
        for (const [nombre, valor] of items) {
            c.modResults = AndroidConfig.Styles.assignStylesValue(c.modResults, {
                add: true,
                parent: tema,
                name: nombre,
                value: valor,
                ...(nombre.startsWith("android:windowSplashScreen") ? { targetApi: "31" } : {}),
            });
        }
        return c;
    });
    return withDangerousMod(config, [
        "android",
        async (c) => {
            const res = path.join(c.modRequest.platformProjectRoot, "app/src/main/res");
            for (const d of DENSIDADES) {
                fs.rmSync(path.join(res, `drawable-${d}`, "splashscreen_logo.png"), { force: true });
            }
            const destino = path.join(res, "drawable-xxxhdpi");
            fs.mkdirSync(destino, { recursive: true });
            fs.copyFileSync(path.resolve(c.modRequest.projectRoot, imagen), path.join(destino, "splashscreen_logo.png"));
            fs.mkdirSync(path.join(res, "drawable"), { recursive: true });
            fs.writeFileSync(path.join(res, "drawable", "splashscreen.xml"), LAYER_LIST);
            return c;
        },
    ]);
};
