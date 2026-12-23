# demo

Siembra del demo de Argos + Iris (`iris demo`, [runbook](../../../../docs/runbooks/demo.md)). Solo
corre con `IRIS_DEMO=1` (`nucleo/demo`, que además corta todo envío real) y sobre los clientes que
trajo la primera sincronización con Argos: Iris nunca inventa clientes.

- Comprueba: bandera, conector de Argos activo, última sincronización `completa`, al menos 1000
  clientes (`--minimo`) y que no haya tickets, órdenes, conversaciones ni prospectos ajenos al demo.
- Escribe por los casos de uso (actor `sistema`, canal `consola`): auditoría y eventos como en
  producción. Lo generado queda en `demo.registro` con una clave estable: volver a correr completa lo
  que falte; otra semilla sobre un demo sembrado pide `--reiniciar`.
- Hoy siembra los usuarios de demo (uno o más por rol base, `@iris.argos-demo.invalid`, contraseña
  al azar impresa una vez). Atención, campo y ventas: PRs siguientes.

Emite los eventos de los casos de uso que llama (`usuario.creado`, `usuario.rol_asignado`, …); no
consume ninguno.
