# mensajeria

Servicio de mensajería de Iris (contrato Iris ↔ ArgosISP 0.6.0 §6, formas de 0.6.1). Argos lo usa
como su canal WhatsApp: decide **cuándo** avisar e Iris decide **cómo y si** sale (plantilla
aprobada, permiso de contacto, límites, horario).

## Proceso y datos

- Corre aparte: `cmd/mensajeria` (mismo binario de la imagen de la API, servicio `mensajeria` del
  compose, puerto `IRIS_MENSAJERIA_PUERTO`). La API reenvía `/api/v1/mensajeria/*` tal cual a
  `IRIS_MENSAJERIA_URL` (`servidor.ProxyHacia`, antes de identidad e idempotencia); sin ella, 503
  `servicio_no_disponible`.
- Schema propio `mensajeria` en la base de Iris: así comparte en la misma transacción la identidad
  (tokens `iris_pat_`, sesiones, ACL), la auditoría y el outbox, sin duplicarlos.
- Sus jobs de River van en la cola `mensajeria`, en su propio schema `river_mensajeria` (solo lo
  trabaja este proceso, con su propio líder, que conoce todos sus tipos). Sus periódicos
  (`TrabajosPeriodicos`: despacho, mantenimiento, voz y servidor de IA, únicos por periodo) los
  declara su cliente de ese schema. Los jobs de cmd/worker que encolan los casos de soporte, campo y
  comercial van a `river` con un cliente de solo inserción (sin `Queues`: no compite por el líder
  del worker); `integracion.EncolarPorCola` elige por la cola, en la misma transacción.
- Al actualizar desde una versión con un solo schema, `iris migrar` mueve a `river_mensajeria` los
  trabajos de la cola `mensajeria` que quedaron en `river` (`migraciones.MoverColaMensajeria`:
  pendientes, programados, por reintentar y los colgados más de 30 min; idempotente). El proceso lo
  repite al arrancar y cada minuto, por lo que inserte un proceso de la versión anterior mientras
  dura la actualización.

## Endpoints (`/api/v1/mensajeria`)

| Ruta | Permiso | Qué hace |
| --- | --- | --- |
| `POST /avisos` | `mensajeria.enviar` | §6.2. `Idempotency-Key` obligatoria; repetirla devuelve el mismo `aviso_id` con su estado **actual**. `202 { aviso_id, estado, motivo? }`. |
| `GET /avisos/{id}` | `mensajeria.enviar` | Estado del aviso; una integración solo ve los suyos (si no, 404). |
| `POST /consentimientos` | `mensajeria.registrar_consentimiento` | §6.4. 201 nuevo, 200 repetición; `{ consentimiento_id, estado_vigente }`. |
| `GET /plantillas` | `mensajeria.ver` | §6.3 con variables y medios aprobados. |
| `GET/POST /canales`, `POST /canales/{id}/actualizar\|activar\|desactivar` | `mensajeria.configurar` | WhatsApp Cloud API: **varios números por empresa** (credenciales cifradas, nunca se devuelven). |
| `POST /canales/{id}/configurar` | `canales.configurar` | Usos (avisos, soporte, cobros, ventas), cola y número de avisos de la empresa (uno activo). |
| `GET/POST /canales/{id}/webhook` | público | Verificación y webhook de Meta (`X-Hub-Signature-256`). |
| `GET /canales/{id}`, `POST /canales/{id}/probar` | `mensajeria.configurar` | Detalle y prueba de conexión con la Graph API (`probar`: solo personas con sesión). `Canal` trae `conexion`, la última prueba, `webhookVerificadoEn`, `ultimoMensajeEn`, `*GuardadoEn` y `webhookUrl` (contratos/conversaciones.md §1.1). |

## Reglas (§6.5)

Una integración (Argos) solo pide las plantillas de Argos de §6.3 (`pide: argos`); las de Iris
(`boleta_*`, `reconexion_temporal`, `promesa_aceptada`, `corte_programado`, con texto libre) y
`prioridad: urgente` le dan 422 (`plantilla_no_permitida` / `validacion`).

Al pedir el aviso, en este orden: permiso registrado (`sin_permiso`), baja vigente (`baja`), teléfono
de la instantánea de Argos, refrescada si tiene más de 24 h (`sin_contacto`), canal de la empresa que
admite avisos con la plantilla aprobada (`canal_no_disponible`) y 3 avisos automáticos por cliente y
día (`limite_diario`; `urgente` lo salta, solo `corte_programado`). Al enviar: horario de silencio
21:00–07:00 Guatemala (espera; al terminar, si venció su variable de caducidad, `fallido`/`vencido`),
20 por minuto por número remitente y pausa del número si Meta baja su calidad o corta por spam.
Fallas del canal: `numero_invalido`, `rechazado_por_canal`; temporales se reintentan y al final
`agotado`. Si Meta rechaza el token (401/190) o los permisos (códigos 10 y 200–299; un 403 con otro
código no) al enviar, el número queda marcado (`ultimo_estado`, `rechazado_por_envio`) y sale
`canal_mensajeria.probado` con `origen: envio`; el siguiente envío aceptado lo devuelve a conectado; hacia Argos
el motivo sigue siendo `rechazado_por_canal`, y en la bandeja el mensaje lleva `token_invalido` /
`sin_permiso_meta` y, para quien administra los números, `codigoFalla` (solo números). Un aviso en cola sin acuse en 72 h también termina `agotado`.

Canales: `Adaptador` (WhatsApp Cloud API y el simulado). El simulado solo con
`IRIS_MENSAJERIA_SIMULADO=true` (dev y CI; el proceso no arranca con él si `IRIS_BASE_URL` es https en
un host no local); sin él, una empresa sin canal da `canal_no_disponible`. Del webhook de Meta solo
cuentan los cambios con el `phone_number_id` del canal (una app puede servir a varias empresas); los
demás se descartan y quedan anotados en `mensajeria.entrantes.error`.
WhatsApp por QR y Telegram son de fases siguientes: QR declarará `PermiteAvisos() = false`.

## Webhook del corte manual (contrato con Argos 0.15.0 §6.6 y §13.2)

`corte_manual.estado_cambiado` (lo emite campo) va a Argos solo con contrato ≥ 0.15.0, solo al conector que pidió el corte
(`conector_origen`, como `tecnico.argos_*`), solo con la empresa en su alcance y solo con los campos del
contrato (`solicitud_id`, `empresa_id`, `version`, `estado`, `motivo_codigo`, `referencia`, `referencia_tipo`,
`ocurrido_en`): nunca la orden interna ni el servicio. Prueba: `webhooks_corte_test.go`.

## Webhooks del vínculo del técnico (contrato con Argos 0.14.0 §6.6)

`tecnico.argos_vinculado` / `tecnico.argos_desvinculado` van solo al conector del que salió el vínculo
(`webhooks_salida.conector_origen`) y en las empresas de su alcance. Un vinculado espera el `2xx` del
desvinculado anterior del mismo `id_externo` (otro técnico) o del mismo técnico con versión menor (cambio de
`id_externo`), también si ese desvinculado sigue en el outbox sin publicar (relay en backoff). Si ese desvinculado ya no va a salir solo (su webhook agotó o el relay no lo pudo publicar) o la espera pasa de 24 h, el vinculado queda `agotado` a la vista (`ultimo_error` con `depende_de:`) y se reenvía a mano. Al programar
un `tecnico.argos_*` cuyo conector de origen fue reemplazado por el activo de la misma instancia de Argos
(una reconexión con el evento aún en el outbox), el origen pasa al activo. Un omitido guarda su motivo como
prefijo de `ultimo_error` (`sin_receptor`, `otro_conector`, `empresa_no_permitida`). Un webhook `agotado`
se reenvía con `POST /mensajeria/webhooks-salida/{id}/reenviar`
(`integraciones.reenviar_webhook`, auditado; evento `integracion.webhook_reenviado`; de otra empresa que la
activa, 404).

## Eventos

Emite (outbox; detalle en `.claude/integration/contratos/eventos.md`):
`aviso.creado`, `aviso.enviado`, `aviso.entregado`, `aviso.leido`, `aviso.fallido`, `aviso.bloqueado` (0.15.1),
`consentimiento.registrado`, `contacto.baja`, `canal_mensajeria.creado`, `canal_mensajeria.actualizado`,
`canal_mensajeria.activado`, `canal_mensajeria.desactivado`, `canal_mensajeria.calidad`, `canal_mensajeria.probado`.

Consume: `aviso.entregado`, `aviso.fallido`, `aviso.bloqueado` (solo los de origen `argos`) y `contacto.baja` (suscriptor
`mensajeria.webhooks` en el relay de `cmd/worker`) para los webhooks hacia Argos (§6.6): cuerpo
`{ id, evento, ocurrido_en, payload }`, `X-Webhook-Id` = `id` (el del evento del outbox, un UUID sin `.`), firma v1 con
el secreto que Argos entregó en el canje (y, desde la 0.19.0 §1.6, también la v2 sobre el id, `v1=…,v2=…`, solo si
Argos declara `capacidades.firma_v2` en `GET /integraciones/iris/estado`, guardada en `capacidades_firma_v2`; sin la
marca, solo v1, y nunca deja de mandar la v1), reintentos a 1 min, 5 min, 30 min, 2 h y 12 h, y solo al
conector Argos activo con contrato ≥ 0.6.0 (si no, `omitido`). Cada aviso emite un solo webhook final.
`aviso.bloqueado` va solo a un conector con contrato ≥ 0.15.1 y con la empresa en su alcance.

Webhooks Iris → Argos de 0.9.0 (§6.6, B9): `ticket.estado_cambiado`, `ticket.respondido` y
`solicitud_servicio.estado_cambiado`, solo a conectores con contrato ≥ 0.9.0, solo con `cliente_id` y
con la empresa en el alcance del conector (si no, `omitido`), sin cuerpo, notas ni motivos escritos.

## Recordatorios que entrega Iris (`avisos_auto.go`, contrato con Argos 0.15.0 §13.3, bloque C, B35)

Argos decide qué y cuándo; Iris entrega por los canales que declara. **Hoy Iris solo entrega por
WhatsApp**: correo y Telegram los sigue mandando Argos (C4).

- **Qué declara (C1, C8, C11, C12).** `GET /integraciones/argosisp/capacidades` (lo atiende la API, no
  este proceso) suma `capacidades.mensajeria[] { empresa_id, entrega_auto, canales[{ canal, codigos }] }`,
  calculado por `DeclararMensajeria` con la base compartida, **solo** a un conector que informó contrato
  ≥ 0.15.0 y solo con las empresas de su alcance (todas las registradas con alcance global). `whatsapp`
  se declara solo con un número de avisos propio, o prestado con el uso `avisos` y marcado como su
  número de avisos, activo, conectado y sin el token rechazado por Meta (en desarrollo, el simulado).
  `codigos`: los de Argos (§6.3) con plantilla aprobada, sin pausa y con el uso `avisos` en la cuenta
  dueña del número (con préstamo, la de quien presta); una reclasificada a marketing sin permiso sale.
  `entrega_auto` = al menos un canal.
- **`canal_preferido: auto` (C2, C10, C14).** `canales_permitidos` opcional (ausente = todos los
  declarados). 422 `canal_no_permitido`: la lista sin `auto`, vacía, repetida o con un canal no
  declarado, y `auto` de un Argos < 0.15.0. Un solo canal por aviso, en el orden de la empresa: pasa al
  siguiente solo al decidir (antes del primer envío) y solo por causas del canal (sin permiso, baja de
  ese canal, sin contacto, canal caído o sin la plantilla); sin ninguno, `bloqueado` con
  `canal_no_disponible` y `detalle` (`whatsapp: sin_permiso`). Un fallo después del envío es final; hay
  un solo webhook final con el canal real. Una baja que llega después de encolar (también con `auto`)
  cierra el aviso con su único webhook final: `aviso.fallido`, `rechazado_por_canal`, detalle `baja`.
- **0.15.1 (§6.6 y §13.3, bloque C de §10.15).** Solo con contrato acordado ≥ 0.15.1
  (`conector.ContratoAcordado`) y la versión de Iris ≥ 0.15.1 (`Config.ContratoIris`, por defecto
  `argos.ContratoIris`, que sigue atrás hasta tener todas las partes de la 0.15.1), y solo en avisos de
  Argos. Un aviso `auto` en cola que nunca salió (sin envío en curso ni intentos) y se queda sin canal
  antes del primer envío (una baja, el número de avisos desconectado durante el silencio o la pausa, o
  el préstamo del número revocado, C2), con su empresa en el alcance del conector (fuera, sigue lo de la
  0.15.0: `aviso.bloqueado` se omitiría al entregarlo), queda `bloqueado` con `canal_no_disponible` y
  `detalle` (`whatsapp: baja`, `whatsapp: prestamo_revocado`) y emite un solo
  `aviso.bloqueado`; después no hay `aviso.entregado` ni `aviso.fallido`, y Argos lo reenvía por sus
  canales (C12). Con un canal explícito, la baja posterior al encolado termina en `aviso.fallido` con
  motivo `baja` y sin `detalle`. Con un contrato menor, sigue lo de la 0.15.0 (webhook y `GET /avisos/:id`). El mismo `envio_id` con otro `canal_preferido` es 422
  `idempotencia_reutilizada`. El tope diario no es causa del canal (`limite_diario`).
- **Contactos (C13).** Las copias a contactos con `avisos` salen solo si el canal del titular es
  WhatsApp, con el permiso de cada número; la caché (`integracion.argos_contactos`) marca `quitado` y no
  borra. Regla escrita para cuando haya correo: con `auto`, el correo va solo al titular.
- **Códigos nuevos (§6.3)** `corte_proximo`, `promesa_por_vencer`, `debito_fallido` (`reintenta_el`
  opcional), `debito_desactivado`, `suscripcion_suspendida` y `suscripcion_reactivada` (`concepto`), con
  sus sugeridas utility. `concepto` (también opcional en `factura_por_vencer` y `factura_vencida`): 1 a
  60 caracteres tras normalizar con NFKC, sin caracteres Unicode Cc, Cf, Zl ni Zp (saltos de línea,
  U+0085, U+2028, U+2029, de formato), sin 4 o más espacios seguidos y sin nada con forma de enlace (un
  punto seguido de dos o más letras, `/` o `@`), o 422 `variable_invalida`. `IRIS_MENSAJERIA_SIMULADO`
  tampoco arranca la API con una `IRIS_BASE_URL` https pública (el simulado declara todos los códigos). Una
  opcional nunca va vacía a Meta: por posición solo van las obligatorias; con mapa de datos, si la
  plantilla la pide y el aviso no la trae, `canal_no_disponible`.
- **Vencimiento (C9).** `corte_proximo` en `fecha_corte`, `promesa_por_vencer` en `vence_en`,
  `debito_fallido` en `reintenta_el` o a las 72 h, `factura_por_vencer` en `vence_en`, y las demás de
  Argos a las 72 h (las de Iris sin caducidad no vencen). Vencido: `aviso.fallido` con `vencido`, al
  prepararlo y en el barrido de 72 h si nunca salió. Silencio y tope diario como siempre.
- `suscripcion_id` y `recordatorio { disparador, orden }` se guardan (informativos); la clave no cambia.
- **WhatsApp por QR (§6.1, confirmado por el líder).** El «QR» de §6.1 del contrato es la sesión de un
  teléfono con una librería no oficial. Los números que Iris conecta por QR son coexistencia con la
  Cloud API (salen plantillas aprobadas) y sí mandan avisos. **Iris no tiene hoy ningún canal de sesión no
  oficial** (el check de `mensajeria.canales.tipo` solo admite `whatsapp_cloud`); `canalParaAvisos` deja
  fuera de los avisos (de Argos y de Iris) y de `capacidades` cualquier tipo que no sea `whatsapp_cloud`,
  así que si se agrega uno queda excluido sin más cambios (`TestCanalParaAvisos`).

## Aviso de una falla general (`avisos_falla.go`, contrato con Argos 0.13.0 §3.11, B30)

El worker consume `soporte.aviso_falla` y pide un aviso como cualquier otro (`EnviarAviso`, actor
sistema), con las plantillas `falla_general` y `falla_general_resuelta` (las pide solo Iris, sin
variables: nunca el servicio ni la dirección). Aplican las reglas de §6.5: permiso de contacto, baja,
límite diario, horario de silencio y plantilla aprobada. Clave `iris:falla:<incidente>:<cliente>:<tipo>`:
un evento repetido no manda otro. El aviso lo crea el worker y lo manda este proceso (su cola).

## Plantillas de WhatsApp por cuenta (`plantillas_wa_*.go`, `plantillas_whatsapp.sql`)

Contrato: `.claude/integration/contratos/plantillas-whatsapp.md`. Las plantillas viven por cuenta
(WABA) en `mensajeria.plantillas_whatsapp` (con historial, estado de la cuenta y ajustes por empresa);
la empresa dueña decide los usos (`avisos`, `conversaciones`, `asistente`) y qué códigos del catálogo
atiende cada una (`codigos[]`). Una WABA es de una sola empresa (`plantillas_whatsapp_cuentas`,
`plantillas_wa_canal.go`): otra empresa no puede registrar números en ella (409
`waba_de_otra_empresa`) y la WABA de un número manual se comprueba en Meta con su token. Argos sigue pidiendo por código: `plantillasDeCanal` resuelve número → cuenta →
plantilla aprobada con ese código (un número sin WABA usa todavía `canales.plantillas`). Al enviar,
cada variable recibe su dato (`parametros`): las variables del aviso, los derivados (`monto_con_moneda`,
`fecha_corte`) y la instantánea de Argos (`cliente_nombre`, `cliente_codigo`, `plan`, `empresa_nombre`).

- En la bandeja (`conv_plantillas.go`, contrato §2.1): `GET …/plantillas` lista todas las de la cuenta
  del número (con o sin código), con su texto real y sus datos; las que no se pueden mandar, con su
  motivo. Se envían por `plantillaId` (columna `conversacion_mensajes.plantilla_wa_id`) y se revisan
  otra vez al salir (`plantilla_no_disponible`, `dato_faltante`). `conv_falla.go` traduce el código de
  Meta de un mensaje fallido a `causaFalla` (texto y qué hacer; nunca el texto de Meta).
- Casos sin Meta (`plantillas_wa_casos.go`): listar, ver, datos, cuentas, validar (reglas de Meta de
  `plantillas_wa_validar.go`), crear y editar borradores, usos, ajustes (marketing apagado de fábrica)
  y sugeridas (7 de fábrica).
- Con Meta (`plantillas_wa_acciones.go`, `plantillas_wa_meta.go`): enviar, editar en Meta (1 cada 24 h
  y 10 en 30 días si está aprobada), borrar (por `hsm_id`; el nombre de una aprobada queda bloqueado 30
  días) y reanudar. Dos casos con la llamada a Meta en medio; antes de crear o leer se comprueba
  `whatsapp_business_management` en `GET /me/permissions`. El error de la cuenta (sin permiso, token,
  Meta caída) queda en `plantillas_whatsapp_cuentas`.
- Sincronización (`plantillas_wa_sync.go`): botón (encola y responde 202; 429 antes de 2 minutos), job `mensajeria.sincronizar_plantillas` (único por
  cuenta; el mantenimiento lo encola entre las 2:00 y las 5:00 de Guatemala) y webhook
  (`message_template_status_update`, `template_category_update`, `message_template_quality_update`,
  procesados en el job de entrantes; solo de la empresa dueña, descartando lo más viejo que
  `estado_en` y cada aviso una vez). Lo que Meta borra queda «Borrada en Meta», nunca se elimina.
- Emite `plantilla_whatsapp.creada`, `.actualizada`, `.enviada`, `.estado_cambiado`,
  `.categoria_cambiada`, `.calidad_cambiada`, `.borrada`, `.sincronizada` y
  `plantillas_whatsapp.ajustes_cambiados`. No consume eventos.
- **Lectura de Argos** (`plantillas_wa_argos.go`, contrato con Argos 0.13.0 §6.7, B32):
  `GET /api/v1/integraciones/argosisp/plantillas-whatsapp?empresa_id=` con
  `plantillas_whatsapp.leer_integracion` (solo el rol `integracion_argos`). La API la reenvía a este
  proceso como un delegado más (`RutaPlantillasArgos`). Solo el token de integración (otro actor: 403
  `solo_integracion_argos`) y solo empresas de su alcance (403 `empresa_no_permitida`). Devuelve
  `{ data: [{ nombre, idioma, categoria, estado, codigos_aviso[], vista_previa }] }`: las plantillas
  con el uso `avisos` (o sin usos, las migradas) de las cuentas de las que la empresa es dueña y de la
  cuenta de un número prestado activo cuyo préstamo incluye `avisos`; sin borradores ni borradas, y
  las de marketing solo con marketing activado por la dueña. `codigos_aviso` solo trae códigos del
  catálogo de §6.3; `vista_previa` es el cuerpo con `{{dato}}`. Nunca el id de la cuenta, el id de
  Meta ni el motivo de un rechazo. No audita la lectura correcta (como `GET /mensajeria/plantillas`).
  Los números sin cuenta (`wabaId` vacío, con su mapa propio) no salen: no tienen estado de Meta.
  Desde 0.16.1 cada plantilla trae `ruta`: la ficha en el panel, relativa
  (`/administracion/plantillas-whatsapp/{id}?empresa={empresa_id}`, con el id interno de Iris y la
  empresa dueña de la cuenta; sin `?empresa=` si es de la instalación sin empresa). Argos la abre con
  la URL del conector o la manda como destino del autologin (`destino: { tipo: plantilla_whatsapp, ruta }`);
  `?empresa=` solo lo aplica el autologin (`/sso/entrar`), nunca un enlace directo.

## Chat interno del equipo (fase 1)

Contrato completo (endpoints, payloads, SSE, reglas de la cola sin conexión):
`.claude/integration/contratos/chat.md`. Código en `chat_*.go` y `chat.sql`; rutas bajo
`/api/v1/mensajeria/chat`, permisos `chat.ver`, `chat.enviar` y `chat.supervisar`.

- **Conversaciones** (`mensajeria.chat_conversaciones`, con `empresa_id`): `directa` (una por par y
  empresa), `cuadrilla` (una por cuadrilla y empresa) y `orden` (una por orden). Los miembros de
  cuadrilla y orden **no se copian**: la función `mensajeria.chat_visibles` los deriva al leer de
  `agenda.tecnicos`, `agenda.cuadrilla_zonas` y `campo.ordenes` (técnico asignado), más el alcance de
  `chat.supervisar` del actor (global, zona o cuadrilla). `chat_miembros` guarda solo los explícitos:
  los dos de una directa y el despacho que se une a un hilo de orden, que solo lo sigue viendo
  mientras su `ordenes.ver` (con alcance) cubra la orden. Las directas nunca se ven por alcance. Lo
  que no se ve es 404.
- **Mensajes** (`chat_mensajes`): id uuid v7 del cliente (mismo id y contenido → 200, otro contenido
  → 409). La `Idempotency-Key` la aplica el caso (queda en el mensaje; `IdempotenciaPropia` saca del
  middleware el envío y el abrir, para no guardar respuestas con texto). Texto plano ≤ 4000, una foto
  (`nucleo/adjuntos`, entidad `chat_conversacion`, registrada con `RegistrarAdjuntos` en cmd/iris y
  cmd/worker) y/o ubicación. `seq` por conversación en orden de llegada. Nunca se editan; el autor
  los elimina en 15 min: lápida sin contenido ni `hash_contenido`. 30 por minuto por usuario (429),
  con el reloj del módulo.
- **Fotos:** un filtro de adjuntos (`adjuntos.RegistrarFiltro`) solo deja ver la foto mientras un
  mensaje sin eliminar la muestra. Al eliminar el mensaje, `adjuntos.Retirar` la deja rechazada
  (`retirado`) y, tras el COMMIT, se borra del almacén (`Config.Almacen`, el mismo de la API). El
  mantenimiento retira las fotos nunca enviadas sin actividad en `ChatFotosSinEnviar` (48 h).
- **Lecturas** (`chat_lecturas`): puntero por usuario que solo avanza; no leídos = mensajes de otros,
  sin eliminar, después del puntero.
- **Tiempo real:** `chat_eventos` es el feed (`mensaje_nuevo`, `mensaje_eliminado`, `leido`,
  `conversacion_actualizada`). Cada escritura toma el candado de su empresa hasta el COMMIT y hace
  `NOTIFY iris_chat '<empresa>'`: dentro de una empresa los ids quedan en orden de COMMIT y el cursor
  nunca salta un evento. `EscucharChat` (cmd/mensajeria) despierta los flujos SSE de esa empresa;
  cada flujo relee el feed con la misma consulta que `GET /chat/cambios` (sondeo), filtrada por lo
  que el usuario ve. Latido cada 25 s, cierre a los 30 min (reconexión con Last-Event-ID) y purga a
  los 7 días en el mantenimiento (cursor más viejo → 410). `leerFeed` lee la cabeza de la empresa
  antes que los eventos (un evento que confirma en medio no se salta).
- **Seguridad del flujo:** en cada latido y antes de entregar, `identidad.Revalidar` vuelve a leer la
  sesión o el token (vigente, usuario activo, en la empresa) y el alcance sale de los permisos de
  ese momento; si falla, se cierra. Topes: `ChatSSEPorUsuario` (5; el sexto, 429
  `demasiados_flujos`), `ChatSSEMax` (`IRIS_CHAT_SSE_MAX`, 1000; 503 `flujos_agotados`) y un
  semáforo de `ChatLecturas` (16) lecturas del feed a la vez. El flujo quita el ReadTimeout del
  servidor y pone un plazo por escritura; el proxy de la API (`servidor.ProxyHacia`) solo en la
  lista cerrada de flujos (`GET /api/v1/mensajeria/chat/eventos` y
  `GET /api/v1/mensajeria/conversaciones/eventos`, rutas exactas, sin cuerpo ni escapes) usa un plazo de escritura móvil
  (60 s) y un máximo de 31 min, y ReverseProxy copia cada evento sin búfer. Un flujo SSE nuevo debe
  entrar en esa lista (`rutasFlujoSSE` en `nucleo/servidor/proxy.go`) o la API lo corta a los 60 s.
- **Auditoría:** abrir una conversación nueva, enviar, eliminar y agregar un miembro, con los ids y
  nunca el texto. Listar, ver, leer, cambios y el flujo no dejan fila. Los logs no llevan cuerpos.
- `Config`: `ChatPorMinuto` (30), `ChatPlazoEliminar` (15 min), `ChatLatido` (25 s),
  `ChatDuracionMax` (30 min), `ChatRetencion` (7 días), `ChatSSEMax`, `ChatSSEPorUsuario`,
  `ChatLecturas`, `ChatFotosSinEnviar` y `Almacen`.

- **Panel (chat.md §2.1–§2.3, §3.2; `chat_panel.go`):**
  - *Menciones* (`chat_menciones`, con `empresa_id` y `seq`): `menciones[]` al enviar (hasta 20),
    validadas contra `MiembrosChat` (quienes ven la conversación; nunca el autor). Entran en el hash
    del contenido (otro conjunto con el mismo id → 409) y se borran al eliminar el mensaje. Cuentan
    en `menciones` de la conversación, del `EventoChat` y de `GET /chat/resumen` hasta leerlas.
  - *Miembros:* `MiembrosChat` (consulta única) da quién ve la conversación y por qué (`directa`,
    `tecnico`, `despacho`, `agregado`, `supervision`); la usan `GET …/miembros`, los
    `destinatarios[]` del push y la validación de menciones. `POST …/miembros` (`chat.supervisar` con
    alcance sobre la orden) guarda el miembro `agregado` (con `agregado_por`), que `chat_visibles` deja
    ver sin depender de `ordenes.ver`.
  - *Solo lectura:* el hilo de una orden `cerrada`, `fallida` o `cancelada` no acepta mensajes nuevos
    ni miembros (422 `conversacion_cerrada`); se deriva del estado al leer. Un reenvío de un id que ya
    llegó sigue respondiendo 200 y eliminar lo propio dentro de los 15 min sigue permitido.
  - *Listas:* `q` en `GET /conversaciones` (título), `GET /chat/ordenes/{id}/conversacion` (sin crear
    ni unirse), `GET /chat/personas` (paginada) y `GET /chat/cuadrillas` para «Nuevo mensaje».
  - *Resumen:* `GET /chat/resumen` reutiliza el resultado de hace menos de 2 s por usuario y empresa
    (`cacheResumen`, en memoria del proceso); `POST /leer` olvida el del usuario al confirmar.
  - *Cierre a la vez:* el estado de la orden se lee sin bloquearla; un mensaje o un miembro que llega
    justo con el cierre puede quedar (aceptado, chat.md §1).
  - *Deshacer:* no hay «restaurar» en el servidor; el panel retrasa la eliminación 5 s (chat.md §3.1).

Emite `chat.conversacion_creada`, `chat.mensaje_enviado` (con `destinatarios[]` para el emisor de
push), `chat.mensaje_eliminado`, `chat.mencion` (uno por mencionado; lo consume
`internal/notificaciones`) y `chat.miembro_agregado`. No emite `chat.leido` (ver
`contratos/eventos.md`). No consume eventos.

## Bandeja de conversaciones con clientes (fase 1, sin IA)

Contrato completo: `.claude/integration/contratos/conversaciones.md`. Código en `conv_*.go` y
`conversaciones.sql`; rutas bajo `/api/v1/mensajeria` (`/conversaciones`, `/colas`, `/etiquetas`,
`/respuestas-rapidas`, `/contactos-iris`). Permisos `conversaciones.*` y `canales.configurar`.

- **Números:** varios por empresa (`usos[]`, `cola_id`); `avisos_empresa` marca el único por el que
  salen los avisos de Argos (`CanalAvisosDeEmpresa`). El número que existía quedó como avisos+soporte.
- **Entrantes:** el webhook de Meta ya guardado en `mensajeria.entrantes` se procesa en el job: cada
  mensaje del número entra a la conversación de (empresa, número, contacto) (`recibirMensaje`),
  deduplicado por wamid; se asocia sola si el número coincide con un solo cliente de la instantánea.
  Los medios se descargan de Meta en `mensajeria.descargar_medio` y quedan en el módulo de adjuntos
  (entidad `conversacion`, `adjuntos.GuardarCompleto`). «Respondió al aviso …» si el cliente contesta
  un aviso de ese número.
- **Medidas de la imagen** (`conv_medidas.go`): al guardar el medio de WhatsApp y al enviar un
  adjunto desde el panel se lee solo la cabecera (≤ 256 KiB, `image.DecodeConfig` de la biblioteca
  estándar: JPEG, PNG y GIF; WebP queda sin medidas) y se guardan `adjunto_ancho` / `adjunto_alto`
  en el mensaje, con la orientación EXIF aplicada (5–8 intercambia ancho y alto). Salen en
  `adjunto.ancho` / `adjunto.alto` (null sin medidas): el panel reserva la proporción antes de
  cargar la foto (4:3 si no hay). Leer la cabecera nunca bloquea el envío.
- **Salientes:** `POST /conversaciones/{id}/mensajes` (idempotente por id del cliente) deja el mensaje
  `en_cola`; `mensajeria.enviar_mensaje` lo manda (texto, medio subido a `/media`, o plantilla).
  Ventana de 24 h, plantillas aprobadas en el número y permiso de contacto (§8 del contrato). Los
  estados de Meta (`sent`, `delivered`, `read`, `failed`) nunca retroceden.
- **Alcance:** solo personas con sesión del panel y `conversaciones.ver` (`alcanceConvDe`): tokens
  de API e integraciones reciben 404 en toda lectura y acción. Luego `conv_visible` — supervisión
  (todas), asignada a mí, de mis colas (miembro o supervisor de la cola), sin cola mientras nadie la
  tiene, o participante (mencionado). Lo demás es 404.
- **Cliente verificado:** la asociación automática o la manual cuyo número es un teléfono del
  cliente en la instantánea quedan verificadas; la manual sin coincidencia la confirma un
  supervisor (`confirmar-cliente`). Sin verificar: ni plantillas fuera de ventana, ni boletas, ni
  promesas. Contactos de Iris: permiso por número (`mensajeria.consentimientos_numero`); `BAJA` por
  chat también lo registra (antes de guardar el mensaje).
- **Medios:** el tipo de un medio entrante sale de sus bytes (`http.DetectContentType`); un tipo
  activo (HTML, SVG, XHTML, XML, JavaScript) se guarda como `application/octet-stream` y se descarga
  siempre como archivo (`attachment`, `nosniff`, CSP `sandbox`). Las boletas solo aceptan JPEG, PNG,
  WebP o PDF por firma.
- **Varios números en una app de Meta:** configura `override_callback_uri` por número en Meta
  (`…/canales/{id}/webhook`). Un cambio de otro `phone_number_id` que llegue a un canal se pasa al
  canal activo de ese número solo si es de la misma empresa y comparte el `app_secret` que verificó
  la firma; si no, se descarta.
- **Estados:** abierta → esperando_cliente (al responder) → resuelta; el cliente reabre. SLA por cola
  (`espera_desde`, `sla_vence_en`; por vencer = 25 % o lo configurado); el mantenimiento emite
  `conversacion.sla_vencido` una vez por espera.
- **Acciones:** crear ticket, orden y prospecto reutilizan `soporte.CrearTicket`, `campo.CrearOrden`
  y `comercial.CrearProspecto` en la misma transacción (cmd/mensajeria los arma; River con
  `SkipUnknownJobCheck` porque sus jobs los trabaja cmd/worker). Boletas: `mensajeria.boletas` y el
  despacho del reloj (`POST /comprobantes` multipart a Argos, reintentos 1 min…12 h). Promesas:
  sincrónicas contra Argos fuera de transacción (`iris:promesa:<id>`); los rechazos de Argos salen en llano (contratos/conversaciones.md §6.5). Cabeceras `X-Iris-Actor` y
  `X-Iris-Conversacion` (§7.1).
- **Contactos:** solo el id del cliente de Argos (los datos salen de la instantánea); coincidencias
  por teléfono con `GET /clientes?telefono=` (o la instantánea si Argos no responde); contactos
  propios de Iris (`mensajeria.contactos_iris`) que se unen a la ficha de Argos. Prospectos por
  cualquiera de sus números (contrato con Argos §3.6, P2, B23): una conversación nueva cuyo número
  no es de ningún cliente (ni de uno ni de varios)
  queda en el único prospecto abierto de su empresa con ese número; las coincidencias listan los
  prospectos a quien los ve (`prospectos.ver` con alcance), sin dirección, plan ni cotización; y
  `contacto.prospectoRestringido` marca el número que no es el principal (no se le comparte la
  cotización, la dirección ni el plan). No emite eventos nuevos.
- **Tiempo real:** feed `mensajeria.conv_eventos` + `NOTIFY iris_conversaciones` + SSE
  (`GET /conversaciones/eventos`) y sondeo (`/conversaciones/cambios`), con los mismos topes (pero
  en un difusor aparte del chat: 5 flujos de bandeja + 5 de chat por usuario y hasta
  2 × `IRIS_CHAT_SSE_MAX` flujos por proceso),
  plazos (latido de 25 s, cierre a los 30 min), revalidación y exención en el proxy de la API que el
  chat; purga a los 7 días (`chat_estado.conv_purgados_hasta`).
- **Auditoría:** cada acción; el texto de los mensajes y notas nunca (solo id, tipo y hash).

Emite (detalle en `contratos/eventos.md`, «Conversaciones con clientes»): `conversacion.*`,
`contacto_iris.*` (también `contacto_iris.consentimiento`), `cola.*`, `etiqueta.*`, `respuesta_rapida.*`, `boleta.*`, `promesa.solicitada`.
Consume `argos.comprobante_resuelto` (webhooks `comprobante.*` de Argos; ver «Aprobar y rechazar boletas») y
`argos.promesa_cambiada` (webhooks `promesa.*`; ver «Reconexión sin personal de caja»).

### Reconexión sin personal de caja (`conv_reconexion_sin_personal.go`, contrato con Argos 0.8.0 §7.3, B4)

- **Motivo, lo decide el servidor:** fuera del horario hábil, `fuera_de_horario` (como en 0.7.1). En horario
  hábil, `sin_personal` solo si la empresa lo encendió (`mensajeria.ajustes_reconexion`, apagado de fábrica,
  `GET /asistente/reconexion` y `POST /asistente/reconexion/actualizar`, permiso `mensajeria.asistente_configurar`,
  solo admin), el Argos activo informa contrato ≥ 0.8.0 (`argos.SoportaSinPersonal`; `ContratoIris` sigue en
  0.7.1 hasta que el líder lo suba) y la empresa tiene personas con el rol `caja` pero ninguna disponible en la
  bandeja en ese momento (`CajaDeEmpresa`: sesión vigente, dentro de su horario y con actividad reciente).
  Un rol `caja` asignado con alcance de zona o cuadrilla cuenta igual para toda la empresa (la disponibilidad
  de la bandeja es por empresa, no por zona). `GET /asistente/reconexion` dice además si la acción
  `reconexion_temporal` está encendida en algún perfil (`accionEncendida`): sin ella no se pide ninguna. Si no,
  `422 reconexion_no_corresponde` sin llamar a Argos. La herramienta `pedir_reconexion` no lleva argumentos: el
  cliente ni el modelo pueden elegir el motivo. Verificación fuerte y boleta registrada, siempre.
- **Auditoría:** el intento (también rechazado) anota el criterio: `fuera_de_horario`, `sin_personal_encendido`,
  `argos_080`, `caja_total`, `caja_disponibles`; la fila guarda `caja_total` y `caja_disponibles`.
- **Lo que lee el cliente:** el modelo escribe la marca `{{reconexion}}` y el servidor pone
  `FraseReconexion` («La reconexión temporal vale hasta las 10:00 de la mañana del jueves 19 de noviembre; su
  comprobante queda pendiente de revisión»; a las 00:00, «la medianoche del miércoles 18 (00:00 del jueves 19)»).
  Si falta la marca, la frase se agrega al final. Un texto con «medianoche», una hora de corte («se corta», «se
  le suspende») o que le pone fecha u hora a la reconexión no se envía. La plantilla `reconexion_temporal` pasa
  `hasta` a hora de Guatemala con el mismo texto.
- **Webhooks `promesa.*`:** `argos.promesa_cambiada` → `conversaciones.reconexion_argos` guarda `argos_estado`,
  `argos_motivo` (el `motivo_reconexion` de Argos), `argos_fin_motivo` y, si sigue activa, `hasta`; deja
  `reconexion_actualizada` en el hilo y emite `reconexion.actualizada`. Un `vence` pasado o a más de 49 h no
  se copia a `hasta`; tampoco se cree un `hasta` así en la respuesta de Argos (queda aceptada sin fecha, no
  se le dice nada al cliente y pasa a una persona). Una reconexión repetida que ya terminó o venció
  responde `NoVigente` y el asistente no la vuelve a anunciar.
- **Aviso al cliente de cómo terminó (§7.3 «Cómo termina»):** el final deja `argos_aviso = pendiente`; el
  mantenimiento del proceso de mensajería (que encola los envíos) manda una sola vez el texto del servidor
  (`TextoFinReconexion`: cumplida, incumplida, cancelada por comprobante rechazado o vencida sin revisar),
  sin montos ni hora de corte, solo dentro de la ventana de 24 h. Fuera de la ventana no hay plantilla
  aprobada para los finales (§6.3), así que queda `sin_aviso` y el final se ve en el hilo. Solo se avisa el
  final de una reconexión aceptada y con `hasta` (la que Iris anunció), a la misma empresa y el mismo cliente
  de la reconexión (si la conversación pasó a otra empresa o se desasoció, `sin_aviso`), con el
  consentimiento de ese cliente. Un error de negocio o un final con más de 24 h cierra el aviso como
  `sin_aviso` para no bloquear la cola. Candados en el orden de `PedirReconexion`: conversación y después
  reconexión. Los `promesa.*` de una empresa fuera del alcance del conector se descartan, y los de otro
  cliente no tocan la reconexión. Emite `reconexion.cliente_avisado`.
- **Emite:** `reconexion.solicitada` (motivo `sin_personal`), `reconexion.actualizada`, `reconexion.cliente_avisado`,
  `reconexion.ajustes_cambiados`.

### Gestiones de cobro (`gestiones_cobro.go`, `gestiones_cobro.sql`, contrato con Argos 0.13.0 §3.12, B31)

- `POST /conversaciones/{id}/gestiones-cobro` (`conversaciones.registrar_gestion_cobro`: admin, supervisor,
  soporte y caja) `{ tipo, resultado, ocurridoEn, servicioId? }` y `GET` (las 100 más
  recientes, con `conversaciones.ver`). `tipo` y `resultado` son las listas cerradas de §3.12; sin texto
  libre, montos ni teléfonos (un campo de más es 422). `ocurridoEn` entre ahora − 7 días y ahora + 5 min
  (422, regla `ventana`). `servicioId` debe ser del cliente según la instantánea.
- **Quién habla** sale del rol de la conversación (`rolDeConversacion`, B22), nunca del cuerpo:
  - titular → sin `X-Iris-Contacto`: el teléfono o el móvil del cliente y también **un número cuyo
    cliente confirmó un supervisor** (`verificado_por`) o que pasó la verificación fuerte, como en el
    resto de la atención;
  - un contacto de la caché de Argos (el de `contacto_argos_id` si la conversación se asoció por él) →
    su `contacto_id`. Necesita el permiso «pagar» (403 `permiso_de_contacto`) y solo sus servicios
    (403 `servicio_fuera_del_contacto`). Con servicios acotados, la gestión lleva el servicio: el único
    suyo o, si tiene varios, 422 en `servicioId`;
  - un servicio de otro cliente a cargo de quien habla (§3.8, B25: José y el servicio de su mamá) →
    la gestión va a `POST /clientes/<dueño>/gestiones-cobro` con `X-Iris-Contacto` = el contacto de
    quien habla en ese cliente, con el permiso «pagar» de ese vínculo (403 `permiso_de_contacto`);
  - sin rol (otro número «verificado» sin `verificado_por`, o asociado por un contacto que ya no tiene
    el número) → 422 `cliente_sin_confirmar`: nunca sale a nombre del titular.
- `Idempotency-Key` obligatoria (400 `idempotency_key_requerida`, con su propio mensaje). `servicioId` debe ser del cliente
  **y de la empresa** de la conversación según la instantánea.
- Solo con el **cliente confirmado** (422 `sin_cliente`, `cliente_sin_confirmar`) y con Argos en
  contrato ≥ 0.13.0 (409 `argos_sin_gestiones`; sin conector, 409 `argos_apagado`).
- Se guarda en `mensajeria.gestiones_cobro` (id UUID v7 = `gestion_id`) y sale a Argos por
  `integracion.pendientes` (operación `registrar_gestion_cobro`, `POST /clientes/:id/gestiones-cobro`,
  `Idempotency-Key = iris:gestion:<gestion_id>`, `X-Iris-Actor` y, si quien habla es un contacto,
  `X-Iris-Contacto`).
  El cuerpo lleva solo `tipo`, `resultado`, `ocurrido_en`, `origen_tipo = conversacion`,
  `origen_id = c-<id>` y `servicio_id?`. La respuesta y la lista dicen cómo va el envío (`envio`).
- Asistente de IA: el caso acepta al actor `asistente_ia` (X-Iris-Actor `asistente_ia`), pero
  `promete_pagar` y `pago_informado` exigen una promesa de Argos (activa o por aprobar) o un comprobante
  (registrado o aprobado) en la conversación (422 `sin_respaldo`). El rol interno `asistente_ia`
  todavía no lleva el permiso: falta la herramienta del asistente que la registre.
- Emite `gestion_cobro.registrada`. Idempotency-Key opcional (la responde el middleware común).
- No existe todavía el origen `orden` (una visita de cobro desde la app de campo) ni `llamada` (desde
  la ficha de una llamada): hoy toda gestión nace de la conversación.

### Aprobar y rechazar boletas (`boletas_decidir.go`, `boletas_rutas.go`, `boletas.sql`)

Contrato con Argos 0.7.0 §7.7 (pedido B3); la API está en `contratos/conversaciones.md` §6.4.1.

- **Acciones:** `POST /boletas/{id}/aprobar` (`boletas.aprobar`) y `POST /boletas/{id}/rechazar`
  (`boletas.rechazar`); `GET /boletas/{id}` y `GET /conversaciones/{id}/boletas` con `puedeDecidir`.
  Solo una persona con sesión del panel que vea la conversación (token, integración o el sistema —así
  actúa el asistente de IA—: 403 `solo_personas`).
- **Llamadas sincrónicas contra Argos fuera de transacción** (como las promesas, y nunca por
  `integracion.pendientes`): un caso previo revisa permiso, visibilidad, estado y contrato ≥ 0.7.0;
  se llama a Argos (`X-Iris-Actor: usuario:<id>`, `X-Iris-Conversacion`, `iris:aprobar:<comprobante>` /
  `iris:rechazar:<comprobante>`) y un caso final guarda lo que Argos decidió. Los errores de Argos se
  traducen en `alFallar` (nunca su `detail`). Argos caído: 502 `argos_no_disponible`.
- **Idempotencia propia** (`rutaBoletaPropia`): el middleware no guarda la respuesta; la clave hacia
  Argos sale del comprobante y repetir la misma decisión devuelve la boleta como quedó.
- **Solo Argos cambia el estado** (`aplicarResolucion`, con la boleta en `FOR UPDATE`): la respuesta
  200 de Argos, o lo que diga `GET /comprobantes/:id` al confirmar un webhook o en una relectura
  (`comprobante_revisado`, `otra_persona_decidio`). De `registrada` a resuelta, una vez: mensaje de
  sistema, aviso al cliente, auditoría y `boleta.aprobada` / `boleta.rechazada`. Mismo estado: solo
  completa quién decidió. Otro estado: gana Argos (`boleta.corregida`, sin otro aviso). Orden de
  candados: boleta y después conversación (igual que el despacho de boletas).
- **Aviso al cliente** (`avisarBoleta`, `motivoParaCliente`): texto con la ventana abierta; plantilla
  aprobada y permiso con la ventana cerrada; si no, `sin_aviso`. En un rechazo va un texto fijo
  según la causa (`textosCausa`); el motivo libre (de Iris o de la caja de Argos) solo se agrega si
  pasa `motivoSeguro`: lista blanca sobre el texto normalizado con NFKC y sin caracteres `Cf` (letras
  del español, espacios y `,;:¿?¡!()`; ningún dígito ni punto).
- **Auditoría:** el intento queda auditado antes de llamar a Argos (`fase: intento`). Si el guardado
  falla después del 200 (la persona ya no puede), lo aplica el sistema (`respuesta_sin_sesion`).
- **Quién decidió:** la persona de la sesión en la respuesta directa; en webhook y relectura, el
  `verificado_iris_actor` del comprobante (0.7.1, opcional) si es un usuario persona de esta
  instalación. Nunca `iris_actor` (es quien registró la boleta).
- **`montoEsperado`** (`exigirMonto`): se compara con la boleta y con el comprobante releído antes de
  aprobar; si no coincide, 409 `monto_cambio` con `montoActual`.
- **Webhook:** es solo un aviso. El worker (`SuscribirComprobantes`) exige `empresa_id` y marca la
  boleta de ese comprobante en esa empresa (`boletas.resolucion`). El despacho de este proceso
  (`despacharResoluciones`, cada 10 s) la confirma pasada `GraciaResolucion` (20 s): relee
  `GET /comprobantes/:id`, valida comprobante, canal `iris` y empresa, y aplica lo que diga Argos. Si
  no se confirma, cuenta el intento y espera (`EsperasConfirmacion`); agotados, queda marcada
  (`confirmacionArgos: agotada`, `boleta.confirmacion_agotada`). Un error en una boleta, o en otro
  despacho del mismo job, no corta la corrida. El worker no encola envíos de WhatsApp: por eso
  aplica este proceso.
- **Un comprobante es de una sola boleta por empresa** (índice único parcial
  `boletas_comprobante_uidx`, migración `20261116095604`). Si una instalación probó la rama de B3
  antes de esa migración, revisa primero que no haya repetidos (si la consulta devuelve filas, la
  migración falla hasta corregirlas a mano; ver `docs/runbooks/boletas-comprobante-unico.md`):

  ```sql
  SELECT empresa_id, comprobante_id FROM mensajeria.boletas
  WHERE comprobante_id IS NOT NULL GROUP BY 1,2 HAVING count(*)>1;
  ```

Emite `boleta.aprobada`, `boleta.rechazada`, `boleta.corregida` y `boleta.confirmacion_agotada`;
consume `argos.comprobante_resuelto`.

### Horarios, fuera de horario y manuales (`horarios.go`, `fuera_horario.go`, `manuales.go`, `horarios.sql`)

- **Horario** (`mensajeria.horarios`): entidad genérica (número, cola y, en la fase 2, asistente) con
  franjas por día en hora local de su zona y feriados que cierran o reemplazan el día. `calendario`
  evalúa en UTC (`estado`: abierto, franja y próximo cambio). `perfil` por franja es el punto de
  extensión de la fase 2 (permisos del asistente); hoy se guarda y nada lo usa. Vale el de la cola o,
  si no tiene, el del número; sin ninguno, siempre abierto. El SLA empieza a contar al abrir.
- **Fuera de horario** (`canales.fuera_horario`): `alRecibir` (después de guardar el mensaje del
  cliente) contesta una vez por ventana cerrada (`conversaciones.fuera_horario_hasta` = próxima
  apertura), nunca a una baja vigente, y avisa a la guardia (participante + evento `guardia`) por
  etiqueta o por falla masiva (router del servicio caído en `soporte.horus_estados`, solo lectura),
  una vez por conversación y ventana. `asistente.activo` es de la fase 2 (422).
- **Manuales** (`mensajeria.manuales`): búsqueda `websearch_to_tsquery('spanish')` sobre un
  `tsvector` ponderado (título A; resumen, etiquetas y equipo B; cuerpo C). Sugerencias por reglas con
  su motivo: etiqueta de la conversación, equipo del servicio (Argos, `EquiposEnComodato`) y ticket
  abierto del cliente (`soporte.tickets`, solo lectura). Enviar al cliente solo los de visibilidad
  `cliente`: enlace público (`mensajeria.manual_enlaces`, solo el hash del token, 30 días) servido como
  HTML mínimo con todo el texto escapado y CSP cerrada, o el texto. Cada enlace se puede revocar
  (`manuales.revocar_enlace`, `revocado_en`). Excluye `/api/v1/mensajeria/publico/manuales/*` de los
  access logs del proxy: el token va en la ruta. Es la base de conocimiento del asistente de la fase 2.
- **Fuera de horario y bajas:** la palabra BAJA se registra antes de guardar el mensaje, así que
  quien la escribe no recibe la respuesta automática; tampoco un número con baja vigente.

Emite además `horario.*`, `conversacion.fuera_de_horario`, `conversacion.guardia_avisada`,
`manual.creado`, `manual.actualizado`, `manual.enviado` y `manual.enlace_revocado`.

### Bandeja 1.1 (`conv_equipo.go`, `conv_bot.go`, `conv_iniciar.go`, `conv_rutas11.go`, `bandeja.sql`)

Contrato: `contratos/conversaciones.md` §14. Permisos nuevos `conversaciones.iniciar` (sensible:
escribe a clientes por iniciativa propia; soporte, ventas, supervisor) y `conversaciones.pasar`
(todos los roles que atienden).

- **Supervisores por cola** (`mensajeria.cola_supervisores`, con `tipo` persona | asistente para la
  fase 3): ven, asignan (sin `conversaciones.asignar`) y pasan todo lo de su cola. `conv_visible`
  los incluye y deja de mostrar a todos las conversaciones **sin cola ya asignadas**.
- **Iniciar** (`POST /conversaciones/iniciar`): idempotente por el id del mensaje (como responder; la
  clave la aplica el caso, `IdempotenciaPropia`). El número sale de la instantánea de Argos
  (`Contactos`, refrescada fuera de la transacción) o del contacto de Iris; permiso de contacto con
  `permisoPlantilla` (como fuera de la ventana). Reutiliza la conversación de (empresa, número,
  contacto). `GET /conversaciones/destinatarios` busca clientes (instantánea) y contactos de Iris con
  `puede`/`motivo` en una llamada; `GET /conversaciones/canales/{id}/plantillas` las del número.
- **Pasar** (`POST …/pasar`): quien la tiene o un supervisor (global o de la cola); se puede pasar a
  alguien no disponible (`destinoDisponible`).
- **Disponibilidad** (`mensajeria.disponibilidad`, por usuario y empresa): manual (auditada) y
  automática en el mantenimiento (`vencerDisp`: un caso por agente con la fila bloqueada y el motivo
  recalculado; una fila de auditoría por transición, actor sistema): sesión cerrada o vencida
  (`sesion_id` del último cambio o latido), `horario_hasta` (cierre de las franjas abiertas de los
  horarios de sus colas, anotado al ponerse disponible y en cada latido) e inactividad
  (`mensajeria.ajustes_bandeja.minutos_inactividad`, 15). El latido y las acciones de la bandeja solo
  tocan `ultima_actividad`: nunca auditan ni emiten.
- **Volver al regresar** (`regresar_disponibilidad.go`, `POST /conversaciones/disponibilidad/regresar`):
  el panel lo pide con la primera actividad real tras quedar `no_disponible` por `inactividad`; el
  caso bloquea la fila y valida el origen, la `version`, el ajuste `ajustes_bandeja.volver_al_regresar`
  (encendido de fábrica) y el horario; pasa a `disponible` con origen `regreso` (auditado, evento) y
  anota `ultima_actividad`, así un barrido que ya leyó la lista no la vuelve a vencer. Ya disponible,
  solo anota la actividad.
- **Bot** (`canales.bot`, minutos por cola en `colas.bot_sin_*_min`): `alRecibirBandeja` corre
  después de guardar el mensaje del cliente: respuesta al menú → fuera de horario (con el menú) → en
  horario, aviso a los disponibles (temporizador `sin_confirmacion`) o saludo inmediato
  (`sin_disponibles`). El estado de la espera vive en la conversación (`bot_espera_en`,
  `bot_vence_en`, `bot_motivo`, `bot_atendio_en`, `bot_menu`); el mantenimiento dispara lo vencido
  (`dispararBot`, un caso por conversación con la fila bloqueada) y tomar/asignar/pasar/transferir/
  resolver/iniciar lo cancelan (`limpiarEspera`). Cada respuesta del bot se audita como actor sistema (`mensajeria.bot_conversacion` o
  `mensajeria.bot_respondio`). Un error en una fila del barrido queda en el log y sigue con la
  siguiente. `iniciar` solo reutiliza la conversación del número si el agente la ve y es de su cola
  (si no, 409 `conversacion_de_otra_cola`) y no reescribe una asociación sin `conversaciones.asociar`.
  Los mensajes automáticos llevan `automatico`
  (`bot`, `fuera_de_horario`). Nunca a una baja ni fuera de la ventana de 24 h.

Emite además `conversacion.iniciada`, `conversacion.aviso_sin_atender`, `conversacion.bot_atendio`,
`conversacion.menu_elegido`, `agente.disponibilidad_cambiada` y `conversaciones.ajustes_cambiados`
(`conversacion.asignada` suma los orígenes `pasar` e `iniciar`). No consume eventos nuevos.

## Conexión con Meta, WhatsApp por QR y préstamo de números (`contratos/conversaciones.md` §15)

- **Conexión con Meta** (`conexion_meta.go`): una por instalación en `mensajeria.conexion_meta`
  (modo `propia` con app ID, app secret, config ID y versión de la Graph API; `compartida` con el
  servicio central «Iris Cloud», que todavía no existe), o la del entorno (`IRIS_META_MODO=saas`,
  solo lectura). Permiso `mensajeria.conexion_meta` (sensible, solo admin). Los secretos se cifran
  con `IRIS_CLAVE_CIFRADO` y nunca se devuelven. Webhook de la app: `GET/POST /meta/webhook`
  (verify token y firma de la conexión); cada `entry` se reparte al número QR de su
  `phone_number_id` (o de su WABA en `account_update`).
- **Registro con QR** (`canal_qr.go`, `registro_meta.go`): `POST /canales/qr` canjea el `code` de
  Embedded Signup una sola vez (`registros_qr` guarda solo su SHA-256), lee el número, suscribe la
  app a la WABA (con `override_callback_uri` cuando hay varios números QR) y nunca llama
  `/register`. La interfaz `RegistroMeta` tiene la implementación de la app propia (Graph API) y la
  del servicio central (hoy `servicio_central_no_disponible`). `POST /canales/{id}/sincronizar`
  pide contactos e historial (`smb_app_data`, una vez y dentro de 24 h).
- **Coexistencia** (`coexistencia.go`): `smb_message_echoes` entra como saliente `origen: telefono`
  (sin asignar ni bot); `history` entra resuelto, sin eventos de conversación ni feed;
  `smb_app_state_sync` crea o renombra contactos de Iris (los clientes de Argos solo se cuentan);
  `account_update` desconecta o reconecta el número.
- **Préstamo de números** (`prestamos.go`): la dueña comparte un número con otras empresas
  (`mensajeria.canal_prestamos`: usos, cola y número de avisos de quien lo usa). Un mensaje que
  llega a un número compartido va a la empresa de la regla de §15.3 (conversación abierta → quien
  la empezó en 24 h → cliente de una sola empresa → la dueña). Una conversación es de una sola
  empresa: listas, contadores, detalle y feed filtran por ella. Revocar resuelve lo abierto de esa
  empresa (queda de solo lectura) y cancela sus avisos en cola.

Emite: `meta.conexion_cambiada`, `meta.conexion_probada`, `canal_mensajeria.desconectado`,
`canal_mensajeria.reconectado`, `canal_mensajeria.prestado`, `canal_mensajeria.prestamo_revocado` y
`conversacion.empresa_asignada`; suma `tipo_conexion` a `canal_mensajeria.creado` y `origen` a
`conversacion.creada`, `conversacion.mensaje_enviado` y `contacto_iris.creado`. No consume eventos.

## Asistente de IA que sugiere respuestas (fase 2, `contratos/conversaciones.md` §16)

Código en `asistente*.go` y `asistente.sql`. **Nunca envía mensajes:** guarda una sugerencia que una
persona copia a la caja y envía con `POST /conversaciones/{id}/mensajes` (con `sugerenciaId` para medir
si se envió igual o editada). No registra pagos, promesas ni reconexiones.

- **Proveedor por empresa** (`mensajeria.asistente_ajustes`, `mensajeria.asistente_configurar`):
  `ollama` y `openai_compatible` con un adaptador (`POST {url}/v1/chat/completions`,
  `GET {url}/v1/models`) y `anthropic` con el SDK oficial de Go (sin `temperature`, system con
  `cache_control`, respaldo del lado del servidor `fallbacks: "default"`, `refusal` → `rechazo_modelo`,
  sin leer `ANTHROPIC_*` del entorno). Interfaz
  `Proveedor` (`Generar`, `Modelos`); los adaptadores no tienen reglas de negocio. La clave se cifra
  con `IRIS_CLAVE_CIFRADO` (`DatosAsociadosAsistente`, rota con `iris clave rotar`) y nunca sale.
- **Red (SSRF):** solo http/https sin credenciales ni parámetros; IP privadas sí, pero solo dentro de
  `IRIS_ASISTENTE_REDES_PERMITIDAS` si la hay (vacía = cualquier privada) y nunca en la subred del
  compose (`IRIS_RED_COMPOSE`, los servicios de la instalación; `RedIA`; la misma red se bloquea
  también para el AMI y el WSS de la centralita y el Servidor de IA, `redInstalacion`; una 6to4 vale
  por su IPv4 embebida); una falla de probar o listar modelos responde a los 12 s fijos
  (`RetardoFallaPruebaIA`, sin oráculo de tiempo); loopback solo con
  `IRIS_ASISTENTE_PERMITIR_LOOPBACK`; link-local, metadata (AWS, GCP, Azure, Alibaba), NAT64, Teredo,
  IPv4-compatible, 6to4 con IPv4 bloqueada, sin especificar y multicast nunca. Se revisa al guardar y
  en cada conexión (después del DNS, `controlIA`). Ninguna redirección se sigue (`sinRedirecciones`:
  un 3xx es `proveedor_redirige`, también en el SDK). Con clave, https salvo IP privada. La clave
  guardada no viaja a otro proveedor o URL (422 `clave_requerida`). Probar y listar modelos dan una
  sola respuesta para cualquier falla (no sirven para escanear puertos); listar con otra URL es POST
  (CSRF). Sin proxy. Plazos: 10 s de conexión, 90 s por generación (`PlazoIA`), 30 s probar/modelos.
- **Costo y abuso** (`asistente_limites.go`): reserva atómica de tokens estimados antes de llamar
  (sugerencias y resúmenes) y ajuste al terminar; 10 pedidos por minuto por persona, 20 sugerencias
  por hora por conversación (429 con `Retry-After`), 6 automáticas por hora; «Otra» y descartar
  cortan la llamada en curso (sondeo cada 2 s); el automático solo con agente asignado o disponibles
  en la cola; el mantenimiento vence las atascadas y libera reservas huérfanas.
- **Préstamo de números:** pasar la conversación a otra empresa vence la sugerencia; las consultas
  filtran por la empresa actual y una generación que cambió de empresa queda vencida sin cobrar.
- **Contexto** (según `fuentes`): instantánea de Argos del cliente asociado (solo servicios de la
  empresa de la conversación), fallas de Horus (router caído, `soporte.horus_estados`), los 3 mejores
  manuales de la empresa (`to_tsquery` con OR) y los últimos 30 mensajes del cliente y de agentes (sin
  notas ni sistema). Todo pasa por `RedactarParaIA` (tras «contraseña», «clave», «pin», «código»,
  «cvv»… salta conectores y oculta hasta el fin de la frase; números de 4 a 8 dígitos cerca de esas
  palabras, tarjetas con espacios/puntos/guiones, DPI y NIT → `***`) y se neutralizan `<`/`>` del texto no confiable. Cada dato lleva un id `F#`.
- **Validación** (`validarSalidaModelo`): JSON `{ texto, fuentes[], accion }`; texto ≤ 4096 sin
  enlaces (cualquier esquema, dominio o IPv4) ni marcas internas, sin copiar más de 12 palabras
  seguidas de un manual del equipo; solo fuentes dadas; `accion` solo `etiquetar` con una etiqueta activa
  existente. Si no, `error` / `respuesta_invalida`.
- **Flujo:** `POST …/sugerencias` (botón/«Otra») crea la fila `generando` y encola
  `mensajeria.asistente_generar`; modo automático: cada mensaje del cliente vence la vigente y encola
  `mensajeria.asistente_sugerir` (único por conversación; `JobSnooze` hasta 20 s después del último
  mensaje; no genera en resueltas, con bot atendiendo, inactivo, modo botón o en pausa). La llamada al
  proveedor va entre dos transacciones; si llegó otro mensaje mientras tanto queda `vencida`.
  Cada cambio sale por el feed de la bandeja como `sugerencia` (solo a quien tiene
  `conversaciones.sugerencias`).
- **Tope:** `mensajeria.asistente_uso` por empresa y mes (Guatemala). Al 80 % y 100 % emite
  `asistente.tope_alcanzado`; al 100 % se pausa hasta el mes siguiente o hasta subir el tope. Costo
  con `precioEntradaMillon`/`precioSalidaMillon`. El aviso a los administradores (campana y correo)
  lo hace `internal/notificaciones` al consumir el evento (§16.9).
- **Saldo del cliente (2.1, `asistente_cuenta.go`, §16.10):** con la fuente `argos` y cliente asociado,
  antes de preparar cada sugerencia se lee en vivo el estado de cuenta (`ArgosAtencion.EstadoCuentaCliente`,
  `X-Iris-Actor: asistente_ia`, 5 s), fuera de la transacción y sin guardarlo (ni fuentes, ni eventos,
  ni auditoría, ni logs) el monto. Solo queda «al día» o «con saldo vencido (N facturas)», que sí se
  guarda como etiqueta de la fuente («Servicio activo, al día · Argos», «Con saldo vencido (N facturas)
  · Argos»). **El monto nunca llega al modelo ni sale en una sugerencia:** con cliente verificado el
  modelo ve solo ese estado; sin verificar, nada del estado de cuenta y la instrucción de ofrecer
  verificar. `validarSalidaModelo` rechaza siempre un monto de deuda (`ContieneMonto`: normaliza con
  NFKC, moneda antes o después, enteros y numerales en letras cerca de «saldo», «debe», «deuda»…; los
  precios de plan de un manual pasan). La cuenta va atada al cliente (`cuentaIA.clienteID`): si la
  conversación cambia de cliente no se usa, y la sugerencia queda `vencida`; asociar o desasociar
  vence la vigente. Si Argos falla, la sugerencia sale sin esa fuente. El resumen no lo lee.
- **Resumen** (`POST …/resumen`): síncrono, cuenta para el tope, no se guarda el texto.
- **Auditoría:** ajustes (clave `***`), pruebas, pedir/usar/descartar/calificar, generación (ids,
  códigos y tokens) y resumen; nunca el texto de la sugerencia ni del resumen. Las respuestas con
  texto del modelo no pasan por la tabla de idempotencia (`rutaAsistentePropia`).

Emite `asistente.ajustes_cambiados`, `asistente.sugerencia_creada`, `asistente.sugerencia_usada`,
`asistente.sugerencia_calificada` y `asistente.tope_alcanzado`. No consume eventos.

## Asistente autónomo y categorías (fase 3a, `contratos/conversaciones.md` §17)

Código en `asistente3*.go` y `asistente3.sql`. **En 3a el asistente todavía no actúa solo:**
`AutonomoDisponible` es `false`, `modoAutonomo` solo admite `nunca` (422 `autonomo_no_disponible`) y
el principio de la fase 2 («nunca envía») sigue vigente. El bucle de herramientas es de 3b (§17.8).

- **Ajustes ampliados** (`asistente_ajustes`): `modo_autonomo`, `espera_min`, `max_turnos`, `perfiles`
  (jsonb: acciones y límites con nombre; el primero es `defecto`) y `por_cola` (acciones apagadas por
  cola). Todos opcionales al guardar: el panel de la fase 2 no los pisa. Los perfiles extra se
  usarán por franja con `horarios.franjas[].perfil` (3b).
- **Categorías** (`mensajeria.asistente_categorias`, por empresa): seis iniciales sembradas al
  guardar los ajustes (`sembrarCategorias`, con candado; el GET no escribe, y sin
  `mensajeria.asistente_configurar` solo devuelve id, nombre, tono, activa y esOtro). `nombre`, `descripcion` (dato
  para clasificar), `tono`, cola, SLA de primera respuesta, `modo`, `condicion` y manuales base.
  «Otro» no se desactiva. No se borran.
- **Clasificación:** con el asistente activo, cada mensaje del cliente encola
  `mensajeria.asistente_sugerir` (también en modo botón). Si toca sugerir, la categoría sale de la
  **misma llamada** (`categoria` y `confianza` en el JSON; `clasificarTrasSugerencia`, en otra
  transacción que bloquea solo la conversación). Si no (modo botón, nadie que la lea, límite), una
  llamada corta aparte (`ClasificarAparte`: reserva de tokens, 6 por conversación y hora). Nombre que
  no existe o confianza < 0.5 → «Otro». Un mensaje no se clasifica dos veces
  (`conversaciones.clasificado_mensaje_id`). En pausa por tope o sin asistente no se clasifica.
- **Efecto** (`aplicarCategoria`): guarda `categoria_id`, confianza y origen; sin asignar y con cola
  activa en la categoría, transfiere (`conversacion.transferida` con `origen`); el SLA de la categoría
  gana sobre el de la cola (`venceSLA`), también sin cola. La corrección del agente
  (`POST …/categorizar`, `conversaciones.categorizar`) no la pisa el asistente hasta que la
  conversación se reabra.
- **Transferir con cuidado:** el asistente solo mueve la cola si la categoría cambió, con confianza
  ≥ 0.75, una vez por periodo abierto (`asistente_transfirio_en`), si la cola actual es la inicial o
  la puso él (`conversaciones.cola_origen`, que un trigger pasa a `otro` en cualquier otro cambio de
  cola) y si el bot no está atendiendo. Un agente sin `conversaciones.transferir` cambia la categoría
  sin mover la cola. Pasar la conversación a otra empresa borra la categoría; un trigger impide una
  categoría de otra empresa.
- **Costo:** clasificar aparte se detiene al 80 % del tope del mes y tiene un máximo de 300 por
  empresa y hora (además de 6 por conversación y hora).
- **Lista:** filtro `categoriaId`, `categoria`, `actividadAsistente` (una línea armada por el
  servidor: `clasifico`, `transfirio`, `sugirio`) y `porCategoria` en los contadores. Los mensajes
  llevan `autorTipo` (`cliente`, `persona`, `asistente_ia`, `sistema`).
- **Probar mensaje** (`asistente3_probar.go`): con los ajustes del formulario sin guardar; contexto =
  manuales base de las categorías y los 3 de la búsqueda (sin cliente: nada de Argos ni Horus). El
  modelo devuelve categoría, texto, fuentes, acciones y si pasaría a una persona; **la decisión
  (`haria`) y el filtro de acciones (lista cerrada y encendidas en el perfil) son del servidor** y
  nada se ejecuta. La respuesta pasa `validarSalidaModelo`. Cuenta para el tope (reserva) y para los
  10 pedidos por minuto; no pasa por la tabla de idempotencia.
- **Efecto** (`GET /asistente/efecto`): primera respuesta promedio y resueltas sin persona de las
  conversaciones del mes que el asistente clasificó; «antes» = los 30 días previos a
  `asistente_ajustes.activado_en`.

Emite `conversacion.categorizada`, `categoria.creada`, `categoria.actualizada` y
`asistente.mensaje_probado`; `conversacion.transferida` suma `origen`. No consume eventos.

## El asistente atiende solo (fase 3b, `contratos/conversaciones.md` §17.8)

`asistente_auto.go` (turno, decisión, validación del mensaje, pasar a persona), `asistente_herramientas.go`
(herramientas), `asistente_auto.sql`, y las herramientas en los dos adaptadores de `asistente_proveedor.go`.

- **Actor.** `contexto.ActorAsistenteIA` con canal `ia` y solo los permisos de `nucleo.PermisosAsistenteIA()`
  (rol interno `asistente_ia`: no está en `nucleo.roles`, no se asigna y su código está reservado). Los casos
  de uso de la bandeja que puede usar (`Responder`, `CrearTicket`, `CrearOrden`, `Boleta`, `Promesas`) pasan
  por `alcanceAccionDe`; el resto sigue con `alcanceConvDe` (solo personas). `convDelAsistente` solo le deja
  tocar una conversación de su empresa, sin asignar, sin resolver y que él atiende.
- **Turno.** `SugerirAutomatico` llama primero a `AtenderSolo`: `prepararTurno` (actor sistema) decide
  (modo, horario, agentes, categoría y condición, perfil de la franja menos `accionesApagadas` de la cola,
  límites, tope con reserva), toma el turno (`mensajeria.asistente_turnos`, único por conversación y
  mensaje) y arma la lista cerrada de herramientas. `correrTurno` es el bucle (máximo 4 herramientas y 6
  pasos; respaldo en JSON de un paso si el modelo no acepta herramientas). `terminarTurno` (actor
  asistente_ia, una transacción) cuenta el uso, valida el texto y lo envía con `Responder`, o pasa a una
  persona. Si una persona tomó la conversación o escribió, no envía nada.
- **Proveedores.** OpenAI compatible: `tools` estrictas y `tool_choice: "auto"`. Anthropic: SDK oficial,
  herramientas `strict`, `tool_choice` auto y la respuesta anterior devuelta tal cual en cada paso.
- **Estado en la conversación.** `asistente_estado` (`atendiendo`, `espera_persona`, `detenido`),
  `asistente_turnos`, `asistente_presento_en`. Un disparador de la base lo deja `detenido` al asignarse
  una persona y lo pone en cero al resolverse o al pasar de empresa.
- **Bot.** `asistenteAtiende` en `alRecibirBandeja`, `dispararBot` y `alRecibirFueraDeHorario`.
- **Mantenimiento.** Un turno cuyo job murió se vuelve a encolar; los turnos de más de 90 días se purgan.
- **Eventos que emite:** `asistente.accion_ejecutada` y `asistente.paso_a_persona`; además los de los casos
  de uso que corre (`conversacion.mensaje_enviado` con `automatico: "asistente"`, `conversacion.vinculo_creado`,
  `promesa.solicitada`, `boleta.registrada`, `conversacion.transferida` con `origen: "asistente"`).
  **No consume** eventos nuevos.
- **Pendiente:** `agendar_visita` (necesita los espacios libres de agenda) y la llamada de reconexión
  temporal en `internal/integracion/argos` (`ArgosReconexion`).

### Revisión de seguridad de 3b (§17.8.2 y §17.9)

- **Verificación en dos niveles** (`contacto.verificacion`): `numero` (asociación automática) y `fuerte`
  (confirmada por una persona o por `verificar_identidad` contra Argos, §7.5; el dato nunca se guarda: el
  mensaje queda con `***`; 3 intentos por cliente y empresa cada día entre sus conversaciones de número verificado; desde un número asociado a mano van aparte —3 por conversación, 3 por cliente y 2 por media hora— y no gastan los del titular; cada intento se reserva antes de llamar a Argos). Saldo, promesa y reconexión exigen `fuerte`
  (`perfiles[].exigeVerificacionFuerte.dar_saldo` puede bajar solo el saldo a `numero`).
- **Reconexión temporal:** caso de uso `PedirReconexion` (`conv_reconexion.go`, permiso
  `conversaciones.pedir_reconexion`), tabla `mensajeria.reconexiones`, evento `reconexion.solicitada`. Solo
  fuera de horario (el único motivo que acepta Argos), con una boleta registrada en Argos. El intento se
  registra antes de llamar (`pendiente`) y el mantenimiento repite con la misma clave si la respuesta se pierde.
- **Boletas del asistente:** adjunto nuevo de este periodo, uno por boleta, 3 por conversación y día;
  `por_asistente = true`.
- **Texto:** precios, plazos y enlaces válidos salen de los datos, manuales «Para el cliente» y resultados de
  herramientas, nunca del cliente; el historial va en una línea por mensaje y sin prefijos de otro papel; no se
  envía nada que diga ser una persona, dé un pago por aplicado o una reconexión por hecha sin herramienta.
- **Bot y fuera de horario:** con modo autónomo esperan a la clasificación (`bot_diferido_mensaje_id`, caso
  `mensajeria.bot_diferido`), sin doble saludo.
- **Costo:** `presupuestoAutonomoPct` (70 % del tope por defecto, `asistente_uso.tokens_autonomo`), 10 turnos
  por día a números sin cliente, 3 tickets por conversación y día, tokens contados aunque el turno se descarte.
- **Respaldo JSON:** solo herramientas de lectura y `pasar_a_persona`.
- **Eventos nuevos:** `conversacion.identidad_verificada`, `reconexion.solicitada`.

### El asistente agenda visitas (§17.10, `asistente_visitas.go`)

- Herramientas `ofrecer_visita` y `agendar_visita` (acción `agendar_visita`, apagada de fábrica). Las
  ventanas salen de `agenda.HuecosOfrecibles`; la orden, de `campo.CrearOrden` y `campo.ProgramarOrden`
  con el actor `asistente_ia` y un contexto que solo esas herramientas arman (`ctxVisitas`).
- Ajustes por empresa en `asistente_ajustes.visitas` (`VisitasAsistente`); ofertas en
  `mensajeria.asistente_ofertas_visita`.
- Eventos: `orden.creada` (origen `asistente`), `orden.programada`, `conversacion.vinculo_creado` y
  `asistente.accion_ejecutada` (`ofrecer_visita`, `agendar_visita`).

### El asistente vende (§17.13, `asistente_ventas.go`)

- **Qué hace:** con la acción `vender` (apagada de fábrica) el asistente registra al interesado como
  prospecto (`conversaciones.crear_prospecto` → `comercial.CrearProspecto`), guarda la última ubicación
  de WhatsApp y evalúa la factibilidad (`comercial.EditarProspecto` + `comercial.EvaluarFactibilidad`),
  da los planes de lista (`comercial.Planes`) y pasa a ventas (`pasar_a_ventas`, motivo `venta`). Los
  permisos de comercial solo los lleva `ctxVentas`. Topes en `asistente_ajustes.ventas`.
- **Eventos que emite:** `prospecto.creado`, `prospecto.actualizado`, `factibilidad.evaluada` (desde
  comercial), `conversacion.vinculo_creado`, `asistente.accion_ejecutada` (`registrar_interesado`,
  `evaluar_cobertura`, `ver_planes`, `pasar_a_ventas`) y `asistente.paso_a_persona` (`venta`). No consume
  eventos nuevos.

### Resumen guardado de la conversación (§16.4, `asistente_sugerencias.go`)

- **Qué hace:** `POST /conversaciones/{id}/resumen` genera el resumen y lo guarda en
  `mensajeria.conversacion_resumenes` (uno vigente por conversación: quién lo pidió, cuándo, modelo y
  hasta qué mensaje cubre); `GET` lo devuelve sin llamar al modelo, con `desactualizado` si llegaron
  mensajes después. El detalle de la conversación trae `resumen` (sin el texto).
- **Eventos que emite:** `conversacion.resumen_guardado` (nunca el texto). No consume ninguno.

### El asistente por conversación: pausar y reanudar (§17.11, `asistente_pausa.go`)

- **Qué hace:** `atencionAsistente` en cada conversación (si el asistente la atiende sola ahora y por
  qué no) y las acciones `POST /conversaciones/{id}/asistente/pausar` y `…/reanudar` (permiso
  `conversaciones.pausar_asistente`). La pausa vive en la conversación (`asistente_pausado_en`,
  `_por`, `asistente_pausa_motivo`) y se quita al reanudar o al resolverse (trigger
  `conv_asistente_estado`). «Reanudar» también le devuelve la conversación al asistente cuando una
  persona la tomó o escribió (`asistente_reanudado_en`): nunca retoma solo.
- **Honestidad de la bandeja:** `actividadAsistente` se borra cuando el asistente queda `detenido` y
  al reabrirse; el temporizador del bot deja `bot_sin_respuesta` (no `bot_atendio`) si no le pudo
  mandar nada al cliente.
- **Eventos que emite:** `conversacion.asistente_pausado`, `conversacion.asistente_reanudado`;
  `conversacion.bot_atendio` suma `respondio`. No consume ninguno.

### Personalidad y trato del asistente (§17.12, `asistente_personalidad.go`)

- **Qué hace:** cada perfil (`asistente_ajustes.perfiles`) lleva `personalidad` (nombre, tono,
  tratamiento, emojis, largo, saludo, despedida e instrucciones) y `trato` (política ante faltas de
  respeto y quejas). Entran al prompt del modo autónomo, de las sugerencias y de «Pruébalo» en el
  bloque saneado `<estilo_de_la_empresa>`; las reglas obligatorias van después y mandan. La
  presentación del primer mensaje la arma el servidor (`Presentacion`) y siempre dice «asistente
  virtual».
- **Trato:** el modelo marca la falta con la herramienta `falta_de_respeto` (leve o grave) y el
  servidor decide (`decidirTrato`): pasar (`falta_respeto`), pedir respeto una vez (`poner_limite`) o,
  al repetirse, pasar o cerrar (`cerrar_por_respeto`: pausa `falta_respeto`, que sobrevive a la
  resolución, y resuelve). Lo grave siempre pasa y pone la etiqueta «Amenaza o acoso».
- **Eventos que emite:** `asistente.ajustes_cambiados` (campos `personalidad`, `trato`, nunca su
  texto), `asistente.paso_a_persona` (`falta_respeto`, `grave`), `conversacion.asistente_pausado` y
  `conversacion.resuelta` (`motivo: falta_respeto`, `actor_id` null), `asistente.conversacion_cerrada`
  (notificaciones avisa a supervisión), `conversacion.etiquetada`, `etiqueta.creada`. No consume ninguno.
- **Revisión de seguridad:** pedir una persona (en cualquier mensaje desde la última respuesta) gana
  sobre pedir respeto o cerrar; los textos de estilo rechazan invisibles y presentar al asistente como
  persona; el prompt aplica NFKC y cambia las comillas dobles internas.

## Voz, etapa E1: llamadas de WhatsApp contestadas en el panel

Contrato: `.claude/integration/contratos/voz.md`. Código en `voz_*.go`, consultas en `voz.sql`.

- **Qué hace.** Una llamada entrante de WhatsApp (webhook `calls` de Meta) suena en el panel a
  quienes atienden la cola, están disponibles y tienen «Recibir llamadas» encendido con el panel
  abierto. Uno la reclama (reserva atómica de 12 s), el navegador negocia el audio **directo con
  Meta** y el servidor solo pasa la señalización: `reclamar` → `contestar` (`pre_accept`) →
  `confirmar-medio` (`accept`) → `colgar`. La llamada queda en la conversación como un mensaje de
  tipo `llamada`, con su nota posterior.
- **Dos fases con Meta.** Ninguna transacción espera a la Graph API: se guarda la intención
  (`accion_meta` pendiente), se llama a Meta sin transacción (4 s) y se guarda el resultado. El
  mantenimiento (job `mensajeria.mantenimiento_voz`, cada 5 s) da por fallida una llamada cuyo
  `pre_accept` o `accept` quedó a medias, pero no llama a Meta: los `reject` y `terminate` que
  decide, sus reintentos y los ajustes de número pendientes los hace el job `mensajeria.voz_meta`
  (`SKIP LOCKED`). El resultado de un `pre_accept` o `accept` solo vale si la llamada sigue en manos
  de quien tenía la reserva (`accion_meta_por`); con uno en vuelo, `soltar` y `reclamar` dan 409
  `accion_en_curso`.
- **Reserva por navegador.** `reclamar` ata la reserva al navegador de la cabecera
  `X-Iris-Navegador`; `contestar`, `confirmar-medio` y `soltar` exigen el mismo usuario y el mismo
  navegador (409 `otro_navegador` al otro). `Llamada.senales` lleva servicio y ticket abierto del
  cliente; «tiene saldo vencido» se pregunta a Argos en vivo solo en `GET /llamadas/{id}`.
- **Salientes (E1b, `voz_salientes.go`).** `POST /conversaciones/{id}/llamar` (solo
  `llamadas.llamar`, sensible; solo la empresa dueña del número; nunca un número libre) y el permiso
  del contacto (`llamada_permisos`, `solicitar-permiso-llamada`, respuesta por webhook). En fases:
  `call_permissions` → llamada `marcando` → `connect` → `call_id`; la respuesta SDP de Meta se valida
  y se lee con `GET /llamadas/{id}/respuesta-sdp`; `ACCEPTED` la pasa a `en_curso`. Límites por día,
  por número y tope de minutos del mes (`voz.tope_alcanzado`), decididos con un candado por empresa;
  el mantenimiento corta al cruzar el tope. Lo que queda vivo en Meta sin llamada en Iris va a
  `llamadas_huerfanas` y el job `mensajeria.voz_meta` lo termina. Emite `llamada.saliente_iniciada`,
  `llamada.permiso_solicitado` y `llamada.permiso_cambiado`.
- **Número prestado.** Una llamada que corresponde a la empresa prestataria no usa nada de la dueña
  (cola, horario, candidatos, textos): no suena y queda `perdida` en la prestataria.
- **El `connect` se procesa en línea** (`RecibirWebhookMeta`): es la excepción documentada a «los
  webhooks se procesan en un job». Es el mismo caso de uso que corre el job, idempotente por el
  `call_id`.
- **Mantenimiento:** perdida al vencer `segundosSonando` (con devolución pendiente y, si la ventana
  de 24 h está abierta, el mensaje automático, una vez por hora), reserva vencida, ampliar de la
  persona asignada a toda la cola, duración máxima y panel caído (15 s sin flujo).
- **Seguridad.** El SDP se valida antes de reenviarlo (`ValidarSDP`), nunca va a auditoría (solo su
  sha256), eventos, feed ni idempotencia, y se borra al terminar. Los eventos de llamada no llevan
  el número del cliente. El `call_id` de Meta y el token no
  salen por la API. Solo un candidato vivo de esa llamada puede reclamarla; después solo quien la
  reclamó sigue (los demás, 404). Llamadas solo en números por API.
- **Graph API detrás de una interfaz** (`GraphLlamadas`): todo lo de la Calling API es un supuesto a
  validar con un número de prueba; las pruebas usan un doble. Guion de la prueba manual:
  `docs/runbooks/voz-prueba-manual.md`.
- **Ráfaga (`voz_rafaga.go`).** Como máximo 3 llamadas que suenan por número cada 10 minutos
  (ventana deslizante, sin bloqueo adicional); se decide **antes** de registrar nada. La primera que
  rechaza deja una sola tarjeta (`rafaga_hasta`, sin reabrir la conversación ni `llamada.entrante` ni
  `conversacion.mensaje_recibido`); los reintentos de la misma ventana solo suman `rafaga_intentos` y
  se rechazan en Meta. La levanta una persona con `POST /conversaciones/{id}/llamadas/desbloquear`
  (`llamadas.desbloquear_numero`: supervisor y admin) o una saliente a ese número que Meta acepta;
  queda en `voz_rafagas_levantadas` y la consulta de la ráfaga solo cuenta lo de después.
  Limitación conocida (anotada, sin código): la tarjeta guarda solo el último `call_id` contado, así
  que una secuencia A, B, A (Meta reintenta A después de B) cuenta A dos veces en `rafaga.intentos`.
  Solo infla el contador; el rechazo es el mismo.
  Candado: `voz:rafaga:<canal>:<numero>` se toma dentro de la transacción del webhook, que también
  toma `conv:eventos:<empresa>`. Dos webhooks con `statuses` y `calls` en orden cruzado pueden
  interbloquearse: Postgres aborta uno y River lo reintenta (el webhook ya está guardado). Por eso
  `levantarRafaga` no toma ese candado. En un número prestado la prestataria no ve `levantada: true`
  (la marca es de la dueña y la lectura filtra por empresa): es a propósito.
- **Tablas:** `llamadas`, `llamada_tramos`, `llamada_candidatos`, `llamada_receptores`,
  `llamada_devoluciones`, `llamada_grabaciones`, `voz_ajustes`, `voz_ajustes_canal`,
  `voz_rafagas_levantadas`.
- **Emite:** `llamada.entrante`, `llamada.contestada`, `llamada.terminada`, `llamada.perdida`,
  `llamada.rechazada`, `llamada.fallida`, `llamada.anotada`, `llamada.devolucion_pedida`,
  `llamada.devolucion_cerrada`, `canal_mensajeria.llamadas_cambiadas`, `voz.ajustes_cambiados`,
  `voz.rafaga_levantada` y `conversacion.mensaje_recibido` con `tipo: llamada`. No consume eventos.
- **Ajustes en WhatsApp:** encendido, icono, devolución y horario de llamadas (`call_hours`, espejo
  del horario de Iris cuando cabe en los límites de Meta) se escriben como un pendiente con
  reintentos (1 min, 5 min, 30 min, 2 h, 12 h; después `error`), con su estado en
  `GET /canales/{id}/llamadas` y `POST …/llamadas/aplicar` para reintentar.
- **Llamada perdida:** push a quien tiene la conversación y a quienes supervisan la cola (lo arma
  `notificaciones` con el tipo `bandeja`). **Buzón de voz:** el audio que llega hasta 5 minutos
  después de una llamada dejada al buzón se marca `buzonDeVoz`.
- **Fuera de E1:** la grabación de Meta es **E1c** (no se ofrece ni se acepta: 422
  `grabacion_no_disponible`; nunca se pide a Meta). Las salientes llegan con E1b.

## Servidor de IA («Iris Voz», `contratos/voz.md` §4)

Un servidor dedicado con GPU, de la instalación, que el asistente de chat usa como proveedor
(`servidor_ia`) por un canal autenticado: mTLS con huellas fijadas y firma por petición
(`internal/voz`). Solo Iris abre conexiones hacia él. Guía: `docs/runbooks/servidor-ia.md`.

- **Tarjeta** (`servidor_ia.ver` / `servidor_ia.administrar`, más `empresas.todas`):
  `GET /voz/motores`, `POST /voz/motores/enlazar` (código de un solo uso, guardado cifrado hasta
  enlazar o 15 min), `…/{id}/conectar` (el intercambio; el secreto inicial se deriva, no viaja),
  `…/activar` (con la `huellaTls` que comparó el admin: 409 `huella_cambiada` si ya no es esa; rota a un token aleatorio sin convivencia), `…/desactivar`, `…/probar`,
  `…/rotar-token` (`revocar: true` = sin convivencia y certificado de cliente nuevo; lo nuevo se
  guarda como «siguiente» antes de entregarlo y una rotación a medias se termina sola; una a la
  vez: 409 `rotacion_en_curso`),
  `…/empresas/actualizar` y `…/modelos/actualizar`.
- **Proveedor del asistente** (`servidor_ia_proveedor.go`): el adaptador compatible con OpenAI con
  otro transporte. Toda llamada al modelo toma una **plaza** (tope del servidor, máximo por empresa y
  una plaza garantizada por empresa activa; sin cola: `servidor_ia_ocupado` al instante), anota el
  uso por minuto, empresa y modelo (`servidor_ia_uso`, sin texto) y cuenta para el tope de tokens
  `max(lo que declara el servidor, la estimación propia)` con techo (la estimación cuenta también
  los pasos del turno y las herramientas; un error después de enviar anota la estimación). Con el servidor caído, degradado,
  incompatible o desactivado falla al instante sin llamar (`servidor_ia_no_disponible`).
- **Latido** (job `mensajeria.servidor_ia`, cada 10 s): `/salud`, compatibilidad en los dos
  sentidos, catálogo revalidado, huella siguiente del servidor (solo se acepta anunciada por el
  canal vigente), rotación automática del token cada 30 días y limpieza de códigos y plazas
  vencidos. Tres fallos seguidos → `no_disponible`. En la misma pasada lee `/metricas`, lo
  revalida entero y guarda la **muestra** (`servidor_ia_muestras`; una lectura que no valida o que
  no llega cuenta como fallida), abre o cierra los **episodios de aviso** (`servidor_ia_avisos`:
  caído, incompatible, VRAM y temperatura sostenidas, disco y saturación) y, cada 5 minutos, agrega
  por hora (`servidor_ia_muestras_hora`) y aplica la retención.
- **Tablero y umbrales**: `GET /servidor-ia/tablero`, `GET /servidor-ia/umbrales`,
  `POST /servidor-ia/umbrales/actualizar`. El tablero trae el estado, la última muestra buena del
  servidor (GPU, CPU, memoria, disco y modelos), las series del rango (GPU y VRAM de las muestras;
  peticiones y tiempos del uso), el uso por empresa y los episodios de aviso. Quien solo tiene
  `servidor_ia.ver_uso` ve el estado sin detalle y el uso de su empresa, nada del servidor.
- **Avisos**: `notificaciones` escucha `voz.motor_estado_cambiado` (caído, incompatible) y
  `servidor_ia.umbral_superado` y avisa por campana y correo a quienes tienen `servidor_ia.ver` y
  todas las empresas, como mucho uno por tipo, servidor y hora. Los episodios tienen histéresis
  (se abren con toda la ventana por encima y se cierran con toda por debajo; caído e incompatible,
  tras 6 lecturas seguidas fuera de ese estado) y la muestra completa solo se guarda de la última
  lectura buena.

Eventos (todos con `empresa_id: null`): `voz.motor_enlazado`, `voz.motor_activado`,
`voz.motor_desactivado`, `voz.motor_estado_cambiado`, `voz.motor_token_rotado`,
`voz.motor_empresas_cambiadas`, `voz.motor_modelos_cambiados`, `servidor_ia.ajustes_cambiados`,
`servidor_ia.umbral_superado` y `servidor_ia.umbral_normalizado`.
No consume eventos. Secretos cifrados con `IRIS_CLAVE_CIFRADO` (los rota `iris clave rotar`): el
token y el token siguiente, la clave del certificado de cliente (la vigente y la siguiente) y el
código de enlace pendiente.

## Cuentas bancarias de Argos (contrato con Argos 0.8.0 §7.8, B5)

- **Fuente única: Argos.** La bandeja lee las cuentas de la instantánea del conector
  (`ArgosAtencion.CuentasDeEmpresa`, que relee si tiene más de 24 h) y, antes de registrar una boleta,
  relee la cuenta elegida (`ReleerCuentaBancaria`, `GET /cuentas-bancarias/:id`). El filtro es del
  servidor y no tiene excepciones: activa, de la empresa de la conversación y en `GTQ`; sin empresa,
  ninguna (`conv_cuentas.go`). Una cuenta desactivada responde 422 con `rule: inactiva` y un texto claro.
- **Boleta rechazada por cuenta inactiva** (`POST /comprobantes` → 422 `rule: inactiva`): queda
  `fallida` sin reintento (`MotivoCuentaInactiva`: caja la registra a mano en Argos). Si la registró el
  asistente y seguía atendiendo, la conversación pasa a una persona (nota interna, `espera_persona`,
  `asistente.paso_a_persona` con `herramienta_fallo`).
- **«Enviar cuentas»** (`conv_enviar_cuentas.go`): `GET /conversaciones/{id}/texto-cuentas` muestra el
  texto fijo (banco, tipo, número, titular y moneda) y `POST …/mensajes` con `cuentas: true` lo manda;
  el servidor vuelve a armarlo, así que nadie escribe ni cambia un dígito. Solo cuentas con titular
  (§10.2, punto 14); sin ninguna, 422 `sin_cuentas_para_enviar`. Permiso `conversaciones.responder`.
- **Asistente** (§10.2, punto 6): `cuentas_para_boleta` le da al modelo solo el id y el nombre; con
  número registrado prepara la marca `{{cuentas}}`, que el servidor reemplaza por el texto fijo al
  enviar. A un número desconocido no se las da. El historial que vuelve al modelo trae el texto tapado
  (`TextoCuentasTapado`). `registrar_boleta` relee la cuenta una sola vez y le pasa la lectura al caso de uso.
- **Textos escritos a mano** (`revision_cuentas.go`, §10.2 punto 11): `GET /revision-cuentas`
  (`canales.configurar`) lista manuales, respuestas rápidas y respuestas de fuera de horario activos que
  parecen llevar un número de cuenta. Solo avisa (en Administración): nunca bloquea guardar ni devuelve
  el número.
- No emite eventos nuevos (usa `conversacion.mensaje_enviado`, `boleta.fallida` y
  `asistente.paso_a_persona`).
## Centralita Issabel (voz E4a)

Contrato: `.claude/integration/contratos/voz.md` §2.10 y §3.12 («E4a hecha»). Iris escucha el AMI de
una Issabel 5 (Asterisk 18) **solo para leer**: cliente propio en `ami/` (TLS con huella fijada, sin
acciones de escritura), motor por centralita activa en `centralita_motor.go` (arriendo en la fila,
reconexión, latido, topes), traducción de eventos en `centralita_ami.go` (PJSIP/SIP, colas con
`Local/…`, internas, salientes a clientes, CDR) y casos de uso en `centralita*.go`. Las llamadas van en
`mensajeria.llamadas` con `origen = centralita` (todo lo de WhatsApp filtra `origen = 'whatsapp'`) y la
ventana llega por el feed de la bandeja como evento dirigido a quien le sonó.

- **WhatsApp y centralita a la vez** (`contratos/voz.md` §3.13): `receptoresLibres` (`voz_entrante.go`) no le
  hace sonar una de WhatsApp a quien habla o marca por la centralita mientras haya alguien libre; si no queda
  nadie, sí (el panel la ofrece con «Pausar y contestar»). Una de WhatsApp a la vez por persona sigue igual.
- **Motivo cuando no suena:** de cada extensión que sonó, el `DialEnd` no contestado (`hechoSenal`, lista
  cerrada de `DialStatus`) y la causa Q.850 del `Hangup` de su canal se guardan en
  `centralita_receptores` (`senal`, `causa`, `causa_texto`); la API los da por receptor con `senalTexto`
  y `llamada.perdida` suma `senales[]`. Nunca un motivo supuesto.
- **Varias empresas, la misma Issabel:** cada empresa tiene su centralita; `centralita_copiar.go` crea la de la empresa
  activa copiando la conexión de otra empresa en que la persona también opera (la contraseña se re-cifra en el
  servidor y no sale; `centralita.creada` con `origen: copia`).
- **Emite:** `centralita.creada`, `centralita.actualizada`, `centralita.estado_cambiado`,
  `extension.asignada`, `extension.quitada`, `llamada.entrante`, `llamada.contestada`,
  `llamada.terminada`, `llamada.perdida`, `llamada.saliente_iniciada`, `llamada.anotada`,
  `llamada.vinculada`, `llamada.cliente_asociado` (todos los `llamada.*` con `origen: centralita`).
- **Consume:** nada (el AMI no es un evento del outbox).
- **Historial de la empresa:** `GET /centralitas/llamadas?todas=true` (solo las de la centralita, de la más nueva a la más
  vieja, cursor `nextCursor`) con `direccion`, `estado` (`terminada`, `perdida`, `en_curso`), `extension`, `buscar` (3 dígitos
  o más del número; con `clientes.ver` también el nombre del cliente), `desde` y `hasta` (días de Guatemala, inclusive). Exige
  `llamadas.ver` y `centralita.configurar` o `centralita.asignar_extension`; la nota sigue las reglas de siempre. Lo usa la
  pantalla `/administracion/integraciones/centralita/llamadas`. No emite eventos.
- **Pruebas:** `ami/ami_test.go`, `centralita_ami_interno_test.go`, `centralita_test.go` y `centralita_historial_test.go`, contra el AMI
  falso de `ami/amifalso` (TLS, Login, Ping, ListCommands, eventos, corte, cambio de certificado).
- Guía para preparar Issabel: `docs/runbooks/centralita-issabel.md`.

## El teléfono de Iris (voz E4c)

Contrato: `.claude/integration/contratos/voz.md` §3.12 («E4c: el teléfono dentro de Iris»). El navegador y
la app hablan SIP sobre WebRTC con la Issabel **a través de Iris**: `sippuente/` reenvía cada mensaje entre
el WebSocket del navegador (`GET /telefono/sip`, con ticket de un uso de `POST /telefono/abrir`) y el WSS de
la Issabel (8089, certificado fijado por huella), responde los desafíos Digest con la credencial guardada
(la contraseña SIP nunca sale del servidor), deja marcar solo los destinos de `POST /telefono/llamar` (o
extensiones y grupos) y transferir solo a `transferir/destinos`. Un latido (`TelefonoLatido`, 10 s) revisa
sesión, permisos y extensión y corta con BYE. El audio va por el relevo de audio (TURN) de Iris, con
credenciales efímeras. Casos de uso en `telefono*.go`; consultas en `telefono.sql`. Las llamadas siguen en
`mensajeria.llamadas` (`origen = centralita` con `puente`, `origen = celular` las directas de la app) y el
AMI adopta la fila de una saliente del puente.

- **Relevo de audio** (§3.12, «El relevo de audio»; `telefono_relevo.go`, `relevo/`, `cmd/turn`): un TURN
  propio sobre `pion/turn` que corre como servicio `turn` (red del host, sin base ni secretos en su entorno)
  y reemplaza a coturn. Todo se configura en el panel y se aplica sin reiniciar: la IP de relevo, las URLs y
  el secreto son de la instalación (`mensajeria.telefono_relevo`, una fila; cambiarlos pide
  `centralita.configurar` + `empresas.todas`); la IP de audio de la Issabel, su rango y el límite de
  asignaciones son de cada empresa (`centralitas.audio_ip`, `audio_puerto_min/max`,
  `relevo_max_asignaciones`). Iris genera el secreto (cifrado con `IRIS_CLAVE_CIFRADO`, rotado por
  `iris clave rotar`) y lo cambia desde el panel; la clave anterior vale 2 × la vida de la credencial. El
  usuario TURN es `<vence>:iris-u<usuario>-e<empresa>-k<clave>`. `CorrerRelevo` manda la configuración al
  relevo por un socket unix (`IRIS_TURN_SOCKET`) al cambiar algo (`LISTEN iris_telefono_relevo`, que avisa
  un disparador de `centralitas`) y cada 15 s; el relevo ignora una generación vieja. El relevo solo deja
  pasar audio a la Issabel de la empresa de cada asignación y a su rango (PermissionHandler + un
  `PacketConn` que filtra cada paquete), nunca a una IP del propio servidor, loopback, link-local o
  multicast; límites por persona (4), empresa (de la centralita) y total (200). `PrepararRelevo` (al
  arrancar) importa una sola vez `IRIS_TURN_URLS`, `IRIS_TURN_SECRETO`, `IRIS_TURN_RELAY_IP` e
  `IRIS_TURN_ISSABEL_IP` de una instalación anterior y genera el secreto la primera vez.
  `IRIS_TELEFONO_APAGADO=true` es el interruptor de emergencia del servidor. Solo usan el relevo las
  personas con extensión del navegador activa (`PersonasDelRelevo`). La IP de audio la pone el admin de la
  empresa solo si es la de su centralita (otra, quien tiene `empresas.todas`), es única y el rango de audio
  va desde 10000. Varias empresas pueden compartir una Issabel (misma IP de audio y mismo host). Por TCP, 1536
  conexiones en total y, sin asignación, 1024 en total y 32 por IP (la nueva expulsa a la ociosa más
  antigua de su IP o la más antigua entre las IPs que más ociosas tienen, siempre con al menos 250 ms; si no
  hay ninguna, se rechaza), con 5 s para abrir una. Los conflictos de IP de audio solo cuentan centralitas
  activas con el AMI probado y gana la que ya estaba (`audio_desde`). Al cambiar el host de la centralita,
  la IP de audio se quita y se copia la del host nuevo cuando pase la prueba del AMI (`audioMotivo`).
- **Emite:** `telefono.relevo_cambiado`, `centralita.telefono_cambiado`, `centralita.telefono_probado`, `extension.telefono_cambiado`,
  `extension.registro_probado`, `grupo_centralita.creado`, `grupo_centralita.actualizado`,
  `llamada.directa_registrada`; y `llamada.saliente_iniciada`, `llamada.contestada`, `llamada.terminada`,
  `llamada.perdida`, `llamada.fallida`, `llamada.transferida` con `origen: centralita`. Llamadas entrantes en
  la app (E4c fase 4, `telefono_guardia.go` y `sippuente/guardia.go`): `telefono.guardia_cambiada`,
  `llamada.timbre_app` y `llamada.timbre_terminado`. La guardia (`CorrerGuardias`) registra la extensión de
  quien no tiene el teléfono abierto, deja sonar la entrante, crea el timbre y, si la app contesta, le entrega
  su conexión con el INVITE; con el panel o /campo abiertos se suelta y suena ahí.
- **Consume:** nada.
- **Pruebas:** `sippuente/puente_test.go` (puente, Digest, CSeq y branch, rechazos, corte) contra el Asterisk
  falso de `sippuente/sipfalso`, y `telefono_test.go` de punta a punta contra Postgres y el mismo falso.
  `relevo/servidor_test.go` (UDP real: solo hacia la Issabel y su rango, credenciales, rotación, límites,
  configuración insegura) y `telefono_relevo_test.go` (importación del .env, permisos, rotación sin secretos
  en auditoría ni outbox, interruptor del servidor y el relevo de verdad con la credencial de `abrir`).
- Guía para preparar Issabel y el servidor: `docs/runbooks/centralita-issabel.md` §9.

## Bienvenida y asistente con los equipos (contrato argosisp.md 0.9.0 §12.3–§12.5, B14 y B16)

- **`bienvenida_servicio`** (§6.3, la pide Argos): variables `nombre` (≤ 60), `plan` (≤ 80), `precio_mensual`,
  `moneda` y `codigo_cliente`. `nombre` y `plan` pasan por `motivoTextoInseguro` (`texto_seguro.go`): sin saltos de
  línea ni caracteres de control o formato, sin enlaces, dominios, IP ni correos, y con menos de 8 dígitos en todo el
  valor sin contar a lo más una velocidad («100/20 Mbps», «1G/1G»; 422 `validacion`). **Riesgo residual aceptado:**
  un teléfono escrito para parecer velocidad («Tel 55 123/456») pasa; nombre y plan vienen del catálogo y de la ficha
  del cliente en Argos, no de quien escribe por el chat. Las cuentas las
  inserta Iris (variable `cuentas`, nunca de Argos) de su instantánea (§7.8): activas, de la empresa, en GTQ, con
  titular y sin cambios en 24 h (`cambiada_en`) salvo confirmadas por un admin. Sin cuentas, la variante interna
  `bienvenida_servicio_sin_cuentas` con `detalle: sin_cuentas`. `origen { tipo: iris_orden, id }` (§6.2) solo con
  esta plantilla y una orden de Iris de ese servicio (si no, 422 `origen_invalido`); queda en `avisos.orden_id`.
- **Asistente** (apagadas de fábrica): `ver_equipo` → herramienta `estado_del_equipo` (`X-Iris-Actor: asistente_ia`;
  al modelo solo en línea, señal y último contacto); `cambiar_wifi` → `enlace_wifi`: con una verificación de
  identidad que coincidió en la conversación hace menos de 10 min (una por enlace), un enlace de un solo uso
  (10 min, 256 bits, Iris guarda solo su sha256) que el servidor pone en la marca `{{enlace_wifi}}`. El cliente
  usa `GET|POST /api/v1/mensajeria/publico/wifi/{token}` (sin sesión): consume el enlace y encola el cambio
  (`integracion/equipos`) con `metodo: datos_titular`; 410 `enlace_vencido` si se usó, venció o cambió el cliente
  de la conversación. La clave escrita en el chat se tapa (`TaparClaveWifi`) al guardar el mensaje y
  `RedactarParaIA` la tapa antes del modelo.

## Contactos del cliente en la atención (contrato con Argos §3.5 y §3.8, B22 y B25)

- **Quién escribe** (`conv_contactos_argos.go`): al llegar un mensaje, el número se busca en la
  instantánea (teléfono y móvil del titular) y en la caché de contactos de Argos. Con una sola persona,
  la conversación se asocia sola con el rol del contacto; un contacto con `persona_cliente_id` cuenta
  como esa persona (José), y el servicio de su mamá aparece «a su cargo». Al abrir la conversación (y
  antes de un turno del asistente), `PrepararContactosConv` relee los contactos del cliente si tienen
  más de 24 h o, sin cliente, busca el número en Argos (una vez al día por número, tabla
  `mensajeria.contactos_buscados`) y, si queda una sola persona, la asocia
  (`conversaciones.asociar_por_contacto`, `conversacion.cliente_asociado` con `origen: contacto`).
- **Falla cerrado:** la conversación guarda el contacto con que se asoció (`conversaciones.contacto_argos_id`).
  El rol es de titular solo si el número es el teléfono o el móvil del cliente, o si un supervisor lo
  confirmó o pasó la verificación fuerte; de contacto, solo si ese contacto sigue en la caché; si no,
  `sin_confirmar`, sin permisos (`422 cliente_sin_confirmar`). Si Argos quita el contacto
  (`argos.contactos_cambiados`, suscriptor `SuscribirContactos`), la conversación pierde la verificación.
  Un contacto a cargo (`persona_cliente_id`) cuenta como la otra persona solo si el número es su teléfono o su móvil.
- **El rol decide:** `rolContacto` en el detalle de la conversación (rol, permisos, «sus servicios» y
  «los que tiene a cargo», solo código y nombre). Boletas, promesas, tickets y el saldo pasan por
  `accesoAServicio`: un contacto solo con su permiso (`pagar`, `reportar`, `consultar`) y sobre sus
  servicios (`403 servicio_fuera_del_contacto`, `403 permiso_de_contacto`); lo reservado al titular nunca
  lo abre un contacto. Las acciones van a Argos con `X-Iris-Contacto` (la boleta la guarda en
  `boletas.contacto_argos` para que reintentos y reconexión manden la misma).
- **Varios clientes con el mismo número:** no se asocia ni se muestra ningún dato.
  `POST /conversaciones/{id}/elegir-cliente` (`conversaciones.elegir_cliente`, también el asistente con
  la herramienta `elegir_cliente`) compara el número de servicio que da el cliente solo contra los que
  comparten el número; 3 fallos por conversación y 5 por número al día (`mensajeria.elecciones_cliente`,
  sin la referencia); acertar asocia (`conversacion.cliente_asociado` con `origen: referencia`).
- **Contacto de Iris unido a un cliente:** con Argos ≥ 0.10.0 se crea en Argos por la cola de pendientes
  (`POST /clientes/:id/contactos`, `iris:contacto:<cliente_id>:<contacto_iris_id>`), relación `otro`, con
  todos los permisos (decisión 7 del PM) y `X-Iris-Actor` del agente; nunca desde el asistente.
- **Asistente:** recibe quién escribe (rol, permisos y códigos de servicio, nunca el nombre del servicio
  ni, si no es el titular, el nombre del titular). Con un contacto ve solo sus servicios; sin `consultar`,
  ni estado, ni precio, ni cuenta; sin `reportar`, no agenda visitas (y el panel no crea órdenes).
- **Permiso por número** (`consentimientos.go`, §6.4, 0.10.0 y 0.12.1): `POST /consentimientos` acepta
  `telefono` (E.164) de un contacto del cliente; el permiso y su vigente son de ese número. La
  `Idempotency-Key` lleva el HMAC del número (`argos:consentimiento:<e>:<c>:whatsapp:<h>:<ocurrido_en>`):
  con el número en claro, 422. El número no va a eventos (`por_numero`) y en la auditoría queda enmascarado.
- **Avisos de cobro a los contactos** (`avisos.go`): `factura_por_vencer`, `factura_vencida` y
  `corte_por_falta_de_pago` salen también, una copia por contacto (`avisos.aviso_padre_id`), a los
  contactos con `avisos` que cubren el servicio, al número de la caché y solo con su permiso por número
  vigente (y sin baja en el chat). Sin Idempotency-Key, sin webhook hacia Argos y fuera del límite diario del cliente.
- **La caché de contactos no vence con Argos caído:** el rol se calcula con lo que haya; un contacto que
  ya no tiene el número de la conversación (o que pasó a titular) deja la conversación `sin_confirmar`
  aunque un supervisor la hubiera confirmado. Confirmar una conversación de un contacto confirma al
  contacto, no al titular. La baja que un contacto pide en el chat es solo de su número (nunca la del
  titular ni `contacto.baja`). Las copias de avisos salen solo de un original en cola, con límite diario
  por número, se revisan otra vez al enviar y no llevan el nombre ni el código del titular.
- **Asociar y confirmar a mano:** si el número es de un contacto del cliente en la caché, la conversación
  guarda ese contacto (su rol sale de sus permisos); `numeroDelCliente` mira primero el teléfono o el móvil
  del titular, después los contactos y al final el contacto de un servicio (`por_servicio`), que nunca da
  rol de titular. Asociar es un permiso de agente (`conversaciones.asociar`): volver a asociar a un
  cliente cuyo número no es de un contacto deja la conversación sin contacto y **siempre** sin
  verificación fuerte (aunque sea el mismo cliente), así que queda `sin_confirmar` (sin permisos) salvo
  que el número sea el teléfono o el móvil del titular; para dejarla como titular, un supervisor la
  confirma (`confirmar-cliente`) o el titular pasa la verificación fuerte. Todo queda auditado
  (`conversaciones.asociar`, `conversacion.cliente_asociado`, `conversaciones.confirmar_cliente`).
- **La verificación fuerte es de quien la pasó:** el trigger `conv_contacto_verificacion` la borra si
  cambia el contacto con que se asoció la conversación o si se pierde la verificación del número.
- **Copias sin plantilla neutra:** si la plantilla de Meta de avisos lleva datos del titular, no hay
  copias y el aviso original guarda `copias_motivo = sin_plantilla_contacto`. Los candados de los números
  se toman ordenados; el límite diario de un número cuenta todos sus avisos (originales y copias) y un
  aviso urgente tiene tope duro (`TopeUrgenteNumero` veces el límite).

## Credenciales de TV al cliente (contrato argosisp.md 0.17.0 §4.3, B38; `avisos_tv.go`)

- Consume `orden.tv_credenciales_por_enviar` (worker, `mensajeria.credenciales_tv`) y pide el aviso interno
  `credenciales_tv` por WhatsApp (`usuario_tv` y `contrasena_tv`) con las reglas de §6.5. Hace falta una plantilla
  aprobada en Meta para ese código en el número de avisos de la empresa.
- El aviso guarda en `contrasena_tv` solo una referencia al depósito cifrado de la orden (`tv:<uuid>:<orden_id>`);
  la contraseña se abre al armar el envío hacia Meta y el depósito se borra cuando el aviso termina (enviado,
    fallido o bloqueado). Un evento repetido no manda otro aviso; nadie pide la plantilla por la API. El usuario del
    evento (el del intento o el que confirmó Nodo) manda sobre el de la copia.
  - Si el aviso no se puede pedir (la copia ya se borró, sin usuario, cliente fuera de la empresa o plantilla sin
    aprobar), borra la copia y emite `aviso.omitido`. `aviso.creado` y `aviso.enviado` llevan `idempotency_key`: campo
      marca el mensaje como enviado solo con la confirmación (y solo de un aviso `origen = iris`, plantilla
      `credenciales_tv`, de la empresa de la orden).
    - El prefijo `iris:` de la Idempotency-Key está reservado: Argos usa `argos:aviso:*` (§6.2) y nadie pide
      `iris:tv-credenciales:*` por fuera de campo (422 `idempotency_key_reservada`).

