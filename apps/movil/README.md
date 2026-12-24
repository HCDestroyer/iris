# apps/movil · Iris Campo (Expo)

App nativa del técnico (Android e iOS) con Expo SDK 58. Hace lo mismo que la PWA `/campo` y con el
mismo motor sin conexión (`@iris/sync`): las acciones se guardan primero en el teléfono y salen en
orden a `POST /sync/lote`; las fotos y la firma suben por partes (tus 1.0) y el cierre espera a sus
adjuntos. Lo que agrega lo nativo: cámara del sistema, escáner de códigos y GPS en segundo plano.

## Qué hace

- **Sesión:** la misma del panel (`POST /sesion` → `POST /sesion/mfa` con el código TOTP → `GET /yo`).
  La cookie la guarda el sistema de red del teléfono; el token CSRF sale del cuerpo de la respuesta y
  vive en el llavero (`expo-secure-store`). Sin señal abre solo con una verificación de < 12 h
  (`EXPO_PUBLIC_IRIS_CAMPO_HORAS_SIN_SENAL`) y a los 7 días olvida la sesión guardada, como la PWA.
  Antes de cada envío el motor comprueba con `GET /yo` que la sesión sigue siendo del dueño de la cola.
  Cerrar sesión sin señal deja un «cierre pendiente» (con el CSRF de esa sesión en el llavero): la app
  no entra sola y reintenta `DELETE /sesion` antes de cualquier `GET /yo` o inicio de sesión. En
  producción la URL de la API tiene que ser HTTPS (falla al iniciar si no). `allowBackup` apagado en
  Android.
- **Empresa:** con varias, se elige; la cola de cada usuario y empresa va en su propio archivo SQLite
  (`iris-campo-<usuario>-<empresa>.db`, `AlmacenSqlite` de `@iris/sync/sqlite`).
- **Identidad (dic 2026, `docs/ui/movil.md`):** la del panel rediseñado. Colores, espacios, radios,
  letra y duraciones salen solo de `src/tema/tokens.ts`; la acción principal en índigo, lo elegido en
  índigo suave, avisos e insignias con fondos opacos del estado, campos con borde de 3:1, foco índigo
  y error debajo, hojas con telón que se funde, asa y arrastrar para cerrar, esqueletos al cargar y
  todas las animaciones apagadas con «Reducir movimiento» (`useMovimiento()`).
- **Diseño «combinada» (nov 2026), igual que la PWA:** encabezado dentro del desplazamiento
  (fecha, punto, «Hola, <nombre>», buscar, cuenta y chips Hoy · Mañana · Semana) que vuelve como
  barra compacta al subir; «Hoy» con la siguiente orden en grande (anillo «2/4», «Continuar
  trabajo», «Cómo llegar», «Llamar»), mosaicos con datos reales y «Después»; **isla de menú**
  Hoy · Por recibir · «+» · Agenda · Yo (54 px, 44 encogida al bajar) con la **píldora de
  estado** encima (lleva a «Por enviar», que también está en «Yo»); hoja del «+» con
  «Agendar tarea propia» (`pantallas/Tareas.tsx`, también sin señal) y «Tomar una orden libre»
  con su contador (`pantallas/OrdenesLibres.tsx`, solo con señal; oculta si la empresa no lo
  permite), y las tareas con borde punteado en Hoy y Agenda; agenda «Mañana» y «Semana» con la tira de 7 días (`src/campo/agenda.tsx`, lee
  `GET /campo/paquete?fecha=<hoy+6>` con señal); pasos con chips, tarjetas de 28 px, − / + en
  materiales y avisos que entran desde arriba con su acción. La lógica es la de `@iris/sync/campo`
  (`inicio.ts`); los colores, `campo` de `useTema()` (los `--iris-*` de `.campo-app`, `coloresCampo`).
  Las vistas son las de la PWA (`vista.ts`) con una pila propia (`src/campo/navegacion.ts`): un
  botón de la isla o un chip empieza desde él con «Hoy» debajo, lo demás se apila, y el «Atrás»
  de Android vuelve a la vista anterior (en «Hoy» sale de la app).
- **Hoy (mis órdenes):** orden de ruta publicada o por hora de cita, llegada estimada, ventana
  acordada, «Tu ruta cambió», «Reintentar» si no se pudo bajar el paquete (nunca totales inventados).
- **Entrada del técnico** (`src/pantallas/Entrar.tsx`, diseño «Login C», igual que la PWA): «Hola,
  técnico», usuario recordado (solo nombre y correo) con «¿No eres tú?», el ojo de la contraseña,
  errores en línea (intentos solo si la API los informa), «¿Olvidaste tu contraseña?», el código de 6
  casillas (`InputOTP` de HeroUI Native) solo con `mfaRequerido`, y el aviso «Sin conexión». **Huella**
  (`expo-local-authentication`), **opcional y apagada por defecto**: sin encenderla, la app abre
  como siempre con la sesión guardada, sin pedir nada. Se enciende en «Yo» («Desbloquear con
  huella») o aceptando el aviso que sale una sola vez tras entrar con la contraseña («¿Usar tu huella
  la próxima vez?»; si no la acepta, queda en «no» y no vuelve a salir). Encendida, con biometría y
  la sesión del usuario recordado guardada (token en el llavero), la app pide al abrir «Usar huella»
  o la contraseña (no depende del usuario recordado); la huella solo desbloquea esa sesión y luego
  se verifica como siempre (`GET /yo` o, sin señal, `usableSinSenal`; regla en `abrirApp`). Nunca
  guarda la contraseña. «¿No eres tú?» con una sesión guardada la cierra entera (`noSoyYo`:
  `DELETE /sesion` o cierre pendiente sin señal, CSRF del llavero, sesión guardada, huella apagada).
  Vuelve a pedirla al regresar al frente tras más de 5 min fuera (`src/campo/bloqueo.ts`).
- **Pantallas de bloqueo del arranque** (`src/pantallas/Bloqueo.tsx`, `PantallaBloqueo`, con la
  opción B del login: logo centrado, título, explicación, el contenido y «Usar otra cuenta»). Toda
  pantalla que no deja seguir, también en sus errores, tiene «Usar otra cuenta» (cierra la sesión
  como «¿No eres tú?» y borra lo mismo que el cierre normal: push local y fotos en caché). El «Atrás»
  de Android nunca cierra la sesión: sale de la app («Elegir empresa» desde «Cambiar empresa» vuelve
  a la app; el bloqueo con huella sale dejándola bloqueada): **«Crea tu contraseña»** (contraseña
  temporal: la cambia ahí con el formulario de «Yo» y `POST /yo/contrasena` —lo único que la sesión
  limitada puede hacer además de salir— y entra directo; también si un admin se la pone con la app
  abierta), **sin empresa**, **elegir empresa**, **no se pudo abrir la base del teléfono** y el
  **error de pantalla** (`RecuperarError`). «Sin conexión» va en el login, que ya es la salida.
- **Chat del equipo** (`src/pantallas/Chat.tsx`, lógica de `@iris/sync/chat`): «Nuevo mensaje»
  busca en `GET /chat/personas?q=` a cualquiera de la empresa con `chat.ver` (despacho, soporte,
  supervisores, técnicos) y abre la directa (`POST /chat/directas`); sin señal ofrece a quienes el
  teléfono ya conoce. En la conversación el hilo sigue al último mensaje sobre el teclado y el
  compositor (`src/campo/seguir-final.ts`) salvo que la persona lea arriba («Mensajes nuevos»).
- **La orden paso a paso:** resumen (cliente, avisos, pausa con motivo / reanudar, avance, notas,
  «No se pudo») → «Empezar trabajo» → **Llegada** (En camino y Llegué, con GPS si hay permiso) ·
  **Checklist** (formularios de todos los tipos; agregar y quitar) · **Materiales y equipos**
  (búsqueda por nombre o código en la bodega del paquete con lo que queda y la modalidad, el
  comodato a «Equipos», cantidad con − / + de 48 px y atajos; serie/MAC escaneadas, comodato) · **Fotos**, cada
  paso en su vista, guardado en el teléfono al tocar (texto y números, al salir del campo), con
  «N de 4 pasos listos» (5 con «Claves de los equipos») y la **isla de pasos** (`IslaPasos`, la misma píldora que la de menú):
  «Anterior» · un primario que avanza (`estadoIslaPasos` de `@iris/sync/campo`). **Sin cambios no
  hay «Guardar»**: el primario es «Siguiente» («Ir a firma» antes de la firma). Con algo escrito sin
  guardar es **«Guardar y seguir» con el contador**: guarda todo el paso y avanza; si algo no valida,
  se queda y lo dice arriba. Al guardar, «Guardado» con un check en la isla por 1,5 s
  (`MS_GUARDADO`; `RegistroBorradores` y `avisoGuardado`, `src/campo/borradores.tsx`). Sin
  «Guardar» aparte (a 360 px no cabe sin apretar los botones) ni por campo. Con la orden **en pausa** los pasos son de solo lectura, con «Orden en pausa» y
  «Reanudar» arriba (con `ordenes.reanudar`): ni el motor ni la API registran trabajo en pausa.
  Reglas de `@iris/sync/campo` (`estadoPasos`, `accionesDe`); los textos del avance en
  `src/campo/pasos.ts`.
- **«Claves de los equipos»** (contrato con Argos 0.16.0 §14; `src/pantallas/orden/Claves.tsx`,
  espejo del de la PWA): en una instalación o visita con Argos en 0.16.0 va antes de la firma
  (`pasosDe`: «Paso 5 de 6»). El técnico elige el equipo (antena, router u ONU), precarga la serie o
  la MAC de un equipo instalado, escribe el usuario (opcional) y la clave en un campo secreto (oculto
  con «Mostrar la clave», sin autocompletar, sin corrector ni sugerencias del teclado y fuera del
  autollenado) y «Guardar clave» encola `equipo.anotar_clave` y vacía el formulario. Validación espejo
  del backend (`esquemaClaveEquipo`). «Saltar este paso» con motivo (`orden.omitir_claves`) salvo que
  la empresa lo exija (`cierreExigeClaves`). Con el formulario abierto la pantalla no se deja
  capturar ni grabar (`expo-screen-capture`, FLAG_SECURE). Sin Argos 0.16.0 el paso no aparece y la
  firma dice «Anota las claves en Argos».
- **Llamar al cliente** (E4c fase 3, contratos/voz.md §3.12; maqueta aprobada, pantallas 23 a 36),
  igual que la app del navegador: mismas reglas y textos (`@iris/sync/campo`, `telefono.ts`). Lógica
  en `src/campo/telefono.tsx`, lo nativo en `src/campo/telefono-nativo.ts`, la API en
  `src/campo/telefono-api.ts` y lo que se dibuja en `src/pantallas/Telefono.tsx`
  (`src/componentes/llamada.tsx`). Con `centralita.llamar`, el botón del teléfono de la orden (y el
  de la siguiente orden de «Hoy») abre la hoja «Llamar a…» con el número (contacto en sitio, móvil,
  principal) y dos formas:
  - **«Llamar por la empresa»:** la extensión del técnico por el puente de Iris con el mismo motor
    del panel (`MotorTelefono` de `@iris/telefono` y JsSIP 3.13 de `@iris/telefono/jssip`). Abre con
    `POST /telefono/abrir { dispositivo: app }` y no se registra (las entrantes llegan por la guardia, abajo). Cada conexión
    pide un ticket de un uso que va como subprotocolo del WebSocket (nunca en la URL ni en un log) al
    mismo origen que la API; la cookie de la sesión la pone el sistema de red. La contraseña SIP nunca
    llega al teléfono (la pone el puente). El audio va por el relevo TURN que da `abrir` (URLs internas
    y públicas, siempre `relay`) y nada se graba. El número lo pone el servidor (`POST /telefono/llamar
    { ordenId, telefono }`). Solo con señal y con el teléfono disponible para la app (`GET /telefono`:
    `dispositivos` con `app`). La conexión se abre al llamar y se cierra al colgar.
  - **WebRTC nativo:** `react-native-webrtc` (`registerGlobals` pone `RTCPeerConnection`,
    `MediaStream` y `navigator.mediaDevices` donde JsSIP los busca; se carga al llamar). Sin el
    plugin `@config-plugins/react-native-webrtc`: agrega cámara, `SYSTEM_ALERT_WINDOW` y Bluetooth
    que la llamada no usa; los permisos van en `app.json` (`RECORD_AUDIO`, `MODIFY_AUDIO_SETTINGS`;
    `expo-image-picker` lleva el texto del micrófono, que con `false` lo bloqueaba).
  - **Audio:** `react-native-incall-manager` (modo llamada, auricular o «Altavoz», sensor de
    proximidad que apaga la pantalla junto a la oreja, pantalla encendida y foco de audio). Con la
    pantalla apagada o la app atrás, el módulo local `modules/llamada-activa` (Kotlin, autoenlazado
    por Expo) enciende un servicio en primer plano de tipo micrófono con la notificación «Llamada en
    curso» (sin él Android silencia el micrófono de una app en segundo plano). No graba nada. El
    mismo módulo le pasa a la app las reglas de R8 de WebRTC (`android/proguard-rules.pro`, como
    `consumerProguardFiles`): sin ellas el APK de release no compila. El servicio de compartir pantalla que declara
    react-native-webrtc se quita del manifiesto final (`plugins/sin-proyeccion-pantalla.js` en el de
    la app y `tools:node="remove"` en el del módulo).
  - El micrófono se pide al tocar «Llamar por la empresa», con la explicación antes del permiso del
    sistema. Negado para siempre: el aviso lleva «Abrir ajustes».
  - La llamada a pantalla completa: estado («Llamando…», «Sonando…», duración), «Silenciar»,
    «Altavoz», «Teclado» (DTMF por INFO, de a un dígito) y «Colgar»; el «Atrás» de Android no cuelga.
    El anillo que late se queda quieto con «Reducir movimiento».
  - Avisos de la orden en llano: no contestó, ocupado, límite del día, micrófono, señal débil y «No
    se pudo llamar». Todos ofrecen «Desde mi celular».
  - **«Llamar desde mi celular»:** encola `llamada.directa` (la hora real; se anota en la orden al
    volver la señal) y abre `tel:`. Funciona sin señal y es la salida sin extensión, sin teléfono de
    la empresa o si falla la conexión.
  - La tarjeta «Llamadas» de la orden (`GET /centralitas/llamadas?ordenId=` y las directas en la
    cola) y el teléfono del encabezado con su punto y su hoja.
  - Sin `centralita.llamar`, «Llamar» sigue siendo el `tel:` de siempre.
- **Recibir llamadas** (E4c fase 4, contratos/voz.md §3.12 y push.md tipo `llamada`; maqueta del 17 dic
  2026). La app **no** deja un WebSocket abierto: el servidor tiene la extensión registrada por el técnico
  (la «guardia») mientras no tiene el teléfono abierto en el panel o en `/campo`, y lo despierta con un
  push de alta prioridad cuando entra una llamada. Lógica en `src/campo/entrantes.ts` (push, estados,
  textos) y `src/campo/telefono.tsx`; el push en `src/push/llamada.ts` (lo atienden la tarea en segundo
  plano y la app al frente); lo nativo en `modules/llamada-activa` (Kotlin).
  - **«Recibir llamadas en este teléfono»** en «Yo» › «Llamadas», encendido de fábrica (por usuario, en el
    almacén de claves): con señal, las notificaciones permitidas y el teléfono de la empresa disponible, la
    app pide `POST /telefono/guardia { activa: true }` al abrir y al volver al frente (como mucho cada 10
    min; vale 24 h y queda atada a la sesión). Apagado o sin notificaciones: `{ activa: false }`. El estado
    sale de `GET /telefono` (`guardia`): «Disponible · suena aquí», «Suena en el navegador», «Conectando…»,
    «Tu extensión no está disponible» (con el motivo en llano), «Activa las notificaciones» o «No recibes
    llamadas». El mismo estado va en la hoja del teléfono del encabezado.
  - **La llamada del sistema:** el push `llamada` (`sonando`) arma la notificación de llamada de Android
    (`NotificationCompat.CallStyle`, canal `iris-llamada-entrante` con el tono de llamada repetido, «Rechazar»,
    «Contestar», «Silenciar», `fullScreenIntent` sobre la pantalla bloqueada y `setTimeoutAfter`). «Rechazar»
    y «Silenciar» los hace el nativo sin abrir la app (`TimbreReceptor`: `POST …/timbres/{id}/rechazar
    { clave }`, sin sesión). «Contestar» y tocarla abren la app sobre el bloqueo (`LlamadaEntrantePackage`
    engancha la actividad sin tocar `MainActivity`: `setShowWhenLocked` y `setTurnScreenOn` mientras suena o se
    habla). El push `terminado` la quita. Un push de otra persona, vencido o mal formado no suena.
  - **«Llamada de la empresa»** (`PantallaEntrante`, con la app abierta): quién llama, «A tu extensión N»,
    «Silenciar timbre», «Rechazar» (rojo) y «Contestar» (verde). Contestar: micrófono (con su permiso), `POST
    /telefono/abrir { dispositivo: app, timbreId }`, el WebSocket hereda la llamada de la guardia y la app
    contesta la entrante en cuanto llega; luego la pantalla de llamada de siempre con «Llamada recibida». Si
    no llega en 10 s (colgaron): «No se pudo contestar…». Colgaron antes: «Llamada perdida de …».
  - **Permisos mínimos:** `USE_FULL_SCREEN_INTENT` (en Android 14+ el técnico lo permite en Ajustes: «Yo» lo
    pide con «Permitir») y los que ya había (notificaciones, micrófono). Sin `READ_PHONE_STATE`, sin
    `MANAGE_OWN_CALLS` ni servicio en primer plano esperando: la batería solo se usa al sonar.
- **Cola cifrada** (`src/campo/cifrador.ts` y `cifrador-nativo.ts`): las operaciones de
  `TIPOS_CIFRADOS` (la clave de un equipo, datos del titular, la clave Wi-Fi…) se guardan en SQLite
  cifradas con AES-GCM de `expo-crypto` (256 bits, IV al azar, el id de la operación como datos
  asociados). La llave es una por base (`iris-campo-llave-<usuario>-<empresa>`), se genera en el
  teléfono la primera vez y vive solo en el llavero del sistema (`expo-secure-store`: en Android,
  cifrada por una llave del Android Keystore que no sale del teléfono; «solo este dispositivo», sin
  copia de seguridad); nunca va al archivo SQLite, al almacén de claves, a un log ni a la API. Se
  descifra al cargar la cola en la memoria del motor (de ahí sale el lote), la operación se borra al
  quedar aplicada o duplicada. Al cerrar sesión se detienen el motor y la cola de posiciones (y se
  espera el lote en vuelo) antes de borrar lo sensible y su llave (`olvidarSensibles`; sin conservar,
  la base y la llave); desde ahí el almacén no vuelve a guardar nada sensible aunque un lote fallido
  lo devuelva, y el cifrador queda «olvidado» (no crea otra llave hasta volver a entrar). Lo mismo con
  la sesión perdida por un 401 o por la de otra persona (`sesion_ajena`, `dispositivo_ajeno`; un 403
  de permiso no cuenta, `src/campo/sensibles.ts`). Al cerrar sesión, al perderla y en «¿No eres
  tú?» también se olvida lo sensible de **todas** las bases del teléfono (`olvidarSensiblesDeTodas`:
  `<documentos>/SQLite/iris-campo-*.db`, cada una con su llave). El llavero se reintenta ante un error
  pasajero y la llave solo se reemplaza si el sistema la invalidó. Lo de más de 7 días o ilegible se
  borra al abrir con el aviso «se borraron por seguridad».
- **«Firma del cliente y cierre», paso final y único** (`src/campo/cierre.ts`): solo se abre con lo
  obligatorio listo (si no, dice qué falta y lleva ahí), muestra el resumen del trabajo, el
  cliente firma y «Firmar y cerrar orden» encola la firma y el cierre juntos
  (`encolarFirmaYCierre`), con guarda contra el doble toque (`useAccionUnica`). La firma no
  aparece en otro lugar.
- **Barra de estado discreta:** con señal y todo enviado es un punto junto a «Iris Campo» («En
  línea, todo enviado»); crece con texto y acción solo si hay algo por enviar, un rechazo, la
  sesión venció o la empresa ya no vale (`resumenEnvio`, igual que la PWA).
- **«Por recibir»:** traslados de Argos hacia la bodega del técnico; al abrir uno marca lo que
  faltó (cantidad o series) y firma; la recepción va a la cola con `motor.recibirTraslado`
  (`src/campo/recepcion.ts`, con la misma guarda). Si la firma da 404 (el traslado aún no llega a
  Iris) se reintenta sola; `traslado_no_encontrado` solo se descarta.
- **«Yo»** (diseño aprobado por el PM, nov 2026; `src/pantallas/Yo.tsx` y `Cuenta.tsx`): el
  nombre y «Rol · Empresa» de `GET /yo` (la cuadrilla no tiene nombre en `/yo`: no se muestra).
  **Apariencia** Teléfono · Claro · Oscuro (`Segmentado`), guardada en el almacén de claves del
  teléfono (`iris-campo-apariencia`): `ProveedorTema` elige `crearTema(oscuro)` y
  `Uniwind.setTheme("light" | "dark" | "system")` al instante; «Teléfono» sigue al sistema.
  **Seguridad:** «Cambiar contraseña» y «Verificación en dos pasos» en pantallas propias de la pila
  (`{ tipo: "yo", seccion }`, «Atrás» vuelve y salir con algo escrito pregunta, también con el
  «Atrás» de Android) y «Desbloquear con huella». Contraseña: validación espejo de la API
  (`esquemaContrasenaPropia` de `@iris/sync/campo`) con las ayudas en verde, `POST
  /yo/contrasena` con `Idempotency-Key`, 422 por campo, 429 `demasiados_intentos` (la API cerró
  la sesión: «Ir a iniciar sesión» conserva lo pendiente) y sin señal no se intenta (nada de esto
  va a la cola). Dos pasos apagada: `POST /yo/mfa` una vez por intento con una clave nueva (no es
  repetible), «Abrir app» (`otpauth://` de la API), «Copiar clave» (la hoja del sistema: la app no
  trae módulo de portapapeles; la clave también se puede seleccionar) y el código de 6 dígitos →
  `POST /yo/mfa/activar`; activa, solo informa (desactivar no existe: la reinicia un admin).
  **Este teléfono:** «Mi bodega» (existencias, equipos con serie y movimientos, solo lectura, con
  «Reintentar»), «Por enviar», actualizar el día, cambiar de empresa y «Cerrar sesión» de contorno
  rojo (enviar y salir, o salir conservando lo pendiente). Las lecturas de inventario (`src/campo/inventario.tsx`) se hacen con
  señal y quedan en memoria mientras la sesión está abierta.
- **Por enviar:** la cola, lo que espera archivos, archivos por subir y los rechazos con su motivo
  (Descartar / Rehacer / Descartar todo de esta orden), con «Reintentar».
- **Cámara:** `expo-image-picker` (cámara del sistema, con EXIF) → `expo-image-manipulator` a lado
  ≤ 1600 px y ~300 KB en JPEG; la hora y el GPS del EXIF (o la posición actual) van en el alta.
- **Escáner por campo:** cada campo (serie y MAC) lleva su botón y el visor abre con su objetivo
  («Escaneando: Número de serie»). `expo-camera` (`CameraView` con lector nativo: QR, Code
  128/39/93, EAN, UPC, Data Matrix…) a pantalla completa, oscurecida salvo el recuadro con esquinas
  teal: solo cuentan los códigos cuyo `bounds`/`cornerPoints` cae dentro. Junta los distintos
  durante ~800 ms (`SesionEscaneo` de `@iris/sync/campo`, con `Vibration` de React Native al primero)
  y muestra la hoja con lo detectado (tipo, valor, «Parece serie», «Parece MAC», «QR con serie y
  MAC», «Parece código de producto (EAN/UPC)», «No es una MAC»…); un solo candidato que encaja se
  confirma. Linterna (`enableTorch`), «Seguir escaneando» y «Escribir a mano». Al elegir, aviso
  («Serie: ABC123») e insignia «Escaneado»; si ya está en otro equipo de la orden, se avisa antes.
  Lógica en `src/campo/escaner.ts` (`useEscaneo`, `codigoDeExpo`).
- **Mi ruta de hoy en el mapa** (`src/pantallas/MiRuta.tsx`): el mosaico «Ruta de hoy» de Hoy abre el mapa
  a pantalla completa con las paradas numeradas (hecha, siguiente, pendiente), la salida, el recorrido
  hecho y el que falta, dónde está el técnico y «Centrar» (otro toque vuelve a toda la ruta). Abajo, la
  siguiente parada (o la que se toque) con minutos, km, llegada estimada, «Cómo llegar» y «Ver orden»; la
  hoja con todas se abre deslizando o con el botón, y «Atrás» la cierra antes de salir. Las cuentas son
  `rutaMapa()` de `@iris/sync/campo`, sobre lo guardado: funciona sin señal y dice desde cuándo es. Avisa
  si no hay ruta publicada (van por hora de cita), si cambió, si es en línea recta o si viene sin recorrido
  (`trazoRetirado`: una parada pasó a otro técnico); una orden sin
  ubicación sale solo en la lista.
  - **Librería:** `@maplibre/maplibre-react-native` (con su plugin de Expo), solo en
    `src/componentes/mapa.tsx` y `src/campo/mapa-cache.ts`, cargada al usarla. Si lo nativo no abre,
    queda la lista. Su manifiesto pide red y ubicación, que la app ya pedía; no usamos su módulo de
    ubicación.
  - **Calles:** imágenes de OpenStreetMap con su atribución siempre a la vista y el User-Agent
    `IrisCampo/<versión> (gt.horus.iris.campo)`, como pide su política. El teléfono guarda solo las calles
    ya vistas (tope de 50 MB); **nunca se precargan zonas**, su política lo prohíbe. Las que falten sin
    señal dejan el fondo liso, con las paradas y el recorrido encima. Dicen por dónde anduvo el técnico: se
    borran cada vez que la app pide entrar sin una sesión que valga (cerrada, vencida con la app abierta o
    al abrirla, de más de 7 días, «¿No eres tú?») y, por si algo quedó, al entrar otra persona
    (`iris-campo-mapa-de` guarda de quién son; si el borrado falla, se reintenta).
  - **Ubicación propia:** `servicios.posicion` (nunca pregunta el permiso) al abrir, cada 20 s y al
    centrar, solo con la app al frente; al ir a otra app el punto se borra. Con la ubicación del teléfono
    apagada no saca el cuadro de Android para encenderla. Se dibuja y se olvida: no va a la cola ni al
    servidor.
- **GPS en segundo plano:** `expo-location` + `expo-task-manager`, encendido **solo** mientras hay una
  orden en curso (`en_camino` o `en_sitio`; una pausada no cuenta) y con explicación antes de que el
  sistema pida el permiso. Un punto por minuto a la `ColaPosiciones` de `@iris/sync` (misma base) y de
  ahí a `POST /campo/posiciones`. Con la app cerrada, la tarea guarda los puntos en la base del usuario
  y salen al abrir. Topes: la marca de rastreo lleva `{ usuarioId, empresaId, base, hasta }` con
  `hasta` = medianoche de Guatemala o +12 h (lo primero) desde la última respuesta del servidor
  (paquete o cambios) en esta sesión de la app; nada local lo crea ni lo extiende, y al tope la marca
  queda `vencida`; la tarea descarta y apaga si pasó `hasta`, si la sesión guardada ya no vale sin
  señal o es de otro usuario. Toda salida (cerrar sesión, sesión vencida o ajena, cambiar de empresa)
  apaga el GPS y borra la marca. «Dejar de compartir ubicación» lo apaga (guardado por usuario y
  empresa) hasta el próximo «En camino», «Llegué» o «Reanudar» del técnico. Un error de pantalla
  apaga el GPS en el acto (`RecuperarError`).
- **Capas:** la lógica de las pantallas vive en `src/campo/` (hooks y módulos sin dibujo:
  navegación, pasos, cierre, recepción, inventario, guarda contra el doble toque) y en
  `@iris/sync/campo`; `src/pantallas/` solo dibuja. Así, pasar a HeroUI Native es cambiar la capa
  visual.
- **Identidad Horus con HeroUI Native (fase 5):** HeroUI Native 1 sobre Uniwind (Tailwind 4 para
  React Native). `src/global.css` trae el tema: cada variable de HeroUI apunta a un `--hx-*` de
  `docs/marca/horus-tokens.css` (el mismo mapeo que `packages/ui/src/estilos/tema-heroui.css` en la
  web), con un solo color de marca (teal) y claro y oscuro según el teléfono (`@variant light` /
  `@variant dark`). `src/tema/tokens.ts` lleva los mismos colores en JS para lo que no se pinta con
  clases (íconos de Lucide, lienzo de firma). `prueba/tema.test.ts` comprueba que los tres coinciden.
  `GestureHandlerRootView` va en la raíz (`App.tsx`) y `ProveedorTema` monta `HeroUINativeProvider`.
- **Componentes** (`src/componentes`, el equivalente de `@iris/ui`; las pantallas no importan de
  `heroui-native` ni usan `Pressable`/`TextInput`/`ActivityIndicator` crudos, ESLint lo exige). Los
  nombres y las props no cambiaron con HeroUI:

  | Componente | Por dentro |
  | --- | --- |
  | `Boton` | HeroUI `Button` (`primary`, `outline`, `ghost`, `danger`), esquina de 6 px, 48 px de alto, `Spinner` al cargar |
  | `Campo` | HeroUI `TextField` + `Label` + `Input` + `Description` + `FieldError` (48 px) |
  | `Tarjeta` | HeroUI `Card` (radio 28 px, borde de 1 px, panel del tema) |
  | `BotonRedondo` | HeroUI `PressableFeedback` redondo (isla, buscar, cuenta, − / +): 44 px como mínimo |
  | `Insignia` | HeroUI `Chip` suave con icono; «info» con el azul de Horus |
  | `Aviso` | HeroUI `Alert` con fondo tintado; `alert` solo en errores |
  | `Opciones` | HeroUI `RadioGroup` + `Radio` (48 px por opción) |
  | `Tocable` | HeroUI `PressableFeedback` (44 px como mínimo; 56 px en la barra inferior) |
  | `Cargando` | HeroUI `Spinner` teal con nombre accesible |
  | `Dialogo` | `Modal` de React Native con la capa flotante de Horus (ver abajo) |

  - **`Dialogo` no es el `Dialog` de HeroUI:** ese no atiende el «Atrás» de Android, que entonces
    cambiaría de vista debajo de la hoja abierta. El `Modal` lo cierra (`onRequestClose`). Toda hoja
    lleva su «X» («Cerrar»); con `cambios`, la «X» y «Atrás» preguntan «¿Descartar los cambios?».
    Con el teclado abierto la hoja sube por encima (`useAltoTeclado`: con edge-to-edge la ventana
    ya no se encoge sola) y `fijo` deja arriba lo que no se desplaza (el campo de «Buscar orden»,
    que filtra en vivo con `ESPERA_BUSQUEDA_MS`).
  - **Avisos emergentes:** el `Toast` de HeroUI Native (`AvisoEmergente`; `toast` en
    `src/tema/tema.tsx`), arriba, con su animación de entrada y salida, uno a la vez. Va debajo del
    margen seguro (`insetsAvisos`: margen + 8 px; un `insets` propio reemplaza el de HeroUI, no se
    suma), así que no queda bajo la barra de estado ni detrás de la franja sólida. En las
    pruebas, `avisoArriba()`: HeroUI dibuja además una copia invisible para medir su alto.
  - **Encabezado:** una franja sólida (el lienzo) bajo la barra de estado y la barra compacta, sólida,
    que entra y se va deslizándose (solo `translateY`, nunca la opacidad).
  - **El lienzo de firma sigue con `PanResponder`** y no va dentro de ningún detector de Gesture
    Handler 3; una vez que el dedo empieza a firmar, el desplazamiento de la vista no se lleva el
    trazo (`onPanResponderTerminationRequest: false`).
  - **Las medidas táctiles van en `style`** (y las pruebas las miden); los colores y la forma, en
    clases de Uniwind.
  - **Fondos tintados con `bg-suave-*`**, no `bg-success/10` ni `bg-*-soft`: con un color que cambia
    con el tema, Uniwind resuelve esa mezcla al compilar y la deja en `unset`.
  - **Barra de estado:** con señal y todo enviado es un punto de 8 px con su halo, sin texto (el
    estado completo va en su nombre accesible). **Barra inferior y encabezado** son vidrio
    (`bg-glass`); la pestaña actual va en teal, con raya, icono más grueso y texto en negrita.
  - **«Firma del cliente y cierre»:** dice «Todo lo obligatorio está listo», muestra el resumen,
    pide la firma y, si falta el trazo, lo dice con un aviso (icono + texto + color).

- **Datos del cliente en vivo** (`contratos/sync.md` §1): con la app al frente, `TiempoRealCampo` de
  `@iris/sync` abre `GET /campo/eventos` con `expo/fetch` (la cookie de la sesión y las cabeceras de la
  app, la empresa fija del motor). Cada `cambios` (nunca trae datos) despierta al motor
  (`avisoDelServidor`), que pide `/campo/cambios` al momento: así llega lo que cambió en Argos
  (nombre, teléfonos, dirección, plan, estado, titular) o lo que hizo despacho, sin esperar el
  minuto del sondeo. En segundo plano el flujo se cierra (`escucharPlano`); al volver se reabre y el
  motor ya sincroniza solo. Si cambió algo de lo que muestra la orden, la pantalla dice «Datos del
  cliente actualizados» con «Entendido». La cola local se sigue aplicando encima. No hay push
  silencioso: con la app atrás o cerrada, los datos llegan al abrirla (paquete y cambios).

## Eventos

No emite ni consume eventos del catálogo: habla con la API por HTTP (`/sesion`, `/yo`,
`/campo/paquete`, `/campo/cambios`, `/campo/eventos`, `/sync/lote`, `/adjuntos`, `/campo/posiciones`).

## Correr

```bash
cp ../../.env.example .env           # EXPO_PUBLIC_IRIS_API_URL apunta a la API
pnpm --filter @iris/movil start      # Expo (Expo Go no trae la tarea de GPS: usar un dev build)
pnpm --filter @iris/movil exportar   # bundle de Android en dist/ (comprobación sin dispositivo)
```

Metro compila el tema con Uniwind (`metro.config.js`) y escribe `src/uniwind-types.d.ts` (tipos de
`className`; se regenera al arrancar Metro y se commitea para el `typecheck` del CI). No hace falta
`babel.config.js`: `babel-preset-expo` agrega solo el plugin de `react-native-worklets`.

## Pruebas

`pnpm --filter @iris/movil test` (Jest + jest-expo + React Native Testing Library), sin red ni
dispositivo. Reanimated y Worklets van en su versión de JS (`prueba/resolver.js`, el resolutor de
Reanimated corregido para las rutas de pnpm) con el simulacro oficial de Worklets, y Gesture
Handler con su `jestSetup`; en Jest Uniwind no compila clases, así que las pruebas miden lo que va
en `style`. Cubre: componentes sobre HeroUI (zonas de 44 px o más, deshabilitado y ocupado, radios,
errores con texto, «Atrás» cierra la hoja, el lienzo no suelta el trazo) y el tema (cada `--hx-*`
igual a `docs/marca/horus-tokens.css`, en claro y oscuro); inicio de sesión con MFA y CSRF, 429, sin señal; `verificarDueno`; cerrar una orden
paso a paso sin señal y enviarla al volver (motor real sobre memoria, API simulada); barra
inferior con contadores, pasos con «Anterior» / «Siguiente» y «Atrás» de Android, la firma solo
en el paso final, firma obligatoria y doble toque al cerrar, barra de estado discreta; «Por
recibir» (lo que faltó, firma del técnico, doble toque, firma en 404 que espera y se reintenta,
`traslado_no_encontrado` solo se descarta, sin señal con «Reintentar») y «Mi bodega» con error y
«Reintentar», en claro y oscuro (el lienzo de firma se reemplaza en Jest); cola con rechazo
(Rehacer, Descartar todo de la orden); pausa con motivo y reanudación; regla del GPS (en curso,
pausada, explicación, permisos, topes, «Dejar de compartir», tarea en segundo plano con marca
vencida, sesión no vigente o de otro usuario); salidas de la sesión (vencida, ajena, cambiar de
empresa, orden cancelada al sincronizar) apagan el GPS; cierre de sesión pendiente; EXIF de Android e
iOS; compresión y temporales de la cámara; HTTPS obligatorio; base64; escáner por campo
(`prueba/escaner.test.tsx`: abre con su objetivo, no acepta con un cuadro, solo cuenta lo del
recuadro, lista varios códigos y llena el campo correcto, «Seguir escaneando», QR con serie y MAC,
aviso de repetido, linterna y sin permiso, con `onBarcodeScanned` simulado); «Yo»
(`prueba/yo.test.tsx`, claro y oscuro: «Rol · Empresa», los tres modos de apariencia y la
guardada al abrir, cambiar contraseña con sus ayudas, 422, 429 y sin señal, salir con cambios con
el botón y con «Atrás» de Android, y los dos pasos completos con la API simulada).
El adaptador SQLite se prueba en `packages/sync` con `node:sqlite` (también cifrado:
`almacen-sqlite-cifrado.test.ts`). En la app, `prueba/cifrador.test.ts` (la llave en el llavero, una
vez y por base; reemplazo si el llavero no la abre; la fila de SQLite sin la clave ni el usuario en
claro, descifrada al reabrir y borrada al confirmarse), `prueba/claves-equipos.test.tsx` (el paso en
claro y oscuro: campo secreto, validaciones, saltar con motivo, exigidas y sin Argos 0.16.0) y
`prueba/sesion-campo.test.tsx` (olvidar lo sensible al perder la sesión con 401, no con 403, y al
cerrar con el motor ya detenido), el lote que falla durante el cierre sin dejar nada sensible ni
llave (`prueba/cifrador.test.ts`) y `prueba/sensibles-todas.test.ts` (todas las bases del teléfono).
`prueba/telefono.test.tsx` («Llamar por la empresa» con el motor real de `@iris/telefono`, un agente
SIP falso y lo nativo falso: la hoja, el permiso con su explicación, la llamada con sus estados,
silenciar, altavoz, teclado DTMF y colgar, solo marca con Contact `.invalid` y TURN relay, el número
que nunca viaja, los avisos (no contestó, ocupado, límite, micrófono con «Abrir ajustes», «No se
pudo llamar»), colgar mientras conecta, la caída a «Llamar desde mi celular» sin extensión, sin señal
o sin permiso, el indicador y la tarjeta «Llamadas»; el ticket nunca sale en un log; claro y oscuro)
y `prueba/telefono-api.test.ts` (`dispositivo: app`, `Idempotency-Key`, errores con la forma del motor).
`prueba/entrantes.test.tsx` (claro y oscuro): el push con la app al frente muestra «Llamada de la empresa»,
contestar con el timbre (sin REGISTER, TURN relay, la entrante del WebSocket se contesta sola), rechazar con la
clave, silenciar, colgaron antes («Llamada perdida»), «Contestar» desde la notificación con la app cerrada,
«Rechazar» desde la notificación, sin entrante en el WebSocket, la guardia en «Yo» (encender, renovar como
mucho cada 10 min, apagar, «Suena en el navegador», sin notificaciones) y el permiso de pantalla completa; y la
lógica del push y del estado. Lo falso del teléfono está en `prueba/telefono-falso.ts`.
`prueba/mi-ruta.test.tsx` (claro y oscuro, con el doble del mapa de `prueba/mapa-falso.tsx`): paradas,
recorrido, tarjeta, hoja, «Atrás», ubicación, sin señal, sin ruta, sin ubicación, sin mapa, 100
paradas y el borrado de lo guardado; `prueba/mapa-sesion.test.tsx`, ese borrado con la app entera; y
`prueba/gps-mapa.test.ts`, la lectura sin diálogo.

## APK

El APK de Android se compila en GitHub Actions (`.github/workflows/movil-apk.yml`, sin EAS):
a mano con la URL de la API o solo en cada versión. La versión y el `versionCode` los pone el CI por
`app.config.js` (`IRIS_MOVIL_VERSION`, `IRIS_MOVIL_VERSION_CODE`; la misma va al bundle como
`EXPO_PUBLIC_IRIS_MOVIL_VERSION` para `X-Iris-App`). En una versión, la de la etiqueta; a mano,
`X.Y.Z-dev+<sha>` con X.Y.Z de `.release-please-manifest.json` (no del último tag, que se crea
después del merge de release-please). `android/` se genera con
`expo prebuild` y no se commitea. Llave, instalación y cómo reconocer un APK de prueba:
`docs/runbooks/movil-apk.md`.

**Logo de la app.** Ícono, ícono adaptable (con el monocromo de los íconos temáticos de Android 13),
pantalla de inicio e ícono de notificación salen de `docs/marca/logo-mark.svg` en `assets/`, con
`node apps/movil/scripts/generar-iconos.js` (usa el `sharp` que ya trae Next; los PNG se commitean y
solo se regeneran si cambia el logo). `app.json` los usa en `icon`, `android.adaptiveIcon` y el
plugin de `expo-notifications`. La pantalla de inicio la pone `plugins/splash-android.js` (el SDK 58
quitó la clave `splash` y el proyecto no usa `expo-splash-screen`): el logo centrado sobre el lienzo
de la app, `#F4F6FB` en claro y `#0B0F1A` en oscuro. `prueba/iconos.test.ts` revisa tamaños y
referencias.

## Lo que necesita un dispositivo

La lógica está probada; lo nativo (permisos reales, la tarea de GPS con la app en segundo plano o
cerrada, la cámara, el lector de códigos con varios códigos en la etiqueta (`bounds` reales del
recuadro, linterna, vibración), el trazo y el PNG de la firma con `toDataURL`, la llamada por la
empresa (audio real por WebRTC y el relevo, auricular y altavoz, proximidad, la notificación «Llamada
en curso» con la pantalla apagada, el permiso del micrófono del sistema), la llamada entrante (el push que
despierta la app cerrada, la notificación de llamada con su tono, la pantalla completa sobre el bloqueo y el
permiso de Android 14, «Rechazar» y «Silenciar» sin abrir la app, contestar con la Issabel real), el mapa (calles,
gestos, tocar una parada, lo guardado sin señal y su borrado), y cómo se
ven los componentes de HeroUI con el tema compilado por Uniwind, en claro y oscuro) se valida en un
teléfono con un dev build (`npx expo run:android`), que no se hace en CI.
