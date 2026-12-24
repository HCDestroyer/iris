# Demo de Argos + Iris: empresa de prueba en el servidor real

El demo vive en la **instalación de producción**, como una **empresa de prueba** más (decisión del PM,
dic 2026). Sus clientes, servicios y facturas los genera **ArgosISP** en una empresa demo de su
servidor; Iris los trae por el **conector que ya existe**, con su sincronización normal, y el comando
`iris demo --empresa N` llena esa empresa con meses de atención, campo y ventas. Iris **nunca inventa
clientes** y **nunca toca otra empresa**.

> Estado: hechos la marca por empresa, los cortes por salida, los destinos ficticios, el filtro de
> la historia hacia Argos, `iris empresa demo`, `iris demo --empresa N` con usuarios, tickets, campo,
> agenda y ventas, `--reiniciar` por empresa y la franja «Demo». La bandera global `IRIS_DEMO` ya no
> existe. Hecha también la siembra de la bandeja de WhatsApp y de las llamadas, la relectura de las
> empresas de Argos (contrato 0.18.0) con su retiro sin borrar, y el corte de la Graph API de
> llamadas en los números de una empresa demo.

## 1. Garantías

### 1.1 La marca es por empresa

- Columna `nucleo.empresas.demo` con `demo_origen` (`argos` | `admin`), `demo_marcada_en` y
  `demo_marcada_por`.
- **Se enciende sola** cuando Argos trae la empresa con `es_demo: true` (contrato §15, 0.18.0): en
  `empresas[]` del canje y de la aprobación del enlace (`conector.EmpresasCanje` lee `es_demo` y
  `conector.registrarEmpresaCanje` la aplica; `integracion/argos/es_demo_test.go`) y en la relectura
  de empresas (abajo). Una empresa del canje **sin** `es_demo` (campo ausente, no `false`; §1.3,
  argos-isp#498) no se toma como real definitiva: `EmpresaCanje.EsDemo` queda `nil` y la relectura de
  empresas que corre al activar el conector (job `integracion.argos_informar_contrato`, encolado en la
  misma transacción de la activación) lo fija; si esa relectura falla (404 o Argos caído) la conexión
  no se bloquea y la revisión de cada hora lo vuelve a intentar. **Ventana aceptada:** entre el canje
  y esa primera relectura (segundos tras activar, porque el job se encola en la misma transacción que la
  activación) una empresa nueva sin `es_demo` cuenta como real; es aceptable porque recién creada aún
  no tiene número propio por el que enviar y Argos tiene su propia guarda demo, que no deja salir nada
  de su empresa demo. Origen
  `argos`; nunca se apaga desde Argos (`es_demo: false` no cambia nada: el contrato dice que la marca
  no cambia).
- **Releer las empresas (contrato 0.18.0 §2.5 y §15).** Iris lee `GET /api/v1/integraciones/iris/empresas`
  (token del conector, sin cabeceras `X-Iris-*`; `{ data: [{ id, nombre, nit, activa, es_demo }] }`, sin
  paginar) con cualquier versión de Argos: un `404` es «Argos sin la ruta» y Iris sigue con las
  empresas del canje, sin error. Lo que Iris informa en `PUT /integraciones/iris/contrato` no cambia.
  Se relee en la etapa `empresas` de la primera sincronización, en el job del contrato (revisión de
  cada hora, activar o reactivar el conector, «Revisar ahora»), con **«Releer empresas»** en
  Integraciones → Argos (`POST /integraciones/conectores/{id}/releer-empresas`, permiso
  `integraciones.releer_empresas`, solo admin) y al recibir un webhook de una `empresa_id` que Iris no
  conoce (una relectura cada 5 min por conector como mucho, y al menos 1 min después de una que falló;
  si sigue fuera del alcance, el webhook se descarta con `empresa_fuera_de_alcance`, y el de una
  empresa retirada con `empresa_retirada`). El
  caso de uso `integraciones.releer_empresas` (`integracion/argos/empresas_releer.go`) es idempotente,
  audita y emite `empresa.creada` y `empresa.actualizada` con los campos que cambian (`nombre`, `nit`,
  `demo`, `activa`).

  **La relectura automática (sincronización, revisión del contrato, webhook) y el botón sin confirmar
  solo agregan y actualizan. Nunca sacan una empresa del alcance del conector ni retiran ninguna**,
  sea manual o de Argos, real o demo:
  - registran las empresas nuevas activas y las **agregan** al alcance del conector
    (`integracion.conectores.empresas`);
  - actualizan nombre y NIT (solo las de origen `argos`; una registrada a mano no se toca; sin `nit`,
    con `null` o con `"nit": ""` se conserva el que tiene Iris);
  - con `es_demo: true` encienden la marca (`demo.AplicarMarcaArgos`);
  - una retirada que vuelve activa se reactiva, y lo suyo que esperaba en la cola de pendientes
    (`empresa_retirada`) vuelve a salir de inmediato;
  - todo lo que **saldría** del alcance (las que llegan con `activa: false`, `inactiva_en_argos`, y
    las que dejan de venir, `fuera_de_alcance`) queda en `integracion.conectores.empresas_retiro_pendiente`
    (con la fecha en `empresas_retiro_pendiente_en`) y el panel lo muestra como **«Retiro pendiente de
    confirmar»** con los nombres. Ahí no se toca nada más: siguen en el alcance y sus webhooks se
    procesan.

  **Solo «Releer empresas», confirmado por un administrador, saca empresas del alcance o las retira:**
  - sin confirmar responde el plan en `porConfirmar` (ids, nombres y motivo); el panel lo muestra en
    un modal (`ConfirmacionModal` de `@iris/ui`);
  - para confirmar se mandan los ids que se mostraron: `?confirmar_retiro=1,4` o el cuerpo
    `{"confirmar_retiro": [1, 4]}`. Si el plan nuevo no es exactamente esa lista responde 409
    `plan_cambiado` con el plan nuevo en `porConfirmar` y no toca nada (el panel muestra la lista nueva
    para confirmarla otra vez);
  - confirmar exige el **alcance global** (`empresas.todas` e `integraciones.releer_empresas` sin
    límite de zona ni cuadrilla); si no, 403 antes de llamar a Argos;
  - con un conector de **alcance global** en Argos (`alcance_global = true`) confirmar no puede sacar a
    nadie del alcance (sigue siendo «todas»): el plan y el retiro pendiente solo llevan las registradas
    activas de origen `argos`, que confirmar sí retira; una manual que Argos no lista no entra (no
    queda un aviso imposible de resolver ni sale en `fueraDeAlcance`);
  - si dejaría al conector sin ninguna empresa **real** (no demo), 409 `ultima_empresa_real` y no toca
    nada;
  - confirmado, las del plan salen del alcance; `RetirarEmpresa` solo marca como **retiradas** las de
    origen `argos` (`nucleo.empresas.activa = false`, nunca se borran). Una empresa manual solo sale
    del alcance. El retiro pendiente se limpia.

  **Lo que nunca toca nada**, tampoco confirmando: la lista vacía o sin ninguna activa (`sinActivas`,
  `listaVacia`: solo anota la fecha de relectura y deja un aviso en el log) y una respuesta paginada
  (trae `cursor` o `nextCursor`: puede estar incompleta, `paginada`). **La lectura paginada crea y
  actualiza, pero nunca saca ni retira**: registra las nuevas, actualiza nombre, NIT y la marca demo y
  reactiva las que vuelven activas; no saca ninguna del alcance, no retira ninguna y no cambia el retiro
  pendiente.
- **Webhooks de una empresa retirada.** Se descartan (`empresa_retirada`) solo después de una relectura
  que la confirme retirada. Si la última relectura por webhook fue hace menos de 5 min, el job del
  webhook se pospone (sin gastar intentos) y vuelve a mirar pasada la espera; si Argos no responde al
  releer, reintenta con su espera. Así un webhook de una empresa que Argos acaba de reactivar (p. ej.
  `instalacion.aprovisionada`) no se pierde. Toda relectura que termina bien (la del webhook, la de
  cada hora, el botón o la sincronización) anota cuándo empezó a leer
  (`empresas_releidas_ok_en`): los webhooks de una retirada que llegaron antes se descartan de una vez,
  con esa sola lectura. Ninguno espera más de 24 h: pasado el plazo se descarta con
  `empresa_retirada_sin_confirmar`.
- **Empresa retirada.** Sale de los selectores y de la empresa activa (`identidad.EmpresasAccesibles`);
  quien la tenía puede pedirla con `X-Iris-Empresa` para leer (GET y HEAD) y cualquier otra petición
  responde 422 `empresa_retirada`. Nada suyo sale (WhatsApp, correo, push, voz ni escrituras a
  equipos), pero **nunca se da por enviado o entregado** (§1.2): lo que estaba en cola se pospone y
  sale al reactivarse. El cron de SLA no la alerta y sus buzones no se leen. Sus pendientes hacia
  Argos **no quedan en un estado terminal**: se posponen sin gastar intentos con el código
  `empresa_retirada` (cada hora) y salen en cuanto Argos la reactiva.
- **Mientras tanto, y para otras empresas de prueba**, la enciende un administrador con
  `iris empresa demo --empresa N --confirmar "<nombre exacto de la empresa>"`: sin el nombre exacto no
  hace nada. Origen `admin`. `--quitar` la apaga si el origen es `admin`. Una empresa que Argos marcó
  como demo responde 422 `demo_de_argos` a `--quitar` solo. Al quitar la marca (también con `--forzar`)
  **se desactivan los usuarios de demo de esa empresa** (los del registro del demo con correo
  `@iris.argos-demo.invalid` y solo roles de demo; un usuario real nunca; por `usuarios.desactivar`: auditado, sesiones
  cerradas y `usuario.desactivado`), porque sus contraseñas se imprimieron en la consola. Repetir
  `--quitar` termina lo que una corrida cortada dejó; si se vuelve a marcar, se reactivan a mano desde
  Usuarios.
- **Vuelta atrás de una marca de Argos** (por ejemplo, Argos marcó por error una empresa real: se le
  cortarían todos los envíos): solo desde la consola del servidor,
  `iris empresa demo --quitar --forzar --empresa N --confirmar "<nombre exacto>" --motivo "<por qué>"`.
  El motivo es obligatorio (5 a 500 caracteres) y queda en la auditoría (`empresas.marcar_demo`, con
  `forzar` y `motivo`); emite `empresa.actualizada` con `campos: [demo]`. Desde entonces
  (`nucleo.empresas.demo_quitada_en`) `es_demo` de Argos ya no la vuelve a encender; marcarla otra vez a
  mano (`iris empresa demo`) lo limpia.
- Encender o apagar es un caso de uso auditado (`empresas.marcar_demo`) que emite
  `empresa.actualizada` con `campos: [demo]`.
- **No hay apagado global** de la instalación: el demo nunca lo necesita.

### 1.2 Qué se corta en una empresa demo (y solo en ella o en una retirada)

Cada salida ya sabe de qué empresa es (todas sus tablas llevan `empresa_id`). Antes de abrir la
conexión pregunta `demo.Decidir(ctx, bd, empresas…)` (sale, `CorteDemo` o `CorteRetirada`). **Si no
puede leer la marca, no envía y lo reintenta después** (`ErrMarcaIlegible`: el trabajo se pospone sin
gastar intentos); nunca lo descarta, para que una falla de base no pierda el mensaje de un cliente real.

**Caché de 15 s (`nucleo/demo`, `demo.Vigencia`).** Cada proceso (API y worker) guarda en memoria qué
empresas son demo y cuáles están retiradas, y lo relee de `nucleo.empresas` cada 15 s. Marcar o quitar
la marca, retirar o reactivar una empresa invalida el caché **solo en el proceso que lo hizo**; los
demás procesos lo ven en hasta 15 s. En esa ventana un envío de una empresa recién marcada puede salir
todavía (o uno de una recién desmarcada seguir cortado). Para un demo en vivo: marcar la empresa y
esperar 15 s antes de sembrar o de mandar nada; al reactivar una retirada, lo pospuesto sale en el
siguiente intento.

| Salida | Empresa que decide | En una empresa demo |
| --- | --- | --- |
| WhatsApp (avisos y mensajes de la bandeja) | la del aviso o la conversación y la dueña del número (préstamo) | no sale; queda enviado y entregado con id `demo:…` (`mensajeria/demo_envio.go`) |
| Correo de tickets y encuestas | la del ticket y la del buzón | no sale; queda como enviado (`soporte/correo_salida.go`) |
| Correo del sistema | la del correo encolado | no sale; queda como enviado (`notificaciones/correo.go`) |
| Push (FCM) | la del dispositivo | no sale; queda enviado con id `demo:…` (`notificaciones/enviar.go`) |
| Llamadas salientes por Meta y por la centralita (SIP) | la empresa activa de quien llama | 422 `empresa_demo` |
| Acciones de una llamada entrante en Meta (aceptar, rechazar, colgar) | la dueña del número y la de la llamada | no salen: se dan por hechas (respuesta simulada, `mensajeria/demo_graph.go`) |
| Comprobar y escribir los ajustes de llamadas del número en Meta | la dueña del número | no salen: el número «cumple» (`AjustesDemo`) y los ajustes quedan aplicados (respuesta simulada) |
| «Probar» el número de WhatsApp | la dueña del número | 422 `empresa_demo` |
| Escrituras en Argos que llegan a equipos o personas: activar o aprovisionar la instalación, Wi-Fi (ACS), TV (Nodo), retiro, cambio de equipo, reenviar la bienvenida | la del pendiente | no salen: el pendiente queda `fallido_negocio` con código `empresa_demo`, visible y sin reintentos (`pendientes.OperacionesEquipos`). Con la marca ilegible se pospone 30 s **sin gastar intentos** (`marca_demo_ilegible`) |
| Reconexión temporal desde la bandeja | la empresa activa | 422 `empresa_demo` |
| Otras escrituras en Argos (comprobantes, promesas, contactos, alta de prospecto…) y lecturas | | **siguen**: el demo en vivo muestra la integración con Argos |
| Webhooks a Argos | la del webhook | siguen en vivo; **los de la historia que genera `iris demo` no salen** (§3) |

Una empresa **retirada** (§1.1) no es una demo: es una empresa real que Argos sacó, así que lo
suyo **nunca queda como enviado o entregado** ni se emite un `aviso.entregado` falso hacia Argos.
Los envíos en cola preguntan `demo.Decidir` (sale, `CorteDemo` o `CorteRetirada`; la demo gana si el
envío toca las dos):

| Salida | En una empresa retirada |
| --- | --- |
| Avisos de WhatsApp | no salen ni se reservan: el envío se pospone `demo.EsperaRetirada` (5 min, River snooze, sin gastar intentos) y sigue `en_cola`; sale en el primer intento después de reactivarse. Si vence mientras tanto, queda `fallido` con el vencimiento de siempre (nunca entregado) |
| Mensajes de la bandeja (WhatsApp) | igual: se posponen 5 min y salen al reactivarse |
| Correo de tickets y encuestas, correo del sistema y push | se posponen 5 min (River snooze); nunca quedan «enviado» ni con id `demo:…`; salen al reactivarse |
| Pendientes hacia Argos (todas las operaciones, no solo las de equipos) | se posponen con `empresa_retirada`, sin gastar intentos, y la relectura que la reactiva los devuelve a la cola de inmediato |
| Llamadas salientes, «Probar», reconexión temporal (acciones que se rechazan) | 422 `empresa_retirada` con su propio texto («ya no está activa en Argos»), nunca `empresa_demo`. Si la retirada es la **dueña del número** y no la empresa activa (un número prestado, o «Probar», comprobar o configurar las llamadas del número de otra empresa), 422 `canal_empresa_retirada` («Este número es de una empresa que ya no está activa en Argos»): el panel no olvida su empresa activa por ese código, como sí lo hace con `empresa_retirada`. La reconexión siempre es de la empresa activa |
| Acciones de una llamada entrante en Meta, comprobar y escribir los ajustes de llamadas del número | no llaman a Meta y **nada se da por hecho**: responden como si Meta no respondiera y se reintentan (la acción queda fallida o pendiente, la llamada huérfana se reintenta); los ajustes del número siguen `pendiente`, sin gastar intentos, y se revisan cada 5 min; salen al reactivarse (`mensajeria/demo_graph.go`) |

Del lado de Argos (argos-isp#491): la historia de su empresa demo no sale como webhooks hacia Iris y
RADIUS rechaza sus servicios.

### 1.3 Destinos ficticios: siempre rechazados

Haya o no marca de demo, en cualquier empresa, WhatsApp, correo, push y voz rechazan un destino
ficticio (`demo.ErrDestinoFicticio`). Rangos acordados con Argos (argos-isp#491):
- teléfonos +44 de los bloques de Ofcom para ficción (`+44 7700 900000–900999`,
  `+44 20 7946 0000–0999` y los geográficos y no geográficos de dramas); en WhatsApp es un
  `numero_invalido` que falla de una vez (sin reintentos);
- correos de dominios que nunca reciben (`@argos-demo.invalid`, todo `.invalid` y
  `example.com/.net/.org`);
- NIT con cuerpo `99…` y CUI del municipio 99 (se reconocen; no son destinos).

Iris genera lo suyo en esos rangos: teléfonos `+44 20 7946 0xxx` y correos `@iris.argos-demo.invalid`.

### 1.4 Pruebas

Con **dos empresas**, la real envía normal y la demo no: `nucleo/demo` (decisión, préstamo de número,
marca ilegible), `mensajeria/demo_interno_test.go` (WhatsApp, llamadas y webhooks de la historia
con el relay real), `notificaciones/demo_test.go` (correo del sistema y push) y
`pendientes/demo_interno_test.go` (escrituras a equipos) y `mensajeria/demo_graph_interno_test.go` (la
Graph API falsa recibe cero peticiones de los números de la empresa demo y las de la real sí: aceptar,
rechazar, colgar, comprobar y escribir ajustes, «Probar»; en una empresa retirada, cero peticiones y
nada dado por hecho: `TestDemoGraphEmpresaRetirada`). La relectura de empresas:
`integracion/argos/empresas_releer_test.go` (el 404, una empresa nueva, `es_demo`, el retiro confirmado
con los ids del plan y la reactivación, la empresa manual que no cambia ni se retira, el webhook de una
empresa desconocida, el límite de relecturas y la espera tras un error; sin activas no se toca nada,
tampoco confirmando; la relectura automática que no saca del alcance dos empresas manuales ni retira
la real por una demo; `plan_cambiado`, `ultima_empresa_real` y el 403 sin alcance global; paginada, el
retiro pendiente en el estado, el NIT que no se borra y los pendientes que vuelven a salir al
reactivar); `empresas_releer_seguimiento_test.go` (con alcance global, una manual no entra al plan; el
webhook de una retirada se pospone y se aplica tras reactivarla). `internal/demo/seguimiento_test.go`:
no se siembra en una empresa retirada y `--quitar` desactiva los usuarios de demo. Pendientes de una empresa retirada o con la marca ilegible: `pendientes/pospuestos_test.go`.
Envíos en cola de una empresa retirada (con dos empresas: la real envía, la retirada se pospone y sale
al reactivarse): `mensajeria/retirada_test.go` (aviso, sin `aviso.entregado`),
`mensajeria/demo_interno_test.go` (bandeja), `soporte/correo_retirada_test.go`,
`notificaciones/demo_test.go` (correo del sistema y push) y `nucleo/demo` (`Decidir`). Roles de los usuarios de demo: `permisosSeguros` en
`internal/demo/demo_test.go` recorre los usuarios sembrados y sus permisos efectivos. Destinos ficticios rechazados en cualquier
empresa sin abrir conexión: `soporte/correo/demo_test.go` y `TestWhatsAppNiegaDestinosFicticios`.
`internal/demo` siembra una empresa de prueba junto a una real que **no cambia en nada** (mismas
filas antes y después, también tras `--reiniciar`).

## 2. Puesta en marcha

1. **Argos** crea su empresa demo en su servidor (argos-isp#491:
   `pnpm demo:operacion --demo-iris --empresas 1 …`, sin envíos reales; queda con `es_demo`).
2. **Esperar a que el relay de Argos publique su outbox.**
3. **Iris sincroniza esa empresa** por el conector existente (la sincronización normal; Iris solo
   lee su resultado).
4. **La empresa queda marcada como demo:** sola, con `es_demo` del canje o de la relectura de empresas
   (con un Argos que aún no la expone, **Releer empresas** en Integraciones → Argos la trae); si no, un
   administrador con `iris empresa demo --empresa N --confirmar "<nombre>"`.
5. **`iris demo --empresa N`** (ver §4). Imprime las contraseñas de los usuarios **una sola vez**.

## 3. Qué genera `iris demo`

Todo es determinista para una `--semilla` y una fecha de referencia (`--hoy`, por defecto hoy en
Guatemala): mismos clientes, mismos textos, mismas proporciones. Cantidades para una empresa demo de
2500 clientes (escalan con los clientes sincronizados de esa empresa):

| Área | Qué | Cuánto |
| --- | --- | --- |
| Usuarios | uno o más por rol: `admin`, `supervisor`, `despacho`, `soporte` (6), `tecnico` (12), `ventas` (3), `lectura`, `caja`; correo `<rol>NN.e<empresa>@iris.argos-demo.invalid`, asignados **solo a la empresa demo** y con la **variante de demo** de su rol (`admin_demo`, `supervisor_demo`…; abajo) | 27 |
| **Tickets** | 6 meses; las categorías y SLA de fábrica; prioridades baja 30 %, media 45 %, alta 20 %, crítica 5 %; origen panel, portal, correo, Argos, Horus | ~5 000 |
| | abiertos hoy: en plazo, **en riesgo** (pasó el 80 %) y **vencidos**; nuevos, abiertos y en espera | ~250 (125 / 70 / 55) |
| | cerrados con SLA cumplido ~85 %, vencido ~15 %; **escalados** ~8 %; **fusionados** ~3 % | |
| | mensajes públicos e internos (1–6 por ticket), respuestas del agente y del cliente | ~19 000 |
| | **encuestas** en ~60 % de los resueltos (calificación sesgada a 4–5; ~6 % ≤ 2 con alerta) | ~2 700 |
| **Bandeja WhatsApp** | dos números de ficción de la empresa demo (`+44 7700 900xxx`; nada sale: §1): Soporte (usos soporte y cobros, con llamadas) y Ventas; colas Soporte (los 6 de soporte), Cobros (2 de soporte y caja) y Ventas (los 3 de ventas), con el supervisor; 8 etiquetas; 6 respuestas rápidas | |
| | conversaciones de 6 meses (una por número y canal, con 1 a 3 episodios): en Soporte ~80 % de los clientes con un teléfono de ficción único; en Ventas ~16 % de los clientes y ~24 % de interesados sin cliente (bloque de Iris `+44 20 7946 0xxx`). Las de clientes se asocian solas por el teléfono de la instantánea | ~3 000 |
| | tomadas o asignadas por el supervisor, idas y vueltas, respuestas rápidas, etiquetas (~70 %), notas internas con mención (~15 %), traspasos a Cobros, tickets creados desde la conversación (~20 % de las de soporte con cliente) y leídos por el estado `read` de Meta; resueltas casi todas, abiertas o sin tomar las más recientes | |
| | mensajes del cliente, del agente y automáticos | ~20 000 |
| **Llamadas** | entrantes de WhatsApp al número de Soporte (~50 % de sus episodios): ~60 % contestadas en el panel (1 a 12 min; cuelga el cliente o el agente; ~45 % anotadas), el resto perdidas con su devolución y el mensaje «No pudimos contestar»; las devoluciones de más de 3 días las cierra un agente (descartada) y el cliente vuelve a escribir | ~1 400 |
| **Campo** | zonas (las de Argos de esa empresa; si no hay, 4 locales), 4 cuadrillas, 12 fichas de técnico con turnos de 07:00 a 19:00 | |
| | órdenes de 6 meses (hoy y la semana: instalación 35 %, visita 40 %, mantenimiento 5 %, retiro 10 %, cambio de equipo 10 %; la historia, con más visitas y mantenimientos: 70 % y 10 %), en todos los estados (pendiente, programada, en camino, en sitio, pausada, cerrada, fallida, cancelada), cada una con su cita sin solapes (hueco único por técnico); las instalaciones, sobre los servicios **pendientes de instalación** de Argos | ~1 400 |
| | **cerradas solo visitas y mantenimientos**: checklist sin fotos (las de esas plantillas son opcionales) y firma como trazo SVG inventado (sin PNG). Las instalaciones, retiros y cambios de la historia terminan fallidas o canceladas: cerrarlas exige fotos y equipos y manda escrituras a Argos (activación, comodato, inventario) | |
| | agenda: hoy y los 6 días siguientes programados por técnico | ~40 hoy, ~150 la semana |
| **Ventas** | prospectos en todo el embudo (nuevo → contrato en borrador, y perdidos con motivo), con actividades, factibilidad (distancia al router de la instantánea; si queda indeterminada, una visita la da por viable a mano), cotización (planes de la instantánea, precio en la línea) y contrato; los que van a contrato, sobre clientes pendientes de instalación. Ninguno se gana (ganar da de alta en Argos) y los PDF se generan al abrirlos | ~500 |

No genera: adjuntos binarios (fotos y PNG de firmas: los ítems de foto quedan sin marcar y solo se
cierran órdenes cuyas fotos son opcionales), rutas del día ni posiciones GPS (frente de mapa y rutas, otra sesión),
cobros, activaciones ni bienvenidas en Argos (son escrituras en Argos). En la bandeja: boletas,
promesas, reconexiones ni cuentas (escriben o leen en Argos), plantillas de WhatsApp, avisos, el
asistente de IA, la centralita ni llamadas salientes.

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
- **Bandeja sin HTTP ni sesión:** la mensajería corre en el proceso del comando
  (`demo.ModuloMensajeria`, con el reloj del demo y sin red hacia Meta). Los mensajes, los estados
  `read` y los eventos de llamada del cliente entran por el **receptor real del webhook de Meta**
  (`RecibirWebhookMeta`, firmado con el secreto del número, nuevo en cada corrida y solo en memoria) y
  se guardan en `mensajeria.entrantes` como cualquier webhook; la siembra los procesa con la función
  del job (`ProcesarEntrante`). Lo del agente sale por el job de envío (`EnviarMensajeConv`), que en
  una empresa demo no llama al canal: queda entregado con id `demo:…` (lo comprueba la prueba con una
  Graph API falsa que no recibe nada). La siembra corre en línea esos dos jobs (`mensajeria/en_linea.go`).
- **Llamadas sin Meta ni motor de voz:** connect y terminate entran por el webhook; contestar es lo
  del panel (encender «Recibir llamadas», reclamar, contestar con una respuesta SDP de navegador,
  confirmar el medio, colgar) con el usuario de demo. Lo que iría a la Graph API (pre_accept, accept,
  terminate y los ajustes del número) lo atiende `demo.GraphSinRed`, sin red: el número demo no existe
  en WhatsApp. No hay audio, grabación, transcripción ni asistente de voz (piden el motor real), y
  ninguna devolución queda «hecha»: devolver es una saliente y en una empresa demo responde 422
  `empresa_demo`; por eso se descartan. Ninguna llamada queda viva ni con una acción con Meta
  pendiente (el proceso de mensajería la mandaría a Meta), y al terminar los agentes quedan no
  disponibles y con «Recibir llamadas» apagado.
- **Cierre de órdenes sin binarios:** campo se arma para la siembra con
  `campo.SinAdjuntosObligatorios` (`demo.ModulosCampo`): la firma de una visita queda como trazo SVG
  sin su PNG. Por eso solo se cierran visitas y mantenimientos, cuyas plantillas no exigen fotos.
- **Planes de las cotizaciones:** de la instantánea de Argos (`demo.PlanesInstantanea`), sin pedir
  `GET /planes` por cada cotización; la instantánea no trae precio y va en la línea.
- Si alguna pieza no tiene caso de uso con reloj, se anota aquí con su motivo antes de escribirla por
  SQL (*pendiente de confirmar al programarla*).

### Roles de los usuarios de demo

Sus contraseñas se imprimen en la consola de quien presenta el demo: **ningún usuario de demo tiene
`empresas.todas`, un permiso sensible (`nucleo.PermisosSensibles`) ni nada de `empresas.*`,
`usuarios.*`, `roles.*`, `integraciones.*`, `tokens.*`, `conectores.*` ni `accesos.*`**
(`nucleo.PermitidoEnDemo`). Por eso no llevan los roles base: llevan su variante `<rol>_demo`
(`nucleo.RolesDemo`), que la semilla crea y mantiene en cada `iris migrar` igual que los roles base
(roles del sistema, no se editan), con los permisos del rol base menos los prohibidos. El
administrador del demo es `admin_demo`: todo lo operativo, nada de administración.

**Instalaciones sembradas antes** (sus usuarios tenían el rol base, `admin` incluido): cada
`iris demo --empresa N`, también con `--reiniciar`, deja a los usuarios demo de esa empresa con su rol
de demo y les **quita cualquier rol con un permiso prohibido**, por los casos de uso de identidad
(`usuarios.asignar_rol` y `usuarios.quitar_rol`: auditados, con `usuario.rol_asignado` y
`usuario.rol_quitado`). También les **quita cualquier empresa distinta de la demo** en
`nucleo.usuarios_empresas` (`usuarios.quitar_empresa`: auditado, con `usuario.empresa_quitada`): un
usuario de demo nunca ve una empresa real. Si el único administrador de la instalación fuera un
usuario de demo, el guardia de «último administrador» lo impide: primero crea un administrador real.

> **Laboratorios sembrados antes del saneo:** vuelve a correr `iris demo --empresa N` (con la misma
> semilla; no crea nada nuevo) en cada empresa demo para que sus usuarios queden con su rol de demo y
> solo en la empresa demo. Hasta entonces pueden conservar el rol base o el acceso a otra empresa.

### Idempotente y reiniciable

- Cada cosa generada tiene una **clave estable** (`demo:<empresa>:<semilla>:ticket:0042`) en
  `demo.registro (clave, empresa_id, entidad, entidad_id, corrida_id)`, en el schema propio `demo`.
  Volver a correr con la misma semilla completa lo que falte y no duplica: un corte a la mitad se
  retoma. Otra semilla sobre un demo ya sembrado se rechaza: primero `--reiniciar`.
- **`--reiniciar`** borra solo las filas del registro **de esa empresa** (y lo que cuelga de ellas) en
  `soporte`, `campo`, `agenda`, `comercial` y `mensajeria` (conversaciones con sus mensajes, llamadas y
  devoluciones; números, colas, etiquetas y respuestas rápidas), en una transacción auditada
  (`demo.reiniciar`). Si algo de otra empresa o fuera de esos esquemas referencia una fila del demo,
  falla sin borrar nada. Conserva los usuarios del demo (sus contraseñas siguen valiendo; quedan con
  su rol de demo y sin roles prohibidos), la instantánea de Argos, el conector y el outbox ya publicado.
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
# solo si Argos marcó como demo una empresa real por error (queda auditado con el motivo):
iris empresa demo --empresa 7 --confirmar "Fibra Demo" --quitar --forzar --motivo "Argos la marcó por error"
```

Se niega si la empresa no está marcada como demo, si está retirada (inactiva en Argos), si tiene tickets, órdenes, conversaciones o
prospectos que no son del demo, si su última sincronización no terminó `completa` o si tiene menos de
1000 clientes sincronizados (`--minimo`). Salida: un resumen por área y, **solo al crear un usuario**,
su correo y una contraseña al azar que no se vuelve a mostrar (no va al repo ni a los logs; la API
pide cambiarla al entrar). Los 27 usuarios quedan asignados **solo a la empresa demo**.

Medido (24 dic 2026, Postgres local, empresa de prueba con 2500 clientes, `--hoy 2026-12-03`):
**10 min 6 s** (la bandeja, unos 5). 27 usuarios; 5287 tickets (5000 de la historia y 287 creados
desde una conversación; 4423 cerrados, 532 resueltos, 205 abiertos, 104 nuevos, 23 en espera), 31 540
mensajes, 366 escalados, 7 fusionados (solo con un ticket abierto del mismo cliente), 2755 encuestas
respondidas y 2193 pendientes; 1400 órdenes (874 cerradas, 230 canceladas, 169 fallidas, 90
programadas, 20 en sitio, 17 pendientes) con 38 citas el día de referencia y 128 en su semana; 500
prospectos (93 nuevos, 91 contactados, 86 en factibilidad, 77 cotizados, 48 con contrato en borrador,
105 perdidos); **3000 conversaciones** (2000 en Soporte, 1000 en Ventas; 2748 resueltas, 193 abiertas,
59 esperando al cliente) con 11 822 mensajes del cliente, 7523 del agente o automáticos (todos
entregados con id `demo:…`), 1990 notas internas y 10 825 eventos del hilo; 1605 etiquetadas, 177
traspasos a Cobros y 287 tickets vinculados; **1408 llamadas** (869 contestadas, 539 perdidas; 399
anotadas; 478 devoluciones descartadas y 61 pendientes). 100 981 acciones auditadas y 105 204 eventos
en el outbox, todos marcados como historia (no salen a Argos).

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
