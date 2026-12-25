# Cambiar tipo de servicio

## Para qué sirve

Cambiar el tipo de servicio de un cliente, por ejemplo de cable (TV) a cable con internet, o quitarle internet o el cable. Se crea una **orden de cambio de tipo**: el técnico configura el equipo en la visita y, al cerrar la orden, Iris le pide el cambio a Argos.

Iris no calcula montos. El precio del plan nuevo es el de Argos y Argos lo cobra desde el siguiente periodo, sin prorrateo.

## Cómo se usa

1. Abre el servicio del cliente en **Datos del cliente / servicio** (en un ticket, una orden o un prospecto) y pulsa **Cambiar tipo de servicio**.
2. Revisa el **Servicio actual**.
3. En **Plan nuevo**, elige el plan. Cada plan dice su tipo y su precio al mes; los que agregan internet dicen que el técnico elige el router.
4. El **Motivo** ya viene sugerido. Si eliges **Otro motivo**, escribe qué cambia.
5. Si el plan agrega internet o IPTV, puedes elegir el **Router** ahora o dejarlo para la visita. Si no se elige, se usa el router que el servicio ya tiene.
6. Escribe **Notas para el técnico** si hace falta y pulsa **Crear orden de cambio**.
7. Asigna y programa la orden como cualquier otra.

## Qué significa cada estado

En la ficha de la orden, la tarjeta **Cambio de tipo de servicio** muestra el tipo de antes y el nuevo, el plan, el router y cómo va el envío a Argos:

- **Sin enviar:** se manda al cerrar la orden con éxito.
- **En cola hacia Argos:** Iris lo está mandando.
- **Hecho en Argos:** Argos ya cambió el servicio.
- **Argos lo rechazó:** dice por qué (por ejemplo, el servicio no está activo o el plan no está en ese router). No se reintenta solo: corrígelo y toca **Reintentar** en la pestaña **Argos** de la orden (Iris vuelve a leer el servicio en Argos y lo manda otra vez; sirve también cuando dice que el servicio cambió en Argos mientras se enviaba) o resuélvelo a mano.
- **Resuelto a mano:** alguien lo arregló directamente en Argos.

Si la página dice **Argos todavía no acepta el cambio desde Iris**, la versión de Argos conectada es anterior: haz el cambio en Argos.

## Preguntas frecuentes

**¿Quién enciende o corta el cable?**
Argos, a distancia. Si no puede, pide una orden de corte o reconexión manual aparte.

**El servicio ya tiene una orden de cambio abierta.**
Solo puede haber una a la vez. Abre esa orden desde el aviso.

**¿Y si el servicio todavía no está instalado?**
Igual se puede: al cerrar, Iris le pide a Argos el cambio de plan del servicio pendiente.

## Permisos necesarios

- Pedir el cambio y ver su precio: `ordenes.crear_cambio_tipo` (**Administrador** y **Supervisor**; basta este permiso, no hace falta además `ordenes.crear`). Despacho y el técnico no lo tienen: el técnico nunca ve el precio.
- Elegir el router: `ordenes.registrar`.
