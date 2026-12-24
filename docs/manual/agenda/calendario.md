# Agenda

## Para qué sirve

Ver y organizar las citas de los técnicos: qué órdenes tiene cada uno, cuándo, sus ausencias y los conflictos. Desde aquí se programan y se mueven visitas.

## Cómo se usa

1. Entra a **Agenda** en el menú.
2. Elige la **Vista**:
    - **Mes:** por cada día, cuántas órdenes hay, conflictos y ausencias. Arriba, cuántas órdenes hay **Sin técnico** y **Asignadas sin fecha**. Al elegir un día ves su resumen con **Programar** (abre **Programar visita** con ese día puesto; eliges ahí la orden) y **Abrir el día**.
    - **Semana:** los 7 días por técnico.
    - **Día por técnico:** una línea por técnico con sus citas.
3. Cambia de día, semana o mes con las flechas.
4. Filtra por **Técnico**, **Cuadrilla** o **Zona**. Los filtros quedan en la dirección de la página: puedes compartir el enlace.
5. En día o semana, toca una cita o arrástrala a otra hora o a otro técnico: se abre **Programar visita** con el destino puesto. En el teléfono, usa **Reprogramar**.
6. Para programar una orden pendiente, usa **Programar…** en **Por programar**, o arrástrala a la línea de un técnico. Si la sueltas sobre su nombre, queda para él **sin fecha todavía**.
7. Toca un hueco libre de la línea de un técnico (en el teléfono, **Agendar aquí…**): **Programar una orden aquí** o **Agendar tarea para el técnico** (qué hará, hora y duración).

## Qué significa cada estado

- **Sin órdenes:** ese día no hay nada programado.
- **Conflicto:** una cita choca con otra, con una ausencia o con el turno del técnico.
- **Ausencia:** el técnico no trabaja ese día (vacaciones, enfermedad, capacitación u otro motivo).
- **Sin técnico:** orden pendiente que nadie tiene. **Asignada sin fecha:** ya tiene técnico, falta el día y la hora.
- **Tarea del técnico:** bloque gris. Algo que el técnico hará y que no es una orden (recoger material, una capacitación). Ocupa su tiempo: esas horas no se ofrecen para visitas.

Al elegir el técnico, Iris dice por qué uno no está disponible:

- **No tiene turno ese día.**
- **Está ausente ese día.**
- **Ya completó su capacidad del día.**
- **No le queda un hueco del largo de esta orden.**

## Preguntas frecuentes

**Dice «Demasiadas citas para mostrarlas todas».**
Filtra por cuadrilla, zona o técnico.

**Un técnico no aparece.**
Revisa los filtros. Para salir en la agenda, el técnico necesita una ficha de agenda: [Técnicos](/manual/tecnicos/lista).

**¿En qué hora están las citas?**
En la hora de Guatemala.

## Permisos necesarios

- Ver: `agenda.ver` (**Despacho**, **Supervisor**, **Ventas** y **Lectura**).
- Programar y reprogramar: `ordenes.programar` y `ordenes.reprogramar`. Dejar sin fecha o quitar el técnico: `ordenes.asignar`.
- Agendar tareas para un técnico: `agenda.crear_tarea`. Sin él, las tareas solo se ven.
