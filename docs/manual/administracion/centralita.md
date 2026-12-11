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

### Cada empresa tiene su centralita

La centralita y sus extensiones son de **una empresa**: la que tienes activa en el selector de arriba. La pantalla lo dice en el título (**Centralita · tu empresa**) y en **Asignar extensión en tu empresa**. Varias empresas pueden usar la misma Issabel: cada una tiene su centralita, que apunta a la misma dirección.

Si trabajas en dos empresas, en la segunda no verás el botón de llamadas ni podrás asignarte la extensión hasta que esa empresa tenga su centralita y tu extensión. Para dejarla lista:

1. Cambia a la empresa que no la tiene, en el selector de empresa.
2. En **Administración**, abre **Centralita**. Dice «*tu empresa* no tiene centralita».
3. Elige **Crear la centralita de *tu empresa*** (pasos de siempre) o, si operas en otra empresa que ya la tiene, **Copiar la conexión de otra empresa**: eliges de cuál y Iris crea la centralita con la misma dirección, usuario y huella. La contraseña del AMI se copia dentro del servidor; no pasa por tu navegador ni se muestra, y la centralita de la otra empresa no cambia.
4. La copia queda **apagada**: pulsa **Probar conexión** y **Encender**, y asigna las extensiones de esa empresa (no se copian).

### Antes de encender el teléfono: lista de punta a punta

Quien administra la Issabel sigue la **lista de verificación** del runbook de la centralita (9.0), en orden y comprobando cada paso. Lo que más se olvida:

1. **Reiniciar Asterisk completo** después de apagar el WebSocket de `chan_sip`. Recargar no basta.
2. Cada extensión del teléfono de Iris es **PJSIP**, con contexto **from-iris**, y lleva **dos bloques** en la configuración: uno de la extensión y otro de su registro. Si se escriben mal, la Issabel borra la extensión entera sin avisar en pantalla.
3. El contexto **from-iris** tiene que estar **restringido** como dice la guía, aunque el teléfono ya funcione: al marcar «Confirmo que la Issabel está configurada como dice la guía» lo estás afirmando.
4. El navegador tiene que **alcanzar el relevo de audio** de Iris (puerto 3478). Si el dominio de Iris apunta a una IP pública que no lo reenvía, el audio no pasa: en **Teléfono en Iris › Relevo de audio › Cambiar la IP de relevo › Avanzado: URLs del relevo**, pon las direcciones internas y las públicas (hasta 4). El rango de audio 49160–49660 solo se abre entre Iris y la Issabel, nunca a internet.
5. Al final, **Probar registro** en cada extensión y una llamada de prueba.

### Dar el teléfono de Iris a otra persona

1. Quien administra la Issabel crea su extensión PJSIP con contexto from-iris y agrega sus dos bloques (runbook, 9.3.3).
2. En **Extensiones**, **Asignar extensión**: la persona, su extensión, tipo **En Iris** y la contraseña.
3. **Probar registro** debe decir «ok». Después la persona abre su teléfono.

## Qué significa cada estado

- **Listo / Falta / Recomendado:** cada paso de **Centralita lista**. **Teléfono en Iris** es solo **Recomendado** (no cuenta) si todas las extensiones contestan en el teléfono de escritorio.
- **No se pudo leer:** Iris no pudo leer las extensiones; no muestra cuánto falta hasta que **Reintentar** funcione.
- **Primero conecta la centralita:** falta la conexión básica.
- **Teléfono guardado y encendido:** ya se puede contestar y llamar desde Iris.
- Sin la confirmación de la guía, el teléfono se apaga al guardar.

## Preguntas frecuentes

**Una llamada dice «Sin respuesta · sonó en 201: ocupado (causa 17)». ¿Por qué no contestó?**
Iris solo ve lo que informa la centralita de cada extensión a la que le sonó la llamada. **Ocupado** puede ser que estaba en otra llamada, que tenía **No molestar** o que rechazó desde el teléfono: Iris no puede distinguirlos. **No contestó** quiere decir que sonó sin que nadie la tomara; **dejó de sonar** que colgó quien llamaba o la contestó otro del grupo. Si la centralita no informó nada, solo verás «Sin respuesta».

**¿A qué números se puede llamar?**
Solo a números de Guatemala (8 dígitos que empiezan por 2 a 7) y a extensiones del equipo. Nunca internacionales ni números especiales.

**«La centralita no aceptó la contraseña» y en la Issabel dice «Wrong password».**
La contraseña que Iris tiene no es idéntica a la de la extensión en la Issabel. Iris quita los espacios del
inicio y del final al guardarla; revisa lo demás: mayúsculas que el teléfono cambió solas, letras parecidas (l/I, O/0) o
un usuario SIP distinto del de la Issabel. Si la extensión es PJSIP y la consola de la Issabel dice «chan_sip … Wrong password», no es la contraseña: `chan_sip` está atendiendo el WebSocket en lugar de PJSIP (runbook de la centralita, 9.2.1). Para descartar otras causas, pon en la Issabel una contraseña simple de 12 letras y números,
aplica los cambios y escríbela aquí con «Cambiar la contraseña».

**«Probar registro» sale bien, pero quien llama a esa extensión oye «no disponible».**
«Probar registro» solo revisa la contraseña. Si en la consola de la Issabel aparece «Unsupported transport
(PJSIP_EUNSUPTRANSPORT) sending OPTIONS», la Issabel cargó su módulo de WebSocket dos veces. Pide a quien administra
la Issabel que reinicie Asterisk completo, fuera de horario (runbook de la centralita, 9.7.1).

**Al marcar una extensión dice «Solo números de Guatemala (8 dígitos) o extensiones y grupos de tu empresa».**
Esa extensión existe en la Issabel pero no en Iris. Si es el teléfono de una persona, asígnasela con tipo **En su teléfono de escritorio**; si es un grupo, una cola o un aparato compartido, dalo de alta en **Grupos**. El prefijo de salida (por ejemplo 9) no choca con extensiones que empiezan por 9: los números de la calle tienen 8 dígitos más el prefijo, y las extensiones de 2 a 6.

**Después de reiniciar la Issabel, Iris dice que la contraseña fue rechazada.**
Mientras la Issabel arranca, o si la extensión no cargó, rechaza el registro e Iris lo toma como contraseña mala. Pide que revisen que la extensión cargó y que fail2ban no bloqueó a Iris (runbook, 9.4.2). Luego, en la extensión, **Cambiar la contraseña**, escribe **la misma** contraseña y **Probar registro**.

**La llamada saliente se queda en «Sonando» o «Contestar» no conecta.**
Casi siempre el navegador no alcanza el relevo de audio de Iris por el puerto 3478. Agrega las URLs del relevo internas y públicas (arriba, paso 4 de la lista) y pide que revisen el firewall y el reenvío del 3478 (runbook, 9.5). Si sigue, quien administra la Issabel puede sacar una traza de la llamada (runbook, 9.7.2); la traza no lleva contraseñas.

**En mi segunda empresa no aparece el botón de llamadas.**
Esa empresa no tiene centralita ni extensión para ti. Mira «Cada empresa tiene su centralita», arriba: crea o copia la conexión y asígnate una extensión en esa empresa.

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
A cualquier persona activa **de la empresa que tienes activa** (**Solo aparecen las personas de esa empresa**), incluido tú mismo (administrador) y las personas de soporte o
agentes. Para alguien de otra empresa, cambia primero de empresa. Para contestar llamadas desde el panel, su extensión debe ser de tipo **Navegador** y pasar «Probar registro».

## Permisos necesarios

- Configurar: `centralita.configurar`. Asignar extensiones: `centralita.asignar_extension` (**Supervisor**).
