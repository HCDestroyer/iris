# Demo de Argos + Iris (más de 1000 clientes)

Una instalación de demostración con datos creíbles: los clientes, servicios y facturas los genera
**ArgosISP** con su demo; Iris los trae con su **primera sincronización normal** y después el comando
`iris demo` llena Iris con meses de atención, campo y ventas sobre esos clientes. Iris **nunca inventa
clientes**: todo lo que genera cuelga de la instantánea que leyó de Argos.

> Estado: diseño (PR 1). Lo marcado *(pendiente)* se construye en las PR siguientes.

## 1. Garantía: en demo nada sale

Una instalación de demo lleva **`IRIS_DEMO=1`** en el entorno de todos sus procesos (`iris`, `worker`,
`mensajeria`). Con esa bandera, el código corta **antes de abrir la conexión** cada salida real y
devuelve `demo.ErrEnvio` («modo demo: Iris no envía nada fuera»):

| Salida | Dónde se corta | Regla |
| --- | --- | --- |
| WhatsApp (mensajes, plantillas, medios, llamadas, registro del número) | cliente `HTTPMeta` de mensajería | todo |
| Webhooks a Argos | cliente `HTTPArgos` de mensajería | toda petición con `X-Webhook-Id` |
| Escrituras en Argos y Horus (pendientes: activar, comodato, consumo, alta, Wi-Fi por ACS, Nodo, cortes) | `conector.Cliente` y `conector.NuevoHTTP` | toda petición con `Idempotency-Key` (contrato §0: toda escritura la lleva) |
| Correo (tickets, sistema) | `soporte/correo.Enviar` y la prueba SMTP | todo |
| Push (FCM) | `notificaciones.ClienteFCM` | todo |
| Voz (servidor de voz y su enlace, SIP de la centralita) | el `Control` del marcador que Iris pasa a `voz.NuevoCliente` y `voz.Enlazar` (`internal/voz` no depende de Iris), `sippuente.Conectar` | todo |

Las **lecturas** de Argos (GET y las consultas sin `Idempotency-Key`) siguen funcionando: sin ellas no
hay primera sincronización ni fichas de cliente. El asistente de IA no está en la lista: no le manda
nada a un cliente (lo que conteste por WhatsApp se corta en la fila de WhatsApp).

Además, como segunda capa:

- `iris demo` **se niega a correr** sin `IRIS_DEMO=1`, y también contra una base que ya tenga
  actividad que no sea del demo (tickets, órdenes o conversaciones sin su marca en `demo.registro`).
- El demo usa un canal de mensajería de tipo **`simulado`** (nunca manda) y no crea correo del
  sistema, buzones, dispositivos push, centralitas ni servidor de voz.
- Los teléfonos que inventa Iris (contactos de la bandeja, llamadas) salen del código de país
  **+999**, que la UIT no asigna: ningún número de ese rango puede recibir un mensaje. Los de los
  clientes vienen de Argos, que usa su propio rango reservado. Los correos son `@demo.invalid`.
- El panel lo mostrará con una franja «Demo» *(pendiente, frente del panel)*.

La prueba `internal/nucleo/demo` y una prueba por cada salida de la tabla (`demo_test.go` en
`conector`, `mensajeria`, `notificaciones`, `soporte/correo` y `sippuente`) levantan un servidor
falso que cuenta conexiones y comprueban que con la bandera llegan **cero** (y sin ella, una).

Al arrancar, `iris`, `worker` y `mensajeria` escriben en el log
`modo demo (IRIS_DEMO=1): no sale ningún envío …`.

## 2. Orden de la puesta en marcha

1. **Argos demo** (en el servidor de Argos):
   `sudo argosisp demo --semilla 20261203 --clientes 1200 --empresas 2 --conector-iris`
   (en desarrollo, `pnpm demo:operacion …`). La empresa 2 es pequeña (Alta Verapaz). Trae planes de
   internet, cable e IPTV, 6 meses de facturas, pagos, morosos, promesas y cortes, comprobantes,
   contactos, OLT y cajas con coordenadas y servicios retirados, con teléfonos de un rango reservado y
   correos `example`/`.invalid`. Corre en su modo que no envía nada. `--conector-iris` crea el
   conector y **muestra el token una sola vez**. (Los nombres de opciones pueden cambiar.)
2. **Instalar Iris con `IRIS_DEMO=1`** en su `.env` (instalador normal o `infra/demo/`).
3. **Crear el conector de Argos en Iris** con la URL de Argos demo y ese token (Integraciones →
   Argos). Al activarlo arranca la **primera sincronización** normal (no se toca).
4. Esperar a que termine (`argos.sincronizacion_terminada` con resultado `completa`; en el panel,
   Integraciones → Argos).
5. **`iris demo`** (ver §4). Imprime las contraseñas de los usuarios de demo **una sola vez**.

## 3. Qué genera `iris demo`

Todo es determinista para una `--semilla` y una fecha de referencia (`--hoy`, por defecto hoy en
Guatemala): mismos clientes, mismos textos, mismas proporciones. Cantidades para ~1200 clientes en 2
empresas (escalan con el número de clientes sincronizados; `--escala` las multiplica):

| Área | Qué | Cuánto |
| --- | --- | --- |
| Usuarios | uno o más por rol base: `admin`, `supervisor`, `despacho`, `soporte` (6), `tecnico` (12), `ventas` (3), `lectura`, `caja`; correo `<rol>NN@demo.invalid`, empresas de Argos asignadas | ~26 |
| **Tickets** | 6 meses; las categorías y SLA de fábrica; prioridades baja 30 %, media 45 %, alta 20 %, crítica 5 %; origen panel, portal, correo, Argos, Horus | ~2 400 |
| | abiertos hoy: en plazo, **en riesgo** (pasó el 80 %) y **vencidos**; nuevos, abiertos y en espera | ~120 (60 / 35 / 25) |
| | cerrados con SLA cumplido ~85 %, vencido ~15 %; **escalados** ~8 %; **fusionados** ~3 % | |
| | mensajes públicos e internos (1–6 por ticket), respuestas del agente y del cliente | ~9 000 |
| | **encuestas** en ~60 % de los resueltos (calificación sesgada a 4–5; ~6 % ≤ 2 con alerta) | ~1 300 |
| **Bandeja WhatsApp** | 1 canal `simulado` por empresa; colas Soporte, Cobros y Ventas; 8 etiquetas; respuestas rápidas | |
| | conversaciones de 6 meses: ~85 % resueltas, el resto abiertas (sin asignar, asignadas, esperando al cliente); asignaciones y traspasos, notas internas con mención, vínculo al ticket | ~1 000 |
| | mensajes (3–15 por conversación, del cliente y del agente) | ~8 000 |
| Llamadas | registradas en la bandeja: contestadas, perdidas con devolución, con nota | ~150 |
| **Campo** | zonas (las de Argos; si no hay, 4 por empresa), 4 cuadrillas, 12 técnicos con turnos | |
| | órdenes de 6 meses: instalación 35 %, visita 45 %, retiro 10 %, cambio de equipo 10 %, en todos los estados (pendiente, programada, en camino, en sitio, pausada, cerrada, fallida, cancelada), con su checklist | ~700 |
| | agenda: hoy y el resto de la semana programados por técnico | ~40 hoy, ~150 la semana |
| **Ventas** | prospectos en todo el embudo (nuevo → contrato, y perdidos con motivo), con actividades, factibilidad, cotización y contrato | ~250 |

No genera: adjuntos binarios (fotos y firmas: el checklist queda sin el ítem de foto obligatorio o
con la orden sin cerrar), rutas del día ni posiciones GPS (frente de mapa y rutas, otra sesión),
cobros, activaciones ni bienvenidas en Argos (son escrituras en Argos).

### Por los casos de uso

Todo se escribe por los casos de uso con actor `sistema`, canal `consola` y su `RequestID`, así que
hay auditoría y eventos por outbox (y los relays los procesan: lo que iría a Argos se corta por §1).
La historia se consigue con el **reloj** de cada módulo: soporte, campo, agenda, comercial y
mensajería aceptan `Reloj`/`Ahora`, y el demo lo mueve a la fecha de cada paso (un ticket de hace 4
meses se crea, se responde y se resuelve con las horas de hace 4 meses, y su SLA se calcula igual que
en producción). La auditoría guarda además la hora real de la siembra (`created_at`), que es la
verdad.

Excepciones justificadas (a esta escala, o porque el caso de uso no existe):

- **Encuestas:** el caso de uso público pide el token del enlace; el demo lo pide con el caso de uso
  `enviar` y responde con el `responder` público (sin correo: el canal es `enlace`).
- **Mensajes del cliente en la bandeja:** entran por el mismo caso de uso que un webhook de Meta
  (mensaje entrante) sobre el canal `simulado`, sin pasar por HTTP.
- Si alguna pieza no tiene caso de uso con reloj, se anota aquí con su motivo antes de escribirla por
  SQL (*pendiente de confirmar al programarla*).

### Idempotente y reiniciable

- Cada cosa generada tiene una **clave estable** (`demo:<semilla>:ticket:0042`) en
  `demo.registro (clave, entidad, entidad_id, corrida_id)`, en el schema propio `demo` (migración
  nueva). Volver a correr con la misma semilla completa lo que falte y no duplica: un corte a la
  mitad se retoma.
- Otra semilla sobre un demo ya sembrado se rechaza: primero `--reiniciar`.
- **`--reiniciar`** borra solo las filas listadas en `demo.registro` (y lo que cuelga de ellas) en
  `soporte`, `campo`, `agenda`, `comercial`, `mensajeria` y los usuarios del demo, en una
  transacción auditada (`demo.reiniciado`). **No toca** la instantánea de Argos, los conectores,
  `auditoria.*` (solo inserción: queda el rastro de la siembra y del borrado), el outbox ya publicado
  ni nada que no esté en el registro.

## 4. Cómo se corre

```sh
# dentro del contenedor de la API (o con irisctl exec api …)
iris demo --semilla 20261203            # siembra (o completa) el demo
iris demo --semilla 20261203 --hoy 2026-12-03   # fecha de referencia fija (capturas iguales)
iris demo --reiniciar                   # borra solo lo del demo
iris demo --reiniciar --semilla 7       # borra y vuelve a sembrar con otra semilla
```

Salida: un resumen por área (cuántos creó, cuántos ya existían) y, **solo cuando crea un usuario**,
su correo y una contraseña al azar que no se vuelve a mostrar (no se guarda en el repo ni en logs).
Sale con error si falta `IRIS_DEMO=1`, si no hay conector de Argos activo, si la primera
sincronización no terminó `completa`, o si hay menos de 1000 clientes sincronizados (`--minimo`
cambia ese piso).

Tiempo esperado: unos minutos para ~1200 clientes (el grueso son ~20 000 casos de uso).

## 5. Qué necesita de Argos

- El demo de Argos con `--conector-iris` y su modo sin envíos reales.
- Coordenadas en clientes y servicios (para órdenes y factibilidad) y OLT/cajas (factibilidad).
- Zonas con nombre (Iris las usa para sus zonas; si no hay, crea las suyas).
- Que la primera sincronización termine `completa`: `iris demo` solo **lee** su resultado.
- El rango reservado de teléfonos que usa Argos, para escribirlo aquí y no repetirlo en Iris.

## 6. Preguntas abiertas

- **Prospectos ganados:** `ganar` con conector pide el alta a Argos (escritura, cortada en demo).
  Propuesta: el embudo llega hasta `contrato` firmado y `perdido`; los ganados se muestran solo si
  el líder acepta pendientes «cortados por demo» en la cola.
- **Franja «Demo» en el panel:** la pide `IRIS_DEMO=1` por `/salud`; es del frente del panel.
