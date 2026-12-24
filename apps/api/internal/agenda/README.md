# agenda

Zonas, cuadrillas, técnicos (turnos, ausencias y capacidad diaria por tipo de orden) y las citas de
las órdenes programadas, con la ventana acordada con el cliente, y las rutas del día (propuesta con
OSRM, publicación y ruta propuesta frente a la real). Schema `agenda`.

## Qué hace

- **Zonas** (`agenda.zonas`): espejo de `integracion.argos_zonas` con **el mismo id** que en Argos
  (así `zona_id` de tickets, órdenes, servicios y alcances sigue siendo el de Argos) más las
  **locales** (sin conector o fuera del catálogo; ids desde 10^12) y las **migradas** (ids que ya
  estaban en uso sin catálogo). Polígono GeoJSON propio opcional (Polygon o MultiPolygon, anillos
  cerrados, hasta 5000 vértices), también en las de Argos. El nombre de una zona de Argos no se
  edita en Iris. Job `agenda.espejo_zonas` (cada 10 min y al arrancar el worker): nuevas,
  renombradas o de otra empresa; las que salen del catálogo de Argos se desactivan (solo si Iris
  tiene el catálogo de esa empresa). Una zona que llega por un dato de Argos antes que el catálogo
  se copia al vuelo como «Zona N» (`ZonaDeArgos`).
- **Cuadrillas** con las zonas que atienden y capacidad propia. Una cuadrilla sin zonas atiende
  todas para el filtro `zonaId` de asignables, pero **no** la cubre un alcance por zona (falla
  cerrado: sus técnicos, fichas y posiciones solo los ve el alcance global o el de esa cuadrilla).
- **Técnicos**: una ficha por usuario (la persona: sus turnos, ausencias y citas valen en todas
  sus empresas) con cuadrilla, bodega de Argos, habilidades, base, teléfono de contacto (hasta 30
  caracteres: dígitos, espacios, `+`, `-`, paréntesis y puntos, con al menos 7 dígitos; vacío = sin
  teléfono) y `activo`. Solo personas activas con `ordenes.ver_propias` u `ordenes.ver` que operen
  en la empresa activa. `GET /tecnicos/candidatos?q=` (`agenda.crear_tecnico`, acción de auditoría
  `agenda.candidatos_tecnico`) lista las personas aún sin ficha con `ordenes.ver_propias`; con el
  permiso limitado, solo aquellas cuyo rol de técnico es de una zona o cuadrilla del alcance. Es el
  selector de usuario del alta en el panel (no exige `usuarios.ver`).
- **Turnos** semanales en hora de Guatemala (día ISO, `HH:MM`, fin hasta `24:00`, sin cruces en un
  día; un turno nocturno se parte en dos). **Ausencias** (rango UTC, motivo); registrar una devuelve
  las citas vivas que caen dentro (no se mueven solas). **Capacidad** diaria por tipo de orden (o
  todos), en cupos y/o minutos, del técnico o de la cuadrilla (suma de sus técnicos); sin líneas =
  sin límite.
- **Citas** (`agenda.citas`, una por orden): campo delega en `ReservarCita` al programar,
  reprogramar o cambiar el técnico de una orden programada. Valida, con un candado por técnico (y
  por cuadrilla): ficha activa (`tecnico_sin_agenda`), cita dentro de un turno y sin cruzar la
  medianoche (`fuera_de_turno`), sin ausencia (`tecnico_ausente`), sin cruzarse con otra cita viva
  del técnico —programada, en camino, en sitio o pausada, de cualquier empresa— (`solape`), capacidad del
  día —cuentan las vivas y las cerradas— (`capacidad_excedida`) y ventana (`fuera_de_ventana`: el
  inicio cae dentro; hasta 24 h). Al reprogramar sin ventana nueva se conserva la anterior si el
  nuevo inicio cae en ella. Sin técnico, cancelada o reabierta: la cita se borra (`QuitarCita`).
- **Asignables** (`GET /tecnicos/asignables?zonaId=&fecha=&tipo=`): fichas activas que atienden la
  zona (cuadrilla) y pueden ver sus órdenes (la misma regla con que campo valida al técnico), con
  turnos, ausencias, citas, huecos libres y capacidad usada del día; `disponible` o `motivo`
  (`sin_turno`, `ausente`, `capacidad_completa`, `sin_espacio`). Los disponibles primero. Las
  tareas propias pendientes ocupan al técnico: `libres`, `minutosLibres` y `sin_espacio` ya las
  descuentan (como los huecos ofrecidos de `huecos.go`).
- **Calendario** (`GET /agenda?desde=&hasta=&tecnicoId=&cuadrillaId=&zonaId=`, hasta 31 días): citas
  con su orden, ausencias y `tareas` (propias del técnico, pendientes o hechas, sin las anuladas,
  de la empresa activa) de los técnicos visibles: el panel las pinta, así un hueco que se ve libre
  es el mismo que ofrece `/tecnicos/asignables`. Hasta 2000 citas y 2000 tareas (`Config.LimiteCalendario`)
  y 1000 técnicos: si hay más, `truncado: true` (el panel no calcula totales sobre esa respuesta).
  Cada cita viva trae `conflictos` (`ausencia`, `solape`) calculados sobre **toda** la agenda de
  su técnico (cualquier empresa, sin filtro ni alcance), solo con el tipo.
- **Permisos** `agenda.*` (uno por acción). Zonas y cuadrillas: el permiso sin límite de alcance
  (403 si no). Técnicos: alcance por cuadrilla (o por las zonas que atiende su cuadrilla); fuera de
  lo visible, 404; visible sin alcance para la acción, 403 `fuera_de_alcance`.
- **Empresa activa:** zonas y cuadrillas con `empresa_id` null se ven desde todas las empresas,
  pero solo las modifica quien tiene `empresas.todas` sin límite (o en modo sin conector) y, con
  empresas registradas, no se pueden usar en tickets ni órdenes (422): un admin global les asigna
  empresa o las reemplaza. Una cuadrilla cubre por alcance solo si es de la empresa activa.
  Técnicos: los usuarios que operan en la empresa activa; la **ficha** (datos, turnos, capacidad,
  ausencias) se modifica solo desde la empresa de su cuadrilla —sin cuadrilla, o de otra empresa,
  hace falta `empresas.todas`— y el `detalle` de sus ausencias solo lo ve esa empresa. En
  asignables, una cita de otra empresa sale como `ordenId: 0`, `estado: ocupado` (solo el
  horario). `agenda.zonas`, `agenda.cuadrillas` y
  `agenda.citas` se registran para la adopción.

## Rutas del día (`agenda.rutas`, `agenda.ruta_paradas`)

- **Proponer** (`POST /rutas/proponer`, `rutas.proponer`; `ProponerRuta`): las citas del técnico ese
  día en la empresa activa (programadas, en curso y terminadas; hasta 100). Las ya en camino, en
  sitio, pausadas o terminadas van primero en el orden real (`fija`, con su hora real); el resto se ordena
  para **llegar dentro de la ventana** acordada con el cliente (llegar antes = esperar; después =
  retraso, que pesa 100 veces el tiempo) con la menor hora de terminar y luego el menor viaje.
  Duración de cada parada = la del tipo de orden. Exacto (todas las permutaciones) hasta 8 paradas;
  más, semillas (por ventana, por cita, vecino más cercano) con reubicación y 2-opt, acotada a
  250 ms (por encima de 30 paradas solo 2-opt) y cortada si se cancela la petición. Las paradas
  sin coordenadas van al final (viaje 0). Sale de la base de la ficha (hoy sin paradas hechas, de
  la última posición de menos de 2 h; con paradas hechas, de la última); hora de salida = inicio
  del turno (o la primera cita); hoy, lo pendiente no empieza antes de ahora. `ordenIds` = orden
  manual. `salida`: `base` (422 `sin_base`), `posicion` (donde está el técnico: solo hoy, con
  `campo.ver_posiciones` y una posición de menos de 2 h, 422 `sin_posicion`; con paradas terminadas
  se sigue desde ahí) o `auto`. Con una orden en curso siempre se sigue desde ella.
  Prioridad: una orden `alta`, o con ticket `alta` o `critica`, va lo antes posible (cada segundo
  que espera pesa como uno de terminar tarde; el retraso en una ventana pesa 100). Una cita **sin
  ventana** acordada se puede visitar a cualquier hora del día.
  Crea o rehace el **borrador** (uno por técnico, día y empresa); la publicada no se toca.
- **Ahorro:** `distanciaOriginalM` y `viajeOriginalSeg` son la misma ruta (salida, matriz y paradas
  fijas) en el orden de las citas. La diferencia puede ser negativa (se maneja más para llegar a
  tiempo). null en rutas anteriores y cuando no se sabe de dónde sale (`primera_parada`).
- **Recálculo** (job `agenda.recalcular_rutas`, cada minuto; `RecalcularRutas`): una ruta de hoy en
  adelante que quedó desactualizada hace más de 20 s (desde el último cambio) se propone sola, con la
  misma `salida` que pidió despacho, como **borrador**
  (`automatica`, sin `propuestaPor`). Nunca publica, ni pisa un borrador vigente o con orden manual.
  Reintenta hasta 2 h después del cambio. Una corrida a la vez (candado de Postgres). El worker necesita `IRIS_OSRM_URL`, como la API.
- **OSRM** (`IRIS_OSRM_URL`, `IRIS_OSRM_ESPERA`): solo si el actor puede proponer esa ruta (alcance
  sobre el técnico y todas sus paradas), la matriz (`/table`), el plan y el trazo (`/route`) se
  calculan **una vez, fuera de la transacción**; dentro se vuelve a leer y, si la huella de la
  entrada no cambió, se reutiliza el plan; si cambió, línea recta (`datos_cambiaron`). Sin OSRM o si
  no responde: línea recta (haversine × 1,3 a 30 km/h), mismo orden por ventana y distancia, y la
  ruta lo dice (`motor: haversine`, `degradada: true`, `motivoMotor`), nunca un 500.
- **Publicar** (`POST /rutas/{id}/publicar`, `rutas.publicar`, `version`): solo un borrador vigente
  (422 `ruta_desactualizada` si una cita cambió). La publicada anterior pasa a `reemplazada`
  (historial, `reemplazadaPorId`). Ninguna ruta se borra.
- **Reasignación en caliente:** `ReservarCita` y `QuitarCita` marcan `desactualizada` (con motivo)
  el borrador y la publicada del técnico y día de antes y de después. La publicada sigue siendo la
  del técnico hasta publicar otra; el paquete lo avisa.
- **Leer** (`GET /rutas?fecha=`, `GET /rutas/{id}`, `rutas.ver`): paradas con llegada estimada y
  real (`en_sitio`), `desvioSeg`, `vigente`, y el recorrido real del día (`campo.posiciones`,
  muestreado a 1000 puntos; exige `campo.ver_posiciones`, si no `disponible: false`). El nombre del
  cliente (`clienteNombre`) exige que el alcance de `ordenes.ver` cubra la orden (si no, null): el de
  Argos solo con `clientes.ver` y si la instantánea es de la empresa de la orden; si no, el contacto.
- **Alcance (falla cerrado):** la ruta se ve si el alcance de `rutas.ver` cubre la cuadrilla del
  técnico (como las fichas) y es de la empresa activa; si no, 404. Una parada cuya orden el alcance
  no ve (ni zona, ni cuadrilla de la orden, ni cuadrilla del técnico por alcance de cuadrilla) sale
  `oculta` (solo su posición en la secuencia: sin orden, estado, horas, lugar ni viaje; la
  siguiente sin viaje ni distancia; la ruta sin `geometria`), y con ella no se puede proponer ni
  publicar (403). Si la ruta sale de la última posición del técnico, la salida, el trazo, los
  viajes, las horas estimadas y los totales solo los ve quien tiene `campo.ver_posiciones` sobre él
  (a los demás, `posicionOculta`). Una ruta solo lleva órdenes de su empresa.
- **App de campo:** `RutaPublicadaDelTecnico` (campo arma `ruta` del paquete y de los cambios) y
  `TurnoDelDia` (turno del día sin ausencias: `turno` del paquete).

## Tareas propias del técnico (`agenda.tareas`)

Algo del técnico con hora y duración que no es una orden (recoger material, revisar una caja…),
ligado o no a una orden que ve o a un cliente de la instantánea de Argos. Id = uuid v7 del cliente
(en la app, el de la operación `tarea.crear` del lote), `version` y borrado lógico (anular).

- `POST /agenda/tareas` (`agenda.crear_tarea`: técnico, supervisor, despacho y admin): para uno
  mismo o, con `tecnicoId`, para un técnico cuya cuadrilla cubre `agenda.ver`. Idempotente por `id`
  (reintento → la misma tarea con `duplicada`; id de otra → 409 `tarea_ajena`). Si choca con una cita
  viva del técnico no se bloquea: `solapaCon[]`. Al revés tampoco: `ReservarCita` no rechaza una
  cita que cae sobre una tarea (la tarea es tiempo apartado, no un compromiso con el cliente). El
  panel no la ofrece entre las franjas libres y, con «Otra hora», advierte antes de guardar.
- `POST /agenda/tareas/{id}/completar` y `/anular` (`agenda.completar_tarea`, `agenda.anular_tarea`):
  el dueño o quien lo supervisa (`agenda.ver` y el permiso sobre su cuadrilla); si no la ve, 404.
  Ya hecha / ya anulada → sin cambios con `aviso`; anular una hecha o completar una anulada → 409.
- `GET /agenda/tareas?desde=&hasta=&tecnicoId=&incluirAnuladas=` (`agenda.ver`, hasta 31 días,
  cursor): las del calendario de despacho según el alcance, con el nombre del técnico.
- App de campo: `TareasDelTecnico` (paquete y cambios); el lote llama a `CrearTareaEnTx`,
  `CompletarTareaEnTx` y `AnularTareaEnTx` dentro de su transacción (idempotencia por operación).
  La orden ligada la valida campo (`UsarOrdenes`: las reglas de visibilidad de `GET /ordenes/{id}`).

## Para soporte y campo

`ValidarZona` (zona indicada por una persona: existe, activa, de la empresa; 422 en el campo),
`ZonaDeArgos` (zona de un dato de Argos: la copia si falta), `ValidarCuadrilla`, `ReservarCita`,
`QuitarCita` (método: marca la ruta), `CitasDeOrdenes`, `RutaPublicadaDelTecnico`. `soporte.tickets` y `campo.ordenes` tienen llave foránea de
`zona_id` y `cuadrilla_id` al catálogo (migración `20261028175434`: los valores huérfanos se
conservan como zona o cuadrilla «migrada» con el mismo id. Si la usan varias empresas nace sin
empresa e **inactiva**: las filas que ya la referencian siguen válidas (la FK no mira `activa`),
pero no se usa en datos nuevos hasta que un admin global (`empresas.todas`) le asigne empresa —hoy
por SQL, `UPDATE agenda.zonas SET empresa_id = …, activa = true`— o la reemplace).

## Eventos

- **Emite:** `orden.programada` (en la transacción de la acción de campo), `zona.creada`,
  `zona.actualizada`, `cuadrilla.creada`, `cuadrilla.actualizada`, `tecnico.creado`,
  `tecnico.actualizado`, `tecnico.ausencia_registrada`, `tecnico.ausencia_anulada`, `ruta.propuesta`,
  `ruta.publicada`, `ruta.desactualizada`, `tarea.creada`, `tarea.completada`, `tarea.anulada`
  (`.claude/integration/contratos/eventos.md`).
- **Consume:** `usuario.desactivado`, `usuario.empresa_asignada` y `usuario.empresa_quitada` (las
  cuadrillas del usuario vuelven a avisar a Argos; abajo). El espejo de zonas lee la instantánea que
  refresca el conector de Argos.

## Bodega de cuadrilla y jefe (B26, contrato con Argos 0.11.0 §3.9)

- **Jefe:** `POST /cuadrillas/{id}/asignar-jefe` (`cuadrillas.asignar_jefe`, solo admin y
  supervisor; permiso sensible) con la `version` de la cuadrilla; `jefeUsuarioId: null` la deja sin
  jefe. Debe ser miembro (ficha activa en la cuadrilla, usuario activo) con vínculo I1: si no, 422
  `jefe_no_miembro`. Nadie se asigna a sí mismo (403 `autoasignacion`). Si el jefe sale de la
  cuadrilla, se desactiva su ficha o su usuario, o pierde el vínculo I1, la cuadrilla queda sin
  jefe en la misma transacción.
- **`cuadrilla.creada` / `cuadrilla.actualizada`** llevan `empresa_id`, `version` (la de Argos:
  `version_argos`, entera y creciente), `nombre`, `activa`, `miembros[] { usuario_id, id_externo }`
  completos (id_externo null sin vínculo I1 o si el usuario no opera en esa empresa) y
  `jefe_usuario_id`. Un evento por empresa: la suya o, sin empresa, uno por cada empresa registrada.
  Salen también cuando cambia un miembro: su ficha entra o sale (`tecnico.cuadrilla_id`), se activa o
  desactiva, cambia su vínculo I1, o su usuario se desactiva o cambia de empresas. `version_argos`
  sube con cada evento; la `version` del panel solo con las ediciones (mover un técnico no da 409 a
  quien edita la cuadrilla). Mensajería los manda a Argos (`webhooks_salida`) solo con contrato
  ≥ 0.11.0 y nunca sin empresa.
- **Conciliar:** `GET /integraciones/argosisp/cuadrillas/{id}?empresa_id=`
  (`cuadrillas.leer_integracion`, rol `integracion_argos`) → `{ cuadrilla_id, empresa_id, version,
  activa, miembros[], jefe_usuario_id }`. Fuera de las empresas del token, de otra empresa o
  inexistente: el mismo 404.

## Vínculo con el usuario de Argos (I1, contrato 0.5.0 §3.3)

`agenda.tecnicos` suma `argos_id_externo`, `argos_correo`, `argos_nombre`, `argos_vinculado_en` y
`argos_vinculado_por` (único por usuario de Argos). `POST /tecnicos/{id}/vincular-argos
{ version, idExterno }` (`agenda.vincular_argos`, de administración) verifica el usuario en Argos
(`TecnicosArgos`, implementado por el conector: `GET /inventario/tecnicos`) con bodega técnico activa
en la empresa activa; `POST /tecnicos/{id}/desvincular-argos { version, motivo? }`
(`agenda.desvincular_argos`). Emiten `tecnico.argos_vinculado` / `tecnico.argos_desvinculado`. La
ficha expone `argos { idExterno, correo, nombre, vinculadoEn }`. No usa el vínculo de SSO.

**La bodega la decide el servidor.**
- `vincular-argos` fija `bodega_id` con la bodega técnico activa de ese usuario en la empresa
  activa (la que verificó en Argos; sin empresa activa, la primera activa). Queda en la misma
  transacción y en `auditoria.cambios`. Si el vínculo falla (409, 503), la ficha no cambia.
- En `POST /tecnicos` y `/tecnicos/{id}/editar`, `bodegaId` ausente deja la que tiene la ficha. Con
  la ficha vinculada, otra bodega es 422 `bodega_por_vinculo`.
- Sin vínculo, la bodega escrita a mano (respaldo) exige `agenda.vincular_argos` (si no, 403) y que
  Argos la tenga en la empresa activa (`TecnicosArgos.BodegaDeEmpresa`, verificada fuera de la
  transacción; si no, 422 `bodega_invalida` o el error del conector).
- Las rutas llaman a `CrearTecnicoVerificado` y `EditarTecnicoVerificado`. Si se llama al caso de
  uso sin esa verificación, también responde 422.

## Vínculo del técnico hacia Argos (contrato 0.14.0 §6.6, `vinculos_argos.go`)

- `tecnico.argos_vinculado` / `tecnico.argos_desvinculado`: uno por empresa del usuario, cada uno con una
  `version` nueva (`agenda.tecnicos.version_vinculo`) y el conector del que salió el vínculo
  (`argos_conector_id`, fijado al vincular). Salen al vincular y desvincular, al activar o desactivar la ficha
  (`motivo: desactivado`), al desactivar el usuario y al asignarle o quitarle una empresa (solo en ella).
- `CargarVinculos`: la carga inicial al informar 0.14.0 (la llama argos), con `carga_id`.
- `GET /api/v1/integraciones/argosisp/tecnicos/{usuario_id}?empresa_id=` (`cuadrillas.leer_integracion`):
  `{ tecnico_id, usuario_id, empresa_id, id_externo, version, activo }`, solo para el conector del vínculo;
  fuera del alcance, sin ficha, sin la empresa o de otro conector, el mismo `404`.

## Huecos ofrecibles para el asistente (`huecos.go`)

Lo usa mensajería para `agendar_visita` (`contratos/conversaciones.md` §17.10). Sin HTTP, sin eventos
(solo lectura):

- `HuecosOfrecibles(ctx, db, EntradaHuecos)`: ventanas `{ inicio, fin }` (un bloque de atención de un
  día) en las que algún técnico activo que atiende la zona tiene un tramo libre del tamaño del tipo de
  orden: turno menos ausencias, citas vivas (de cualquier empresa) y tareas pendientes, y sin la
  capacidad del día agotada (la suya o la de su cuadrilla). Nunca devuelve técnicos, cuadrillas ni
  cuántos hay libres. `SinCobertura`: nadie atiende esa zona (o la orden no tiene zona).
- `ElegirTecnicoEnVentana(ctx, db, EntradaHuecos, Hueco)`: el técnico menos cargado que todavía cabe
  y la hora de inicio de su cita; si nadie cabe, 422 `ventana_no_disponible`. No reserva: la reserva,
  con sus candados y reglas, sigue siendo de `ReservarCita` al programar.
