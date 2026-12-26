import { z } from "zod";

/*
 * Zod 4 prueba si puede compilar sus validadores con `new Function("")` la primera vez que valida
 * un objeto. Con la CSP del panel (`script-src` con nonce, sin 'unsafe-eval') esa prueba es una
 * violación: el navegador la bloquea, la anota en la consola y manda un reporte a /csp-reporte en
 * cada página (lo vieron Chromium, Firefox y WebKit en e2e/csp-navegadores.spec.ts). `jitless` la
 * apaga: Zod valida igual, sin generar código. Se importa desde `instrumentation-client.ts`, que Next
 * corre en el navegador antes que el código de la app (hay módulos que validan al importarse).
 */
z.config({ jitless: true });
