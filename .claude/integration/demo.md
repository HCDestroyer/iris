# Integración del agente «demo»

Dueño de: `apps/api/internal/nucleo/demo`, `apps/api/cmd/iris` (comando `iris demo`, PRs siguientes),
`docs/runbooks/demo.md` e `infra/demo/`.

## Ganchos en carpetas de otros frentes (una línea cada uno, PR 1)

La bandera `IRIS_DEMO=1` corta cada salida real antes de abrir la conexión. Se tocaron, sin
cambiar su comportamiento sin la bandera:

- I1 · `internal/integracion/conector` (`NuevoHTTP`, `Cliente.unaCuerpo`): escrituras con
  `Idempotency-Key` y webhooks.
- `internal/mensajeria` (`Nuevo`: `HTTPMeta` y `HTTPArgos`; `whatsapp_cloud.go`: destino ficticio; `servidor_ia*.go`: `Control` del cliente
  de voz) y `mensajeria/sippuente.Conectar`.
- `internal/notificaciones` (`NuevoClienteFCM`, `ClienteFCM.Enviar`).
- I2 · `internal/soporte/correo` (`abrirSMTP`; `Enviar`: destino ficticio).
- `cmd/iris`, `cmd/worker`, `cmd/mensajeria`: una línea de log al arrancar.
- I3 · `packages/ui` (`FranjaDemo`) e I4 · `apps/movil` (`InsigniaDemo`): componentes de la franja
  «Demo» (decidida por el líder: la hace el agente demo). Se cablean al encabezado del panel, de
  `/campo` y de la app cuando `GET /yo` traiga `empresaActiva.demo` (diseño por empresa).

Regla para quien agregue una salida nueva: pásala por `demo.Bloquear`, `demo.Cliente`/`demo.Transporte`
o `demo.Control`, con su prueba que cuente cero conexiones con la bandera.

## Pedidos

- **Argos (cerrado en argos-isp#491):** datos ficticios (+44 de Ofcom para ficción,
  `@argos-demo.invalid`, NIT `99…`, CUI del municipio 99). Iris los reconoce en `nucleo/demo` y usa
  los mismos rangos para lo suyo.
