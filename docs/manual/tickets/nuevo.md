# Nuevo ticket

## Para qué sirve

Registrar un caso de soporte cuando el cliente llama, escribe o se acerca. Es un alta rápida: lo demás se completa después en la ficha del ticket.

## Cómo se usa

1. En la [Bandeja de tickets](/manual/tickets/lista), pulsa **Nuevo ticket**.
2. Escribe el **Asunto** (al menos 3 letras).
3. Elige **Categoría** y **Prioridad**. La categoría define el plazo de SLA.
4. En **Descripción** cuenta el problema. Es el primer mensaje público del ticket.
5. En **Cliente en Argos**, busca al cliente y elige su servicio.
6. Si no aparece, puede ser cliente de otro servidor Argos: pulsa **Buscar en otros Argos** (más abajo se explica).
7. Si no es cliente de Argos, deja el cliente vacío y llena **Datos de contacto**: nombre, teléfono o correo.
8. Pulsa **Crear ticket**. Se abre su ficha.

### Clientes de otros servidores Argos

Si tu empresa tiene varios servidores Argos, puedes abrirle un ticket a un cliente de cualquiera de ellos.

1. Escribe el nombre, el teléfono completo o el código. Iris busca solo en tu Argos.
2. Pulsa **Buscar en otros Argos**. Los resultados salen agrupados por servidor.
3. Fíjate en el **servidor** y en la **empresa** antes de elegir: el mismo número de cliente puede ser otra persona en otro servidor. **Mismo cliente en otra empresa** es la misma persona con servicios en dos empresas de ese servidor: elige la del servicio con el problema.
4. Elige al cliente y, si tiene varios, su servicio. Iris lee su ficha en ese momento.

- **Solo atención:** puedes atender y dar seguimiento. Las visitas, los cobros, las activaciones y los equipos se hacen en su Argos.
- Los resultados muestran solo los últimos 4 números del teléfono. La **dirección** se ve al elegirlo y no se guarda en Iris.
- **No respondió:** ese servidor no contestó. Pulsa **Reintentar** a su lado: se repite solo la búsqueda en ese servidor. Mientras falte uno, el cliente puede estar ahí.

## Qué significa cada estado

- El ticket nace **Nuevo**. Pasa a **Abierto** cuando alguien lo asigna o responde.
- Si el cliente está detrás de un router con una caída abierta, el ticket puede nacer ligado a ese incidente (**Parte de un incidente**).

## Preguntas frecuentes

**¿Qué pasa si salgo sin guardar?**
Iris te pregunta antes de descartar lo que escribiste.

**El ticket viene de una llamada de la centralita.**
Si lo abriste desde el aviso de una llamada, el ticket se liga a esa llamada. Si la llamada no se pudo agregar, Iris te avisa y puedes agregarla desde la ficha del cliente.

**No encuentro al cliente.**
Prueba con **Buscar en otros Argos**. Si Iris no está conectado a Argos, captura el contacto a mano.

**No veo «Buscar en otros Argos».**
Falta el permiso `clientes.directorio` o el permiso `clientes.ver` (sin este último no aparece el buscador de clientes), o tu Argos no tiene encendida la búsqueda entre servidores. Si en su lugar sale un aviso, dice qué hace falta (por ejemplo, vincular tu usuario de Argos).

**Dice que el cliente ya no está en esa empresa.**
Su servicio pasó a otra empresa de ese servidor mientras lo elegías. Búscalo otra vez y elige la que salga.

**Dice que hice demasiadas búsquedas.**
Los servidores ponen un límite. El botón te dice cuánto falta para volver a buscar.

## Permisos necesarios

- `tickets.crear`. Lo tienen **Soporte**, **Supervisor** y **Despacho**.
- Buscar clientes en tu Argos: `clientes.ver`. Sin él no aparece el buscador y se captura el contacto a mano.
- Buscar en otros servidores Argos: `clientes.directorio`, además de `clientes.ver`. Los dos los tienen **Administrador** y **Supervisor**. Además, tu usuario de Argos debe estar vinculado y tener permiso allá.
