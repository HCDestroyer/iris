# Chat del equipo (panel)

Chat interno del equipo en el panel (`contratos/chat.md`): ícono con insignia en la barra superior,
panel lateral flotante sin telón (`PanelLateral`: flota sobre la página sin correrla), página `/equipo` y pestaña «Chat del equipo» de la orden.
Diseño y reglas: `docs/ui/guia.md`, «Chat del equipo en el panel».

- `proveedor.tsx`: un solo `MotorChat` (`@iris/sync/chat`) por usuario y empresa, con `chat.ver`;
  contadores de `GET /resumen`, «En vivo» / «Reconectando…», eliminar con «Deshacer» (5 s), el
  estado del panel lateral y los borradores del compositor por conversación (en memoria).
  El motor vive **junto** al panel, no lo envuelve: al arrancar o reintentar no puede cambiar el árbol de
  arriba, porque la pantalla se montaría otra vez y se perdería lo escrito (`e2e/chat-icono.spec.ts`).
- `panel-chat.tsx`: el ícono de la barra superior y el panel lateral. Con `chat.ver` el ícono se ve
  siempre: listo, o apagado y diciendo por qué (abriendo, no se pudo abrir con «Reintentar», o sin
  empresa activa con la lista para elegirla). Sin `chat.ver` no se muestra.
- `lista.tsx`, `conversacion.tsx`, `hilo.tsx`, `compositor.tsx`: lo mismo en los tres lugares.
- `dialogos.tsx`: «Nuevo mensaje» (persona o cuadrilla) y «Agregar persona» (`chat.supervisar`).
- Lógica sin React en `lib/chat/` (presentación, eliminaciones diferidas, llamadas fuera del motor).

**Eventos:** el panel no emite eventos de negocio; los emite la API (`chat.mensaje_enviado`,
`chat.mensaje_eliminado`, `chat.mencion`, `chat.miembro_agregado`, `chat.conversacion_creada`).
**Consume** el feed del chat (`EventoChat` por SSE o `/cambios`).

Pruebas: `lib/chat/*.test.ts`, `panel-chat.test.tsx`, `e2e/chat-equipo.spec.ts`, `e2e/chat-icono.spec.ts` (API falsa en `e2e/api-chat-panel.ts`) y
capturas en `e2e/capturas-chat.spec.ts`.
