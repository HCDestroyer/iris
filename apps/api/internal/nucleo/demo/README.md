# nucleo/demo

Empresas de prueba (docs/runbooks/demo.md). El demo vive en la instalación real como una empresa
marcada `demo` (`nucleo.empresas.demo`, por `es_demo` de Argos o por `iris empresa demo`). No hay
apagado global.

- `Cortar(ctx, bd, empresas…)`: ¿el envío es de una empresa de prueba? Caché de 15 s por proceso
  (`Invalidar` al marcar). Con la marca ilegible devuelve `ErrMarcaIlegible`: el envío se reintenta,
  nunca se descarta.
- `RechazarFicticio`, `TelefonoFicticio`, `CorreoFicticio`, `NITFicticio`, `CUIFicticio`: datos
  ficticios acordados con Argos (+44 de Ofcom para ficción, `.invalid`, `example.com`, NIT `99…`, CUI
  del municipio 99); un destino ficticio se rechaza siempre, en cualquier empresa.
- `ConHistoria` / `EsHistoria`: la marca que pone `iris demo` en su contexto (nunca por HTTP); los
  eventos emitidos con ella no salen como webhooks a Argos si su empresa es demo.
- `AplicarMarcaArgos`: la marca que trae la sincronización (no se desmarca nunca desde Argos).

No emite ni consume eventos.
