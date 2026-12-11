# Asistente de IA

## Para qué sirve

Configurar el asistente que sugiere respuestas en la bandeja y, si lo permites, atiende solo algunas conversaciones: proveedor de IA, cuándo sugiere, qué puede consultar, cuánto puede gastar al mes, sus límites y sus perfiles por horario.

## Cómo se usa

Arriba, **Asistente listo · N de 4** dice qué falta, en orden y con lo que Iris leyó: **IA conectada**, **Las tres preguntas** (guardadas al menos una vez), **Tipos de mensaje** y **Límites y tope del mes**. **Completar lo que falta** lleva al primer paso pendiente (sin la IA dice **Conectar la IA**). Si el uso del mes no se pudo leer, no se muestra cuánto falta: pulsa **Reintentar**.

1. En **Administración**, abre **Asistente de IA**.
2. **Conexión con la IA:** elige el **Proveedor de IA**, pega su clave (se guarda cifrada) y elige el **Modelo que usa el asistente**. Pulsa **Probar conexión**.
3. **Cuándo sugiere:** **Al llegar un mensaje del cliente** (la sugerencia ya está lista al abrir la conversación) o **Solo al pulsar «Sugerir»** (gasta menos).
4. **Uso del mes:** pon el **Tope mensual (tokens)**. Al 80 % avisa a los administradores; al 100 % se pausa hasta el mes siguiente. Si el proveedor cobra, pon sus precios para ver el uso en dinero.
5. **Límites del asistente:** qué puede hacer solo, la **Prioridad máxima** de los tickets que crea, cuántos días adelante puede agendar visitas y cuántos mensajes manda antes de pasar a una persona. Con **Apagado por cola** marcas lo que no debe hacer en cada cola.
6. **Perfiles por horario:** para que haga una cosa de día y otra de noche o en fin de semana. El perfil se elige en las franjas de un [Horario](/manual/administracion/horarios).
   En cada perfil, **Personalidad y trato** define cómo se presenta (nombre, saludo y despedida), su tono, si trata de usted, tú o vos, los emojis y el largo de sus respuestas, e **instrucciones adicionales** que nunca saltan las reglas de seguridad. La **vista previa** muestra cómo saluda sin gastar IA y **Pruébalo** responde un mensaje de ejemplo con lo que elegiste, antes de guardar.
   **Si el cliente falta el respeto:** pasa a una persona (lo de siempre), pide respeto una vez y si sigue pasa a una persona, o pide respeto una vez y si sigue cierra la conversación (el asistente queda en pausa con ese cliente y quienes supervisan las conversaciones reciben un aviso en la campana para revisarla). Si el cliente pide hablar con una persona, siempre pasa a una persona. Las amenazas y el acoso siempre pasan a una persona con la etiqueta «Amenaza o acoso».
7. **Categorías:** con categorías, el asistente clasifica cada mensaje nuevo y lo manda a la cola que toca.
8. **Vender** (en «¿Qué puede hacer solo?», apagado de fábrica): cuando alguien que todavía no es cliente quiere contratar, el asistente le pide su nombre y la dirección, lo registra como interesado en [Comercial](/manual/comercial/embudo), le pide que comparta su **ubicación de WhatsApp** (clip → Ubicación) para revisar la cobertura y le da los **planes de lista** con su precio mensual. Solo si la revisión sale **viable** le dice que «en principio» llegamos; si no, o si no compartió su ubicación, no dice que hay ni que no hay cobertura. Nunca cotiza, no da plazos de instalación ni pide DPI o NIT: al final pasa la conversación a ventas con una nota que dice el número del interesado, cómo salió la cobertura y qué falta. A un cliente que pide otro servicio lo pasa a ventas sin registrarlo. Solo vende en los tipos de mensaje que dejes en «Responde solo» (como «Planes y precios»). En **Límites → Ventas** pones cuántos interesados registra al día y cuántas veces revisa la cobertura por conversación.
9. **Reconexión temporal:** decide si el asistente puede pedir a Argos que reconecte a un cliente cortado mientras caja revisa su boleta.

## Qué significa cada estado

- **En pausa por el tope:** se gastó el tope del mes; vuelve el mes siguiente.
- **El de siempre:** el perfil que vale en todas las franjas donde no elijas otro.
- **Todavía no se usa:** el perfil no está elegido en ningún horario.

Lo que el asistente hace siempre: se presenta como asistente virtual, deja cada acción en el historial, si duda no actúa y deja la conversación en la cola, y cuando llega una persona, ella toma el control.

## Preguntas frecuentes

**¿Los mensajes salen de Iris?**
Sí: van al proveedor de IA que elijas. Con el [Servidor de IA](/manual/administracion/servidor-ia) propio se quedan en tu red.

## Permisos necesarios

- `mensajeria.asistente_configurar` (**Administrador**).
