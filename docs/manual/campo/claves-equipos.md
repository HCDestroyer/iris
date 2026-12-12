# Claves de los equipos

## Para qué sirve

Dejar anotados el usuario y la clave que pusiste en cada equipo del cliente al cerrar una instalación o una visita:

- en un servicio inalámbrico, la **antena del cliente** (CPE) y el **router del cliente**;
- en uno de fibra, el **router del cliente** y, si aplica, la **ONU**.

La clave se envía al cerrar la orden y la app no la vuelve a mostrar. La ve solo quien tenga permiso en la empresa.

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

- **Se envía al cerrar:** la clave está guardada protegida en el teléfono y se envía después del cierre.
- **Pendiente:** se está enviando; no tienes que hacer nada.
- **Clave enviada:** quedó registrada y ya se borró del teléfono.
- **Error:** no se pudo registrar. Tu supervisor ve el motivo en la orden y la corrige o la reintenta.
- **Las claves no se anotan en la app:** en tu empresa todavía no se anotan aquí; el paso no aparece. Pásale el usuario y la clave a tu supervisor.

## Preguntas frecuentes

**No tengo señal.**
Anótalas igual. Quedan cifradas en el teléfono y se envían al volver la señal.

**¿Puedo ver la clave después?**
No. Ni el teléfono ni el panel la muestran. Si la necesitas, pídela a tu supervisor.

**La empresa no me deja saltar el paso.**
La empresa exige anotar la clave de al menos un equipo (Administración → App de campo). Anótala para poder cerrar.

**¿Cuánto tiempo se guarda la clave?**
Solo hasta que se envía. Si hay un error, se guarda protegida hasta 7 días para que tu supervisor la corrija o la reintente; después se borra y hay que volver a darla a tu supervisor.

**Cerré sesión antes de enviarla.**
Por seguridad, la clave se borra del teléfono al cerrar sesión: pásasela a tu supervisor.

## Permisos necesarios

- `ordenes.anotar_clave_equipo` (rol **Técnico**), solo en sus órdenes en sitio.
- En el panel, `ordenes.reemplazar_clave_equipo` (rol **Supervisor**) para **Reemplazar equipo** e `integraciones.reintentar` para **Reintentar**.
