import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { defineConfig, devices } from "@playwright/test";

const directorio = path.dirname(fileURLToPath(import.meta.url));

// Pruebas del panel en escritorio (1280 px) y teléfono (390 px), en claro y oscuro. La API se
// simula con page.route (e2e/api-falsa.ts): no hace falta la API Go. El puerto sale de PORT_E2E
// (3503 por omisión). Fuera de CI se reusa el servidor que ya escuche ahí, así que cada agente usa
// el suyo (`PORT_E2E=35<n>`, docs/runbooks/desarrollo.md): si no, corre contra el build de otro.
const puerto = Number(process.env.PORT_E2E ?? 3503);
const baseURL = `http://127.0.0.1:${puerto}`;
const escritorio = { viewport: { width: 1280, height: 800 } };
const telefono = { ...devices["Pixel 7"], viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 };
// La CSP en los otros motores (e2e/csp-navegadores.spec.ts): /campo en WebKit como Mobile Safari en
// un iPhone y el panel en Firefox de escritorio. Solo esa prueba: la suite entera corre en Chromium.
// En CI van en su propio job (web-e2e-navegadores), que instala WebKit y Firefox. En WebKit, con el
// service worker al mando de la página, page.route ya no ve sus peticiones (la API falsa no
// contestaría): ahí se bloquea el service worker. Su registro con la CSP lo prueban todas las e2e de
// campo en Chromium.
const SOLO_CSP = /csp-navegadores\.spec\.ts$/;

export default defineConfig({
    testDir: "e2e",
    fullyParallel: true,
    forbidOnly: Boolean(process.env.CI),
    retries: process.env.CI ? 1 : 0,
    reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
    use: {
        baseURL,
        locale: "es-GT",
        timezoneId: "America/Guatemala",
        trace: "retain-on-failure",
    },
    projects: [
        { name: "escritorio-claro", use: { ...devices["Desktop Chrome"], ...escritorio, colorScheme: "light" } },
        { name: "escritorio-oscuro", use: { ...devices["Desktop Chrome"], ...escritorio, colorScheme: "dark" } },
        { name: "telefono-claro", use: { ...telefono, colorScheme: "light" } },
        { name: "telefono-oscuro", use: { ...telefono, colorScheme: "dark" } },
        { name: "webkit-iphone", testMatch: SOLO_CSP, use: { ...devices["iPhone 15"], colorScheme: "light", serviceWorkers: "block" } },
        { name: "firefox-escritorio", testMatch: SOLO_CSP, use: { ...devices["Desktop Firefox"], ...escritorio, colorScheme: "light" } },
    ],
    webServer: {
        // Con IRIS_E2E_SIN_BUILD=1 reutiliza el build existente (p. ej. en CI tras `pnpm build`).
        command: process.env.IRIS_E2E_SIN_BUILD ? `pnpm exec next start -p ${puerto}` : `pnpm build && pnpm exec next start -p ${puerto}`,
        url: `${baseURL}/entrar`,
        reuseExistingServer: !process.env.CI,
        timeout: 180_000,
        // Ninguna petición debe llegar al proxy: si una ruta no está simulada, falla (502).
        // Con la precarga de producción (IP del socket para X-Forwarded-For), como el Dockerfile.
        // IRIS_BASE_URL = baseURL: el origen de las redirecciones del middleware (nunca el Host del cliente).
        // IRIS_DEMO_UI=1 habilita /demo-ui (prueba de humo de los componentes base, e2e/componentes-base.spec.ts).
        env: { IRIS_API_URL: "http://127.0.0.1:9", IRIS_BASE_URL: baseURL, IRIS_DEMO_UI: "1", NODE_OPTIONS: `--import ${pathToFileURL(path.resolve(directorio, "ip-cliente.mjs")).href}` },
    },
});
