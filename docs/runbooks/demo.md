# Demo de Argos + Iris: empresa de prueba en el servidor real

El demo vive en la **instalación de producción**, como una **empresa de prueba** más (decisión del PM,
dic 2026). Sus clientes, servicios y facturas los genera **ArgosISP** en una empresa demo de su
servidor; Iris los trae por el **conector que ya existe**, con su sincronización normal, y el comando
`iris demo --empresa N` llena esa empresa con meses de atención, campo y ventas. Iris **nunca inventa
clientes** y **nunca toca otra empresa**.

> Estado: hechos la marca por empresa, los cortes por salida, los destinos ficticios, el filtro de
> la historia hacia Argos, `iris empresa demo`, `iris demo --empresa N` con usuarios, tickets, campo,
> agenda y ventas, `--reiniciar` por empresa y la franja «Demo». La bandera global `IRIS_DEMO` ya no
> existe. Bandeja y llamadas de la siembra: siguiente entrega.

## 1. Garantías

### 1.1 La marca es por empresa

- Columna `nucleo.empresas.demo` con `demo_origen` (`argos` | `admin`), `demo_marcada_en` y
  `demo_marcada_por`.
- **Se enciende sola** cuando Argos trae la empresa con `es_demo: true` (contrato §15, acordado): en
  `empresas[]` del canje y de la aprobación del enlace (hecho: `conector.EmpresasCanje` lee `es_demo`
  y `conector.registrarEmpresaCanje` la aplica; prueba con el Argos falso en
  `integracion/argos/es_demo_test.go`). Origen `argos`; nunca se apaga desde Argos.
- **Releer las empresas (§15, «Alcance» y «Para siempre»): bloqueado por el contrato.** §2.5 dice que
  la etapa `empresas` sale de la respuesta del canje y ninguna sección define una lectura de empresas
  en Argos (`GET /integraciones/iris/estado` no trae `empresas[]`). Sin esa ruta Iris no puede
  releerlas en la revisión periódica, con «Releer empresas», ante un webhook de una empresa
  desconocida ni ver que Argos desactivó una. Se pide a Argos por PR enlazada (ver
  `.claude/integration/demo.md`); hasta entonces la etapa `empresas` sigue contando las del canje.
- **Mientras tanto, y para otras empresas de prueba**, la enciende un administrador con
  `iris empresa demo --empresa N --confirmar "<nombre exacto de la empresa>"`: sin el nombre exacto no
  hace nada. Origen `admin`. `--quitar` la apaga **solo si el origen es `admin`**: una empresa que
  Argos marcó como demo no se puede desmarcar en Iris (422 `demo_de_argos`).
- Encender o apagar es un caso de uso auditado (`empresas.marcar_demo`) que emite
  `empresa.actualizada` con `campos: [demo]`.
- **No hay apagado global** de la instalación: el demo nunca lo necesita.

### 1.2 Qué se corta en una empresa demo (y solo en ella)

Cada salida ya sabe de qué empresa es (todas sus tablas llevan `empresa_id`). Antes de abrir la
conexión pregunta `demo.Cortar(ctx, bd, empresas…)`: un caché del proceso (15 s, invalidado al
marcar). **Si no puede leer la marca, no envía y lo reintenta después** (`ErrMarcaIlegible`: el
trabajo se pospone sin gastar intentos); nunca lo descarta, para que una falla de base no pierda el
mensaje de un cliente real.

| Salida | Empresa que decide | En una empresa demo |
| --- | --- | --- |
| WhatsApp (avisos y mensajes de la bandeja) | la del aviso o la conversación y la dueña del número (préstamo) | no sale; queda enviado y entregado con id `demo:…` (`mensajeria/demo_envio.go`) |
| Correo de tickets y encuestas | la del ticket y la del buzón | no sale; queda como enviado (`soporte/correo_salida.go`) |
| Correo del sistema | la del correo encolado | no sale; queda como enviado (`notificaciones/correo.go`) |
| Push (FCM) | la del dispositivo | no sale; queda enviado con id `demo:…` (`notificaciones/enviar.go`) |
| Llamadas salientes por Meta y por la centralita (SIP) | la empresa activa de quien llama | 422 `empresa_demo` |
| Escrituras en Argos que llegan a equipos o personas: activar o aprovisionar la instalación, Wi-Fi (ACS), TV (Nodo), retiro, cambio de equipo, reenviar la bienvenida | la del pendiente | no salen: el pendiente queda `fallido_negocio` con código `empresa_demo`, visible y sin reintentos (`pendientes.OperacionesEquipos`) |
| Reconexión temporal desde la bandeja | la empresa activa | 422 `empresa_demo` |
| Otras escrituras en Argos (comprobantes, promesas, contactos, alta de prospecto…) y lecturas | | **siguen**: el demo en vivo muestra la integración con Argos |
| Webhooks a Argos | la del webhook | siguen en vivo; **los de la historia que genera `iris demo` no salen** (§3) |

Del lado de Argos (argos-isp#491): la historia de su empresa demo no sale como webhooks hacia Iris y
RADIUS rechaza sus servicios.

### 1.3 Destinos ficticios: siempre rechazados

Haya o no marca de demo, en cualquier empresa, WhatsApp, correo, push y voz rechazan un destino
ficticio (`demo.ErrDestinoFicticio`). Rangos acordados con Argos (argos-isp#491):
- teléfonos +44 de los bloques de Ofcom para ficción (`+44 7700 900000–900999`,
  `+44 20 7946 0000–0999` y los geográficos y no geográficos de dramas);
- correos de dominios que nunca reciben (`@argos-demo.invalid`, todo `.invalid` y
  `example.com/.net/.org`);
- NIT con cuerpo `99…` y CUI del municipio 99 (se reconocen; no son destinos).

Iris genera lo suyo en esos rangos: teléfonos `+44 20 7946 0xxx` y correos `@iris.argos-demo.invalid`.

### 1.4 Pruebas

Con **dos empresas**, la real envía normal y la demo no: `nucleo/demo` (decisión, préstamo de número,
marca ilegible), `mensajeria/demo_interno_test.go` (WhatsApp, llamadas y webhooks de la historia
con el relay real), `notificaciones/demo_test.go` (correo del sistema y push) y
`pendientes/demo_interno_test.go` (escrituras a equipos). Destinos ficticios rechazados en cualquier
empresa sin abrir conexión: `soporte/correo/demo_test.go` y `TestWhatsAppNiegaDestinosFicticios`.
`internal/demo` siembra una empresa de prueba junto a una real que **no cambia en nada** (mismas
filas antes y después, también tras `--reiniciar`).

## 2. Puesta en marcha

1. **Argos** crea su empresa demo en su servidor (argos-isp#491:
   `pnpm demo:operacion --demo-iris --empresas 1 …`, sin envíos reales; queda con `es_demo`).
2. **Esperar a que el relay de Argos publique su outbox.**
3. **Iris sincroniza esa empresa** por el conector existente (la sincronización normal; Iris solo
   lee su resultado).
4. **La empresa queda marcada como demo:** sola, si Argos ya expone `es_demo`; si no, un administrador
   con `iris empresa demo --empresa N --confirmar "<nombre>"`.
5. **`iris demo --empresa N`** (ver §4). Imprime las contraseñas de los usuarios **una sola vez**.

## 3. Qué genera `iris demo`

Todo es determinista para una `--semilla` y una fecha de referencia (`--hoy`, por defecto hoy en
Guatemala): mismos clientes, mismos textos, mismas proporciones. Cantidades para una empresa demo de
2500 clientes (escalan con los clientes sincronizados de esa empresa):

| Área | Qué | Cuánto |
| --- | --- | --- |
| Usuarios | uno o más por rol base: `admin`, `supervisor`, `despacho`, `soporte` (6), `tecnico` (12), `ventas` (3), `lectura`, `caja`; correo `<rol>NN@iris.argos-demo.invalid`, asignados **solo a la empresa demo** | 27 |
| **Tickets** | 6 meses; las categorías y SLA de fábrica; prioridades baja 30 %, media 45 %, alta 20 %, crítica 5 %; origen panel, portal, correo, Argos, Horus | ~5 000 |
| | abiertos hoy: en plazo, **en riesgo** (pasó el 80 %) y **vencidos**; nuevos, abiertos y en espera | ~250 (125 / 70 / 55) |
| | cerrados con SLA cumplido ~85 %, vencido ~15 %; **escalados** ~8 %; **fusionados** ~3 % | |
| | mensajes públicos e internos (1–6 por ticket), respuestas del agente y del cliente | ~19 000 |
| | **encuestas** en ~60 % de los resueltos (calificación sesgada a 4–5; ~6 % ≤ 2 con alerta) | ~2 700 |
| **Bandeja WhatsApp** | conversaciones sobre un número de la empresa demo (nada sale: §1); colas Soporte, Cobros y Ventas; 8 etiquetas; respuestas rápidas | |
| | conversaciones de 6 meses: ~85 % resueltas, el resto abiertas (sin asignar, asignadas, esperando al cliente); asignaciones y traspasos, notas internas con mención, vínculo al ticket | ~2 000 |
| | mensajes (3–15 por conversación, del cliente y del agente) | ~16 000 |
| Llamadas | registradas en la bandeja: contestadas, perdidas con devolución, con nota | ~300 |
| **Campo** | zonas (las de Argos de esa empresa; si no hay, 4 locales), 4 cuadrillas, 12 fichas de técnico con turnos de 07:00 a 19:00 | |
| | órdenes de 6 meses (hoy y la semana: instalación 35 %, visita 40 %, mantenimiento 5 %, retiro 10 %, cambio de equipo 10 %; la historia, con más visitas y mantenimientos: 70 % y 10 %), en todos los estados (pendiente, programada, en camino, en sitio, pausada, cerrada, fallida, cancelada), cada una con su cita sin solapes (hueco único por técnico); las instalaciones, sobre los servicios **pendientes de instalación** de Argos | ~1 400 |
| | **cerradas solo visitas y mantenimientos**: checklist sin fotos (las de esas plantillas son opcionales) y firma como trazo SVG inventado (sin PNG). Las instalaciones, retiros y cambios de la historia terminan fallidas o canceladas: cerrarlas exige fotos y equipos y manda escrituras a Argos (activación, comodato, inventario) | |
| | agenda: hoy y los 6 días siguientes programados por técnico | ~40 hoy, ~150 la semana |
| **Ventas** | prospectos en todo el embudo (nuevo → contrato en borrador, y perdidos con motivo), con actividades, factibilidad (distancia al router de la instantánea; si queda indeterminada, una visita la da por viable a mano), cotización (planes de la instantánea, precio en la línea) y contrato; los que van a contrato, sobre clientes pendientes de instalación. Ninguno se gana (ganar da de alta en Argos) y los PDF se generan al abrirlos | ~500 |

No genera: adjuntos binarios (fotos y PNG de firmas: los ítems de foto quedan sin marcar y solo se
cierran órdenes cuyas fotos son opcionales), rutas del día ni posiciones GPS (frente de mapa y rutas, otra sesión),
cobros, activaciones ni bienvenidas en Argos (son escrituras en Argos).

### Por los casos de uso

Todo se escribe por los casos de uso (actor `sistema` o los usuarios de demo), así que hay auditoría
y eventos por outbox. **La historia no sale a Argos.** El descarte exige las dos cosas: que la
empresa sea demo y que el hecho venga de la siembra. Esa marca la pone el comando en el contexto
(`demo.ConHistoria`, con una clave que ninguna petición HTTP puede traer); `integracion.Insertar` la
guarda en `integracion.outbox.historia_demo` y el armado de webhooks hacia Argos descarta esos
eventos (los consumidores internos sí los procesan). El `RequestID` de la siembra lleva además el
prefijo `demo-historia:` para leer la auditoría, y la cabecera `X-Request-Id` nunca puede traer ese
prefijo (se reemplaza por uno nuevo). Una petición HTTP en una empresa real manda su webhook aunque
traiga ese RequestID (prueba `TestWebhooksHistoriaDemo`).
La historia se consigue con el **reloj** de cada módulo: soporte, campo, agenda, comercial y
mensajería aceptan `Reloj`/`Ahora`, y el demo lo mueve a la fecha de cada paso (un ticket de hace 4
meses se crea, se responde y se resuelve con las horas de hace 4 meses, y su SLA se calcula igual que
en producción). La auditoría guarda además la hora real de la siembra (`created_at`), que es la
verdad.

Excepciones justificadas (a esta escala, o porque el caso de uso no existe):

- **Encuestas:** el caso de uso público pide el token del enlace; el demo lo pide con el caso de uso
  `enviar` y responde con el `responder` público (sin correo: el canal es `enlace`).
- **Mensajes del cliente en la bandeja:** entran por el mismo caso de uso que un webhook de Meta
  (mensaje entrante) sobre el canal `simulado`, sin pasar por HTTP.
- **Cierre de órdenes sin binarios:** campo se arma para la siembra con
  `campo.SinAdjuntosObligatorios` (`demo.ModulosCampo`): la firma de una visita queda como trazo SVG
  sin su PNG. Por eso solo se cierran visitas y mantenimientos, cuyas plantillas no exigen fotos.
- **Planes de las cotizaciones:** de la instantánea de Argos (`demo.PlanesInstantanea`), sin pedir
  `GET /planes` por cada cotización; la instantánea no trae precio y va en la línea.
- Si alguna pieza no tiene caso de uso con reloj, se anota aquí con su motivo antes de escribirla por
  SQL (*pendiente de confirmar al programarla*).

### Idempotente y reiniciable

- Cada cosa generada tiene una **clave estable** (`demo:<empresa>:<semilla>:ticket:0042`) en
  `demo.registro (clave, empresa_id, entidad, entidad_id, corrida_id)`, en el schema propio `demo`.
  Volver a correr con la misma semilla completa lo que falte y no duplica: un corte a la mitad se
  retoma. Otra semilla sobre un demo ya sembrado se rechaza: primero `--reiniciar`.
- **`--reiniciar`** borra solo las filas del registro **de esa empresa** (y lo que cuelga de ellas) en
  `soporte`, `campo`, `agenda`, `comercial` y `mensajeria`, en una transacción auditada
  (`demo.reiniciar`). Si algo de otra empresa o fuera de esos esquemas referencia una fila del demo,
  falla sin borrar nada. Conserva los usuarios del demo (sus contraseñas siguen valiendo), la
  instantánea de Argos, el conector y el outbox ya publicado.
- **`--reiniciar` nunca toca `auditoria.*`.** Lo que se escribe en la auditoría de Iris es
  permanente (solo inserción): la siembra, cada caso de uso de la historia y el propio reinicio quedan
  ahí para siempre. Correr el demo en producción deja ese rastro, a propósito.

## 4. Cómo se corre

```sh
# dentro del contenedor de la API (o con irisctl exec api …)
iris empresa demo --empresa 7 --confirmar "Fibra Demo"   # marca la empresa (si Argos aún no la marcó)
iris demo --empresa 7                          # siembra (o completa) el demo, semilla 20261203
iris demo --empresa 7 --hoy 2026-12-03         # fecha de referencia fija (capturas iguales)
iris demo --empresa 7 --reiniciar              # borra solo lo del demo de esa empresa
iris demo --empresa 7 --reiniciar --semilla 8  # borra y vuelve a sembrar con otra semilla
```

Se niega si la empresa no está marcada como demo, si tiene tickets, órdenes, conversaciones o
prospectos que no son del demo, si su última sincronización no terminó `completa` o si tiene menos de
1000 clientes sincronizados (`--minimo`). Salida: un resumen por área y, **solo al crear un usuario**,
su correo y una contraseña al azar que no se vuelve a mostrar (no va al repo ni a los logs; la API
pide cambiarla al entrar). Los 27 usuarios quedan asignados **solo a la empresa demo**.

Medido (24 dic 2026, Postgres local, empresa de prueba con 2500 clientes, `--hoy 2026-12-03`):
**4 min 58 s**. 27 usuarios; 5000 tickets (4423 cerrados, 254 resueltos, 205 abiertos, 95 nuevos, 23
en espera), 30 975 mensajes, 366 escalados, 7 fusionados (solo con un ticket abierto del mismo
cliente), 2755 encuestas respondidas y 1915 pendientes; 1400 órdenes (874 cerradas, 230 canceladas,
169 fallidas, 90 programadas, 20 en sitio, 17 pendientes) con 38 citas el día de referencia y 128 en
su semana; 500 prospectos (93 nuevos, 91 contactados, 86 en factibilidad, 77 cotizados, 48 con
contrato en borrador, 105 perdidos); 64 845 acciones auditadas y 70 373 eventos en el outbox, todos
marcados como historia (no salen a Argos). Bandeja y llamadas se suman después.

## 5. Qué necesita de Argos

- Su empresa demo (`--demo-iris`, argos-isp#491) con `es_demo` expuesto en el recurso de empresas
  (texto exacto con su PR), sin envíos reales, con su outbox ya publicado, sin webhooks de la historia
  y con RADIUS rechazando sus servicios.
- Coordenadas en clientes y servicios (órdenes) y en routers, sectores y OLT (factibilidad).
- Servicios pendientes de instalación (órdenes de instalación y prospectos).

## 6. Decisiones del líder

- **Prospectos:** el embudo llega hasta contrato firmado y perdidos. «Ganado pendiente» solo si el
  caso de uso `ganar` deja el alta en la cola de pendientes sin enviarla; si no, no se inventa.
- **Franja «Demo»:** en el panel, `/campo` y la app cuando la **empresa activa** es demo
  (`empresaActiva.demo` en `GET /yo`), hecha por el agente demo.
- **Sin bandera global:** `IRIS_DEMO` desaparece; los cortes son por empresa.
