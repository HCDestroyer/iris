# Llamar al cliente

## Para qué sirve

Llamar al cliente desde la orden, en la app del navegador y en la app de Android. Hay dos formas:

- **Llamar por la empresa:** sale con tu extensión de la oficina. El cliente ve el número de la empresa y la llamada queda en la orden y en la ficha del cliente.
- **Llamar desde mi celular:** abre el marcador de tu teléfono. El cliente ve tu número personal y en la orden queda solo «llamada directa», con la hora, sin duración ni audio.

## Cómo se usa

1. En la orden (o en la tarjeta de la siguiente orden de **Hoy**), toca el botón del teléfono.
2. Si la orden tiene varios números, elige uno: **Contacto en sitio**, **Móvil** o **Principal**.
3. Toca **Llamar por la empresa**. La primera vez la app te explica para qué usa el micrófono: toca **Permitir el micrófono** y luego **Permitir** en el aviso del teléfono.
4. La llamada ocupa toda la pantalla: **Silenciar**, **Altavoz** (en la app de Android), **Teclado** para marcar lo que pida una grabación del otro lado, y **Colgar**. Con el teléfono en la oreja la pantalla se apaga sola.
5. Al colgar, la app dice cuánto duró y que quedó en la orden. La tarjeta **Llamadas** de la orden muestra todas las llamadas.
6. Si prefieres tu número, toca **Llamar desde mi celular**. Funciona también sin señal: la llamada directa se anota en la orden al volver la señal.

**Recibir llamadas (app de Android).** Las llamadas a tu extensión suenan en la app, también con la app cerrada o el teléfono bloqueado, como una
llamada normal:

1. En **Yo** › **Llamadas**, deja encendido **Recibir llamadas en este teléfono** (viene encendido). Debajo dice
   cómo está: **Disponible · suena aquí**, **Suena en el navegador** (tienes el teléfono abierto en el panel: ahí
   suena; al cerrarlo, vuelve a sonar en la app) o qué falta.
2. Cuando te llaman, el teléfono suena con tu tono de llamada y muestra **Llamada de la empresa** con el nombre o el
   número. Toca **Contestar** (verde) o **Rechazar** (rojo). **Silenciar timbre** lo calla sin rechazar.
3. Al contestar, la llamada ocupa toda la pantalla como cuando llamas tú: **Silenciar**, **Altavoz**, **Teclado** y
   **Colgar**.
4. Si no contestas en unos 30 segundos, quien llama pasa al buzón o a otra persona, según lo configuró la oficina.

En la app del navegador (`/campo`) solo llamas tú.

## Qué significa cada estado

- **Llamando… / Sonando…:** la llamada está saliendo; todavía no contestan.
- **00:00:** el cliente contestó; corre la duración.
- **No contestó** o **El número está ocupado:** la llamada quedó en la orden; puedes **Llamar otra vez** o llamar desde tu celular.
- **No se pudo llamar:** no hubo conexión con la oficina en ese momento. Vuelve a intentarlo en un rato o llama desde tu celular.
- **La señal está muy débil para llamar por la empresa:** busca mejor señal o llama desde tu celular.
- **La app no tiene permiso para usar el micrófono:** en la app de Android toca **Abrir ajustes** › Permisos › Micrófono › Permitir; en el navegador, el candado junto a la dirección. Luego **Reintentar**.
- **Llegaste al límite de llamadas de hoy:** lo pone la empresa; si es urgente, llama desde tu celular.
- **Todavía no tienes extensión de la empresa** o **Llamar por la empresa no está disponible:** solo puedes llamar desde tu celular; pídele la extensión a tu supervisor.
- El punto del teléfono arriba: **verde**, se puede llamar por la empresa; **gris**, solo desde tu celular.

## Preguntas frecuentes

**¿Se graba la llamada?**
No. El audio va en vivo y no se guarda en el teléfono.

**¿Cuántos datos usa?**
Cerca de 0,5 MB por minuto (unos 5 MB en 10 minutos).

**Apagué la pantalla y la llamada siguió.**
Es normal: en la app de Android queda la notificación **Llamada en curso**; tócala para volver a la llamada.

**No me suenan las llamadas en la app.**
Revisa **Yo** › **Llamadas**: que **Recibir llamadas en este teléfono** esté encendido y que las notificaciones
estén permitidas. Si dice **Suena en el navegador**, cierra el teléfono del panel. En Android 14, si la app pide
**Notificaciones a pantalla completa**, toca **Permitir**. La app se conecta sola cada vez que la abres.

**¿Gasta batería?**
Casi nada: el teléfono no queda conectado esperando; la oficina lo despierta con una notificación cuando entra
una llamada.

**¿Por qué no aparece «Llamar por la empresa»?**
Sin señal, sin extensión o con el teléfono de la empresa apagado solo se ofrece **Llamar desde mi celular**.

## Permisos necesarios

- `centralita.llamar` (rol **Técnico**). Sin él, el botón del teléfono abre directo el marcador y la llamada no se anota.
