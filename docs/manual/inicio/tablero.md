# Inicio

## Para qué sirve

Es la primera pantalla al entrar al panel. Resume cómo va el día: tickets activos, plazos en riesgo, órdenes de hoy, qué necesita tu atención y dónde está tu equipo de campo.

## Cómo se usa

1. Entra a **Inicio** en el menú (o toca el logo).
2. Mira los **Indicadores**: **Tickets activos**, **SLA en riesgo**, **Órdenes de hoy** y **SLA cumplido · 7 días**.
3. En **Necesita tu atención** están los tickets urgentes y las órdenes **Sin técnico** y **Asignadas sin fecha** (los mismos contadores del Mapa y la Agenda). Usa **Abrir**, **Asignar** o **Programar visita** junto a cada uno.
4. En **Equipo hoy** ves a cada técnico: si está en sitio, en camino, en pausa, sin señal, si terminó o si no ha iniciado.
5. En **Actividad reciente** ves qué hizo tu equipo y cuándo (por ejemplo «Ana creó un ticket»). Toca una fila de ticket u orden para abrirla; **Actualizar** vuelve a leer la lista.
6. Abajo, **Tickets por día** y **SLA cumplido por categoría · 7 días** muestran la tendencia de la semana.

## Qué significa cada estado

Estado de cada técnico en **Equipo hoy**:

- **En sitio:** está trabajando en una orden.
- **En camino:** va hacia una orden.
- **En pausa:** tiene una orden pausada.
- **Sin señal:** su teléfono no ha mandado ubicación hace rato.
- **Terminó:** cerró sus órdenes del día.
- **Sin iniciar:** tiene órdenes y aún no empieza.
- **Sin órdenes hoy:** no tiene nada programado.

## Preguntas frecuentes

**Un indicador dice «No se pudo leer».**
Iris no muestra números calculados con datos que no pudo leer. Recarga la página o pulsa **Reintentar**.

**Dice «Hay demasiadas citas para resumir el día».**
Abre el día en la [Agenda](/manual/agenda/calendario) y filtra por cuadrilla o zona.

**Una fila de Actividad reciente dice «Falló».**
La acción se intentó y no se completó. Abre el ticket o la orden para revisar y repetirla si hace falta.

**No veo Actividad reciente.**
Es solo para administración y supervisión (permiso `actividad.ver`). Muestra cambios y errores, no lo que solo se consultó.

**No veo la parte de órdenes o de tickets.**
Cada bloque aparece solo si tienes permiso para ver esos datos.

## Permisos necesarios

- La pantalla la ve cualquier usuario con sesión.
- Cada bloque pide su permiso: tickets (`tickets.ver`), órdenes y equipo (`agenda.ver`, `ordenes.ver`); actividad reciente (`actividad.ver`).
