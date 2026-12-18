# @iris/sync

Motor de sincronización sin conexión de la app de campo (`contratos/sync.md`). Lo usan la PWA
`/campo` y, en la fase 2, la app de Expo. El núcleo no toca el DOM: persistencia, red y reloj
se inyectan.

## Qué hace

- **Cola local** de las 11 operaciones del §2 con id UUID v7 del teléfono (`uuid7.ts`, sin
  dependencia), `versionBase` (última versión del servidor que veía) y `ocurridoEn` (hora del
  teléfono **sin corregir**: el lote lleva `enviadoEn` con el mismo reloj y la API corrige cada
  hora con `servidorEn − enviadoEn`, I2). `datos` = cuerpo camelCase de la acción del panel sin
  `version` (`DatosPorTipo`, derivado del OpenAPI). Cada acción se guarda en el almacén **antes**
  de aplicarse o enviarse; si la escritura falla, `registrar` lanza y no queda nada.
- **Vista optimista:** la orden cambia al instante (base del servidor + cola aplicada con
  `aplicarOperacion`) y se reconcilia con el `orden { version, estado }` de cada resultado.
- **Lotes** a `POST /sync/lote` en el orden de la cola (100 operaciones y 3,5 MiB por lote; la
  API acepta 200 y 4 MiB), con `dispositivoId`, `plataforma`, `enviadoEn` y el `cursor` propio
  (el de la respuesta se ignora). Un 409 `dispositivo_ajeno` genera otro dispositivo y repite:
  - `aplicada` / `duplicada` → sale de la cola y avanza la base;
  - `rechazada` → queda visible (`estado.rechazos`) hasta que el técnico la **descarte** o la
    **rehaga** (`rehacer`: id nuevo en el mismo lugar de la cola, datos corregidos opcionales);
    retiene solo las siguientes de **su** orden. Lo rechazado después del primer rechazo de la
    misma orden en un lote (`bloqueada_por_rechazo`) vuelve a la cola, detrás, con id nuevo;
  - sin respuesta → sigue pendiente y no se repite en la misma pasada.
- **Conflictos del §3:**
  - `orden_reasignada` / `orden_cancelada` no retienen la cola: la API juzga cada operación (lo
    ya aplicado se conserva; `nota.agregar` y `adjunto.registrar` pasan como evidencia). La
    orden queda marcada (`reasignada`, `cancelada`) y el teléfono ya no acepta otras acciones;
    `descartarOrden` limpia lo que queda.
  - Checklist: gana la marca con `ocurridoEn` más reciente y el historial guarda ambas
    (`fusionarMarca`).
  - `faltan_adjuntos` (`errors[].field` = `adjuntos.firma`, `adjuntos.foto:<código del ítem>`):
    si lo que falta se está subiendo desde el teléfono, el cierre pasa a
    `esperando_adjuntos` y vuelve solo a la cola (id nuevo) cuando termina la subida; si no,
    queda como rechazo. Además `orden.cerrar` no sale mientras haya adjuntos `obligatorio` sin
    subir, y lo que cita un adjunto (`adjunto.registrar`, la marca de un ítem foto, la firma) no
    sale hasta que `POST /adjuntos` creó el id.
  - Material mayor que la existencia: `registrar` devuelve el aviso
    `material_excede_existencia`, la existencia local queda en negativo y la operación se envía.
- **Paquete del día** (`cargarPaquete(fecha)`) y **cambios por cursor** (en cada
  `sincronizar`, página por página). Las órdenes salen en el orden de la ruta publicada
  (`ruta.ordenIds`) o, sin ruta, por cita (`programadaInicio`) y número. Existencias por bodega:
  `material.usar` descuenta de la bodega de su orden (o la única del técnico). El desfase se mide
  con `servidorEn` (paquete y lote) o la cabecera `Date` (cambios).
- **Turno de la agenda:** `estado.turno` = `Paquete.turno` con la `fecha` del paquete
  (`TurnoDelDia`), en `meta` (sobrevive sin señal). Sin `turno` en el paquete queda `null` (ese día
  no trabaja). Si `GET /campo/cambios` llega a traer `turno` (`CambiosConTurno`), lo reemplaza con
  la fecha del paquete; hoy no lo trae. Quien lo usa decide el día (la PWA lo ignora si no es hoy).
- **Formularios y pausa (I2, #29):** `estado.plantillas` = catálogo del paquete (lo reemplaza el
  de cambios). `orden.agregar_formulario` guarda en la operación una copia local de la plantilla
  (`plantilla`, no viaja) y la aplica sin señal: formulario con el id de la operación y sus ítems con
  `formularioId`; si vuelve a la cola con id nuevo, `quitar_formulario` y las marcas que lo citan se
  reescriben. `orden.pausar` / `orden.reanudar` cambian estado, pausa y `tiempoPausadoSeg`
  (`segundosPausada`). El motor rechaza antes de encolar lo que la API rechazaría (`orden_pausada`,
  `orden_no_pausada`, `nota_requerida`, `formulario_*`, `plantilla_desconocida`). Los avisos de
  operaciones aplicadas (`version_anterior`, `pausa_ajustada`) quedan en `estado.avisos` hasta
  `descartarAviso`.
- **Caducidad:** 7 días sin contacto con la API borran lo que vino del servidor (paquete,
  existencias, ruta, turno, plantillas, cursor) y `estado.caducado` pide bajar el paquete. La cola y los adjuntos
  sin subir **nunca** se borran.
- **Adjuntos (I1):** `agregarAdjunto` guarda los bytes y encola `adjunto.registrar` en una sola
  escritura. Alta `POST /adjuntos` (`entidad: "orden"`, `claveChecklist` = código del ítem foto,
  `lat`/`lon`, `tomadoEn` corregido con el desfase; idempotente por id, retoma desde `recibido`)
  y tus 1.0 en partes (256 KiB) con `PATCH /adjuntos/{id}/subida`, guardando el offset tras cada
  parte; tras un corte o un reinicio se reanuda con `HEAD`; un 409 `offset_distinto` sigue desde
  el `Upload-Offset` del servidor; con todo enviado, un `PATCH` vacío en `tamano` confirma (y
  repite el de un 503). 429 y 5xx son temporales; los demás 4xx dejan el adjunto `rechazado` y
  visible: `descartarAdjunto` o `rehacerAdjunto` (id nuevo, mismos bytes, reescribe la cola). Al
  terminar se borran los bytes del teléfono.
- **Bucle** (`iniciar` / `detener`): sincroniza cada 60 s; tras una falla de red o 5xx espera
  `min(5 min, 2 s·2ⁿ)` con jitter (mitad fija, mitad al azar). Una acción nueva no acorta esa
  espera; `establecerConexion(true)` o `reintentarAhora()` sí. Un 401/403 deja
  `conexion: "sin_sesion"` (y un problema de empresa, `"sin_empresa"`) y no acelera.
- **Orden del día** (`compararOrdenesDelDia`): primero la ruta publicada (`ruta.ordenIds` del
  paquete, en su orden), luego la hora de la cita de la agenda (`cita.inicio`, o
  `programadaInicio` sin cita; las sin hora al final) y el número.
- **Aviso en vivo** (`vivo.ts`): `TiempoRealCampo` mantiene un flujo `GET /campo/eventos` (con
  `crearVivoCampoFetch`, que comparte el lector SSE del chat, `abrirFlujoSSE`) solo con la app al
  frente (`alFrente`, `aSegundoPlano`, `detener`): reconecta a los 3 s (el doble tras flujos cortos,
  hasta 5 min), espera el `Retry-After` de un 429/503 y se detiene con 401/403. Cada `cambios` llama
  `motor.avisoDelServidor()`, que despierta la pasada (sin saltarse la espera tras una falla). Al
  traer una orden cuyo cliente, servicio o datos copiados cambiaron (`datosDelClienteCambiaron`), la
  `OrdenVista` lleva `datosClienteActualizados: true` hasta `descartarDatosCliente` (solo en memoria):
  la pantalla muestra «Datos del cliente actualizados». La cola se sigue aplicando encima.
- **Ubicación en vivo** (`ColaPosiciones`, aparte del motor): cola de puntos GPS en la misma base
  (tabla `posiciones` de Dexie v3, clave = hora del punto en ms) y envío en lote a
  `POST /campo/posiciones` (`crearTransportePosicionesApi`, `X-Iris-Canal: campo`, mismo
  `dispositivoId` y la misma `verificarIdentidad` que el motor). `agregar` normaliza el punto
  (6 decimales; sin rumbo `NaN`, velocidad > 150 m/s ni precisión > 100 km), lo guarda primero e
  ignora una hora repetida o de más de 24 h. Tope de 1500 puntos (≈ 25 h a uno por minuto): se
  descartan los más viejos. Lotes de hasta 500, en orden, a lo sumo 6 por minuto (el límite de la
  API); un 429 se espera según `Retry-After` (segundos o fecha HTTP; 30 s si falta) sin descartar
  nada, y ni `reintentarAhora` ni un punto nuevo lo acortan. Lo que la API contesta con 200
  (aceptado, duplicado o descartado por `vieja`/`futura`/`frecuencia`) sale de la cola; un 422
  borra ese lote y lo deja visible (`ultimoError`, `descartadas.invalida`); red y 5xx esperan con
  espera exponencial; 401/403 (`requiere_sesion_campo`, sesión de otra persona) detiene el bucle
  con la cola intacta (`detenida`: hay que volver a entrar); otro 4xx que no se arregla solo (400,
  403 de empresa, 404, 413…) deja el envío en pausa (`pausada`) hasta `reintentarAhora`.
  `detener()` cierra la cola (`cerrada`): `agregar` devuelve `false` hasta `iniciar()`. Estado para React con `suscribir` / `obtenerEstado` (`EstadoPosiciones`).

- **App y pendientes** (`IdentidadApp`, `valorCabeceraApp`, `cabecerasApp`): con
  `crearTransporteApi(cliente, app)`, `crearSubidorApi(cliente, app)` y
  `crearTransportePosicionesApi(cliente, app)` cada petición lleva `X-Iris-App: campo/<versión>
  (<plataforma>)` (`pwa`, `android`, `ios`) y, si `app.pendientes()` devuelve un entero,
  `X-Iris-Pendientes: <n>` (operaciones sin enviar). La API las registra para Administración →
  Actividad de la app y para el canal del historial de accesos (PWA o nativa). Sin `app`, no se
  mandan (la API muestra «versión sin informar»).

## Uso (React)

```ts
import { MotorSync, crearSubidorApi, crearTransporteApi } from "@iris/sync";
import { AlmacenDexie } from "@iris/sync/dexie";

// Cliente openapi-fetch de @iris/contratos con la cookie de sesión + X-CSRF-Token y
// X-Iris-Empresa (PWA y Expo); el transporte agrega X-Iris-Canal: campo.
const cliente = crearClienteIris({ leerEmpresa: () => empresaId });
const motor = await MotorSync.abrir({
    almacen: new AlmacenDexie({ nombre: `iris-campo-${usuarioId}-${empresaId ?? 0}` }),
    transporte: crearTransporteApi(cliente),
    subidor: crearSubidorApi(cliente),
});
motor.iniciar();
window.addEventListener("online", () => motor.establecerConexion(true));
window.addEventListener("offline", () => motor.establecerConexion(false));

// En Expo (apps/movil): SQLite en vez de IndexedDB, y SHA-256 y azar de expo-crypto (Hermes no
// trae crypto.subtle): AlmacenSqlite(await openDatabaseAsync(nombre), { cifrador }), sha256 y generarId.

// En un componente:
const estado = useSyncExternalStore(motor.suscribir, motor.obtenerEstado);
// estado.conexion, estado.pendientes, estado.rechazos, estado.subidas, estado.ordenes…
await motor.registrar("orden.llegar", orden.id, { lat, lon, precision });
```

## Piezas

| Archivo | Qué es |
| --- | --- |
| `motor.ts` | `MotorSync`: cola, lotes, conflictos, paquete, cambios, subidas, bucle y estado |
| `vivo.ts` | `TiempoRealCampo` y `crearVivoCampoFetch`: aviso en vivo de `GET /campo/eventos`; `datosDelClienteCambiaron` |
| `posiciones.ts` | `ColaPosiciones`: ubicación en vivo (cola, tope, límite por minuto, `Retry-After`) |
| `aplicar.ts` | Aplicación optimista pura y regla del checklist |
| `contrato.ts` | Alias de `@iris/contratos` (`Schema<"OrdenCampo">`…) y `DatosPorTipo` derivado de las entradas de cada acción |
| `almacen.ts`, `almacen-memoria.ts`, `almacen-dexie.ts` | Persistencia: interfaz, memoria (pruebas) e IndexedDB (`@iris/sync/dexie`) |
| `almacen-sqlite.ts` | `@iris/sync/sqlite`: `AlmacenSqlite` (cola, órdenes, adjuntos en BLOB, meta y posiciones) sobre una conexión con la forma de `expo-sqlite` (`execAsync`, `runAsync`, `getAllAsync`, `closeAsync`), sin importarlo; una operación a la vez y cada escritura en `BEGIN IMMEDIATE … COMMIT`/`ROLLBACK` |
| `campo/` | `@iris/sync/campo`: reglas y textos que comparten la PWA y la app nativa (acciones por estado, faltantes del cierre, la orden por pasos `pasos.ts`, la vista y las pestañas `vista.ts`, la barra de estado discreta y los contadores de la barra inferior `envio.ts`, el resumen del trabajo y la firma con el cierre encolados juntos `cierre.ts`, «Por recibir», «Mi bodega» y el formulario de recepción `traslados.ts`, esquemas zod, fechas en Guatemala, lector de serie/MAC y el escáner por campo `escaneo.ts` —qué parece cada código, candidatos por objetivo, recuadro, ventana y `SesionEscaneo`—, textos de estados y rechazos) |
| `transporte.ts`, `http.ts` | Interfaces `Transporte` y `Subidor` y su implementación con el cliente `openapi-fetch` (lote, paquete, cambios, alta y tus 1.0); `crearInventarioApi` (traslados por recibir y mi bodega, solo lectura) |
| `reloj.ts`, `uuid7.ts` | Reloj inyectable, espera exponencial con jitter y UUID v7 monótono |
| `pruebas/` | `@iris/sync/pruebas`: reloj manual, transporte y subidor falsos, `TransportePosicionesFalso` (6 lotes/min, 429, duplicadas), fábricas |

Nada del cable se declara a mano: si cambia el OpenAPI, `tsc` marca lo que hay que adaptar. El
modelo local (`modelo.ts`: operación, orden, adjunto y meta guardados) sí es propio del teléfono.

## Claves de los equipos del cliente (contrato argosisp.md 0.16.0 §14)

- `equipo.anotar_clave { rol, serie | mac, usuario?, clave }` y `orden.omitir_claves { motivo, detalle? }` (tipos del
  OpenAPI: `EntradaAnotarClaveEquipo`, `EntradaOmitirClaves`). Bloqueadas con la orden en pausa, como la API.
- **Cifrado en el teléfono:** `equipo.anotar_clave` está en `TIPOS_CIFRADOS` (`sensibles.ts`, la misma lista para `AlmacenDexie` y `AlmacenSqlite`): sus `datos` (clave, usuario,
  serie o MAC) se guardan cifrados con AES-GCM y la llave WebCrypto no exportable de la base (el id de la operación como
  datos asociados), igual que los datos del titular y la clave Wi-Fi. Salen de la cola al quedar `aplicada` o `duplicada`,
  y `olvidarSensibles` los borra al cerrar la sesión (la clave sin enviar se pierde: se anota en Argos). Vive a lo más
  7 días (`VIGENCIA_SENSIBLES_MS`). `AlmacenSqlite` (app de Android) cifra los mismos tipos con su `CifradorSqlite` (abajo).
- **Cifrado en `AlmacenSqlite`:** `new AlmacenSqlite(db, { cifrador })`. Al escribir, una operación de `TIPOS_CIFRADOS` se
  guarda sin `datos` y con `datosCifrados` (AES-GCM de 256 bits, IV al azar de 12 bytes, etiqueta de 16, el id de la
  operación como datos asociados: una fila no se puede pegar en otra); el resto de la fila (tipo, orden, estado) queda
  legible para ordenar y mostrar «Por enviar». Se cifra antes del `BEGIN`: si falla no se guarda nada. Al `cargar` se
  descifra en memoria; lo ilegible (llave olvidada o fila tocada), lo que una versión anterior guardó en claro y lo de
  más de 7 días se borra (`borradasPorSeguridad()`, la app avisa con `TEXTO_SENSIBLES_BORRADAS`). `olvidarSensibles()`
  borra esas filas (con su `COMMIT`) y después la llave (`cifrador.olvidar`, aparte: si falla, el cierre sigue); desde ahí
  el almacén ya no guarda ninguna operación sensible (un lote fallido que cuenta su intento no la devuelve al archivo). Sin cifrador (la tarea del GPS, que solo escribe posiciones) se niega
  a guardar o cargar una operación sensible. `PRAGMA secure_delete = ON`: lo borrado no queda en las páginas libres.
  El cifrador de la app está en `apps/movil/src/campo/cifrador.ts` (llave en el llavero del sistema).
- **Vista optimista sin la clave:** `aplicarOperacion` agrega a `orden.clavesEquipo.equipos` solo `rol`, serie o MAC
  (normalizada con `normalizarMac`), `conUsuario` y `estado: por_enviar`; reemplaza la del mismo rol que esperaba el cierre.
  `orden.omitir_claves` fija `omision`.
- **Paso «Claves de los equipos»** (`campo/pasos.ts`): `pasosDe(orden)` lo agrega antes de la firma solo con
  `clavesEquipo.disponible` (Argos en 0.16.0); `faltanClaves` pide anotar al menos una o saltar con motivo (con `exigidas`,
  al menos una). `vecinosPaso`, `estadoIslaPasos` y `volverDelCierre` reciben los pasos de la orden.

## Recepción de traslados (`traslado.recibir`)

`motor.recibirTraslado({ trasladoId, firma, lineas? })` guarda la firma PNG (adjunto de la entidad
`traslado`) y encola la operación en una escritura. En la cola va agrupada por traslado con la
clave negativa `grupoTraslado(id)` = `-trasladoId` (como `grupoDe` en la API), nunca con una orden
ni con `0`: su espera propia (`traslado_sin_confirmar`, `recepcion_en_envio`) y sus rechazos solo
detienen lo que sigue de ese traslado. En el lote viaja sin `ordenId` ni `versionBase`. Si el alta
de la firma responde 404 (el traslado aún no llega a Iris), la firma espera con espera
exponencial y se reintenta (el bucle despierta al vencer); pasadas 24 h queda rechazada. El estado
expone `recepciones` (las de la cola).

## Eventos

No emite ni consume eventos del catálogo: habla con la API por HTTP. Hacia la interfaz expone
`suscribir(oyente)` con la instantánea `EstadoSync`.

## Dependencias

- `dexie` (solo `@iris/sync/dexie`): IndexedDB con transacciones y versiones de esquema,
  según el brief de I4.
- `fake-indexeddb` (desarrollo): IndexedDB completo en Node para probar el adaptador de Dexie.
- `@iris/contratos` (del monorepo): tipos y cliente del OpenAPI.
- `zod` (solo `@iris/sync/campo`, ya en el monorepo): los esquemas de los formularios de campo,
  movidos desde `apps/web/lib/campo` para que la app de Expo valide igual.

## Pruebas

`pnpm --filter @iris/sync test` (Vitest, sin red ni tiempo real): UUID v7, persistencia antes
de enviar, lotes con duplicados y sin respuesta, rechazo que retiene solo su orden, cada regla
del §3, desfase de reloj, espera exponencial con reloj manual, paquete, cambios por cursor,
caducidad, subida con corte y reanudación, cerrar esperando adjuntos, Dexie sobre
`fake-indexeddb`; `motor-contrato.test.ts` (forma de I2/I1: `bloqueada_por_rechazo`,
`dispositivo_ajeno`, tope de bytes, claves de `faltan_adjuntos`, alta con `claveChecklist`,
`offset_distinto`, adjunto rechazado), `posiciones.test.ts` (persistir antes de enviar, sin
señal y reinicio, 6 lotes por minuto sin llegar al 429, 429 con `Retry-After`, tope, 24 h, 422,
bucle con espera y sesión, aislamiento por usuario y empresa en IndexedDB y migración a v3) y
`http.test.ts` (transporte real con respuestas tipadas del OpenAPI) y `almacen-sqlite.test.ts`
(adaptador SQLite sobre `node:sqlite`: reabrir el archivo, orden de la cola, `ROLLBACK`,
escrituras concurrentes sin intercalarse y motor + posiciones de punta a punta).

## Chat interno (`@iris/sync/chat`)

`MotorChat` (`contratos/chat.md` §5), compartido por la PWA y la app nativa:

- **Cola de salida** (`SalidaChat`): cada mensaje con id uuid v7 y `creado_en` al escribirlo, guardado
  antes de mostrarse («enviando» / «se envía al tener señal»); sale uno a uno en orden de creación.
  201/200 lo reemplaza por el del servidor (con `seq`). No reintenta 403, 404, 409 ni 422 («no
  enviado», con `reintentar` — id nuevo si el id ya se usó — o `descartar`); 429 espera `Retry-After`;
  5xx y sin red, espera exponencial con el mismo id; 401 detiene todo. Eliminar se encola igual
  (15 min por `enviado_en`); un 422 `plazo_vencido` avisa y deja el mensaje.
- **Fotos:** alta `POST /adjuntos` (`chat_conversacion`), el mensaje con `adjunto_id` y luego la
  subida tus; los bytes se borran al terminar.
- **Caché** de conversaciones y mensajes (los últimos 300 por conversación), ordenados por `seq`;
  todo se aplica por id. `olvidarCache` (cerrar sesión, «¿No eres tú?») y el 410 la borran; la cola
  queda.
- **Tiempo real** solo en primer plano (`primerPlano` / `segundoPlano`): flujo SSE si se da
  `abrirFlujo` (al cerrarse, un sondeo pone al día y descubre 410/401/403; fallas seguidas → sondeo con
  espera) o sondeo de `/cambios` cada 12 s. Nunca dos flujos a la vez.
- Lógica de pantalla en `chat/vista.ts` (horas en Guatemala, separadores, «visto», vista previa,
  enlaces seguros en texto plano). Nunca registra el texto de un mensaje.
