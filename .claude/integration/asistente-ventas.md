# Diseño: el asistente de IA vende, y «motivo cuando no suena»

Estado: parte 1 (el asistente vende, backend y panel) implementada por `agente-ventas` (rama
`agente/ventas-impl`, contrato en `contratos/conversaciones.md` §17.13). Parte 2 («motivo cuando no
suena») sigue pendiente. Pedido del PM. Se apoya en
`contratos/conversaciones.md` §17 (asistente autónomo 3b, visitas §17.10) y en el módulo `comercial`.
No contradice `CLAUDE.md`: todo es caso de uso con ACL, auditoría y outbox; sin PATCH de estados; sin
dependencias nuevas.

## Parte 1. El asistente puede vender

### Qué hace (flujo)

1. Un interesado escribe («¿qué planes tienen?», «quiero internet»). La categoría «Planes y precios»
   ya es `responde_solo`; con la acción nueva **`vender`** encendida en el perfil vigente, el asistente
   recibe cuatro herramientas más.
2. `registrar_interesado(nombre, direccion, plan_interes_id?)` → crea el **prospecto** (origen `otro`,
   detalle «WhatsApp · asistente de IA», teléfono = el número de la conversación) y lo **vincula a la
   conversación** (mensaje de sistema `prospecto_creado`, `conversacion.vinculo_creado`).
3. `evaluar_cobertura()` → sin argumentos. Toma **del servidor** la última **ubicación de WhatsApp**
   (clip → Ubicación) que mandó el cliente en esta conversación, la guarda como coordenadas del
   prospecto y corre `EvaluarFactibilidad` (el motor existente: distancia al router o planta externa).
   Al modelo solo le devuelve `viable | requiere_obra | no_viable | indeterminado` y una frase fija;
   nunca distancia, router ni caja.
4. `ver_planes()` → `comercial.Planes` (los planes activos de Argos, filtrados por el router sugerido
   cuando hay factibilidad viable). Nombre y precio de lista; se registran como «vistos» para que el
   validador de precios del asistente solo deje decir lo que salió de aquí.
5. `pasar_a_ventas(resumen)` → es `pasar_a_persona` con motivo nuevo `venta`: la conversación queda en
   la cola de su categoría con una nota interna que lleva el número del prospecto, el resultado de la
   factibilidad y lo que falta. Termina el turno. Ventas la toma como cualquier conversación.

Reglas de honestidad (van en las reglas obligatorias del prompt Y se validan en el servidor):

- **Nunca promete lo que factibilidad no confirma.** `viable`: puede decir «por la ubicación que nos
  compartiste, en principio llegamos; un asesor te confirma la instalación». Cualquier otro
  resultado (`requiere_obra`, `no_viable`, `indeterminado`, sin ubicación): no dice que hay ni que no
  hay cobertura, no da plazos de instalación y pasa a ventas («un asesor revisa tu zona»). El texto
  de ese caso lo da el servidor en el resultado de la herramienta.
- Sin ubicación de WhatsApp **no se inventan coordenadas**: Iris no tiene geocodificador (ver dudas).
  La dirección escrita se guarda en el prospecto, pero la factibilidad queda `indeterminado
  (sin_coordenadas)` y se pasa a ventas pidiendo la ubicación.
- Precios solo los de `ver_planes` (precio de lista, sin instalación ni descuentos). **No crea la
  cotización formal**: eso compromete a la empresa y sigue siendo de ventas (duda 1).
- No pide ni guarda DPI/NIT/documento; el nombre y la dirección se guardan rotulados «Dicho por el
  cliente, sin verificar» en las notas y pasan por la misma redacción del resto (`RedactarParaIA`).

### Casos de uso, permisos y alcance

| Herramienta | Caso de uso (con actor `asistente_ia`, canal `ia`) | Permiso que exige |
| --- | --- | --- |
| `registrar_interesado` | `conversaciones.crear_prospecto` → `comercial.CrearProspecto` | `prospectos.crear` |
| `evaluar_cobertura` | `comercial.EditarProspecto` (lat/lon) + `comercial.EvaluarFactibilidad` | `prospectos.editar`, `factibilidad.evaluar` |
| `ver_planes` | `comercial.Planes` (solo lectura) | `cotizaciones.crear` (así está el caso de lectura) |
| `pasar_a_ventas` | la salida de `pasar_a_persona` con nota | ninguno extra |

- `nucleo.PermisosAsistenteVentas()` = `prospectos.crear`, `prospectos.ver`, `prospectos.editar`,
  `factibilidad.evaluar`, `cotizaciones.crear`. **No van en el contexto de cada turno**: solo los lleva
  el contexto que arman las herramientas de venta (`ctxVentas`), y solo con `vender` encendida (mismo
  patrón que `ctxVisitas`). Fuera de ahí el ACL le niega todo (403). Nunca `prospectos.ganar`,
  `asignar`, `perder`, `cotizaciones.aceptar` ni `contratos.*`: ganar y firmar son de personas.
- `casosDelAsistente` ya acepta `conversaciones.crear_prospecto`; se agrega. Auditoría de cada paso
  con actor `asistente_ia`.
- `vender` es la acción número 11 del perfil: **apagada de fábrica**, apagable por cola
  (`accionesApagadas`) y solo con la categoría del último mensaje en `responde_solo` (va con
  `accionesDeDinero`). El panel suma el interruptor «Vender» en Administración / Asistente de IA.

### Eventos (outbox)

- Los de los casos que reutiliza: `prospecto.creado`, `prospecto.actualizado`, `factibilidad.evaluada`,
  `conversacion.vinculo_creado`.
- `asistente.accion_ejecutada` con `accion` = `registrar_interesado | evaluar_cobertura | ver_planes |
  pasar_a_ventas` y `entidad: "prospecto"` (valores nuevos de `accion`; la tabla ya es texto libre).
- `asistente.paso_a_persona` con `motivo: "venta"` (valor nuevo).
- `actividadAsistente.tipo = prospecto_registrado`.
- Idempotencia: claves `iris:asistente:<turno>:prospecto` y `…:cobertura`; un reintento del turno no
  crea otro prospecto ni evalúa otra vez.

### Topes, consentimientos y abuso

- Hereda todo lo del modo autónomo: ventana de 24 h, consentimiento y BAJA (un número en baja no
  recibe respuesta, así que no entra al flujo), tope de tokens del mes, turnos por hora/día (un
  número sin cliente tiene el tope diario más bajo) y `maxTurnos`.
- Topes propios, atómicos en la transacción (como los de visitas), en `ventas` de los ajustes:
  **1 prospecto por conversación** (si ya hay `prospecto_id`, la herramienta lo reconoce y no crea
  otro), `prospectosPorDiaEmpresa` (30, rango 1–500) y `coberturasPorDia` por conversación (3).
- Un prospecto de Argos con el número como secundario (`prospectoRestringido`): el asistente **no**
  usa las herramientas ni habla de su cotización, dirección o plan; pasa a una persona.
- Un cliente ya asociado (no es prospecto): no se crea prospecto; si pide un servicio adicional o
  cambio de plan, pasa a ventas sin crear nada (duda 2).
- Prospecto duplicado por teléfono: el caso de uso ya detecta al abierto del número; se reutiliza.

### Riesgos

1. **Cobertura falsa por una ubicación mal compartida** (el cliente manda el pin de otro lugar):
   por eso `viable` solo habilita «en principio», y la visita técnica (`factibilidad-manual`) sigue
   mandando antes de ganar.
2. **El modelo inventa precios/plazos:** validación existente de «vistos» + el resultado de `ver_planes`
   como única fuente; la regla de prompt es solo un refuerzo.
3. **Spam de prospectos desde números desconocidos:** topes de arriba + turnos sin cliente.
4. **Dato personal:** nombre y dirección van al prospecto (dato propio del interesado), no a logs ni a
   eventos (los eventos llevan ids, nunca el texto).
5. **Argos caído:** `ver_planes` responde sin planes y el asistente pasa a ventas; prospecto y
   factibilidad son locales y funcionan sin conector (Iris funciona completo sin Argos).

### Dudas para el PM

1. ¿Que el asistente también cree la **cotización** (solo con factibilidad `viable` y un plan elegido,
   vigente 15 días) o la deja a ventas? Propuesta: v1 solo informa planes de lista.
2. ¿Y a un **cliente actual** que pide otro servicio? Propuesta: pasa a ventas sin crear prospecto.
3. **Geocodificar la dirección escrita** (hoy no hay) requeriría un servicio de mapas (p. ej. Nominatim
   propio en Docker, como el OSRM). Propuesta: v1 solo con ubicación de WhatsApp.
4. ¿Origen propio `asistente` para filtrar en ventas? Hoy `otro` + detalle (sin migración).

## Parte 2. «Motivo cuando no suena»

### Lo que Iris puede saber (sin inventar)

La Issabel no informa «No molestar» ni «ocupado» como motivo. Lo que **sí** viaja por el AMI de solo
lectura (E4a) en la pata de cada extensión que sonó:

- `DialEnd.DialStatus` de esa extensión: `BUSY`, `NOANSWER`, `CANCEL`, `CHANUNAVAIL`, `CONGESTION`,
  `DONTCALL`, `TORTURE`.
- `Hangup.Cause` (código Q.850) y `Cause-txt` del canal de la extensión (17 ocupado, 19 no contestó,
  21 rechazada, 20 ausente…).

`BUSY` no distingue «está en otra llamada», «tiene No molestar» ni «rechazó»: se muestra como lo que
informó la centralita, **nunca** como «No molestar». Lo que Iris no tiene y no promete: el motivo real,
el código SIP exacto (Asterisk entrega Q.850, no SIP) y el estado de registro de la extensión (haría
falta escuchar `PeerStatus`/`ContactStatus`; queda fuera, es una mejora aparte).

### Qué se implementa

- Migración: `mensajeria.centralita_receptores` suma `senal` (el `DialStatus`, lista cerrada),
  `causa` (entero Q.850 0–127) y `causa_texto` (≤ 60, saneado). Una fila por persona a la que sonó: en
  un grupo de timbrado cada extensión trae el suyo.
- AMI: `traducirEvento` reconoce `DialEnd` con `DialStatus` ≠ `ANSWER` de una extensión registrada y el
  `Hangup` del canal de esa extensión (hecho `senal`); el motor los aplica solo a llamadas seguidas.
  Valores fuera de la lista se guardan como `otro` (nada del paquete crudo, solo el campo).
- API: la llamada perdida de la centralita (`GET /centralita/llamadas`) suma, por receptor,
  `senal` y `causa` con su texto legible en español («La centralita informó: ocupado (causa 17)»).
  Evento `llamada.perdida` suma `senales[]` (`extension`, `senal`, `causa`); sin números ni nombres.
- Panel: en la fila de la llamada perdida, «Sin respuesta · ocupado (causa 17)» y un «?» de ayuda:
  «Iris solo ve lo que informa la centralita. Ocupado puede ser otra llamada, No molestar o un rechazo
  del teléfono; Iris no puede distinguirlos.» Sin señal: «Sin respuesta» a secas.
- Permisos: los de la lista de llamadas de la centralita; nada nuevo.

### Riesgos

- Que la Issabel no envíe `DialEnd`/`Cause` en alguna instalación: queda «Sin respuesta» sin detalle
  (nunca un motivo supuesto). Se documenta en el runbook de la centralita.
- Ese texto viaja al panel: se limita a la lista cerrada y a un `causa_texto` saneado.

## Orden de entrega (PRs pequeñas)

1. Este diseño (docs).
2. Asistente vende: backend (permisos, ajustes `ventas`, herramientas, pruebas contra Postgres,
   OpenAPI y contratos, README, catálogo y `eventos.md`).
3. Asistente vende: interruptor y ajustes en el panel (con prueba).
4. «Motivo cuando no suena»: backend + panel + ayuda.

## Decisiones de la implementación (parte 1)

Lo que el diseño dejaba abierto, con la opción más conservadora:

- Dudas 1–4: v1 sin cotización, un cliente actual pasa a ventas sin crear nada, sin geocodificar la
  dirección escrita y origen `otro` + detalle (sin migración del origen).
- Sin ubicación de WhatsApp, `evaluar_cobertura` corre igual la factibilidad (queda `indeterminado
  (sin_coordenadas)`, como pide el diseño) y al modelo le dice que el cliente puede compartirla; nunca se
  usan coordenadas que no vengan de un mensaje de ubicación del periodo.
- La validación de cobertura del servidor bloquea tanto «hay cobertura» como «no hay / sin cobertura»
  sin una factibilidad viable del prospecto: el mensaje no se envía y sigue una persona.
- El tope por día de la empresa cuenta los prospectos con clave del asistente creados en las últimas
  24 h (hora de la base), con candado consultivo por empresa.
- Un tope alcanzado, un número restringido o un cliente asociado no son una falla: el turno pasa a
  ventas (`venta`) con el motivo en la nota.
- Los topes de `ventas` se editan en **Límites** (dos campos: no ameritan pantalla propia ni un modal
  dentro de la pantalla principal, que ya es un formulario).
- Dependencias con comercial (I2): ninguna nueva; se usan sus casos de uso tal como están.
- Revisión de seguridad de #381: `evaluar_cobertura` solo escribe coordenadas y evalúa si el prospecto
  lo registró el asistente, no tiene factibilidad manual y no está cotizado (si no, pasa a ventas sin
  tocar nada); `cotizaciones.crear` sale de `PermisosAsistenteVentas` y queda solo en el contexto de
  `ver_planes` (`PermisosAsistentePlanes`); el bloqueo de cobertura cubre más frases («cubrimos», «zona
  cubierta», «damos servicio en tu zona», «dentro del área de cobertura», «tiene cobertura»).

