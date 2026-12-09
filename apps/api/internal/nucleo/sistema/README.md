# sistema

Salud de la instalación de Iris y su uso de almacenamiento, con el modelo de Argos (`salud.md`
v1.1.0) adaptado a Iris. Es de la instalación: no depende de la empresa activa. Por defecto solo
`admin` (`sistema.ver_salud`, `sistema.ver_almacenamiento`, `sistema.recalcular_almacenamiento`).
Además del permiso, exigen operar en todas las empresas (`empresas.todas`, o una instalación sin
empresas): son datos de toda la instalación (403 si no). Ningún detalle lleva secretos, hosts
internos ni rutas del servidor. El disco y `/proc` se leen sin colgarse (`sinColgarse`: su gorrutina
con un `select` sobre el plazo, y a lo más una lectura en vuelo por ruta; si la anterior sigue
colgada, «Sin respuesta del disco»).

- **Salud** (`salud.go`, `GET /api/v1/sistema/salud`, sin caché ni auditoría por lectura): chequeos
  en paralelo, 1 s cada uno; lo que no responde sale `caido` o `desconocido`, nunca un 500.
    - Núcleo: `api` (versión, commit, encendida), `postgres` (ámbar ≥ 500 ms o ≥ 80 % de conexiones;
      rojo sin respuesta), `redis` (PING; ámbar ≥ 200 ms; sin `IRIS_REDIS_URL`, desconocido).
    - Colas y eventos: cada cola de River, de los schemas `river` y `river_mensajeria` (`cola:<nombre>`: ámbar ≥ 1 fallido en la hora o ≥ 500
      esperando; rojo ≥ 50 o ≥ 5000) y el `outbox` (el pendiente más viejo: ámbar ≥ 60 s, rojo ≥ 10 min).
    - Servicios: `worker` (latido: la última corrida del relevo del outbox, que corre cada
      `IRIS_RELAY_INTERVALO`; ámbar a 24 intervalos o 2 min, rojo a 60 o 5 min; el reporte de colas de
      River solo de respaldo, a lo más ámbar), `mensajeria` (su `/api/v1/salud`) y `turn` (solo con el teléfono
      encendido en alguna empresa; el estado del relevo lo informa la mensajería en su `/salud`).
    - Procesos: tareas programadas clave (`cron:<kind>`: SLA, mantenimiento de la bandeja, purga de
      idempotencia y el cálculo de almacenamiento; ámbar si su última corrida correcta es más vieja de
      lo esperado) y `respaldos` (`nucleo.respaldos`, que anotan `infra/respaldo/respaldar.sh` y
      `irisctl backup`; ámbar ≥ 26 h, rojo ≥ 72 h o ninguno).
    - Servidor: `cpu` (carga de 5 min por núcleo: ámbar ≥ 1,5, rojo ≥ 3), `memoria` (ámbar ≥ 90 %,
      rojo ≥ 97 %) y `disco` (`IRIS_SISTEMA_DISCO_DATOS`; ámbar ≥ 80 %, rojo ≥ 95 %).
    - General: `caido` si cae `api`, `postgres` o `redis`; `degradado` si otro está ámbar o rojo.
- **Almacenamiento** (`almacenamiento.go`): `GET /api/v1/sistema/almacenamiento` devuelve el último
  cálculo y el historial; `POST /api/v1/sistema/almacenamiento/recalcular` mide con 15 s y el job
  diario de River (`nucleo.almacenamiento_calcular`) con 5 min. Mide volúmenes (datos y base),
  adjuntos completos por entidad y tipo (tamaño, número, 30 días y el más grande) más lo que de verdad
  hay en el almacén (MinIO o la carpeta: `adjuntos.Recorredor`), la base (tamaño, por schema, 10
  tablas mayores) y Redis (memoria usada y pico). Lo que no alcanza queda `parcial` (`faltaron`).
  Uno a la vez por un candado de sesión de Postgres (409 `calculo_en_curso`); desde el botón, como
  mucho uno cada 2 min (429 `recalculo_reciente` con `Retry-After`). El cálculo nunca espera más
  allá de su plazo (una parte colgada queda en `faltaron` y el candado se suelta). El historial
  guarda los últimos 90 cálculos (el job diario purga los más viejos). Los adjuntos nunca se borran.
- **Actividad reciente** (`actividad.go`, `GET /api/v1/actividad`, permiso `actividad.ver`: `admin` y
  `supervisor`): qué se hizo en la empresa activa, del más reciente al más antiguo, leído de
  `auditoria.acciones` (actor, canal, acción, entidad y resultado `ok` o `error`; nunca la entrada
  ni el detalle del error). A diferencia de la salud, es de la empresa activa, no de la instalación.
  Por defecto sin lo que hace el sistema solo (`conSistema=true` lo incluye; `soloErrores=true` deja
  las acciones fallidas); paginada por cursor (`?cursor=&limit=`). Las lecturas no se auditan, así
  que solo salen cambios y errores. No emite eventos y la lectura misma no deja fila de auditoría
  (el Inicio la pide al abrir). La usa la tarjeta «Actividad reciente» del Inicio.
- **Emite:** `sistema.almacenamiento_calculado` (botón y job; el botón queda en la auditoría).
  `GET /actividad` no emite nada.
- **Consume:** nada.

Pruebas: `IRIS_DB=iris_test_salud go test ./internal/nucleo/sistema/`.
