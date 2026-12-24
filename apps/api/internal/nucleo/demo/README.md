# nucleo/demo

Empresas de prueba (docs/runbooks/demo.md). El demo vive en la instalación real como una empresa
marcada `demo` (`nucleo.empresas.demo`, por `es_demo` de Argos o por `iris empresa demo`). No hay
apagado global.

- `Cortar(ctx, bd, empresas…)`: ¿el envío es de una empresa de prueba o de una empresa **retirada**
  (Argos la desactivó o la sacó del alcance, contrato 0.18.0 §2.5)? Caché de 15 s por proceso
  (`Invalidar` al marcar, retirar o reactivar). Con la marca ilegible devuelve `ErrMarcaIlegible`: el
  envío se reintenta, nunca se descarta. `EsDemo` y `EsRetirada` leen cada marca por separado;
  `Marcas` las dos de una vez (los pendientes hacia Argos: demo es terminal, retirada se pospone).
  No separa demo de retirada: lo que hace algo real (llamadas, «Probar», reconexión, la Graph API de
  llamadas) usa `Decidir`, porque a una retirada se le responde distinto (422 `empresa_retirada` o un
  error temporal) y nunca se le da nada por hecho.
- `Decidir(ctx, bd, empresas…)`: lo que hace un envío en cola: `Sale`, `CorteDemo` (no sale y queda
  como enviado con `demo:…`) o `CorteRetirada` (no sale y **nunca** queda enviado ni entregado: se
  pospone `EsperaRetirada`, 5 min, sin gastar intentos, y sale al reactivarse). La demo gana sobre la
  retirada. Lo usan WhatsApp (avisos y bandeja), el correo de soporte, el correo del sistema, el push,
  las acciones que se rechazan (llamadas, «Probar», reconexión: 422 `empresa_demo` o
  `empresa_retirada`) y la Graph API de llamadas (demo: simulado; retirada: error temporal).
- `RechazarFicticio`, `TelefonoFicticio`, `CorreoFicticio`, `NITFicticio`, `CUIFicticio`: datos
  ficticios acordados con Argos (+44 de Ofcom para ficción, `.invalid`, `example.com`, NIT `99…`, CUI
  del municipio 99); un destino ficticio se rechaza siempre, en cualquier empresa.
- `ConHistoria` / `EsHistoria`: la marca que pone `iris demo` en su contexto (nunca por HTTP); los
  eventos emitidos con ella no salen como webhooks a Argos si su empresa es demo.
- `AplicarMarcaArgos`: la marca `es_demo` que trae Argos en el canje, el enlace y la relectura de
  empresas (`integracion/argos/empresas_releer.go`); no se desmarca nunca desde Argos. Si un
  administrador del servidor la quitó con `iris empresa demo --quitar --forzar`
  (`nucleo.empresas.demo_quitada_en`), `es_demo` ya no la vuelve a encender.

No emite ni consume eventos.
