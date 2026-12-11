# App de campo

## Para qué sirve

Decidir qué le pide o le permite la app de campo a los técnicos de la empresa: si pueden saltar las claves de los equipos al cerrar, cómo se activa el servicio en una instalación y si pueden tomar órdenes libres. Vale para la empresa activa: con varias empresas, elige primero la pastilla de la empresa.

## Cómo se usa

1. En **Ajustes**, grupo **Órdenes y campo**, abre **App de campo**.
2. En **Al cerrar una orden**:
   - Enciende **Exigir las claves de los equipos** si el técnico no puede cerrar una instalación o una visita sin anotar al menos una clave (el usuario y la clave de la antena, el router o la ONU del cliente). Apagado, el paso se puede saltar.
   - Elige la **Activación del servicio en una instalación**: al cerrar la orden, exigir la activación lista o dejarla a un agente.
   - Con **Exigir la activación lista**, aparece **Exigir también la bienvenida**: el cierre espera además que la bienvenida al cliente haya salido.
3. En **Órdenes libres**, enciende **Los técnicos toman órdenes libres** si quieres que vean y tomen órdenes sin técnico de su cuadrilla o de sus zonas.
4. Pulsa **Guardar cambios**. Un aviso confirma lo que quedó.

## Qué significa cada estado

- **Son los de fábrica:** la empresa nunca los cambió. Todo está apagado y la activación se pide al cerrar.
- **Al cerrar la orden:** la activación se pide cuando el técnico cierra; la orden se cierra aunque la activación tarde.
- **Exigir la activación lista:** la orden no se cierra hasta que el servicio quede activo. Un supervisor puede cerrarla con un motivo.
- **Dejarla a un agente:** la orden se cierra y la activación queda pendiente para alguien de la oficina.
- **Exigir las claves de los equipos:** solo aplica cuando Argos trabaja con el contrato 0.16.0 o más nuevo. Con uno anterior, el paso de las claves no aparece.

## Preguntas frecuentes

**Me sale «Alguien más cambió los ajustes».**
Otra persona guardó mientras los tenías abiertos. Recarga la página para ver el cambio y vuelve a intentarlo.

**Cambié la activación y una orden sigue igual.**
Una plantilla de formulario puede tener su propio modo de activación; manda el de la plantilla. Además, la activación solo aplica si Argos puede activar servicios en la empresa.

**El técnico no ve las órdenes libres.**
Revisa que el interruptor esté encendido, que el técnico tenga cuadrilla o zonas y que tenga conexión: tomar una orden libre no funciona sin señal.

## Permisos necesarios

- `campo.configurar` (**Administrador**), sin límite de zona ni de cuadrilla para guardar.
