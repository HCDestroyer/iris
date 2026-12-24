# Mapa

## Para qué sirve

Ver en un mapa dónde están los técnicos, la ruta de hoy de cada uno y las órdenes sin técnico. Desde aquí se arma, se ajusta y se publica la ruta del día.

## Cómo se usa

1. Entra a **Mapa** en el menú. Elige **Técnicos**, **Rutas** u **Órdenes**. En el teléfono, la lista está en la hoja de abajo: toca su borde para ampliarla.
2. En **Técnicos**, toca uno para ver qué hace **Ahora**, cuál es la **Siguiente** orden, su **Avance** y su **Posición**. Con **Programar visita** eliges, en el mismo panel, la orden y cuándo va (o la dejas para él sin fecha).
3. En **Rutas**, pulsa **Armar las rutas de hoy**. Iris propone la de cada técnico con órdenes, de una en una. No publica ninguna y no toca las que alguien ordenó a mano.
4. Toca un técnico para ver su ruta: paradas numeradas, hora estimada de llegada, ventana acordada con el cliente y cuánto se ahorra frente a ir en el orden de las citas.
5. En **Sale de**, elige **Bodega**, **Donde está** o **Que decida Iris**. Iris vuelve a calcular la ruta. Si alguien puso el orden a mano y lo vas a perder, te pregunta antes.
6. Para cambiar el orden, pulsa **Cambiar orden** y usa las flechas (en el teléfono, primero **Paradas**).
7. Cuando esté lista, pulsa **Publicar al técnico**. Hasta entonces, el técnico no la ve.
8. Para trabajar con el calendario u otro día, abre [Rutas y despacho](/manual/despacho/tablero).

## Qué significa cada estado

- **En sitio:** el técnico está en una orden. **En camino:** va hacia una.
- **Sin señal:** no ha enviado ubicación hace rato. Junto a cada nombre se ve hace cuánto fue la última.
- **Propuesta:** ruta calculada que el técnico todavía no ve.
- **Publicada:** la que el técnico sigue en su teléfono.
- **Desactualizada:** una orden cambió después de calcularla. Pulsa **Volver a proponer**.
- **Recalculada por Iris:** Iris la volvió a calcular sola porque cambió una orden. Falta que alguien la publique.
- **Orden a mano:** alguien puso el orden de las paradas.
- **En vivo:** los cambios llegan solos. Si dice **Cada 30 s**, no hay conexión en vivo y el mapa se actualiza cada medio minuto.
- **Sin actualizar:** tu sesión se cerró o ya no puedes ver ubicaciones. Pulsa **Reintentar**; si sigue igual, vuelve a entrar.

## Preguntas frecuentes

**¿Por qué dice que se maneja más?**
Para llegar dentro de la hora acordada con cada cliente a veces hay que dar más vuelta que siguiendo el orden de las citas. Iris lo dice tal cual.

**Dice «Falta su punto de partida».**
Pulsa **Poner la bodega**, mueve el mapa hasta que la casita quede encima y guarda. O pulsa **Que decida Iris**. También se pone desde la [ficha del técnico](/manual/tecnicos/ficha).

**Dice «No se sabe dónde está».**
Hace más de 2 horas que no llega su ubicación. Pídele que abra la app o pulsa **Que decida Iris**.

**Volví a proponer y sigo viendo la publicada.**
El técnico todavía sigue esa. Pulsa **Verla** para revisar la propuesta nueva y publicarla.

**No puedo volver a proponer una ruta.**
Tiene paradas fuera de tu alcance. Pídeselo a quien ve todas las órdenes de ese técnico.

**No veo el nombre del cliente en una parada.**
Tu permiso de ver órdenes no cubre esa orden, o la orden no tiene cliente ni contacto anotado.

**No veo horas, kilómetros ni ahorro en una ruta.**
Sale de donde está el técnico y tú no puedes ver ubicaciones: esos datos dirían dónde está.

**¿Por qué no salen routers ni nodos?**
Iris todavía no recibe de Horus la ubicación de la red. Las caídas siguen llegando como tickets de incidente.

## Permisos necesarios

- `agenda.ver` o `campo.ver_posiciones` para entrar.
- Técnicos en vivo y «Donde está»: `campo.ver_posiciones`. Órdenes por programar (**Sin técnico** y **Asignada sin fecha**) y nombre en las paradas: `ordenes.ver` (el contacto de la orden; con `clientes.ver`, el nombre del cliente en Argos). Programar visita: `ordenes.programar` (o `ordenes.asignar` para dejarla sin fecha).
- Ver rutas: `rutas.ver`. Armarlas y ordenarlas: `rutas.proponer`. Publicarlas: `rutas.publicar`.
- Poner la bodega: `agenda.editar_tecnico`.
