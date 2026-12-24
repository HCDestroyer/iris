# demo

Siembra del demo de Argos + Iris en una **empresa de prueba** (`iris demo --empresa N`,
[runbook](../../../../docs/runbooks/demo.md)) sobre los clientes que trajo la sincronización con
Argos: Iris nunca inventa clientes y nunca toca otra empresa. También `iris empresa demo`
(`empresas.marcar_demo`) y `--reiniciar` (`demo.reiniciar`).

- Comprueba: la empresa marcada demo, última sincronización `completa`, al menos 1000 clientes de esa
  empresa (`--minimo`) y que no tenga tickets, órdenes, conversaciones ni prospectos ajenos al demo.
- Escribe por los casos de uso (actor `sistema`, canal `consola`): auditoría y eventos como en
  producción. Lo generado queda en `demo.registro` con una clave estable: volver a correr completa lo
  que falte; otra semilla sobre un demo sembrado pide `--reiniciar`.
- Siembra 27 usuarios (solo en esa empresa, `@iris.argos-demo.invalid`, contraseña al azar impresa
  una vez) y tickets de 6 meses con su historia (reloj del módulo; `created_at`/`updated_at` llevados a
  la hora de la historia). Todo con `demo.ConHistoria`: no sale como webhook a Argos.

Emite los eventos de los casos de uso que llama (`usuario.creado`, `ticket.*`, `encuesta.*`…) y
`empresa.actualizada` (campos `[demo]`) al marcar; no consume ninguno.
