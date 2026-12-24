# Programar visita (un solo acto: quién va y cuándo)

El PM no distinguía «Asignar», «Programar», «Reprogramar» y «Mover a…»: eran cuatro nombres y
cuatro formularios para la misma idea. Ahora hay **una acción visible, «Programar visita»**, con un
solo componente (`PanelProgramarVisita`, `apps/web/componentes/ordenes/programar-visita.tsx`) en un
panel lateral con telón (`PanelProtegido`: pregunta antes de salir con cambios).

## Dónde se abre

| Pantalla | Desde |
| --- | --- |
| Ficha de la orden | Acción principal de la franja: «Programar visita» o, si ya tiene cita, «Reprogramar» |
| Lista de órdenes | Menú ⋯ de la fila y pie de la vista rápida |
| Agenda (Día y Semana) y Despacho | Tocar una cita, «Programar…» de la bandeja, arrastrar (el destino ya puesto) o un hueco vacío → «Programar una orden aquí» |
| Agenda (Mes) | «Programar» del día: el panel abre con ese día y pide la orden |
| Mapa | Menú ⋯ y vista rápida del técnico: «Programar visita» con el técnico puesto y la orden elegida en el mismo panel |

Se borran el modal «Mover a…» y el modal «Asignar orden» del Mapa.

## Campos, en este orden

1. **Orden** (solo si se abrió sin una: Mes, Mapa, hueco del calendario). Pendientes, primero las «Sin técnico».
2. **Día** (`CampoFecha`).
3. **Técnico**, de `GET /tecnicos/asignables` de ese día: disponibles primero con «libre 3 h»; los no disponibles al final con su motivo. La cuadrilla sale del técnico (la API la pone): no se pide.
4. **Hora**: las franjas libres del técnico como opciones (`GrupoOpciones`, «08:00», «09:30»…), más «Otra hora», que muestra un `CampoHora`.
5. **Ventana con el cliente** (opcional, plegada en un `Desplegable`): desde y hasta (`CampoHora`).
6. **Motivo**, solo al reprogramar.

Casilla secundaria, solo en una pendiente y con `ordenes.asignar`: **«Dejar para el técnico, sin fecha todavía»**. Esconde hora y ventana y solo asigna (`POST /asignar`). Sin ella se llama a `programar` o `reprogramar`. Nunca se manda `cuadrillaId`.

El único campo destacado es el que tiene el foco. El botón principal dice lo que hará: «Programar», «Reprogramar» o «Asignar sin fecha», y si falta algo lo dice («Falta elegir el técnico…»).

**Permisos.** Programar una pendiente pide `ordenes.programar`; reprogramar una con cita,
`ordenes.reprogramar`. Con solo `ordenes.asignar`, el panel deja la pendiente «sin fecha todavía»
(sin día ni hora) y permite quitar el técnico. A propósito, quien solo tiene `ordenes.asignar` **ya
no puede cambiar el técnico de una orden con cita**: cambiar quién va a una visita ya acordada es
reprogramarla (antes «Asignar» lo hacía conservando la hora).

**Otra hora.** Si la hora elegida no está entre las franjas libres y el técnico está disponible ese
día, el panel advierte antes de guardar con sus tramos libres («Libre: 07:00–08:00 y 09:00–14:00»).
No bloquea: la API decide (turno, ausencia, solape y capacidad). Las tareas del técnico ya están
descontadas de esos tramos; una cita encima de una tarea se permite (la tarea es tiempo apartado).

**Sin la lista del día.** Sin `agenda.ver` o si `GET /tecnicos/asignables` falla, el técnico se elige
de la lista de usuarios con rol técnico (con `usuarios.ver`), sin disponibilidad; la API valida al
guardar.

**Quitar técnico** no está en el panel: es la última opción del «Más» de la ficha, separada y en rojo, con confirmación (la orden vuelve a «Sin técnico» y pierde la cita).

## Teléfono (390 px)

```
┌──────────────────────────────┐
│ Programar visita        ✕    │  encabezado fijo
│ OT-000012 · Zona 10          │
├──────────────────────────────┤
│ Día        [ 28/10/2026  📅 ]│
│ Técnico    [ Ana · libre 3 h ▾]│
│ Hora                         │
│ (08:00) (09:00) (10:30)      │  franjas como tarjetas, 44 px
│ (Otra hora)                  │
│ ▸ Ventana con el cliente     │
│ ☐ Dejar para el técnico…     │
│                              │  el cuerpo se desplaza
├──────────────────────────────┤
│ [ Volver ] [   Programar   ] │  pie fijo abajo (isla del panel)
└──────────────────────────────┘
```

Pantalla completa; la acción principal queda fija abajo.

## Escritorio (1280 px)

Panel de 30 rem a la derecha sobre un telón; la lista, la agenda o la ficha siguen detrás. Mismos campos y orden; las franjas caben en 3–4 por fila.

## Estados visibles

Una orden pendiente dice qué le falta, con ícono, texto y color, en la lista, la ficha y la bandeja:

- **Sin técnico** (`UserRoundX`, ámbar): pendiente sin técnico.
- **Asignada sin fecha** (`CalendarClock`, azul): pendiente con técnico y sin cita.

Inicio, el Mapa y la Agenda muestran los mismos dos contadores, con esos nombres, leídos con
`GET /ordenes?situacion=`.

## Tareas del técnico

En la Agenda se ven como bloques grises «Tarea del técnico». Tocar un hueco vacío de la línea de un
técnico abre un menú corto: «Programar una orden aquí» y, con `agenda.crear_tarea`, «Agendar tarea
para el técnico» (modal: qué, hora y duración). Sin el permiso, las tareas solo se ven.

## Aviso

Siempre `avisar`, con el mismo texto en todas partes: «Orden OT-000012 programada: Ana, lun 10:00»,
«… reprogramada: …» o «… asignada: Ana, sin fecha». Ya no hay avisos fijos «Listo».
