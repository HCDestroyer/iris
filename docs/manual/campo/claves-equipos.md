# Claves de los equipos

## Para qué sirve

Dejar anotados en Argos el usuario y la clave que pusiste en cada equipo del cliente al cerrar una instalación o una visita:

- en un servicio inalámbrico, la **antena del cliente** (CPE) y el **router del cliente**;
- en uno de fibra, el **router del cliente** y, si aplica, la **ONU**.

Iris solo escribe la clave en Argos: nunca la muestra ni la lee de vuelta. En Argos la ve quien tenga permiso.

Funciona igual en la app de campo del navegador y en la app de Android.

## Cómo se usa

1. Antes de la firma, abre el paso **Claves de los equipos**.
2. Elige **qué equipo es** (antena, router u ONU).
3. Elige el **equipo instalado** para precargar su serie o su MAC, o escríbela tú. Va la serie **o** la MAC, no las dos.
4. Escribe el **usuario** (si el equipo lo tiene) y la **clave**. La clave sale oculta: el ojo («Mostrar la clave») muestra lo que escribiste. El teclado no la recuerda ni la sugiere y, en Android, la pantalla no deja tomar capturas mientras escribes.
5. Toca **Guardar clave**. Repite con cada equipo.
6. Si no puedes anotarlas, toca **Saltar este paso** y elige el motivo.

Si anotas otra vez la clave del mismo equipo antes de cerrar, vale la última.

## Qué significa cada estado

- **Se envía al cerrar:** la clave está guardada (cifrada) en el teléfono y sale a Argos después del cierre, cuando Argos ya tiene los equipos de la orden.
- **Pendiente:** va en camino a Argos o espera a que Argos aplique los equipos.
- **Clave registrada en Argos:** Argos la guardó. Iris ya la borró.
- **Error:** Argos no la aceptó. El supervisor ve el motivo en la orden: si Argos tiene otro aparato en ese rol puede **Reemplazar equipo**; si Argos no respondió, **Reintentar**.
- **Anota las claves en Argos:** esta conexión con Argos todavía no recibe claves desde Iris; el paso no aparece.

## Preguntas frecuentes

**No tengo señal.**
Anótalas igual. Quedan cifradas en el teléfono y se envían al volver la señal.

**¿Puedo ver la clave después?**
No. Ni el teléfono ni el panel la muestran. Si la necesitas, pídela en Argos.

**La empresa no me deja saltar el paso.**
La empresa exige anotar la clave de al menos un equipo (Administración → App de campo). Anótala para poder cerrar.

**¿Cuánto tiempo guarda Iris la clave?**
Solo hasta que llega a Argos. Si Argos tiene otro aparato en ese rol o no respondió, Iris la guarda cifrada hasta 7 días para que el supervisor pueda **Reemplazar equipo** o **Reintentar**; después la borra y hay que anotarla en Argos.

**Cerré sesión antes de enviarla.**
Por seguridad, la clave se borra del teléfono al cerrar sesión: anótala en Argos.

## Permisos necesarios

- `ordenes.anotar_clave_equipo` (rol **Técnico**), solo en sus órdenes en sitio.
- En el panel, `ordenes.reemplazar_clave_equipo` (rol **Supervisor**) para **Reemplazar equipo** e `integraciones.reintentar` para **Reintentar**.
