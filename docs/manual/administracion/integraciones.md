# Integraciones

## Para qué sirve

Conectar Iris con ArgosISP (clientes, servicios, facturación e inventario) y con Horus Flow (alertas de red). Iris funciona completo sin ellos: si un conector está apagado, trabaja con sus propios datos.

## Cómo se usa

Arriba, **Argos listo · N de 5** dice qué falta, en orden y con lo que Iris leyó: **Conectar con Argos**, **Conector activo**, **Primera sincronización**, **Empresas de Argos** y **Técnicos vinculados**. **Completar lo que falta** lleva al primer paso pendiente (por ejemplo, a la ficha del primer técnico sin vincular). Si algo no se pudo leer, no se muestra cuánto falta: pulsa **Reintentar**.

1. En **Administración**, abre **Integraciones**.
2. Para Argos, escribe la **Dirección del panel de Argos** y pulsa **Conectar con Argos**. Iris te lleva a Argos para que apruebes la conexión y vuelve aquí.
3. El conector queda apagado hasta que pulses **Activar**. Al activarlo empieza la primera sincronización.
4. Para Horus Flow (o Argos como opción avanzada), abre **Avanzado** al pie y pulsa **Conectar con un enlace**: pega el enlace de conexión que generó ese sistema (vale 15 minutos y sirve una vez) y pulsa **Revisar enlace**.
5. Para apagar un conector, pulsa **Desactivar**. Los conectores apagados se pueden eliminar.
6. Para ver el detalle de Argos, abre [Conexión con Argos](/manual/administracion/argos).

## Qué significa cada estado

- **Probada:** el conector está activo y el otro sistema respondió bien (o ya mandó avisos). Puede haber como mucho uno activo por sistema.
- **Falla:** el conector está activo, pero la última vez el otro sistema no respondió bien. Abre el diagnóstico.
- **Sin probar:** el conector está activo y todavía no hay respuesta ni avisos del otro sistema.
- **Apagada:** no se usa.
- **Sin conectar con Argos (u Horus Flow):** no hay conector activo de ese sistema; Iris trabaja solo con sus datos.

Antes, este estado estaba en un botón del encabezado; ahora ese lugar es **Sistema** (la salud del servidor).

## Preguntas frecuentes

**Creo que se filtró el acceso de un conector.**
Al activar uno nuevo, marca **Cortar ya el acceso anterior**: su token se revoca en el mismo paso.

**¿Eliminar un conector borra lo que hizo?**
No. Lo que hizo sigue en la auditoría.

## Permisos necesarios

- Ver: `integraciones.ver` (**Supervisor**). Activar y desactivar: `integraciones.activar` e `integraciones.desactivar` (**Administrador**).
