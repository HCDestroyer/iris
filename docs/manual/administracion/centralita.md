# Centralita

## Para qué sirve

Conectar la centralita Issabel de la empresa. Cuando suena la extensión de alguien, Iris le muestra quién llama. Si se enciende el teléfono en Iris, también se contesta y se llama desde el panel con la extensión de cada persona.

## Cómo se usa

Arriba, **Centralita lista · N de 5** dice qué falta, en orden, con lo que Iris leyó de verdad: **Conectar la centralita**, **Probar la conexión**, **Encendida y conectada**, **Teléfono en Iris** y **Extensiones de tu equipo**. **Completar lo que falta** lleva al primer paso pendiente; cada paso de la lista también lleva a donde se hace.

1. En **Administración**, abre **Centralita**.
2. La primera vez, **Conectar centralita** abre los pasos: **Conectar** (dirección, usuario AMI y contraseña), **Probar**, **Confirmar huella** (compárala con la de tu Issabel) y **Encender**. Puedes volver a un paso hecho; nunca saltar a uno que falta.
3. En **Extensiones**, asigna a cada persona su extensión: dónde le suenan las llamadas de la centralita. Cada fila abre su configuración; su menú **⋯** trae **Configurar** y, al final y en rojo, **Quitar extensión**.
4. Para contestar y llamar desde el panel, abre **Teléfono en Iris**:
    - escribe el **WSS de la Issabel** y la **Huella del certificado del WSS**;
    - configura **Salir a la calle**: dominio SIP, prefijo de salida y límites de llamadas;
    - revisa **Antes de encender** y **Qué configurar en Issabel (una vez)**;
    - marca **Confirmo que la Issabel está configurada como dice la guía** y guarda. Iris lo prueba y lo enciende.

## Qué significa cada estado

- **Listo / Falta / Recomendado:** cada paso de **Centralita lista**. **Teléfono en Iris** es solo **Recomendado** (no cuenta) si todas las extensiones contestan en el teléfono de escritorio.
- **No se pudo leer:** Iris no pudo leer las extensiones; no muestra cuánto falta hasta que **Reintentar** funcione.
- **Primero conecta la centralita:** falta la conexión básica.
- **Teléfono guardado y encendido:** ya se puede contestar y llamar desde Iris.
- Sin la confirmación de la guía, el teléfono se apaga al guardar.

## Preguntas frecuentes

**¿A qué números se puede llamar?**
Solo a números de Guatemala (8 dígitos que empiezan por 2 a 7) y a extensiones del equipo. Nunca internacionales ni números especiales.

**«La centralita no aceptó la contraseña» y en la Issabel dice «Wrong password».**
La contraseña que Iris tiene no es idéntica a la de la extensión en la Issabel. Iris quita los espacios del
inicio y del final al guardarla; revisa lo demás: mayúsculas que el teléfono cambió solas, letras parecidas (l/I, O/0) o
un usuario SIP distinto del de la Issabel. Si la extensión es PJSIP y la consola de la Issabel dice «chan_sip … Wrong password», no es la contraseña: `chan_sip` está atendiendo el WebSocket en lugar de PJSIP (runbook de la centralita, 9.2.1). Para descartar otras causas, pon en la Issabel una contraseña simple de 12 letras y números,
aplica los cambios y escríbela aquí con «Cambiar la contraseña».

**Cambié el usuario SIP de una extensión.**
Escribe otra vez su contraseña.

**La centralita dejó de responder a todos de golpe.**
Casi siempre es fail2ban de la Issabel: bloqueó la IP de Iris por contraseñas SIP o AMI incorrectas. Pide a
quien administra la Issabel que ponga la IP de Iris en `ignoreip` de fail2ban y la desbloquee (pasos en el
runbook de la centralita, 9.4.1; ojo: en Issabel, `jail.d/issabel.conf` tiene su propio `ignoreip` en cada jail y reemplaza al de `jail.local`). Luego usa «Probar registro» en las extensiones afectadas.

**El teléfono no abre: «Origen no permitido» (403).**
La dirección con la que abres el panel no es la que Iris tiene configurada (`IRIS_BASE_URL`: mismo `https` y mismo dominio). Quien administra el servidor debe corregirla.

**El teléfono no abre: «Ticket no válido» (403).**
El permiso para abrir es de un solo uso y vence pronto. Abre el teléfono otra vez. Si trabajas con varias empresas y sigue pasando, avisa: se corrigió en las versiones 0.47.1 y 0.48.0.

**Dice que hay demasiados intentos.**
Se puede abrir el teléfono 6 veces por minuto. Espera 1 minuto antes de volver a probar.

**El teléfono nunca conecta y el proxy está en otra máquina.**
El proxy inverso (por ejemplo Nginx Proxy Manager) debe llevar la ruta `/api/v1/mensajeria/telefono/sip` como WebSocket directo a la API de Iris (una «Custom location»). Pasos en el runbook de la centralita, 9.8.

**¿Varias empresas pueden usar la misma Issabel?**
Sí. Cada empresa tiene su centralita en Iris y sus propias extensiones, aunque apunten al mismo Issabel.

**Una llamada no suena en mi navegador y Iris no dice por qué.**
La Issabel no avisa a Iris cuando una extensión está en «no molestar» u ocupada, así que Iris no puede indicarlo. Revisa esa extensión en la Issabel, que la tuya sea de tipo Navegador con «Probar registro» correcto y que el teléfono esté abierto en una sola pestaña.

**¿Y las llamadas de WhatsApp?**
Solo funcionan en números conectados por API, no en los de código QR.

**¿A quién le puedo asignar una extensión?**
A cualquier persona activa de la empresa, incluido tú mismo (administrador) y las personas de soporte o
agentes. Para contestar llamadas desde el panel, su extensión debe ser de tipo **Navegador** y pasar «Probar registro».

## Permisos necesarios

- Configurar: `centralita.configurar`. Asignar extensiones: `centralita.asignar_extension` (**Supervisor**).
