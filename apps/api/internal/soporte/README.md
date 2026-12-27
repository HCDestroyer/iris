# soporte

Tickets de soporte con SLA por categoría y prioridad, calendario laboral y feriados de Guatemala,
conversación (mensajes públicos y notas internas), historial y cron de SLA. Schema `soporte`.

## Qué hace

- **Acciones** (`POST /api/v1/tickets/{id}/<acción>`, permiso `tickets.<acción>`; nunca PATCH):
  `crear` (`POST /tickets`), `asignar`, `responder`, `nota-interna`, `escalar`,
  `poner-en-espera`, `reanudar`, `resolver`, `reabrir`, `cerrar`, `fusionar`. Lecturas con
  `tickets.ver`: `GET /tickets` (cursor y filtros), `/tickets/{id}`, `/tickets/{id}/mensajes`,
  `/tickets/{id}/eventos`, `/categorias`, `/slas`. Las notas internas (y el motivo de una fusión
  en el historial) solo salen con `tickets.ver_notas` y nunca por el canal `portal`.
- **Filtro de cliente en `GET /tickets`** (contrato con Argos, A7): el nombre es `clienteId`;
  `cliente_id` es su alias (igual `servicio_id` de `servicioId`), y si llegan los dos con valores
  distintos responde 422 `validacion`. Con un token (de integración, como el de Argos, o de API
  de una persona) la lista exige `clienteId`: sin él, 422 `filtro_cliente_requerido`, salvo que el
  token tenga `tickets.listar_todos`. Un token nunca supera los permisos de su dueño: solo puede
  llevarlo el token de un admin (que tiene todos) o de un usuario con un rol a medida que lo
  incluya; ningún otro rol base lo trae. Los tokens personales de supervisor, lectura, etc. que
  listaban sin filtro ahora reciben 422: deben filtrar por cliente o pedir a un admin un rol con
  ese permiso. Las personas del panel no cambian. Un parámetro de consulta que la ruta no conoce
  responde 422 `validacion` (regla `desconocido`), para que un filtro mal escrito no devuelva los
  tickets de toda la empresa.
- **Resumen de la bandeja** (`GET /tickets/resumen`, `tickets.ver`, caso `resumir_tickets.go`):
  para el Inicio del panel, las pestañas de vistas y la barra lateral. Con el mismo alcance y
  empresa que `GET /tickets`: contadores de los vivos (`activos`, `mios`, `sinAsignar`,
  `enEspera`, y de nuevo/abierto `slaEnRiesgo`, `slaVencidos`, `slaVenceHoy` antes del fin del
  día en Guatemala), hasta 5 `urgentes` (SLA de resolución en riesgo o vencido, el que vence
  antes primero) y `dias`: hoy y los 6 anteriores (días de Guatemala) con creados, resueltos (sin
  fusionados), resueltos con SLA y dentro de él, y vencidos (sin los en espera). Solo lectura: no
  audita al terminar bien ni emite eventos.
- **Estados:** `nuevo → abierto` (asignar o responder) `⇄ en_espera` (poner en espera / reanudar)
  `→ resuelto` (desde nuevo, abierto o en espera) `→ abierto` (reabrir) `→ cerrado` (desde
  resuelto; desde nuevo, abierto o en espera con motivo; fusionar). Cerrado es final. Una acción
  fuera de su estado responde 422 `transicion_invalida`; con `version` vieja, 409.
- **SLA:** el ticket copia al crearse los objetivos (minutos de respuesta y de resolución) del SLA
  de su categoría, o del SLA por defecto, para su prioridad. Con calendario cuentan solo los
  tramos laborales fuera de feriados (hora de `America/Guatemala`); sin calendario, 24/7.
  `en_espera` pausa la resolución (no la respuesta); el tiempo en `resuelto` también es pausa si se
  reabre. Escalar la prioridad recalcula desde el inicio los relojes que no se cumplieron (una
  primera respuesta ya dada conserva su objetivo y vencimiento). Riesgo = 80 %.
- **Cron** (`TrabajadorSLA`, River, cada minuto, único por minuto): procesa todo lo pendiente
  hasta ahora y emite `ticket.sla_en_riesgo` y `ticket.sla_vencido` una sola vez por ticket,
  reloj (`respuesta`/`resolucion`), umbral y vencimiento (`soporte.ticket_sla_alertas`): si el
  vencimiento se corre (reanudar, reabrir, escalar), el nuevo plazo vuelve a alertar.
- **Alcance:** las listas y acciones respetan el alcance del permiso (zona o cuadrilla del ticket,
  o asignado al actor) y la empresa activa. Fuera del alcance de lectura, 404; visible pero sin
  alcance para la acción, 403 `fuera_de_alcance`.
- **Empresa activa** (middleware de I1): con empresa activa, solo sus tickets (otro id = 404) y
  se crea en ella (otra en el cuerpo: 422 `empresa_no_coincide`). **Sin conector** (sin empresas
  registradas) solo los de `empresa_id` null, y se crea con null. El actor sistema ve todas y,
  con empresas registradas, indica una registrada al crear. Al asignar, el responsable debe
  operar en la empresa del ticket (422 `asignado_fuera_de_empresa`). `soporte.tickets`,
  `ticket_mensajes` y `ticket_eventos` se registran para la adopción
  (`POST /empresas/{id}/adoptar-sin-empresa`).
- **Origen:** `correo`, `telegram`, `horus` y `argos` solo los declara una integración o el
  sistema; `portal`, solo el canal portal (422 `origen_no_permitido`).
- **Asignar:** el responsable es una persona activa con `tickets.ver` y alcance sobre el ticket
  (global, su zona o la cuadrilla asignada); si no, 422 en `usuarioId`. La cuadrilla es del
  catálogo de agenda: existe, activa y de la empresa del ticket (si no, 422 en `cuadrillaId`).
- **Idempotencia:** `crear`, `responder` y `nota-interna` guardan la `Idempotency-Key` (por
  credencial, índice único). Si la clave se reclama y la petición se repite, devuelven lo que
  ya se creó en vez de duplicarlo; las demás acciones lo toleran con `version` y su estado.
- **Argos:** guarda `cliente_id`, `servicio_id` y `zona_id` (opcionales) y, sin conector, los
  datos de contacto capturados a mano. No llama a Argos. `zona_id` y `cuadrilla_id` tienen llave
  foránea al catálogo de agenda: la zona indicada debe existir, estar activa y ser de la empresa
  (422 en `zonaId`); la del portal sale de la ficha de Argos y se copia al catálogo si falta.

## Cliente de otro servidor Argos (`cliente_externo.go`, contrato con Argos 0.20.0 §16)

Un ticket puede ser de un cliente de otro servidor Argos: **solo atención**. El 877 de otro servidor es otra
persona que el 877 del Argos conectado, así que nunca entra en `cliente_id`, `servicio_id` ni `zona_id`, ni en la
instantánea, las copias de Argos (`CopiarDatos`), los cobros, el portal, los webhooks o los eventos.

- **Crear:** `POST /tickets` con `clienteExterno { servidorUid, empresaId, clienteId, servicioId? }`, excluyente
  con `clienteId` y `servicioId`. Exige `tickets.crear`, `clientes.directorio` y una persona con su sesión. Iris
  lee la ficha (`argos.LeerDirectorio`) **antes** de la transacción; del navegador solo se aceptan los ids. El
  servidor propio da 422 `cliente_propio`. Con el permiso limitado por zona, hay que indicar una zona de Iris.
- **Copia:** `soporte.ticket_cliente_externo`, con lo que permite §16.1 y nada más (no hay columna de dirección).
  El teléfono es el móvil o, si no tiene, el fijo. Nombre, teléfono y correo se copian al contacto en lo que la
  persona no escribió: por eso la lista, la búsqueda y la encuesta por correo no cambian.
- **La base lo impide:** `tickets.cliente_externo` con su check y la llave (`ticket_id`, `es_externo`) →
  (`id`, `cliente_externo`). Ningún camino deja `cliente_id` y cliente externo a la vez.
- **Refrescar:** `POST /tickets/{id}/refrescar-cliente-externo` (`tickets.ver`), al abrir el ticket. Lee por
  `servidor_uid` solo si la copia tiene más de 15 minutos y quien mira puede; siempre responde 200 con
  `resultado`. Cambia el contacto solo donde sigue siendo el que se copió. Lo que el nivel leído no trae (el
  servicio, o el teléfono y el correo si no vienen) se conserva de la copia. Con 404 `cliente_no_encontrado`
  (problem+json; un 404 de un proxy no cuenta) anonimiza; con `cliente_fuera_de_empresa` (existe, pero ya no en esa
  empresa; 0.20.1) responde `fuera_de_empresa`, conserva la copia y anota `fuera_de_empresa_en`: por 15 minutos no
  lo vuelve a preguntar; con otro error también la conserva y lo dice.
- **Anonimizar**, en una transacción y en **todos** los tickets con esa ficha: la copia, el contacto copiado (uno
  cambiado a mano se queda), el destinatario de sus correos salientes (la fila y su estado quedan; uno pendiente ya
  no sale), y la dirección y el nombre de los correos que mandó: en `correos_entrantes`, en el
  autor de sus mensajes y en el autor y la primera línea de las notas «Correo de … no verificado». Deja una nota. La auditoría lleva los
  tickets de la empresa de quien refrescó y el total. Una lectura más vieja que lo ya guardado no revive los datos
  ni los borra. **No se borra** el texto libre: asunto, mensajes, cuerpo de los correos y comentario de la encuesta.
- **Respuestas:** `Ticket.soloAtencion` y `Ticket.clienteExterno` en todas. A una integración (Argos, Horus) solo
  la marca: sin `clienteExterno`, con `contacto` vacío y, en la conversación, «Cliente» como autor y sin la dirección
  en las notas de correo. Historial:
  `GET /tickets?servidorUid=&clienteExternoEmpresaId=&clienteExternoId=` (los tres), con la empresa y el alcance de
  siempre; parte del índice de `ticket_cliente_externo`.
- **Idempotencia:** `nucleo.idempotencia` guarda la respuesta sin contacto ni `clienteExterno`
  (`nucleo.GuardarEnLugar`). Repetir la clave devuelve el mismo ticket así; completo, en `GET /tickets/{id}`.
- **Fusionar:** un externo solo se cierra en otro externo de la misma ficha (servidor, empresa y cliente), nunca en
  uno normal: el caso seguiría en un ticket que sí acepta órdenes. Uno normal sin cliente ni órdenes sí se cierra en
  un externo (cerrado es final: no se reabre ni acepta órdenes). Lo demás, 422 `fusion_invalida`.
- **Órdenes:** un ticket externo no lleva ninguna, de ningún tipo (`ordenes.crear`, `tickets.crear_orden`,
  `conversaciones.crear_orden`, asistente): 422 `ticket_solo_atencion`, en `TicketParaOrden` con el ticket bloqueado.
  Lo que la petición traía (dirección, contacto, descripción) va como `***` en la auditoría. Excepción aceptada: si
  quien la manda no tiene permiso de crear órdenes, el 403 sale antes de leer el ticket y lo que escribió queda en
  `auditoria.acciones`. La visita llega en F4.
- **Llamadas:** `POST /telefono/llamar` con el `ticketId` marca el número de la copia (o el contacto del ticket) y la
  llamada queda ligada al ticket, sin cliente, aunque un cliente de este Argos tenga el mismo número. La de un cliente de
  este Argos no se vincula a un ticket externo (422 `cliente_distinto`). Al anonimizar se borra el número de las
  marcadas desde el ticket (`de_ticket_externo`) y de las de su número; la fila (cuándo, quién, cuánto duró) queda. No se
  toca una del teclado vinculada a mano ni una entrante de un número suyo anterior: pueden ser de otra persona.
- **Respuesta por correo:** igual que en un ticket local: reanuda el que está en espera, reabre el resuelto y, si está
  cerrado (es final), abre uno nuevo que lo menciona. Ese nuevo es del **mismo cliente externo**, solo atención: hereda
  la copia (con su `leido_en`) y el contacto del cerrado, sin leer nada de Argos. Solo si escribe el contacto del
  ticket con el remitente verificado y la copia no está anonimizada; si no, es un ticket normal sin cliente, como hoy.
- **Encuestas, correo, SLA e incidentes** funcionan por el contacto y el ticket. La encuesta por correo de un ticket externo
  se manda igual: es parte de la atención, y su destinatario se borra al anonimizar. **Portales:** no lo ven (filtran
  por `cliente_id`). **Reincidencias:** no se evalúan (sin cliente ni servicio).
- **Auditoría:** el contacto de un ticket externo va como `***` en `auditoria.acciones` y `auditoria.cambios` (no se
  puede borrar después).
- **No hay** acción para asociar, cambiar o quitar el cliente externo de un ticket existente: Iris tampoco permite
  cambiar el `cliente_id` de un ticket.

## Entrada por correo (IMAP) y respuesta por SMTP

Paquete de protocolo en `correo/` (IMAP con go-imap v2, MIME con go-message, SMTP con
`net/smtp`); la lógica, en `buzones.go` y `correo_*.go`.

- **Buzones** (`soporte.buzones`, `/api/v1/buzones`): `GET` lista y detalle (`buzones.ver`), `POST`
  crear (`buzones.crear`, nace inactivo), `POST /{id}/editar` (`buzones.editar`, con `version`),
  `/activar` y `/desactivar` (`buzones.activar`/`desactivar`) y `/probar` (`buzones.editar`).
  Las acciones de escritura y `probar` exigen el permiso con **alcance global** (un supervisor de
  zona recibe 403); ver y listar, con cualquier alcance. `probar` lee y descifra en una
  transacción corta, conecta fuera de toda transacción con un plazo total de 20 s (no se renueva
  por paso) y audita el resultado en otra transacción corta. Empresa: la activa (null sin conector), como los tickets. Solo TLS (`tls` implícito o `starttls`
  obligatorio; si el servidor no ofrece STARTTLS se corta antes del LOGIN) con el certificado
  verificado. Contraseñas IMAP y SMTP cifradas con `IRIS_CLAVE_CIFRADO` (AES-GCM, atadas al
  buzón); nunca salen en respuestas, logs, errores ni auditoría (`***`). Editar host, puerto,
  TLS o usuario exige volver a escribir la contraseña. SSRF: IP interna escrita → 422
  `destino_no_permitido`; al conectar, `argos.DestinoPermitido` sobre la IP resuelta, salvo
  `IRIS_CORREO_REDES_PERMITIDAS`.
- **Lectura** (`soporte.programar_buzones` cada minuto → `soporte.leer_buzon`, único por buzón):
  UID mayores que el guardado con la misma UIDVALIDITY (la primera vez, o si cambió, solo los no
  leídos). Cada correo se guarda en `correos_entrantes` (único por buzón y `Message-ID`) y avanza
  `ultimo_uid` en la misma transacción; solo después se marca leído (o se mueve a la carpeta de
  procesados). Más grande que `IRIS_CORREO_TAMANO_MAX`: solo cabeceras. Errores resumidos en
  `buzones.ultimo_error`.
- **Límites MIME:** con más de 50 `boundary=`/`multipart/` en el crudo no se analiza el cuerpo
  (solo cabeceras); el recorrido se corta a las 100 partes, 10 niveles de anidamiento o 2 MiB de
  cuerpo analizado, y respeta el plazo (10 s por correo). Si se supera un límite, el correo se
  guarda igual con `truncado = true` y `limite` = `tamano`, `mime_anidado`, `partes`,
  `profundidad`, `bytes` o `tiempo` (el cursor avanza: un correo hostil no traba el buzón) y el
  ticket lleva una nota que lo explica, con lo que se alcanzó a leer.
- **Verificación del remitente** (`correo/autenticacion.go`): el `From` lo escribe cualquiera.
  Cada buzón tiene `authservId` (el authserv-id que pone en `Authentication-Results` el servidor
  que recibe para él, RFC 8601); vacío = no se confía en ninguna cabecera y **nada queda
  verificado**. Solo cuenta el primer bloque contiguo, desde arriba, de cabeceras con ese id (las
  de más abajo las pudo escribir el remitente; el servidor debe quitar las que lleguen con su id).
  Verificado = `dmarc=pass` (con `header.from` = dominio del From, si viene) o `dkim=pass` con
  `header.d` (o `header.i`) alineado al dominio del From (igual o dominio padre con al menos un
  punto). SPF solo no basta. Se guarda en `correos_entrantes.verificado` y `autenticacion`.
- **Proceso** (`soporte.procesar_correos`, único por buzón, en orden): autorespuestas y rebotes
  (`Auto-Submitted`, `Precedence`, `X-Autoreply`, MAILER-DAEMON/postmaster, `multipart/report`,
  `Return-Path: <>`) y correos del propio buzón se ignoran. Respuesta si `In-Reply-To`/`References`
  apuntan a una respuesta enviada o a un correo ya ligado (mismo buzón), o si el asunto trae
  `[TK-…]` **y** el remitente es el contacto del ticket; el ticket debe ser de la empresa del
  buzón; si estaba fusionado, va al destino; si está cerrado, abre otro que lo menciona (y sigue su
  cliente externo, si tenía). En ese
  ticket (el destino, tras una fusión) **solo el contacto del ticket** (dirección normalizada)
  **con el remitente verificado** entra como mensaje público del cliente (`autor_tipo = cliente`,
  canal `correo`, sin la cita) y cambia el estado: `en_espera → abierto` (reanuda) y `resuelto →
  abierto` (reabre). Cualquier otro (tercero en CC, reenvío, From falsificado o sin verificar)
  queda como **nota interna** «correo de X no verificado / no es el contacto» (`resultado =
  nota_interna`, `motivo = remitente_no_es_contacto | remitente_no_verificado`): no cambia
  estado, contacto ni destinatario, y no emite `ticket.respondido` ni `ticket.estado_cambiado`.
  Si no hay ticket, ticket nuevo (origen `correo`, categoría y prioridad del buzón, remitente como
  contacto); puede entrar sin verificar, pero queda con `contacto.verificado = false` (el panel lo
  muestra). HTML → texto (sin scripts ni estilos), adjuntos solo como metadatos (se listan en el
  mensaje).
- **Salida** (suscriptor de `ticket.respondido` → `soporte.enviar_correo`): mensaje público de un
  agente en un ticket de origen correo → un `correos_salientes` por mensaje (idempotente). El
  destinatario es **siempre el contacto del ticket** (`contacto_correo`), nunca «el último
  remitente» ni otros remitentes ligados; buzón e `In-Reply-To`/`References` del último correo de
  ese contacto que entró como mensaje del cliente. `Re: [TK-…] asunto`, `Message-ID` fijo (un
  reintento sale igual) y sin `Auto-Submitted` (la escribió una persona). Sin SMTP en el buzón o
  sin contacto, no sale.

## Tickets desde Horus (`horus.go`)

Suscriptor `soporte.horus` (en `cmd/worker`, `SuscribirHorus`) de los eventos internos que publica
el conector (I1): `horus.router_estado_cambiado`, `horus.servicio_infra_cambiado`,
`horus.hallazgo_abierto` y `horus.hallazgo_resuelto`. Casos de uso de actor sistema
(`tickets.horus_*`, Acceso `Autenticado` + solo sistema).

- **Idempotencia:** `soporte.horus_eventos`, una fila por `entrante_id` reclamada en la misma
  transacción (`INSERT … ON CONFLICT DO NOTHING`): un evento repetido, o el mismo en dos workers a
  la vez, no hace nada dos veces (el segundo espera el COMMIT del primero). Dos eventos distintos de
  un mismo router se serializan con un advisory lock por tipo, empresa y router; los índices únicos
  parciales `tickets_maestro_router_uq` / `_infra_uq` (un maestro **no cerrado** por router o
  servicio de infraestructura y empresa) lo garantizan en la base.
- **Orden:** Horus reintenta y puede desordenar. `soporte.horus_estados` guarda el último estado y
  `ocurrido_en` por clave (router o servicio de infraestructura + empresa; hallazgo + empresa). Un
  evento con `ocurrido_en` igual o anterior al guardado queda `obsoleto` y no hace nada: un «caído»
  más viejo que el último «arriba» no abre maestro, y un «arriba» más viejo que la caída que abrió
  el maestro no propone resolver. Si `hallazgo_resuelto` llega antes que un `hallazgo_abierto` más
  viejo, **no se abre ticket** (Horus ya lo dio por resuelto); una apertura posterior al resuelto
  (Horus lo reabrió) sí abre.
- **Caída (`caido`):** sin maestro → abre uno: categoría `incidente_red` (SLA `red_24_7`),
  prioridad alta, origen `horus`, asunto «Caída de router X (#id)», `maestro = router|infra`,
  `router_id` / `infra_id`, nota interna con la hora. Maestro abierto → nota (y se descarta una
  propuesta de resolver pendiente). Maestro **resuelto ≤ 24 h antes de la caída**
  (`VentanaReapertura`, medida con `ocurrido_en` de Horus, no con la hora de proceso) → se reabre
  (`resuelto → abierto`) y se avisa a los hijos de la nueva caída (nota pública, job de abajo). Resuelto hace más → se cierra («nueva caída») y se abre otro que lo
  menciona. Cerrado es final: se abre otro.
- **Vuelve (`arriba`):** nota y **propuesta** de resolver (`tickets.propuesta = resolver`, emite
  `ticket.resolucion_propuesta`); nunca resuelve solo. La propuesta se ve en `Ticket.propuesta` y se
  descarta en cualquier cambio de estado. Sin maestro abierto, nada.
- **Propuesta por cierre de orden** (`ProponerPorOrden`, lo llama campo en la transacción del
  cierre): nota interna y, si el ticket sigue abierto y no quedan otras órdenes abiertas,
  `propuesta = resolver` con `propuesta_origen = orden` y `propuesta_orden_id`
  (`Ticket.propuesta.origen` / `ordenId`); emite `ticket.resolucion_propuesta` con `origen =
  orden`, `orden_id` y `entrante_id = null`. No pisa una propuesta de Horus (solo la nota); Horus
  sí reemplaza una de orden con la suya. `DescartarPropuestaDeOrden` la quita (con nota) cuando
  el ticket vuelve a tener una orden abierta. `propuesta_origen` null se lee como `horus`
  (filas de la versión anterior; la restricción lo tolera durante el despliegue).
- **Hijos:** al crear un ticket (panel, API, portal; no los de origen `horus`) con cliente y sin
  `ticketPadreId`, si la instantánea de Argos (`integracion.argos_servicios.router_id`) pone su
  servicio (o, sin servicio, todos los servicios del cliente con maestro abierto) en **un solo**
  router con maestro abierto de la misma empresa, el ticket nace hijo (`ticket_padre_id`) con una
  nota interna «Vinculado automáticamente…». Si hay maestro de router y de infraestructura del
  mismo router, gana el de router. Sin instantánea, o con varios routers posibles, no se vincula.
- **Al resolver el maestro** (`tickets.resolver`) se encola en la misma transacción el job
  `soporte.avisar_hijos` (River, único por maestro, aviso y versión; `avisos_hijos.go`), que avisa
  en tandas de 200 (`TandaAvisos`, una transacción cada una) a cada hijo no cerrado: mensaje público
  de Iris con la solución, `ticket.respondido` (si el hijo vino por correo, sale por correo al
  contacto: la salida acepta mensajes públicos de agente o de Iris), `TocarTicket` (sube su
  versión) y historial `aviso_incidente` (en `GET /tickets/{id}/eventos`, en el enum de
  `EventoTicket`). Idempotente por `soporte.avisos_hijos`. Los hijos no
  cambian de estado. Lo mismo con «reabierto» cuando Horus reabre el maestro.
- **Hallazgo abierto:** solo si la categoría tiene regla **activa** en `soporte.reglas_hallazgos`
  (`categoria_horus` → `categoria_id` y prioridad de Iris; la de la empresa gana a la global, aunque
  esté inactiva; la semilla trae `equipo_infectado` y `cpe_firmware_vulnerable` inactivas; se
  administran por SQL por ahora). Un ticket por hallazgo (`tickets_hallazgo_uq`): del cliente que
  resolvió Argos (descripción pública genérica, sin IP) o sin cliente con el motivo
  (`motivo_sin_cliente`) en la descripción. La IP, el resumen y «Ver en Horus» (`url_horus`) van
  en una nota interna y en `Ticket.incidente`.
- **Hallazgo resuelto:** nota y propuesta: `resolver` si está abierto, `cerrar` si ya está
  resuelto; cerrado, solo la nota.
- **Empresa:** la del evento. Sin empresas registradas (sin conector), los tickets van con empresa
  null. Con empresas, un evento sin empresa (o con una no registrada) **no crea nada**: queda en
  `horus_eventos` (`sin_empresa` / `empresa_no_registrada`) y se emite `soporte.horus_descartado`.
  Una regla de negocio que impide crear (p. ej. la categoría de la regla está inactiva) queda como
  `error` con la misma alerta, sin reintentos; un error de base se reintenta (relay).

## Caídas repetidas y falla general desde Argos (`red_argos.go`, `red_ajustes.go`, contrato con Argos 0.13.0 §3.11, B29 y B30)

Suscriptor `soporte.argos_red` (en `cmd/worker`, `SuscribirArgosRed`) de los eventos internos que
publica el conector ya validados: `argos.caidas_repetidas`, `argos.falla_general_abierta` y
`argos.falla_general_cerrada`. Casos de actor sistema (`tickets.argos_caidas`,
`tickets.argos_falla_general`); idempotentes por `soporte.red_eventos` (una fila por `entrante_id`) y
serializados por empresa con un advisory lock. Un evento de una empresa que Iris no tiene no hace nada
(`empresa_no_registrada`).

- **Umbrales por empresa** (`soporte.red_ajustes`; sin fila = de fábrica): `GET /tickets/ajustes-caidas`
  (`tickets.ver`) y `POST` (`tickets.configurar_caidas`, admin y supervisor, sin límite de zona; con
  `version`, 0 = de fábrica; emite `soporte.caidas_ajustes_cambiados`). De fábrica: 3 caídas en 60 min,
  20 tickets de caídas en 10 min y 24 h de espera de la respuesta del cliente tras una falla general.
- **Caídas (B29)**, en este orden: bajo el umbral (menos sesiones o ventana de Argos más larga que la de
  la empresa) no hace nada; si el servicio está en una falla general abierta, nota en el ticket
  general; si hay un ticket de caídas abierto del servicio, nota en él; si hay una «posible falla
  general» abierta en la empresa que todavía agrupa (sin padre, o creada hace menos de 10 min), nota en
  ella; una que ya confirmó una falla general no se traga las caídas nuevas; si la empresa ya tiene N tickets de caídas de Argos en
  los últimos 10 min, no abre otro: abre la posible falla general (`maestro = posible_falla`, una
  abierta por empresa), le agrupa como hijos los de esos 10 min y emite `soporte.posible_falla_general`
  (la campana de supervisión); si no, abre el ticket de caídas (categoría `caidas_repetidas`, prioridad
  media, origen `argos`), que se vincula como cualquier otro.
- **Falla general (B30)**, por incidente y empresa (`soporte.incidentes_red`, `incidente_red_servicios`):
  - Abierta: un ticket general por `incidente_id` (`maestro = falla_general`, `incidente_red`, alta);
    otro webhook del mismo incidente suma servicios, y `argos.falla_general_servicios` suma los que el
    conector verificó después. Si antes llegó el cierre (`soporte.incidentes_red_cierres`) o la apertura
    ya trae `hasta`, no abre nada. Si el mismo alcance se cerró hace menos de 30 min, se reusa (y
    reabre) su ticket, salvo que el job de los 30 min ya lo haya cerrado: entonces uno nuevo. Si el alcance es un router con maestro de Horus abierto, ese maestro
    es el ticket general (y Horus avisa a los hijos: la falla no manda su apertura ni su cierre). Al
    reusar un general, todos los hijos abiertos del incidente anterior pasan al incidente nuevo (los que
    esperaban verificar vuelven a abierto) y reciben su apertura; el «falla resuelta» atrasado del
    incidente viejo no les llega (el tope de 6 h no cuenta la del incidente reusado). Absorbe como hijos los tickets **de conectividad** (`categorias.conectividad`:
    `sin_servicio`, `intermitencia`, `lentitud`, `caidas_repetidas`) abiertos de los servicios
    afectados creados después de `desde`, también los hijos de la posible falla (que pasa a ser hija); y
    mientras siga abierta, los tickets nuevos de conectividad de esos servicios nacen hijos. Cada hijo
    queda registrado con el incidente que lo absorbió (`soporte.incidente_red_hijos`): el cierre y los
    avisos tocan solo esos.
  - Aviso de falla (job `soporte.avisar_hijos` con `incidente`): mensaje público «hay una falla en la
    red de tu zona», sin servicio ni dirección, solo a los hijos del incidente con cliente, uno por
    cliente e incidente y como máximo uno cada 6 h por cliente entre incidentes
    (`soporte.avisos_falla_clientes`, con un candado por cliente). Con el incidente ya cerrado, la
    apertura no sale (queda registrada sin mensaje), y un hijo que se crea mientras se cierra la falla
    lee el incidente con candado compartido: espera al cierre y ya no nace hijo. Los jobs de estos avisos
    no son únicos (River cuenta `running` en la unicidad): un hijo absorbido mientras uno corre encola
    otro, y dos del mismo aviso se turnan con un candado; cada uno emite `soporte.aviso_falla`, que la mensajería manda por
    WhatsApp (plantillas `falla_general` y `falla_general_resuelta`) con las reglas de §6.5.
  - Cerrada: el ticket general se resuelve y el job `soporte.cerrar_falla_general` lo cierra a los 30 min
    si no se reusó (con el candado de la empresa, como la apertura); si una persona lo reabre y lo vuelve
    a resolver, se programa otro cierre. La posible falla general hija del ticket general se resuelve. Los hijos del incidente no se
    cierran: si Horus ya confirmó su router arriba, se resuelven; los `abierto` pasan a `en_espera` para
    verificar con el cliente (su respuesta los reanuda; si no responde en `verificacionHoras`, 24 de
    fábrica, el job `soporte.vencer_verificacion` lo devuelve a abierto y avisa al asignado:
    `soporte.verificacion_vencida`); los `nuevo` se quedan igual, con una nota. Un aviso de cierre por
    cliente e incidente y como máximo uno cada 6 h por cliente, nunca a un hijo ya resuelto.
  - Si el ticket general es el maestro de Horus, el cierre solo deja una nota: sus hijos no se mueven ni
    reciben aviso hasta que Horus confirme. Cuando Horus avisa que un router volvió, se resuelven con un
    mensaje al cliente solo los hijos que esperan verificar: siguen colgando del ticket general de su
    incidente ya cerrado, están en espera desde el cierre, el cierre fue hace menos de
    `verificacionHoras` la falla empezó antes del aviso de Horus y es el incidente más reciente del hijo; de la empresa del router (uno
    compartido: las empresas de sus servicios), por tandas de 200.
  - La bandeja trata un servicio del cliente en una falla general abierta como «falla masiva» para la
    guardia fuera de horario (`RouterCaidoDelCliente`).
- **No hecho todavía:** resolver un hijo cuando la sesión PPP confirma que el servicio volvió: Argos no
  manda a Iris ningún aviso de sesión levantada (solo Horus confirma hoy).

## Portal del cliente (`portal.go`, `rutas_portal.go`)

Casos con `Acceso: auditoria.Cliente` (actor cliente de la sesión `iris_portal`, canal `portal`),
rutas bajo `/api/v1/portal/` (tag `portal`, seguridad `portal`). Cliente y empresa salen siempre de
la sesión; un ticket de otro cliente o de otra empresa da 404 (en `verificarAcceso`, que también
usan `tomar` y `leer`). El cliente ve un `TicketPortal` reducido (sin asignación, SLA, notas,
historial ni datos de Horus) y solo los mensajes públicos (`MensajePortal`, autor
`cliente|agente|sistema`, sin ids de usuarios).

| Método y ruta | Qué hace |
| --- | --- |
| `GET /portal/tickets?estado=&cursor=&limit=` | Sus tickets, más recientes primero. |
| `GET /portal/tickets/{id}` | Detalle (`afectadoPorIncidente`, `puedeConfirmar`). |
| `GET /portal/tickets/{id}/mensajes` | Mensajes públicos (asc, cursor). |
| `POST /portal/tickets` | `asunto`, `descripcion`, `categoriaId?` (de `GET /portal/categorias`), `servicioId?` (suyo según la instantánea). Origen `portal`, prioridad media, contacto y zona de la ficha de Argos (si no hay, el nombre de la sesión). Se vincula al maestro abierto como cualquier ticket. `Idempotency-Key`. |
| `POST /portal/tickets/{id}/responder` | `cuerpo`, `version?`. Mensaje del cliente: `en_espera → abierto`, `resuelto → abierto` (como el correo); cerrado → 422. Emite `ticket.mensaje_cliente`. `Idempotency-Key`. |
| `POST /portal/tickets/{id}/confirmar-solucion` | `version`. `resuelto → cerrado`; si no, 422 `transicion_invalida`. |
| `GET /portal/categorias` | Activas con `visible_portal` (globales y de su empresa). |

**Topes anti spam** (conteos en la base por `cliente:<empresa>:<cliente>`, con advisory lock por
cliente; configurables): tickets del portal abiertos (`IRIS_PORTAL_TICKETS_ABIERTOS`, 10) y
creados en la última hora (`IRIS_PORTAL_TICKETS_POR_HORA`, 20) → 429 `demasiados_tickets` (una
creación repetida con la misma `Idempotency-Key` no cuenta); mensajes del cliente por el portal en
el último minuto, en todos sus tickets (`IRIS_PORTAL_MENSAJES_POR_MINUTO`, 10; la descripción del
ticket cuenta) → 429 `demasiados_mensajes`. `afectadoPorIncidente` es true solo si el maestro
(padre) sigue en nuevo, abierto o en espera. Un mensaje del cliente que no cambia el estado no
sube la `version` (portal y correo).

Lógica común con el panel en funciones internas: `crearTicket` (también la usa Horus),
`reactivarPorCliente` (también el correo), `tomar`, `cerrar`. Las claves de idempotencia del
cliente son `cliente:<empresa>:<cliente>|<clave>`.

## Portal del cliente de Argos (`portal_argos.go`, `rutas_portal_argos.go`, `adjuntos_portal.go`)

Contrato con Argos 0.9.0 §11 (B8, B13) y §11.10 de 0.12.1 (B28). Argos llama servidor a servidor con
el `token_portal` bajo `/api/v1/integraciones/argosisp/portal/clientes/{cliente_id}`: `GET /categorias`,
`GET /tickets`, `GET /tickets/{ticket_id}`, `…/mensajes`, `…/adjuntos/{adjunto_id}`, `POST /tickets`,
`POST …/responder` y `POST …/confirmar-solucion` (permisos `portal_argos.*`).

- La sesión la resuelve `argos.SesionPortal` (token, `X-Iris-Empresa`, `X-Argos-Portal-Sesion`,
  `X-Iris-Contacto`, tope del conector, cliente por la instantánea o por Argos, caché de contactos).
  Cada acción audita `en_nombre_de { cliente_id, empresa_id, metodo, sesion }` con el actor «Argos
  (portal) · cliente `<id>`».
- Vista del ticket en `snake_case`: `completa` o `reducida` (sesión `ip`, o ticket del servicio que
  no abrió el contacto de la sesión: sin asunto ni mensajes). El agente sale con su nombre de pila.
- Origen `portal_argos`; el primer mensaje y las respuestas son del cliente con canal `portal_argos`.
  Los topes son los de `/soporte` (compartidos) y, con un contacto, además los suyos.
- Adjuntos por `multipart/form-data` (parte `datos` y hasta 3 `archivos` de 10 MB), solo JPEG, PNG y
  PDF (0.14.2: HEIC y WebP, 422 `mime_no_permitido`). Al leer el cuerpo solo se mira el encabezado:
  40 MP y unos 200 MB decodificada, contando lo que el decodificador guarda aparte (JPEG progresivo, CMYK o RGB y PNG entrelazado; los marcadores se recorren como `image/jpeg` y, si no aparece el SOF, se cuenta como progresivo) (`422 imagen_demasiado_grande`). La recodificación (sin ningún
  metadato del original) corre dentro del caso de uso, después del ticket, el permiso y los topes, con
  2 a la vez en el proceso como máximo (lleno: `503 recodificacion_ocupada` con `Retry-After`). PDF tal
  cual. Descarga con `nosniff`, `sandbox` y el nombre saneado en `filename*`.
- Si Iris no conocía al cliente y Argos no respondía, el ticket se crea con `cliente_revision =
  pendiente`; el job `soporte.conciliar_clientes_portal` (cada 5 min) lo valida al volver Argos y, si
  no era de la empresa, lo marca `no_coincide` con una nota interna para revisión.

## Encuesta de satisfacción (`encuestas.go`, `rutas_encuestas.go`)

- **Cuándo:** al pasar un ticket a `resuelto` (salvo el maestro de un incidente de red, sin
  cliente) y al cerrar con éxito (`exitosa`) una orden de instalación o visita (campo llama a
  `GenerarEncuestaOrden` en la transacción del cierre). Una viva por ticket y una por orden
  (índices únicos que excluyen las `anuladas`).
- **Anulación:** si el ticket se reabre (reabrir, o el cliente responde por portal o correo a un
  resuelto) o se fusiona, su encuesta pendiente pasa a `anulada` en la misma transacción
  (`encuesta.anulada`); la siguiente resolución genera otra. Responderla da 410 `encuesta_anulada`.
- **Token:** enlace `<IRIS_BASE_URL>/encuesta#<token>`, de un solo uso, vence a los 7 días. En la
  base solo quedan `token_hash` (SHA-256) y una `semilla` aleatoria; el token es
  `HMAC-SHA256(clave, semilla)` con una clave derivada de `IRIS_CLAVE_CIFRADO` (`ClavesEncuestas`,
  también la anterior en una rotación). Sin clave, el token es aleatorio y no se puede volver a
  mostrar.
- **Envío:** si el ticket (el de la orden, si tiene) tiene correo de contacto, hay un buzón activo
  con SMTP de su empresa (el del último correo del contacto si cumple, con `In-Reply-To`), clave e
  `IRIS_BASE_URL`: `canal = correo`, fila en `correos_salientes` con `encuesta_id` y job
  `soporte.enviar_correo` (el cuerpo se arma al enviar; si ya está respondida, vencida, anulada o
  sin enlace, se anota el error y no se reintenta). Si no, `canal = enlace`.
- **Panel:** `GET /api/v1/encuestas` (`encuestas.ver`: admin, supervisor, soporte) **nunca trae el
  enlace** (el personal no debe responder la encuesta que lo califica); `enlaceDisponible` dice si
  se puede pedir. `POST /api/v1/encuestas/{id}/enlace` (`encuestas.compartir`: admin, supervisor,
  soporte) lo devuelve, auditado (quién; token como `***`), solo pendiente y de canal `enlace` (por
  correo, 409 `encuesta_por_correo`). Filtros de la lista: `desde`, `hasta`, `calificacion`,
  `entidad`, `estado` (`pendiente`, `respondida`, `vencida`, `anulada`), `ticketId`, `ordenId`;
  empresa activa y alcance por zona o cuadrilla (copiados al crear). El agregado es
  `GET /api/v1/reportes/satisfaccion` (módulo reportes).
- **Público** (`Acceso: Publico`; el middleware de identidad ignora la cookie del panel en
  `/api/v1/encuestas/publica/`): el token va siempre en el cuerpo. `POST …/publica/consultar
  { token }` (número, fecha, empresa, estado, vence; nada personal) y `POST …/publica/responder
  { token, calificacion 1–5, comentario? ≤ 1000 }` (guarda IP y User-Agent ≤ 255). Repetir la misma
  respuesta → 200 sin cambios; otra → 409 `encuesta_respondida`; vencida → 410 `encuesta_vencida`;
  anulada → 410 `encuesta_anulada`. Token inválido → 404 `encuesta_no_encontrada` sin auditar
  (contados, log con muestreo); más de 1000 inválidos por minuto (de todos) → los inválidos responden
  429 `demasiados_intentos` en vez de 404, pero un token válido siempre entra (el caso de uso se
  ejecuta siempre, como el canje del portal). El freno es por IP (la real, con
  `IRIS_PROXIES_CONFIABLES`): pasados 30 tokens inválidos en 10 minutos, los inválidos de esa IP
  responden 429 con `Retry-After` (un token válido entra igual; solo un token sin forma de token se
  corta antes de la base); las demás IP no lo pagan. La red del compose (`IRIS_RED_COMPOSE`) y los
  proxies no cuentan: detrás del proxy del host todos llegan con la IP del gateway (`nucleo.LimiteIP`). Token y
  comentario como `***` en la auditoría.

## Rendimiento (prueba de carga de I5)

- **Cron de SLA:** `AlertasSLAPendientes` lee solo los tickets vivos con un reloj en riesgo (los
  índices parciales `tickets_sla_respuesta_idx` / `tickets_sla_resolucion_idx`, BitmapOr) y mira
  las alertas ya emitidas por ticket con la llave primaria de `ticket_sla_alertas`: su costo no
  crece con la historia. Las alertas se emiten en lotes de 200 (`LoteSLAPorDefecto`), cada uno en
  su transacción con su fila de auditoría (`RevisorSLA`); la idempotencia sigue siendo el `INSERT …
  ON CONFLICT DO NOTHING` en la transacción del evento.
- **Búsqueda `q` de la bandeja:** índices GIN de trigramas (`pg_trgm`, `fastupdate = off`) sobre
  `numero`, `asunto` y `contacto_nombre`; la consulta no cambió (`ILIKE '%…%'`).
- `internal/soporte/carga` siembra 60 000 tickets de un año, compara la consulta anterior del cron
  con la nueva (mismo resultado), verifica los planes con `EXPLAIN` y mide.

## Eventos que emite

`ticket.creado`, `ticket.asignado`, `ticket.estado_cambiado`, `ticket.respondido`,
`ticket.escalado`, `ticket.fusionado`, `ticket.sla_en_riesgo`, `ticket.sla_vencido`,
`ticket.resolucion_propuesta`, `ticket.mensaje_cliente`, `soporte.horus_descartado`,
`correo.recibido`, `buzon.creado`, `buzon.actualizado`, `buzon.activado`, `buzon.desactivado`,
`encuesta.enviada`, `encuesta.respondida`, `encuesta.anulada`, `soporte.posible_falla_general`,
`soporte.caidas_ajustes_cambiados`, `soporte.aviso_falla`, `soporte.verificacion_vencida`,
`ticket.cliente_externo_cambiado`.
Payloads en `.claude/integration/contratos/eventos.md`.

## Eventos que consume

`ticket.respondido` (salida por correo; idempotente por mensaje) y `horus.router_estado_cambiado`,
`horus.servicio_infra_cambiado`, `horus.hallazgo_abierto`, `horus.hallazgo_resuelto` (tickets desde
Horus; idempotentes por `entrante_id`), `argos.caidas_repetidas`, `argos.falla_general_abierta` y
`argos.falla_general_cerrada` (caídas y falla general; idempotentes por `entrante_id`) y
`argos.falla_general_servicios` (servicios verificados después; sumarlos otra vez no duplica nada).

## Pruebas

`IRIS_DB=iris_test_i2 go test ./internal/soporte/` (Postgres real): calendario (horario, fin de
semana, feriados y medio día), transiciones válidas e inválidas, permisos y alcance, auditoría y
outbox, `version` → 409, idempotencia por HTTP, pausa del SLA y cron idempotente.
`revision_test.go` cubre los hallazgos de la revisión de la PR #5 y `empresa_test.go` la empresa
activa (aislamiento A/B por HTTP, modo sin conector, asignación y adopción). `correo_test.go`, con
un IMAP en memoria (`imapmemserver`) y un SMTP falso con TLS de una CA de prueba
(`correo_falso_test.go`): ticket nuevo, respuesta por número y por `In-Reply-To`, duplicado por
`Message-ID`, autorespuesta y rebote, HTML, reanudación por UID, otra empresa, contraseña cifrada y
nunca expuesta, TLS exigido (sin STARTTLS no hay LOGIN; CA desconocida), SSRF, envío idempotente y
las rutas HTTP. `correo/mensaje_test.go`: HTML, cita, charsets, cabeceras sin inyección, límites
MIME y verificación con `Authentication-Results`. `revision_correo_test.go` cubre la revisión de
seguridad de la PR #8: secuestro del hilo (tercero y From sin verificar → nota interna; respuesta
al contacto; fusión), MIME anidado profundo (< 1 s, no traba el siguiente), From falsificado,
`probar` sin transacción durante la red y con plazo total, y alcance global de `buzones.*`.
`horus_test.go`: caída con dos webhooks entregados dos veces en paralelo → un maestro; hijos por
servicio, por cliente y por el portal; sin instantánea u otro router, no; arriba → propuesta;
resolver el maestro → aviso público y `ticket.respondido` en cada hijo; reapertura dentro de 24 h y
maestro nuevo después; índice único; servicio de infraestructura; empresa (sin conector, sin
empresa, no registrada); hallazgos con y sin regla, regla de empresa que apaga la global, con y sin
cliente, repetido, error de negocio y resuelto (propuesta de resolver y de cerrar); y el camino real
outbox → relay → suscriptor. `portal_test.go`: por HTTP con el middleware real, crear (ficha,
idempotencia por cliente, categoría y servicio ajenos), mensajes sin notas internas, aislamiento
entre clientes y empresas, sin acceso al panel ni del panel al portal, reanudar, reabrir,
confirmar (409 y 422); y los casos `Cliente` frente a los `ConPermiso`.
`revision_horus_test.go` (revisión de la PR): eventos de Horus fuera de orden (arriba antes que un
caído viejo, arriba más viejo que el maestro, ventana por `ocurrido_en`, hallazgo resuelto antes que
abierto), aviso a los hijos en tandas e idempotente, topes del portal y versión sin cambio.
