# Seguridad web (panel, PWA de campo y CI)

Frente de la auditoría de seguridad web e infraestructura (hallazgos M1, M2, M3, B1, B2, B4 y B6).

## Lo que entrego

- **CSP con nonce por petición** (`apps/web/middleware.ts`, `apps/web/lib/seguridad/cabeceras.ts`):
  `script-src 'self' 'nonce-…' 'strict-dynamic'`, `object-src 'none'`, `base-uri 'self'`,
  `form-action 'self'`, `frame-ancestors 'none'`, y en `connect-src`/`img-src`/`frame-src` lo que usa
  la app: la API y sus SSE por el proxy del mismo origen, el WebSocket del teléfono (mismo origen; se
  nombra con `IRIS_BASE_URL`), las teselas de OpenStreetMap y el SDK de Meta de «Conectar con QR»
  (`https://connect.facebook.net`, `https://*.facebook.com`, `https://*.fbcdn.net`). Workers `blob:`
  para MapLibre. Todas las páginas son dinámicas (el layout lee el nonce).
  - **Si una pantalla nueva carga un script, un iframe o llama a otro origen desde el navegador,**
    hay que agregarlo a `politicaContenido` con su prueba (`cabeceras.test.ts`). Un script insertado
    por código de Iris pasa solo (`strict-dynamic`); un `<script>` en línea necesita el nonce
    (`headers().get("x-nonce")` en un Server Component).
  - **Probada en Chromium, Firefox (panel) y WebKit/Mobile Safari (/campo)**
    (`e2e/csp-navegadores.spec.ts`, job de CI `web-e2e-navegadores`). Encontró la prueba de
    `new Function` de Zod 4 (violación en los tres motores): `lib/zod-sin-eval.ts` la apaga.
  - **Reportes:** `report-uri /csp-reporte` y `report-to csp` (`Reporting-Endpoints`); el Route
    Handler registra cada violación en el log sin consulta, fragmento, muestra ni IP, con tope de 60
    por minuto y cuerpo de 16 KB.
- **HSTS** (`max-age=31536000`, sin subdominios) cuando `IRIS_BASE_URL` es https; `IRIS_HSTS=false`
  la apaga. `X-Content-Type-Options: nosniff` en todo.
- **Redirecciones del middleware y `X-Forwarded-Host` hacia la API** salen de `IRIS_BASE_URL`, nunca
  del `Host` ni del `X-Forwarded-Host` del cliente. Sin `IRIS_BASE_URL`, Next devuelve el `Location`
  relativo (Docker y compose con `HOSTNAME=0.0.0.0`); con `-H 127.0.0.1` hace falta `IRIS_BASE_URL`.
- **PWA sin datos tras perder la sesión** (`AlmacenDexie.limpiarBasesDeCampo`, contrato `sync.md` §1):
  401 → se borra de todas las bases lo del servidor, lo sensible y las teselas; la cola queda para su
  dueño. Otra persona entra → lo mismo en las bases ajenas: su cola nunca se borra y sale solo
  cuando vuelve su autor (borrar la cola de otra persona requiere decisión del PM).
- **CI:** todas las acciones fijadas por SHA (lo revisa `scripts/verificar-acciones.sh` en el job
  Infra y en `make lint`); el APK firmado no restaura la caché de pnpm.

## Lo que pido a otros frentes

- **I1 (API):** distinguir en el 401 una sesión revocada de una vencida (p. ej. código
  `sesion_revocada` solo cuando la cookie es de una sesión que se cerró desde el panel). Con eso la PWA
  borraría también la cola del dueño cuando la sesión se revocó (teléfono perdido), como pide B2. Hoy
  las dos responden `no_autenticado` y la PWA conserva la cola (sin datos del servidor ni sensibles).
- **App de Android (`apps/movil`):** adoptar la misma regla de `sync.md` §1 en `AlmacenSqlite`
  (hoy solo olvida lo sensible al perder la sesión o entrar otra persona).
- **Iris Voz (próxima release `voz-v*`):** cambiar los mensajes de `infra/voz/setup-voz.sh` (líneas
  22 y 132) que sugieren `curl | sudo bash` por las tres líneas con `sha256sum -c`. No se cambió aquí
  porque el runbook fija la suma del script publicado en `voz-v0.1.1`.
- **Líder:** revisar en Settings → Secrets que `ANDROID_*` existan solo en el environment
  `android-firma` (B5 de la auditoría, fuera de esta PR).
