# Directorio de clientes

## Para qué sirve

Buscar clientes de los otros servidores Argos de tu empresa y abrirles un ticket. Los clientes de tu propio Argos no salen aquí: búscalos al crear el ticket o con **Buscar** (Ctrl K).

## Cómo se usa

1. Entra a **Directorio** en el menú, en **Atención**.
2. Escribe el nombre (al menos 3 letras), el teléfono completo o el código. Nunca se busca por NIT ni DPI.
3. Si quieres, elige en qué servidores buscar. Por defecto, en todos.
4. Pulsa **Buscar** o Enter. Los resultados salen agrupados por servidor.
5. Fíjate en el **servidor** y en la **empresa**: el mismo número de cliente puede ser otra persona en otro servidor.
6. Elige al cliente. Se abre su vista rápida con sus datos y sus servicios.
7. Si tiene varios servicios, elige cuál tiene el problema.
8. Pulsa **Crear ticket**. Se abre [Nuevo ticket](/manual/tickets/nuevo) con el cliente ya puesto.

### Qué ves de cada cliente

- En la lista: nombre, código, los últimos 4 números del teléfono, empresa, municipio o zona, servicios y estado. **1 servicio · 3 en total** quiere decir que tiene 1 en esa empresa y 3 en todo su servidor.
- En la vista rápida: teléfono completo, correo y servicios. La **dirección** se muestra al pulsar **Ver dirección**.
- **Tickets anteriores:** los que ya tiene en Iris.
- **Solo atención:** puedes atender y dar seguimiento. Las visitas, los cobros, las activaciones y los equipos se hacen en su Argos.

Iris no guarda los resultados. Si vuelves atrás desde **Nuevo ticket** siguen ahí, pero se borran al recargar la página o cambiar de empresa.

## Qué significa cada estado

- **No respondió:** ese servidor no contestó y el cliente puede estar ahí. Pulsa **Reintentar** a su lado: se repite solo en ese servidor.
- **2 o más clientes:** puede haber más de los que ves, porque la respuesta no llegó completa o el servidor cortó la lista.
- **Puede faltar algún cliente:** pulsa **Buscar otra vez**.
- **Mismo cliente en otra empresa:** es la misma persona con servicios en dos empresas de ese servidor. Elige la del servicio con el problema.
- **Solo ves el resultado:** en ese servidor no puedes leer la ficha ni crear tickets.

## Preguntas frecuentes

**No veo «Directorio» en el menú.**
Falta el permiso `clientes.directorio`, o tu instalación no tiene encendida la búsqueda entre servidores en Iris y en Argos.

**Dice que falta vincular mi usuario de Argos.**
Pulsa **Vincular mi usuario de Argos**, entra allá y vuelve. Después pulsa **Reintentar**. Cada servidor revisa quién pregunta con tu usuario de Argos.

**No me deja crear el ticket en un servidor.**
Tu permiso en ese servidor solo llega al resultado. Pide a un administrador de Argos un nivel mayor.

**Dice que hice demasiadas búsquedas.**
Los servidores ponen un límite. El botón te dice cuánto falta para volver a buscar.

## Permisos necesarios

- `clientes.directorio`. Lo tienen **Administrador** y **Supervisor**. Además, tu usuario de Argos debe estar vinculado y tener permiso allá.
- Crear el ticket: `tickets.crear`. Ver los tickets anteriores: `tickets.ver`.
- El botón para vincular tu usuario de Argos: `integraciones.abrir_argos`.
