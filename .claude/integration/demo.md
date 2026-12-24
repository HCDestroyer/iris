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

- **Argos §15 (acordado, espejado en `contratos/argosisp.md`):** `es_demo` del canje y del enlace ya
  enciende la marca. Pendiente en Iris (I1): leer las empresas en la etapa §2.5, «Releer empresas»
  (revisión periódica, activar o reactivar, botón y webhook de una empresa desconocida) y el retiro de
  una empresa desactivada sin borrar.
- **Argos (cerrado en argos-isp#491):** datos ficticios (+44 de Ofcom para ficción,
  `@argos-demo.invalid`, NIT `99…`, CUI del municipio 99). Iris los reconoce en `nucleo/demo` y usa
  los mismos rangos para lo suyo.
