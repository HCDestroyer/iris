# Integración del agente «demo»

Dueño de: `apps/api/internal/nucleo/demo`, `apps/api/cmd/iris` (comando `iris demo`, PRs siguientes),
`docs/runbooks/demo.md` e `infra/demo/`.

## Ganchos en carpetas de otros frentes

Cortes por empresa de prueba (docs/runbooks/demo.md §1.2); sin la marca, nada cambia:

- I1 · `integracion/outbox.go` (marca `historia_demo`), `nucleo/servidor/middleware.go` (la cabecera
  `X-Request-Id` no puede traer `demo-historia:`), `nucleo/identidad/empresas.go` (`demo` en
  `EmpresaResumen`), `integracion/pendientes/procesar.go` (`OperacionesEquipos`),
  `integracion/argos/atencion_asistente.go` (reconexión temporal). Migración del schema `demo` y las
  columnas `nucleo.empresas.demo*` e `integracion.outbox.historia_demo`; sqlc y OpenAPI regenerados.
- `mensajeria`: `demo_envio.go`, `conv_envio.go`, `envio.go`, `voz_salientes.go`,
  `telefono_llamar.go`, `webhooks.go`, `whatsapp_cloud.go` (destino ficticio).
- `notificaciones`: `demo.go`, `correo.go`, `enviar.go`.
- I2 · `soporte/correo_salida.go` y `soporte/correo/smtp.go` (destino ficticio).
- I3 · `packages/ui` (`FranjaDemo`) y `apps/web` (encabezado del panel y de `/campo`); I4 ·
  `apps/movil` (`InsigniaDemo`, sesión y encabezado).

Regla para quien agregue una salida nueva: pregunta `demo.Cortar` con la empresa del envío antes de
abrir la conexión (con la marca ilegible, reintenta) y rechaza `demo.RechazarFicticio`; con su prueba
de dos empresas.

## Pedidos

- **Argos:** `es_demo` en el recurso de empresas (texto con su PR): al llegar, la sincronización
  llama `demo.AplicarMarcaArgos` y se espeja `contratos/argosisp.md`.
- **Argos (cerrado en argos-isp#491):** datos ficticios (+44 de Ofcom para ficción,
  `@argos-demo.invalid`, NIT `99…`, CUI del municipio 99). Iris los reconoce en `nucleo/demo` y usa
  los mismos rangos para lo suyo.
