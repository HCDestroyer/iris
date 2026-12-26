# Números de WhatsApp

## Para qué sirve

Conectar los números de WhatsApp de la empresa para recibir y contestar mensajes en la bandeja de [Conversaciones](/manual/conversaciones/bandeja). Aquí también se elige la cola, el horario y las llamadas de cada número.

## Cómo se usa

Arriba, **Lista para atender por WhatsApp · N de 6** dice qué falta, en orden y con lo que Iris leyó: **Datos legales**, **Conexión con Meta**, **Número conectado**, **Plantillas aprobadas**, **Cola de la bandeja** y **Número configurado**. **Horario de atención** es **Recomendado**, como **Teléfono en Iris** en la centralita: nunca cuenta para el total, ni cuando ya está **Listo**: sin horario el número atiende siempre. **Completar lo que falta** lleva al primer paso pendiente; cada paso de la lista también lleva a donde se hace. Si algo no se pudo leer, no se muestra cuánto falta: pulsa **Reintentar**.

1. En **Administración**, abre **Números de WhatsApp**.
2. Pulsa **Conectar número** y elige cómo:
    - **Con QR**, si ya usas ese número en la app WhatsApp Business.
    - **Con la API de Meta**, con los datos de tu app de Meta (token y app secret).
3. Si eliges la API, va por pasos (arriba ves en cuál vas): **Elegir modo**, **En Meta**, **Datos**, **Webhook** y **Probar**. **Siguiente** revisa el paso antes de avanzar; en **Probar** revisas el resumen y pulsas **Guardar y probar**. **Cómo conectar WhatsApp** es la guía paso a paso dentro de Iris.
4. Cada número es una fila: tocarla abre su ficha, con las pestañas **Conexión**, **Uso y horario**, **Llamadas** y **Compartir**. El menú **⋯** de la fila lleva a las mismas partes y, si toca, a **Activar**, **Reconectar** o **Traer historial**.
5. En **Uso y horario** eliges su cola, su horario y qué hace fuera de horario; en **Llamadas**, si recibe llamadas.
6. Si otra empresa de tu grupo debe usar el mismo número, compártelo desde la pestaña **Compartir**. Solo un administrador que trabaja en las dos empresas puede compartirlo o pasarle conversaciones (para dejar de compartirlo basta ser administrador de tu empresa): solo verás las empresas en las que trabajas. Un supervisor no ve **Compartir**.

## Qué significa cada estado

- **Número conectado:** recibe y envía mensajes.
- **Número desconectado:** no recibe mensajes. Revisa sus credenciales.
- **Siempre abierto:** no tiene horario.
- **Sin cola:** sus conversaciones no llegan a nadie.
- **Meta lo desconecta a los 14 días sin uso:** en números con QR, abre la app en el teléfono de vez en cuando.

## Preguntas frecuentes

**Meta rechazó el token.**
Venció o no tiene permiso sobre ese número. Pulsa **Cambiar token** y pega uno nuevo.

**¿Puedo terminar después?**
Sí. El número queda en la lista con su estado.

## Permisos necesarios

- `canales.configurar` o `mensajeria.configurar` (**Supervisor**).
- `canales.prestar` para **Compartir** el número con otra empresa (**Administrador**, que además trabaje en las dos empresas).
