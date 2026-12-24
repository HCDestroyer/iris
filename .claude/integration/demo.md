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
- `mensajeria/en_linea.go` (siembra de la bandeja): `ProcesarEntrante` (el job
  `mensajeria.procesar_entrante`, antes solo en `export_test.go`), `EnviarMensajeConv` (un intento del
  job `mensajeria.enviar_mensaje`) y `FijarRecibirLlamadas` (lo que hace POST
  `/llamadas/recibir/encender|apagar`). Uso interno de `iris demo`, sin cambiar validaciones ni
  comportamiento.
- `notificaciones`: `demo.go`, `correo.go`, `enviar.go`.
- I2 · `soporte/correo_salida.go` y `soporte/correo/smtp.go` (destino ficticio).
- I3 · `packages/ui` (`FranjaDemo`) y `apps/web` (encabezado del panel y de `/campo`); I4 ·
  `apps/movil` (`InsigniaDemo`, sesión y encabezado).

Regla para quien agregue una salida nueva: pregunta `demo.Cortar` con la empresa del envío antes de
abrir la conexión (con la marca ilegible, reintenta) y rechaza `demo.RechazarFicticio`; con su prueba
de dos empresas.

## Pedidos

- **Argos §15 (acordado, espejado en `contratos/argosisp.md`):** `es_demo` del canje y del enlace ya
  enciende la marca (también con el Argos falso de las pruebas). **Bloqueado por el contrato:** §15
  pide que Iris relea las empresas (revisión periódica, activar o reactivar, «Releer empresas» y
  webhook de una empresa desconocida) y retire sin borrar una que Argos desactivó, pero §2.5 solo
  define las empresas del canje y no hay ruta de Argos para leerlas (ni `empresas[]` en
  `GET /integraciones/iris/estado`). **Pedido a Argos (PR enlazada en los dos repos):** una lectura
  de las empresas del alcance del token con `{ id, nombre, nit, activa, es_demo }` (por ejemplo
  `empresas[]` en `GET /integraciones/iris/estado`). Con ella, en Iris: la etapa `empresas` relee,
  la acción «Releer empresas» con su permiso, el webhook de una empresa desconocida y el retiro.
- **Argos (cerrado en argos-isp#491):** datos ficticios (+44 de Ofcom para ficción,
  `@argos-demo.invalid`, NIT `99…`, CUI del municipio 99). Iris los reconoce en `nucleo/demo` y usa
  los mismos rangos para lo suyo.
