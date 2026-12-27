# Tablero de Iris (fuente única de verdad)

**Regla:** toda sesión o agente que trabaje en Iris lee este archivo antes de empezar. Lo actualiza al tomar una tarea, al abrir una PR, al integrarla y al terminar. Vive en la rama `tablero` y se sube directo, sin PR: `git fetch origin tablero && git checkout tablero && git pull`, editar, commit y `git push origin tablero`. Si el push choca, se hace `pull` y se vuelve a subir; nunca se fuerza.

- Una tarea la toma **una sola sesión**: va su nombre en «Quién». Si ya tiene dueño, no se toca.
- Estados: ⬜ en lista · 🟡 en curso · 🔵 PR abierta (en pruebas o revisión) · ✅ integrada · ⛔ bloqueada (y por qué).
- El porcentaje de cada frente = tareas ✅ / tareas totales del frente.

Última actualización: 27 dic 2026 · 0.59.0 publicada (directorio en su propia pantalla); auditoría de seguridad integrada; tickets externos: correo (#465) y llamadas (#466) integrados, para la próxima versión

## Resumen

| Frente | Avance | Integradas | En curso / PR | En lista |
| --- | --- | --- | --- | --- |
| Rediseño estilo Argos (fases 1–5) | 100 % | 12 | 0 | 0 |
| Pantallas de operación al estilo Argos | 100 % | 6 | 0 | 0 |
| Centralita y teléfono | 88 % | 14 | 2 | 0 |
| Contrato 0.16.0: claves de los equipos | 75 % | 3 | 1 | 0 |
| Robustez e idempotencia | 100 % | 7 | 0 | 0 |
| Asistente que vende | 100 % | 3 | 0 | 0 |
| Mapa y rutas | 100 % | 10 | 0 | 0 |
| Clientes de otros Argos (directorio) | 93 % | 13 | 0 | 1 |
| Auditoría de seguridad | 100 % | 10 | 0 | 0 |
| Pendientes del PM | — | — | — | 8 |

## Versiones

| Versión | Estado |
| --- | --- |
| 0.45.0 | ✅ publicada (4 dic) |
| 0.46.0 | ✅ publicada (8 dic) |
| 0.47.0 | ✅ publicada (8 dic) |
| 0.48.0 | ✅ publicada (9 dic) |
| 0.49.0 | ✅ publicada (11 dic): colgar desde Iris (#388), claves de equipos (#380), Tickets, historial de llamadas, empresa activa en centralita, errores con texto, reset-password por consola, guía de la centralita (#386) |
| 0.51.0–0.55.0 | ✅ publicadas (12–22 dic) |
| 0.56.0 | ✅ publicada (24 dic): empresa demo (#430, #436), espejo 0.15.1 (#437), mapa y rutas |
| 0.57.0 | ✅ publicada (25 dic, #439): Programar visita (#438, #441), «Cómo llegar» con el mapa de Iris (#440), cambio de tipo de servicio B36 (#442, #443) |
| 0.58.0 | ✅ publicada (26 dic, #449): auditoría de seguridad (#445–#451, #453, #458), firma v2 de webhooks (0.19.0), directorio de clientes (0.20.0 y 0.20.1), conexiones a la base (#460), acción fija en el teléfono (#444) |
| 0.59.0 | ✅ publicada (26 dic, #464): directorio en su propia pantalla `/directorio` (#463). APK de prueba: faltan los secretos de Android |
| 0.50.0 | ✅ publicada (11 dic): avisos sin tapar, menú nuevo, Servidor de IA en Ajustes, Mapa, Comercial, Reportes, Agenda, sin «En pruebas» en WhatsApp, Ajustes de la app de campo, asistente que vende (#381, #387), llamadas WhatsApp+centralita a la vez (#391), guía de la centralita con el caso real (#390, #392, #368), lista de Ajustes estable (#397) |

## Rediseño estilo Argos

| Estado | Tarea | PR | Quién |
| --- | --- | --- | --- |
| ✅ | Fase 1: piezas del kit | #319 | — |
| ✅ | Fase 2: Ajustes con catálogo, 4 grupos | #338 #346 #349 #352 | — |
| ✅ | Fase 3: secuencias «N de M» y pasos | #337 #340 #341 #342 | — |
| ✅ | Fase 4: isla dinámica y barra del teléfono | #331 | — |
| ✅ | Fase 5: confirmaciones por nivel, color y reportes | #329 #330 #332 #333 #334 #335 #336 | — |
| ✅ | Inicio al estilo Argos y actividad reciente | #357 #363 | — |
| ✅ | Filas sin caja dentro de las tarjetas | #360 | — |
| ✅ | Fase 2: Servidor de IA en el marco de Ajustes | #385 | agente-marco |
| ✅ | Fase 4: grupos nuevos del menú; «Más» a pantalla completa y cajón de perfil | #384 | agente-marco |

## Pantallas de operación al estilo Argos

| Estado | Tarea | PR | Quién |
| --- | --- | --- | --- |
| ✅ | Órdenes | #369 | — |
| ✅ | Tickets | #371 | otra sesión |
| ✅ | Mapa | #372 | otra sesión |
| ✅ | Comercial | #373 | otra sesión |
| ✅ | Reportes | #374 | otra sesión |
| ✅ | Agenda | #377 | otra sesión |

## Centralita y teléfono

| Estado | Tarea | PR | Quién |
| --- | --- | --- | --- |
| ✅ | Confirmar la huella nueva del certificado | #354 | — |
| ✅ | Asignar extensión a cualquier usuario activo | #358 | — |
| ✅ | Teléfono web con varias empresas | #359 #361 | — |
| ✅ | Panel y API en una IP interna | #362 | — |
| ✅ | Empresa activa visible y copiar la conexión | #365 | otra sesión |
| ✅ | Historial de llamadas | #366 | otra sesión |
| ✅ | Caso completo del teléfono en el manual | #368 | otra sesión |
| ✅ | Quitar «En pruebas» de las llamadas de WhatsApp | #364 | otra sesión (prueba real hecha) |
| ✅ | El aviso emergente no debe tapar las acciones de la página | #383 | agente-marco |
| ✅ | La Issabel no alcanza al teléfono de Iris (PJSIP_EUNSUPTRANSPORT al mandar OPTIONS) | #386 | agente-telefono-wss |
| ✅ | Colgar desde Iris corta la llamada (BYE del navegador en entrantes) | #388 | agente-telefono-wss |
| ✅ | Pruebas negativas del From de una entrante (revisión de #388) | #393 | agente-telefono-wss |
| ✅ | Llamadas de WhatsApp y centralita a la vez (un solo ocupado, avisos apilados, una barra) | #391 | agente-llamadas-unificadas |
| ✅ | Guía de la centralita con el caso real | #390 | agente-doc-centralita |
| ✅ | «Qué configurar en Issabel» en la pantalla, igual que la guía | #392 | agente-doc-centralita |
| 🔵 | Llamar por la empresa (centralita) en la app de Android | #412 | agente-movil-telefono |
| 🔵 | Rechazar llamadas que suenan más de un minuto (INVITE vivo mientras suena) | #411 | agente-telefono-wss |
| 🔵 | Teléfono: 409 después de Probar y "no disponible" en campo (y en campo: llamada transparente, micrófono y audio en el teléfono; teclado físico; aviso sin audio) | #414 | agente-telefono-version |

## Contrato 0.16.0 con Argos: claves de los equipos del cliente

| Estado | Tarea | PR | Quién |
| --- | --- | --- | --- |
| ✅ | Espejo del contrato | #345 | — |
| ✅ | Implementación en Iris (claves de los equipos: app de campo, cola cifrada, pendiente y panel) | #380 | agente-claves |
| ✅ | Interruptor «Exigir claves al cerrar» en Administración → App de campo (no existe aún la pantalla de ajustes de campo) | `agente-ajustes-campo` | #382 |
| ✅ | Claves de los equipos en la app de Android (con cifrado local) | #398 | agente-movil-claves |

## Otros

| Estado | Tarea | PR | Quién |
| --- | --- | --- | --- |
| ✅ | Error de cliente con su texto; recarga solo por versión nueva | #370 | otra sesión |
| ✅ | `iris user reset-password` por consola | #376 | otra sesión |
| ✅ | Diseño del asistente que vende (aprobado por el PM) | #375 | otra sesión |
| ✅ | Asistente que vende: implementación (herramientas, topes, interruptor «Vender») | #381 | agente-ventas |
| ✅ | «Motivo cuando no suena» (señal de la centralita por receptor) | #387 | agente-ventas |
| ✅ | Regla del tablero en CLAUDE.md §12 | #379 | iris-lider |
| ✅ | Identidad visual de la app de Android (alertas, campos, hojas, animaciones e indicadores) | #399 | agente-movil-identidad |
| ✅ | Textos del técnico sin nombres de sistemas | #402 | agente-textos-tecnico |
| ✅ | Contrato 0.16.1: ruta de cada plantilla de WhatsApp para Argos (abrir en Iris con autologin) | #405 | agente-plantillas-ruta |
| ✅ | Logo e ícono de la app de Android (ícono adaptable, splash claro/oscuro, notificación) | #409 | agente-movil-logo |

## Robustez e idempotencia

| Estado | Tarea | PR | Quién |
| --- | --- | --- | --- |
| ✅ | La lista de Ajustes no se corre bajo el puntero («Cómo agenda visitas» entraba tarde y el clic en «Argos y Horus» abría «Usuarios»; e2e sso.spec.ts:236) | #397 | agente-ajustes-clic |

## Mapa y rutas (pedido del PM, 23 dic)

| Estado | Tarea | PR | Quién |
| --- | --- | --- | --- |
| ✅ | Diagnóstico y maquetas (mapa del despacho, ruta del día, mapa del técnico) | — | agente-mapa |
| ✅ | Autoruta: ahorro frente al orden original, prioridad, punto de partida elegible y recálculo como borrador | #427 | agente-mapa |
| ✅ | Ubicación en vivo por SSE en el mapa del despacho (servidor) | #428 | agente-mapa |
| ✅ | La ruta del día llega al teléfono con su recorrido (y las republicadas durante el día) | #429 | agente-mapa |
| ✅ | Panel: mapa y ruta del día nuevos | #433 | agente-mapa |
| ✅ | App del técnico en `/campo`: su ruta en el mapa, también sin señal | #434 | agente-mapa |
| ✅ | App de Android: su ruta en el mapa | #432 | agente-mapa |
| ✅ | Preparar los datos de calles (OSRM) en producción: `irisctl maps prepare` | #426 | agente-mapa |
| ✅ | Nombre del cliente en las paradas del panel (pedido del PM, 24 dic) | #435 | agente-mapa |
| ✅ | «Cómo llegar» abre primero el mapa de Iris, web y Android (pedido del PM, 24 dic) | #440 | agente-mapa |

## Diciembre 24–25

| Estado | Tarea | PR | Quién |
| --- | --- | --- | --- |
| ✅ | Empresa demo por empresa (contrato 0.18.0) y su seguimiento | #430, #436 | agente-demo |
| ✅ | Espejo de la 0.15.1 completada (argos-isp#500) | #437 | iris-lider |
| ✅ | «Programar visita»: una sola acción para asignar y programar (servidor y panel) | #438, #441 | agente-programar |
| ✅ | «Cómo llegar» abre primero el mapa de Iris | #440 | líder del mapa |
| ✅ | B36: orden de cambio de tipo de servicio; Iris informa la 0.18.0 (espejo en argos-isp#505) | #442, #443 | agente-b36 |
| ✅ | Acción principal fija abajo en las fichas del teléfono y «Volver» con `hayPantallaDetras()` | #444 | agente-accion-fija |
| ✅ | Auditoría de seguridad: identidad y ACL, multiempresa, integraciones y archivos, web/app/infra (detalle abajo) | #445–#451, #453, #458 | auditores |

## Auditoría de seguridad (pedido del PM, 26 dic)

| Estado | Tarea | PR | Quién |
| --- | --- | --- | --- |
| ✅ | Cabeceras y CSP del panel, Next al día, PWA sin datos tras revocar, CI fijado | #445 | auditores |
| ✅ | Topes por IP, red del proveedor de IA y subidas por dueño | #446 | auditores |
| ✅ | Sin datos de clientes de otra empresa en órdenes libres, push y guardias | #447 | auditores |
| ✅ | Go 1.27.5 y dependencias sin vulnerabilidades conocidas | #448 | auditores |
| ✅ | Solo administradores prestan números a otra empresa | #450 | auditores |
| ✅ | MFA sin fuerza bruta, bloqueo por IP y autologin con confirmación | #451 | auditores |
| ✅ | Firma v2 de los webhooks (contrato 0.19.0) y viñeta «Etiqueta» | #453, #456 | auditores, líder |
| ✅ | Hallazgos bajos (plantillas por empresa, paradas sin servicios, Ollama/AMI solo en la LAN) | #458 | auditores |
| ⬜ | Actualizar gobwas/ws cuando cumpla 2 semanas (después del 27 dic) | — | — |
| ⬜ | Hacer obligatorio el job de govulncheck (ajuste del repo, PM) | — | — |

## Clientes de otros Argos: buscar y abrir tickets (pedido del PM, 26 dic)

Propuesta: rama `agente/directorio-clientes`, `.claude/integration/propuestas/directorio-de-clientes.md`.

| Estado | Tarea | PR | Quién |
| --- | --- | --- | --- |
| ✅ | Contrato 0.20.0 §16 acordado; espejo (argos-isp#526) | #452 | agente-mapa |
| ✅ | Maquetas: buscador, crear ticket y ticket «solo atención» (mostradas al PM) | — | agente-mapa |
| ✅ | F2 servidor: búsqueda y ticket con cliente externo (apagado hasta la 0.20.0) | #454 | agente-mapa |
| ✅ | F2 pantallas del panel y manual | #457 | agente-mapa |
| ✅ | El remitente de un correo no se copia en la auditoría de `correos.registrar` | #455 | agente-mapa |
| ✅ | Prueba de punta a punta contra Argos real (F1, argos-isp#529) | — | agente-mapa |
| ✅ | Conexiones suficientes a la base en el worker (hallado en esa prueba) | #460 | agente-mapa |
| ✅ | Encender: Iris informa la 0.20.0 | #459 | agente-mapa |
| ✅ | Contrato 0.20.1: `cliente_fuera_de_empresa` y segunda prueba real (argos-isp#530) | #462 | agente-mapa |
| ✅ | Lo escrito al abrir una pantalla se perdía al arrancar el chat (hallado en esa prueba) | #461 | agente-mapa |
| ✅ | Directorio en su propia pantalla del panel (`/directorio`) y fuera de crear ticket (pedido del PM, 26 dic) | #463 | agente-mapa |
| ✅ | Una llamada desde un ticket externo queda ligada a ese ticket | #466 | agente-mapa |
| ✅ | Respuesta por correo a un ticket externo cerrado: abre un seguimiento del mismo cliente (cerrado es final, como los locales) | #465 | agente-mapa |
| ⬜ | Encenderlo en producción: Iris ≥ 0.59.0, Argos ≥ 1.49.1 primero en los servidores dueños y sus pantallas de configuración | — | — |

## Pendientes del PM

- ⬜ Secretos de Android para firmar la app.
- ⬜ Plantilla neutra de WhatsApp aprobada en Meta.
- ⬜ Configuración del asistente (y encender «Vender» si se quiere).
- ⬜ Restringir el contexto `from-iris` en la Issabel (runbook 9.3.1) y confirmar colgar con 0.50.0.
- ⬜ Instalar la 0.59.0 en producción y avisar (para avisar a Argos).
- ⬜ Número de núcleos del servidor (`nproc`); con ≤ 4, recuperar los eventos con `fallido_en` del outbox.
- ⬜ Decidir la acción principal de la ficha de ticket en el teléfono.
- ⬜ Hacer obligatorio govulncheck en las reglas de la rama `main`.
- ✅ Firewall de Iris y reenvío del 3478 en el MikroTik (11 dic).
- ✅ Llamada real de WhatsApp (11 dic).
- ✅ Visto bueno al diseño del asistente que vende (11 dic).

## En lista (sin empezar)

- ⬜ Frases incompletas en `docs/ui/guia.md`, sección «Reportes al estilo Argos».
- 🔵 App nativa (fase 2): `AlmacenSqlite` cifra las operaciones sensibles (claves de equipos, datos del titular) con la llave en el llavero del sistema (#398, agente-movil-claves).
