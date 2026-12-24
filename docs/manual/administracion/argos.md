# Conexión con Argos

## Para qué sirve

Ver lo que Iris sabe de su conexión con Argos: versión, empresas que ve, primera sincronización, avisos sin aplicar, acciones esperando y el certificado de seguridad.

## Cómo se usa

1. En [Integraciones](/manual/administracion/integraciones), abre la conexión con Argos.
2. Revisa **Conexión** (desde cuándo y qué versión), **Datos de Argos en Iris** y **Empresas que ve Iris**.
3. En **Primera sincronización** ves el avance. Si se detuvo, puedes lanzarla de nuevo: solo lee de Argos.
4. Pulsa **Revisar ahora** para releer la versión de Argos.
5. Pulsa **Releer empresas** para traer ya las empresas que Iris ve en Argos (Iris también las relee solo cada hora, al activar la conexión y cuando llega un aviso de una empresa que no conoce). Iris solo agrega empresas nuevas y actualiza sus datos: nunca saca ni retira una sola. Si alguna saldría de la conexión, te dice cuáles y te pide confirmarlo (necesitas ser administrador de todas las empresas). Las que vinieron de Argos quedan retiradas; las registradas a mano solo salen de la conexión (si la conexión de Argos ve todas las empresas, las registradas a mano no se pueden sacar y no aparecen en la lista). Si mientras tanto la lista cambió, Iris te muestra la nueva para que la confirmes otra vez.
6. Revisa **Avisos de Argos sin aplicar** y **Acciones hacia Argos esperando**.

## Qué significa cada estado

- **Iris no está conectado con Argos:** conéctalo desde Integraciones. Mientras tanto, Iris trabaja con sus propios datos.
- **Sin empezar**, **Empezó al activar el conector** o **La lanzó un administrador:** el estado de la primera sincronización.
- **Argos no respondió:** inténtalo más tarde.
- **Certificado de Argos: Cambió:** el certificado del servidor de Argos es otro. Solo informa; no bloquea nada.
- **Con este Argos queda apagado:** una función de Iris necesita una versión más nueva de Argos.
- **Retiradas:** empresas que Argos desactivó o que salieron del alcance de Iris. Iris no borra nada: quedan solo de lectura, fuera del selector de empresa y sin avisos ni envíos. Si Argos la vuelve a activar, Iris la reactiva al releer.
- **Retiro pendiente de confirmar:** Argos dejó de traer activas algunas empresas de la conexión. Iris nunca las saca ni las retira solo: siguen funcionando hasta que lo confirmes. Revisa en Argos y, si es correcto, pulsa **Releer empresas** y confirma.
- **Dejaría la conexión sin ninguna empresa real:** Iris no retira la última empresa real (solo quedarían empresas de prueba). Revisa en Argos el alcance del usuario técnico de Iris.
- **Argos no trajo empresas activas:** por seguridad Iris no retiró ninguna ni cambió la conexión.
- **Argos todavía no tiene la lectura de empresas:** ese Argos es anterior; Iris sigue con las empresas que trajo el enlace.

## Preguntas frecuentes

**Una empresa nueva de Argos no aparece en Iris.**
Pulsa **Releer empresas**. Si sigue sin aparecer, en Argos no está en el alcance del usuario técnico de Iris (o ese Argos es anterior y la empresa se ve al reconectar).

## Permisos necesarios

- `integraciones.ver`. Revisar la versión: `integraciones.revisar_version`. Releer empresas: `integraciones.releer_empresas`.
