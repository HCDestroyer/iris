# nucleo/demo

Bandera de instalación `IRIS_DEMO=1` (solo el valor exacto `1`). En una instalación de demostración
Iris no manda nada fuera: cada salida real pasa por aquí y, con la bandera, se corta **antes de abrir
la conexión** con `demo.ErrEnvio`.

- `Bloquear(salida)`: para un envío que no es HTTP (SMTP, SIP) o como primera línea de una función.
- `Cliente` / `Transporte(base, salida, regla)`: envuelve un cliente HTTP. `Todo` corta toda
  petición (Meta, FCM); `Escrituras` solo las que llevan `Idempotency-Key` o `X-Webhook-Id`
  (escrituras y webhooks a Argos u Horus), y deja pasar las lecturas.
- `Control(salida, base)`: envuelve el `Control` de un `net.Dialer`, para clientes que viven fuera
  de Iris (`internal/voz`).
- `TelefonoFicticio`, `CorreoFicticio`, `NITFicticio`, `CUIFicticio` y `BloquearDestino`: datos
  ficticios del demo (Ofcom +44, `.invalid`, NIT `99…`, CUI del municipio 99); con la bandera, un
  envío a uno de ellos se niega con `ErrDestinoFicticio` antes del apagado general.
- `Anunciar(log)`: línea de log al arrancar `iris`, `worker` y `mensajeria`.

No emite ni consume eventos. Lista de salidas cortadas y diseño del demo:
`docs/runbooks/demo.md`.
