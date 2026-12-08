# Buzones de correo

## Para qué sirve

Conectar los correos de soporte de la empresa. Los correos que llegan a estos buzones abren tickets o se suman a la conversación de un ticket, y las respuestas de los agentes salen por correo (SMTP).

## Cómo se usa

1. En **Administración**, abre **Buzones de correo**.
2. Pulsa **Nuevo buzón**. Se llena en tres pasos (arriba ves en cuál vas): **Recibir**, **Enviar** y **Probar**. **Siguiente** revisa el paso antes de avanzar y puedes volver a uno hecho.
3. **Recibir:** escribe la **Dirección** (remitente de las respuestas) y los datos de entrada: **Servidor IMAP**, **Usuario IMAP** y **Contraseña IMAP**. Solo se aceptan conexiones cifradas. Si quieres, indica una **Carpeta de procesados**: cada correo ya guardado se mueve ahí. En **Verificación del remitente**, escribe el authserv-id de tu servidor de correo y elige la **Categoría por defecto** y la **Prioridad por defecto** de los tickets que abre un correo nuevo.
4. **Enviar:** llena los datos de salida (SMTP) para que salgan las respuestas.
5. **Probar:** revisa el resumen y pulsa **Crear y probar**. El buzón nace inactivo e Iris prueba la conexión; si todo sale bien, pulsa **Activar**.
6. Para cambiarlo después, **Editar** abre una sola pantalla con la entrada y la salida.

## Qué significa cada estado

- **Activo:** Iris lo lee cada minuto.
- **Inactivo:** no se lee; los correos nuevos no crean tickets.
- **Verifica remitentes** o **Sin verificación de remitente:** sin authserv-id ningún remitente queda verificado, y las respuestas por correo entran como notas internas.
- **Último error de lectura:** lo que falló la última vez que Iris leyó el buzón.

## Preguntas frecuentes

**¿Por qué una respuesta del cliente quedó como nota interna?**
Solo el contacto del ticket, con el remitente verificado, entra como mensaje del cliente. Cualquier otro (copia, reenvío, remitente sin verificar) queda como nota interna.

**Dice «Iris no puede guardar contraseñas».**
Falta una clave de cifrado en el servidor. Avisa a quien administra Iris.

**Al editar, ¿tengo que volver a escribir la contraseña?**
Si cambias el servidor, el puerto, el cifrado o el usuario, sí. Si no, déjala vacía para conservar la guardada.

## Permisos necesarios

- Ver: `buzones.ver`. Crear, editar, activar y desactivar: `buzones.crear`, `buzones.editar`, `buzones.activar` y `buzones.desactivar`, con alcance global (**Supervisor**).
