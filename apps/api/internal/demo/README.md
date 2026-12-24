# demo

Siembra del demo de Argos + Iris en una **empresa de prueba** (`iris demo --empresa N`,
[runbook](../../../../docs/runbooks/demo.md)) sobre los clientes que trajo la sincronización con
Argos: Iris nunca inventa clientes y nunca toca otra empresa. También `iris empresa demo`
(`empresas.marcar_demo`) y `--reiniciar` (`demo.reiniciar`).

## Qué hace

- **Comprueba** la empresa marcada demo, la última sincronización `completa`, al menos 1000 clientes
  de esa empresa (`--minimo`) y que no tenga tickets, órdenes, conversaciones ni prospectos ajenos al
  demo. Si algo falla, no escribe nada.
- **Siembra por los casos de uso**, con un usuario de demo de la empresa (su rol, la empresa demo en su
  alcance; `comoUsuario`) o con el actor `sistema` para lo automático (`comoSistema`), y con el reloj de
  cada módulo en la hora de cada paso: auditoría, SLA y eventos como en producción.
  - 27 usuarios (solo en esa empresa, `@iris.argos-demo.invalid`, contraseña al azar impresa una vez),
    cada uno con la variante de demo de su rol (`admin_demo`, `supervisor_demo`…; `nucleo.RolesDemo`):
    ninguno tiene `empresas.todas`, un permiso sensible ni administración. Cada corrida, también con
    `--reiniciar`, les quita cualquier rol con un permiso prohibido (instalaciones sembradas antes con
    los roles base) por `usuarios.quitar_rol` y cualquier empresa distinta de la demo por
    `usuarios.quitar_empresa` (`sanearUsuarios`). Los laboratorios sembrados antes del saneo vuelven a
    correr `iris demo --empresa N`.
  - Tickets de 6 meses con su historia y encuestas (`tickets.go`).
  - Campo y agenda: zonas, cuadrillas, técnicos con turnos, órdenes en todos los estados y la agenda
    de hoy y de la semana (`campo.go`).
  - Ventas: prospectos en todo el embudo con factibilidad, cotización y contrato (`ventas.go`).
  - Bandeja de WhatsApp y llamadas (`bandeja.go`, `llamadas.go`, `meta.go`): dos números de ficción
    de la empresa (Soporte, con llamadas, y Ventas), colas Soporte, Cobros y Ventas, etiquetas y
    respuestas rápidas; conversaciones con asignación, traspasos, notas con mención, etiquetas,
    tickets vinculados y resueltas o abiertas; llamadas contestadas, perdidas con su devolución y
    anotadas. Los mensajes del cliente entran por el receptor real del webhook de Meta (firmado con
    el secreto del número, al azar en cada corrida) y se procesan con la función del job; los del
    agente salen por el job de envío, que en una empresa demo no llama al canal (quedan entregados con
    id `demo:…`). La mensajería se arma sin red hacia Meta (`ModuloMensajeria`, `GraphSinRed`).
- **Idempotente:** lo generado queda en `demo.registro` con una clave estable; volver a correr
  completa lo que falte. Otra semilla sobre un demo sembrado pide `--reiniciar`.
- **`--reiniciar`** borra solo lo registrado de esa empresa (y lo que cuelga de ello: mensajes,
  llamadas, devoluciones…) en `soporte`, `campo`, `agenda`, `comercial`, `mensajeria` y
  `notificaciones`. Conserva usuarios, auditoría, instantánea de Argos, conector y outbox.
- `created_at`/`updated_at` de las filas de cada elemento se llevan a la hora de la historia
  (`fechas.go`); la auditoría y el outbox conservan la hora real.

## Eventos

Emite los de los casos de uso que llama, **todos marcados como historia** (`demo.ConHistoria`:
`integracion.outbox.historia_demo`, RequestID `demo-historia:…`): no salen como webhooks a Argos y los
consumidores internos sí los procesan:

- usuarios: `usuario.creado`, `usuario.rol_asignado`, `usuario.empresa_asignada`; el saneo, `usuario.rol_quitado` y `usuario.empresa_quitada`;
- soporte: `ticket.creado`, `ticket.asignado`, `ticket.respondido`, `ticket.mensaje_cliente`,
  `ticket.escalado`, `ticket.fusionado`, `ticket.estado_cambiado`, `encuesta.enviada`,
  `encuesta.respondida`;
- campo y agenda: `zona.creada`, `cuadrilla.creada`/`actualizada`, `tecnico.creado`/`actualizado`,
  `orden.creada`, `orden.asignada`, `orden.programada`, `orden.estado_cambiada`, `orden.pausada`,
  `orden.reanudada`, `orden.cerrada`;
- ventas: `prospecto.creado`, `prospecto.actividad_registrada`, `prospecto.estado_cambiado`,
  `prospecto.perdido`, `factibilidad.evaluada`, `cotizacion.creada`, `cotizacion.aceptada`,
  `contrato.creado`;
- bandeja: `canal_mensajeria.creado`/`actualizado`, `canal_mensajeria.llamadas_cambiadas`,
  `cola.creada`/`actualizada`, `etiqueta.creada`, `respuesta_rapida.creada`,
  `agente.disponibilidad_cambiada`, `conversacion.creada`, `conversacion.mensaje_recibido`,
  `conversacion.mensaje_enviado`, `conversacion.asignada`, `conversacion.transferida`,
  `conversacion.etiquetada`, `conversacion.nota_agregada`, `conversacion.mencion`,
  `conversacion.vinculo_creado`, `conversacion.resuelta`, `conversacion.reabierta`;
- llamadas: `llamada.entrante`, `llamada.contestada`, `llamada.terminada`, `llamada.perdida`,
  `llamada.anotada`, `llamada.devolucion_pedida`, `llamada.devolucion_cerrada`.

Fuera de la historia: `empresa.actualizada` (campos `[demo]`) al marcar la empresa o al quitar a la
fuerza una marca de Argos (`iris empresa demo --quitar --forzar --motivo`, auditado con el motivo), y
`usuario.rol_asignado` / `usuario.rol_quitado` al dejar a los usuarios de demo con su rol de demo y sin
roles prohibidos.

No consume eventos.
