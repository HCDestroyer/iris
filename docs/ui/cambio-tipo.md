# Cambio de tipo de servicio (B36)

Contrato con Argos 0.15.1 §13.4. Un cliente de cable quiere también internet (o al revés): se pide una
**orden de cambio de tipo** con el plan destino y su precio. Iris no calcula montos: el precio nuevo lo
factura Argos desde el siguiente periodo, sin prorrateo. Al cerrar la orden con éxito, Iris le pide el
cambio a Argos por la cola de pendientes. Con Argos en una versión anterior a la 0.15.1 no se ofrece: se
hace en Argos.

## Dónde se abre

| Pantalla | Desde |
| --- | --- |
| «Datos del cliente / servicio» (ticket, orden y comercial) | Enlace «Cambiar tipo de servicio» bajo cada servicio, con `ordenes.crear_cambio_tipo` (admin y supervisor) y el servicio no retirado; la página también lo exige |

Lleva a una **página propia** (`/ordenes/cambio-tipo?cliente=&servicio=`, `FormularioPagina`): son más de
tres campos. «Atrás» vuelve a donde estabas y salir con cambios pregunta antes.

## Campos, en este orden

1. **Servicio actual** (solo lectura): `LineaServicio` con el tipo de hoy.
2. **Plan nuevo** (`GrupoOpciones`, una tarjeta por plan de otro tipo): nombre, tipo con ícono y texto,
   precio «Q275.00 al mes» y, si agrega internet o IPTV, «El técnico elige el router en la visita». Debajo,
   un `Aviso` informativo: «Argos factura el precio nuevo desde el siguiente periodo, sin prorrateo».
3. **Motivo** (`CampoSelector`): los que describen el cambio, el sugerido primero; «Otro» pide el texto
   (`Campo`, 3 a 500).
4. **Router** (`CampoSelector`, opcional, solo si el plan lo requiere): «Lo elige el técnico en la visita»
   por defecto; los de la zona del servicio primero.
5. **Notas para el técnico** (`CampoArea`, opcional).

El botón principal dice «Crear orden de cambio»; si falta el plan lo dice. Si no se puede pedir, la
página muestra el motivo en un `Aviso` con ícono y texto (versión anterior de Argos, servicio retirado,
Argos sin responder con «Reintentar», o ya hay una orden abierta, con el enlace a ella).

## En la orden

- **Panel** (pestaña Resumen): tarjeta «Cambio de tipo de servicio» con «Cable (TV) → Internet y cable»,
  el plan y su precio con la nota de facturación, el motivo, el router (con «Elegir router» mientras la
  orden siga abierta y el cambio lo requiera) y el estado del envío a Argos con ícono, texto y color:
  Sin enviar (al cerrar con éxito) · En cola · Hecho · Rechazado (con el detalle de Argos; no se reintenta
  solo: se corrige y «Reintentar» lee otra vez el servicio y lo manda con la versión nueva, o se resuelve a
  mano) · Resuelto a mano. Sin elegir router, la tarjeta dice el actual del servicio, que es el que se manda. Si Argos no puede
  encender o cortar el cable a distancia, pide una orden de corte manual aparte (§13.2).
- **App de campo** (`/campo`, también sin señal): en el resumen, el bloque «Cambio de tipo» con el destino
  y, si agrega internet o IPTV, los routers como tarjetas de 44 px; «Guardar router» encola
  `orden.fijar_router_cambio`. Con un router en el servicio, la insignia dice «<router> (el actual)» y no
  falta nada; sin ninguno, el cierre lo pide («Elige el router del cambio de tipo»). Sin precios (el
  servidor no los manda al técnico, ni en la descripción) ni nombres de sistemas.

## Teléfono (390 px)

```
┌──────────────────────────────┐
│ ← Cambiar tipo de servicio ? │  encabezado fijo
├──────────────────────────────┤
│ Servicio actual              │
│ TV Básica · Activo · Cable   │
│ Plan nuevo                   │
│ ┌──────────────────────────┐ │
│ │ ◉ TV + Internet 50       │ │  tarjetas de 44 px o más
│ │   Internet y cable        │ │
│ │   Q275.00 al mes          │ │
│ │   El técnico elige router │ │
│ └──────────────────────────┘ │
│ ⓘ Argos factura desde el     │
│   siguiente periodo          │
│ Motivo  [ Agregar internet ▾]│
│ Router  [ En la visita     ▾]│
├──────────────────────────────┤
│ [   Crear orden de cambio   ]│  acción fija abajo
└──────────────────────────────┘
```

Escritorio (1280 px): la misma página centrada, los planes en dos columnas. Claro y oscuro con los tokens
`--iris-*`; el scroll va dentro del contenedor.

## Manual

`/manual/ordenes/cambio-tipo` (panel) y, en la app de campo, la pregunta «Es un cambio de tipo de servicio» de `/campo/manual/orden`.
