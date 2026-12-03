# apariencia (núcleo)

La apariencia de la instalación: el color principal, el modo predeterminado, la marca, el eslogan y
el logo y el fondo del inicio de sesión. Propia de Iris (decisión del PM, 3 dic 2026), siguiendo el
modelo de Argos (`apariencia.md` v1.0.0 de su lado) adaptado a Iris.

- **Tabla:** `nucleo.apariencia`, una sola fila (`id = 1`, la crea la migración con los valores de
  fábrica). Todo lo que guarda es público: lo lee sin sesión el inicio de sesión.
- **Temas** (`temas.go`): 7 colores, sin color libre: Índigo (de fábrica, `#4F46E5` / `#818CF8`),
  Azul, Violeta, Esmeralda, Naranja, Rosa y Pizarra. Cada uno con su hex claro y oscuro y el de
  hover. `TestTemasContraste` exige 4,5:1 en claro contra `#FFFFFF` (texto blanco sobre el botón y
  el primario como texto) y en oscuro contra `#0B0F1A` (texto sobre el botón y sobre el lienzo), y
  el texto sobre el relleno suave. `TestTemasSinTeal`: ningún tono entre 160° y 200° ni a menos de
  15° del teal. El cian del acento es fijo.
- **Archivos** (`archivo.go`, `svg.go`): el tipo se decide por la firma (PNG, JPEG, WebP; SVG si es
  XML con `<svg`). Logo: PNG o SVG, hasta 512 KB. Fondo: PNG, JPEG, WebP o SVG, hasta 1,5 MB. PNG,
  JPEG y WebP (VP8, VP8L o VP8X, leído del encabezado) hasta 8192 px por lado. El SVG se reescribe
  con una lista permitida de elementos y atributos de dibujo: sin `<script>`, `<foreignObject>`,
  `<style>`, `<image>`, `<a>`, animaciones, manejadores `on*`, `href` que no sea `#id`, escapes CSS,
  DOCTYPE, entidades ni ids repetidos (`id` o `xml:id`); en los valores solo funciones permitidas (`rgb`, `rgba`, `hsl`, `hsla`,
  `calc`, `var`, `min`, `max`, `clamp`, las transformaciones y `url(#id)` interno: fuera
  `image-set`, `cross-fade`, `image(`, `element(`…). Contra la bomba de `<use>`: un `<use>` no puede
  apuntar a algo que contenga otro `<use>` (directo o por lo que referencia) y hay como mucho 64
  (`svg_test.go` prueba los intentos de XSS y la bomba de 10^12). Se guardan en el almacén de
  adjuntos (local o S3) con una clave única por subida, sacada del nombre público
  (`logo-login-<16 hex del sha256>-<8 hex al azar>.svg`): nunca se reutiliza, así que borrar el
  anterior tras el COMMIT no alcanza a una subida simultánea.
- **Casos de uso** (`apariencia.go`), todos con su transacción y auditoría por campo
  (`auditoria.cambios`, entidad `apariencia`; los archivos por su nombre, que lleva la huella):
    - `Ver` (`apariencia.ver`): la apariencia, `fabrica`, `version`, el catálogo `temas[]` y los límites.
    - `Guardar` (`apariencia.editar`): tema, modo, marca (1–60) y eslogan (≤ 120), en una línea; `version` (409).
    - `SubirLogo` / `SubirFondo` (`apariencia.subir_logo` / `.subir_fondo`): multipart, parte `archivo`.
    - `QuitarLogo` / `QuitarFondo` (`apariencia.quitar_logo` / `.quitar_fondo`) y `Restablecer`
      (`apariencia.restablecer`): con `version` (409).
    - Lectura pública (sin sesión, sin auditoría): la fila en una caché del proceso de 30 s que
      cualquier cambio renueva; las lecturas simultáneas con la caché vencida van una sola vez a la base (singleflight).
  Si nada cambia, no sube la versión ni emite. Es de la instalación: exige operar sin límite de
  empresa (`empresas.todas` o una instalación sin empresas). Solo personas. Los permisos que no son
  de ver están en `nucleo.PermisosSensibles` (MFA y re-autenticación en el autologin).
- **Rutas** (`rutas.go`):
    - `GET /api/v1/apariencia/publica` (sin sesión): `paleta {color, claro, claroHover, oscuro,
      oscuroHover}`, `modoPredeterminado`, `marca`, `eslogan`, `logoLogin`, `fondoLogin`, `version`.
      `ETag` del contenido y `Cache-Control: no-cache`; con `If-None-Match` igual, 304.
    - `GET /api/v1/apariencia`, `PUT /api/v1/apariencia` (`Idempotency-Key`).
    - `POST /api/v1/apariencia/logo-login`, `/fondo-login` y sus `/quitar`; `POST /api/v1/apariencia/restablecer`.
    - `GET /api/v1/apariencia/archivos/{nombre}` (sin sesión): `Cache-Control: public,
      max-age=31536000, immutable`, `ETag`, `nosniff` y `Content-Security-Policy` con `sandbox`.
- **Panel:** el servidor web la lee al armar cada página (caché de 30 s) y pone un
  `<style id="apariencia-tema">` que sobrescribe `--iris-primario`, su hover, el relleno suave, el
  degradado y el tinte, en claro y en oscuro; el panel y el inicio de sesión la releen en el
  navegador (304 si no cambió). Si la API falla, queda el índigo de fábrica. El logo en degradado del
  menú no cambia.
- **Emite:** `apariencia.cambiada { campos[] }` (`tema`, `modo_predeterminado`, `marca`, `eslogan`,
  `logo_login`, `fondo_login`; nunca los valores).
- **Consume:** nada.

Pruebas: `IRIS_DB=iris_test_apariencia go test ./internal/nucleo/apariencia/`.
