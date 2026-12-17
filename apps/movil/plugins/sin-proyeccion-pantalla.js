// Quita del manifiesto final el servicio de compartir pantalla que declara react-native-webrtc
// (`com.oney.WebRTCModule.MediaProjectionService`, tipo `mediaProjection`): la llamada por la empresa
// solo usa el micrófono. Va en el manifiesto de la app (la mayor prioridad al fusionar), con
// `tools:node="remove"`; el módulo local `llamada-activa` lo pide igual en el suyo.
//
// Uso en app.json: "./plugins/sin-proyeccion-pantalla"
const { AndroidConfig, withAndroidManifest } = require("expo/config-plugins");

const SERVICIO = "com.oney.WebRTCModule.MediaProjectionService";

/** @param {import('expo/config').ExpoConfig} config */
module.exports = function sinProyeccionPantalla(config) {
    return withAndroidManifest(config, (c) => {
        const manifiesto = c.modResults;
        manifiesto.manifest.$["xmlns:tools"] = "http://schemas.android.com/tools";
        const app = AndroidConfig.Manifest.getMainApplicationOrThrow(manifiesto);
        const servicios = (app.service ?? []).filter((s) => s.$["android:name"] !== SERVICIO);
        servicios.push({ $: { "android:name": SERVICIO, "tools:node": "remove" } });
        app.service = servicios;
        return c;
    });
};
