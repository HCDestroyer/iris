# TV del cliente

## Para qué sirve

En una instalación con TV, dejar el usuario y la contraseña de TV que el cliente quiere. Son opcionales: si los dejas vacíos, se crean solos al activar el servicio.

La contraseña sale oculta, se guarda protegida en el teléfono y se borra al enviarse. Nadie la vuelve a ver.

Funciona igual en la app de campo del navegador y en la app de Android.

## Cómo se usa

1. Antes de la firma, abre el paso **TV del cliente**. Solo aparece si el servicio tiene TV.
2. Escribe el **usuario** (de 4 a 32: minúsculas, números, punto, guion y guion bajo) y la **contraseña** (de 8 a 64 caracteres, sin espacios), o déjalos vacíos.
3. Toca **Guardar TV** (o **Guardar y seguir** en la isla).
4. Debajo ves quién le entrega los datos al cliente: por WhatsApp, por mensaje de la empresa o tú en persona.

Puedes cambiarlos hasta que se pida la TV (al activar el servicio o al cerrar la orden).

## Qué significa cada estado

En el resumen de la orden, **Servicio del cliente** muestra Internet y la TV:

- **Activando la TV:** Internet ya funciona; la TV suele quedar lista en unos minutos. No hace falta esperar.
- **TV lista:** el usuario quedó activo. Si el cliente tiene decodificador, aparece cuando lo conecte.
- **La TV no se activó:** dice por qué. Toca **Reintentar TV**; si el usuario ya lo tiene otro cliente, escribe otro antes.

## Preguntas frecuentes

**¿Puedo cerrar la orden si la TV no está lista?**
Sí. Internet ya funciona; si la TV sigue sin activarse, la oficina la reintenta después desde el panel.

**Iban a mandarle los datos por WhatsApp y cerré antes.**
Si al cerrar el mensaje todavía no había salido, ya no sale: dale al cliente el usuario y la contraseña en persona. La app te lo recuerda antes de la firma. Si el mensaje no se pudo mandar, también lo ves en **Servicio del cliente**.

**Dice «Tus credenciales no se usaron».**
El sistema generó otras: no le des al cliente las que escribiste. Las nuevas le llegan por mensaje de la empresa.

**Mi empresa activa el servicio al cerrar la orden.**
La TV se pide al cerrar, así que el mensaje no alcanza a salir: si escribes el usuario y la contraseña, dáselos al cliente en persona.

**No tengo señal.**
Escríbelos igual. Quedan cifrados en el teléfono y se envían al volver la señal.

**Cerré sesión antes de enviarlos.**
Por seguridad, se borran del teléfono al cerrar sesión. Pásaselos a tu supervisor.

## Permisos necesarios

- `ordenes.anotar_tv` (rol **Técnico**), solo en sus órdenes en sitio.
- `ordenes.reintentar_tv` (roles **Técnico**, con su orden abierta, y **Despacho** y **Supervisor**, también con la orden cerrada).
