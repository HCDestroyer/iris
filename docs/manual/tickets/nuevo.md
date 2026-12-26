# Nuevo ticket

## Para qué sirve

Registrar un caso de soporte cuando el cliente llama, escribe o se acerca. Es un alta rápida: lo demás se completa después en la ficha del ticket.

## Cómo se usa

1. En la [Bandeja de tickets](/manual/tickets/lista), pulsa **Nuevo ticket**.
2. Escribe el **Asunto** (al menos 3 letras).
3. Elige **Categoría** y **Prioridad**. La categoría define el plazo de SLA.
4. En **Descripción** cuenta el problema. Es el primer mensaje público del ticket.
5. En **Cliente en Argos**, busca al cliente y elige su servicio.
6. Si es cliente de otro servidor Argos, búscalo en el [Directorio de clientes](/manual/directorio/clientes) y pulsa ahí **Crear ticket**.
7. Si no es cliente de Argos, deja el cliente vacío y llena **Datos de contacto**: nombre, teléfono o correo.
8. Pulsa **Crear ticket**. Se abre su ficha.

### Si vienes del Directorio de clientes

El cliente ya viene puesto, con su servidor, su empresa y su servicio.

- **Solo atención:** puedes atender y dar seguimiento. Las visitas, los cobros, las activaciones y los equipos se hacen en su Argos.
- **Cambiar cliente** te regresa al Directorio, con los resultados que tenías.
- La dirección se lee en ese momento y no se guarda en Iris.

## Qué significa cada estado

- El ticket nace **Nuevo**. Pasa a **Abierto** cuando alguien lo asigna o responde.
- Si el cliente está detrás de un router con una caída abierta, el ticket puede nacer ligado a ese incidente (**Parte de un incidente**).

## Preguntas frecuentes

**¿Qué pasa si salgo sin guardar?**
Iris te pregunta antes de descartar lo que escribiste.

**El ticket viene de una llamada de la centralita.**
Si lo abriste desde el aviso de una llamada, el ticket se liga a esa llamada. Si la llamada no se pudo agregar, Iris te avisa y puedes agregarla desde la ficha del cliente.

**No encuentro al cliente.**
Aquí salen solo los de tu Argos. Si puede ser de otro servidor, búscalo en el [Directorio de clientes](/manual/directorio/clientes). Si Iris no está conectado a Argos, captura el contacto a mano.

**No se pudo leer la ficha del cliente.**
Su servidor no respondió, o no tienes permiso para leerla. Si aparece **Reintentar**, púlsalo; si no, vuelve al Directorio y elige otro.

**Dice que el cliente ya no está en esa empresa.**
Su servicio pasó a otra empresa de ese servidor mientras lo elegías. Vuelve al Directorio, búscalo otra vez y elige la que salga.

**Dice que hice demasiadas búsquedas.**
Los servidores ponen un límite. El botón te dice cuánto falta para volver a intentarlo.

## Permisos necesarios

- `tickets.crear`. Lo tienen **Soporte**, **Supervisor** y **Despacho**.
- Buscar clientes en tu Argos: `clientes.ver`. Sin él no aparece el buscador y se captura el contacto a mano.
- Cliente de otro servidor Argos: `clientes.directorio` (ver [Directorio de clientes](/manual/directorio/clientes)).
