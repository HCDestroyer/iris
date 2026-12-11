# Historial de llamadas de la centralita

## Para qué sirve

Ver todas las llamadas que pasaron por la centralita Issabel de la empresa: quién llamó, a quién le sonó, quién contestó, cuánto duró y cómo terminó. Sirve para revisar si se están perdiendo llamadas y para encontrar una que alguien recuerda a medias.

## Cómo se usa

1. En **Administración**, abre **Centralita** y toca **Historial de llamadas**.
2. La lista muestra primero las más nuevas. Cada fila dice quién llamó (el nombre del cliente si Iris lo reconoce; si no, el número), a quién le sonó o quién marcó, el resultado, la duración y la fecha.
3. Para acotar la lista, usa los filtros de arriba:
    - **Buscar:** parte de un número (3 dígitos o más) o, si tienes permiso para ver clientes, parte del nombre del cliente.
    - **Dirección:** entrantes o salientes.
    - **Resultado:** contestadas, perdidas o en curso.
    - **Extensión:** la que marcó, contestó o a la que le sonó.
    - **Fechas:** desde y hasta, en hora de Guatemala.
4. Toca una fila (o **⋯ → Vista rápida**) para ver el detalle sin salir de la lista: número, cliente, quién contestó, a quién le sonó, hora de inicio, hora en que contestaron, hora en que terminó, duración, cómo terminó y la nota, si la hay.
5. Si la lista tiene más llamadas, toca **Cargar más**.

## Qué significa cada estado

- **Contestada:** alguien tomó la llamada. Muestra su duración.
- **Perdida:** nadie contestó. El detalle dice «Nadie contestó».
- **En curso / Sonando / Marcando:** la llamada todavía no termina.

## Preguntas frecuentes

**No veo las llamadas entre extensiones de la oficina.**
Iris no guarda las llamadas internas: solo las que entran por la centralita y las que se marcan a un cliente. Una llamada a un número que no es de un cliente tampoco se guarda.

**La llamada no dice si la línea estaba ocupada o con «No molestar».**
Iris solo muestra lo que la centralita le informa. Hoy informa si la llamada se contestó o nadie contestó, y cuánto duró.

**Una llamada de hace días falta.**
Si la centralita estuvo sin conexión con Iris en ese rato, esas llamadas no quedaron. La pantalla **Centralita** dice si hubo un corte.

**No veo la pantalla.**
Es para quien administra la centralita o asigna sus extensiones, y además puede ver llamadas. Pide el rol a un administrador.

## Permisos necesarios

- Ver esta pantalla: `llamadas.ver` y, además, `centralita.configurar` o `centralita.asignar_extension` (**Supervisor**). Los nombres de clientes se buscan y se muestran solo con `clientes.ver`.
