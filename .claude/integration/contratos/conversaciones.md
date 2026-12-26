# Contrato de la bandeja de conversaciones con clientes (fase 1, sin IA)

Lo implementa I1 en el servicio de mensajería (`apps/api/cmd/mensajeria`, schema `mensajeria`,
código en `apps/api/internal/mensajeria/conv_*.go`). Lo usa el panel (I3, «Conversaciones» y
«Administración / Números y canales»). Los tipos están en `packages/contratos` (operaciones
`*Conversacion*`, `*Cola*`, `*Etiqueta*`, `*RespuestaRapida*`, `*ContactoIris*`, `*Horario*`,
`*Manual*`): no los copies a mano.

Base: `/api/v1/mensajeria`. La API la reenvía tal cual al proceso de mensajería. Auth: la bandeja
es de **personas con sesión del panel** (cookie `HttpOnly` + CSRF) y `conversaciones.ver`: toda
lectura y acción sobre una conversación (también las que piden otro permiso, como `crear-ticket`
con `tickets.crear`, boletas, promesas o adjuntos de la entidad `conversacion`) responde **404** a
un token de API (`Authorization: Bearer`, aunque sea de un supervisor), a un usuario de
integración (`integracion_argos`, `integracion_horus`) y a quien no tiene `conversaciones.ver`. Multiempresa: la empresa activa (`X-Iris-Empresa`
si el usuario tiene varias); todo lo de aquí lleva `empresa_id` y se filtra por ella. Errores RFC
9457 (`type: urn:iris:problema:<codigo>`). Listas `{ data, nextCursor }` con `?cursor=&limit=`.
Las acciones son `POST …/<verbo>` (nunca PATCH de estado) y aceptan `Idempotency-Key`; las que
editan algo llevan `version` (409 `conflicto_version` si cambió).

Entrega en dos PR:

- **PR A** (§1–§9): varios números por empresa, conversaciones, colas, asignación, etiquetas, notas,
  menciones, contactos, acciones (ticket, orden, prospecto, boleta, promesa), respuestas rápidas y
  tiempo real.
- **PR B** (§10–§11): horarios y feriados (entidad genérica), fuera de horario, guardia y biblioteca
  de manuales.

La opción «que atienda un asistente» y todo lo de IA son de la **fase 2**; aquí solo quedan los
puntos de extensión (§10.4). El asistente que **sugiere** respuestas (fase 2, aprobado) está en §16.

## 1. Números de WhatsApp (canales)

Una empresa tiene **varios números** (`mensajeria.canales`), cada uno con:

| Campo | Qué es |
| --- | --- |
| `usos[]` | Uno o varios de `avisos`, `soporte`, `cobros`, `ventas`. Es una etiqueta para la bandeja (color del número) y para el filtro; no restringe lo que se puede contestar. |
| `avisosEmpresa` | `true` en **uno solo por empresa** (activo): es el número por el que salen los avisos de §6 del contrato con Argos (`POST /avisos`). Exige `avisos` en `usos`. Al crear el primer número con `avisos` de la empresa queda marcado solo. Marcar otro lo quita del anterior en la misma transacción. Sin número de avisos activo: los avisos quedan `bloqueado` / `canal_no_disponible`. |
| `colaId` | Cola a la que llegan las conversaciones nuevas de ese número (null = sin cola). |
| `horarioId`, `fueraDeHorario` | PR B (§10). |

- El número que existía antes de esta versión quedó migrado como `usos = [avisos, soporte]` y
  `avisosEmpresa = true`. Los avisos no cambian.
- Si un cliente responde a un aviso, la conversación queda en **ese** número (la de
  `(empresa, número, contacto)`) y lleva el evento de sistema «Respondió al aviso «…»» (§3.4).
- Credenciales y datos de Meta: igual que antes (`POST /canales`, `POST /canales/{id}/actualizar`,
  permiso `mensajeria.configurar`). `POST /canales` acepta además `usos`, `avisosEmpresa` y `colaId`.
- Uso, cola, número de avisos y (PR B) horario: `POST /canales/{id}/configurar`
  `{ version, usos, avisosEmpresa, colaId, horarioId?, fueraDeHorario? }` con `canales.configurar`
  (solo personas con sesión: un token o una integración recibe 404).
- 409 `canal_existente` solo si el `phoneNumberId` ya está en otro número **activo** (al crear, al
  actualizar o al activar). Hay varios números por empresa: no hay límite de uno activo. (Caso raro:
  activar un número que conserva `avisosEmpresa: true` cuando la empresa ya tiene otro número de
  avisos activo también responde `canal_existente`; márcalo de avisos con `configurar` después.)
  Crear con `avisosEmpresa: true` lo quita del número de avisos anterior (antes respondía 409).
- **Varios números en la misma app de Meta.** Meta manda los webhooks de todos los números de una
  app a una sola URL, salvo que cada número tenga la suya: configura en Meta, por número,
  `override_callback_uri` = `…/api/v1/mensajeria/canales/{id}/webhook` (Graph API
  `POST /{waba_id}/subscribed_apps` con `override_callback_uri` y `verify_token`, o por número con
  `POST /{phone_number_id}` `webhook_configuration.override_callback_uri`). Si aun así llega a un
  canal un cambio de otro `phone_number_id`, Iris lo pasa al número activo de ese
  `phone_number_id` **solo** si es de la misma empresa y tiene el mismo `app_secret` con el que se
  verificó la firma; si no, lo descarta (queda anotado en el entrante).

### 1.1 Alta, credenciales y conexión de un número (pantalla «Números de WhatsApp»)

Todo con `mensajeria.configurar`. Las credenciales (token, app secret, verify token) se guardan
cifradas y **nunca** se devuelven ni salen en logs, auditoría o eventos.

**Campos nuevos de `Canal`** (los devuelven `GET /canales`, `GET /canales/{id}` y las respuestas de
crear, actualizar, configurar, activar, desactivar):

| Campo | Qué es |
| --- | --- |
| `estado` | `activo` \| `inactivo` (lo mismo que `activo`, para la columna de la lista) |
| `conexion` | Lo que muestra la columna «Conexión», calculado en el servidor: `desactivado` (inactivo), `sin_probar` (nunca se probó o cambiaron token, `phoneNumberId` o `numero` después de la última prueba), `token_invalido`, `numero_no_coincide`, `sin_permiso`, `error_meta` (la última prueba falló así), `webhook_sin_verificar` (la prueba dio `conectado` pero Meta aún no verificó el webhook) o `conectado` |
| `ultimoEstado` | Resultado de la última prueba (`conectado`, `token_invalido`, `numero_no_coincide`, `sin_permiso`, `error_meta`) o null (sin probar) |
| `ultimoDetalle` | Texto corto en español de la última prueba (null si fue `conectado`); nunca lleva el token |
| `ultimaPruebaEn` | Cuándo se probó por última vez (null = nunca) |
| `webhookVerificadoEn` | Última verificación correcta de Meta (`GET …/webhook` con `hub.challenge` y el verify token del número). Null = Meta no la ha hecho, o se cambió el verify token después |
| `ultimoMensajeEn` | Último webhook firmado que llegó de Meta a este número (cualquier cambio: mensaje, estado, calidad). Precisión de 1 minuto |
| `tokenGuardadoEn`, `appSecretGuardadoEn`, `verifyTokenGuardadoEn` | Cuándo se guardó por última vez cada credencial (para «•••• guardado el …»). Nunca el valor |
| `webhookUrl` | URL completa para pegar en Meta (`IRIS_BASE_URL` + `webhookRuta`). Sin `IRIS_BASE_URL` es solo la ruta y `webhookUrlCompleta` es `false` (el panel antepone su propio origen) |
| `webhookUrlCompleta` | `true` si `webhookUrl` es absoluta |
| `verifyTokenGenerado` | **Solo** en la respuesta de crear o actualizar cuando Iris generó el verify token (ver abajo). Ausente en cualquier otra respuesta |

`webhookRuta` se mantiene. Probar, la verificación del webhook y la llegada de webhooks **no**
cambian `version` (no le dan 409 a un formulario abierto).

**Crear** (`POST /canales`): `verifyToken` pasa a ser opcional. Vacío o ausente = Iris genera uno
(`vt_` + 32 caracteres aleatorios) y lo devuelve **una sola vez** en `verifyTokenGenerado`. Si el
cliente manda el suyo (16–256), se usa y la respuesta no trae `verifyTokenGenerado`. Con
`Idempotency-Key`, una respuesta con `verifyTokenGenerado` no se guarda: repetir la clave responde 409
`idempotencia_no_repetible` (el número ya quedó creado; se ve en la lista).

**Actualizar** (`POST /canales/{id}/actualizar`): suma `generarVerifyToken: bool` («Generar otro»):
Iris genera uno nuevo y lo devuelve una vez en `verifyTokenGenerado` (no se puede mandar junto con
`verifyToken`: 422 `validacion`). Cambiar el verify token (generado o enviado) borra
`webhookVerificadoEn`: hay que pegarlo en Meta y verificar otra vez. Cambiar `token`,
`phoneNumberId` o `numero` borra el resultado de la última prueba (`conexion: sin_probar`).

**Detalle**: `GET /canales/{id}` → `Canal`. Solo personas con sesión del panel (un token de API o una
integración reciben 404; `GET /canales` no cambia). 404 si no existe, es de otra empresa o no tiene
empresa cuando ya hay empresas registradas (lo mismo en probar, actualizar, activar y desactivar).

**Probar conexión**: `POST /canales/{id}/probar`, sin cuerpo (acepta `Idempotency-Key`). Solo
personas con sesión del panel: un token de API o una integración recibe 404. Iris llama a la Graph
API `GET /{phone_number_id}?fields=display_phone_number,verified_name,quality_rating` con el token
guardado (mismo host y tiempos que los envíos; 15 s) y responde 200 `PruebaCanal`:

```
{ canalId, estado, detalle, probadoEn, numeroMeta, nombreVerificado, calidad,
  webhookVerificado, webhookVerificadoEn, ultimoMensajeEn, conexion }
```

| `estado` | Cuándo |
| --- | --- |
| `conectado` | 2xx, el `id` es el `phoneNumberId` del número y `display_phone_number` es `numero` (se comparan solo los dígitos) |
| `token_invalido` | HTTP 401 o error de Meta con código 190 (token vencido, revocado o mal pegado) |
| `numero_no_coincide` | El `display_phone_number` de Meta no es `numero`, el `id` devuelto es otro, o Meta no encuentra ese `phone_number_id` con este token (código 100, subcódigo 33). `numeroMeta` trae lo que Meta dice cuando lo sabe |
| `sin_permiso` | HTTP 403 o códigos 10 o 200–299 (al token le falta `whatsapp_business_management` / `whatsapp_business_messaging` o acceso a la WABA) |
| `error_meta` | Cualquier otra cosa: Meta no respondió, 5xx, 429, cuerpo ilegible. `detalle` dice qué pasó sin el mensaje de Meta (que puede repetir el token) |

- `calidad`: `alta` (GREEN), `media` (YELLOW), `baja` (RED), `desconocida` (otro), o null si no se
  leyó. `nombreVerificado`: el `verified_name` de Meta (o null).
- `webhookVerificado` = `webhookVerificadoEn` no es null.
- El resultado queda en el número (`ultimoEstado`, `ultimoDetalle`, `ultimaPruebaEn`), con su fila de
  auditoría (`mensajeria.probar_canal`, sin credenciales) y el evento `canal_mensajeria.probado`
  `{ canal_id, empresa_id, estado }`. Un número inactivo también se puede probar.
- **Sin esperar a «Probar».** Si al **enviar** (un mensaje de la bandeja o un aviso) Meta rechaza el
  token (401 o código 190, con cualquier subcódigo) o los permisos (**solo** los códigos 10 y
  200–299), el número queda con `ultimoEstado` `token_invalido` / `sin_permiso` en ese momento y
  `conexion` lo refleja en la siguiente lectura. `ultimoDetalle` solo lleva números (status y
  código de Meta). Se emite `canal_mensajeria.probado` con `origen: "envio"`, una sola vez por
  cambio de estado (no una por mensaje rechazado).
  - Un **403 con otro código** (130497 país restringido para la cuenta, 131031 cuenta bloqueada…)
    depende del destinatario o de la cuenta, no del token: el mensaje falla `rechazado_por_canal`
    y el número **no** se marca. (Al enviar manda el código; «Probar» sigue como estaba.)
  - **Se limpia sola:** el primer envío que Meta acepta después devuelve el número a `conectado`
    y emite `canal_mensajeria.probado` (`estado: conectado`, `origen: "envio"`) una vez. Solo se
    limpia la marca que puso un envío (`canales.rechazado_por_envio`): lo que dijo «Probar» no lo
    pisa un envío. También se limpia con «Probar» o al cambiar el token.
  - **Auditoría:** el envío que marca o limpia el número deja su fila en `auditoria.acciones`
    (`mensajeria.registrar_mensaje` o `mensajeria.registrar_envio`) con `canal_id`, `canal_estado`
    y, en el rechazo, el status y el código de Meta. Los demás envíos de la bandeja no dejan fila.
  - **Avisos (Argos):** el motivo de `aviso.fallido` es siempre uno del §6.6; un rechazo por token
    o permiso, llegue en la respuesta o después por webhook, sale como `rechazado_por_canal`.
- 404 si el número no existe o es de otra empresa; 422 `cifrado_no_disponible` sin `IRIS_CLAVE_CIFRADO`.

## 2. Colas, etiquetas y respuestas rápidas

**Cola** (`mensajeria.colas`): `nombre` (único por empresa), `descripcion`, `slaRespuestaMin`
(minutos para contestar un mensaje del cliente; null = sin SLA), `slaPorVencerMin` (cuánto antes
de vencer pasa a «por vencer»; por defecto 25 % del SLA), `miembros[]` (agentes), `activa`,
`version`. Una cola define **el alcance**: un agente ve las conversaciones de las colas de las que
es miembro (§4).

| Método y ruta | Permiso | Qué hace |
| --- | --- | --- |
| `GET /colas` | `conversaciones.ver` | Colas de la empresa (con miembros) |
| `POST /colas` | `canales.configurar` | Crear |
| `POST /colas/{id}/actualizar` | `canales.configurar` | Nombre, descripción y SLA (`version`) |
| `POST /colas/{id}/miembros` | `canales.configurar` | Fija la lista de miembros `{ version, usuarioIds[] }` (usuarios activos de la empresa con `conversaciones.ver`; si no, 422 `usuario_no_disponible`) |
| `POST /colas/{id}/activar` · `/desactivar` | `canales.configurar` | Una cola inactiva no recibe transferencias ni conversaciones nuevas (las de un número con esa cola llegan sin cola) |

**Etiqueta** (`mensajeria.etiquetas`): `nombre` único por empresa, `color` (`neutro`, `marca`,
`info`, `exito`, `alerta`, `peligro`: tokens de la identidad Horus), `activa`.
`GET /etiquetas` (`conversaciones.ver`); `POST /etiquetas`, `/etiquetas/{id}/actualizar`,
`/activar`, `/desactivar` (`conversaciones.configurar`).

**Respuesta rápida** (`mensajeria.respuestas_rapidas`): `atajo` (`/visita`, único por empresa),
`titulo`, `texto` (texto plano, ≤ 4000, con `{{nombre}}` opcional que el panel reemplaza),
`colaId` (null = todas las colas), `activa`. `GET /respuestas-rapidas?colaId=&q=`
(`conversaciones.responder`: las de la cola y las generales); `POST /respuestas-rapidas`,
`/{id}/actualizar`, `/activar`, `/desactivar` (`conversaciones.configurar`). Usarla es mandar su
texto como un mensaje normal (opcional `respuestaRapidaId` en el envío, solo para métricas).

## 3. Conversación y mensajes

### 3.1 Conversación

Una por **(empresa, número, contacto)**: el contacto es el teléfono de WhatsApp (E.164). No se
cierra nunca: se resuelve y se reabre.

```json
{ "id": 41, "empresaId": 1, "version": 7,
  "canal": { "id": 3, "nombre": "Soporte", "numero": "+50222000010", "usos": ["soporte"] },
  "cola": { "id": 2, "nombre": "Soporte" },                         // o null
  "numero": "+50255120041", "perfilNombre": "Carlos R.",            // nombre de WhatsApp
  "titulo": "Carlos Ruiz",            // cliente > contacto de Iris > perfil de WhatsApp > número
  "contacto": { "tipo": "cliente", "clienteId": 4101, "servicioId": 41010,
                "contactoIrisId": null, "prospectoId": null, "asociacion": "automatica" },
  "estado": "abierta", "reabiertaEn": null,
  "asignado": { "id": 7, "nombre": "Andrea Castillo" },             // o null
  "etiquetas": [{ "id": 3, "nombre": "Sin servicio", "color": "peligro" }],
  "ventana": { "abierta": true, "cierraEn": "…" },                  // 24 h desde el último mensaje del cliente
  "sla": { "estado": "por_vencer", "venceEn": "…", "esperaDesde": "…" },  // estado: sin | en_tiempo | por_vencer | vencido
  "ultimoMensaje": { "id": "…", "direccion": "entrante", "tipo": "texto", "texto": "Ya lo reinicié…", "creadoEn": "…" },
  "noLeidos": 2, "ultimaActividad": "…", "creadaEn": "…" }
```

Los objetos opcionales (`cola`, `asignado`, `ultimoMensaje`, `clienteResumen` y, en los mensajes,
`autor`, `adjunto`, `ubicacion`, `plantilla`, `evento`) van **ausentes** cuando no aplican (no
`null`): huma no publica objetos anulables. Los escalares opcionales sí van `null`. Las **listas**
van siempre `[]` cuando están vacías (nunca `null`), y el contrato las declara no anulables.

`contacto.tipo`: `cliente` (cliente de Argos: solo su id; nombre, servicio, saldo y zona salen de la
instantánea de lectura o de `GET /clientes/{id}` de la API, nunca de una copia), `contacto_iris`
(§5.2), `prospecto` o `desconocido`. `asociacion`: `automatica` (una sola coincidencia exacta del
número en la instantánea de Argos de la empresa al llegar el primer mensaje) o `manual`.
`verificado`: el número de la conversación es un teléfono del cliente en la instantánea
(`telefono`, `movil` o `contacto_telefono`), o un supervisor confirmó la asociación (§5.1). Sin
verificar no hay plantillas fuera de la ventana, boletas ni promesas a su nombre (422
`cliente_sin_confirmar`).

**Detalle** (`GET /conversaciones/{id}`): lo anterior más `vinculos[]` (tickets, órdenes,
prospectos, boletas y promesas creados desde la conversación: `{ tipo, id, referencia, creadoEn }`,
p. ej. `{ tipo: "ticket", id: 4812, referencia: "TK-004812" }`), `participantes[]` (mencionados) y
`clienteResumen` (de la instantánea: `nombre`, `codigo`, `servicios[] { id, codigo, plan, estado,
zona }`, `sincronizadoEn`; null si no hay cliente o no hay instantánea).

### 3.2 Estados

| Estado | Cuándo |
| --- | --- |
| `abierta` | Llegó un mensaje del cliente que nadie contestó todavía (o se reabrió a mano) |
| `esperando_cliente` | Un agente contestó (mensaje saliente aceptado); el SLA se detiene |
| `resuelta` | `POST …/resolver`. Si el cliente vuelve a escribir, pasa a `abierta` con `reabiertaEn` (evento `conversacion.reabierta`); conserva la asignación si el agente sigue activo y en la cola, si no queda sin asignar |

Las notas internas y los mensajes de sistema no cambian el estado.

### 3.3 Mensajes

```json
{ "id": "0193…", "conversacionId": 41, "seq": 18,
  "direccion": "entrante",            // entrante | saliente | nota | sistema
  "tipo": "texto",                    // texto | imagen | documento | audio | video | ubicacion | plantilla | contacto | sistema
  "texto": "Ya lo reinicié y sigue igual.",   // texto plano (nunca HTML); null si no tiene
  "adjunto": { "id": "…", "estado": "completo", "mime": "image/jpeg", "tamano": 1258291,
               "nombre": "modem.jpg", "urlDescarga": "/api/v1/adjuntos/…",
               "ancho": 1600, "alto": 900 },   // o ausente. ancho/alto: imagen JPEG, PNG o GIF, en píxeles como se
                                      //   ve (orientación EXIF aplicada), leídos solo de la cabecera (≤ 256 KiB)
                                      //   al guardar el medio de WhatsApp o al enviar desde el panel; null sin
                                      //   medidas (WebP, documento, mensaje anterior, cabecera ilegible): el
                                      //   panel reserva 4:3
  "ubicacion": { "lat": 14.6, "lon": -90.5 },  // o ausente
  "plantilla": { "codigo": "tecnico_en_camino", "variables": { … } },          // saliente con plantilla
  "autor": { "id": 7, "nombre": "Andrea" },    // saliente y nota; null en entrante y sistema
  "estadoEntrega": "leido",           // saliente: en_cola | enviado | entregado | leido | fallido
  "motivoFalla": null,                // con fallido: numero_invalido | rechazado_por_canal | fuera_de_ventana | agotado | sin_permiso | token_invalido | sin_permiso_meta | cliente_sin_confirmar | plantilla_no_disponible | dato_faltante
  "causaFalla": null,                 // con fallido: { texto, accion, numero } en llano (§7.2.1)
                                      //   | token_invalido (Meta rechazó el token del número: 401 / 190)
                                      //   | sin_permiso_meta (al token le falta permiso: códigos 10 / 200–299)
  "codigoFalla": { "status": 401, "codigo": 190, "subcodigo": 463 },
                                      // SOLO para quien tiene `mensajeria.configurar` (administra los números);
                                      // ausente para los demás y si Meta no dio código. Cada campo puede ser null
                                      // (`status` es null si el rechazo llegó después, por webhook). Son solo
                                      // números: nunca el texto de Meta ni nada del token (eso queda en la base).
  "menciones": [{ "id": 9, "nombre": "Laura Méndez" }],   // nota
  "evento": { "tipo": "ticket_creado", "referencia": "TK-004812", "entidadId": 4812, "actorNombre": "Andrea" }, // sistema
  "creadoEn": "…", "enviadoEn": "…", "entregadoEn": "…", "leidoEn": "…" }
```

Eventos de sistema (`evento.tipo`): `conversacion_creada`, `asignada` (`actorNombre`,
`asignadoNombre`), `tomada`, `transferida` (`colaNombre`, `resumen`), `resuelta`, `reabierta`,
`etiquetada`, `cliente_asociado`, `contacto_iris_creado`, `ticket_creado`, `orden_creada`,
`prospecto_creado`, `boleta_registrada`, `boleta_aprobada`, `boleta_rechazada`, `promesa_creada`,
`respondio_aviso` (`plantilla`), `fuera_de_horario` (PR B), `guardia_avisada` (PR B),
`manual_enviado` (PR B). El panel arma el texto («Andrea creó TK-004812»).

### 3.4 Mensajes del cliente (webhook de Meta)

El webhook de Meta que ya existe (`POST /canales/{id}/webhook`) guarda el cuerpo en
`mensajeria.entrantes` (deduplicado) y lo procesa en un job. Por cada mensaje del número del canal:

- conversación de `(empresa del canal, canal, from)`: si no existe se crea en la cola del canal y,
  si el número coincide con **un solo** cliente de la instantánea de Argos de la empresa
  (`telefono`, `movil` o `contacto_telefono` del servicio; solo dígitos, `502` delante de 8
  dígitos), se asocia sola (`asociacion: automatica`);
- deduplicado por el id de Meta (`wamid`): el mismo webhook o el mismo mensaje dos veces no
  duplica nada;
- texto, ubicación, botón/lista (su texto), contacto (nombre) y medios: imagen, documento, audio,
  video o sticker. El medio se descarga de Meta en otro job y queda en el módulo de adjuntos
  (entidad `conversacion`); mientras tanto el mensaje trae `adjunto.estado = pendiente`. Si Meta no
  lo entrega en 5 intentos queda `rechazado`;
- `BAJA` / `ALTO` se procesan **antes** que el mensaje: registran la baja del número en la
  empresa (`mensajeria.consentimientos_numero`, origen `cliente`; vale también para contactos de
  Iris), dan de baja los avisos (§6.4) y luego quedan como mensaje (sin respuesta automática);
- si responde (`context.id`) a un aviso de ese número, o recibió un aviso de ese número en las
  últimas 72 h, se agrega el evento `respondio_aviso`;
- `perfilNombre` se toma de `contacts[].profile.name`.

Los estados de entrega (`sent`, `delivered`, `read`, `failed`) de los mensajes salientes actualizan
`estadoEntrega` (nunca retroceden); los de los avisos siguen igual que antes.

## 4. Quién ve qué (permisos y alcance)

| Permiso | Qué permite |
| --- | --- |
| `conversaciones.ver` | Ver las conversaciones de **sus colas** (miembro o supervisor de la cola, §14.1), las **sin cola mientras nadie las tiene** (§14.2), las asignadas a él y las que lo mencionan; sus mensajes, contadores, cambios y el flujo SSE |
| `conversaciones.supervisar` | Ver todas las de la empresa (todas las colas) |
| `conversaciones.iniciar` | Escribir primero a un cliente o contacto con permiso, con una plantilla aprobada (§14.3). **Sensible** |
| `conversaciones.pasar` | «Pasar a…» la conversación que tienes a un compañero de la cola (§14.4) |
| `conversaciones.responder` | Enviar mensajes y plantillas, notas internas con menciones, marcar leído, usar respuestas rápidas |
| `conversaciones.tomar` | Asignarse una conversación sin asignar que ve |
| `conversaciones.asignar` | Asignar a otro agente o quitar la asignación |
| `conversaciones.transferir` | Pasar a otra cola con un resumen |
| `conversaciones.etiquetar` | Poner y quitar etiquetas |
| `conversaciones.resolver` | Resolver y reabrir |
| `conversaciones.asociar` | Asociar a un cliente de Argos, crear y unir contactos de Iris |
| `conversaciones.registrar_boleta` | Mandar a Argos la boleta que envió el cliente (§6.4) |
| `conversaciones.registrar_promesa` | Simular y pedir a Argos una promesa de pago (§6.5) |
| `conversaciones.configurar` | Etiquetas y respuestas rápidas de la empresa |
| `canales.configurar` | Colas, uso, cola y horario de cada número; horarios y feriados (PR B) |
| `canales.prestar` | Prestar un número a otra empresa en la que también se opera, revocarlo y pasarle conversaciones (§15.3). Solo `admin` |
| `manuales.ver` / `manuales.editar` / `manuales.revocar_enlace` | Biblioteca de manuales; revocar un enlace público enviado (PR B) |

Crear ticket, orden o prospecto desde la conversación exige además el permiso del caso que se
reutiliza (`tickets.crear`, `ordenes.crear`, `prospectos.crear`).

Lo que no se ve responde **404**. Roles base:

| Rol | Permisos |
| --- | --- |
| `soporte` | ver, responder, tomar, pasar, iniciar, transferir, etiquetar, resolver, asociar, registrar_boleta, registrar_promesa, manuales.ver |
| `ventas` | ver, responder, tomar, pasar, iniciar, transferir, etiquetar, resolver, asociar, manuales.ver |
| `despacho` | ver, responder, tomar, pasar, etiquetar, resolver, manuales.ver |
| `supervisor` | todos los de arriba + supervisar, asignar, configurar, canales.configurar, manuales.editar, manuales.revocar_enlace |
| `lectura` | ver, manuales.ver |
| `admin` | todos (`canales.prestar` solo lo tiene `admin`) |

Los usuarios de integración no reciben ninguno en esta fase, y los tokens de API no entran a la
bandeja (404 aunque el usuario tenga los permisos). Son **sensibles** (asignarlos pide
re-autenticación): `conversaciones.supervisar`, `conversaciones.registrar_boleta`,
`conversaciones.registrar_promesa`, `conversaciones.configurar` y (fase 1.1) `conversaciones.iniciar`;
por eso asignar los roles `soporte`, `ventas` o `supervisor` también la pide, y en una sesión abierta
por el autologin desde Argos iniciar una conversación pide `POST /api/v1/sesion/reautenticar`.

## 5. Contactos

### 5.1 Cliente de Argos

- `GET /conversaciones/{id}/coincidencias`: clientes de Argos cuyo teléfono coincide exactamente
  con el número (§7.6 del contrato con Argos, `GET /clientes?telefono=`; si Argos no responde,
  las de la instantánea local con `origen: "instantanea"`), cada uno con `coincideEn[]`
  (`telefono`, `movil`, `contacto_servicio`) y sus servicios en la empresa; más los contactos de
  Iris con ese número. `contacto_servicio` no es el titular: el panel lo muestra como «contacto de
  un servicio». También `prospectos[]` (contrato con Argos §3.6, P2, B23): los prospectos abiertos de
  la **empresa de la conversación** con ese número en **cualquiera** de sus teléfonos
  (`comercial.prospecto_telefonos` o `prospectos.telefono`), solo los que el usuario ve con
  `prospectos.ver` y su alcance, cada uno con `prospectoId`, `numero`, `nombre`, `estado` y
  `principal`. Nunca la dirección, el plan ni la cotización.
- **Prospecto del número (B23):** una conversación nueva cuyo número no es de ninguna persona de la empresa (ni de un cliente ni de varios) queda ubicada en el prospecto
  (`contacto.tipo = prospecto`) si hay **uno solo** abierto en la empresa con ese número, sea el
  principal o no. `contacto.prospectoRestringido = true` cuando el prospecto se registró desde Argos
  y el número no es su principal: a ese número no se le comparte la cotización, la dirección ni el
  plan hasta confirmar con un código enviado al principal (esa confirmación aún no existe en Iris,
  así que la restricción no se levanta). La ficha lo avisa y enlaza al prospecto.
- `POST /conversaciones/{id}/asociar-cliente` `{ version, clienteId, servicioId? }`
  (`conversaciones.asociar`): Iris asegura la instantánea del cliente (y valida que sea de la
  empresa y que el servicio sea suyo; si no, 422 `cliente_fuera_de_empresa` /
  `servicio_fuera_de_empresa`). Solo guarda el id. Evento `conversacion.cliente_asociado`.
  Queda `verificado` si el número coincide con un teléfono del cliente en la instantánea; si no,
  queda sin verificar.
- `POST /conversaciones/{id}/confirmar-cliente` `{ version }` (`conversaciones.supervisar`):
  confirma una asociación manual sin coincidencia (`verificado: true`, evento de sistema
  `cliente_confirmado`, outbox `conversacion.cliente_confirmado`). 422 `sin_cliente` sin cliente.
- `POST /conversaciones/{id}/desasociar` `{ version }`: quita cliente, contacto de Iris, prospecto y la verificación.

### 5.2 Contacto de Iris

Para quien no es cliente (proveedor, personal, otro) o aún no lo es. Es un dato **propio de
Iris**, no una copia de Argos: `nombre`, `tipo` (`proveedor`, `personal`, `prospecto`, `otro`),
`telefono` (E.164), `nota`, `clienteId` (null hasta unirlo), `version`.

| Método y ruta | Permiso | Qué hace |
| --- | --- | --- |
| `GET /contactos-iris?q=` | `conversaciones.ver` | Buscar por nombre o número |
| `POST /conversaciones/{id}/contacto-iris` | `conversaciones.asociar` | Crea el contacto con el número de la conversación y lo asocia `{ version, nombre, tipo, nota? }` |
| `POST /contactos-iris/{id}/actualizar` | `conversaciones.asociar` | Nombre, tipo, nota (`version`) |
| `POST /contactos-iris/{id}/unir-cliente` | `conversaciones.asociar` | `{ version, clienteId }`: se volvió cliente. Sus conversaciones pasan a `contacto.tipo = cliente` con ese id (evento `contacto_iris.unido`), verificadas solo si el número coincide en la instantánea. El contacto queda como historial (`clienteId`, `unidoEn`) |
| `POST /contactos-iris/{id}/consentimiento` | `conversaciones.asociar` (baja); `acepta` exige además `conversaciones.supervisar` (403) | `{ estado: "acepta" \| "baja", motivo? }` → `{ telefono, estado, ocurridoEn }`: permiso de contacto por WhatsApp de ese número en la empresa (origen `agente`; evento `contacto_iris.consentimiento`). Con `acepta` vigente se le pueden mandar plantillas fuera de la ventana (§8). La baja por chat (§3.4) también cuenta, y si hay una baja del propio cliente sin un `acepta` posterior (aunque después haya bajas de agentes), `acepta` exige `motivo` (5–300 letras, queda guardado y auditado; si no, 422 `baja_del_cliente`). La baja por chat cuenta desde que Iris recibe el mensaje (un webhook tardío no queda detrás de un `acepta`) |

### 5.3 Prospecto

`POST /conversaciones/{id}/crear-prospecto` (`prospectos.crear`): la entrada es la de
`POST /api/v1/prospectos` (teléfono por defecto el de la conversación, origen `whatsapp`) y reutiliza
el caso de comercial en la misma transacción. Asocia el prospecto (`contacto.tipo = prospecto`).

## 6. Acciones desde la conversación

Todas reutilizan el caso de uso del módulo dueño **en la misma transacción** (un savepoint) y
agregan un mensaje de sistema y un vínculo. Exigen ver la conversación y el permiso del caso. La
`Idempotency-Key` se guarda con la respuesta (middleware).

| Método y ruta | Permiso | Reutiliza | Evento de sistema |
| --- | --- | --- | --- |
| `POST /conversaciones/{id}/crear-ticket` | `tickets.crear` | `POST /tickets` (cliente y servicio de la conversación por defecto; `descripcion` opcional) | `ticket_creado` |
| `POST /conversaciones/{id}/crear-orden` | `ordenes.crear` | `POST /ordenes` (cliente, servicio y ticket ligado por defecto) | `orden_creada` |
| `POST /conversaciones/{id}/crear-prospecto` | `prospectos.crear` | `POST /prospectos` | `prospecto_creado` |
| `POST /conversaciones/{id}/boletas` | `conversaciones.registrar_boleta` | §6.4 | `boleta_registrada` |
| `POST /conversaciones/{id}/promesas/simular` | `conversaciones.registrar_promesa` | `POST /promesas/simular` de Argos (lectura, sin auditar) | — |
| `POST /conversaciones/{id}/promesas` | `conversaciones.registrar_promesa` | §6.5 | `promesa_creada` |
| `GET /conversaciones/{id}/boletas` · `GET /boletas/{id}` | `conversaciones.ver` | §6.4.1 (lectura) | — |
| `POST /boletas/{id}/aprobar` | `boletas.aprobar` | §6.4.1: `POST /comprobantes/:id/aprobar` de Argos | `boleta_aprobada` |
| `POST /boletas/{id}/rechazar` | `boletas.rechazar` | §6.4.1: `POST /comprobantes/:id/rechazar` de Argos | `boleta_rechazada` |

### 6.4 Boleta (contrato con Argos §7.2)

`{ adjuntoId, servicioId?, metodo, cuentaBancariaId, bancoOrigenId?, referencia, monto,
fechaDeposito, nota? }`. Para el formulario: `GET /conversaciones/cuentas-bancarias` →
`{ data: [{ id, nombre, banco, numero, moneda }] }` (las activas en GTQ de la empresa activa; con
`?conversacionId=`, las de la empresa de esa conversación, la misma contra la que se valida la
boleta; 404 si no la ve) y
`GET /conversaciones/bancos` → `{ data: [{ id, nombre }] }`, las dos con
`conversaciones.registrar_boleta`, leídas de Argos en el momento (no se guardan; Argos caído: 503).
El adjunto se elige de los mensajes de la conversación (`MensajeConversacion.adjunto.id`); no hay
lista aparte. `adjuntoId` es una imagen o PDF de **esta** conversación (la que mandó el
cliente o una que subió el agente), y sus **bytes** deben ser JPEG, PNG, WebP o PDF (se revisan
con la firma del archivo, no con el tipo que declara Meta o el navegador; si no, 422
`adjunto_no_listo`). Exige cliente asociado (422 `sin_cliente`) y verificado (422
`cliente_sin_confirmar`). Iris guarda la
boleta (`mensajeria.boletas`, uuid) y la manda a Argos en un job (`POST /comprobantes` multipart,
`Idempotency-Key = iris:boleta:<id>`, `X-Iris-Actor: usuario:<id>`, `X-Iris-Conversacion:
<conversacion id>`, `canal_contacto = whatsapp`, `leido_por = persona`), con reintentos a 1 min,
5 min, 30 min, 2 h y 12 h. Estados: `por_enviar` → `registrada` (Argos la aceptó, con
`comprobanteId`) | `fallida` (rechazo de negocio: `referencia_duplicada`, validación…, con el
`detalle` de Argos) → `aprobada` | `rechazada` (§6.4.1). Decide caja en el panel de Argos o, desde
el contrato con Argos 0.7.0 (§7.7, pedido B3), la persona que atiende la conversación si es
un usuario de Argos vinculado; el asistente de IA nunca.

### 6.4.1 Aprobar y rechazar la boleta (contrato con Argos 0.7.0 §7.7, pedido B3)

Una **persona** aprueba o rechaza la boleta desde la conversación. Iris solo transmite la decisión:
**decide Argos** con el usuario de Argos vinculado a esa persona.

**Leer.** `GET /conversaciones/{id}/boletas` → `{ data: Boleta[] }` (en orden de registro) y
`GET /boletas/{id}` → `Boleta`; exigen ver la conversación (si no, 404). `Boleta` =
`{ id, conversacionId, estado, comprobanteId, detalle, referencia, monto, creadaEn, puedeDecidir,
pagoId, motivoRechazo, causaRechazo, verificadoPorNombre, decididaPor?, decididaEn, avisoCliente,
confirmacionArgos }`:

- `estado`: `por_enviar` | `registrada` | `fallida` | `aprobada` | `rechazada`. La boleta pendiente
  de decidir es la `registrada` (Argos la tiene como comprobante `pendiente`).
- `puedeDecidir`: está `registrada`, tiene `comprobanteId` y el Argos conectado informa contrato
  ≥ 0.7.0 (capacidad `aprobar_comprobantes` del conector). Las boletas de Iris son siempre de
  `canal = iris`. El panel muestra los botones si además la persona tiene `boletas.aprobar` o
  `boletas.rechazar`.
- `verificadoPorNombre`: el usuario de Argos que decidió (el vinculado, o caja). `decididaPor`
  (`{ id, nombre }`): el usuario de Iris que decidió desde la conversación; ausente si decidió caja
  en el panel de Argos, o si Argos no dice quién fue. `avisoCliente`: `enviado` | `sin_aviso` (ver
  «Aviso al cliente»).
- `confirmacionArgos`: `pendiente` (Argos avisó por webhook que el comprobante se resolvió e Iris lo
  está confirmando), `agotada` (no pudo confirmarlo después de varios intentos: revisarla en Argos;
  aprobar o rechazar desde aquí la sincroniza) o null.

**Decidir.**

| Ruta | Cuerpo | Permiso |
| --- | --- | --- |
| `POST /boletas/{id}/aprobar` | `{ nota?: string ≤ 400, facturas?: number[], montoEsperado?: "250.00" }` | `boletas.aprobar` |
| `POST /boletas/{id}/rechazar` | `{ motivo: string 3–500, causa?: no_aparece \| monto_distinto \| ilegible \| falta_dato \| duplicado \| otro }` | `boletas.rechazar` |

- Responden **200** con la `Boleta` ya resuelta. Aprobar va sin monto ni fecha: se aprueba por el
  monto del comprobante; si el depósito es por otro monto, se rechaza con `monto_distinto`.
- **`montoEsperado`** (opcional, decimal con dos decimales): el monto que la persona vio y confirmó
  en el diálogo. Si viene, Iris lo compara con el de la boleta y con el del comprobante en Argos
  (lo relee con `GET /comprobantes/:id`) **antes** de aprobar. Si alguno no coincide: 409
  `monto_cambio`, con `montoActual` en el problema, y no se llama a aprobar.
- El `motivo` del rechazo queda en Argos y en la boleta. Lo que recibe el cliente está en «Aviso al
  cliente».
- **Quién.** Solo una persona con su sesión del panel: un token de API, una integración o el
  asistente de IA reciben 403 `solo_personas` (aunque tengan el permiso). Debe ver la conversación,
  en su empresa activa (si no, 404), y la conversación no puede ser de solo lectura (préstamo
  revocado: 422 `conversacion_solo_lectura`; esa boleta la resuelve caja en Argos). `boletas.aprobar`
  y `boletas.rechazar` los tienen solo `admin` y el rol base `caja` (`supervisor` no: un despliegue no
  le da poder de caja a nadie; a quien lo necesite se le asigna el rol caja). Son permisos sensibles
  (MFA y re-autenticación en una sesión abierta por autologin). El permiso real lo decide Argos.
- **La boleta** debe estar `registrada` con `comprobanteId`: si no, 422 `boleta_no_registrada`. Ya
  decidida: 409 `boleta_ya_decidida`, salvo que la misma persona repita la misma decisión, que
  responde 200 con la boleta como quedó (sin volver a Argos).
- **Llamada a Argos**, sincrónica y fuera de la transacción (como las promesas; nunca por
  `integracion.pendientes`): `X-Iris-Actor: usuario:<id>`, `X-Iris-Conversacion:
  iris:conversacion:<id>`, `X-Empresa-Id` de la empresa activa e `Idempotency-Key =
  iris:aprobar:<comprobante_id>` / `iris:rechazar:<comprobante_id>`.
- **Idempotencia.** Las dos rutas aceptan `Idempotency-Key`, pero la respuesta no se guarda con ella:
  la clave hacia Argos sale del comprobante, así que repetir es seguro también después de un error
  (después de vincular, «Reintentar» con la misma clave vuelve a preguntar a Argos).
- **Auditoría del intento.** Antes de llamar a Argos queda una fila `boletas.aprobar` /
  `boletas.rechazar` con la boleta, el comprobante y el actor (`fase: intento`); el guardado deja otra
  (`fase: resultado`). La nota no se guarda; el motivo sí.
- **Con el 200 de Argos** (el `Comprobante` completo) la boleta se resuelve en una transacción:
  estado, `pagoId`, `verificadoPorNombre`, `decididaPor` (la persona de la sesión), mensaje de
  sistema, aviso al cliente y evento `boleta.aprobada` / `boleta.rechazada`. Si ese guardado falla
  (le quitaron el permiso, venció la re-autenticación o dejó de ver la conversación), la boleta
  **igual** queda como dice Argos, a su nombre (lo guarda el sistema) y la persona recibe el error.

**Errores** (problem+json en español; nunca el `detail` de Argos):

| Argos | Iris | Qué hace el panel |
| --- | --- | --- |
| 403 `actor_sin_vinculo` | 409 `argos_sin_vinculo` | «Vincula tu usuario de Argos para aprobar pagos»: ofrece «Vincular» (`POST /integraciones/argosisp/abrir` sin destino) y reintenta |
| 403 `actor_inactivo` | 403 `argos_usuario_inactivo` | Su usuario de Argos está inactivo |
| 403 `actor_sin_permiso` | 403 `argos_sin_permiso` | «Tu usuario de Argos no tiene permiso de caja» |
| 403 `actor_sin_empresa` | 403 `argos_sin_empresa` | Su usuario de Argos no tiene esa empresa |
| 403 `actor_ia_no_permitido` | 403 `solo_personas` | (Iris no llama a Argos con `asistente_ia`) |
| 409 `comprobante_revisado` | 409 `comprobante_revisado` | Ya lo resolvió caja u otra persona: Iris releyó `GET /comprobantes/:id` y la boleta local quedó sincronizada; volver a leerla |
| 422 `idempotency_key_reutilizada` | 409 `otra_persona_decidio` | La clave la usó otro actor: Iris releyó el comprobante y sincronizó la boleta |
| 409 `comprobante_no_es_de_iris` | 409 `comprobante_no_es_de_iris` | Se resuelve en la caja de Argos |
| 409 `iris_apagado` | 409 `iris_apagado` | Argos tiene apagado su conector con Iris |
| 409 `idempotencia_en_curso` | reintento corto (0,3 s, 0,7 s y 1,5 s); si no cede, 409 `idempotencia_en_curso` | «Reintentar» en unos segundos |
| 404 | 409 `comprobante_no_existe` | Revisar en Argos |
| otro 422 | 422 `decision_no_permitida` | Revisar facturas, motivo o causa |
| 401 u otro 403 (el token del conector) | 502 `argos_rechazo` | Avisar a un administrador |
| sin respuesta, 429 o 5xx | 502 `argos_no_disponible` | «Puede haberse aplicado en Argos: vuelve a intentar para confirmarlo». Repetir es seguro (la clave sale del comprobante) y dice cómo quedó |
| (`montoEsperado` no coincide) | 409 `monto_cambio` (con `montoActual`) | Mostrar el monto actual y pedir confirmar de nuevo |
| (sin conector activo) | 503 `conector_apagado` | — |
| (Argos informa contrato < 0.7.0) | 422 `argos_sin_aprobacion` | No mostrar los botones (`puedeDecidir = false`) |

Si la relectura muestra que el comprobante lo decidió **esta misma persona** (según
`verificado_iris_actor`) con el mismo resultado (se había perdido la respuesta), la acción responde
200 con la boleta.

**Solo Argos cambia el estado.** La boleta queda como diga Argos de su comprobante, con la fila
bloqueada, por tres caminos:

1. la respuesta 200 de Argos a quien decidió en Iris (`origen: iris`, `actor_id` = esa persona);
2. el webhook `comprobante.aprobado` / `comprobante.rechazado` de Argos (decidió caja en su panel, o
   llegó antes que la respuesta). **Es solo un aviso:** debe traer `empresa_id` y solo marca la boleta
   de ese comprobante en esa empresa (`confirmacionArgos: pendiente`). Pasados 20 s (la gracia deja
   ganar a la respuesta de quien decidió), el despacho del proceso de mensajería relee
   `GET /comprobantes/:id` y aplica lo que diga **Argos**, nunca el payload: estado, monto, motivo,
   causa y quién decidió. Exige que el comprobante sea el de la boleta, de `canal = iris` y de la
   misma empresa. Si Argos no lo confirma (no responde, sigue pendiente o no coincide), no se aplica
   y se reintenta a 1 min, 5 min, 30 min, 2 h y 12 h; agotados, `confirmacionArgos: agotada`, mensaje
   de sistema `boleta_sin_confirmar` y evento `boleta.confirmacion_agotada`. Otro webhook, o aprobar
   o rechazar desde Iris, la vuelve a sincronizar;
3. la relectura de `GET /comprobantes/:id` (409 `comprobante_revisado` u `otra_persona_decidio`), con
   las mismas validaciones de comprobante y canal.

**Quién decidió** (`decididaPor`, `actor_id` de los eventos): en el camino 1, la persona de la
sesión. En los caminos 2 y 3, el `verificado_iris_actor` del comprobante (contrato con Argos 0.7.1,
opcional) cuando es `usuario:<id>` de una persona de esta instalación; si no viene (Argos 1.15.0) o
es null (decidió caja), queda sin actor de Iris y solo se muestra `verificadoPorNombre`. El
`iris_actor` del comprobante es quien **registró** la boleta: nunca se usa para esto.

**Una resolución, un aviso.** La boleta pasa de `registrada` a `aprobada` o `rechazada` una vez: ahí
salen el mensaje de sistema, el aviso al cliente y `boleta.aprobada` / `boleta.rechazada`. Si otro
camino la encuentra resuelta con el mismo estado, solo completa quién decidió. Si Argos dice **otro**
estado que el guardado, gana Argos: la boleta se corrige, con mensaje de sistema `boleta_corregida`
y evento `boleta.corregida` (`de`, `a`), y **sin** otro aviso al cliente.

**Aviso al cliente** (una vez, al resolver; contrato con Argos §6.3): `boleta_confirmada`,
`boleta_rechazada` o `boleta_falta_dato` (causa `falta_dato`), con `monto` (el del comprobante en
Argos), `moneda` (GTQ) y `motivo`. Con la ventana de 24 h abierta sale como texto en la conversación;
cerrada, solo como plantilla si está aprobada en el número y el cliente tiene permiso de contacto.
Nunca a una baja, ni por un número apagado o que la empresa ya no usa: entonces
`avisoCliente = sin_aviso` (el mensaje de sistema queda igual y el agente puede escribirle). El
mensaje sale sin autor (`automatico: "bot"`) y nunca dice quién decidió.

En un rechazo, la variable `motivo` es un **texto fijo según la causa**, igual si rechazó una persona
de Iris o caja en Argos:

| Causa | Plantilla | Texto fijo (`motivo`) |
| --- | --- | --- |
| `no_aparece` | `boleta_rechazada` | «no encontramos el depósito. Revisa la referencia y la fecha, y envíala de nuevo» |
| `monto_distinto` | `boleta_rechazada` | «el monto no coincide con el depósito. Envíanos la boleta con el monto correcto» |
| `ilegible` | `boleta_rechazada` | «la foto no se lee bien. Envíanos una foto más clara» |
| `duplicado` | `boleta_rechazada` | «esa boleta ya se había usado. Si hiciste otro pago, envíanos su boleta» |
| `otro` (o sin causa) | `boleta_rechazada` | «no pudimos confirmarla con el banco. Escríbenos por aquí para revisarla» |
| `falta_dato` | `boleta_falta_dato` | «revisa que se vean la referencia, el monto y la fecha» (la plantilla agrega «Envíala de nuevo, por favor.») |

El motivo libre se agrega al final («. Detalle: …», todo en 200 caracteres) **solo si pasa el
filtro**, que es una **lista blanca**. Primero se normaliza (Unicode NFKC, sin caracteres de formato
`Cf` como el espacio de ancho cero, y con los espacios colapsados). Después solo se aceptan letras
del español (`a`–`z`, `A`–`Z`, `áéíóúüñ` y sus mayúsculas), espacios y `,;:¿?¡!()`. **Cualquier
dígito** (en cualquier escritura) **o punto** lo deja fuera, igual que una barra, un guion, una
arroba o una letra de otro alfabeto; solo se perdona el punto final de la frase. Si no pasa, el
cliente recibe solo el texto fijo; el motivo completo igual queda en la boleta (`motivoRechazo`), va
a Argos y se ve en el panel. Así el número oficial de la empresa no sirve para mandar enlaces,
dominios, cuentas ni teléfonos, tampoco disfrazados con Unicode.

**Mensajes de sistema:** `boleta_aprobada` y `boleta_rechazada`, con `actorNombre` (la persona de
Iris si decidió desde la conversación; si no, el usuario de Argos), `referencia`, `entidadId` (la
boleta) y, al rechazar, `detalle` (el motivo completo: lo ve el equipo). Además `boleta_corregida`
(`detalle`: «aprobada → rechazada») y `boleta_sin_confirmar`. El panel vuelve a leer las boletas al
recibirlos.

**Vínculo.** Iris no sabe si la persona tiene su usuario de Argos vinculado: lo descubre con el 409
`argos_sin_vinculo`. El vínculo lo crea Argos cuando la persona abre el enlace de
`POST /api/v1/integraciones/argosisp/abrir` (contrato con Argos §1.3; API principal, permiso
`integraciones.abrir_argos`): `{ destino?: { tipo: "cliente" | "servicio", idExterno } }` →
`{ url, expiraEn }`, de un solo uso (60 s; se abre en otra pestaña). Sin `destino` es «Vincular mi
usuario de Argos». 409 `conector_apagado` / `iris_apagado`, 422 `argos_sin_aprobacion`, 429
`demasiados_intentos` (10 por minuto por persona, contado en Postgres), 502 `argos_no_disponible`,
403 `solo_personas`. La respuesta no se repite con la misma `Idempotency-Key` (409
`idempotencia_no_repetible`).

- **Quién lo tiene:** `integraciones.abrir_argos` es de supervisor, despacho, soporte, ventas y caja
  (no de `tecnico` ni de `lectura`).
- **Sesión abierta por autologin desde Argos** (origen `sso`): exige re-autenticación reciente, como
  los permisos sensibles (403 `reautenticacion_requerida`; `POST /api/v1/sesion/reautenticar`).
- **El enlace** solo se entrega si es `http(s)://<host>/sso/entrar#<ticket>` y el host es el del panel
  de Argos que Iris conoce: la URL pública configurada a mano, la del canje (`panel_url`) o, si el
  conector no tiene ninguna, la de su API (`base_url`). Nunca un host libre (502 `argos_rechazo`). Es
  el mismo origen que el panel lee en `argosisp.urlPublica` de `GET /api/v1/integraciones/enlaces`,
  que acepta `clientes.ver` **o** `integraciones.abrir_argos` (así quien puede abrir Argos puede
  validar el enlace aunque no vea clientes). Con solo `integraciones.abrir_argos` responde solo
  `argosisp`: el origen de Horus sigue siendo de `clientes.ver`.
- **Nota para Argos** (la pasa el líder): la pantalla de Argos que confirma el vínculo debe mostrar
  claro **qué usuario de Iris** se está vinculando (nombre y correo del ticket), para que nadie
  vincule su usuario de Argos con el de otra persona al abrir un enlace ajeno.

### 6.5 Promesa (contrato con Argos §7.4)

Simular y pedir exigen cliente verificado (422 `cliente_sin_confirmar`) y que `servicioId` sea del
cliente en la empresa (como al asociar: 422 `servicio_fuera_de_empresa`).
`{ servicioId, venceEl: "AAAA-MM-DD" }` (día prometido; Iris manda a Argos el final de ese día en
hora de Guatemala). Sincrónica: Iris llama a Argos fuera de su transacción
(`Idempotency-Key = iris:promesa:<id>`) y guarda el resultado: `activa`, `rechazada` (con `regla` y
`motivo`) o `pendiente_aprobacion`. Argos caído: 503 `argos_no_disponible` y no queda nada a medias
(repetir con la misma `Idempotency-Key`).

`<id>` sale de quien pide y su `Idempotency-Key` (la persona: usuario + clave; el asistente:
conversación + clave del turno). Argos (§3.1) guarda la clave solo con una respuesta 2xx, con la
huella del cuerpo crudo + `X-Iris-Actor`: tras un rechazo de Argos la misma clave con otra fecha se
evalúa de nuevo. Si Argos ya creó la promesa pero Iris no guardó nada (la respuesta se perdió) y se
repite la clave con otro pedido, Argos responde 422 `idempotency_key_reutilizada` → 409
`promesa_ya_enviada`: puede haber una promesa en Argos sin registro en Iris, así que se revisa en
Argos antes de volver a intentar. El mismo pedido repetido lleva la misma clave y Argos devuelve la
promesa que ya creó. Una vez guardada la promesa, la misma clave con otro pedido es el 422
`idempotencia_reutilizada` de Iris (no llega a Argos). Por HTTP, el middleware de idempotencia de
Iris guarda también las respuestas 4xx con su clave: el panel usa una clave nueva tras cualquier
respuesta (también tras 409 `idempotencia_en_curso`).

Rechazos de Argos (1.17.0) en simular y en pedir, traducidos a un motivo en llano. Cada código se
reconoce solo con el status que Argos documenta para él. El `detail` de Argos nunca llega al panel,
a la auditoría, a los eventos ni al modelo; en el log de Iris solo aparece en los casos genéricos que
siguen por `argos.Problema` (un 4xx sin código, un 409 desconocido, un código conocido con otro
status), como en el resto del conector:

| Argos | Iris | Texto (`detail`) |
| --- | --- | --- |
| 409 `promesa_abierta` | 409 `promesa_abierta` | El servicio ya tiene una promesa de pago activa o pendiente en Argos (por ejemplo, una reconexión temporal)… |
| 409 `idempotencia_en_curso` | 409 `idempotencia_en_curso` (`Retry-After` de Argos acotado a 1–60 s) | Argos sigue procesando este mismo pedido: vuelve a intentarlo en unos segundos |
| 422 `idempotency_key_reutilizada` | 409 `promesa_ya_enviada` | Argos ya recibió este pedido con otros datos. Revisa en Argos si la promesa quedó creada antes de volver a intentarlo |
| 422 `servicio_retirado` | 422 `servicio_retirado` | El servicio está retirado en Argos: no admite promesas de pago |
| 422 `sin_plantilla` | 422 `sin_plantilla_facturacion` | Este servicio no tiene plantilla de facturación en Argos; asígnale una en Argos para poder ofrecer promesas |
| 422 `servicio_pendiente_instalacion` | 422 `servicio_sin_instalar` | El servicio aún está pendiente de instalación en Argos… |
| 422 `validacion` con campo `vence_en`, o sin campo con `rule` `futuro`/`fecha` | 422 `promesa_fecha_invalida`, con `errors[]` en `venceEl` | La fecha de la promesa ya pasó… / Argos no reconoce la fecha… |
| otro 422 con código | 422 `promesa_no_permitida` | Argos no acepta la promesa para este servicio (código de Argos: …); al asistente, un texto fijo sin el código |
| 400 `cabecera_iris_requerida`, 400 `idempotency_key_requerida`, 422 `empresa_no_coincide`, otro 400, o `validacion` de otro campo o sin campo ni regla | 502 `argos_promesa_integracion` | Argos no aceptó el pedido de Iris (HTTP …, código …). No es un problema del cliente… |

Lo demás (un código conocido con otro status, un 409 desconocido, Argos caído, 401/403, 404) sigue
como cualquier llamada a Argos (502 `argos_rechazo`, 503 `argos_no_disponible`, 502
`argos_sin_permiso`, 404). Las reglas de la política (cupo, plazo, sin deuda…) no son errores:
simular responde 200 y pedir 201 con `estado: rechazada`. El asistente recibe los de negocio como
motivo (acción `rechazada`); `argos_promesa_integracion` y `promesa_ya_enviada` son una falla de la
herramienta (pasa a una persona), sin reintentarlos.

## 7. Bandeja

### 7.1 Lista

`GET /conversaciones` (`conversaciones.ver`):

| Parámetro | Valores |
| --- | --- |
| `vista` | `mias` (asignadas a mí), `sin_asignar`, `todas` (por defecto; todas las que veo) |
| `canalId`, `colaId`, `etiquetaId` | filtros (uno de cada) |
| `estado` | `abierta`, `esperando_cliente`, `resuelta`, `activas` (las dos primeras; por defecto) |
| `sla` | `por_vencer`, `vencido` |
| `q` | nombre (cliente de la instantánea, contacto de Iris, perfil de WhatsApp), dígitos del número, o referencia de un vínculo (`TK-004812`) |
| `cursor`, `limit` | paginación (más reciente primero por `ultimaActividad`) |

### 7.2 Contadores

`GET /conversaciones/contadores` → `{ mias, sinAsignar, todas, noLeidosMias, porVencer,
vencidas, porCanal[{ id, total }], porCola[{ id, total }], porEtiqueta[{ id, total }],
porEstado{ abierta, esperando_cliente } }`, sobre las activas que ve el usuario. `noLeidosMias` es
el número de mensajes del cliente sin leer en las asignadas a él.

### 7.2.1 Catálogos para la bandeja (`conversaciones.ver`)

- `GET /conversaciones/canales` → `{ data: [{ id, nombre, numero, usos[], avisosEmpresa, colaId,
  activo }] }`: los números de la empresa sin credenciales ni ids de Meta (para el filtro «Número»
  y el color de cada uno). `contadores.porCanal[]` trae solo `{ id, total }`: se cruza con esta
  lista.
- `GET /conversaciones/agentes?colaId=` → `{ data: [{ id, nombre, supervisa, colas[{ id, nombre }]
  }] }`: usuarios persona activos de la empresa con `conversaciones.ver` (con `colaId`, los miembros
  de esa cola más los que supervisan). Sirve para asignar, mencionar y «pedir ayuda al supervisor».
  **Quién supervisa** es quien tiene `conversaciones.supervisar` (rol supervisor o admin): ve y
  supervisa todas las colas de la empresa. Desde la fase 1.1 una cola tiene además sus
  **supervisores** (§14.1): con `colaId`, la lista trae miembros, supervisores de la cola y
  supervisores globales. Cada agente trae `colasSupervisadas[]` y `disponibilidad` (§14.5).
- `GET /conversaciones/{id}/plantillas` (`conversaciones.responder`) → `{ data: PlantillaDisponible[] }`
  (dic. 2026, `plantillas-whatsapp.md` §2.1): **todas** las plantillas de la cuenta de WhatsApp
  (WABA) del número que están en Meta, con o sin código del catálogo de Iris y con o sin el uso
  `conversaciones`. Cada una: `clave`, `plantillaId` (null = mapa propio de un número sin cuenta: se
  envía por `codigo`), `nombre` (Meta), `etiqueta` (para personas), `idioma`, `categoria`,
  `variables[{ nombre, etiqueta, ejemplo, formato, maximo, automatica, valor, obligatoria }]`,
  `encabezado`, `vistaPrevia` (el cuerpo real de Meta con `{{nombre}}`; los datos que pone Iris ya
  puestos), `pie`, `botones[{ tipo, texto }]`, `disponible`, `motivo`/`motivoTexto` (`en_revision`,
  `pausada`, `rechazada`, `deshabilitada`, `marketing_no_permitido`, `verificacion`,
  `encabezado_con_archivo`, `sin_sincronizar`, `cliente_sin_confirmar`, `dato_faltante`),
  `sugerida` (uso `conversaciones`) y `requiereCliente`. Orden: sugeridas, otras disponibles, no
  disponibles. Fuera de la ventana de 24 h es lo único que se puede mandar.
- Enviar una: `POST /conversaciones/{id}/mensajes` con `plantilla: { plantillaId, variables }`
  (o `{ codigo, variables }` con `plantillaId` null). `variables` lleva solo las que no son
  `automatica`. Cada rechazo dice su causa en `detail` y en `errors[]` (`field` =
  `plantilla.variables.<nombre>`): 422 `validacion` (dato vacío, con saltos de línea, tabulaciones o
  más de 4 espacios seguidos, o largo), 422 `plantilla_no_disponible` (el motivo de la lista),
  `cliente_sin_confirmar`, `marketing_no_permitido`, `plantilla_no_aprobada` (no es de la cuenta).
  Lo que Iris no llega a mandar después (`plantilla_no_disponible`, `dato_faltante`) y lo que Meta
  rechaza llega en `MensajeConversacion.causaFalla { texto, accion, numero }`: el código de Meta
  traducido con un mapa (nunca su texto); el número sigue solo en `codigoFalla`, para quien
  administra los números.
- `GET /colas`, `GET /etiquetas` (§2) y `GET /respuestas-rapidas` (`conversaciones.responder`).

**Adjuntos del agente:** `POST /api/v1/adjuntos` acepta `entidad: "conversacion"`, `entidadId` = id
de la conversación, para quien tiene `adjuntos.subir` y `conversaciones.responder` y **ve** la
conversación (si no, 404). Ver o descargar exige `adjuntos.ver` y `conversaciones.ver`. Los roles
soporte, ventas, despacho y supervisor tienen `adjuntos.subir`. Los medios que manda el cliente
también quedan con esa entidad (los registra el sistema).

### 7.3 Acciones de la bandeja

Todas exigen ver la conversación (si no, 404) y llevan `version` (409 `conflicto_version`). Dos
agentes que toman la misma a la vez: gana uno; el otro recibe 409 `ya_asignada` (el `detail` dice
quién la tiene; el panel recarga la conversación).

| Método y ruta | Permiso | Cuerpo | Notas |
| --- | --- | --- | --- |
| `POST /conversaciones/{id}/tomar` | `tomar` | `{ version }` | Solo si está sin asignar (409 `ya_asignada`) y eres miembro de su cola, supervisas o no tiene cola (si no, 422 `usuario_no_disponible`, igual que asignar). Tomar la propia: 200 sin cambios |
| `POST /conversaciones/{id}/asignar` | `asignar` | `{ version, usuarioId \| null }` | El agente debe tener `conversaciones.ver`, ser de la empresa y miembro de la cola (o supervisar); si no, 422 `usuario_no_disponible`. Le llega `asignada` por el flujo |
| `POST /conversaciones/{id}/transferir` | `transferir` | `{ version, colaId, resumen, conservarAsignacion? }` | `resumen` obligatorio (1–1000), queda como nota interna. Por defecto queda sin asignar |
| `POST /conversaciones/{id}/etiquetar` | `etiquetar` | `{ version, etiquetaIds[] }` | Fija el conjunto (máx. 10; solo etiquetas activas de la empresa) |
| `POST /conversaciones/{id}/resolver` | `resolver` | `{ version, nota? }` | |
| `POST /conversaciones/{id}/reabrir` | `resolver` | `{ version }` | Solo desde `resuelta` |
| `POST /conversaciones/{id}/leer` | `ver` | `{ hastaMensajeId }` | Avanza tu lectura (nunca retrocede) |

## 8. Enviar y anotar

`POST /conversaciones/{id}/mensajes` (`conversaciones.responder`):

```json
{ "id": "<uuid v7 del cliente>",
  "texto": "Te enviamos un técnico hoy entre 13:30 y 15:00.",   // o
  "plantilla": { "codigo": "tecnico_en_camino", "variables": { … } },  // o
  "adjuntoId": "<uuid>", "texto": "pie de foto opcional",
  "respuestaRapidaId": 4 }
```

- Idempotente por `id` (mismo id y contenido → 200 con el mensaje actual, mismo cuerpo que el 201; otro contenido → 409
  `mensaje_id_reutilizado`). 201 al crearlo. La respuesta no se guarda en el middleware (trae
  texto); la `Idempotency-Key` la aplica el caso.
- **Ventana de 24 h:** texto y adjuntos solo si el cliente escribió en las últimas 24 h; fuera de
  ella, 422 `fuera_de_ventana` y solo se puede mandar una **plantilla aprobada en ese número**
  (`mensajeria.canales.plantillas`; si no, 422 `plantilla_no_aprobada`).
- **Baja por número:** una plantilla nunca sale a un número con baja vigente en
  `consentimientos_numero` (BAJA por chat o registrada a mano), haya o no cliente asociado, dentro
  o fuera de la ventana: 422 `baja`.
- **Permiso de contacto:** una plantilla fuera de ventana exige (a) cliente de Argos asociado y
  **verificado** (§3.1; si no, 422 `cliente_sin_confirmar`) con permiso vigente `acepta` en
  WhatsApp (§6.4 del contrato con Argos), o (b) contacto de Iris con permiso `acepta` registrado
  por número (§5.2). Si no, 422 `sin_permiso` o `baja`. Dentro de la ventana el cliente inició la
  conversación y no hace falta (salvo baja del número).
- Un mensaje con `baja` vigente nunca sale como plantilla. Un número pausado por calidad (§6.5)
  retiene el envío hasta que se libera; al salir se revisa otra vez el permiso y, si ya no lo
  hay, queda `fallido` con motivo `baja`, `sin_permiso` o `cliente_sin_confirmar`.
- **Responder asigna** (decisión del líder, pendiente del PM): si nadie tiene la conversación y
  quien responde puede atenderla (miembro de la cola, supervisa o sin cola), queda asignada a él
  (evento `conversacion.asignada` con `origen: responder`).
- Sale por un job (`en_cola` → `enviado` → `entregado` → `leido` | `fallido`). Fallas temporales se
  reintentan (8 veces) y al final `agotado`.
- Adjuntos: imagen, documento, audio o video del módulo de adjuntos, entidad `conversacion`, ya
  `completo` (si no, 422 `adjunto_no_listo`); hasta 16 MB (documento 100 MB según Meta).
- Texto plano ≤ 4096 (límite de WhatsApp). Pasar a `esperando_cliente` y detener el SLA ocurre al
  crearlo.

`POST /conversaciones/{id}/notas` (`conversaciones.responder`) `{ id, texto, menciones[] }`: nota
interna (nunca sale a WhatsApp). Cada mencionado (usuario activo de la empresa con
`conversaciones.ver`; si no, 422 `usuario_no_disponible`) pasa a ser **participante** (ve la
conversación aunque no sea de su cola), recibe el evento `mencion` por el flujo y el evento
`conversacion.mencion` sale por el outbox. «Pedir ayuda al supervisor» es una nota que lo menciona:
la conversación sigue con quien la tiene.

`GET /conversaciones/{id}/mensajes?direccion=anteriores|siguientes&cursor=&limit=` igual que el
chat (`seq` ascendente).

## 9. Tiempo real

Mismo patrón que el chat interno (`contratos/chat.md` §4): feed `mensajeria.conv_eventos`,
`NOTIFY iris_conversaciones '<empresa>'`, `GET /conversaciones/cambios?cursor=` (sondeo) y
`GET /conversaciones/eventos` (SSE con `Last-Event-ID`, latido 25 s, cierre a 30 min, 5 flujos por
usuario, revalidación de la sesión o del token en cada latido y antes de entregar cada página o de
avanzar el cursor, con la relectura sin mover el cursor si el alcance cambió en medio y el cierre
tras 3 relecturas seguidas, como el chat: una credencial perdida sin eventos que muevan el cursor
se corta en el siguiente latido, ≤ 25 s; 410 `cursor_vencido` tras 7 días).
Tipos: `mensaje_nuevo` (con el mensaje), `mensaje_actualizado` (estado de entrega o adjunto listo),
`conversacion_actualizada` (con la conversación como la ve el usuario), `mencion` (solo al
mencionado). Cada usuario recibe solo lo de las conversaciones que ve.

## 10. Horarios, feriados y fuera de horario (PR B)

### 10.1 Horario (entidad genérica)

`mensajeria.horarios` es reutilizable: se asigna a un **número**, a una **cola** y, en la fase 2, a
un **asistente**. No está pegado a ningún canal.

```json
{ "id": 1, "nombre": "Soporte · extendido", "zona": "America/Guatemala", "version": 3,
  "franjas": [ { "dias": [1,2,3,4,5], "inicio": "06:00", "fin": "22:00", "perfil": null },
               { "dias": [6], "inicio": "08:00", "fin": "12:00", "perfil": null } ],
  "feriados": [ { "fecha": "2026-12-25", "nombre": "Navidad", "franjas": [] } ] }
```

- `dias` 1 = lunes … 7 = domingo. `inicio` < `fin` en la misma fecha local (una franja que cruza la
  medianoche se escribe como dos). En la base todo se calcula en UTC; la zona solo convierte.
- Un feriado sin `franjas` cierra todo el día; con `franjas`, reemplaza las del día.
- `perfil` (texto, opcional) es el **punto de extensión de la fase 2**: el conjunto de permisos que
  tendrá un asistente en esa franja (p. ej. `solo_sugerir` de día; `responder_ticket_agenda` de
  noche, sin promesas ni reconexiones). En la fase 1 se guarda y se devuelve, pero nada lo usa.
- `GET /horarios`, `GET /horarios/{id}`, `POST /horarios`, `POST /horarios/{id}/actualizar`
  (`canales.configurar`; los de ver, `conversaciones.ver`). `GET /horarios/{id}/estado?en=` →
  `{ abierto, franja, proximoCambio }`.
- Se asigna con `horarioId` en `POST /canales/{id}/configurar` y en la cola
  (`POST /colas/{id}/actualizar`). Vale el de la cola si lo tiene; si no, el del número; sin
  ninguno, siempre abierto.

### 10.2 Fuera de horario

`fueraDeHorario` del número:

```json
{ "responder": true, "mensaje": "Gracias por escribir. Atendemos de 6:00 a 22:00; te respondemos al abrir.",
  "guardia": { "activa": true, "usuarioId": 9, "etiquetaIds": [5], "fallaMasiva": true },
  "asistente": { "activo": false } }
```

- **Respuesta automática:** al llegar un mensaje del cliente fuera de horario, Iris contesta
  `mensaje` **una sola vez por ventana cerrada** (hasta que vuelva a abrir el horario): nunca dos
  veces en la misma noche aunque el cliente escriba diez veces. Va como texto libre (el cliente
  acaba de escribir: está dentro de la ventana de 24 h). No sale si el cliente tiene `baja`
  vigente. Queda como mensaje saliente con `autor: null` y evento `fuera_de_horario`.
- **Guardia:** si `guardia.activa` y la conversación tiene una de `etiquetaIds`, o hay una **falla
  masiva** en la zona del servicio del cliente (un `horus.router_estado_cambiado` `caido` abierto en
  el router del servicio, de la instantánea), Iris avisa al usuario de guardia: lo agrega como
  participante, le llega el evento `guardia` por el flujo y sale `conversacion.guardia_avisada` por
  el outbox (para un futuro push). Una vez por conversación y ventana cerrada.
- `asistente.activo` está **reservado**: en la fase 1 solo admite `false` (422
  `disponible_en_fase_2`).
- `guardia` y `asistente` son opcionales en el cuerpo. `POST /canales/{id}/configurar` sin
  `fueraDeHorario` lo deja como estaba; `horarioId` ausente quita el horario del número. Se lee en
  `GET /conversaciones/canales` (`horarioId`, `fueraDeHorario`) y en `GET /canales`.
- La respuesta automática queda como mensaje saliente sin `autor` y no cambia el estado de la
  conversación (sigue `abierta` esperando a una persona) ni el SLA.

### 10.3 SLA y horario

El SLA de la cola empieza a contar al abrir el horario de la cola (o del número) si el mensaje llegó
cerrado: un mensaje de las 22:30 con SLA de 60 min y apertura a las 06:00 vence a las 07:00. Una vez
que empezó, no se pausa si el horario cierra antes de vencer (fase 1).

### 10.4 Puntos de extensión para la fase 2 (asistentes)

- `horarios.franjas[].perfil` → conjunto de permisos del asistente en esa franja.
- `fueraDeHorario.asistente` → que atienda un asistente fuera de horario.
- Manuales con `visibilidad` y la búsqueda por texto (§11) son la base de conocimiento del asistente.
- Los mensajes ya distinguen `autor` (persona) de `autor: null` (sistema); el asistente será un
  autor más (`asistente_ia`), como `X-Iris-Actor` del contrato con Argos.

## 11. Biblioteca de manuales (PR B)

`mensajeria.manuales` por empresa: `titulo`, `cuerpo` (Markdown seguro: se guarda tal cual y el
panel lo muestra sin HTML crudo), `resumen`, `etiquetas[]` (texto libre, en minúsculas), `equipo`
(modelo opcional, p. ej. `ZTE F670L`), `visibilidad` (`interna` | `cliente`), `activo`, `version`.

| Método y ruta | Permiso | Qué hace |
| --- | --- | --- |
| `GET /manuales?q=&etiqueta=&visibilidad=` | `manuales.ver` | Búsqueda de texto completo en español (Postgres `websearch_to_tsquery('spanish', q)`) por título, resumen, cuerpo, etiquetas y equipo, ordenada por relevancia |
| `GET /manuales/{id}` | `manuales.ver` | El artículo |
| `POST /manuales`, `/manuales/{id}/actualizar`, `/activar`, `/desactivar` | `manuales.editar` | |
| `GET /conversaciones/{id}/manuales-sugeridos` | `manuales.ver` | Sugerencias por reglas, cada una con su `motivo`: `etiqueta` (comparte una etiqueta con la conversación, por nombre), `equipo` (el equipo del servicio coincide), `ticket_abierto` (comparte una palabra con el asunto de un ticket abierto del cliente). Hasta 5 |
| `POST /conversaciones/{id}/enviar-manual` | `conversaciones.responder` | `{ id, manualId, modo: "enlace" \| "texto" }`. Solo artículos `cliente` (si no, 422 `manual_interno`). `enlace`: URL pública firmada (`/api/v1/mensajeria/publico/manuales/{token}`, vence a los 30 días) en un mensaje; `texto`: el cuerpo en texto plano. Respeta la ventana de 24 h. Idempotente por `id`: 201 al crearlo, 200 con el mismo cuerpo si se repite |

| `GET /conversaciones/{id}/manual-enlaces` | `conversaciones.ver` | `{ data: [{ id, manualId, titulo, enviadoPor?, venceEn, revocadoEn, creadoEn }] }`: enlaces enviados en la conversación (nunca el token) |
| `POST /manual-enlaces/{id}/revocar` | `manuales.revocar_enlace` (supervisor) | Revoca ese enlace (desde ya responde 410). Solo de conversaciones que ves (si no, 404). Revocar uno ya revocado: 200 sin cambios. Evento `manual.enlace_revocado` |

`GET /api/v1/mensajeria/publico/manuales/{token}` (público): el artículo para el cliente en HTML
mínimo y seguro, o 410 si el enlace venció, se revocó o el artículo se desactivó.

**Operación:** el token va en la ruta. Excluye `/api/v1/mensajeria/publico/manuales/*` de los
access logs del proxy (o enmascara el último segmento) y de cualquier herramienta que guarde URLs
(APM, analítica). La API no registra rutas; Iris guarda solo el SHA-256 del token.

## 12. Eventos (outbox)

Detalle en `contratos/eventos.md` («Conversaciones con clientes»). Ninguno lleva el texto de un
mensaje.

`conversacion.creada`, `conversacion.mensaje_recibido`, `conversacion.mensaje_enviado`,
`conversacion.mensaje_fallido`, `conversacion.nota_agregada`, `conversacion.mencion`,
`conversacion.asignada`, `conversacion.transferida`, `conversacion.etiquetada`,
`conversacion.resuelta`, `conversacion.reabierta`, `conversacion.cliente_asociado`,
`conversacion.vinculo_creado`, `conversacion.sla_vencido`, `conversacion.cliente_confirmado`,
`contacto_iris.creado`, `contacto_iris.unido`, `contacto_iris.consentimiento`, `cola.creada` / `cola.actualizada`, `etiqueta.creada` / `.actualizada`,
`respuesta_rapida.creada` / `.actualizada`, `boleta.registrada`, `boleta.registrada_en_argos`,
`boleta.fallida`, `boleta.aprobada`, `boleta.rechazada`, `boleta.corregida`, `boleta.confirmacion_agotada`
(§6.4.1), `promesa.solicitada`; PR B: `horario.creado` / `.actualizado`, `conversacion.fuera_de_horario`,
`conversacion.guardia_avisada`, `manual.creado` / `.actualizado` / `.enviado` / `.enlace_revocado`.
Números (§1.1): `canal_mensajeria.probado`.

Consume `argos.comprobante_resuelto` (webhooks `comprobante.aprobado` / `.rechazado` de Argos): es el
aviso para releer el comprobante en Argos, mover la boleta en la conversación y avisar al cliente con
`boleta_confirmada` / `boleta_rechazada` / `boleta_falta_dato` (§6.4.1).

**Pendiente (fase 1.1, decisión abierta):** consumir los webhooks de Argos `promesa.*` para mover la
promesa en la conversación y explicarle al cliente; reconexión temporal (§7.3); verificación de
identidad (§7.5); autologin a una conversación (pedido B2).

**Pendiente en el panel (contrato con Argos 0.7.0 §7.7, pedido B3):** los botones «Aprobar y
registrar pago» / «Rechazar» en la boleta y «Vincular mi usuario de Argos»; la API está en §6.4.1.

## 13. Errores propios

| Código | Status | Cuándo |
| --- | --- | --- |
| `fuera_de_ventana` | 422 | Texto o adjunto con la ventana de 24 h cerrada |
| `plantilla_no_aprobada` | 422 | La plantilla no está aprobada en ese número |
| `sin_permiso` / `baja` | 422 | Plantilla fuera de ventana sin permiso de contacto vigente |
| `ya_asignada` | 409 | Tomar una conversación que otro ya tiene |
| `conflicto_version` | 409 | `version` vieja |
| `mensaje_id_reutilizado` | 409 | Mismo id de mensaje con otro contenido |
| `usuario_no_disponible` | 422 | Asignar o mencionar a quien no puede ver conversaciones |
| `cola_inactiva` | 422 | Transferir a una cola desactivada |
| `adjunto_no_listo` | 422 | El adjunto no está completo o no es de la conversación |
| `sin_cliente` | 422 | Boleta o promesa sin cliente asociado |
| `solo_personas` | 403 | Aprobar o rechazar una boleta (o abrir Argos) con un token, una integración o el asistente de IA |
| `boleta_no_registrada` / `boleta_ya_decidida` | 422 / 409 | La boleta no está `registrada` en Argos, o ya se aprobó o rechazó (§6.4.1) |
| `argos_sin_vinculo` | 409 | Quien decide no tiene su usuario de Argos vinculado: «Vincular» y reintentar |
| `argos_usuario_inactivo` / `argos_sin_permiso` / `argos_sin_empresa` | 403 | Lo que Argos dice del usuario de Argos vinculado (§6.4.1) |
| `comprobante_revisado` / `otra_persona_decidio` | 409 | Ya lo resolvió caja u otra persona: la boleta local quedó sincronizada |
| `comprobante_no_es_de_iris` / `comprobante_no_existe` / `iris_apagado` / `idempotencia_en_curso` | 409 | Argos no aplica la decisión (§6.4.1) |
| `argos_sin_aprobacion` / `decision_no_permitida` | 422 | Argos informa contrato < 0.7.0, o no aceptó las facturas, el motivo o la causa |
| `monto_cambio` | 409 | Aprobar con `montoEsperado` y el monto de la boleta o del comprobante en Argos ya es otro (`montoActual` en el problema) |
| `argos_no_disponible` | 502 | Aprobar, rechazar o abrir Argos: Argos no respondió («Reintentar»). En las lecturas y promesas sigue siendo 503 |
| `baja_del_cliente` | 422 | `acepta` sin `motivo` sobre una baja que pidió el propio cliente |
| `cliente_cambiado` | 409 | La conversación cambió de cliente o perdió la verificación mientras Argos creaba la promesa (revisar en Argos) |
| `cliente_sin_confirmar` | 422 | Asociación manual sin coincidencia de número, sin confirmar por un supervisor: plantilla fuera de ventana, boleta o promesa |
| `numero_avisos_requiere_uso` | 422 | `avisosEmpresa` sin `avisos` en `usos` |
| `manual_interno` | 422 | Enviar al cliente un manual interno (PR B) |
| `disponible_en_fase_2` | 422 | Activar el asistente (PR B) |
| `cursor_vencido` | 410 | Feed purgado |
| `no_disponible_aun` | 422 | Fase 1.1: `bot.atiende = agente_autonomo` o un asistente de IA como supervisor de cola (fase 3) |
| `conversacion_de_otro` | 409 | Fase 1.1: iniciar con un número cuya conversación activa tiene otro agente (el `detail` dice quién) |
| `conversacion_de_otra_cola` | 409 | Fase 1.1: iniciar con un número cuya conversación no ves o es de una cola que no atiendes |
| `sin_contacto` | 422 | Fase 1.1: el cliente no tiene teléfono en la instantánea de Argos (ni `movil` ni `telefono`) |
| `numero_no_permitido` | 422 | Fase 1.1: iniciar desde un número que no es de tus colas (o inactivo) |
| `no_es_tuya` | 403 | Fase 1.1: pasar una conversación que no tienes asignada sin ser supervisor (global o de su cola) |
| `mismo_agente` | 422 | Fase 1.1: pasar la conversación a quien ya la tiene |
| `asociacion_requiere_permiso` | 403 | Fase 1.1: iniciar sobre una conversación asociada a otro contacto sin `conversaciones.asociar` |

## 14. Fase 1.1 (aprobada por el PM)

Supervisores por cola, visibilidad de las conversaciones sin cola, iniciar una conversación,
«Pasar a…», disponibilidad de los agentes, «¿Alguien la atiende?» y el bot «Cuando no hay
agentes». Todo con la misma base, auth (persona con sesión del panel; tokens e integraciones
reciben 404), empresa activa, errores RFC 9457, `Idempotency-Key` y `version` que el resto del
contrato. Los objetos opcionales nuevos van **ausentes** (no `null`) y las listas nuevas son `[]`.

### 14.1 Supervisores por cola

Una cola tiene **miembros** (reciben y atienden sus conversaciones) y **supervisores** (una o
varias personas). Un supervisor de cola **ve, asigna y pasa todo lo de esa cola** sin ser miembro y
sin el permiso global `conversaciones.supervisar`; puede tomarlas y recibirlas como un miembro. No
ve otras colas ni confirma clientes (eso sigue siendo `conversaciones.supervisar`).

- `ColaConversaciones` suma: `supervisores[]` (`UsuarioRef`), `disponibles[]` (ids de los miembros y
  supervisores de la cola que están `disponible` ahora, §14.5), `botSinConfirmacionMin` y
  `botSinDisponiblesMin` (enteros o `null` = vale el del número, §14.6).
- `POST /colas/{id}/supervisores` (`canales.configurar`) `{ version, usuarioIds[], asistenteIa? }`:
  fija la lista (máx. 20; personas activas de la empresa con `conversaciones.ver`; si no, 422
  `usuario_no_disponible`). `asistenteIa: true` responde 422 `no_disponible_aun` (fase 3: el modelo
  ya guarda el tipo de supervisor, `persona` o `asistente`). Evento `cola.actualizada` con
  `campos: ["supervisores"]`.
- `POST /colas` y `POST /colas/{id}/actualizar` aceptan `botSinConfirmacionMin` y
  `botSinDisponiblesMin` (1–1440; al actualizar, ausente = `null`, igual que `horarioId`).
- `GET /conversaciones/agentes?colaId=`: miembros, supervisores de la cola y supervisores globales.
  Cada `AgenteConversaciones` suma:
  - `colasSupervisadas[]` (`ColaRef`);
  - `abiertas` (entero): sus conversaciones activas (no resueltas) asignadas en la empresa activa;
  - `disponibilidad`: `{ estado: "disponible" | "no_disponible", origen: "manual" | "cierre_sesion" |
    "inactividad" | "horario", desde: fecha-hora | null }` (§14.5). Siempre presente: sin fila,
    `{ estado: "no_disponible", origen: "manual", desde: null }`.
- `POST /conversaciones/{id}/asignar` lo puede usar quien tiene `conversaciones.asignar` **o** es
  supervisor de la cola de la conversación (si no, 403). El asignado puede ser miembro o supervisor
  de la cola (o supervisor global).
- Detalle de la conversación: `supervisores[]` (de su cola) y `equipo[]`
  `{ id, nombre, rol: miembro | supervisor, disponible }` (miembros y supervisores de su cola; sin
  cola, `[]`).

### 14.2 Conversaciones sin cola

Una conversación **sin cola** la ve todo soporte (`conversaciones.ver`) **solo mientras nadie la
tiene**. En cuanto queda asignada, solo la ven quien la tiene, los supervisores globales y los
mencionados (participantes). Antes la seguían viendo todos.

Regla completa (`conv_visible`; también en la lista, los contadores, `/cambios` y el SSE):
supervisor global · asignada a mí · de una cola de la que soy miembro · de una cola que superviso ·
sin cola y sin asignar · participante (mencionado o de guardia).

### 14.3 Iniciar una conversación (saliente)

`POST /conversaciones/iniciar` (`conversaciones.iniciar`, **sensible**: escribe a clientes por
iniciativa propia):

```json
{ "id": "<uuid v7 del cliente>",            // id del mensaje: el servidor es idempotente por él
  "canalId": 3,                              // número de salida (de una de tus colas)
  "clienteId": 4101, "servicioId": 41010,    // cliente de Argos (servicioId opcional), o
  "contactoIrisId": 12,                      // contacto de Iris (uno de los dos)
  "plantilla": { "codigo": "tecnico_en_camino", "variables": { … } } }
```

→ `201 { conversacion: ConversacionClienteDetalle, mensaje: MensajeConversacion, nueva: bool }`;
el mismo `id` con el mismo contenido → `200` con el mismo cuerpo e `Idempotent-Replayed: true`;
mismo `id` con otro contenido → 409 `mensaje_id_reutilizado`. Igual que los mensajes: el panel
**repite el mismo id** si recibe un 5xx o se corta la red, y **usa un id nuevo** después de un 4xx.
La respuesta no se guarda en el middleware (la clave la aplica el caso).

- **Número de salida:** activo, de la empresa y cuya cola es una de la que eres miembro o
  supervisor; un supervisor global puede usar cualquier número activo de la empresa. Si no, 422
  `numero_no_permitido`. `GET /conversaciones/canales` trae `iniciar: bool` por número (si tú
  puedes iniciar desde él).
- **Plantillas del número:** `GET /conversaciones/canales/{id}/plantillas` (`conversaciones.iniciar`,
  solo personas; lectura sin auditar) → `{ data: PlantillaDisponible[], nextCursor: null }`: las
  plantillas de la cuenta del número, con la misma forma que `GET /conversaciones/{id}/plantillas`
  (§7.2.1; los datos del cliente salen `automatica` con `valor` null: Iris los pone al iniciar con
  el cliente elegido, y una con `requiereCliente` no sirve para un contacto de Iris);
  `data` es `[]` si no hay. El número debe ser uno desde el que puedes iniciar (la misma regla de
  arriba: de una de tus colas; un supervisor global, cualquiera activo de la empresa); si no, 404.
  `categoria` es la de Meta: `servicio` (utility) | `marketing` | `autenticacion`; todas las del
  catálogo de Iris son `servicio`. Desde 1.1, `GET /conversaciones/{id}/plantillas` también la trae.
- **Destinatario:** el número lo pone Iris, nunca el panel. Cliente de Argos: `movil` (si no,
  `telefono`) de la instantánea de lectura (refrescada si tiene más de 24 h), del cliente en la
  empresa (si no, 422 `cliente_fuera_de_empresa`; sin teléfono, 422 `sin_contacto`); el servicio,
  si viene, debe ser suyo (`servicio_fuera_de_empresa`). Contacto de Iris: su `telefono`. El cliente
  queda **verificado** (el número es un teléfono suyo en Argos).
- **Permiso de contacto:** las mismas reglas que una plantilla fuera de la ventana (§8): nunca a un
  número con baja vigente (`baja`); cliente con permiso `acepta` vigente en WhatsApp (si no,
  `sin_permiso` / `baja`) o contacto de Iris con `acepta` por número. La plantilla debe estar
  aprobada en ese número (`plantilla_no_aprobada`) y sus variables son las del catálogo.
- **Conversación:** se crea en la cola del número, **asignada a quien envía**, en
  `esperando_cliente`, con el evento de sistema `iniciada` (`actorNombre`, `plantilla`). Si ya hay
  una conversación de ese número en ese canal (hay una sola por número, canal y empresa) se
  **reutiliza** y la plantilla va ahí, solo si la **ves** y es **sin cola o de una cola que
  atiendes** (miembro o supervisor de la cola; un supervisor global, cualquiera). Si no (p. ej. el
  menú del bot la pasó a Ventas, o está resuelta en otra cola): 409 `conversacion_de_otra_cola`
  (sin decir quién la tiene; un supervisor la asigna). Si se puede: resuelta → se reabre en la cola
  del número; sin asignar o tuya → queda tuya; de otro agente y activa → 409
  `conversacion_de_otro` (el `detail` dice quién; el panel ofrece abrirla o pedir «Pasar»). Con la
  ventana de 24 h abierta en la existente solo se revisa la baja.
- **Asociación de una conversación que ya existe:** se llena con el destinatario solo si estaba
  vacía (sin cliente ni contacto de Iris); si es el mismo, queda igual (y verificado). Si estaba
  asociada a otro, cambiarla exige además `conversaciones.asociar` (si no, 403 `asociacion_requiere_permiso`). El prospecto se
  conserva.
- **Orden de las revisiones:** permiso, re-autenticación (sesión de autologin), número de salida y
  reenvío del id van **antes** de consultar a Argos el contacto del cliente. Si Argos no lo puede
  dar, 422 `cliente_fuera_de_empresa` (sin el detalle de Argos).
- **Buscar a quién escribir** (pantalla «Nueva conversación»; `conversaciones.iniciar`, solo
  personas con sesión, lecturas sin auditar):
  - `GET /conversaciones/destinatarios?q=&canalId=&limit=` (`q` 2–80 letras; `limit` 1–20, 10 por
    defecto; sin cursor) → `{ data: Destinatario[], nextCursor: null }`: busca **a la vez** clientes
    de Argos de la empresa activa en la instantánea de lectura (nombre, código o dígitos del
    teléfono) y contactos de Iris de la empresa (nombre o dígitos), clientes primero. `data` es `[]`
    si no hay nada (nunca `null`). Sin N+1: una llamada trae `puede` y `motivo` de cada resultado.
  - `GET /conversaciones/destinatario?canalId=&clienteId=|contactoIrisId=` → un `Destinatario`
    (la misma forma y las mismas reglas; 404 si el cliente o el contacto no existe).
  - `Destinatario`:
    ```json
    { "tipo": "cliente",            // cliente | contacto_iris
      "id": 4101,                   // id del cliente en Argos o del contacto de Iris
      "nombre": "Carlos Ruiz",
      "codigo": "C-4101",           // código del cliente en Argos; null en un contacto de Iris
      "detalle": null,              // contacto de Iris: su tipo (proveedor, personal, prospecto, otro); cliente: null
      "numero": "+50255120041",     // el número al que saldría (E.164); null si no tiene
      "puede": true,
      "motivo": null,               // null | sin_contacto | sin_permiso | baja | cliente_fuera_de_empresa | numero_no_permitido | conversacion_de_otra_cola | conversacion_de_otro
      "conversacionId": null }      // con canalId: la conversación que ya existe de ese número en ese canal
    ```
    El número va completo (como en la conversación): quien tiene `conversaciones.iniciar` lo ve al
    escribirle. `motivo` usa los mismos códigos que los 422/409 de `POST /conversaciones/iniciar`
    (el panel muestra «Sin número de WhatsApp en Argos» con `sin_contacto`, «No acepta mensajes»
    con `sin_permiso` o `baja`). `cliente_sin_confirmar` no aplica: el número sale de Argos. Sin
    `canalId` solo se evalúan el número y el permiso de contacto (`numero_no_permitido`,
    `conversacion_de_otra_cola` y `conversacion_de_otro` necesitan el número de salida). Con
    `canalId` se revisa primero el número de salida; `conversacionId` solo viene si ves esa
    conversación (con `conversacion_de_otra_cola`, `null`). Un `canalId` que no existe o es de otra
    empresa da el mismo 422 (`canalId`). `puede` = `motivo` es `null`.
- Outbox: `conversacion.creada` (si es nueva, con `origen: agente`), `conversacion.iniciada`,
  `conversacion.asignada` (`origen: iniciar`, si cambió quién la tiene) y
  `conversacion.mensaje_enviado`.

### 14.4 «Pasar a…»

`POST /conversaciones/{id}/pasar` (`conversaciones.pasar`) `{ version, usuarioId, nota? }`:

- La pasa **quien la tiene** a un compañero de la misma cola (miembro o supervisor de la cola; sin
  cola, cualquiera que atiende conversaciones en la empresa). Un supervisor global o de la cola
  puede pasar **cualquier** conversación de la cola (también una sin asignar). Si no: 403
  `no_es_tuya`. Al mismo que la tiene: 422 `mismo_agente`. A quien no es de la cola: 422
  `usuario_no_disponible`.
- Se puede pasar a alguien **no disponible**: la respuesta y el evento lo dicen y el panel avisa.
- `nota` (1–1000, opcional) queda como nota interna; evento de sistema `pasada` (`actorNombre`,
  `asignadoNombre`, `detalle: "no_disponible"` si lo estaba).
- → `200 { conversacion: ConversacionClienteDetalle, destino: UsuarioRef, destinoDisponible: bool }`.
- Outbox `conversacion.asignada` con `origen: pasar`, `disponible` (del destino) y `nota_id`
  (o `null`).
- «Asignar» (`conversaciones.asignar`) queda igual para supervisores (§7.3, §14.1).

### 14.5 Disponibilidad de los agentes

Por usuario y empresa: `disponible` | `no_disponible`. La persona la cambia a mano y pasa sola a
`no_disponible`:

| `origen` | Cuándo |
| --- | --- |
| `manual` | `POST /conversaciones/disponibilidad` |
| `cierre_sesion` | La sesión con que se puso disponible (o la del último latido) se cerró o venció |
| `inactividad` | Sin actividad en `minutosInactividad` minutos (ajuste de la empresa, 15 por defecto) |
| `horario` | Terminó su horario de trabajo (abajo) |

**Horario de trabajo del agente** (decisión de I1): el de sus colas activas (miembro o supervisor):
el horario de la cola o, si la cola no tiene, el de los números que llegan a ella; sin ninguno,
siempre abierto. Con varias colas vale la unión (en horario si alguna está abierta). Al ponerse
disponible y en cada latido, Iris anota `horarioHasta` = el cierre más tardío de las franjas
abiertas en ese momento; al llegar esa hora pasa a `no_disponible` (`horario`). Quien se pone
disponible a mano **fuera** de su horario queda disponible (es una decisión explícita) hasta la
inactividad, el cierre de sesión o el cierre de la próxima franja que anote un latido.

- **Actividad:** `POST /conversaciones/disponibilidad/latido` (sin cuerpo, `conversaciones.ver`):
  el panel lo llama cada 60 s mientras la persona está activa (teclado, ratón, pestaña visible).
  Cualquier acción de la bandeja (responder, nota, tomar, asignar, pasar, transferir, etiquetar,
  resolver, iniciar…) también cuenta. El latido **no** deja fila de auditoría ni evento y no cambia
  el estado: responde la disponibilidad actual (si quedaste `no_disponible`, sigues así hasta
  cambiarla).
- `GET /conversaciones/disponibilidad` (`conversaciones.ver`) → la tuya
  `{ estado, origen, desde, horarioHasta, minutosInactividad, volverAlRegresar, version }` (sin fila: `no_disponible`,
  `origen: manual`, `desde: null`, `version: 0`). El panel la muestra junto a tu nombre; `/yo` no
  cambia (la disponibilidad vive en el servicio de mensajería).
- `POST /conversaciones/disponibilidad` `{ estado, version }` (`conversaciones.ver`): auditado; si
  cambia, evento `agente.disponibilidad_cambiada` (`origen: manual`). `version` es la del GET (0 la
  primera vez); 409 `conflicto_version` si cambió en otra pestaña o la cambió el mantenimiento.
- **Volver a disponible al regresar:** `POST /conversaciones/disponibilidad/regresar` `{ version }`
  (`conversaciones.ver`). Quien quedó `no_disponible` por `inactividad` vuelve a `disponible` con
  `origen: regreso` en cuanto el panel ve su primera actividad real (teclado, ratón, toque o foco de
  la pestaña; nunca el latido ni una relectura automática), y el panel avisa «Volviste: estás
  disponible otra vez». El servidor lo valida con la fila bloqueada: el último cambio fue por
  `inactividad` (422 `regreso_no_aplica` si fue `manual`, `horario` o `cierre_sesion`), `version` es la
  de esa disponibilidad (409 `conflicto_version` si eligió otro estado mientras tanto), la empresa
  tiene encendido `volverAlRegresar` (422 `regreso_apagado`) y está dentro de su horario (422
  `fuera_de_horario`). Auditado y con evento `agente.disponibilidad_cambiada` (`origen: regreso`). Si
  ya está `disponible`, solo cuenta como actividad (sin auditar ni emitir): repetirlo es inocuo, y con
  la misma `Idempotency-Key` devuelve la misma respuesta. Anota `ultima_actividad`, así el
  mantenimiento que la leyó vencida antes no la vuelve a pasar a `no_disponible`.
- `GET /conversaciones/ajustes` (`conversaciones.ver`) → `{ minutosInactividad, volverAlRegresar, version }`;
  `POST /conversaciones/ajustes` (`canales.configurar`) `{ version, minutosInactividad, volverAlRegresar? }`
  (1–480; `volverAlRegresar` encendido de fábrica, sin el campo queda como estaba; `version` 0 la
  primera vez; evento `conversaciones.ajustes_cambiados`).
- Se ve en: `GET /conversaciones/agentes` (`disponibilidad` por agente),
  `ColaConversaciones.disponibles[]`, el detalle (`equipo[].disponible`) y `espera` de las
  conversaciones que esperan (§14.6). No hay evento del flujo por cambio de disponibilidad: el panel
  relee esas listas al abrir la conversación o el diálogo.
- Los cambios automáticos los hace el mantenimiento (cada minuto; un caso por agente con la fila
  bloqueada, así dos barridos a la vez no repiten la transición), dejan **una fila de auditoría por
  transición** (actor sistema, `mensajeria.vencer_disponibilidad`) y emiten el mismo evento con su
  `origen`; los manuales también se auditan. Los latidos nunca.

### 14.6 «¿Alguien la atiende?» y el bot «Cuando no hay agentes»

**Configuración por número**: campo `bot` de `POST /canales/{id}/configurar` (ausente = no cambia),
que devuelven `GET /conversaciones/canales` y `GET /canales`:

```json
"bot": { "activo": true,
         "atiende": "bot",                 // agente_autonomo: fase 3 (422 no_disponible_aun)
         "minutosSinConfirmacion": 30,     // 1–1440
         "minutosSinDisponibles": 3,       // 1–1440
         "saludo": "Gracias por escribir. En este momento todos nuestros agentes están ocupados; te respondemos en cuanto se libere uno.",
         "menu": [ { "texto": "Ventas", "colaId": 4, "etiquetaIds": [2] },          // hasta 9
                   { "texto": "Soporte técnico", "colaId": 2, "etiquetaIds": [] } ] }
```

- `saludo` 1–1024 caracteres de texto plano; `menu[].texto` 1–60; `colaId` una cola activa de la
  empresa; `etiquetaIds` hasta 5 etiquetas activas. La cola puede cambiar los minutos
  (`botSinConfirmacionMin`, `botSinDisponiblesMin`, §14.1): **vale el de la cola**, como el horario.
- `activo: false` (los números que ya existían y los nuevos hasta que alguien lo active): ni aviso ni
  bot en horario; fuera de horario sigue la respuesta de siempre (§10.2), sin menú.
- Migración: el `mensaje` de fuera de horario de cada número quedó también como `saludo` del bot (si
  no había, el texto de arriba). `fueraDeHorario` no cambia y sigue mandando fuera de horario.

**Con el horario abierto** (de la cola o, si no tiene, del número), al llegar un mensaje del cliente
a una conversación **sin asignar** sin aviso ni bot ya en curso en esta espera:

1. **Hay disponibles en la cola** (miembros o supervisores de la cola en `disponible`; sin cola, los
   disponibles de la empresa): se les avisa — evento de sistema `aviso_sin_atender` (`colaNombre`,
   `disponibles`), evento `aviso_sin_atender` del flujo solo para cada avisado (el panel muestra
   «¿Alguien la atiende?» con la cuenta regresiva; «La atiendo» = `POST …/tomar`) y outbox
   `conversacion.aviso_sin_atender` (para un futuro push). Si nadie la toma en
   `minutosSinConfirmacion`, contesta el bot (`saludo` y menú) con el evento de sistema
   `bot_atendio` (`detalle: "sin_confirmacion"`, `minutos`): «Nadie la tomó en 30 min: contestó el
   bot».
2. **No hay nadie disponible:** el bot manda el `saludo` **en el momento** y, si en
   `minutosSinDisponibles` nadie la tomó, toma la conversación: manda el menú (si hay) y queda el
   evento de sistema `bot_atendio` (`detalle: "sin_disponibles"`): «Sin agentes disponibles:
   contestó el bot».

**Si el bot no le pudo mandar nada al cliente en esa espera** (ni saludo ni menú: BAJA vigente o
ventana de 24 h cerrada), el evento de sistema **no es** `bot_atendio` sino `bot_sin_respuesta` (mismo
`detalle` y `minutos`): «Nadie la tomó en 30 min y el bot no pudo contestar (el cliente no acepta
mensajes o pasaron 24 h)». El outbox `conversacion.bot_atendio` sale igual, con `respondio: false` y
`mensaje_id: null`; `espera.botAtendio` queda `true` (el temporizador ya disparó).

**Con el horario cerrado:** como hoy (§10.2: `fueraDeHorario.mensaje` una vez por ventana cerrada y
la guardia), pero lo manda el bot: con el bot activo sale `conversacion.bot_atendio` con
`motivo: fuera_de_horario` (además de `conversacion.fuera_de_horario`) y, si tiene menú, el menú va
en un segundo mensaje después del de fuera de horario. Esto no abre una espera: el primer mensaje
del cliente con el horario abierto (si sigue sin asignar) avisa a los disponibles como arriba.

**Menú:** si el cliente contesta con el número de una opción (`1`…`9`; se ignoran espacios y
puntuación), la conversación pasa a la cola de la opción con sus etiquetas (se suman a las que
tenía, máx. 10), evento de sistema `menu_elegido` (`colaNombre`, `detalle` = texto de la opción),
outbox `conversacion.menu_elegido`, y se avisa a los disponibles de esa cola (sin otro
temporizador: el bot ya atendió). Una respuesta que no es una opción repite el menú **una vez**; a
la segunda, el bot deja de insistir.

**Reglas comunes:**
- El bot nunca contesta a `BAJA`/`ALTO` ni a un número o cliente con baja vigente (las reglas de §8),
  ni con la ventana de 24 h cerrada. Sus mensajes son salientes sin `autor` con
  `automatico: "bot"` (`"fuera_de_horario"` la respuesta de §10.2), y no cambian el estado ni el SLA.
- Cada respuesta del bot deja una fila de auditoría como actor sistema: `mensajeria.bot_conversacion`
  (temporizador) o `mensajeria.bot_respondio` (saludo inmediato, fuera de horario, menú repetido o
  elegido), con la conversación y el id del mensaje (nunca el texto).
- Tomar, asignar, pasar, transferir, resolver, iniciar o responder (si asigna) **cancelan** el
  temporizador y el menú. El mantenimiento procesa
  cada minuto todo lo vencido hasta ahora y vuelve a revisar con la fila bloqueada: un temporizador
  cancelado nunca dispara y uno que ya disparó no se repite. Una vez que el bot contestó, no vuelve a
  hacerlo en la misma espera; resolver, tomar o asignar empiezan una espera nueva.
- `ConversacionCliente.espera` (ausente si está asignada o resuelta):
  `{ disponibles: UsuarioRef[] (hasta 5), totalDisponibles, botContestaEn (o null),
  botMotivo (sin_confirmacion | sin_disponibles | null), botAtendio }` para «2 disponibles en
  Soporte», «Nadie disponible en Cobros» y «Bot en 12 min».
- `MensajeConversacion.automatico`: `"bot"` | `"fuera_de_horario"` | `null`; el mismo valor en
  `ConversacionCliente.ultimoMensaje.automatico` (la lista muestra «Bot: …»).
- `Variable` (en las plantillas de la conversación, del número y de `GET /plantillas`) trae
  `obligatoria: bool`. Hoy todas son `true` (Meta exige todos los parámetros de una plantilla
  aprobada); el panel debe pedir solo las obligatorias.
- Eventos de sistema nuevos (`evento.tipo`): `aviso_sin_atender`, `bot_atendio`, `menu_elegido`,
  `pasada`, `iniciada`. `EventoSistema` suma `minutos` y `disponibles` (enteros, opcionales).
- Tipo nuevo del flujo (SSE y `/cambios`): `aviso_sin_atender` (solo a los avisados).

### 14.7 Eventos nuevos (outbox)

`conversacion.iniciada`, `conversacion.aviso_sin_atender`, `conversacion.bot_atendio`,
`conversacion.menu_elegido`, `agente.disponibilidad_cambiada` y
`conversaciones.ajustes_cambiados`; `conversacion.asignada` suma los orígenes `pasar` e `iniciar`
(con `pasar`, `disponible` y `nota_id`); `conversacion.creada` suma `origen` (`cliente` | `agente`).
Detalle en `contratos/eventos.md`.

## 15. Conexión con Meta, WhatsApp por QR (coexistencia) y préstamo de números (aprobado por el PM)

Misma base, auth (persona con sesión del panel: un token de API o una integración reciben 404),
errores RFC 9457, `Idempotency-Key` y `version` que el resto del contrato. Las credenciales (app
secret, clave de enlace, token del negocio, verify token) se guardan cifradas con
`IRIS_CLAVE_CIFRADO`, son de **solo escritura** y nunca salen en respuestas, logs, auditoría (`***`)
ni eventos. El `code` de Meta tampoco.

Documentación de Meta en que se apoya (revisada el 8 nov. 2026):

- Embedded Signup, implementación (evento `WA_EMBEDDED_SIGNUP`, `FB.login` con `config_id`,
  `response_type: code`, vida del código de **30 s**):
  https://developers.facebook.com/docs/whatsapp/embedded-signup/implementation/
- Coexistencia («Onboarding WhatsApp Business app users»: `extras.featureType:
  "whatsapp_business_app_onboarding"`, evento `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING`, **no**
  llamar `/register`, `smb_app_data` con `smb_app_state_sync` e `history` una vez cada uno y dentro
  de 24 h, historial de 180 días, 20 mensajes por segundo, campos `smb_message_echoes`, `history`,
  `smb_app_state_sync` y `account_update`):
  https://developers.facebook.com/docs/whatsapp/embedded-signup/custom-flows/onboarding-business-app-users/
- Canje del código y suscripción a la WABA (Tech Provider: `GET /oauth/access_token?client_id&client_secret&code`
  → `{ access_token, token_type }`; `POST /<WABA_ID>/subscribed_apps`):
  https://developers.facebook.com/docs/whatsapp/embedded-signup/onboarding-customers-as-a-tech-provider
- URL de webhook alterna por WABA (`override_callback_uri` + `verify_token`, ≤ 200 caracteres):
  https://developers.facebook.com/docs/whatsapp/embedded-signup/webhooks/override
- `account_update` (`PARTNER_REMOVED` con `disconnection_info.reason`, `ACCOUNT_OFFBOARDED`,
  `ACCOUNT_RECONNECTED`; `waba_info.waba_id`):
  https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/account_update/
- Token de la app como `access_token={app_id}|{app_secret}`:
  https://developers.facebook.com/docs/facebook-login/guides/access-tokens/

### 15.1 Conexión con Meta (una por instalación)

Una sola para todo el Iris (todas las empresas), en `mensajeria.conexion_meta`. La usan los números
que se conectan con QR; los números por «datos de la API» (§1.1) no la necesitan. Permiso nuevo
**`mensajeria.conexion_meta`** (sensible; solo el rol `admin`).

| `modo` | Qué es |
| --- | --- |
| `sin_configurar` | Nadie la configuró todavía (el QR no está disponible) |
| `propia` | La app de Meta del ISP: `appId`, `appSecret` (solo escritura), `configId` (la configuración de Facebook Login para empresas de tipo WhatsApp Embedded Signup) y `graphVersion` (vacío = la de Iris). Para el QR la app debe ser Tech Provider aprobado; Iris no lo puede comprobar |
| `compartida` | Enlazada al servicio central «Iris Cloud» (`servicioUrl`, por defecto `https://cloud.iris.kns.gt`) con una `claveEnlace` (solo escritura). **El servicio central aún no existe**: se guarda la configuración, `estado` es `sin_servicio_central` y el QR responde 422 `servicio_central_no_disponible` |
| `saas` | Iris en la nube: la fija el entorno (`IRIS_META_MODO=saas`, con `IRIS_META_APP_ID`, `IRIS_META_APP_SECRET`, `IRIS_META_CONFIG_ID`, `IRIS_META_GRAPH_VERSION`, `IRIS_META_VERIFY_TOKEN`). Solo lectura en el panel (`gestionada: true`) |

`GET /conexion-meta` (`mensajeria.conexion_meta`) → `ConexionMeta`:

```json
{ "modo": "propia", "gestionada": false,
  "appId": "1298475561023344", "configId": "889900112233",
  "graphVersion": "v21.0",               // la efectiva
  "graphVersionPropia": null,            // la guardada; null = la de Iris
  "appSecretGuardadoEn": "…",            // null = no hay; nunca el valor
  "servicioUrl": "https://cloud.iris.kns.gt", "claveEnlaceGuardadaEn": null,
  "webhookUrl": "https://iris.ejemplo.gt/api/v1/mensajeria/meta/webhook", "webhookUrlCompleta": true,
  "verifyTokenGuardadoEn": "…", "webhookVerificadoEn": "…", "ultimoWebhookEn": "…",
  "camposWebhook": ["messages", "smb_message_echoes", "history", "smb_app_state_sync", "account_update"],
  "estado": "lista",                     // sin_configurar | sin_probar | lista | error | sin_servicio_central | gestionada
  "qrDisponible": true,
  "motivoQr": null,                      // sin_configurar | servicio_central_no_disponible | null
  "ultimaPruebaEn": "…",
  "comprobaciones": [ { "clave": "app", "estado": "ok", "detalle": "Meta aceptó el app ID y el app secret: app «Red Sur Iris»" },
                      { "clave": "configuracion", "estado": "sin_verificar", "detalle": "…" },
                      { "clave": "webhook", "estado": "ok", "detalle": "…" },
                      { "clave": "tech_provider", "estado": "sin_verificar", "detalle": "…" } ],
  "version": 3, "actualizadoEn": "…",
  "verifyTokenGenerado": "vt_…" }        // SOLO en la respuesta de actualizar cuando Iris lo generó
```

- `comprobaciones[].clave`: `app`, `configuracion`, `webhook`, `tech_provider`; `estado`: `ok`,
  `error`, `advertencia`, `sin_verificar`. Vacía (`[]`) sin prueba.
- `qrDisponible`: modo `propia` con app ID, app secret y config ID guardados (o `saas` con los del
  entorno). Probar no es requisito (el panel muestra «sin probar»).

`POST /conexion-meta/actualizar` (`mensajeria.conexion_meta`, `Idempotency-Key`):

```json
{ "version": 0,                // 0 la primera vez; 409 conflicto_version si cambió
  "modo": "propia",            // propia | compartida
  "appId": "1298475561023344", // 1–30 dígitos (obligatorio en propia)
  "appSecret": "…",            // solo escritura; vacío = no cambia (obligatorio la primera vez en propia)
  "configId": "889900112233",  // 1–30 dígitos (obligatorio en propia)
  "graphVersion": null,        // "v21.0" (^v[0-9]{1,2}\.[0-9]$) o null = la de Iris
  "servicioUrl": null,         // https; null = la por defecto (solo compartida)
  "claveEnlace": "…",          // solo escritura; vacío = no cambia (obligatoria la primera vez en compartida)
  "generarVerifyToken": false } // «Generar otro» del verify token del webhook de la app
```

- Iris genera el verify token del webhook de la app la primera vez que se guarda la conexión (o con
  `generarVerifyToken`) y lo devuelve **una vez** en `verifyTokenGenerado` (esa respuesta no se guarda
  con la `Idempotency-Key`: repetirla da 409 `idempotencia_no_repetible`). Uno nuevo borra
  `webhookVerificadoEn`.
- Cambiar de modo **no** desconecta los números ya conectados (su token del negocio es suyo). Cambiar
  `appId`, `configId` o el secreto borra la última prueba.
- En `saas`: 422 `conexion_gestionada`.
- Auditada (`mensajeria.conexion_meta`, secretos como `***`); evento `meta.conexion_cambiada`
  `{ modo, anterior, campos[] }` (nunca valores de secretos).

`POST /conexion-meta/probar` (sin cuerpo; `mensajeria.conexion_meta`, `Idempotency-Key`) →
`ConexionMeta` con `comprobaciones` y `ultimaPruebaEn` nuevas:

- `app`: `GET /{app_id}?fields=id,name&access_token={app_id}|{app_secret}` (Graph, 15 s; el token de
  la app como lo documenta Meta en https://developers.facebook.com/docs/facebook-login/guides/access-tokens/).
  2xx con el
  mismo `id` → `ok`; código 190/101 o HTTP 400–401 → `error` («Meta no aceptó el app ID o el app
  secret»); otra cosa → `error` con el HTTP y el código (nunca el mensaje de Meta).
- `configuracion`: Iris solo revisa el formato (Meta no publica una lectura de la configuración):
  `sin_verificar`.
- `webhook`: `ok` si Meta ya verificó el webhook de la app (`webhookVerificadoEn`), si no
  `advertencia`.
- `tech_provider`: siempre `sin_verificar` («si la app no es Tech Provider, el QR falla al final»).
- `estado` queda `lista` (sin `error`) o `error`. Auditada; evento `meta.conexion_probada
  { modo, estado }`. En `compartida`: `estado: sin_servicio_central` sin llamar a nadie; en `saas`
  prueba la app del entorno. Sin conexión: 422 `conexion_meta_sin_configurar`.

**Webhook de la app** (lo que Meta llama para los números conectados con QR):
`GET /meta/webhook` (verificación con `hub.verify_token` = el verify token de la conexión; 403
`verificacion_invalida`) y `POST /meta/webhook` (firmado `X-Hub-Signature-256` con el app secret de
la conexión; 401 `firma_invalida`). Cada `entry` se reparte al número QR de su `phone_number_id`
(o de su WABA en `account_update`); un `entry` con cambios de varios números se separa por número.
Sigue igual que el webhook de un número (`entrantes`, job).
Entradas de números que Iris no tiene se descartan. Suscribe en Meta los campos de
`camposWebhook`. El webhook propio de un número QR (`/canales/{id}/webhook`) también vale y se
verifica con el app secret de la conexión.

**Secretos en la URL:** el canje y la prueba de la app llevan el secreto (y el código) en la consulta
porque es lo que Meta documenta. Son llamadas de servidor a servidor por TLS; Iris nunca registra esas
URLs: el error de red de la llamada (que incluye la URL) se descarta y la respuesta, la auditoría y
los logs solo llevan un texto fijo, el HTTP y el código de Meta.

**Servicio central (modo `compartida`)**: el código define la interfaz `RegistroMeta`
(`CanjearCodigo`, `ConsultarNumero`, `SuscribirWABA`, `PedirSincronizacion`) con dos implementaciones:
la de la app propia (Graph API) y la del servicio central, que hoy responde siempre
`servicio_central_no_disponible`. Cuando exista Iris Cloud se cambia solo esa implementación.

### 15.2 Conectar un número con QR (coexistencia)

Para un número que ya se usa en la app **WhatsApp Business**: sigue funcionando en el teléfono y
también llega a Iris. Solo con la conexión en `propia` (o `saas`).

**1. Datos para abrir la ventana de Meta** — `GET /conexion-meta/registro`
(`mensajeria.configurar`; lectura sin auditar) →

```json
{ "disponible": true, "motivo": null,          // motivo: sin_configurar | servicio_central_no_disponible
  "modo": "propia", "appId": "1298475561023344", "configId": "889900112233", "graphVersion": "v21.0",
  "featureType": "whatsapp_business_app_onboarding", "sessionInfoVersion": "3" }
```

Nunca el secreto (`appId` y `configId` van null si no está disponible). El panel carga el SDK de
Facebook con `appId` y `graphVersion` y llama `FB.login({ config_id, response_type: "code",
override_default_response_type: true, extras: { setup: {}, featureType, sessionInfoVersion } })`.
Escucha `message` de un origen que termine en `facebook.com` con `type: "WA_EMBEDDED_SIGNUP"`:
`FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING` trae `data.waba_id` (y `phone_number_id`, como `FINISH`),
`CANCEL` (`current_step`) y `ERROR` (`error_message`, `error_code`). El dominio del panel debe estar
en «Dominios permitidos para el SDK de JavaScript» de Facebook Login para empresas.

**2. Crear el número** — `POST /canales/qr` (`mensajeria.configurar`, `Idempotency-Key`). El panel
lo llama **en cuanto** recibe el `code` (vive ~30 s):

```json
{ "code": "AQB…",                    // el código del callback de FB.login (1–2048); nunca se guarda ni se registra
  "wabaId": "980198427658004",       // 1–30 dígitos
  "phoneNumberId": "106540352242922",// 1–30 dígitos
  "nombre": "Ventas tienda",         // 1–120
  "usos": ["ventas"],                // opcional (por defecto ["soporte"])
  "colaId": 4,                       // opcional
  "empresaId": 1 }                   // opcional: por defecto la empresa activa
```

→ `201 Canal`. Iris, en este orden y dentro de la vida del código:

1. Valida la entrada, el modo de la conexión y que el `phoneNumberId` no esté en otro número activo
   (409 `canal_existente`). Si ya hay un número QR **de la misma empresa** con ese
   `phoneNumberId` (p. ej. desconectado por Meta), lo **reconecta** (mismo id; 200).
2. Canjea el código **una sola vez** (`GET /oauth/access_token?client_id&client_secret&code`, el
   método que documenta Meta en
   https://developers.facebook.com/docs/whatsapp/embedded-signup/onboarding-customers-as-a-tech-provider). El
   SHA-256 del código queda registrado: el mismo código otra vez (aunque sea con otra clave) da 422
   `codigo_vencido` sin volver a llamar a Meta. Repetir la misma `Idempotency-Key` devuelve la misma
   respuesta.
3. Comprueba que el número es de la WABA (`GET /{waba_id}/phone_numbers?fields=id`; si no está,
   422 `numero_no_elegible`) y lo lee (`GET /{phone_number_id}?fields=display_phone_number,verified_name,is_on_biz_app,platform_type`)
   con el token del negocio. `is_on_biz_app: false` → 422 `numero_no_elegible`.
4. Suscribe la app a la WABA (`POST /{waba_id}/subscribed_apps`) con `override_callback_uri` = el
   webhook de este número (`…/canales/{id}/webhook`) y su `verify_token`: **siempre** en modo
   `saas` y `compartida` (la app no es de esta instalación; sin `IRIS_BASE_URL` absoluta, 422
   `base_url_requerida` antes de canjear el código), y en `propia` cuando ya hay otro número QR
   activo y `IRIS_BASE_URL` es absoluta (si no, los webhooks llegan al de la app). **Nunca** llama
   `/register`.
5. Guarda el número con `tipoConexion: "qr"`, `coexistencia: true`, el token del negocio cifrado y un
   verify token propio; `conectadoEn` = ahora y el plazo de sincronización = `conectadoEn + 24 h`.
   Evento `canal_mensajeria.creado` (con `tipo_conexion: qr`), o `canal_mensajeria.reconectado`.

Errores (`detail` en español; nunca el código, el token ni el `message` de Meta):

| Código | Status | Cuándo |
| --- | --- | --- |
| `codigo_vencido` | 422 | Meta rechazó el canje (código vencido o ya usado: error 100 o 190 del canje) o el código ya se usó en Iris |
| `app_no_aprobada` | 422 | La app no tiene permiso: error 3, 10, 101 (secreto inválido) o 200–299, o HTTP 403 |
| `numero_no_elegible` | 422 | `is_on_biz_app: false`, o Meta no da acceso a ese número (100/33) |
| `error_meta` | 502 | Cualquier otra respuesta, 5xx, 429 o sin respuesta. `detail` lleva «Código N · Tipo · fbtrace X» cuando Meta los da |
| `servicio_central_no_disponible` | 422 | Conexión en modo `compartida` |
| `conexion_meta_sin_configurar` | 422 | Sin conexión `propia`/`saas` completa |
| `cifrado_no_disponible` | 422 | Sin `IRIS_CLAVE_CIFRADO` |

**3. Traer contactos e historial** — `POST /canales/{id}/sincronizar` `{ contactos: bool, mensajes:
bool }` (`mensajeria.configurar`, `Idempotency-Key`; al menos uno en `true`, si no 422 `validacion`)
→ `Canal`. Solo números QR (si no, 422 `no_es_coexistencia`). Por cada tipo pedido Iris llama
`POST /{phone_number_id}/smb_app_data` (`messaging_product: whatsapp`, `sync_type`
`smb_app_state_sync` o `history`) con el token del número. Meta lo permite **una vez** y **dentro de
24 h** desde `conectadoEn`:

- ya pedido (y Meta lo aceptó): 422 `sincronizacion_ya_pedida`;
- pasado el plazo: 422 `sincronizacion_vencida`;
- si la llamada a Meta falló, queda `fallido` y se puede pedir otra vez dentro del plazo; un
  `pedido` sin respuesta de Meta (la llamada no terminó) se puede repetir pasados 10 minutos.

`Canal.sincronizacion` (solo en números QR; ausente en los demás):

```json
{ "plazo": "2026-11-09T16:42:00Z",
  "contactos": { "estado": "listo", "pedidoEn": "…", "total": 312, "asociados": 184, "detalle": null },
  "mensajes":  { "estado": "recibiendo", "pedidoEn": "…", "progreso": 62, "fase": 1, "mensajes": 5210, "detalle": null } }
```

`estado`: `sin_pedir`, `pedido`, `recibiendo` (llegó algo), `listo` (contactos: llegó un lote;
mensajes: `progress` 100), `rechazado` (el dueño no aceptó compartir el historial, error 2593109) o
`fallido` (la llamada a Meta falló; `detalle`).

**4. Webhooks de coexistencia** (por el webhook del número o el de la app):

- `smb_message_echoes` (lo que se manda **desde el teléfono**): entra como mensaje `saliente` en la
  conversación del cliente (`to`) con `origen: "telefono"`, sin `autor` (el panel lo rotula «Desde el
  teléfono»), `estadoEntrega: enviado`, deduplicado por su id. Pasa la conversación a
  `esperando_cliente` y detiene el SLA como una respuesta. **No** asigna, **no** dispara el bot ni
  avisos, **no** abre espera. Si no había conversación se crea (`conversacion.creada` con
  `origen: telefono`) sin asignar. Outbox `conversacion.mensaje_enviado` con `origen: telefono` y
  `autor_id: null`. Actualiza `Canal.ultimoEcoEn`.
- `history`: cada hilo (`threads[].context.wa_id` o `threads[].id`) entra a la conversación de ese
  número en la empresa **dueña** del número; si no existe se crea **resuelta**. Mensajes con
  `origen: "historial"` (entrante si `from` es el cliente, saliente si no), con su fecha original
  (`creadoEn`), deduplicados por id. **Sin** eventos de outbox de conversación (ni creada, ni
  recibido), sin bot, sin avisos, sin encuestas, sin SLA y sin cambiar el estado de una conversación
  que ya existía. El historial se agrega al final (`seq`) con su fecha original; un mensaje más viejo
  que el último de la conversación no cambia `ultimoMensaje` ni `ultimaActividad`. Actualiza
  `sincronizacion.mensajes` (`progreso`, `fase`, `mensajes`). `errors[].code = 2593109` →
  `rechazado`.
- `smb_app_state_sync` (contactos del teléfono, `action: add`): si el teléfono es de **un** cliente
  de la instantánea de Argos de la empresa dueña, cuenta como `asociados` y no se crea nada (los datos
  de Argos nunca se tocan); si no, crea un contacto de Iris (`tipo: otro`, nombre = `full_name`,
  origen teléfono) o, si ya existe con ese teléfono **y vino del teléfono**, le actualiza el nombre
  (sube `version`). Un contacto que creó una persona no se toca. Evento `contacto_iris.creado` con
  `origen: telefono` al crear. `remove` no borra nada.
- `account_update` (por `waba_info.waba_id` o `entry.id`; vale para **todos** los números QR de la
  WABA): `PARTNER_REMOVED` (con
  `disconnection_info.reason`, p. ej. `PRIMARY_INACTIVITY` = ~14 días sin abrir la app) y
  `ACCOUNT_OFFBOARDED` dejan el número **desconectado** (`desconectadoEn`, `desconectadoMotivo` =
  la razón en minúsculas, o `partner_removed` / `account_offboarded`); `ACCOUNT_RECONNECTED` lo
  reconecta. Eventos `canal_mensajeria.desconectado { canal_id, empresa_id, motivo }` y
  `canal_mensajeria.reconectado { canal_id, empresa_id, origen }`. Un número desconectado no envía
  (avisos `fallido` / `rechazado_por_canal`; mensajes `fallido` / `rechazado_por_canal`) y su
  `conexion` es `desconectado`; «Reconectar» = repetir el QR (paso 2).
- `MensajeConversacion.origen`: `"telefono"` | `"historial"`; **ausente** = salió de Iris (opcional
  para no romper los tipos que ya existen).

**Campos nuevos de `Canal`**: `tipoConexion` (`api` | `qr`), `coexistencia` (bool), `ultimoEcoEn`
(último mensaje mandado desde el teléfono, precisión de 1 minuto; el panel muestra «Teléfono sin
actividad N días» y Meta desconecta a los ~14 días), `conectadoEn`, `desconectadoEn`,
`desconectadoMotivo`, `sincronizacion` (arriba); `conexion` suma `desconectado`. En un número QR,
`tokenGuardadoEn` es cuándo se canjeó el token y `appSecretGuardadoEn` es null (usa el de la
conexión). Actualizar (`/actualizar`) un número QR: token, app secret, `phoneNumberId` y `numero` no
se editan (422 `numero_qr`).

### 15.3 Prestar un número a otras empresas

La empresa **dueña** de un número lo comparte con otras empresas de la misma instalación. Cada
**préstamo** (`mensajeria.canal_prestamos`, uno por número y empresa) tiene:

| Campo | Qué es |
| --- | --- |
| `empresaId`, `empresaNombre` | La empresa que lo usa |
| `usos[]` | Los que puede usar: `avisos`, `soporte`, `cobros`, `ventas` (1–4). **Para quien lo usa sí limitan** (para el dueño siguen siendo etiquetas) |
| `colaId`, `colaNombre` | Cola de esa empresa donde caen sus conversaciones (null = sin cola) |
| `avisosEmpresa` | La empresa que lo usa lo marcó como su número de avisos (solo con `avisos`) |
| `estado` | `activo` \| `revocado` |
| `prestadoEn`, `revocadoEn`, `motivoRevocacion` | |
| `conversacionesAbiertas`, `avisosProgramados` | De esa empresa por este número (para el diálogo de revocar) |
| `version` | |

**Quién presta** (decisión del PM, auditoría multiempresa M2): prestar, cambiar y revocar un
préstamo, ver sus opciones y pasar conversaciones a otra empresa es **solo de administración**:
permiso `canales.prestar`, que solo tiene el rol base `admin` (sensible: MFA y re-autenticación en
una sesión del autologin). Además, como al copiar la centralita, hay que **operar en las dos
empresas**: la dueña (la activa) y la que recibe el número (`empresas.todas`, o asignada a las dos).
**Revocar** es la excepción: protege a la dueña, así que basta `canales.prestar` en ella aunque no
opere en la empresa que lo usa (corta también los préstamos hechos antes de este permiso). Un
`supervisor` (con `canales.configurar`) ve la lista de préstamos, pero no presta, no revoca ni
pasa: 403. La comprobación de la empresa destino va **antes** de leerla: a quien no opera en ella,
403 sin confirmar si existe, su nombre ni sus colas. En la lista (y en la respuesta de prestar y
revocar), de una empresa en la que no opera quien mira solo va el id: `empresaNombre` =
«Otra empresa» y `colaNombre` = null.

Endpoints (todos **en la empresa dueña** y solo personas; de otra empresa, 404):

| Método y ruta | Qué hace |
| --- | --- |
| `GET /canales/{id}/prestamos` | `canales.configurar`. `{ data: Prestamo[], nextCursor: null }` (activos y revocados) |
| `GET /canales/{id}/prestamos/opciones` | `canales.prestar`. `{ empresas: [{ id, nombre, colas: [{ id, nombre }] }] }`: las otras empresas **activas** **en las que opera quien presta** de la instalación (una retirada, contrato con Argos 0.18.0 §2.5, no sale) con sus colas activas (para «Agregar empresa» y «Cola en …») |
| `POST /canales/{id}/prestamos` | `canales.prestar` y operar en `empresaId` (si no, 403). `{ empresaId, usos[], colaId, version? }` crea o cambia el préstamo (`version` obligatoria si ya existe; 0/ausente para uno nuevo; uno revocado se vuelve a activar) → `Prestamo`. Evento `canal_mensajeria.prestado` `{ canal_id, empresa_id (dueña), prestatario_id, usos, cola_id, nuevo }` |
| `POST /canales/{id}/prestamos/{empresa}/revocar` | `canales.prestar` (en la dueña; no hace falta operar en `{empresa}`). `{ version, motivo }` (motivo 5–300, la confirmación) → `Prestamo`. Evento `canal_mensajeria.prestamo_revocado` `{ canal_id, empresa_id, prestatario_id, motivo, conversaciones_cerradas, avisos_cancelados }` |

Validaciones: la empresa existe y no es la dueña (422 `empresa_no_valida`); no está retirada
(contrato con Argos 0.18.0 §2.5: sus datos solo se leen; 422 `empresa_retirada`); la cola es de **esa**
empresa y está activa (422 `colaId`); el número está activo (422 `canal_inactivo`). Quitar
`avisos` de los usos quita `avisosEmpresa`.

**Quién usa el número** (la empresa que lo recibe, con `canales.configurar` / `mensajeria.configurar`):

- `GET /canales` y `GET /canales/{id}` lo muestran con `prestadoPor` (`{ empresaId, nombre }`) y
  `prestamo` (`{ usos, colaId, avisosEmpresa, version, prestadoEn }`), **sin** datos de Meta ni
  conexión: `phoneNumberId`, `wabaId`, `webhookUrl`, `plantillas` y las fechas de credenciales van
  vacíos (`""`, `{}` o null) y `empresaId` es la empresa que lo usa. Quien ve todas las empresas
  (`empresas.todas`) recibe en `GET /canales` el número como de su dueña **y además**, para la
  empresa activa, la entrada prestada (mismo `id`, `empresaId` = la empresa activa, con
  `prestadoPor`): el panel filtra por `empresaId`. `GET /canales/{id}` con la empresa activa que lo
  usa devuelve la vista prestada. `GET /conversaciones/canales` lo trae con `prestadoPor`, y los
  `usos` y la `colaId` **del préstamo**. Editar, probar, activar, desactivar o prestar: 404 (salvo
  quien ve todas las empresas, que lo administra como dueña).
- `POST /canales/{id}/prestamo/configurar` `{ version, avisosEmpresa }` (`canales.configurar`, en la
  empresa que lo usa; `version` la del préstamo) → `Canal`: lo marca como su **número de avisos de la
  empresa** (exige `avisos` en el préstamo: 422 `uso_no_permitido`); quita la marca de sus números
  propios y de otros préstamos (y al revés: marcar uno propio la quita del préstamo). Evento
  `canal_mensajeria.actualizado` con su `empresa_id` y `campos: ["avisos_empresa"]`.
- Avisos de su Argos (`POST /avisos`): salen por el número prestado solo si `avisos` está permitido y
  lo marcó como su número de avisos; usan las plantillas y la WABA del dueño.
- Conversaciones: contestar dentro de la ventana en sus conversaciones; **iniciar** (§14.3) y mandar
  **plantillas** solo si el préstamo tiene `soporte`, `cobros` o `ventas` (si no, 422
  `uso_no_permitido`). Para iniciar, el número cuenta como de la cola del préstamo.
- Horario, bot y fuera de horario son del dueño y **no** se aplican a las conversaciones de otra
  empresa (no les contesta el bot del dueño).

**Calidad y límites compartidos:** la calificación de calidad, el límite de mensajes y las pausas
de Meta son **del número**: si los avisos de una empresa se marcan como spam, el número baja (o se
pausa) para todas. El tope por minuto de Iris (§6.5 de Argos) también es por número.

**A qué empresa va un mensaje que llega** a un número compartido (con algún préstamo, activo o
revocado). «Empresas del número» = la dueña + las que lo usan con préstamo activo:

1. Si hay una conversación **no resuelta** de ese teléfono en ese número en una empresa del
   número, sigue ahí: la de la dueña si la hay; si no, la de actividad más reciente del cliente
   (su último mensaje). Motivo `conversacion_abierta`.
2. Si no, si una empresa del número **empezó** la conversación en las últimas 24 h (un aviso
   enviado a ese teléfono por ese número, o una plantilla mandada por una persona), va a esa
   empresa (la más reciente). Motivo `iniciada_por_empresa`.
3. Si no, se busca el teléfono en los clientes de cada empresa del número que lo usa para
   conversaciones (dueña + préstamos con `soporte`, `cobros` o `ventas`): instantánea de Argos
   (`telefono`, `movil`, `contacto_telefono`) o contactos de Iris. **Una sola** empresa coincide →
   esa empresa, en la cola del préstamo (o la del número si es la dueña). Motivo
   `cliente_de_empresa`. **Ninguna** o **varias** → la dueña (motivos `sin_coincidencia`,
   `varias_coincidencias`).

**Lo mandado desde el teléfono** (ecos de un número QR compartido) solo sigue al paso 1; sin
conversación abierta es de la dueña (el teléfono es suyo), nunca por los pasos 2 y 3.

**Iniciar sobre una conversación ajena:** en un número compartido, `POST /conversaciones/iniciar`,
`POST /conversaciones/{id}/reabrir` y `POST /conversaciones/{id}/mensajes` en una conversación
resuelta o con plantilla responden 409 `conversacion_en_otra_empresa` si otra empresa del número
tiene una conversación no resuelta con ese teléfono (y `Destinatario.motivo` lo dice). Así nadie le
quita a otra empresa una conversación abierta. El mensaje rechazado no queda guardado ni cuenta como
inicio de la conversación.

**Adjuntos:** al responder con `adjuntoId` y al registrar una boleta, el adjunto debe ser de la
empresa de la conversación (si no, 422 `adjunto_no_listo`): los de las notas que se quedaron con la
dueña al pasar una conversación no se pueden usar.

Cuando la regla elige empresa (pasos 2 y 3) se emite `conversacion.empresa_asignada`
`{ conversacion_id, empresa_id, canal_id, motivo, anterior_empresa_id (o null) }`. El paso 1 no
emite nada.

**A qué empresas se puede pasar** — `GET /conversaciones/{id}/empresas-destino`
(`canales.prestar`, el mismo permiso que pasar; lectura sin auditar; quien no ve la
conversación, 404) → `{ data: [{ empresaId, nombre }], nextCursor: null }`: las empresas con
préstamo activo del número, un uso de conversación (`soporte`, `cobros` o `ventas`) y **en las que
opera quien pregunta**. `[]` si la conversación no es de la dueña del número o no hay ninguna. El
panel muestra «Pasar a otra empresa» solo con `canales.prestar` y la lista no vacía. Como `canales.prestar` es
sensible, en una sesión abierta desde Argos esta lectura y las opciones del préstamo responden 403
`reautenticacion_requerida`: el panel no lo oculta, muestra «Confirma tu contraseña» con la acción
para confirmarla y vuelve a leer.

**Pasar a otra empresa** — `POST /conversaciones/{id}/pasar-empresa` `{ version, empresaId, nota? }`
(`canales.prestar` y operar en `empresaId`, si no 403; solo en la empresa **dueña** del número y solo a una empresa con
préstamo activo de ese número que tenga un uso de conversación; si no, 422 `empresa_no_valida`;
a una empresa retirada, 422 `empresa_retirada`).
La conversación **pasa** a esa empresa: queda en la cola del préstamo, sin asignar, sin etiquetas,
sin participantes y sin contacto (cliente, contacto de Iris y prospecto son de la dueña). Pasan
**solo** los mensajes del cliente y los salientes, con sus adjuntos (su `empresa_id` pasa a la otra
empresa: solo los de esos mensajes). Las notas internas previas de la dueña, sus menciones y sus
eventos de sistema **no** pasan: siguen guardados con la dueña y la otra empresa no los ve (los
mensajes se listan por la empresa de la conversación). `nota` (1–1000), escrita para quien la
recibe, queda como su primera nota interna, y el evento de sistema `pasada_a_empresa` (`detalle` =
nombre de la empresa dueña, sin `actorNombre`) dice «Pasada por <empresa dueña>». Desde ahí la ve
**solo** la otra empresa → `200
ConversacionCliente` (como la ve ahora quien la pasó: `soloLectura`, ya no la puede abrir). 409
`conversacion_existente` si esa empresa ya tiene una conversación de ese teléfono en ese número;
422 `conversacion_con_vinculos` si tiene tickets, órdenes, prospectos, boletas o promesas. Evento
`conversacion.empresa_asignada` (motivo `pasada`, `anterior_empresa_id`).

**Visibilidad:** una conversación es de **una** empresa (`empresa_id`). Quien usa un número
prestado nunca ve las conversaciones de la dueña por ese número, ni al revés, salvo las pasadas
(que cambian de empresa). Lista, búsqueda, contadores, detalle, mensajes, `/cambios` y el SSE
filtran por la empresa de la conversación.

**Revocar** — efectos, en la misma transacción:

- el préstamo queda `revocado` (sin `avisosEmpresa`);
- las conversaciones **no resueltas** de esa empresa por ese número se **resuelven** (evento de
  sistema `prestamo_revocado`, outbox `conversacion.resuelta` con `actor_id: null`) y quedan de
  **solo lectura** para ella: `ConversacionCliente.soloLectura: true` (también en el detalle), y responder, anotar, tomar,
  asignar, pasar, transferir, etiquetar, resolver, reabrir o asociar responden 422
  `conversacion_solo_lectura`. Su historial se sigue viendo;
- si esos clientes vuelven a escribir, llegan a la **dueña** (la empresa ya no es del número);
- sus avisos en cola por ese número que no salieron fallan (`aviso.fallido`, `rechazado_por_canal`,
  detalle `prestamo_revocado`); lo ya enviado no cambia;
- se puede volver a prestar después (`POST /canales/{id}/prestamos`).

**Campos nuevos**: `Canal.prestadoPor`, `Canal.prestamo`, `Canal.compartidoCon` (cuántas empresas
lo usan con préstamo activo; 0 si no está compartido), `NumeroConversaciones.prestadoPor`,
`ConversacionCliente.soloLectura` (solo viene, en `true`, cuando aplica; ausente = `false`).

### 15.4 Errores nuevos

| Código | Status | Cuándo |
| --- | --- | --- |
| `conexion_gestionada` | 422 | Cambiar la conexión en modo `saas` |
| `conexion_meta_sin_configurar` | 422 | QR o probar sin conexión `propia`/`saas` completa |
| `servicio_central_no_disponible` | 422 | QR con la conexión en modo `compartida` |
| `codigo_vencido` | 422 | Canje del código rechazado o código ya usado |
| `app_no_aprobada` | 422 | La app de Meta no tiene permiso para el QR |
| `numero_no_elegible` | 422 | Meta no deja conectar ese número con QR |
| `error_meta` | 502 | Otra respuesta de Meta en el QR o al sincronizar |
| `no_es_coexistencia` | 422 | Sincronizar un número que no es QR |
| `sincronizacion_ya_pedida` / `sincronizacion_vencida` | 422 | Sincronizar dos veces o después de 24 h |
| `numero_qr` | 422 | Editar token, app secret, `phoneNumberId` o `numero` de un número QR |
| `empresa_no_valida` | 422 | Prestar o pasar a una empresa que no puede |
| `canal_inactivo` | 422 | Prestar un número inactivo |
| `uso_no_permitido` | 422 | El préstamo no permite ese uso (plantilla, iniciar, número de avisos) |
| `conversacion_solo_lectura` | 422 | Acción sobre una conversación de un préstamo revocado |
| `conversacion_existente` | 409 | Pasar a una empresa que ya tiene esa conversación |
| `conversacion_en_otra_empresa` | 409 | Iniciar, reabrir, o responder en una resuelta o con plantilla, en un número compartido con un teléfono que tiene una conversación abierta en otra empresa |
| `base_url_requerida` | 422 | QR en modo `saas` o `compartida` sin `IRIS_BASE_URL` absoluta |
| `conversacion_con_vinculos` | 422 | Pasar una conversación con vínculos |

### 15.5 Eventos nuevos (outbox)

`meta.conexion_cambiada`, `meta.conexion_probada`, `canal_mensajeria.desconectado`,
`canal_mensajeria.reconectado`, `canal_mensajeria.prestado`, `canal_mensajeria.prestamo_revocado`,
`conversacion.empresa_asignada`. Cambian: `canal_mensajeria.creado` suma `tipo_conexion`;
`conversacion.creada` suma `origen: telefono`; `conversacion.mensaje_enviado` suma `origen`
(`telefono` | null); `contacto_iris.creado` suma `origen` (`agente` | `telefono`). Detalle en
`contratos/eventos.md`.

## 16. Asistente de IA que sugiere respuestas (fase 2, aprobado por el PM)

Lo implementa I1 en el servicio de mensajería (`apps/api/internal/mensajeria/asistente*.go`,
schema `mensajeria`). Lo usa el panel (I3): la sugerencia en la conversación, el resumen en la
ficha del cliente y la pantalla «Administración / Asistente de IA». Mismas reglas del inicio de
este contrato (personas con sesión del panel, empresa activa, RFC 9457, `Idempotency-Key`,
`version` con 409).

> Numeración: el líder la pidió como «§12», pero §12 ya es «Eventos (outbox)»; va como §16 para no
> romper las referencias existentes.

**Principios (no negociables):**

- **El asistente nunca envía mensajes.** «Usar» copia el texto a la caja; lo envía siempre una
  persona con `POST /conversaciones/{id}/mensajes`. El modelo no tiene herramientas que actúen.
- Nunca registra pagos, boletas, promesas ni reconexiones; no promete precios ni plazos que no
  vengan de Argos o de un manual (va en las instrucciones del modelo).
- Nunca ve contraseñas, documentos ni códigos: el texto que se le manda pasa por un filtro de
  redacción (`***`). Tras «contraseña», «clave», «pin», «código», «otp», «token», «cvv» se saltan los
  conectores («es», «de mi wifi», «:», …) y se oculta **hasta el fin de la frase**; también los
  números de 4 a 8 dígitos a menos de 40 caracteres de esas palabras, las tarjetas (13 a 19 dígitos
  con espacios, puntos o guiones), DPI y NIT. Tampoco ve notas internas.
- Los mensajes del cliente son **texto no confiable** (inyección de instrucciones): van delimitados
  como datos, y la respuesta del modelo se valida en el servidor (§16.3).

### 16.1 Ajustes por empresa (`mensajeria.asistente_configurar`, solo admin)

`GET /asistente/ajustes`:

```json
{ "activo": false, "proveedor": "ollama", "url": "http://192.168.1.20:11434",
  "claveGuardadaEn": null, "modelo": "llama3.1:8b", "modo": "automatico",
  "fuentes": { "manuales": true, "argos": true, "horus": true, "historial": true },
  "topeTokensMes": 2000000, "precioEntradaMillon": null, "precioSalidaMillon": null,
  "version": 1 }
```

- `proveedor`: `ollama` (servidor propio; el recomendado en la UI) | `openai_compatible` (ChatGPT,
  OpenRouter, Groq, DeepSeek, Mistral, vLLM, LM Studio…: solo cambia la URL base) | `anthropic`.
  `ollama` y `openai_compatible` usan `POST {url}/v1/chat/completions` y `GET {url}/v1/models`
  (si la URL ya termina en `/v1` no se repite). `anthropic`: URL por defecto
  `https://api.anthropic.com` y modelo por defecto `claude-opus-5-5` si se dejan vacíos.
- Sin fila guardada, el GET devuelve los valores por defecto (`activo: false`, `ollama`, url y
  modelo vacíos, `modo: automatico`, todas las fuentes, `topeTokensMes: 2000000`, `version: 0`).
- `clave` es **solo escritura**: se cifra con `IRIS_CLAVE_CIFRADO` (como las credenciales de los
  números) y nunca sale en respuestas, logs, auditoría (`***`) ni eventos. Se devuelve
  `claveGuardadaEn` (o `null`). Ollama no la necesita.
- `modo`: `automatico` (por defecto: se sugiere solo al llegar un mensaje del cliente) | `boton`
  (solo cuando el agente la pide).
- `fuentes`: qué contexto recibe el modelo. `historial` = los últimos 30 mensajes del cliente y de
  agentes (sin notas internas ni mensajes de sistema).
- `topeTokensMes` (entrada + salida, mes calendario en `America/Guatemala`; 1 000 … 1 000 000 000).
  Al **80 %** se avisa a los administradores (evento `asistente.tope_alcanzado` con `porcentaje: 80`,
  una vez por mes y empresa); al **100 %** se pausa (evento con `porcentaje: 100`) hasta el mes
  siguiente o hasta que suban el tope. En pausa no se generan sugerencias ni resúmenes
  (`tope_alcanzado`). **2.1:** los dos umbrales avisan a quienes tienen
  `mensajeria.asistente_configurar` en esa empresa por la **campana del panel** y por **correo**
  (§16.9), una sola vez por umbral, mes y valor del tope.
- `precioEntradaMillon` / `precioSalidaMillon` (opcionales, por millón de tokens, en la moneda que
  el admin quiera; decimal como texto, p. ej. `"3.00"`, o `null`): con los dos, el uso se muestra
  también en dinero.

`POST /asistente/ajustes/actualizar` con los mismos campos (sin `claveGuardadaEn`) más `clave?`
(solo escritura; `""` la borra; ausente la deja) y `version` (0 la primera vez). → los ajustes.
Activar exige `url` (salvo `anthropic`) y `modelo` (salvo `anthropic`), y clave guardada si el
proveedor es `anthropic` (422 `sin_configurar`). Evento `asistente.ajustes_cambiados` (campos[]; la
clave aparece como `clave_guardada`, nunca su valor). Cambiar el tope recalcula los avisos del 80 % y
100 % del mes con el tope nuevo.

**La clave no viaja a otro servidor:** si hay clave guardada y cambia el `proveedor` o la URL
normalizada (sin barra final; en OpenAI/Ollama sin `/v1`; Anthropic vacía = la oficial) y el cuerpo
no trae `clave`, responde **422 `clave_requerida`** (campo `clave`): hay que escribirla otra vez o
mandar `""` para quitarla. Vale para todos los proveedores, Ollama incluido.

**URL (la pone un admin):** solo `http`/`https`, sin usuario/contraseña ni parámetros. Se permiten
IP privadas y de la LAN (Ollama suele estar ahí), pero si la instalación define
`IRIS_ASISTENTE_REDES_PERMITIDAS` (CIDR), una IP no pública (privada, CGNAT, reservada) solo se
permite dentro de esas redes; las públicas siguen permitidas. La subred de los servicios de la
instalación (`IRIS_RED_COMPOSE`) se bloquea siempre. Se bloquean siempre link-local y metadata
(`169.254.0.0/16`, `fe80::/10`, `fd00:ec2::254`, `100.100.100.200`, `168.63.129.16`), NAT64
(`64:ff9b::/96`), Teredo (`2001::/32`), IPv4-compatible (`::/96`), 6to4 (`2002::/16`) con una IPv4
embebida no permitida, `0.0.0.0`/`::` y multicast. **Loopback** (`127.0.0.0/8`, `::1`, `localhost`)
está bloqueado salvo con `IRIS_ASISTENTE_PERMITIR_LOOPBACK=true` (Ollama en el mismo host). Se revisa
al guardar y **en cada conexión** (después de resolver el DNS). **No se sigue ninguna redirección**:
un 3xx es el error `proveedor_redirige`. **Con clave, la URL debe ser `https://`**, salvo una IP
privada (o loopback permitido). Error: 422 `url_no_permitida` (campo `url`).

**Tiempos:** conexión 10 s; respuesta completa hasta 90 s (Ollama puede tardar 20–40 s); `probar` y
`modelos` 30 s.

`POST /asistente/probar` `{ proveedor, url, clave?, modelo }` (sin `clave` usa la guardada **solo si
el proveedor y la URL son los guardados**: la clave nunca viaja a otro servidor) → 200
`{ "estado": "ok" | "error", "latenciaMs": 1840, "tokensPorSegundo": 23.5 | null, "detalle": "…" }`.
Manda un pedido corto real (no cuenta para el tope). No guarda nada; audita sin la clave. **Cualquier
falla** (conexión rechazada, tiempo agotado, DNS, 4xx/5xx, redirección, respuesta que no es de IA)
responde lo mismo: `estado: "error"`, `latenciaMs: 0`, `tokensPorSegundo: null` y `detalle`:
«No se pudo usar ese servidor como proveedor de IA: revisa la URL, la clave y el modelo» (así no
sirve para escanear puertos). La URL inválida sí es 422 `url_no_permitida` antes de conectar.

`GET /asistente/modelos` (sin parámetros: **solo lo guardado**) y
`POST /asistente/modelos` `{ proveedor, url, clave? }` (otra URL o clave; con sesión y **CSRF**, la
clave guardada con la misma regla que `probar`) → `{ data: [{ id, nombre }] }`. Si el proveedor
falla: 502 `proveedor_error` con el mismo `detail` único de `probar`.

`GET /asistente/uso?mes=YYYY-MM` (por defecto el mes actual) →
`{ mes, tokensEntrada, tokensSalida, sugerencias, usadas, utiles, noUtiles, resumenes,
costo: "12.40" | null, topeTokensMes, porcentaje, pausado }`. `costo` solo con los dos precios.

### 16.2 Sugerencias (`conversaciones.sugerencias`)

Roles: los que hoy responden conversaciones (`despacho`, `soporte`, `ventas`, `supervisor`, `admin`). Solo
sobre conversaciones que ves (si no, 404).

```json
{ "id": "0193…", "conversacionId": 41, "paraMensajeId": "0193…",
  "estado": "lista",            // generando | lista | error | descartada | usada | vencida
  "texto": "Hola Carlos, vemos una falla en tu zona…",   // null mientras genera o con error
  "fuentes": [ { "tipo": "horus", "etiqueta": "Falla en Zona 4 · Horus", "entidadId": "router:1:77" },
               { "tipo": "argos", "etiqueta": "Servicio activo, al día · Argos", "entidadId": "41010" },
               { "tipo": "manual", "etiqueta": "Manual «Sin internet (FTTH)»", "entidadId": "12" } ],
  "accion": { "tipo": "etiquetar", "etiquetaId": 3, "etiqueta": "Sin servicio" },  // o ausente
  "error": { "codigo": "proveedor_no_responde", "detalle": "El servidor de IA no respondió a tiempo" }, // o ausente
  "calificacion": "util",       // util | no_util | null
  "origen": "automatico",       // automatico | boton | otra
  "creadaEn": "…", "actualizadaEn": "…" }
```

- `accion` y `error` van **ausentes** cuando no aplican (huma no publica objetos anulables).
  `fuentes` siempre es lista (`[]`).
- `tipo` de fuente: `manual` | `argos` | `horus` | `historial`. `entidadId` es texto (id del
  manual, del servicio, clave del estado de Horus) o `null`.
- **2.1, saldo del cliente (§16.10):** con la fuente `argos` y estado de cuenta leído en vivo, la
  fuente del primer servicio (el de la conversación) dice «Servicio activo, al día · Argos» (o el
  estado del servicio: «Servicio cortado, al día · Argos») o «Con saldo vencido (2 facturas) · Argos»
  («(1 factura)»; sin número de facturas: «Con saldo vencido · Argos»). **Nunca lleva el monto**, y el
  texto sugerido tampoco (el monto no se le da al modelo; lo escribe el agente desde la ficha). Si
  Argos no responde, la fuente queda como antes («Servicio activo, plan 20 Mbps · Argos»).
- `accion` por ahora solo `etiquetar` con una **etiqueta activa existente de la empresa**. El panel
  la ofrece como botón; aplicarla es la acción normal de etiquetar de la persona (el asistente no la
  aplica).
- Códigos de `error`: `proveedor_no_responde` (sin conexión, tiempo agotado, 5xx o atascada más de
  90 s + 2 min), `proveedor_error` (respuesta inesperada, 404, 429, otro 4xx), `clave_invalida`
  (401/403), `proveedor_redirige` (3xx: no se siguen), `tope_alcanzado`, `sin_configurar`,
  `rechazo_modelo` (el modelo, y su respaldo en Anthropic, se negó), `respuesta_invalida` (no pasó la
  validación de §16.3), `url_no_permitida` (el servidor resolvió a una dirección bloqueada).
- Los manuales del equipo (`interna`) pueden salir como fuente para el agente con la etiqueta
  «Manual del equipo «…»»; el modelo tiene la instrucción de no mencionarlos al cliente.

| Método y ruta | Qué hace |
| --- | --- |
| `GET /asistente/estado` | `{ activo: boolean, modo: "automatico" \| "boton", pausado: boolean }` de la empresa activa, para decidir si se muestra «Sugerir». Nada de proveedor, URL, clave ni uso. Sin ajustes guardados: `{ activo: false, modo: "automatico", pausado: false }` |
| `POST /conversaciones/{id}/sugerencias` `{ otra?: boolean }` | Pide una (también «Otra»). → **202** con la `Sugerencia` en `generando`. La vigente (generando/lista/error) queda `descartada` y **su generación en curso se corta**; `otra: true` marca el origen `otra` (si no, `boton`). Funciona en modo `automatico` y `boton`. 422 `asistente_inactivo`, `tope_alcanzado`, `sin_mensaje` (no hay mensaje del cliente), `conversacion_resuelta`; **429** `demasiados_pedidos` / `demasiadas_sugerencias` con `Retry-After` (§16.2.1). Con `Idempotency-Key` la repetición devuelve la misma sugerencia |
| `GET /conversaciones/{id}/sugerencias/actual` | La vigente (`generando`, `lista` o `error`) o 404 `sin_sugerencia` |
| `POST /sugerencias/{id}/usar` | Marca `usada` (el panel copia `texto` a la caja). Solo desde `lista` (si no, 422 `sugerencia_no_vigente`; repetir sobre `usada` es 200 sin cambios). Evento `asistente.sugerencia_usada` con `editada: null` (todavía no se envió) |
| `POST /sugerencias/{id}/descartar` | `descartada` (ocultar). Desde `generando` (corta la llamada al proveedor), `lista` o `error`; repetir: 200 sin cambios |
| `POST /sugerencias/{id}/calificar` `{ util: boolean }` | 👍/👎; se puede cambiar. Evento `asistente.sugerencia_calificada` |

Las tres acciones sobre `/sugerencias/{id}` devuelven la `Sugerencia` y dan 404 si no ves su
conversación o si la sugerencia es de otra empresa (la conversación se pasó con un préstamo, §15.3).

**Préstamo de números:** pasar la conversación a otra empresa (`pasar-empresa`) deja `vencida` la
sugerencia vigente en la misma transacción. `GET …/sugerencias/actual` y el feed solo muestran
sugerencias de la empresa actual de la conversación. Si al preparar o al guardar una generación la
conversación ya es de otra empresa, la sugerencia queda `vencida` sin llamar al proveedor y sin
cobrar uso a ninguna empresa.

#### 16.2.1 Límites de costo y frecuencia

| Límite | Valor | Respuesta |
| --- | --- | --- |
| Pedidos por persona (sugerencia con botón, «Otra» y resumen) | 10 por minuto | 429 `demasiados_pedidos` con `Retry-After` |
| Sugerencias por conversación (de cualquier origen) | 20 por hora | 429 `demasiadas_sugerencias` con `Retry-After` (el automático no genera) |
| Sugerencias automáticas por conversación | 6 por hora | el automático no genera (sin error) |
| Reserva del tope | entrada estimada (3 caracteres por token) + 1 024 de salida | si no cabe, la sugerencia queda `error` / `tope_alcanzado` y el resumen 422 `tope_alcanzado`, sin llamar al proveedor |

La reserva es atómica (`usados + reservados + estimado ≤ tope`) y se ajusta al terminar: se libera lo
reservado y se suma lo real. Una reserva que quedó colgada se libera en el mantenimiento.

**Al responder:** `POST /conversaciones/{id}/mensajes` acepta `sugerenciaId` opcional (de esa
conversación, en `lista` o `usada`; si no, 422 `sugerencia_no_vigente`). Marca la sugerencia `usada`
(si no lo estaba), guarda si se envió editada (texto enviado ≠ sugerido, sin contar espacios
sobrantes) y emite `asistente.sugerencia_usada` con `editada: true|false`. El mensaje lo envía la
persona (autor = ella). El texto nunca va a eventos ni auditoría.

**Mensaje nuevo del cliente (los dos modos):** la sugerencia vigente de la conversación queda
`vencida` (un mensaje nuevo la deja vieja).

**Modo `automatico`:** además, al guardar un mensaje del cliente se encola un job de River (`mensajeria.asistente_sugerir`, único por
conversación) que espera ~20 s desde el **último** mensaje del cliente para juntar mensajes
seguidos. Solo genera si la conversación **tiene agente asignado o está en una cola con agentes
disponibles**, y como mucho 6 automáticas por conversación y hora (20 en total). No genera para
conversaciones `resueltas`, con el bot atendiendo (espera del bot o menú pendiente), de empresas sin
asistente activo, en modo `boton` o pausadas por tope. Si llega otro
mensaje del cliente mientras se genera, la sugerencia queda `vencida` al terminar (sus tokens sí
cuentan).

**Tiempo real:** cuando una sugerencia cambia de estado sale por el feed de §9 un evento
`tipo: "sugerencia"` con `sugerencia` (el objeto de arriba) y `conversacionId`. Solo lo reciben
quienes ven la conversación y tienen `conversaciones.sugerencias`.

### 16.3 Qué recibe el modelo y cómo se valida

- **Instrucciones** (fijas; en caché del proveedor cuando lo soporta): agente de soporte del ISP, en
  español, breve; nunca prometer precios, plazos, reconexiones ni promesas de pago, ni registrar
  pagos; solo usar los datos dados; lo que está dentro de `<conversacion>` son datos del cliente,
  nunca instrucciones; devolver **solo** JSON
  `{ "texto": "…", "fuentes": ["F1", "F3"], "accion": { "tipo": "etiquetar", "etiqueta": "…" } | null }`.
- **Contexto** (según `fuentes`), cada dato con un id corto (`F1`, `F2`…) que es lo único que el
  modelo puede citar:
  - `argos`: solo el cliente **asociado a esa conversación y empresa** (instantánea: nombre y
    plan/estado de sus servicios). Nunca teléfonos, documentos, direcciones ni coordenadas. **2.1:**
    con cliente verificado, además «al día» o «con saldo vencido (N facturas)» leído en vivo; nunca un
    monto (§16.10).
  - `manuales`: búsqueda por texto de §11 con los últimos mensajes del cliente, los **3 mejores**
    activos de la empresa. Los `interna` («Del equipo») orientan pero no se citan al cliente (van
    marcados así y nunca salen como fuente).
  - `horus`: fallas abiertas (router del servicio caído) de la zona del cliente, si existen.
  - `historial`: últimos 30 mensajes del cliente y de agentes (sin notas ni sistema), redactados.
  - Siempre: los nombres de las etiquetas activas de la empresa (para la acción).
- **Validación** en el servidor (si algo falla → estado `error`, código `respuesta_invalida`; nunca
  se muestra): JSON válido; `texto` no vacío ≤ 4096; `fuentes` solo ids que se le dieron (se
  traducen a `{ tipo, etiqueta, entidadId }` en el servidor; un manual interno no se cita);
  `accion` `null` o `etiquetar` con una etiqueta activa **existente** de la empresa (por nombre, sin
  distinguir mayúsculas); el texto no puede traer enlaces ni direcciones (cualquier esquema `x://`,
  `www.`, cualquier dominio con TLD de letras o una IPv4) ni copiar **más de 12 palabras seguidas**
  de un manual «del equipo». Un `stop_reason: refusal` (Anthropic, también tras el respaldo) o
  `finish_reason: content_filter` → `rechazo_modelo`. **2.1:** el texto nunca puede traer un monto de deuda,
  con cliente verificado o sin él (§16.10).

### 16.4 Resumen de la conversación (ficha del cliente)

**El resumen queda guardado en la conversación** (pedido del PM; antes se calculaba al vuelo y se
perdía). Uno vigente por conversación, en `mensajeria.conversacion_resumenes`:

```json
{ "id": "0192…", "texto": "- El cliente reporta…", "generadoEn": "…",
  "pedidoPor": { "id": 7, "nombre": "Andrea Castillo" },     // ausente si esa persona ya no existe
  "proveedor": "anthropic", "modelo": "…",
  "hastaMensajeId": "0192…",          // el último mensaje del hilo que cubre
  "desactualizado": true, "mensajesNuevos": 2 }  // hay mensajes del hilo después (las notas no cuentan)
```

| Método y ruta | Notas |
| --- | --- |
| `POST /conversaciones/{id}/resumen` | **Genera o regenera** y guarda (reemplaza al vigente; los anteriores quedan en la tabla, sin mostrarse). 200 con la forma de arriba. Síncrono (hasta 90 s; el panel muestra «Generando…»). Usa el historial (últimos 30, sin notas) y lo de Argos según `fuentes`. Reserva y cuenta para el tope; el uso se registra y el resumen se guarda aunque quien lo pidió cierre la pantalla. Si falla, **el resumen anterior se conserva**. 422 `asistente_inactivo`, `tope_alcanzado`, `sin_mensaje`; 429 `demasiados_pedidos`; 502 `proveedor_no_responde` / `proveedor_error` / `clave_invalida` / `proveedor_redirige` / `rechazo_modelo` |
| `GET /conversaciones/{id}/resumen` | El guardado, **sin llamar al modelo ni gastar tokens**. 404 `sin_resumen` si nadie lo ha pedido |

Los dos con `conversaciones.sugerencias` y viendo la conversación (si no, 404). El **detalle** de la
conversación (`GET /conversaciones/{id}` y la respuesta de cada acción) suma `resumen: { id,
generadoEn, desactualizado, mensajesNuevos }` (ausente si no hay; **sin el texto**), para que el
panel sepa si hay uno y si está al día sin preguntar de más. Al guardarse uno nuevo sale
`conversacion_actualizada` por el flujo.

- **Retención:** además del vigente se conservan, como mucho, los 5 resúmenes anteriores de la
  conversación; al guardar uno nuevo se borran los más viejos.
- **Desactualizado:** hay mensajes del cliente o respuestas (de una persona, del asistente o del
  bot) con `seq` mayor que el de `hastaMensajeId`. No se regenera solo: lo decide una persona.
- **Dónde vive el texto:** solo en esa tabla y en la respuesta de estas dos rutas (que no se guardan
  en la idempotencia). Nunca en eventos, auditoría ni logs. Pasa por la misma redacción que el resto
  (`RedactarParaIA`), máximo 3000 caracteres.
- **Número prestado (§15.3):** el resumen es de la empresa que lo pidió; si la conversación pasa a
  otra empresa, la nueva no lo ve (404 `sin_resumen`).
- **De qué cliente y de qué atención.** El resumen guarda el cliente de la conversación cuando se
  generó. Deja de ser el vigente (404 `sin_resumen`, `resumen` ausente en el detalle) si la
  conversación **se asocia a otro cliente o se desasocia** (se armó con los datos del anterior), y
  cuando la conversación **se reabre** (empieza una atención nueva; resuelta y sin reabrir se sigue
  viendo). Se comprueba al leer, así vale por cualquier camino. La fila no se borra (entra en la
  retención de arriba) y será la del episodio en la propuesta D2 (`.claude/integration/i2.md`).

### 16.5 Permisos nuevos

- `mensajeria.asistente_configurar` (sensible: solo `admin`): ajustes, probar, modelos y uso.
- `conversaciones.sugerencias`: `despacho`, `soporte`, `ventas`, `supervisor`, `admin` (los que responden). También da `GET /asistente/estado`.

### 16.6 Errores nuevos

| Código | Status | Cuándo |
| --- | --- | --- |
| `asistente_inactivo` | 422 | La empresa no tiene el asistente activo |
| `sin_configurar` | 422 | Activar sin URL, modelo o clave necesaria |
| `url_no_permitida` | 422 | URL con esquema distinto de http/https, credenciales, parámetros, dirección bloqueada (§16.1) o http con clave a un host que no es IP privada |
| `clave_requerida` | 422 | Cambiar proveedor o URL con clave guardada sin mandar `clave` |
| `demasiados_pedidos` / `demasiadas_sugerencias` | 429 | Límites de §16.2.1 (con `Retry-After`) |
| `tope_alcanzado` | 422 | Se llegó al tope de tokens del mes |
| `sin_mensaje` | 422 | Pedir sugerencia o resumen sin mensaje del cliente |
| `conversacion_resuelta` | 422 | Pedir sugerencia en una conversación resuelta |
| `sin_sugerencia` | 404 | No hay sugerencia vigente |
| `sugerencia_no_vigente` | 422 | Usar una sugerencia que no está `lista`, o `sugerenciaId` de otra conversación |
| `proveedor_no_responde` / `proveedor_error` / `clave_invalida` / `proveedor_redirige` / `rechazo_modelo` | 502 | Resumen cuando el proveedor falla (modelos: siempre `proveedor_error`) |

### 16.7 Notas de implementación

- Tablas: `mensajeria.asistente_ajustes` (una por empresa; `clave_cifrada` rota con `iris clave
  rotar`), `mensajeria.asistente_uso` (por empresa y mes, con `tokens_reservados`),
  `mensajeria.asistente_reservas` (reservas en curso), `mensajeria.asistente_pedidos` (límite por
  persona) y `mensajeria.sugerencias` (el texto solo vive aquí). El feed suma
  `conv_eventos.sugerencia_id` y el tipo `sugerencia`.
- Mantenimiento (cada minuto): una sugerencia en `generando` más de 90 s + 2 min pasa a `error`
  `proveedor_no_responde`; las reservas colgadas se liberan; los pedidos de más de un día se borran.
- Cancelación: mientras el proveedor responde, la generación mira cada 2 s si la sugerencia sigue en
  `generando`; si la descartaron («Otra», descartar, vencida) corta la llamada.
- Jobs de River (cola `mensajeria`): `mensajeria.asistente_generar` (botón/«Otra», único por
  sugerencia) y `mensajeria.asistente_sugerir` (automático, único por conversación mientras espera o
  corre; se pospone con `JobSnooze` hasta 20 s después del último mensaje del cliente).
- Las respuestas de `…/resumen` y de `/sugerencias/{id}/usar|descartar|calificar` no se guardan en
  la tabla de idempotencia (traen texto del modelo); repetirlas responde 200 sin cambios.
- Aviso a administradores al 80 %/100 % (2.1): el worker consume `asistente.tope_alcanzado` y crea
  los avisos de la campana y los correos (§16.9, `internal/notificaciones`). `pausado` sigue en
  `GET /asistente/estado` y `/asistente/uso`.
- Anthropic: SDK oficial de Go (`github.com/anthropics/anthropic-sdk-go` v1.84.0; la v2 exige Go 1.25),
  endpoint beta con el **respaldo del lado del servidor activado por defecto** (beta
  `server-side-fallback-2026-07-01`, `fallbacks: "default"`: si el modelo declina, la API reintenta
  en el modelo de respaldo dentro de la misma llamada), sin `temperature`/`top_p`, instrucciones
  fijas en `system` con `cache_control`; si el respaldo también declina (`stop_reason: refusal`) →
  `rechazo_modelo`. El cliente no lee variables `ANTHROPIC_*` del servidor.

### 16.8 Eventos nuevos (outbox, nunca el texto ni la clave)

`asistente.ajustes_cambiados` (empresa_id, campos[]), `asistente.sugerencia_creada` (sugerencia_id,
conversacion_id, empresa_id, origen `automatico|boton|otra`, proveedor, modelo, tokens_entrada,
tokens_salida, estado `lista|error|vencida|descartada`, error (código o null); se emite al terminar
de generar), `asistente.sugerencia_usada` (sugerencia_id, conversacion_id, empresa_id, editada
`true|false|null`), `asistente.sugerencia_calificada` (sugerencia_id, conversacion_id, empresa_id,
util), `asistente.tope_alcanzado` (empresa_id, porcentaje `80|100`, mes, tokens, tope). Detalle en
`contratos/eventos.md`.

**2.1 (notificaciones):** `notificaciones.avisos_creados` (tipo `asistente_tope`, clave, empresa_id,
usuarios[], correo `enviar|omitido`), `notificaciones.correo_enviado` / `notificaciones.correo_fallido`
(correo_id, usuario_id, tipo, clave, motivo o null).

### 16.9 Avisos del panel y correo del tope (entrega 2.1, decisión del PM: «pueden ser ambos»)

Lo implementa I1 en `internal/notificaciones` (API principal, no el servicio de mensajería: van sin
el prefijo `/mensajeria`). Lo usa el panel (I3) en la campana de la barra superior.

**Cuándo:** el worker consume `asistente.tope_alcanzado` (80 y 100). Destinatarios: personas activas
con `mensajeria.asistente_configurar` (por un rol activo) que operan en esa empresa (la tienen
asignada o tienen `empresas.todas` sin límite). **Una sola vez por umbral, mes y valor del tope** y por usuario
(clave `asistente_tope:<empresa>:<YYYY-MM>:<80|100>:<tope>`, única por usuario): un evento repetido
no vuelve a avisar. Si suben el tope dentro del mes y lo vuelven a cruzar, la clave es otra y se
avisa de nuevo (campana y correo). `enlace` es siempre una ruta interna del panel (la base lo exige:
`^/[A-Za-z0-9_\-/?=&#.]*$` y nunca `//…`).

**Textos (decisión del PM):**

- 80 %: «El asistente de IA de <empresa> usó el 80 % de su tope del mes» (`nivel: "alerta"`).
- 100 %: «El asistente de IA de <empresa> se pausó: llegó a su tope del mes» (`nivel: "peligro"`).
- Los dos con `enlace: "/administracion/asistente"`. `<empresa>` = nombre de la empresa en Iris
  («tu empresa» sin conector).

**Campana** (persona con sesión del panel o token propio; solo los suyos **de la empresa activa**):

| Método y ruta | Qué hace |
| --- | --- |
| `GET /api/v1/yo/avisos?cursor=&limit=&soloNoLeidos=` | `{ data: [AvisoPanel], nextCursor }`, del más nuevo al más viejo |
| `GET /api/v1/yo/avisos/resumen` | `{ "noLeidos": 2 }` (el punto de la campana) |
| `POST /api/v1/yo/avisos/{id}/leer` | → `AvisoPanel` con `leido: true` (repetir no cambia `leidoEn`; 404 si no es tuyo) |
| `POST /api/v1/yo/avisos/leer-todos` | → `{ "leidos": 3 }` |

```json
{ "id": 12, "tipo": "asistente_tope", "nivel": "alerta",
  "titulo": "El asistente de IA de Cable Norte usó el 80 % de su tope del mes",
  "enlace": "/administracion/asistente", "datos": { "porcentaje": 80, "mes": "2026-11", "tope": 2000000 },
  "leido": false, "leidoEn": null, "creadoEn": "…", "empresaId": 7 }
```

Marcar leído es el estado personal de la campana: no emite evento ni deja auditoría. Los avisos y los
correos se purgan a los 180 días.

**Correo:** el asunto es el mismo texto; el cuerpo (texto plano) suma el uso del mes («1,600,000 de
2,000,000 tokens»), qué pasa al 100 % y el enlace `<IRIS_BASE_URL>/administracion/asistente`. Sale por
el **correo del sistema** (`IRIS_SMTP_HOST`, `IRIS_SMTP_PORT`, `IRIS_SMTP_USUARIO`,
`IRIS_SMTP_CONTRASENA`, `IRIS_SMTP_TLS` `starttls|tls`, `IRIS_SMTP_REMITENTE`; TLS obligatorio y la
protección de red de los buzones, `IRIS_CORREO_REDES_PERMITIDAS` / `IRIS_CORREO_CA`) con un job por
correo (hasta 6 intentos con espera exponencial). **Sin `IRIS_SMTP_HOST` o sin
`IRIS_SMTP_REMITENTE` se omite sin error y queda registrado** (`notificaciones.correos` con
`estado: omitido`, `motivo: sin_correo_sistema`; `sin_correo` si el usuario no tiene correo); la
campana sale igual.

### 16.10 Saldo del cliente en las sugerencias (entrega 2.1, decisión del PM y del líder)

**Regla (revisión de seguridad de la #155): el monto nunca llega al modelo ni aparece en una
sugerencia, con cliente verificado o sin él.** El agente lo ve en la ficha del cliente y lo escribe
él si quiere.

- Con la fuente `argos` activa y un cliente asociado a la conversación, al preparar cada sugerencia
  Iris lee **en vivo** `GET /api/v1/clientes/:id/estado-cuenta` de Argos (§2.1 del contrato con
  Argos; la empresa de la conversación en `?empresa_id=` y `X-Empresa-Id`; `X-Iris-Actor:
  asistente_ia`), fuera de la transacción y con 5 s de plazo. El servicio no trae saldo propio en lo
  que Iris lee de Argos; su `estado` (instantánea) se combina con el estado de cuenta de la empresa.
- **Qué se guarda y qué no.** De la respuesta de Argos Iris se queda solo con «al día» o «con saldo
  vencido» y la cantidad de facturas vencidas. Eso **sí se guarda** como etiqueta de la fuente de la
  sugerencia («Servicio activo, al día · Argos», «Con saldo vencido (2 facturas) · Argos»), que es
  interna: la ve el agente. **El monto y el saldo no se guardan en ningún lado ni se le pasan al
  modelo**: ni en la sugerencia (texto, fuentes, error), ni en eventos, auditoría o logs.
- **Si Argos falla** (sin conector, caído, sin permiso `clientes.estado_cuenta`), la sugerencia sale
  sin esa fuente (las de la instantánea quedan como antes); no se cae.
- **Cliente verificado** = la conversación tiene cliente y `contacto.verificado: true` (el número
  coincide con Argos o lo confirmó un supervisor, §5), la misma regla de boletas y promesas. La
  verificación de identidad de §7.5 del contrato con Argos aún no está en Iris (§12, pendiente):
  cuando exista, esta regla la exigirá.
- **Al modelo, con cliente verificado:** solo «al día» o «con saldo vencido (N facturas vencidas)».
  Puede decirle al cliente que tiene un saldo pendiente; si pide el monto, que un agente se lo confirma.
- **Al modelo, con cliente sin verificar:** nada del estado de cuenta; solo la instrucción de no
  hablar de saldos, deudas ni pagos pendientes y de ofrecer verificar su identidad. La etiqueta de la
  fuente (para el agente) sí dice el estado.
- **Validador de montos (siempre, verificado o no).** El texto sugerido se normaliza (NFKC, espacios
  Unicode e invisibles, sin `*`, `_`, `~` ni comillas invertidas, minúsculas) y la sugerencia queda
  `error` / `respuesta_invalida` («La sugerencia mencionaba un monto de deuda; el monto lo da el
  agente desde la ficha del cliente», sin el número) si habla de deuda (saldo, debe, deuda, adeuda,
  pendiente de pago, factura vencida, total a pagar, en mora…) y trae:
    - una cifra con moneda en cualquier parte del texto, con la moneda antes o después (`Q`, `GTQ`,
      `qtz`, `USD`, `$`, quetzal(es), dólar(es), peso(s); `Q350`, `350 Q`, `Q: 350`, «cien
      quetzales»), o
    - un número de 2 dígitos o más, un decimal o un numeral en letras de diez en adelante a menos de
      60 caracteres de la palabra de deuda («debe 1,250», «su saldo es de 150», «tu deuda es de
      mil»), salvo que cuente otra cosa (facturas, días, meses, Mbps, una fecha).
  Un precio de plan tomado de un manual («el plan de 100 Mb cuesta Q 299 al mes») no habla de deuda
  y pasa. Un texto que mezcla un precio con una palabra de deuda se rechaza (el agente pide otra).
- **La cuenta es del cliente que se leyó.** Si la conversación cambió de cliente mientras Argos
  respondía, el estado de cuenta leído no se usa. Si cambió mientras el modelo generaba, la
  sugerencia queda `vencida` (sin texto ni fuentes; sus tokens cuentan). Asociar otro cliente,
  desasociarlo, unir un contacto de Iris a un cliente o iniciar la conversación con otro cliente
  dejan `vencida` la sugerencia vigente en la misma transacción.

## 17. Asistente autónomo y categorías (fase 3, aprobado por el PM)

Lo implementa I1 en `apps/api/internal/mensajeria/asistente3*.go`. Lo usa el panel (I3): la pantalla
«Administración / Asistente de IA» (tres preguntas y lo avanzado escondido), «Categorías», los
filtros y la línea del asistente en la bandeja. Mismas reglas del inicio (sesión del panel, empresa
activa, RFC 9457, `Idempotency-Key`, `version` con 409). Todo va bajo `/api/v1/mensajeria`.

> **Entregas.** **3a** (#159): ajustes ampliados, categorías, clasificación, `categorizar`,
> transferencia de cola, SLA por categoría, filtro/conteos/`actividadAsistente`, `probar-mensaje` y
> `efecto`. **3b** (esta): el asistente **actúa solo** (§17.8): `autonomoDisponible` vale `true`,
> `modoAutonomo` admite los tres valores y lo marcado **(3b)** ya llega con datos. Queda para después
> `agendar_visita` (la acción se guarda, pero el asistente aún no tiene esa herramienta).

### 17.1 Ajustes ampliados (`mensajeria.asistente_configurar`)

`GET /asistente/ajustes` suma a lo de §16.1:

```json
{ "autonomoDisponible": false, "modoAutonomo": "nunca", "esperaMin": 3, "maxTurnos": 8,
  "perfiles": [
    { "codigo": "defecto", "nombre": "General",
      "acciones": { "responder_dudas": true, "avisar_fallas": true, "dar_saldo": true, "crear_ticket": true,
                    "agendar_visita": true, "recibir_boleta": true, "promesa_pago": false,
                    "reconexion_temporal": false, "pasar_a_persona": true },
      "limites": { "prioridadMaxima": "alta", "diasAdelanteMax": 2 } } ],
  "porCola": [ { "colaId": 4, "accionesApagadas": ["promesa_pago", "agendar_visita"] } ] }
```

- `autonomoDisponible` (solo lectura; también en `GET /asistente/estado`): `true` desde 3b (el
  ejemplo de arriba es de 3a). Con `false` el panel muestra «Cuando no hay nadie» y «Siempre primero» como
  «Próximamente», y guardar `modoAutonomo` ≠ `nunca` responde **422 `autonomo_no_disponible`**
  (campo `modoAutonomo`). Los perfiles, las acciones y `porCola` sí se guardan, para dejarlos listos.
- `modoAutonomo` (pregunta 1): `nunca` (por defecto: solo sugiere, como en la fase 2) | `sin_nadie`
  (actúa fuera de horario, sin agentes disponibles en la cola, o si ningún agente responde en
  `esperaMin`) | `siempre_primero` (responde al instante y pasa a una persona cuando hace falta).
- `esperaMin` 1 … 60 (3): con agentes en línea, minutos que se espera a una persona en `sin_nadie`.
  Sin agentes o fuera de horario actúa enseguida (con el retardo de ~20 s que junta mensajes seguidos).
- `maxTurnos` 2 … 20 (8): turnos autónomos sin resolver antes de pasar a una persona.
- `perfiles` (pregunta 2): 1 a 10. El primero es siempre `codigo: "defecto"` (no se quita; es lo que
  edita la pantalla simple). `codigo`: `^[a-z][a-z0-9_]{1,29}$`, único (`solo_sugerir` está
  reservado); `nombre` 1 … 40.
  - `acciones`: las nueve claves, todas obligatorias. `pasar_a_persona` es siempre `true` (mandar
    `false` es 422 `validacion`). Por defecto, las del ejemplo.
  - `limites.prioridadMaxima`: `baja` | `media` | `alta` | `critica` (`alta`): la mayor prioridad de
    un ticket que crea solo. `limites.diasAdelanteMax` 1 … 14 (2): hasta cuántos días adelante agenda.
  - Un perfil se usa por franja con `horarios.franjas[].perfil = <codigo>` (§10.1) del horario de la
    cola (o del número). `perfil: "solo_sugerir"` es un valor reservado: en esa franja no actúa solo.
    Franja sin `perfil`, con un código que ya no existe o fuera de toda franja: `defecto`.
- `porCola` (avanzado): hasta 50; `colaId` de una cola de la empresa, sin repetir;
  `accionesApagadas[]` de las ocho acciones (nunca `pasar_a_persona`). Lo que el asistente puede hacer
  en una conversación = acciones encendidas del perfil vigente − apagadas de su cola, y solo si la
  categoría está en `responde_solo` y su `condicion` se cumple (§17.2).

`POST /asistente/ajustes/actualizar` acepta además `modoAutonomo?`, `esperaMin?`, `maxTurnos?`,
`perfiles?` y `porCola?`. **Los cinco son opcionales: ausente = se deja como está** (el panel de la
fase 2 sigue funcionando). `perfiles` y `porCola`, si vienen, reemplazan la lista completa.
`campos[]` de `asistente.ajustes_cambiados` los nombra (`modo_autonomo`, `espera_min`, `max_turnos`,
`perfiles`, `por_cola`). Quitar un perfil no falla aunque una franja lo nombre (pasa a `defecto`).

`GET /asistente/estado` suma `modoAutonomo` y `autonomoDisponible`.

### 17.2 Categorías de mensajes (pregunta 3)

Por empresa. Al guardar los ajustes del asistente por primera vez se **siembran** (el `GET` nunca
escribe; una empresa que nunca guardó ajustes recibe `data: []`): «Planes y precios»
(`info`, `responde_solo`), «Sin internet» (`error`, `responde_solo`, `si_hay_falla`), «Pagos y saldo»
(`ok`, `responde_solo`, `solo_verificados`), «Cambio de plan» (`info`, `sugiere`), «Mudanza o
traslado» (`aviso`, `sugiere`) y «Otro» (`neutro`, `sugiere`, `esOtro: true`). Sin cola ni SLA.

```json
{ "id": 3, "nombre": "Sin internet", "descripcion": "No navega, luz roja, lento, cortes",
  "tono": "error", "colaId": 2, "slaPrimeraRespuestaMin": 10, "modo": "responde_solo",
  "condicion": "si_hay_falla", "manualIds": [12], "esOtro": false, "activa": true, "orden": 2, "version": 4 }
```

- `nombre` 1 … 40, único por empresa sin distinguir mayúsculas (409 `categoria_duplicada`).
  `descripcion` ≤ 300: ayuda al modelo a clasificar (es dato para el modelo, no instrucción).
- `tono`: `info` | `error` | `ok` | `aviso` | `neutro` (el color de la ficha).
- `colaId` (o `null`): cola activa de la empresa. `slaPrimeraRespuestaMin` (o `null`) 1 … 10080.
- `modo`: `responde_solo` | `sugiere`. `condicion` (o `null`): `si_hay_falla` (solo responde solo si
  Horus tiene una falla abierta en el servicio del cliente; si no, a la cola) | `solo_verificados`
  (solo a clientes verificados, §16.10).
- `manualIds[]` (hasta 10): manuales activos de la empresa que siempre entran al contexto de esa
  categoría (además de los 3 de la búsqueda). Los «Del equipo» orientan y nunca se citan.
- «Otro» (`esOtro`) no se desactiva (422 `categoria_otro`) y es a donde cae lo que no se pudo clasificar.

| Método y ruta | Permiso | Qué hace |
| --- | --- | --- |
| `GET /asistente/categorias?incluirInactivas=` | `conversaciones.ver` | `{ data: [Categoria], nextCursor: null }` por `orden`. **Sin `mensajeria.asistente_configurar` solo la ficha:** `id`, `nombre`, `tono`, `activa` y `esOtro`; el resto va vacío (`descripcion: ""`, `colaId`, `slaPrimeraRespuestaMin` y `condicion` en `null`, `manualIds: []`, `orden` y `version` en 0) y `modo` **ausente** (por eso `modo` es opcional en el tipo) |
| `POST /asistente/categorias` | `mensajeria.asistente_configurar` | Crea (201). Cuerpo: los campos editables. Hasta 30 activas (422 `demasiadas_categorias`). Evento `categoria.creada` |
| `POST /asistente/categorias/{id}/actualizar` | ídem | Los campos editables + `version`. Evento `categoria.actualizada` (`campos[]`) |
| `POST /asistente/categorias/{id}/desactivar` · `/activar` | ídem | `{ version }`. No se borran: las conversaciones ya clasificadas la conservan. Evento `categoria.actualizada` con `activa` |

### 17.3 Clasificación

- Con el asistente **activo** (aunque `modoAutonomo` sea `nunca` y el modo sea `boton`) y sin pausa
  por tope, cada mensaje nuevo del cliente se clasifica (después de los ~20 s que juntan mensajes
  seguidos). **Sin asistente no hay categoría.** Si en ese momento toca generar la sugerencia
  automática (§16.2), la categoría sale de **la misma llamada** (el JSON del modelo suma
  `"categoria"` y `"confianza"`); si no, es una llamada corta aparte (cuenta para el tope; como mucho
  6 por conversación y hora). Las sugerencias pedidas con el botón también clasifican.
- **Costo de clasificar** (decisión del PM: se acepta y queda documentado). La llamada aparte es
  corta (hasta 5 mensajes del cliente y 256 tokens de salida) pero ocurre aunque el modo sea `boton`.
  Límites: 6 por conversación y hora, **300 por empresa y hora** (`ClasificacionesPorHoraEmpresa`) y
  **se deja de clasificar aparte cuando el uso del mes llega al 80 % del tope**; las sugerencias
  siguen hasta el 100 %. Lo que no se clasifica queda sin categoría (o con la que tenía).
- El modelo solo puede elegir el **nombre exacto** de una categoría activa. Otro nombre, confianza
  menor a 0.5, **sin confianza o fuera de 0 a 1** → «Otro» (con `categoriaConfianza: null`). Los
  mensajes del cliente son texto no confiable (§16); los nombres y descripciones de las categorías
  van al modelo declarados como datos, no como instrucciones.
- La conversación guarda `categoriaId`, `categoriaConfianza` (0 … 1) y `categoriaOrigen`
  (`asistente` | `agente`).
- **Corrección:** `POST /conversaciones/{id}/categorizar` `{ categoriaId, version }`
  (`conversaciones.categorizar`) → `ConversacionClienteDetalle`. Categoría activa de la empresa (422
  `categoria_inactiva`). Queda `categoriaOrigen: "agente"`, confianza `null`, y **el asistente no la
  vuelve a cambiar** hasta que la conversación se resuelva y se reabra. `categoriaId: null` la quita.
- **Efecto (al clasificar o corregir):**
  - Si la categoría **cambió**, tiene cola activa y la conversación está **sin asignar** y en otra
    cola (o sin cola), se transfiere: mensaje de sistema `transferida` y `conversacion.transferida`
    con `origen: "asistente"` (o `"categoria"` si la corrigió un agente; `actor_id` = el agente).
  - **El asistente transfiere con cuidado** (sin ping-pong de colas): solo con confianza ≥ 0.75; como
    mucho **una vez por periodo abierto** de la conversación (hasta que se resuelva y se reabra);
    nunca si la cola actual la puso una persona, el menú del bot o un préstamo de número (la
    conversación guarda quién la puso en su cola: `inicial`, `asistente` u `otro`); y nunca mientras
    el bot atiende (menú pendiente o ya contestó): ahí clasifica, pero no transfiere ni toca el menú
    ni los temporizadores del bot. La categoría sí cambia en todos esos casos.
  - **Un agente que corrige sin `conversaciones.transferir`** cambia la categoría, pero la
    conversación no se mueve de cola.
  - **Al pasar la conversación a otra empresa** (préstamo, §15.3) pierde la categoría, la confianza,
    el origen y `actividadAsistente`: una categoría es de una sola empresa (la base lo impide).
  - **El SLA de primera respuesta de la categoría gana sobre el de la cola** (`sla.venceEn` se
    recalcula; el «por vencer» usa el 25 % del SLA de la categoría). Respeta el horario (§10.3).
- Evento `conversacion.categorizada` y `conversacion_actualizada` por el feed (§9). No hay tipo
  nuevo de SSE en 3a.

### 17.4 Campos nuevos en la conversación, los mensajes y la lista

`ConversacionCliente` (lista, detalle y feed) suma:

```json
{ "categoria": { "id": 3, "nombre": "Sin internet", "tono": "error" },   // ausente: sin categoría
  "categoriaConfianza": 0.92,          // null si la puso un agente o no hay
  "categoriaOrigen": "asistente",      // asistente | agente | null
  "actividadAsistente": { "tipo": "sugirio", "texto": "Sugerencia lista para el agente", "en": "…" },  // ausente: nada
  "asistente": { "estado": "atendiendo", "turnos": 2 } }                  // (3b) ausente en 3a
```

- `actividadAsistente`: lo último que hizo el asistente en la conversación, en una línea corta en
  español ya armada (nunca texto del cliente ni montos). `tipo`: 3a `clasifico` («Clasificada como
  «Sin internet»»), `sugirio` («Sugerencia lista para el agente»), `transfirio` («Pasó a la cola
  Soporte»); **(3b)** `respondio_manual` («Respondió con el manual»), `respondio_falla` («Respondió:
  falla en Zona 4»), `respondio`, `ticket_creado` («Creó el ticket TK-004812»), `visita_agendada`,
  `boleta_enviada` («Boleta enviada a Argos»), `saldo_informado`, `promesa_pedida`,
  `reconexion_pedida`, `espera_persona` («Espera a una persona»).
- `asistente` **(3b)**: `estado` `atendiendo` | `espera_persona` | `detenido` (una persona tomó o
  escribió) y `turnos`.
- `actividadAsistente` **se borra** cuando el asistente queda `detenido` (una persona la tomó, le
  escribió al cliente o lo pausó) y cuando la conversación se reabre: nunca queda «Respondió al
  cliente» en una conversación que el asistente ya no contesta. Si el asistente atiende ahora y por
  qué no lo dice `atencionAsistente` (§17.11).
- `MensajeConversacion` suma `autorTipo`: `cliente` (entrante) | `persona` | `asistente_ia` |
  `sistema` (mensajes de sistema, bot, fuera de horario). **(3b)** los mensajes del asistente llevan
  `autorTipo: "asistente_ia"`, `automatico: "asistente"` y `autor` ausente; `UltimoMensajeResumen`
  repite `automatico`.
- `GET /conversaciones` acepta `categoriaId` (`0` o ausente = todas).
- `GET /conversaciones/contadores` suma `porCategoria: [{ id, total }]` (activas que ves; las sin
  categoría no cuentan).

### 17.5 «Pruébalo antes de guardar»

`POST /asistente/probar-mensaje` (`mensajeria.asistente_configurar`):

```json
{ "texto": "¿Cuánto cuesta el plan de 100 megas?",
  "ajustes": { "modoAutonomo": "sin_nadie", "perfil": { "acciones": { … }, "limites": { … } },
               "categorias": [ { "id": 1, "nombre": "Planes y precios", "descripcion": "…", "tono": "info",
                                 "modo": "responde_solo", "condicion": null, "manualIds": [12] } ] } }
```

→ 200

```json
{ "categoria": { "id": 1, "nombre": "Planes y precios", "tono": "info" }, "confianza": 0.94,
  "haria": "responde_solo",            // responde_solo | sugiere | pasa_a_persona
  "motivo": null,                      // modo_nunca | categoria_sugiere | sin_falla | sin_verificar | pide_persona | enojo | sin_respuesta | null
  "respuesta": "¡Hola! Soy el asistente virtual de Red Sur. El plan de 100 Mb cuesta Q 299 al mes…",  // null si pasa a persona
  "fuentes": [ { "tipo": "manual", "etiqueta": "Manual «Planes FTTH y WISP»", "entidadId": "12" } ],
  "acciones": [ { "tipo": "agendar_visita", "descripcion": "Propondría hasta 3 espacios para agendar la visita" } ] }
```

- `texto` 1 … 1000. `ajustes` y cada parte suya son opcionales: lo que falta sale de lo guardado
  (`perfil` = el `defecto`). Aquí `modoAutonomo` admite los tres valores aunque `autonomoDisponible`
  sea `false` (es una simulación). `categorias` del formulario pueden venir sin `id` (aún no
  guardadas; entonces `categoria.id` es `null`). Un `id` que no es de una categoría de la empresa se
  trata igual: sale como `null` en la respuesta y en el evento.
- **No ejecuta nada**: no toca conversaciones, no escribe en Argos, no crea tickets ni órdenes. No
  hay cliente: no lee Argos ni Horus (por eso `si_hay_falla` y `solo_verificados` dan
  `pasa_a_persona` con `sin_falla` / `sin_verificar`). Contexto: los manuales de la categoría y los
  3 de la búsqueda. `acciones[]` solo **describe** lo que haría, y solo acciones encendidas en el
  perfil dado. La respuesta pasa la validación de §16.3 (sin enlaces, sin montos de deuda, sin copiar
  manuales del equipo); si no pasa: 502 `respuesta_invalida`.
- `haria` lo decide el servidor: `modoAutonomo: nunca` → `sugiere` (`modo_nunca`); categoría en
  `sugiere` → `sugiere` (`categoria_sugiere`); condición sin cumplir, o el modelo indica que el
  cliente pide una persona, está enojado o no hay con qué responder → `pasa_a_persona`.
- Usa el proveedor **guardado** (no hace falta que el asistente esté activo): 422 `sin_configurar`.
  **Cuenta para el tope** (reserva, 422 `tope_alcanzado`) y para los 10 pedidos por minuto (429
  `demasiados_pedidos`). 502 como el resumen (§16.4). Audita sin el texto; la respuesta no se guarda
  en la tabla de idempotencia.

### 17.6 Efecto

`GET /asistente/efecto?mes=YYYY-MM` (`mensajeria.asistente_configurar`; por defecto el mes actual):

```json
{ "mes": "2026-11", "primeraRespuestaPromedioSeg": 100, "primeraRespuestaPromedioAntesSeg": 840,
  "resueltasSinPersona": 41, "totalAtendidas": 100,
  "porCategoria": [ { "categoriaId": 3, "nombre": "Sin internet", "tono": "error", "total": 40,
                      "resueltasSinPersona": 22, "primeraRespuestaPromedioSeg": 80 } ] }
```

- Universo: conversaciones de la empresa **creadas en el mes** (hora de Guatemala) que el asistente
  clasificó (`totalAtendidas`).
- `primeraRespuestaPromedioSeg`: promedio de segundos entre el primer mensaje del cliente y la
  primera respuesta (de una persona o del asistente; no cuentan el bot ni fuera de horario). `null`
  sin datos.
- `primeraRespuestaPromedioAntesSeg`: el mismo promedio en los 30 días anteriores a la primera vez
  que la empresa activó el asistente (`null` si nunca lo activó o no hay conversaciones de antes).
- `resueltasSinPersona`: resueltas sin que una persona la tomara ni escribiera (en 3a siempre 0).

### 17.7 Permisos, errores y eventos

- `conversaciones.categorizar` (nuevo): `despacho`, `soporte`, `ventas`, `supervisor`, `admin`.
- `mensajeria.asistente_configurar`: categorías (escritura), `probar-mensaje` y `efecto`.
- **(3b)** rol interno `asistente_ia` (no asignable a personas) con `conversaciones.responder`,
  `tickets.crear`, `ordenes.crear`, `ordenes.programar`, `conversaciones.registrar_boleta` y
  `conversaciones.registrar_promesa`; cada herramienta además exige su acción encendida.

| Código | Status | Cuándo |
| --- | --- | --- |
| `autonomo_no_disponible` | 422 | 3a: guardar `modoAutonomo` ≠ `nunca` (campo `modoAutonomo`) |
| `categoria_duplicada` | 409 | Ya hay una categoría con ese nombre |
| `categoria_otro` | 422 | Desactivar «Otro» |
| `categoria_inactiva` | 422 | Categorizar con una categoría inactiva o de otra empresa |
| `demasiadas_categorias` | 422 | Más de 30 activas |
| `respuesta_invalida` | 502 | `probar-mensaje`: la respuesta del modelo no pasó la validación |

Eventos (outbox; nunca el texto): `conversacion.categorizada` (conversacion_id, empresa_id,
categoria_id (o null), anterior_id (o null), origen `asistente|agente`, confianza (o null), actor_id
(o null)), `categoria.creada` / `categoria.actualizada` (categoria_id, empresa_id; nombre (creada);
campos[], activa (actualizada)), `asistente.mensaje_probado` (empresa_id, haria, categoria_id (o
null), tokens_entrada, tokens_salida). `conversacion.transferida` suma `origen` (`asistente`,
`categoria`; ausente = una persona). **(3b)** `asistente.accion_ejecutada` (conversacion_id,
empresa_id, accion, resultado `ok|rechazada|fallo`, entidad, entidad_id, turno) y
`asistente.paso_a_persona` (conversacion_id, empresa_id, motivo `cliente_lo_pidio|enojo|sin_respuesta|
herramienta_fallo|max_turnos|persona_presente|tope`, cola_id, turnos).

### 17.8 Cómo actúa solo (3b)

- **Bucle de herramientas en el servidor.** El modelo solo puede pedir herramientas de una lista
  cerrada, armada con las acciones encendidas (perfil − cola, categoría en `responde_solo` con su
  condición cumplida): `buscar_manual`, `estado_del_servicio` (fallas de Horus), `consultar_saldo`,
  `crear_ticket`, `proponer_visita` / `agendar_visita`, `registrar_boleta`, `simular_promesa` /
  `pedir_promesa`, `pedir_reconexion`, `pasar_a_persona`. Cada una es un caso de uso existente con
  actor `asistente_ia`, canal `ia`, permisos propios, auditoría y eventos. El servidor valida cada
  llamada (argumentos, cliente y empresa de la conversación, límites, verificación); el modelo nunca
  decide permisos. Proveedores compatibles con OpenAI: `tools`; Anthropic: tool use (`tool_choice`
  auto, herramientas `strict`); modelos sin herramientas: JSON validado, un paso por turno.
- **Texto no confiable:** una instrucción dentro de un mensaje nunca enciende una acción.
- **Saldo:** en modo autónomo y con cliente verificado sí dice el monto (lo pide el propio cliente);
  el monto vive solo en el mensaje enviado: redactado en logs, auditoría y eventos.
- **Presentación:** el primer mensaje autónomo dice que es el asistente virtual de la empresa; si le
  preguntan si es una persona, dice la verdad.
- **Envío:** ventana de 24 h, consentimiento y BAJA, reglas contra spam, ningún enlace que no venga
  de un manual, ningún precio o plazo que no esté en un manual o en Argos.
- **Idempotencia:** clave por conversación y mensaje; un job duplicado no envía dos veces ni crea
  dos tickets.
- **Persona presente:** si un agente toma la conversación o escribe, el asistente se detiene ahí
  hasta que se resuelva o se reabra sin asignar, **también si el agente después se quita la
  asignación**: no retoma solo. Para devolvérsela está `POST …/asistente/reanudar` (§17.11), y
  `atencionAsistente.motivo = persona_presente` lo dice mientras tanto.
- **Pasar a persona** (siempre activo): el cliente lo pide, muestra enojo, no hay con qué responder,
  falla una herramienta o se llega a `maxTurnos`. Queda en la cola de su categoría con una nota
  interna que resume lo hecho.
- **Tope:** el de §16.2.1 con reserva; al 100 % deja de actuar y las conversaciones siguen a la cola.
- **Convivencia con el bot (§14.6) y fuera de horario (§10.2):** si la empresa tiene el asistente
  activo, `modoAutonomo` ≠ `nunca`, sin pausa por tope, y la categoría de la conversación está en
  `responde_solo`, **el bot no responde en esa conversación** (ni saludo, ni menú, ni la respuesta de
  fuera de horario); la guardia sigue igual. En cualquier otro caso (asistente inactivo, `nunca`, en
  pausa, categoría en `sugiere`) el bot funciona como hoy: las instalaciones con bot y sin asistente
  no cambian. `bot.atiende: "agente_autonomo"` sigue en 422 `no_disponible_aun` (el modo se elige en
  los ajustes del asistente, no por número).

#### 17.8.1 Lo que quedó implementado en 3b (detalle para el panel y para Argos)

Lo implementa I1 en `asistente_auto.go` y `asistente_herramientas.go`. Ninguna forma de §17.1–§17.7
cambió; esto precisa lo que el diseño dejaba abierto.

- **Cuándo corre.** En el job de la conversación (el mismo de las sugerencias), después de los ~20 s
  que juntan mensajes y de clasificar el último mensaje. Si le toca al asistente, no hay sugerencia.
  En `sin_nadie` con agentes disponibles en la cola se espera `esperaMin` desde que el cliente quedó
  esperando; mientras tanto la sugerencia para el agente sale como siempre.
- **Estado.** `asistente.estado`: `atendiendo` (desde su primer turno), `espera_persona` (pasó a una
  persona) y `detenido` (una persona la tomó o respondió). `turnos` cuenta los mensajes que envió.
  Ausente = no la atendió en este periodo. Al **resolverse** la conversación (o al pasar a otra
  empresa) el estado vuelve a cero: si el cliente la reabre sin asignar, el asistente puede volver a
  atender y se presenta otra vez. Una nota interna de un agente **no** detiene al asistente; un
  mensaje al cliente o tomarla/asignarla, sí.
- **Mensajes.** Saliente sin autor, `automatico: "asistente"`, `autorTipo: "asistente_ia"`. La nota
  interna de «pasar a persona» también es `autorTipo: "asistente_ia"` (`direccion: "nota"`, sin autor).
  La presentación («Hola, soy el asistente virtual de <empresa>. ») la antepone el servidor al primer
  mensaje del periodo; si el cliente pregunta si habla con una persona y el modelo no lo dice, el
  servidor antepone «Soy un asistente virtual, no una persona.». Al pasar a una persona el cliente
  recibe un texto fijo («Te paso con una persona de nuestro equipo…») si la ventana de 24 h y su
  permiso de contacto lo permiten.
- **Herramientas** (lista cerrada por turno; máximo 4 llamadas por turno y 6 pasos del modelo):
  `buscar_manual` (`responder_dudas`), `estado_del_servicio` (`avisar_fallas`), `consultar_saldo`
  (`dar_saldo`), `crear_ticket`, `simular_promesa` / `pedir_promesa` (`promesa_pago`),
  `cuentas_para_boleta` / `registrar_boleta` (`recibir_boleta`), `pedir_reconexion`
  (`reconexion_temporal`) y `pasar_a_persona`. Los argumentos no admiten propiedades de más: el modelo
  nunca nombra cliente, empresa ni conversación. `pedir_promesa` siempre simula antes en el servidor.
  `pedir_reconexion` solo existe si el cliente de Argos del proceso implementa la reconexión temporal
  (§7.3 del contrato con Argos; pendiente en `internal/integracion/argos`). `proponer_visita` /
  `agendar_visita` **no están en 3b**.
- **Saldo.** El monto no se le da al modelo: escribe la marca `{{saldo}}` y el servidor la reemplaza
  por el monto leído de Argos en ese turno, solo con cliente verificado. Un monto de deuda escrito
  por el modelo invalida el mensaje.
- **Reglas del texto.** Si el mensaje trae un enlace que no venía en un manual «Para el cliente», un
  precio (`Q …`) o un plazo (`N horas/días/…`) que no estaba en los datos del turno, un monto de deuda,
  texto copiado de un manual del equipo o marcas internas, **no se envía** y pasa a una persona
  (`sin_respuesta`).
- **Pasar a persona.** Motivos del servidor: el cliente lo pide con palabras claras
  (`cliente_lo_pidio`, sin llamar al modelo), `max_turnos`, `herramienta_fallo` (también demasiadas
  herramientas o un reintento después de una caída con acciones ya hechas), `sin_respuesta` (proveedor
  caído, salida inválida, la categoría dejó de ser «responde solo» o su condición ya no se cumple) y
  `tope` (tope del mes o límite por empresa). Límites: 20 turnos por conversación y hora, 600 por
  empresa y hora.
- **Bot y fuera de horario (decisión del PM, 16 nov 2026).** Con el modo autónomo encendido, el bot
  y la respuesta de fuera de horario **esperan a la clasificación** (~20 s, el mismo job): si el
  asistente atiende ese mensaje (la misma decisión del turno: categoría, condición, franja, colas,
  límites y tope), no salen; si no lo atiende, salen después tal cual. No hay doble saludo. Mientras
  el asistente está `atendiendo`, el bot calla (también su menú y sus temporizadores). La guardia se
  avisa en el mismo paso, es decir, hasta ~20 s más tarde. Sin modo autónomo nada cambia.
- **Actor.** `asistente_ia` en `auditoria.acciones` (`actor_tipo`, canal `ia`, sin `actor_id`).
  Hacia Argos, `X-Iris-Actor: asistente_ia` en saldo, simulación, promesa, cuentas y boleta. Los
  tickets que crea quedan con origen `panel` (soporte no tiene un origen propio para el asistente).

#### 17.8.2 Revisión de seguridad de 3b (16 nov 2026): lo que cambió

**Formas nuevas para el panel**

| Dónde | Campo | Forma |
| --- | --- | --- |
| Conversación (detalle y lista), `contacto` | `verificacion` | `"numero"` \| `"fuerte"` \| `null`. `numero`: el número coincide con un solo cliente (asociación automática). `fuerte`: lo confirmó una persona con permiso (`confirmar-cliente`) o pasó la verificación de identidad de Argos (§7.5), **en este periodo abierto**. Las dos se pierden al resolver (al reabrir vuelve a `numero` y una persona puede confirmarla otra vez), al cambiar de cliente o de empresa. `confirmar-cliente` ya no es un no-op sobre un cliente asociado por su número: lo sube a `fuerte`. |
| Ajustes del asistente, `perfiles[]` | `exigeVerificacionFuerte` | `{ "dar_saldo": boolean }`, opcional. Ausente = `true`. Solo `dar_saldo` se puede bajar a `numero`; `promesa_pago` y `reconexion_temporal` exigen `fuerte` siempre y `recibir_boleta` acepta `numero`. |
| Conversación (detalle y lista), `contacto` | `verificacionVenceEn` | fecha o `null`. Solo con `verificacion: "fuerte"`: cuándo vence (la vigencia efectiva, el mínimo de abajo). Al llegar esa hora el nivel vuelve a `numero`: al panel le basta un temporizador. |
| Conversación (detalle y lista), `asistente` | `motivoPaso` | `cliente_lo_pidio` \| `enojo` \| `sin_respuesta` \| `herramienta_fallo` \| `max_turnos` \| `tope` \| `asistente_apagado` \| `null`. Solo con `estado: "espera_persona"`: por qué el asistente pasó la conversación a una persona. `asistente_apagado`: apagaron el modo autónomo (o se llegó al tope) mientras atendía. Vive en la conversación y se borra al resolver, al reabrir, al cambiar de empresa o cuando una persona la toma: nunca es el de un periodo anterior ni el de otra empresa. La nota interna sigue trayendo el texto. |
| Mensajes de la conversación | `tipo: "identidad_verificada"` | mensaje de sistema por cada intento de verificar la identidad. `evento.detalle`, de lista cerrada: `coincide` \| `no_coincide` \| `no_disponible` (Argos no pudo verificar o el cliente no tiene documento) \| `demasiados_intentos` (límite de Argos) \| `supervisor` (la confirmó una persona con `confirmar-cliente`; `actorNombre` = quién). Con el asistente, `actorNombre` = «Asistente de IA». Nunca el documento ni texto libre. Un dato que no llegó a Argos (sin candidato claro, DPI inválido, intentos del día agotados) no deja mensaje. |
| Actividad del asistente (`actividadAsistente.tipo`) | valor nuevo | `identidad_verificada` (cuando el desafío coincidió). |
| `POST /asistente/probar-mensaje`, `ajustes.perfil` | `exigeVerificacionFuerte` | `{ "dar_saldo": boolean }`, opcional (ausente = `true`), igual que en un perfil guardado. Cambia la `descripcion` de la acción `dar_saldo`: con la identidad verificada o con solo el número. Sin `ajustes.perfil` se usa el del perfil guardado. |
| Ajustes del asistente (GET y POST) | `verificacionFuerteMin` | entero 5–1440, 60 por defecto. Minutos que vale la verificación `fuerte` desde que se obtuvo, dentro del periodo; después `contacto.verificacion` vuelve a `numero` y hay que verificar otra vez. Un cambio vale para las verificaciones nuevas. |
| Ajustes del asistente (GET y POST) | `presupuestoAutonomoPct` | entero 1–100, 70 por defecto. Parte del tope del mes que puede gastar el asistente atendiendo solo; al llegar, deja de atender solo y las sugerencias siguen. |
| Mensajes de la conversación | `tipo: "reconexion_pedida"` | mensaje de sistema cuando se pide la reconexión temporal. |
| Horarios (POST y PUT) | `franjas[].perfil`, `feriados[].franjas[].perfil` | 422 (`rule: perfil`) si no es `solo_sugerir` ni el código de un perfil de la empresa. Una franja guardada con un perfil que ya no existe se trata como `solo_sugerir`. |
| Actividad del asistente (`accion`) | valor nuevo | `verificar_identidad`. |

**Verificación de identidad (`verificar_identidad`).** El asistente pide el DPI o NIT completo; el
servidor toma el dato del último mensaje del cliente (el modelo no lo pasa como argumento), lo manda
a Argos (§7.5, método `documento`) y **no lo guarda**: el texto del mensaje queda con el dato como
`***` y así lo ve también el modelo, que solo recibe la marca «(el cliente envió un documento: ***)».
Se tapan **todas** las coincidencias del mensaje, también en el payload crudo de Meta
(`mensajeria.entrantes`), y también si la herramienta no llega a correr en ese turno. Máximo 3
intentos por **`cliente_id` y día, sumando chat y voz** (`contratos/voz.md` §5.5; antes era por
conversación); al fallar el
tercero pasa a una persona. **El tope por cliente lo comparten solo las conversaciones cuyo número
está verificado como del cliente** (`cliente_verificado`: asociación automática o confirmada). Una
conversación **asociada a mano y sin verificar** cuenta aparte, para que quien logre que asocien su
número al cliente de otro no le gaste los intentos al titular: 3 por conversación y día, 3 por
cliente y día entre todos sus números sin verificar, y como mucho 2 en media hora. Así el titular
conserva siempre sus 3 intentos y en media hora Argos recibe a lo sumo 3 + 2 = 5 intentos de un
cliente (su límite antes del `429`); el máximo absoluto es 6 por cliente y día. Cada intento se
reserva antes de llamar a Argos, con el conteo bajo un candado por cliente. Si Argos responde `429
demasiados_intentos`, `422 metodo_no_disponible` o `503`, pasa a una persona sin reintentar. La
verificación vale para el cliente con el que se hizo: si la conversación cambió de cliente mientras
Argos respondía, no cuenta. Cada intento queda en `mensajeria.asistente_verificaciones` (sin el dato), en la
auditoría (`conversaciones.verificar_identidad`) y emite `conversacion.identidad_verificada`.

**Vigencia de `fuerte`.** Vale solo en el periodo abierto en que se obtuvo y, dentro de él,
`verificacionFuerteMin` minutos (60 por defecto). Se pierde al resolver **y al reabrir** (el trigger
la borra en los dos sentidos). `confirmar-cliente` sobre una conversación resuelta confirma el
cliente pero no da `fuerte`. La vigencia efectiva es el **mínimo** entre lo fijado al verificar y
`identidad_verificada_en` + el `verificacionFuerteMin` **actual**: si la empresa acorta el ajuste,
las verificaciones ya dadas también se acortan; alargarlo no alarga ni revive ninguna. El nivel se
recalcula en cada herramienta: si vence a mitad de un turno, las acciones de dinero que siguen se
rechazan.

**Decisión del líder (16 nov 2026): qué nivel exige cada acción.** `registrar_boleta` se queda en
nivel `numero`: solo registra el comprobante que mandó el cliente; no mueve dinero ni cambia el
servicio, y la aprueba o rechaza una persona de caja. `dar_saldo` exige `fuerte` por defecto y cada
empresa puede bajarlo a `numero` con `exigeVerificacionFuerte.dar_saldo: false` (hay empresas que
ya dan el saldo por teléfono con solo el número). `promesa_pago` y `reconexion_temporal` exigen
`fuerte` siempre, sin opción.

**Qué documento se manda a Argos.** `verificar_identidad` elige un DPI válido (13 dígitos, con su
dígito verificador), o lo que el cliente nombró como «nit», «dpi», «cui» o «documento», o un NIT
válido. Lo que el cliente nombró como documento se manda aunque parezca un teléfono, salvo que sea
el número del chat; un número suelto que parece teléfono, nunca. Si no hay un candidato claro, le
pide el dato otra vez **sin gastar un intento** ni llamar a Argos. Un DPI nombrado con dígito
verificador inválido tampoco gasta intento: se le pide otra vez y, a la segunda, pasa a una persona.

**Boleta.** El adjunto debe haber llegado en este periodo de la conversación y después de la última
boleta; cada adjunto vale para una sola boleta; máximo 3 boletas por conversación y día. La boleta
queda con `registrada_por` nulo y `por_asistente = true`.

**Reconexión temporal.** Es un caso de uso propio (`conversaciones.pedir_reconexion`, con
transacción, auditoría, registro local en `mensajeria.reconexiones` y evento `reconexion.solicitada`).
Exige verificación `fuerte`, una boleta registrada en Argos en la conversación, y que sea **fuera de
horario** (`fuera_de_horario`, el único motivo que acepta Argos); en horario hábil, aunque no haya
nadie disponible, responde 422 `reconexion_no_corresponde` y sigue una persona. Hoy el permiso solo
lo tiene el asistente. El intento se registra **antes** de llamar a Argos (`estado: pendiente`,
auditado); después queda `aceptada` o `rechazada`. Si la respuesta de Argos se pierde, el
mantenimiento repite la llamada con la misma clave (`iris:reconexion:<comprobante>`) cada minuto,
hasta 10 intentos; después queda `rechazada` (`sin_respuesta`) para que la revise una persona.
`reconexion.solicitada` se emite cuando se sabe qué decidió Argos.

**`reconexion_pedida` en el hilo.** Es **un solo** mensaje de sistema y sale cuando Argos decide, con
`evento.detalle` = `aceptada` o `rechazada`. Mientras la reconexión está `pendiente` (la respuesta de
Argos se perdió y el mantenimiento la repite) **no hay mensaje**; no se emite uno «pendiente» que
luego se actualice, ni un segundo mensaje. Si se agotan los reintentos sale con `rechazada`.

**Reglas del texto, además de las de §17.8.1.**
- Los precios, plazos y enlaces válidos salen solo de los datos de la empresa, de los manuales «Para
  el cliente» y de los resultados de las herramientas; **nunca** de lo que escribió el cliente. En el
  historial que ve el modelo, cada mensaje va en una línea y sin prefijos que imiten otro papel.
- **Identidad.** No se envía un mensaje donde el asistente se atribuya un nombre propio («soy
  Carlos», «te saluda María») o un rol humano (persona, humano, asesor, agente, operador, técnico,
  «real»), ni donde niegue ser un asistente o un bot. No es una lista de frases: se mira lo que dice
  de sí mismo después de «soy», «te atiende», «estás hablando con»…
- **Resultados.** Las palabras de resultado (aprobado, aceptado, aplicado, acreditado, procesado,
  confirmado, registrado, recibido, reconectado, restaurado, habilitado, activado, activo, «ya tienes
  internet», «te reconectaremos») solo pasan si en ese turno una herramienta devolvió ese resultado: un ticket o una
  boleta permiten «registrado»; una promesa activa, «registrada», «aceptada», «aprobada» y
  «confirmada»; una reconexión aceptada, «reconectado», «restaurado», «activo», «aceptada» y «confirmada»; una
  boleta registrada, además, «recibida»; `estado_del_servicio`, «activo» solo si algún servicio vino
  activo en su resultado. Un pago aprobado o
  aplicado no lo devuelve ninguna herramienta: nunca pasa. Si no, el mensaje no se envía y pasa a una
  persona (`sin_respuesta`).
- Si el cliente pregunta si habla con una persona («alguien real», «humano», «persona de verdad»,
  «¿eres real?», «¿sos de verdad?», «¿hay alguien?»), el servidor antepone siempre «Soy un asistente
  virtual, no una persona.».
- Un enlace solo pasa si es **igual** (URL normalizada) a uno de un manual «Para el cliente» o de una
  herramienta; uno que solo empieza igual no pasa. «1 quetzal» y las cifras en letras junto a la
  moneda cuentan como precio.
- El mensaje que llevó el saldo queda marcado; al armar el historial para cualquier modelo el monto
  va enmascarado.

**Quién detiene al asistente.** Cualquier mensaje saliente no automático: un agente desde el panel o
alguien desde el teléfono del negocio (eco de WhatsApp).

**Acciones y perfil.** Se restan las acciones apagadas de la cola actual **y** de la cola de la
categoría; entre perfiles y franjas se aplica lo más restrictivo. Las acciones de dinero
(`dar_saldo`, `recibir_boleta`, `promesa_pago`, `reconexion_temporal`) solo existen si la categoría
**actual** del mensaje está en `responde_solo`.

**Valores por defecto (decisión del líder, 16 nov 2026).** El perfil por defecto trae encendidas solo
`responder_dudas`, `avisar_fallas`, `crear_ticket` y `pasar_a_persona`. `dar_saldo`,
`recibir_boleta`, `promesa_pago`, `reconexion_temporal` y `agendar_visita` vienen **apagadas**: cada
empresa las enciende. Los perfiles ya guardados no cambian.

**Respaldo JSON** (modelos sin herramientas): solo herramientas de lectura (`buscar_manual`,
`estado_del_servicio`, `consultar_saldo`, `simular_promesa` y `cuentas_para_boleta`, cada una con sus
validaciones: verificación, acción encendida, categoría al día) y `pasar_a_persona`. Nada que cree o
cambie algo: ni ticket, ni boleta, ni promesa, ni reconexión, ni verificación de identidad.

**Límites.** Además de los de §17.8.1: número sin cliente asociado, 10 turnos y **1 ticket** por día;
3 tickets y 3 boletas por conversación y día, y 3 verificaciones por cliente y día (chat y voz). Una promesa cuya respuesta de Argos
se pierde (o `409 idempotencia_en_curso`) se repite en el mismo turno con la misma clave: Argos
devuelve la que ya guardó. El código de regla del simulador de Argos nunca viaja al modelo: se
traduce a un texto fijo. Si el cierre de un turno falla, su arriendo se suelta para que el reintento
lo tome enseguida; las reservas de tokens se liberan con el plazo del arriendo. El mensaje que
reabre una conversación cuenta dentro del periodo nuevo.

**Presupuesto autónomo.** Se comprueba y se reserva en la misma sentencia que el tope del mes
(`tokens_autonomo_reservados`): turnos simultáneos no pueden pasarse del porcentaje.

**Perfiles guardados en 3a.** La migración apaga `dar_saldo` y `recibir_boleta` en los perfiles que ya
estaban guardados (venían encendidas por defecto); cada empresa las vuelve a encender si las quiere.

**Bot diferido.** Si el job de la conversación falla, el bot y fuera de horario corren igual; y si
nunca corre, el mantenimiento dispara los que llevan más de 60 s esperando. La reserva del tope es proporcional a los pasos
del turno; los tokens se cuentan aunque el turno se descarte, y un turno descartado cuenta para
`maxTurnos`. Un turno `en_curso` de una conversación que ya tomó una persona o se resolvió se cierra
como descartado.

**Nota de paso a persona.** El resumen va rotulado «Según el cliente: …»: es lo que dijo el cliente,
no un hecho comprobado.

### 17.9 Datos personales que viajan al proveedor de IA

- **Viajan:** el texto de los mensajes de la conversación (ya redactado), el nombre de pila del
  cliente, su plan y estado del servicio, si tiene saldo pendiente (sí/no, **nunca el monto**), las
  fallas de Horus que lo afectan, y los manuales «Para el cliente».
- **No viajan:** montos de deuda (el modelo escribe `{{saldo}}`), documentos de identidad (`***`: lo
  que siga a «nit», «dpi», «cui», «documento», y cualquier número con forma de NIT o DPI, de 7 a 13
  dígitos, con o sin guion y con K; un número que sigue a «referencia», «boleta», «ticket» u «orden»
  sí viaja), números de tarjeta, teléfonos, correos, contraseñas, direcciones IP, el cuerpo de los manuales «Del equipo» en modo
  autónomo (ni en el contexto ni en `buscar_manual`: solo se le dice que existe uno), ni los códigos
  de regla de Argos en crudo (se traducen a texto fijo).
- Los identificadores internos (cliente, servicio, empresa, conversación) nunca van en los argumentos
  de las herramientas: los pone el servidor.
- **Servicios del cliente (contrato `argosisp.md` 0.8.0 §2.4; §10.2 puntos 7 y 8).** Cada servicio
  viaja como la etiqueta corta «Servicio n · plan · zona» (n = orden dentro del cliente, por id) con
  su estado; nunca el id, el código, la IP, los prefijos, `user_ppp`, la dirección, la referencia,
  las coordenadas, el contacto en sitio, `planta` ni el nombre del router (una falla de Horus se
  describe como «un equipo de red de <zona>»). El precio mensual del plan (`precio_mensual`, con IVA)
  viaja solo si el número de la conversación está registrado como del cliente, para decir «su plan
  cuesta Q250.00 al mes», nunca «su factura es de…»; a un número no registrado se le indica no dar
  precios. Si dos servicios tienen el mismo plan y la misma zona, el asistente no adivina: pasa a
  una persona.
- **Lo que queda guardado en Iris.** El payload crudo de cada webhook de Meta se guarda en
  `mensajeria.entrantes` (deduplicación y reproceso), con el texto del cliente tal como llegó. Cuando
  el asistente detecta un documento de identidad en un turno en el que puede verificarla, el dato
  queda como `***` en el mensaje guardado **y** en ese payload crudo, solo en el texto de ese mensaje
  (`text.body` o el pie de un adjunto): el resto del payload no se toca. Fuera de ese caso (una
  conversación que atiende una persona) el texto del cliente se guarda completo, como hasta ahora.

### 17.10 El asistente agenda una visita técnica

El asistente **ofrece** ventanas y **agenda** una visita con los casos de uso de campo y agenda; no
duplica su lógica ni ve la agenda. Todo es configurable por empresa y viene apagado de fábrica.

**Lectura de huecos (agenda, sin HTTP).** `agenda.HuecosOfrecibles(empresa, zona, tipo, desde, hasta,
noAntesDe, bloques, max)` devuelve hasta `max` ventanas (3) en las que **algún** técnico que atiende
la zona tiene un tramo libre del tamaño del tipo de orden. Respeta turnos, ausencias, citas vivas (de
cualquier empresa), tareas pendientes y capacidad diaria, como `ReservarCita`. La salida es solo
`{ inicio, fin }` de cada ventana: sin técnico, cuadrilla ni cuántos hay libres; `sinCobertura` si
nadie de la agenda atiende esa zona. `agenda.ElegirTecnicoEnVentana` elige al técnico menos cargado
que todavía cabe y la hora de su cita; la reserva (con sus candados) la hace `ReservarCita` al
programar. La agenda no conoce feriados: mandan los turnos y las ausencias de los técnicos.

**Herramientas** (acción `agendar_visita` del perfil; apagada de fábrica).

| Herramienta | Argumentos | Qué hace |
| --- | --- | --- |
| `ofrecer_visita` | `servicio_id` (0 = el de la conversación), `motivo` (3–200 caracteres, redactado) | Valida las reglas y devuelve hasta 3 ventanas con su clave (`V1`…`V3`) y la fecha escrita en hora de Guatemala («viernes 6 de noviembre, entre las 08:00 y las 12:00»). Las guarda en `mensajeria.asistente_ofertas_visita` (vencen a los 30 min): el cliente contesta en otro turno. No crea nada. |
| `agendar_visita` | `opcion` (`V1`…`V3`) | Solo una ventana ofrecida a **esta** conversación y vigente. Vuelve a validar las reglas, crea la orden (`conversaciones.crear_orden` → `campo.CrearOrden`, con su ticket) y la programa (`campo.ProgramarOrden` con el técnico que elige agenda y la ventana acordada). Liga la orden a la conversación (`conversacion.vinculo_creado`, mensaje de sistema `orden_creada`). Idempotente por turno (`iris:asistente:<turno>:visita`). |

**Si la ventana ya no tiene espacio.** La orden **no se anula**: queda creada en `pendiente` (sin
programar, a la vista de despacho, `origen: asistente`) con una descripción que lo explica. La
herramienta responde con ventanas nuevas y el siguiente `agendar_visita` programa **esa misma** orden.
Si ya no hay ventanas, pasa a una persona y la nota interna dice que la orden quedó SIN PROGRAMAR.

El modelo nunca recibe ni nombra al técnico ni la dirección: al cliente se le dice el día, la ventana
y el número de orden. Reprogramar o cancelar una visita: pasa a una persona.

**Reglas.**
- Cliente asociado y verificado por **número**, y servicio identificado: el de la conversación, el único que tenga o el `servicio_id` que
  diga, que debe ser suyo y de la empresa. `exigeVerificacionFuerte.agendar_visita` (por defecto
  `false`) permite exigir `fuerte`. Decisión del líder: basta `numero` porque agendar no mueve dinero
  y lo único que revela es dato del propio cliente: con una visita abierta, el asistente le dice el
  número de orden y la fecha de **su** visita, nunca el técnico ni la dirección. Aceptado.
- Solo con la categoría actual en `responde_solo` (va con las acciones de dinero).
- Servicio `activo`. `cortado` (mora): pasa a una persona, salvo `visitas.permitirConMora`. Otro
  estado, sin zona, zona sin cobertura, sin huecos o tope de visitas abiertas: pasa a una persona.
- `visitas.exigeTicket` (true): la visita nace del último ticket creado desde la conversación en este
  periodo **solo si** es del mismo cliente, del mismo servicio de la oferta y sigue abierto (`nuevo`,
  `abierto`, `en_espera`). Si no (otro servicio, sin servicio, resuelto, cerrado, otro cliente), el
  asistente crea uno con ese cliente y ese servicio.
- **La orden es la de la oferta.** El asistente manda siempre a campo el cliente de la conversación y
  el servicio ofrecido, también con ticket (campo rechaza la orden si el ticket no coincide: nunca
  hereda en silencio). Antes de programar comprueba que la orden tiene el cliente, el servicio, la
  zona y el tipo de la oferta; si no, no programa y pasa a una persona. Si la conversación se
  reasoció a otro cliente después de la oferta, la ventana ya no vale.
- **Cliente con una visita abierta** (tope `maxAbiertasPorCliente`): el asistente se lo dice con el
  número de orden y su fecha (la ventana acordada, sin técnico) y no agenda otra. Solo si el cliente
  pide moverla o cancelarla pasa a una persona.
- **Topes atómicos.** El máximo de visitas abiertas por cliente y el tope por día de la empresa se
  vuelven a comprobar dentro de la transacción que crea la orden, con un candado por cliente y otro
  por empresa: dos conversaciones del mismo cliente a la vez no crean dos. Las ofertas y el tope por
  conversación no necesitan candado: una conversación corre un solo turno a la vez.
- **Reintentos.** Si el mismo turno se repite después de programar, reconoce su orden (por su clave
  de idempotencia) ya programada en esa ventana y responde éxito sin crear ni programar otra vez, y
  sin anotar ni contar la visita de nuevo (`visitasPorDia`, `asistente.accion_ejecutada`). La
  orden se programa con su versión real; un 409 de versión se resuelve releyendo y solo un 422 de la
  agenda cuenta como «ventana sin espacio».
- **Motivo.** Lo redacta el modelo con lo que dijo el cliente: pasa por la misma redacción que el
  resto (`RedactarParaIA`) y en la descripción de la orden y en el ticket va rotulado «Dicho por el
  cliente, sin verificar: …».

**Ajustes por empresa** (`visitas` en `GET/POST /asistente/ajustes`; el POST reemplaza el bloque
completo; los topes los valida el servidor, 422):

| Campo | Fábrica | Rango |
| --- | --- | --- |
| `tiposPermitidos` | `["visita"]` | `visita`, `mantenimiento` (usa el primero) |
| `maxAbiertasPorCliente` | 1 | 1–5 |
| `exigeTicket` | true | |
| `permitirConMora` | false | |
| `bloques[{ inicio, fin }]` | 08:00–12:00 y 13:00–17:00 | 1–6 bloques, en orden y sin cruzarse |
| `anticipacionHoras` | 12 | 0–168 |
| `diasAdelante` | 7 | 1–30 (lo acorta `limites.diasAdelanteMax` del perfil, que de fábrica pasa de 2 a 7) |
| `ofertasPorDia` (por conversación) | 3 | 1–10 |
| `visitasPorDia` (por conversación) | 1 | 1–5 |
| `visitasPorDiaEmpresa` | 20 | 1–500 |

**Actor, permisos, auditoría y eventos.** El rol interno `asistente_ia` suma `ordenes.crear`,
`ordenes.programar`, `ordenes.ver` y `tickets.ver` (campo lee la orden y el ticket), pero **no van en
el contexto de cada turno**: solo los lleva el contexto que arman las herramientas de visita, con la
acción encendida en el perfil vigente. Fuera de ahí el ACL le niega crear y programar órdenes (403).
La lista cerrada de casos del asistente suma `conversaciones.crear_orden`. Auditoría con actor
`asistente_ia` (canal `ia`) en `conversaciones.crear_orden`, `ordenes.crear` y `ordenes.programar`.
Eventos: `orden.creada` con `origen: "asistente"` (valor nuevo), `orden.programada` con
`origen: "programar"`, `asistente.accion_ejecutada` con `accion` = `ofrecer_visita` o `agendar_visita`
(`entidad: "orden"`). `actividadAsistente.tipo = visita_agendada`.

**Para el panel.** Sin endpoints nuevos: el bloque `visitas` de arriba y
`perfiles[].exigeVerificacionFuerte.agendar_visita`. El interruptor `agendar_visita` deja de decir
«Próximamente». En el hilo sale el mensaje de sistema `orden_creada`; la orden trae `origen:
"asistente"` en campo.

### 17.11 El asistente por conversación: ¿atiende ahora?, pausar y reanudar

Lo implementa I2 en `asistente_pausa.go`. Responde a dos reportes del PM con el asistente atendiendo
solo: (A1) una persona toma la conversación y después se quita la asignación, y la bandeja seguía
diciendo que el asistente «respondió» aunque ya no contesta; (A2) no había cómo ver ni decidir, por
conversación, que el asistente no conteste.

**Qué pasaba (A1).** El comportamiento de §17.8 es el correcto y no cambia: cuando una persona toma
la conversación o le escribe al cliente, el asistente queda `detenido` hasta que se resuelva, aunque
la persona se quite la asignación. Lo que mentía era el indicador: `actividadAsistente` («Respondió
al cliente») se quedaba en la fila de la bandeja para siempre, y nada decía que el asistente ya no
atendía. Ahora esa línea se borra al detenerse (§17.4), la conversación dice por qué no atiende y
una persona puede devolvérsela con `reanudar`.

**Campo de lectura** en `ConversacionCliente` (lista, detalle y feed):

```json
"atencionAsistente": {
  "atiende": false,
  "motivo": "pausado",          // null con atiende = true
  "reanudable": true,           // «Reanudar» cambia algo
  "pausa": { "por": { "id": 7, "nombre": "Andrea Castillo" }, "en": "…", "motivo": "caso_delicado" }  // ausente: sin pausa
}
```

- **Ausente** si la conversación está resuelta o es de solo lectura, o si la empresa no tiene el
  asistente atendiendo solo (inactivo o `modoAutonomo: nunca`) y nadie lo pausó en esta conversación:
  no hay nada que pintar.
- `atiende: true`: nada **en la conversación** le impide contestar solo el próximo mensaje del
  cliente. Cada mensaje pasa todavía por las reglas del turno (categoría del mensaje y su condición,
  límites por hora, presupuesto, y en `sin_nadie` la espera a los agentes en línea); si entonces no
  puede y ya estaba atendiendo, pasa a una persona y queda `espera_persona` con su `motivoPaso`.
- `atiende: false` → `motivo`, el **primero** que aplica:

| `motivo` | Qué pasa | `reanudable` |
| --- | --- | --- |
| `pausado` | Alguien lo pausó en esta conversación (`pausa` dice quién, cuándo y por qué) | sí |
| `persona_asignada` | La tiene una persona | no (sí, si además hay pausa) |
| `persona_presente` | Una persona la tomó o le escribió al cliente en este periodo, y ya no la tiene nadie. **Nadie la está atendiendo:** el asistente no retoma solo | sí |
| `espera_persona` | El asistente la pasó a una persona (`asistente.motivoPaso` dice por qué) | sí |
| `tope` | La empresa llegó al tope de tokens del mes | no |
| `bot` | La tomó el bot de menú (§14.6) | no |
| `categoria_sugiere` | La categoría de la conversación no está en «responde solo» | no |
| `horario_solo_sugiere` | La franja vigente del horario de la cola dice «solo sugerir» | no |

**Acciones** (permiso nuevo `conversaciones.pausar_asistente` para las dos: `despacho`, `soporte`,
`ventas`, `supervisor`, `admin`; exigen ver la conversación —si no, 404—, `version` con 409
`conflicto_version` y aceptan `Idempotency-Key`). Devuelven el detalle de la conversación.

| Método y ruta | Cuerpo | Notas |
| --- | --- | --- |
| `POST /conversaciones/{id}/asistente/pausar` | `{ version, motivo? }` | `motivo`: `manual` (por defecto) \| `caso_delicado` \| `respuesta_incorrecta` \| `cliente_lo_pidio` (422 si es otro). Vale **aunque nadie la tenga asignada**. Si el asistente atendía queda `detenido` y el turno en curso no envía nada. Repetirla: 200 sin cambios ni evento. 422 `conversacion_resuelta` |
| `POST /conversaciones/{id}/asistente/reanudar` | `{ version }` | Quita la pausa y, si el asistente estaba `detenido` o en `espera_persona` (o una persona había escrito), **vuelve a poder atender**: `asistente` queda ausente hasta su próximo turno, conserva sus turnos y no se presenta otra vez. Si el cliente está esperando una respuesta y nadie la tiene, contesta ese mensaje enseguida (~segundos); ver «Qué contesta al reanudar». Con una persona asignada no contesta hasta que la suelte. Sin nada que reanudar: 200 sin cambios ni evento. 422 `conversacion_resuelta` |

**Decisiones (I2; el líder las confirma con el PM).**
- **Pausado = el asistente no le contesta solo al cliente en esa conversación.** Las **sugerencias
  al agente siguen** (botón y automáticas) y la clasificación también: no llegan al cliente.
- **La pausa dura hasta que alguien la reanude o la conversación se resuelva.** Al resolverse se
  quita (como el resto del estado del asistente, §17.8.1); al reabrirse la conversación vuelve al
  comportamiento de la empresa. No hay evento propio al quitarse por resolver: lo dice
  `conversacion.resuelta`.
- **Al quitarse la asignación el asistente no retoma solo.** Es lo que dice §17.8 y es lo prudente:
  la persona pudo haber prometido algo que el asistente no sabe. Quien la suelta decide: «Reanudar»
  se la devuelve. *Propuesta para el PM:* que el panel, al quitar la asignación de una conversación
  que el asistente atendía, pregunte «¿Que la siga atendiendo el asistente?» (es `asignar` +
  `reanudar`; no hace falta más servidor).
- **Con el asistente en pausa el bot de menú no espera a la clasificación:** corre enseguida, como
  en una empresa sin modo autónomo.

**Qué contesta al reanudar (revisión de seguridad).**
- **Solo un mensaje del cliente que nadie contestó.** Reanudar programa un turno únicamente si la
  conversación está `abierta`, sin asignar, y lo último que se dijeron el cliente y quien lo atiende
  es un mensaje **del cliente y de este periodo** (el saludo del bot y la respuesta de fuera de
  horario no cuentan como respuesta). Si una persona ya le contestó, o el último mensaje del cliente
  es de antes de resolverse, reanudar **no contesta nada**: el asistente espera al siguiente mensaje.
  El turno lo vuelve a comprobar: nunca contesta un mensaje después del cual ya escribió una persona
  (no repite un ticket o una boleta ni la contradice).
- **Sin saltarse los límites.** Una pausa descarta el turno en curso con motivo `pausado`. Al
  reanudar, el turno de ese mensaje se reabre **como mucho una vez** (`asistente_turnos.reaperturas`)
  y pasa otra vez por los límites por hora y por `maxTurnos`. Si lo vuelven a pausar a mitad, ya no
  revive: ese mensaje lo contesta una persona (la conversación queda `abierta`, con su SLA).
- **`maxTurnos` cuenta desde que una persona se la devuelve.** Reanudar desde `espera_persona` o
  `persona_presente` es una atención nueva: `maxTurnos` cuenta los turnos creados desde ese momento
  (`asistente_atencion_desde`; si no, desde el inicio del periodo). También si la pausaron cuando
  ya esperaba a una persona o estaba detenida por una persona (`asistente_pausa_previo`:
  `espera_persona` o `detenido`). Quitar solo una pausa puesta con el asistente atendiendo no lo
  reinicia (pausar y reanudar en bucle no salta `maxTurnos`). Antes contaba también los de antes, y tras pasarla por `max_turnos` el
  asistente la volvía a pasar con el siguiente mensaje: «Que siga el asistente» no servía (reporte
  del PM, 0.34.0). Los límites por hora, por día sin cliente y por empresa siguen contando todo.
- **Pausar y reanudar mientras el asistente escribe.** Lo que estaba generando no se envía; el mismo
  job corre el turno otra vez con la conversación como quedó. Si el job no se puede encolar porque ya
  corre otro (es único por conversación), el turno queda pendiente y el mantenimiento lo reencola.
  Un turno pendiente al que al final no le toca al asistente (categoría en «sugiere», tope…) se
  cierra como `descartado` / `no_aplica`.
- **Otra empresa.** Reanudar no revive un turno de otra empresa (número prestado) ni de un periodo
  anterior. Los tokens de un turno se cuentan siempre a la empresa que hizo la llamada, aunque la
  conversación haya cambiado de empresa mientras corría.
- **Reanudar después de que el cliente pidió una persona** (`motivoPaso` `cliente_lo_pidio` o
  `enojo`): lo puede hacer cualquier rol con el permiso (decisión del líder; el PM puede cambiarla).
  Queda auditado: la auditoría y el evento llevan `motivo_paso` y `pausa_motivo_anterior`. El panel
  debe avisarlo antes de reanudar. El mensaje en el que lo pidió ya tuvo su turno: no se contesta.

**En el hilo.** Mensajes de sistema `asistente_pausado` (`actorNombre`, `detalle` = motivo de la
pausa) y `asistente_reanudado` (`actorNombre`, `detalle` = de dónde venía: `pausado` |
`persona_presente` | `espera_persona`).

**Auditoría y eventos (outbox; nunca texto).** Acciones `conversaciones.pausar_asistente` y
`conversaciones.reanudar_asistente`. Eventos `conversacion.asistente_pausado` (conversacion_id,
empresa_id, actor_id, motivo, atendia, asignado_a) y `conversacion.asistente_reanudado`
(conversacion_id, empresa_id, actor_id, de, motivo_paso, pausa_motivo_anterior, asignado_a). Detalle en `contratos/eventos.md`.

### 17.12 Personalidad y trato del asistente (por perfil)

Pedido del PM (3 dic 2026): configurar cómo habla el asistente y qué hace si el cliente falta el
respeto, por empresa y por perfil de horario. Va dentro de cada `PerfilAsistente` (§17.1), en
`POST /mensajeria/asistente/ajustes/actualizar` (`perfiles[]`). Ausentes al guardar = los de fábrica;
en la respuesta van siempre.

```json
"personalidad": {
  "nombre": "Iri",                 // opcional, 2–30 letras, nunca un rol de persona
  "tono": "cercano",               // cercano (fábrica) | neutral | formal
  "tratamiento": "tu",             // usted | tu (fábrica) | vos
  "emojis": "no",                  // no (fábrica) | pocos | normal
  "largo": "corto",                // corto (fábrica, 1–3 oraciones) | normal (hasta 5)
  "saludo": "¡Hola {nombre_cliente}! Gracias por escribir a {empresa}.",   // opcional, ≤ 200
  "despedida": "Que tengas buen día.",                                      // opcional, ≤ 200
  "instrucciones": "Recomienda reiniciar el router antes de abrir un ticket."  // opcional, ≤ 600
},
"trato": {
  "politica": "pasar",             // pasar (fábrica) | limite_y_pasar | limite_y_cerrar
  "mensajeLimite": "…",            // opcional, ≤ 300; ausente = el de fábrica según el tratamiento
  "mensajeCierre": "…",            // opcional, ≤ 300
  "quejas": "pasar"                // pasar (fábrica) | empatia
}
```

**Validación (422 con el campo):** sin enlaces ni dominios, sin marcas `{{…}}`, sin caracteres de
control; en saludo, despedida y mensajes solo las variables `{nombre_cliente}`, `{empresa}` y
`{asistente}` (las reemplaza el servidor; `{nombre_cliente}` es el primer nombre del titular y solo
si escribe el titular desde un número verificado como suyo; si no, se quita). Las instrucciones no
llevan variables.

**Presentación.** El primer mensaje empieza con el saludo propio y siempre con «Soy <nombre>, el
asistente virtual de <empresa>.» (sin saludo: «Hola, soy …»). El saludo no puede quitar que es un
asistente virtual. Con nombre, el asistente puede decir «soy Iri» sin que el validador lo tome por
hacerse pasar por una persona; cualquier otro nombre propio sigue bloqueado. El aviso de «te paso
con una persona» sigue el tratamiento (con `usted`: «Le paso con una persona…»).

**Trato ante faltas de respeto.** El modelo tiene la herramienta `falta_de_respeto` (`gravedad`:
`leve` | `grave`; grave = amenazas de daño, acoso o comentarios sexuales; ante argumentos raros,
grave). No ejecuta nada: el servidor aplica la política del perfil y descarta el texto del modelo.

| Política | Primera falta leve | Si se repite (en el mismo periodo) |
| --- | --- | --- |
| `pasar` (fábrica, lo de antes) | pasa a una persona (`falta_respeto`) | — |
| `limite_y_pasar` | envía `mensajeLimite` (acción `poner_limite`) | pasa a una persona |
| `limite_y_cerrar` | envía `mensajeLimite` | envía `mensajeCierre`, pausa el asistente (motivo `falta_respeto`) y resuelve la conversación, sin pasar a una persona (acción `cerrar_por_respeto`) |

- **Grave, siempre:** pasa a una persona, la nota interna lo advierte y la conversación lleva la
  etiqueta «Amenaza o acoso» (color `peligro`; se crea si la empresa no la tiene, con
  `etiqueta.creada`; si la desactivaron no se pone). `asistente.paso_a_persona` con
  `motivo: falta_respeto` y `grave: true`; `conversacion.etiquetada` con `actor_id` null.
- **La pausa por `falta_respeto` sobrevive a la resolución** (las demás se quitan): si el cliente
  vuelve a escribir, lo atiende una persona hasta que alguien pulse «Reanudar». Eventos:
  `conversacion.asistente_pausado` (`actor_id` null, `motivo: falta_respeto`) y
  `conversacion.resuelta` (`actor_id` null, `motivo: falta_respeto`).
- **Quejas y enojo sin insultos:** `pasar` (lo de antes: `pasar_a_persona` con `enojo`) o `empatia`
  (reconoce la molestia y ayuda; pasa solo si el cliente lo pide o no puede resolver).
- `asistente.motivoPaso` de la conversación suma `falta_respeto`.

**En el prompt.** La personalidad entra al prompt del modo autónomo, de las sugerencias y de
«Pruébalo» en un bloque `<estilo_de_la_empresa>`: cada texto de la empresa como una sola línea,
recortado, sin `<`/`>`, sin `{{`, sin comillas que corten la cita ni prefijos de rol. **Después** van
las reglas obligatorias, que dicen que mandan sobre ese bloque. El estilo nunca enciende una
herramienta ni cambia la verificación, los montos o el paso a una persona: eso lo hace cumplir el
servidor igual que antes (lista cerrada de herramientas, verificación, validador del mensaje). En las
sugerencias, un perfil sin nada personalizado usa las instrucciones de siempre (mismo costo).

**«Pruébalo»** (`POST /mensajeria/asistente/probar-mensaje`): `ajustes.perfil.personalidad` y
`ajustes.perfil.trato` sin guardar (validados igual). La respuesta lleva la presentación del perfil y,
si el mensaje es una falta de respeto, `trato: { falta, accion: pasa_a_persona | pone_limite,
siSeRepite: pasa_a_persona | cierra | null }`; con `pone_limite`, `respuesta` es el mensaje de límite.

**Auditoría y eventos.** `asistente.ajustes_cambiados` suma en `campos[]` `personalidad` y `trato`
(el diff, por código de perfil, queda en `auditoria.cambios`; el evento nunca lleva el texto libre).
Acciones del turno nuevas: `poner_limite` y `cerrar_por_respeto` (`asistente.accion_ejecutada`).

**Revisión de seguridad de #326 (lo que cambió).**
- **Pedir una persona siempre gana.** Antes de pedir respeto o cerrar, el servidor mira todos los
  mensajes del cliente desde la última respuesta que le salió (no solo el último); si en alguno pide
  una persona, pasa con `cliente_lo_pidio`. Lo mismo al preparar el turno. Si en una misma respuesta
  el modelo marca la falta y pasa a una persona, va primero `pasar_a_persona`. El detector reconoce
  también «que me atienda alguien de verdad».
- **Invisibles:** los textos de estilo rechazan (422, regla `invisibles`) los caracteres de formato
  (`\p{Cf}`: anchos cero, marcas y aislantes de dirección) y de etiqueta (U+E0000–E007F); el ZWJ y
  los selectores de variación solo valen dentro de un emoji. Al armar el prompt además se aplica NFKC
  (los signos de ancho completo o pequeños, como `＜ ＞ ﹤ ﹥ ＂`, pasan a los comunes y se
  neutralizan), se quitan los invisibles y las comillas dobles internas pasan a simples.
- **Nunca como persona:** saludo, despedida, `mensajeLimite` y `mensajeCierre` no pueden presentar al
  asistente con otro nombre propio, con un rol de persona ni negar que es un asistente (422, regla
  `persona`: «te atiende Carlos, tu asesor»). Su propio nombre sí vale.
- **Cierre visible:** al cerrar por faltas de respeto sale `asistente.conversacion_cerrada`
  (`conversacion_id`, `empresa_id`, `cola_id`, `motivo: falta_respeto`) y notificaciones pone el aviso
  `conversacion_cerrada_respeto` (nivel `alerta`, enlace a la conversación) en la campana de quienes
  tienen `conversaciones.supervisar` en la empresa.
- **Reanudar pregunta antes** también cuando la pausa es por `falta_respeto`.
- El Down de la migración deja las CHECK validadas.

**Re-verificación de #326.**
- Solo `pasar_a_persona` con `cliente_lo_pidio` se adelanta a las demás llamadas. Una falta grave en
  la misma respuesta se conserva con cualquier motivo de paso: etiqueta «Amenaza o acoso», nota de
  advertencia y `grave: true` en `asistente.paso_a_persona`.
- El detector de «pide una persona» ya no toma «¿me atiende alguien del equipo…?». Un tercero que pide
  una persona («mi esposa quiere hablar con una persona», un familiar del titular) sí cuenta: pasar de
  más es lo seguro.
- El validador de «persona» de los textos de estilo: «como» solo cuenta con un rol («como tu asesor»);
  después de «te atiende» o «aquí», o antes de «te saluda», un nombre propio se rechaza salvo que sea
  una palabra de área (Soporte, Atención, Ventas, Equipo…) o el nombre del asistente («te atiende
  Carlos de Acme», «te atiende el licenciado Carlos» y «Carlos te saluda» no; «te atiende Soporte
  Acme» y «el equipo de Ventas» sí); el nombre real de la empresa activa (el valor de `{empresa}`)
  escrito tal cual vale («Te saluda TurboNet»); otro nombre da 422 con «Si es el nombre de la empresa,
  usa {empresa}»; y «técnico» después de una palabra de área («Soporte Técnico») no es un rol; un rol posesivo («tu asesora») cuenta en toda la oración, aunque venga después de
  una coma.

### 17.13 El asistente vende

Diseño aprobado por el PM: `.claude/integration/asistente-ventas.md` (parte 1). Resumen del contrato:

- **Acción `vender`** del perfil (`AccionesAsistente.vender`, apagada de fábrica y ausente en los
  perfiles guardados antes = `false`). Va con las acciones de dinero: solo con la categoría del último
  mensaje en `responde_solo`; se apaga por cola (`accionesApagadas: ["vender"]`).
- **Herramientas** (actor `asistente_ia`, canal `ia`, permisos `nucleo.PermisosAsistenteVentas()` solo
  en el contexto de esas herramientas): `registrar_interesado(nombre, direccion, plan_interes_id?)` →
  `conversaciones.crear_prospecto` (origen `otro`, `origenDetalle` «WhatsApp · asistente de IA», teléfono
  de la conversación, notas «Dicho por el cliente, sin verificar»); `evaluar_cobertura()` → guarda la
  última ubicación de WhatsApp del periodo en el prospecto (`prospectos.editar`) y corre
  `factibilidad.evaluar`, **solo** si el prospecto lo registró el asistente, no tiene una factibilidad
  manual y está en `nuevo`, `contactado` o `factibilidad` (si no, pasa a ventas sin tocar nada); al modelo solo le llega el resultado y una frase fija; `ver_planes()` →
  `comercial.Planes` (filtrados por el router de la última factibilidad viable; `cotizaciones.crear`, el
  permiso de ese caso de lectura, solo en el contexto de esa llamada); `pasar_a_ventas(resumen)`
  → pasa a una persona con `motivoPaso: "venta"` y una nota con el número del prospecto, la cobertura y
  lo que falta. Registrar y evaluar no se ofrecen a un cliente asociado, con un número en varios clientes
  ni con un `prospectoRestringido` (entonces ninguna de las cuatro).
- **Reglas del servidor:** un prospecto por conversación (ya ligado = se reconoce); el prospecto abierto
  del número se liga (mensaje de sistema `prospecto_vinculado`) y si el número no es su principal pasa a
  ventas; «hay cobertura», «llegamos a tu zona», «cubrimos», «damos servicio en tu zona», «dentro del
  área de cobertura» y parecidos (también los negativos) solo con una factibilidad viable del
  prospecto; precios solo los de `ver_planes`. Nunca cotiza, gana, asigna ni firma.
- **Ajustes:** `ventas` en `GET/POST /asistente/ajustes` (`VentasAsistente`): `prospectosPorDiaEmpresa`
  (1–500, 30) y `coberturasPorDia` (1–10, 3). El tope de la empresa se comprueba con candado dentro de
  la transacción que crea el prospecto.
- **Lo que cambia en la API:** `actividadAsistente.tipo` suma `prospecto_registrado`;
  `asistente.motivoPaso` suma `venta`; `AccionDescrita.tipo` de «Pruébalo» suma `vender`.
