# Changelog

## [0.59.1](https://github.com/HCDestroyer/iris/compare/v0.59.0...v0.59.1) (2026-12-27)


### Correcciones

* **mensajeria:** la llamada desde un ticket externo queda ligada a ese ticket ([#466](https://github.com/HCDestroyer/iris/issues/466)) ([80932b0](https://github.com/HCDestroyer/iris/commit/80932b012090388020282e0e9effa3f4beb3d8ba))
* **soporte:** la respuesta por correo a un ticket externo cerrado sigue con ese cliente ([#465](https://github.com/HCDestroyer/iris/issues/465)) ([77f6a60](https://github.com/HCDestroyer/iris/commit/77f6a60cb7dc420794f3bde160c8e749ef4c60cc))

## [0.59.0](https://github.com/HCDestroyer/iris/compare/v0.58.0...v0.59.0) (2026-12-26)


### Funcionalidades

* **web:** el directorio de clientes en su propia pantalla del panel ([#463](https://github.com/HCDestroyer/iris/issues/463)) ([4bae94d](https://github.com/HCDestroyer/iris/commit/4bae94dfc2a10c90d79872e0fde6878cf8d68f97))

## [0.58.0](https://github.com/HCDestroyer/iris/compare/v0.57.0...v0.58.0) (2026-12-26)


### Funcionalidades

* **integracion:** contrato 0.20.1, cliente que ya no está en esa empresa de su servidor ([#462](https://github.com/HCDestroyer/iris/issues/462)) ([22c01da](https://github.com/HCDestroyer/iris/commit/22c01da320b25eed57dc3c3a54d7871d2eb6561d))
* **integracion:** firma v2 de los webhooks (contrato 0.19.0) ([#453](https://github.com/HCDestroyer/iris/issues/453)) ([423d8a6](https://github.com/HCDestroyer/iris/commit/423d8a62c6034697dda4dc5e69806d5d6040abcb))
* **integracion:** Iris informa el contrato 0.20.0 y enciende el directorio de clientes ([#459](https://github.com/HCDestroyer/iris/issues/459)) ([318d151](https://github.com/HCDestroyer/iris/commit/318d151610d7182163be59df43a35680a8fd9fa8))
* **soporte:** pantallas para buscar clientes de otros Argos y abrirles tickets (F2) ([#457](https://github.com/HCDestroyer/iris/issues/457)) ([eac2c54](https://github.com/HCDestroyer/iris/commit/eac2c544b8b62dff36ca7bc2e62f8f57009f49d3))
* **soporte:** tickets de clientes de otros Argos, servidor (F2, contrato 0.20.0 §16) ([#454](https://github.com/HCDestroyer/iris/issues/454)) ([c16cdf7](https://github.com/HCDestroyer/iris/commit/c16cdf7fd47bf14a8875ff5853b0a23f4622cfe7))
* **ui:** acción principal fija en las fichas del teléfono ([#444](https://github.com/HCDestroyer/iris/issues/444)) ([2d74a4d](https://github.com/HCDestroyer/iris/commit/2d74a4d8e897bee8d3ed4b8dcae4920e92b0e3f4))


### Correcciones

* **mensajeria:** solo administradores prestan números a otra empresa ([#450](https://github.com/HCDestroyer/iris/issues/450)) ([1024b12](https://github.com/HCDestroyer/iris/commit/1024b129e0698af26226a6898f7b233686166b0a))
* **seguridad:** cabeceras y CSP del panel, Next al día, PWA sin datos tras revocar y CI fijado ([#445](https://github.com/HCDestroyer/iris/issues/445)) ([798aaca](https://github.com/HCDestroyer/iris/commit/798aacaa77e277b78716e35019f3be7aa157b2f7))
* **seguridad:** hallazgos bajos de la auditoría ([#458](https://github.com/HCDestroyer/iris/issues/458)) ([cc04b4e](https://github.com/HCDestroyer/iris/commit/cc04b4e1b6d389f2bda76ddea0d014ef9d9baf09))
* **seguridad:** MFA sin fuerza bruta, bloqueo por IP y autologin con confirmación ([#451](https://github.com/HCDestroyer/iris/issues/451)) ([e783ae6](https://github.com/HCDestroyer/iris/commit/e783ae64ca87183dd9f110bdb46c4d5bf9aad2f6))
* **seguridad:** sin datos de clientes de otra empresa en órdenes libres, push y guardias ([#447](https://github.com/HCDestroyer/iris/issues/447)) ([8979619](https://github.com/HCDestroyer/iris/commit/8979619ac3db8ab2231d1b8fc63aad4c87702cae))
* **seguridad:** topes por IP, red del proveedor de IA y subidas por dueño ([#446](https://github.com/HCDestroyer/iris/issues/446)) ([ace2553](https://github.com/HCDestroyer/iris/commit/ace2553c5c094edc5b177bce8faf753bb7cd4a69))
* **soporte:** `correos.registrar` no copia la dirección del remitente en la auditoría ([#455](https://github.com/HCDestroyer/iris/issues/455)) ([64077c2](https://github.com/HCDestroyer/iris/commit/64077c2c22ee4731c2856af27187859286c56dc4))
* **web:** al arrancar el chat del equipo ya no se pierde lo escrito en la pantalla ([#461](https://github.com/HCDestroyer/iris/issues/461)) ([48ad6c1](https://github.com/HCDestroyer/iris/commit/48ad6c13e86f5648d3b1bc4da71f9192325e5c44))
* **worker:** conexiones suficientes a la base para el relay y todas las colas ([#460](https://github.com/HCDestroyer/iris/issues/460)) ([96a4454](https://github.com/HCDestroyer/iris/commit/96a44546088ccccf0f3417e181c290a0ec46e954))

## [0.57.0](https://github.com/HCDestroyer/iris/compare/v0.56.0...v0.57.0) (2026-12-25)


### Funcionalidades

* **campo:** «Cómo llegar» abre primero el mapa de Iris ([#440](https://github.com/HCDestroyer/iris/issues/440)) ([c03a01c](https://github.com/HCDestroyer/iris/commit/c03a01cc4464bad76d2971385690bee0ec0cba97))
* **campo:** B36 orden de cambio de tipo de servicio ([#442](https://github.com/HCDestroyer/iris/issues/442)) ([4cee6e1](https://github.com/HCDestroyer/iris/commit/4cee6e1bc4f3294559bc751efb9995a59196f8ed))
* **web:** un solo «Programar visita» ([#441](https://github.com/HCDestroyer/iris/issues/441)) ([9c47ee5](https://github.com/HCDestroyer/iris/commit/9c47ee5e5774c89a18b4e82dbc3ddeb32825f2b4))


### Correcciones

* **campo:** programar visita coherente (horas, cuadrilla, tareas) ([#438](https://github.com/HCDestroyer/iris/issues/438)) ([91ba8a2](https://github.com/HCDestroyer/iris/commit/91ba8a29f01242c0368a8157064faa7b4645ca6d))
* **campo:** seguimiento de B36 (idempotencia y prueba frágil) ([#443](https://github.com/HCDestroyer/iris/issues/443)) ([188aa82](https://github.com/HCDestroyer/iris/commit/188aa8293d4ead5432c62bd9d973da4d40c3ed4c))

## [0.56.0](https://github.com/HCDestroyer/iris/compare/v0.55.0...v0.56.0) (2026-12-24)


### Funcionalidades

* **agenda:** autoruta con ahorro, prioridad, punto de partida y recálculo ([#427](https://github.com/HCDestroyer/iris/issues/427)) ([2d304f9](https://github.com/HCDestroyer/iris/commit/2d304f94f9955504096e0de73fb6ca08c7be6887))
* **campo:** avisos en vivo para el mapa del despacho (SSE) ([#428](https://github.com/HCDestroyer/iris/issues/428)) ([19442d9](https://github.com/HCDestroyer/iris/commit/19442d9a28c99873c972866c566121d49cc87871))
* **campo:** mi ruta de hoy en el mapa de la app nativa ([#432](https://github.com/HCDestroyer/iris/issues/432)) ([31fd072](https://github.com/HCDestroyer/iris/commit/31fd0725454cf5844b36da0c5b42c273f9668934))
* **campo:** mi ruta de hoy en el mapa, también sin señal ([#434](https://github.com/HCDestroyer/iris/issues/434)) ([2a0bcf2](https://github.com/HCDestroyer/iris/commit/2a0bcf2a6991bdece9fdc7c0e8c0f11944a68220))
* **infra:** preparar las calles de OSRM en producción con irisctl maps ([#426](https://github.com/HCDestroyer/iris/issues/426)) ([71171c1](https://github.com/HCDestroyer/iris/commit/71171c1b487bfc86aa4d4ecddbd2540b540e5745))
* **nucleo:** demo de Argos + Iris como empresa de prueba ([#430](https://github.com/HCDestroyer/iris/issues/430)) ([e3f36b6](https://github.com/HCDestroyer/iris/commit/e3f36b6715b6fe65269cd931753a07d81535516a))
* **panel:** el nombre del cliente en las paradas de la ruta ([#435](https://github.com/HCDestroyer/iris/issues/435)) ([231fde1](https://github.com/HCDestroyer/iris/commit/231fde158917915ea565769ce6c961e346aff068))
* **panel:** Mapa con las rutas de hoy, ahorro, punto de partida y en vivo ([#433](https://github.com/HCDestroyer/iris/issues/433)) ([35afd6f](https://github.com/HCDestroyer/iris/commit/35afd6f94df7996754f2028874a3a0e93302a206))
* **sync:** la ruta del día llega al teléfono con su recorrido ([#429](https://github.com/HCDestroyer/iris/issues/429)) ([800d98b](https://github.com/HCDestroyer/iris/commit/800d98bbfcdef3f7a753dfad81eadef014ecb140))


### Correcciones

* **integracion:** seguimiento de la demo ([#430](https://github.com/HCDestroyer/iris/issues/430)) ([#436](https://github.com/HCDestroyer/iris/issues/436)) ([7a4ce6f](https://github.com/HCDestroyer/iris/commit/7a4ce6f136082f2e00e2c4cfce0ea14c73a4dd7d))

## [0.55.0](https://github.com/HCDestroyer/iris/compare/v0.54.0...v0.55.0) (2026-12-18)


### Funcionalidades

* **campo:** B38, TV en la orden de instalación (paso Nodo, Reintentar TV y credenciales) ([#423](https://github.com/HCDestroyer/iris/issues/423)) ([a8f1e66](https://github.com/HCDestroyer/iris/commit/a8f1e66e227b6dce592e1e7d5bef1af424cf2ce0))
* **campo:** datos de Argos en vivo en la app de campo ([#418](https://github.com/HCDestroyer/iris/issues/418)) ([d337f96](https://github.com/HCDestroyer/iris/commit/d337f966829ca4f008599ba0f1d361c0673236a1))
* **integracion:** contrato 0.16.2, causas del ACS en el corte manual ([#419](https://github.com/HCDestroyer/iris/issues/419)) ([27fb6fb](https://github.com/HCDestroyer/iris/commit/27fb6fb58ee6e99f4b38594b4dfe9149049ea9d7))
* **integracion:** contrato 0.17.0, paso Nodo (IPTV) en la activación ([#422](https://github.com/HCDestroyer/iris/issues/422)) ([fa4c5b0](https://github.com/HCDestroyer/iris/commit/fa4c5b05cba8ce6853cba0bb366e9dcfac110737))
* **movil:** E4c fase 4 — recibir llamadas de la centralita en la app de Android ([#417](https://github.com/HCDestroyer/iris/issues/417)) ([41424ac](https://github.com/HCDestroyer/iris/commit/41424acb8944fbe6e9ae12e0b887eb7b7146b2c9))


### Correcciones

* **campo:** textos del corte manual sin nombres de sistemas y sin repetir el aviso ([#420](https://github.com/HCDestroyer/iris/issues/420)) ([2873ddc](https://github.com/HCDestroyer/iris/commit/2873ddc5abc84d26e98ba5210db9cadf5795de06))
* **ui:** acciones del panel lateral en la isla flotante, cuerpo con scroll propio ([#416](https://github.com/HCDestroyer/iris/issues/416)) ([ae774d4](https://github.com/HCDestroyer/iris/commit/ae774d4b7ed21364b7c07b8377d32a90547cc795))

## [0.54.0](https://github.com/HCDestroyer/iris/compare/v0.53.0...v0.54.0) (2026-12-17)


### Funcionalidades

* **movil:** llamar por la empresa desde la app de Android ([#412](https://github.com/HCDestroyer/iris/issues/412)) ([143e485](https://github.com/HCDestroyer/iris/commit/143e4850997ec99c239b40769939e936210361bf))
* **movil:** logo de Iris en el ícono, el ícono adaptable, el splash y las notificaciones ([#409](https://github.com/HCDestroyer/iris/issues/409)) ([e319b65](https://github.com/HCDestroyer/iris/commit/e319b65d0bd38e6fd60e58aa7c359e56dea575f7))


### Correcciones

* **centralita:** probar el teléfono no sube la versión; el teléfono en campo y el audio de la llamada ([#414](https://github.com/HCDestroyer/iris/issues/414)) ([65d2c50](https://github.com/HCDestroyer/iris/commit/65d2c50ca5b8b445fccde1313adf185a4f245bdf))
* **centralita:** rechazar llamadas que suenan más de un minuto (INVITE vivo mientras suena) ([#411](https://github.com/HCDestroyer/iris/issues/411)) ([f9a68e5](https://github.com/HCDestroyer/iris/commit/f9a68e510e03aa69c72a11f49d1fb6f2cc83b4a7))
* **infra:** CI baja las imágenes de Docker Hub por el espejo mirror.gcr.io ([#410](https://github.com/HCDestroyer/iris/issues/410)) ([d85e2b0](https://github.com/HCDestroyer/iris/commit/d85e2b0c2b3af67c0798213ac511ae712f3c984b))

## [0.53.0](https://github.com/HCDestroyer/iris/compare/v0.52.0...v0.53.0) (2026-12-14)


### Funcionalidades

* **mensajeria:** contrato 0.16.1 — ruta de cada plantilla de WhatsApp para Argos y destino del autologin ([#405](https://github.com/HCDestroyer/iris/issues/405)) ([373ce9d](https://github.com/HCDestroyer/iris/commit/373ce9d76446d38f1016566936ff66a7000777f3))

## [0.52.0](https://github.com/HCDestroyer/iris/compare/v0.51.0...v0.52.0) (2026-12-12)


### Funcionalidades

* **campo:** textos del técnico sin nombres de sistemas internos ([#402](https://github.com/HCDestroyer/iris/issues/402)) ([a689e5f](https://github.com/HCDestroyer/iris/commit/a689e5f2083be1e4880bb3a358909b70e626fccf))

## [0.51.0](https://github.com/HCDestroyer/iris/compare/v0.50.0...v0.51.0) (2026-12-12)


### Funcionalidades

* **movil:** claves de los equipos en la app de Android con la cola cifrada ([#398](https://github.com/HCDestroyer/iris/issues/398)) ([f581f8f](https://github.com/HCDestroyer/iris/commit/f581f8fd23db76b9106e2769d5ba8463c918b4ce))
* **movil:** identidad visual de la app de Android igual al panel ([#399](https://github.com/HCDestroyer/iris/issues/399)) ([c42f249](https://github.com/HCDestroyer/iris/commit/c42f2499fade6a8ab636ad6e86d9722de950976b))

## [0.50.0](https://github.com/HCDestroyer/iris/compare/v0.49.0...v0.50.0) (2026-12-11)


### Funcionalidades

* **agenda:** Agenda al estilo Argos con vista rápida del día, filas sin caja y menú ⋯ (pantallas de operación, PR 4) ([#377](https://github.com/HCDestroyer/iris/issues/377)) ([e72a76d](https://github.com/HCDestroyer/iris/commit/e72a76d227e39a7bfc22ea137ee74c675c4ed7f7))
* **campo:** Ajustes › App de campo con «Exigir las claves de los equipos» ([#382](https://github.com/HCDestroyer/iris/issues/382)) ([fcb5751](https://github.com/HCDestroyer/iris/commit/fcb57512d68c1a84ef15fe1bbe49d39efa8ac00d))
* **centralita:** motivo cuando no suena (asistente que vende, parte 2) ([#387](https://github.com/HCDestroyer/iris/issues/387)) ([2a85d60](https://github.com/HCDestroyer/iris/commit/2a85d601e3ff3c40202bcf44582fe2f2f09a1e96))
* **comercial:** Comercial al estilo Argos, embudo y cotización con filas sin caja y menú ⋯ por permisos (rediseño de operación, PR 3) ([#373](https://github.com/HCDestroyer/iris/issues/373)) ([91f2dec](https://github.com/HCDestroyer/iris/commit/91f2deca91d78246fb598484d0025c8ec9cdf9ff))
* **mapa:** Mapa al estilo Argos con filas sin caja, vista rápida y menú ⋯ (pantallas de operación, PR 3) ([#372](https://github.com/HCDestroyer/iris/issues/372)) ([b73196d](https://github.com/HCDestroyer/iris/commit/b73196ded54d7945fa1e6012b7a2b7896940e395))
* **mensajeria:** el asistente de IA vende (asistente que vende, parte 1) ([#381](https://github.com/HCDestroyer/iris/issues/381)) ([3eae8f3](https://github.com/HCDestroyer/iris/commit/3eae8f30fe25599ade87285795da1729375cf9c5))
* **reportes:** Reportes al estilo Argos, indicadores con ícono y serie de la paleta (rediseño de operación, PR 4) ([#374](https://github.com/HCDestroyer/iris/issues/374)) ([8d7b44f](https://github.com/HCDestroyer/iris/commit/8d7b44f364c7fc0c3f68ce0e1f286a842aa499b1))
* **telefono:** «Qué configurar en Issabel» igual que la guía de la centralita ([#392](https://github.com/HCDestroyer/iris/issues/392)) ([267bef6](https://github.com/HCDestroyer/iris/commit/267bef6127d057e457958744d4e47ae4ff450fdd))
* **voz:** llamadas de WhatsApp y centralita a la vez (un solo ocupado, avisos apilados, una barra) ([#391](https://github.com/HCDestroyer/iris/issues/391)) ([85b25dc](https://github.com/HCDestroyer/iris/commit/85b25dcd9dc53aea4134196724148ff3e87b0669))
* **voz:** quitar la marca En pruebas de las llamadas de WhatsApp ([#364](https://github.com/HCDestroyer/iris/issues/364)) ([8c2be0d](https://github.com/HCDestroyer/iris/commit/8c2be0d78e7bef2ebf1797130ec0da73504c672b))
* **web:** menú en grupos, «Más» a pantalla completa y cajón del perfil (fase 4) ([#384](https://github.com/HCDestroyer/iris/issues/384)) ([6830e86](https://github.com/HCDestroyer/iris/commit/6830e86dc26f78fbeda1372f12aef4d570ced59b))


### Correcciones

* **ui:** el aviso emergente no tapa las acciones de la página ([#383](https://github.com/HCDestroyer/iris/issues/383)) ([6d32add](https://github.com/HCDestroyer/iris/commit/6d32add51d5b7c90a84dcd12cea0c2e64fb6d120))
* **web:** la lista de Ajustes sale completa y no se corre bajo el puntero ([#397](https://github.com/HCDestroyer/iris/issues/397)) ([c41fce9](https://github.com/HCDestroyer/iris/commit/c41fce9c8ef01777988e42accc4fb7dc71906ebf))

## [0.49.0](https://github.com/HCDestroyer/iris/compare/v0.48.0...v0.49.0) (2026-12-11)


### Funcionalidades

* **campo:** claves de los equipos del cliente (contrato 0.16.0) ([#380](https://github.com/HCDestroyer/iris/issues/380)) ([7007f52](https://github.com/HCDestroyer/iris/commit/7007f52eb73f62cf5247831ca74d54a6edf6728b))
* **centralita:** empresa activa visible y copia de la conexión entre empresas ([#365](https://github.com/HCDestroyer/iris/issues/365)) ([40df12c](https://github.com/HCDestroyer/iris/commit/40df12cbe9e2d983dcfcb47b2fbb3827602f0cc0))
* **centralita:** historial de llamadas ([#366](https://github.com/HCDestroyer/iris/issues/366)) ([7eee5fd](https://github.com/HCDestroyer/iris/commit/7eee5fd0b0c68056926726294ad293052471903e))
* **nucleo:** iris user reset-password por la consola ([#376](https://github.com/HCDestroyer/iris/issues/376)) ([8700e30](https://github.com/HCDestroyer/iris/commit/8700e30618bb21161c09c359a8bf1b2ab55eb1b5))
* **ordenes:** órdenes al estilo Argos, filas sin caja en columnas y ficha (T-ordenes) ([#369](https://github.com/HCDestroyer/iris/issues/369)) ([14e5283](https://github.com/HCDestroyer/iris/commit/14e52839163a653ab55e824237f58fd658f7af75))
* **web:** rediseño de Tickets al estilo Argos (vistas en pestañas, Asignarme, filas sin caja) ([#371](https://github.com/HCDestroyer/iris/issues/371)) ([92efdc6](https://github.com/HCDestroyer/iris/commit/92efdc6cd973e48e61e944924d070584bee186b4))


### Correcciones

* **centralita:** colgar desde Iris manda el BYE a la Issabel en las entrantes ([#388](https://github.com/HCDestroyer/iris/issues/388)) ([ffae6c6](https://github.com/HCDestroyer/iris/commit/ffae6c625d3268099ed4754588b36badaead9040))
* **centralita:** PJSIP_EUNSUPTRANSPORT por el módulo WebSocket cargado dos veces (runbook) ([#386](https://github.com/HCDestroyer/iris/issues/386)) ([1979642](https://github.com/HCDestroyer/iris/commit/19796421259b5847f700b5443200649b67a34c83))
* **web:** regenerar el manual tras la guía de la centralita ([#386](https://github.com/HCDestroyer/iris/issues/386)) ([#389](https://github.com/HCDestroyer/iris/issues/389)) ([fdf3221](https://github.com/HCDestroyer/iris/commit/fdf32215e7f16d3d1fe42da90f218a13904e0c9c))
* **web:** un error de cliente muestra su texto y se recarga solo si es de versión nueva ([#370](https://github.com/HCDestroyer/iris/issues/370)) ([8c58e03](https://github.com/HCDestroyer/iris/commit/8c58e0375baa2cdc6e8b9f9e842e2132fa267809))

## [0.48.0](https://github.com/HCDestroyer/iris/compare/v0.47.0...v0.48.0) (2026-12-09)


### Funcionalidades

* **infra:** publicar el panel y la API en una IP interna (proxy en otra máquina) ([#362](https://github.com/HCDestroyer/iris/issues/362)) ([7f060d8](https://github.com/HCDestroyer/iris/commit/7f060d85fae2bee83677d441cb7c5e68a502ff59))
* **inicio:** tarjeta Actividad reciente ([#363](https://github.com/HCDestroyer/iris/issues/363)) ([2ec0ed8](https://github.com/HCDestroyer/iris/commit/2ec0ed858d92c1261c35f016f2d2149c00175e8a))
* **ui:** filas sin caja dentro de las tarjetas y regla de ESLint (forma del contenido) ([#360](https://github.com/HCDestroyer/iris/issues/360)) ([603a8f5](https://github.com/HCDestroyer/iris/commit/603a8f5791b83c1c173aeaf68b543a89558c1f3a))


### Correcciones

* **mensajeria:** el latido del teléfono usa la empresa del ticket ([#361](https://github.com/HCDestroyer/iris/issues/361)) ([74e6c04](https://github.com/HCDestroyer/iris/commit/74e6c04ef018ea602c566ca39a8fa6ee4ff8996e))

## [0.47.0](https://github.com/HCDestroyer/iris/compare/v0.46.0...v0.47.0) (2026-12-08)


### Funcionalidades

* **inicio:** Inicio al estilo Argos con Servidor (CPU, memoria y disco) y gráficas con la paleta del rediseño ([#357](https://github.com/HCDestroyer/iris/issues/357)) ([7f46e2f](https://github.com/HCDestroyer/iris/commit/7f46e2f63a6992fac5af702951ce8cd098aff09b))
* **ui:** isla dinámica de contexto y barra de navegación del teléfono ([#331](https://github.com/HCDestroyer/iris/issues/331)) ([e6e8c00](https://github.com/HCDestroyer/iris/commit/e6e8c00ae49ff88cc4746706276c539d238f1d4e))


### Correcciones

* **centralita:** asignar extensión a cualquier usuario activo, incluido el admin ([#358](https://github.com/HCDestroyer/iris/issues/358)) ([44b1480](https://github.com/HCDestroyer/iris/commit/44b148051ad571b677280048f546ca6739cd9346))
* **mensajeria:** el WebSocket del teléfono usa la empresa atada al ticket ([#359](https://github.com/HCDestroyer/iris/issues/359)) ([68cf41f](https://github.com/HCDestroyer/iris/commit/68cf41fa186628eb9f5d943f1b75afb18dcf9f2b))

## [0.46.0](https://github.com/HCDestroyer/iris/compare/v0.45.0...v0.46.0) (2026-12-08)


### Funcionalidades

* **integracion:** Argos listo · N de 5 y Asistente listo · N de 4 (fase 3, puntos 12 y 13) ([#340](https://github.com/HCDestroyer/iris/issues/340)) ([1964715](https://github.com/HCDestroyer/iris/commit/19647159ca1ac2ee9b7f290cac1012c005aa3bc9))
* **mensajeria:** Centralita lista · N de 5 y primera conexión por pasos (fase 3, punto 10) ([#337](https://github.com/HCDestroyer/iris/issues/337)) ([f01c9af](https://github.com/HCDestroyer/iris/commit/f01c9af17d8c5b97e92114f3bd6d18a4a08bef29))
* **mensajeria:** Lista para atender por WhatsApp · N de 7, ficha del número y Agregar número por pasos (fase 3, punto 11) ([#342](https://github.com/HCDestroyer/iris/issues/342)) ([1da9409](https://github.com/HCDestroyer/iris/commit/1da940925ad447a1161138b8c39066d9b40ec844))
* **nucleo:** clave idempotente incierta tras un 5xx con efectos ([#351](https://github.com/HCDestroyer/iris/issues/351)) ([db3642a](https://github.com/HCDestroyer/iris/commit/db3642a53399711efefd2b4bb8c6c58f8ef54b87))
* **numeros:** confirmaciones por nivel en números y Meta (fase 5, punto 18) ([#329](https://github.com/HCDestroyer/iris/issues/329)) ([ed2138d](https://github.com/HCDestroyer/iris/commit/ed2138daa50913cc29750fd0afdb5fdeae7832a1))
* **soporte:** buzón nuevo, Enlazar del Servidor de IA y Comercial con Pasos (fase 3, punto 14) ([#341](https://github.com/HCDestroyer/iris/issues/341)) ([643838b](https://github.com/HCDestroyer/iris/commit/643838b40ef02aa2d1c9a710f72fdd835dd3a5dc))
* **web:** Accesos, Actividad, Datos legales, Correo y Buzones en el marco de Ajustes (fase 2, punto 9, grupo 3) ([#349](https://github.com/HCDestroyer/iris/issues/349)) ([9000f7d](https://github.com/HCDestroyer/iris/commit/9000f7d0490f3957ba1db0db2a52c8816a7f571e))
* **web:** Ajustes con un solo catálogo y un marco + primer grupo (fase 2, puntos 7 a 9) ([#338](https://github.com/HCDestroyer/iris/issues/338)) ([4667979](https://github.com/HCDestroyer/iris/commit/46679796a6ad9b7be7596d16431c1286d05c1b7d))
* **web:** el Asistente y sus subpantallas en el marco de Ajustes (fase 2, punto 9, grupo 4) ([#352](https://github.com/HCDestroyer/iris/issues/352)) ([195cd14](https://github.com/HCDestroyer/iris/commit/195cd14b73d3c5d60b08b73eead79915789428ad))
* **web:** Horarios, Respuestas, Manuales, Colas y la bandeja en el marco de Ajustes (fase 2, punto 9, grupo 2) ([#346](https://github.com/HCDestroyer/iris/issues/346)) ([c09d3a4](https://github.com/HCDestroyer/iris/commit/c09d3a40a2b9d2eaaa95acf2c0e5c0dad09db9a3))


### Correcciones

* **centralita:** confirmar la huella nueva del certificado en Conexión y Teléfono ([#354](https://github.com/HCDestroyer/iris/issues/354)) ([d3018c0](https://github.com/HCDestroyer/iris/commit/d3018c0fc606673aaaa4f3e01cfa2255e0832528))
* **nucleo:** token de reserva en la idempotencia, 408/429 solo sin efectos y 409 no_repetible ([#347](https://github.com/HCDestroyer/iris/issues/347)) ([44f455b](https://github.com/HCDestroyer/iris/commit/44f455b3185f26928a1e06f609ccc7f8f471f993))
* **web:** regla única de la clave de idempotencia y desbordes medidos tras la animación ([#344](https://github.com/HCDestroyer/iris/issues/344)) ([611603b](https://github.com/HCDestroyer/iris/commit/611603b55e9ca63983c26507622c6b5d889ffad5))

## [0.45.0](https://github.com/HCDestroyer/iris/compare/v0.44.0...v0.45.0) (2026-12-04)


### Funcionalidades

* **accesos:** confirmaciones por nivel en tokens y catálogos ([#333](https://github.com/HCDestroyer/iris/issues/333)) ([9ea762a](https://github.com/HCDestroyer/iris/commit/9ea762ab487ae21a3dae2d069a2a2110ba6d1c3c))
* **centralita:** confirmaciones por nivel en la centralita (fase 5, punto 18) ([#330](https://github.com/HCDestroyer/iris/issues/330)) ([973f681](https://github.com/HCDestroyer/iris/commit/973f681f63676ca048c0093d9226503f44c3aaae))
* **integraciones:** confirmaciones por nivel en integraciones (fase 5, punto 18) ([#332](https://github.com/HCDestroyer/iris/issues/332)) ([6766a16](https://github.com/HCDestroyer/iris/commit/6766a161eda36ef8e5d528313cb2ebb80cd899b1))
* **servidor-ia:** confirmaciones de nivel 3 en el Servidor de IA (fase 5, punto 18) ([#334](https://github.com/HCDestroyer/iris/issues/334)) ([63543d1](https://github.com/HCDestroyer/iris/commit/63543d1ed2ca09a8fb82a0b777be767c9772e302))


### Correcciones

* robustez de pruebas (Playwright, relevo, fotos y APK) ([#339](https://github.com/HCDestroyer/iris/issues/339)) ([0612d99](https://github.com/HCDestroyer/iris/commit/0612d990c9fdee495f8d8da2b7f576f6dd1954c4))

## [0.44.0](https://github.com/HCDestroyer/iris/compare/v0.43.0...v0.44.0) (2026-12-03)


### Funcionalidades

* **mensajeria:** personalidad y trato del asistente por perfil ([#326](https://github.com/HCDestroyer/iris/issues/326)) ([c4797fd](https://github.com/HCDestroyer/iris/commit/c4797fdbce22730e7e286e7f8128629f5e17b021))
* **ui:** kit fase 1 con las reglas de Argos (pasos, secuencias, confirmaciones por nivel y estilo) ([#319](https://github.com/HCDestroyer/iris/issues/319)) ([f750fcb](https://github.com/HCDestroyer/iris/commit/f750fcb88c135f4e960479f6f7e99dc5d01e65d6))


### Correcciones

* **conversaciones:** todas las plantillas de la cuenta en la bandeja y la causa de cada error ([#324](https://github.com/HCDestroyer/iris/issues/324)) ([de37b24](https://github.com/HCDestroyer/iris/commit/de37b24fe9ea92863741fbb79909c4fb387694e9))
* **mensajeria:** líder de River propio en el schema river_mensajeria ([#325](https://github.com/HCDestroyer/iris/issues/325)) ([79c265f](https://github.com/HCDestroyer/iris/commit/79c265fcad7e6548fe608411ae5a376df6dac882))

## [0.43.0](https://github.com/HCDestroyer/iris/compare/v0.42.0...v0.43.0) (2026-12-03)


### Funcionalidades

* **nucleo:** Apariencia propia de Iris (temas, marca, logo y fondo del inicio de sesión) ([#320](https://github.com/HCDestroyer/iris/issues/320)) ([60d351b](https://github.com/HCDestroyer/iris/commit/60d351b8f8d35f4c05c90c3789cd27d0bf002c52))
* **nucleo:** salud del sistema y uso de almacenamiento (botón «Sistema») ([#322](https://github.com/HCDestroyer/iris/issues/322)) ([b5c0ed9](https://github.com/HCDestroyer/iris/commit/b5c0ed947cb2af76d51f14d9eaafa62660f945fe))


### Correcciones

* **web:** el ícono del chat del equipo se ve aunque no haya empresa activa ([#321](https://github.com/HCDestroyer/iris/issues/321)) ([2a0763c](https://github.com/HCDestroyer/iris/commit/2a0763cc3f0efa3a8927a736aeb80b1422ead42f))

## [0.42.0](https://github.com/HCDestroyer/iris/compare/v0.41.0...v0.42.0) (2026-12-03)


### Funcionalidades

* **mensajeria:** volver a disponible al regresar tras la inactividad ([#316](https://github.com/HCDestroyer/iris/issues/316)) ([59a9de7](https://github.com/HCDestroyer/iris/commit/59a9de741552008a821b94432e528ff7ffdfc021))
* **ui:** ayuda del manual en contexto desde el «?» ([#317](https://github.com/HCDestroyer/iris/issues/317)) ([7a82cb1](https://github.com/HCDestroyer/iris/commit/7a82cb160ca8099a8a32d6af32ce321e25662772))

## [0.41.0](https://github.com/HCDestroyer/iris/compare/v0.40.2...v0.41.0) (2026-12-02)


### Funcionalidades

* **mensajeria:** teléfono configurable desde el panel con relevo de audio propio ([#312](https://github.com/HCDestroyer/iris/issues/312)) ([365ea34](https://github.com/HCDestroyer/iris/commit/365ea3462fd41355c0fcf07f226cfc9d22deab30))

## [0.40.2](https://github.com/HCDestroyer/iris/compare/v0.40.1...v0.40.2) (2026-12-02)


### Correcciones

* **infra:** prueba de carga y creación del primer administrador con la IP fija de la API ([#313](https://github.com/HCDestroyer/iris/issues/313)) ([3c8f466](https://github.com/HCDestroyer/iris/commit/3c8f4668ac07f83c5dda75d07f0e9e2be758d0a0))

## [0.40.1](https://github.com/HCDestroyer/iris/compare/v0.40.0...v0.40.1) (2026-11-30)


### Correcciones

* **api:** aplicar la migración fuera de orden que traba la actualización desde 0.36 ([#310](https://github.com/HCDestroyer/iris/issues/310)) ([29d7548](https://github.com/HCDestroyer/iris/commit/29d75487506e805a03db9f750fb590d256795b65))

## [0.40.0](https://github.com/HCDestroyer/iris/compare/v0.39.0...v0.40.0) (2026-11-29)


### Funcionalidades

* **mensajeria:** contrato 0.15.1 parte C, aviso.bloqueado y motivo baja ([#306](https://github.com/HCDestroyer/iris/issues/306)) ([d77ed79](https://github.com/HCDestroyer/iris/commit/d77ed79dac03c3f47d1ffcedc0737cc6745accdb))


### Correcciones

* **mensajeria:** la bienvenida no deja pasar enlaces ajenos ni separadores Unicode ([#300](https://github.com/HCDestroyer/iris/issues/300)) ([ec13a95](https://github.com/HCDestroyer/iris/commit/ec13a95f276a8534e01e1193bc8706d84f5c152e))

## [0.39.0](https://github.com/HCDestroyer/iris/compare/v0.38.0...v0.39.0) (2026-11-29)


### Funcionalidades

* **integracion:** H1, estado e historial de los equipos del cliente (B27, 0.12.0 §2.3) ([#301](https://github.com/HCDestroyer/iris/issues/301)) ([bcab388](https://github.com/HCDestroyer/iris/commit/bcab388ad941f81c5a29e57f9f891b7dd776fce8))
* **integracion:** Iris habla el contrato 0.15.0 con Argos ([#304](https://github.com/HCDestroyer/iris/issues/304)) ([cbced14](https://github.com/HCDestroyer/iris/commit/cbced14b366d71e11ef9e85dce890a35422a50d2))
* **mensajeria:** el chat ubica al prospecto por cualquiera de sus números (B23, H4) ([#302](https://github.com/HCDestroyer/iris/issues/302)) ([12dbddd](https://github.com/HCDestroyer/iris/commit/12dbddd5fbd8a452ea4e46a144d166fd9051a9af))
* **mensajeria:** recordatorios que entrega Iris (contrato 0.15.0, bloque C, B35) ([#295](https://github.com/HCDestroyer/iris/issues/295)) ([f719a86](https://github.com/HCDestroyer/iris/commit/f719a8687fdca79c86d2b9d7ed7eb1be29b6b0bd))


### Correcciones

* pruebas con fecha real que fallan desde el 27 de noviembre (sync y campo) ([#305](https://github.com/HCDestroyer/iris/issues/305)) ([88ac4a3](https://github.com/HCDestroyer/iris/commit/88ac4a36b4420ee8c32cb558b2b3481a002b677a))

## [0.38.0](https://github.com/HCDestroyer/iris/compare/v0.37.0...v0.38.0) (2026-11-26)


### Funcionalidades

* **agenda:** B26/B27 vínculos de técnicos hacia Argos, carga inicial y aviso de clave reutilizada (0.14.0 §6.6) ([#278](https://github.com/HCDestroyer/iris/issues/278)) ([f69f03e](https://github.com/HCDestroyer/iris/commit/f69f03ead68706ccbf2a82c87d59891196248a0b))
* **agenda:** jefe de cuadrilla y cuadrilla.* hacia Argos (B26, 1/3) ([#265](https://github.com/HCDestroyer/iris/issues/265)) ([7040627](https://github.com/HCDestroyer/iris/commit/7040627b48590012ef04bdb4816d57a5e0806f08))
* **campo:** bloque E de la 0.9.0, activación, equipos, cobro y bienvenida (B12, B14–B16) ([#286](https://github.com/HCDestroyer/iris/issues/286)) ([643dd91](https://github.com/HCDestroyer/iris/commit/643dd91f61a965bb8cbc74589558355c7723d7be))
* **campo:** cambio de equipo y «no se pudo recuperar» (B27) ([#271](https://github.com/HCDestroyer/iris/issues/271)) ([a2d2834](https://github.com/HCDestroyer/iris/commit/a2d2834e49791dacd89d097252cc507e2f81f0f5))
* **comercial:** venta a instalación B17, B20, B21, empresarial y paso desde el panel ([#280](https://github.com/HCDestroyer/iris/issues/280)) ([c83d3fd](https://github.com/HCDestroyer/iris/commit/c83d3fdeff018a3fdcb09823943460d23176d7bc))
* **integracion:** contrato 0.14.3 con Argos (versión única, acordada y H3) ([#299](https://github.com/HCDestroyer/iris/issues/299)) ([3e90948](https://github.com/HCDestroyer/iris/commit/3e9094842fb2b58878998dda023703291f6faee1))
* **integracion:** portal del cliente de Argos (B8–B11, B13, B28) ([#283](https://github.com/HCDestroyer/iris/issues/283)) ([b90bf08](https://github.com/HCDestroyer/iris/commit/b90bf0845842e0a3813695bf41fcf9418e2b13fe))
* **inventario:** bodega de cuadrilla en el lote, la recepción y Argos (B26, 2/3) ([#268](https://github.com/HCDestroyer/iris/issues/268)) ([5a4a5c5](https://github.com/HCDestroyer/iris/commit/5a4a5c5838cd939c4c0f35d8d3602ffa3a34b056))
* **mensajeria:** contactos del cliente y servicios a cargo en la atención (B22, B25) ([#287](https://github.com/HCDestroyer/iris/issues/287)) ([936de82](https://github.com/HCDestroyer/iris/commit/936de82a1034cfe45de2a08b2b476f410608fadb))
* **mensajeria:** gestiones de cobro hacia Argos (B31) ([#282](https://github.com/HCDestroyer/iris/issues/282)) ([fce30c4](https://github.com/HCDestroyer/iris/commit/fce30c4bf5d78169bb9ebae76d7bedac388fe921))
* **mensajeria:** plantillas de WhatsApp para Argos (B32) ([#279](https://github.com/HCDestroyer/iris/issues/279)) ([e465b73](https://github.com/HCDestroyer/iris/commit/e465b73bd0d1d3ccff39006abf32e3004af9acc3))
* **soporte:** caídas repetidas y falla general desde Argos (B29, B30) ([#285](https://github.com/HCDestroyer/iris/issues/285)) ([a06598f](https://github.com/HCDestroyer/iris/commit/a06598f0d52160d541704e96d3b7c65c8f5d1b0e))
* **ui:** rediseño fase 1, colores, logo, marco y app del técnico ([#277](https://github.com/HCDestroyer/iris/issues/277)) ([9bf9c14](https://github.com/HCDestroyer/iris/commit/9bf9c14234549c8329f09b9a47769e8981125942))


### Correcciones

* **comercial:** seguimiento de venta a instalación ([#292](https://github.com/HCDestroyer/iris/issues/292)) ([0304a0d](https://github.com/HCDestroyer/iris/commit/0304a0d5b010897b5bdae8e5f0677d0bca9edb69))
* **mensajeria:** el aviso del titular revisa la baja al enviarse ([#298](https://github.com/HCDestroyer/iris/issues/298)) ([e161914](https://github.com/HCDestroyer/iris/commit/e16191430512fe75c2165f5320cbb0a7d51aaff6))

## [0.37.0](https://github.com/HCDestroyer/iris/compare/v0.36.0...v0.37.0) (2026-11-22)


### Funcionalidades

* **campo:** B18/B19 paso «Confirmar titular y plan» sin señal (servidor) ([#273](https://github.com/HCDestroyer/iris/issues/273)) ([3089c14](https://github.com/HCDestroyer/iris/commit/3089c14df37eeb8e8ebe44c3e83a5cf92f87b9bc))
* **campo:** E4c fase 3, llamar desde la app de campo ([#258](https://github.com/HCDestroyer/iris/issues/258)) ([d40fe0f](https://github.com/HCDestroyer/iris/commit/d40fe0fabf985c0645319adfa56dc5e99a64f87c))
* **comercial:** prospectos registrados desde Argos (B23) ([#266](https://github.com/HCDestroyer/iris/issues/266)) ([6c938ec](https://github.com/HCDestroyer/iris/commit/6c938ec992341b34369c15e8452e307a845551aa))
* **integracion:** nombre del servicio de Argos y código en el asistente (B24) ([#267](https://github.com/HCDestroyer/iris/issues/267)) ([1db83a9](https://github.com/HCDestroyer/iris/commit/1db83a9da21db6e40a32bb3fa913f00b522cab17))
* **mensajeria:** plantillas de WhatsApp, fase 1 servidor ([#255](https://github.com/HCDestroyer/iris/issues/255)) ([5623100](https://github.com/HCDestroyer/iris/commit/5623100280b25deb949f692a5d8295cd8a844276))
* **web:** manual de Iris con ayuda por pantalla ([#275](https://github.com/HCDestroyer/iris/issues/275)) ([7a6a05f](https://github.com/HCDestroyer/iris/commit/7a6a05fbfa22ced8b9a8e1e2a969f3c839942d28))
* **web:** panel de plantillas de WhatsApp (fase 2) ([#259](https://github.com/HCDestroyer/iris/issues/259)) ([d403391](https://github.com/HCDestroyer/iris/commit/d40339182f45d6ac36677b2c86efba7f07f07468))

## [0.36.0](https://github.com/HCDestroyer/iris/compare/v0.35.0...v0.36.0) (2026-11-21)


### Funcionalidades

* **web:** E4c fase 2, el teléfono de Iris en el panel ([#252](https://github.com/HCDestroyer/iris/issues/252)) ([c4abb08](https://github.com/HCDestroyer/iris/commit/c4abb08cf17e703cc7951c4d725409971ac97bb7))


### Correcciones

* **soporte,campo:** GET /tickets y /ordenes aceptan cliente_id y exigen el filtro de cliente por token ([#250](https://github.com/HCDestroyer/iris/issues/250)) ([bc0674a](https://github.com/HCDestroyer/iris/commit/bc0674a0db26c5b38a62e7b326b40a0d00b07b87))

## [0.35.0](https://github.com/HCDestroyer/iris/compare/v0.34.1...v0.35.0) (2026-11-21)


### Funcionalidades

* **mensajeria:** E4c fase 1, contrato y servidor del teléfono de Iris ([#246](https://github.com/HCDestroyer/iris/issues/246)) ([e86600c](https://github.com/HCDestroyer/iris/commit/e86600c0c3ed1d0d5ddde9d5e3a5508a54ab418e))
* **voz:** instalación de un paso del Servidor de IA (setup-voz.sh) ([#248](https://github.com/HCDestroyer/iris/issues/248)) ([0cb70c0](https://github.com/HCDestroyer/iris/commit/0cb70c0525cfc4a45d0d12efc2c59b2329b3f90d))

## [0.34.1](https://github.com/HCDestroyer/iris/compare/v0.34.0...v0.34.1) (2026-11-21)


### Correcciones

* **campo:** botón de firma fijo abajo, siempre a la vista ([#247](https://github.com/HCDestroyer/iris/issues/247)) ([72d8572](https://github.com/HCDestroyer/iris/commit/72d8572a117f47ca241dec8574efb4100e73f774))
* **campo:** chat de una orden cerrada en solo lectura en la app ([#242](https://github.com/HCDestroyer/iris/issues/242)) ([e7f5f42](https://github.com/HCDestroyer/iris/commit/e7f5f42a6a80b299d61ac4266f3d5ac3276d1bd1))
* **mensajeria:** el asistente vuelve a atender al devolverle la conversación después de max_turnos ([#244](https://github.com/HCDestroyer/iris/issues/244)) ([b2ee0c8](https://github.com/HCDestroyer/iris/commit/b2ee0c896419d897c26cba020fe646e4d1a92580))

## [0.34.0](https://github.com/HCDestroyer/iris/compare/v0.33.0...v0.34.0) (2026-11-20)


### Funcionalidades

* **mensajeria:** E4a · centralita Issabel de solo lectura ([#235](https://github.com/HCDestroyer/iris/issues/235)) ([1285b95](https://github.com/HCDestroyer/iris/commit/1285b95d6b7c143c1cc17f607bf47f26a7683874))

## [0.33.0](https://github.com/HCDestroyer/iris/compare/v0.32.0...v0.33.0) (2026-11-20)


### Funcionalidades

* **integracion:** informar el contrato 0.8.1 a Argos ([#237](https://github.com/HCDestroyer/iris/issues/237)) ([58d4e0f](https://github.com/HCDestroyer/iris/commit/58d4e0f8cab2905081fe6197d478242fa633ab9d))
* **mensajeria:** B4 reconexión temporal sin personal de caja (contrato 0.8.0) ([#230](https://github.com/HCDestroyer/iris/issues/230)) ([7bdd453](https://github.com/HCDestroyer/iris/commit/7bdd4538316b96fba0d6b9dca566c1e2ca0ae279))


### Correcciones

* **mensajeria:** asociar cliente de Argos sin servicios y ficha que no se queda leyendo ([#233](https://github.com/HCDestroyer/iris/issues/233)) ([875ae2c](https://github.com/HCDestroyer/iris/commit/875ae2cfe39fc5f152cccd8a05394fb254641568))

## [0.32.0](https://github.com/HCDestroyer/iris/compare/v0.31.0...v0.32.0) (2026-11-20)


### Funcionalidades

* **integracion:** B5 · cuentas bancarias de Argos como única fuente (contrato 0.8.0) ([#228](https://github.com/HCDestroyer/iris/issues/228)) ([1f675b8](https://github.com/HCDestroyer/iris/commit/1f675b855e054b3f183e7883bccdc6f04d82b7cb))
* **integracion:** B7 conexión de un paso, primera sincronización con Argos y pantalla de estado ([#231](https://github.com/HCDestroyer/iris/issues/231)) ([17bbcfe](https://github.com/HCDestroyer/iris/commit/17bbcfec55313a274bee48abc8fdbd6bcf4364be))
* **nucleo:** eliminar tokens de API revocados o vencidos y conectores apagados ([#229](https://github.com/HCDestroyer/iris/issues/229)) ([b747019](https://github.com/HCDestroyer/iris/commit/b7470198db857f7c5f7c0aa582fdc50866cff636))
* **nucleo:** restablecer la contraseña de otro usuario desde el panel ([#234](https://github.com/HCDestroyer/iris/issues/234)) ([847ef52](https://github.com/HCDestroyer/iris/commit/847ef52c029aa97788a96fcf40e2fc962984b97a))
* **web:** compositor de una fila e imágenes naturales en la bandeja y el chat ([#225](https://github.com/HCDestroyer/iris/issues/225)) ([241d7f2](https://github.com/HCDestroyer/iris/commit/241d7f28e84c1d9abb5deac22f3ef1c4e2af5f52))


### Correcciones

* **mensajeria:** revalidar la sesión del flujo SSE justo antes de escribir ([#224](https://github.com/HCDestroyer/iris/issues/224)) ([4ca5567](https://github.com/HCDestroyer/iris/commit/4ca5567acd3caf06148f181a1c0d4e8773281d05))


### Rendimiento

* **mensajeria:** una revalidación por despertar y por latido en los flujos SSE ([#227](https://github.com/HCDestroyer/iris/issues/227)) ([70df32a](https://github.com/HCDestroyer/iris/commit/70df32a44651787649ea25eb84d41e4936fe1f02))

## [0.31.0](https://github.com/HCDestroyer/iris/compare/v0.30.0...v0.31.0) (2026-11-19)


### Funcionalidades

* **integracion:** contrato con Argos 0.8.1, búsqueda sin datos de red (buscar_red) ([#222](https://github.com/HCDestroyer/iris/issues/222)) ([e83f50f](https://github.com/HCDestroyer/iris/commit/e83f50f89bc5c8df76220f231492711f0a145070))

## [0.30.0](https://github.com/HCDestroyer/iris/compare/v0.29.1...v0.30.0) (2026-11-19)


### Funcionalidades

* **integracion:** servicios identificables (plan, precio, router, zona, IP y ubicación con permisos) ([#220](https://github.com/HCDestroyer/iris/issues/220)) ([81501aa](https://github.com/HCDestroyer/iris/commit/81501aa182b37b49983ca2764aed219f078014ab))
* **mensajeria:** decir por qué no suena una llamada y dejar que un número vuelva a llamar ([#218](https://github.com/HCDestroyer/iris/issues/218)) ([964f441](https://github.com/HCDestroyer/iris/commit/964f4418d99a834df323bfb57bd2248e04fd69a4))

## [0.29.1](https://github.com/HCDestroyer/iris/compare/v0.29.0...v0.29.1) (2026-11-19)


### Correcciones

* **mensajeria:** llamadas salientes con el SDP real de Chrome y Meta, y ráfaga con ventana fija ([#217](https://github.com/HCDestroyer/iris/issues/217)) ([fdd87e0](https://github.com/HCDestroyer/iris/commit/fdd87e0a97dc73245b0e7db20e20cd6aefa6f4fa))

## [0.29.0](https://github.com/HCDestroyer/iris/compare/v0.28.2...v0.29.0) (2026-11-18)


### Funcionalidades

* **web:** bandeja pulida (adjuntos con vista previa, hilo al final, etiquetas y tiempo real) ([#209](https://github.com/HCDestroyer/iris/issues/209)) ([bf748d4](https://github.com/HCDestroyer/iris/commit/bf748d48ea6e7a27316f1bc76aa21cc2464696d4))
* **web:** el asistente en la conversación (quién atiende, pausar y reanudar, resumen guardado) ([#212](https://github.com/HCDestroyer/iris/issues/212)) ([2d3225e](https://github.com/HCDestroyer/iris/commit/2d3225e65f0f563c551bea00e557030b9001e456))
* **web:** el rechazo de Meta a la vista (por qué no se envió, número marcado y llamadas rechazadas) ([#214](https://github.com/HCDestroyer/iris/issues/214)) ([b84b66f](https://github.com/HCDestroyer/iris/commit/b84b66f1c88c60f4a76b280e740b94e4662ffb81))


### Correcciones

* **integracion:** el relay no pierde eventos confirmados tras su último barrido ([#213](https://github.com/HCDestroyer/iris/issues/213)) ([7fc5b0c](https://github.com/HCDestroyer/iris/commit/7fc5b0c843dc50959f6fb643212f5b67b9667928))
* **mensajeria:** decir por qué Meta rechazó un envío y avisar de llamadas rechazadas con las llamadas apagadas ([#201](https://github.com/HCDestroyer/iris/issues/201)) ([1bf7bb1](https://github.com/HCDestroyer/iris/commit/1bf7bb1f1b3901cf72ee966c098c2a619069705e))
* **mensajeria:** el asistente no dice que contestó cuando no lo hizo; pausar por conversación y resumen guardado ([#202](https://github.com/HCDestroyer/iris/issues/202)) ([4e0f70d](https://github.com/HCDestroyer/iris/commit/4e0f70dbe4678fc2b2cd11c835857b7877ee605f))

## [0.28.2](https://github.com/HCDestroyer/iris/compare/v0.28.1...v0.28.2) (2026-11-18)


### Correcciones

* **integracion:** leer las cuentas bancarias de Argos con sus campos reales y solo las de la empresa ([#203](https://github.com/HCDestroyer/iris/issues/203)) ([99ee3ba](https://github.com/HCDestroyer/iris/commit/99ee3ba411bdd47a03bc888c37ebf08790e37fcf))
* **mensajeria:** motivos claros cuando Argos rechaza una promesa ([#205](https://github.com/HCDestroyer/iris/issues/205)) ([eddd740](https://github.com/HCDestroyer/iris/commit/eddd740409bbd856ded1c5f178d975420e954a76))
* **nucleo:** el flujo de la bandeja ya no se corta cada 60 s ([#208](https://github.com/HCDestroyer/iris/issues/208)) ([c8e21c1](https://github.com/HCDestroyer/iris/commit/c8e21c179f1f26d72cb7909e100ae9f4b67e7e14))

## [0.28.1](https://github.com/HCDestroyer/iris/compare/v0.28.0...v0.28.1) (2026-11-18)


### Correcciones

* **mensajeria:** leer el límite de mensajería con el campo vigente de Meta y no bloquear por un dato no leído ([#199](https://github.com/HCDestroyer/iris/issues/199)) ([5929ba9](https://github.com/HCDestroyer/iris/commit/5929ba940794772ccbdbe9ddc591a3f45c0de08b))

## [0.28.0](https://github.com/HCDestroyer/iris/compare/v0.27.0...v0.28.0) (2026-11-18)


### Funcionalidades

* **mensajeria:** Servidor de IA (Iris Voz) con su tablero ([#195](https://github.com/HCDestroyer/iris/issues/195)) ([00da435](https://github.com/HCDestroyer/iris/commit/00da4353b2f7ef2cb13f5044fe5ec7e72b05f4cd))
* **nucleo:** páginas públicas de privacidad, términos y eliminación de datos para Meta ([#197](https://github.com/HCDestroyer/iris/issues/197)) ([5343aa5](https://github.com/HCDestroyer/iris/commit/5343aa56a23168b4262ef34518dea87cc5302502))

## [0.27.0](https://github.com/HCDestroyer/iris/compare/v0.26.0...v0.27.0) (2026-11-17)


### Funcionalidades

* **mensajeria:** voz E1b: llamadas salientes y permiso de llamada ([#187](https://github.com/HCDestroyer/iris/issues/187)) ([2f321c4](https://github.com/HCDestroyer/iris/commit/2f321c4a04134f4597e029c40478523fc57e2a2f))
* **panel:** consumo de salientes, solicitud sin confirmar y agente_salio (seguimiento de E1b) ([#193](https://github.com/HCDestroyer/iris/issues/193)) ([1c431a8](https://github.com/HCDestroyer/iris/commit/1c431a829e20bc097e533cc0366e87741b792c47))
* **panel:** llamadas salientes de WhatsApp en el panel (voz E1b) ([#189](https://github.com/HCDestroyer/iris/issues/189)) ([2f46fde](https://github.com/HCDestroyer/iris/commit/2f46fdee2e7613bcbb8e2c04cb6f6d9ccde524ac))


### Correcciones

* **mensajeria:** seguimiento de voz E1b: colgar la llamada reservada, solicitud sin confirmar y consumo ([#191](https://github.com/HCDestroyer/iris/issues/191)) ([e9980eb](https://github.com/HCDestroyer/iris/commit/e9980eb9773dc223822bb17003a720fd734cdcc5))

## [0.26.0](https://github.com/HCDestroyer/iris/compare/v0.25.0...v0.26.0) (2026-11-17)


### Funcionalidades

* **mensajeria:** seguimiento de voz E1: reserva por navegador y señales del cliente ([#186](https://github.com/HCDestroyer/iris/issues/186)) ([4a76991](https://github.com/HCDestroyer/iris/commit/4a76991579c6329e39dce892fa5e8077dd67ccdc))
* **mensajeria:** voz E1, llamadas entrantes de WhatsApp contestadas en el panel ([#183](https://github.com/HCDestroyer/iris/issues/183)) ([8ed9a4a](https://github.com/HCDestroyer/iris/commit/8ed9a4a6fd7998caec26a2b97a59af85740c27b6))
* **panel:** llamadas «En pruebas» y salida segura al cerrar sesión ([#188](https://github.com/HCDestroyer/iris/issues/188)) ([43da5c0](https://github.com/HCDestroyer/iris/commit/43da5c03b68901604e261cb41d3c723ff4b51750))
* **panel:** voz E1, personas contestan llamadas de WhatsApp en el panel ([#184](https://github.com/HCDestroyer/iris/issues/184)) ([5088555](https://github.com/HCDestroyer/iris/commit/5088555f2d411820d2f60a0ce8b145c39a98d4b8))

## [0.25.0](https://github.com/HCDestroyer/iris/compare/v0.24.0...v0.25.0) (2026-11-17)


### Funcionalidades

* **notificaciones:** correo del sistema configurable desde el panel ([#179](https://github.com/HCDestroyer/iris/issues/179)) ([b5dce51](https://github.com/HCDestroyer/iris/commit/b5dce515def17ed3543d4682c140f6e1934cfb16))
* **panel:** correo del sistema configurable desde el panel ([#178](https://github.com/HCDestroyer/iris/issues/178)) ([f0b7735](https://github.com/HCDestroyer/iris/commit/f0b7735013a800cf819d3721a60d745178662148))


### Correcciones

* **mensajeria:** el tope de verificación de identidad se cuenta por cliente ([#182](https://github.com/HCDestroyer/iris/issues/182)) ([aff95ad](https://github.com/HCDestroyer/iris/commit/aff95ad63788aa53cd8d85e5644a006f89caeda2))

## [0.24.0](https://github.com/HCDestroyer/iris/compare/v0.23.0...v0.24.0) (2026-11-16)


### Funcionalidades

* **mensajeria:** el asistente agenda una visita técnica (agendar_visita) ([#174](https://github.com/HCDestroyer/iris/issues/174)) ([f04811d](https://github.com/HCDestroyer/iris/commit/f04811d7f0afcc4c753f5b1e0cd8d7a98fd4c838))
* **panel:** el asistente agenda visitas ([#176](https://github.com/HCDestroyer/iris/issues/176)) ([8532a0f](https://github.com/HCDestroyer/iris/commit/8532a0f7d6566c8ccc050a1c67a7c116f811ebe5))


### Correcciones

* **panel:** la relectura de identidad no deja «verificada» fija ni se queda colgada ([#173](https://github.com/HCDestroyer/iris/issues/173)) ([564d40a](https://github.com/HCDestroyer/iris/commit/564d40ae1d3f2784e4d2943b13305dc34b89ddda))

## [0.23.0](https://github.com/HCDestroyer/iris/compare/v0.22.0...v0.23.0) (2026-11-16)


### Funcionalidades

* **integracion:** contrato 0.7.1 con Argos (A24) ([#171](https://github.com/HCDestroyer/iris/issues/171)) ([3d9e1c9](https://github.com/HCDestroyer/iris/commit/3d9e1c9de5de5416b3dd668206f1f5017ea38da2))
* **mensajeria:** el asistente atiende solo (fase 3b) ([#163](https://github.com/HCDestroyer/iris/issues/163)) ([963fc96](https://github.com/HCDestroyer/iris/commit/963fc96fa5499fe850eb42bb199c121ab4869ee5))
* **mensajeria:** seguimiento de la fase 3b para el panel ([#170](https://github.com/HCDestroyer/iris/issues/170)) ([24e1fa0](https://github.com/HCDestroyer/iris/commit/24e1fa05005496ccdf009121f12799d719772969))
* **panel:** el asistente atiende solo (fase 3b) ([#168](https://github.com/HCDestroyer/iris/issues/168)) ([6043190](https://github.com/HCDestroyer/iris/commit/6043190362a67139047383872d6377e7bf72c84b))

## [0.22.0](https://github.com/HCDestroyer/iris/compare/v0.21.0...v0.22.0) (2026-11-16)


### Funcionalidades

* **mensajeria:** aprobar y rechazar boletas desde Iris y vínculo con Argos (B3, contrato 0.7.0) ([#160](https://github.com/HCDestroyer/iris/issues/160)) ([9192a04](https://github.com/HCDestroyer/iris/commit/9192a04fb71f8663f867f8eef0c147a4bbd8ff8f))
* **mensajeria:** asistente autónomo y categorías de mensajes (fase 3) ([#159](https://github.com/HCDestroyer/iris/issues/159)) ([6a9171c](https://github.com/HCDestroyer/iris/commit/6a9171cbcf9b22ceb075f514fb4fff9dfc94dd84))
* **panel:** asistente autónomo, categorías y aprobación de boletas (fase 3) ([#161](https://github.com/HCDestroyer/iris/issues/161)) ([37f1d17](https://github.com/HCDestroyer/iris/commit/37f1d176ea154d53c0759243a116c461dd7daef0))


### Correcciones

* **mensajeria:** filtro del motivo de rechazo por lista blanca y limpieza de B3 ([#165](https://github.com/HCDestroyer/iris/issues/165)) ([6935c27](https://github.com/HCDestroyer/iris/commit/6935c275d5225971d2cba3f0d35615acefa36da0))

## [0.21.0](https://github.com/HCDestroyer/iris/compare/v0.20.0...v0.21.0) (2026-11-10)


### Funcionalidades

* **mensajeria:** aviso de tope, saldo en sugerencias y diagnóstico del conector de Argos (2.1) ([#155](https://github.com/HCDestroyer/iris/issues/155)) ([c36b677](https://github.com/HCDestroyer/iris/commit/c36b677a5c815772f401132dd1812f9bde5e6673))
* **panel:** avisos del tope, saldo en sugerencias y diagnóstico del conector de Argos (2.1) ([#154](https://github.com/HCDestroyer/iris/issues/154)) ([2a69f4a](https://github.com/HCDestroyer/iris/commit/2a69f4a4959e931a7f5273e8ae9613d5862c78a7))

## [0.20.0](https://github.com/HCDestroyer/iris/compare/v0.19.0...v0.20.0) (2026-11-09)


### Funcionalidades

* **mensajeria:** asistente de IA que sugiere respuestas (fase 2) ([#151](https://github.com/HCDestroyer/iris/issues/151)) ([39bcc71](https://github.com/HCDestroyer/iris/commit/39bcc71e0c338e04b190aaeea22c49c7e37020db))
* **panel:** asistente de IA en la bandeja y sus ajustes (fase 2) ([#152](https://github.com/HCDestroyer/iris/issues/152)) ([d1ca8d7](https://github.com/HCDestroyer/iris/commit/d1ca8d7c10835ff74320cf7e491e783b9e1a625c))

## [0.19.0](https://github.com/HCDestroyer/iris/compare/v0.18.0...v0.19.0) (2026-11-08)


### Funcionalidades

* **mensajeria:** conexión con Meta, WhatsApp por QR (coexistencia) y préstamo de números entre empresas, con su panel ([#145](https://github.com/HCDestroyer/iris/issues/145), incluye [#144](https://github.com/HCDestroyer/iris/issues/144)) ([e0841fb](https://github.com/HCDestroyer/iris/commit/e0841fb901b41a2def9429fae62779a406298854))
* **mensajeria:** probar conexión y estado de los números de WhatsApp ([#141](https://github.com/HCDestroyer/iris/issues/141)) ([d2adcdc](https://github.com/HCDestroyer/iris/commit/d2adcdcdbcf96a68ae618ea2fcf1b5c7ca665b40))
* **panel:** agregar números de WhatsApp, credenciales y guía para conectar Meta ([#143](https://github.com/HCDestroyer/iris/issues/143)) ([ccb0ee0](https://github.com/HCDestroyer/iris/commit/ccb0ee0fe175dc350a9f9f342a79159c3b5f0e5a))
* **panel:** chat flotante y manuales de inicio para ISP (WISP y FTTH) ([#142](https://github.com/HCDestroyer/iris/issues/142)) ([e47f250](https://github.com/HCDestroyer/iris/commit/e47f25018902fb786de44e97d37bcb7b989feb4f))


### Correcciones

* **movil:** cambiar la contraseña temporal en la app, salida en pantallas de bloqueo y chat sobre el teclado ([#147](https://github.com/HCDestroyer/iris/issues/147)) ([6ef779d](https://github.com/HCDestroyer/iris/commit/6ef779d4f370b1965d1a3bea15b6424f15ef97cb))

## [0.18.0](https://github.com/HCDestroyer/iris/compare/v0.17.0...v0.18.0) (2026-11-07)


### Funcionalidades

* **mensajeria:** chat del equipo para el panel — menciones, miembros de orden y solo lectura ([#138](https://github.com/HCDestroyer/iris/issues/138)) ([dc59528](https://github.com/HCDestroyer/iris/commit/dc59528c45de4ea42cc26f9dd17a3b863526d97b))
* **panel:** chat del equipo — panel lateral, página Equipo y pestaña en la orden ([#139](https://github.com/HCDestroyer/iris/issues/139)) ([92fb696](https://github.com/HCDestroyer/iris/commit/92fb696999bbabb718b61f9c98f479cde38fb998))

## [0.17.0](https://github.com/HCDestroyer/iris/compare/v0.16.0...v0.17.0) (2026-11-06)


### Funcionalidades

* **mensajeria:** horarios, fuera de horario y biblioteca de manuales ([#127](https://github.com/HCDestroyer/iris/issues/127)) ([000a2f1](https://github.com/HCDestroyer/iris/commit/000a2f1559ccfd062ddf1f10d243814db96905ed))
* **mensajeria:** varios números por empresa, conversaciones con clientes, colas y asignación ([#126](https://github.com/HCDestroyer/iris/issues/126)) ([427b177](https://github.com/HCDestroyer/iris/commit/427b1774dc08538768769252b0feca6e1d277c65))
* **movil, sync:** chat del equipo en tiempo real en la app ([#132](https://github.com/HCDestroyer/iris/issues/132)) ([711aa05](https://github.com/HCDestroyer/iris/commit/711aa05afc39cf17c05ca6ab4b4b3c07d8c6c994))
* **movil:** notificaciones push en la app con preferencias y no molestar ([#136](https://github.com/HCDestroyer/iris/issues/136)) ([23a55a1](https://github.com/HCDestroyer/iris/commit/23a55a18b1c6d87d9e31b28fc0277a2d1dc7f23e))
* **notificaciones:** push a la app por FCM con preferencias y no molestar ([#134](https://github.com/HCDestroyer/iris/issues/134)) ([0bc7fd4](https://github.com/HCDestroyer/iris/commit/0bc7fd40911df9eb6034d32d8e27bfa2652d274f))
* **panel:** bandeja 1.1 — supervisores, nueva conversación, pasar, disponibilidad y bot ([#135](https://github.com/HCDestroyer/iris/issues/135)) ([8991bef](https://github.com/HCDestroyer/iris/commit/8991befdec333f22322fb7dacddf6698c4f1bd60))
* **panel:** bandeja de conversaciones con clientes ([#128](https://github.com/HCDestroyer/iris/issues/128)) ([905c9b4](https://github.com/HCDestroyer/iris/commit/905c9b4b1be06440fd5c7501e757c6f44840dfb9))
* **panel:** números de WhatsApp, horarios y biblioteca de manuales ([#129](https://github.com/HCDestroyer/iris/issues/129)) ([af6626b](https://github.com/HCDestroyer/iris/commit/af6626b7b6342bdf0ec66029d31cf19e7ae512c2))


### Correcciones

* **sync, movil, campo:** nota sin versión, teclado en Android, campos con icono y login opción B (0.17.0) ([#131](https://github.com/HCDestroyer/iris/issues/131)) ([31f4e1c](https://github.com/HCDestroyer/iris/commit/31f4e1cc3777c88944184cf75e4623dcb19f4453))

## [0.16.0](https://github.com/HCDestroyer/iris/compare/v0.15.0...v0.16.0) (2026-11-06)


### Funcionalidades

* **agenda, campo:** tarea propia y tomar órdenes libres ([#118](https://github.com/HCDestroyer/iris/issues/118)) ([e56d345](https://github.com/HCDestroyer/iris/commit/e56d34562dfda5f38d753994ee210575527aaba2))
* **campo, movil:** acciones de la orden y notas editables ([#122](https://github.com/HCDestroyer/iris/issues/122)) ([ea1d2c8](https://github.com/HCDestroyer/iris/commit/ea1d2c8a5daf476034765c0e3930d16a244f4738))
* **campo, movil:** chat interno del equipo, encabezado con indicadores e isla nueva ([#116](https://github.com/HCDestroyer/iris/issues/116)) ([22262b6](https://github.com/HCDestroyer/iris/commit/22262b67660ec7c80e1efeed8b77eca544e61420))
* **campo, movil:** selector de materiales con búsqueda y cantidad ([#121](https://github.com/HCDestroyer/iris/issues/121)) ([1e04511](https://github.com/HCDestroyer/iris/commit/1e04511ebc8bceb5036f96c62523358e2102e2f4))
* **integracion, panel:** bodega de Argos por nombre ([#120](https://github.com/HCDestroyer/iris/issues/120)) ([9148f23](https://github.com/HCDestroyer/iris/commit/9148f23e571684d390337d9129853599a44ee023))
* **movil, campo:** Yo con apariencia, cambio de contraseña y dos pasos ([#117](https://github.com/HCDestroyer/iris/issues/117)) ([761434f](https://github.com/HCDestroyer/iris/commit/761434f1ded624bb02e8a48a60519b2910fb5e92))
* **ui:** toda la web con HeroUI — Select, fecha y hora, selector de cliente, Switch y NumberField ([#119](https://github.com/HCDestroyer/iris/issues/119)) ([8083ed1](https://github.com/HCDestroyer/iris/commit/8083ed1ad6ac6c6f8625b34395b57905ba3c35a2))


### Correcciones

* **campo:** lecturas de Agenda, Por recibir y Mi bodega que no se quedan en «Sin señal» ([#124](https://github.com/HCDestroyer/iris/issues/124)) ([ece8c71](https://github.com/HCDestroyer/iris/commit/ece8c711c458a403928ef965f60139178b09b335))
* **panel:** esperar el campo antes de elegir una sugerencia en e2e ([#125](https://github.com/HCDestroyer/iris/issues/125)) ([8685b07](https://github.com/HCDestroyer/iris/commit/8685b078575ac7f706a66de7614aea3a764b4233))

## [0.15.0](https://github.com/HCDestroyer/iris/compare/v0.14.0...v0.15.0) (2026-11-05)


### Funcionalidades

* **mensajeria:** chat interno del equipo, servidor (fase 1) ([#110](https://github.com/HCDestroyer/iris/issues/110)) ([697f8e9](https://github.com/HCDestroyer/iris/commit/697f8e91714bb18837b318858a6cf981121e8676))


### Correcciones

* **campo, movil:** avisos bajo la barra del teléfono, «Guardar y seguir» y encabezado nativo visible ([#114](https://github.com/HCDestroyer/iris/issues/114)) ([7cb1284](https://github.com/HCDestroyer/iris/commit/7cb12848785b8b5fe6e73079ca01023161f0528a))

## [0.14.0](https://github.com/HCDestroyer/iris/compare/v0.13.0...v0.14.0) (2026-11-05)


### Funcionalidades

* **campo, movil:** login nuevo del técnico (propuesta C, un solo paso) ([#112](https://github.com/HCDestroyer/iris/issues/112)) ([14e4d46](https://github.com/HCDestroyer/iris/commit/14e4d46e2136420095857faed1354d8b583ee318))
* **integracion:** contrato Iris ↔ ArgosISP 0.6.2 (receptor_argos y canje sin receptor rechazado) ([#106](https://github.com/HCDestroyer/iris/issues/106)) ([9d5aa63](https://github.com/HCDestroyer/iris/commit/9d5aa63fb08066e399679b9d978053fd91b99041))
* **integracion:** contrato Iris ↔ ArgosISP 0.6.3 (revocar canje fallido y reconectar sin corte) ([#109](https://github.com/HCDestroyer/iris/issues/109)) ([77f1059](https://github.com/HCDestroyer/iris/commit/77f105963481401085fa46f5c22ed0f630d99702))


### Correcciones

* **campo, movil:** errores reportados por el PM en la app del técnico ([#111](https://github.com/HCDestroyer/iris/issues/111)) ([5cd2540](https://github.com/HCDestroyer/iris/commit/5cd25405d145d5056ddd315b211cb46361b10622))

## [0.13.0](https://github.com/HCDestroyer/iris/compare/v0.12.0...v0.13.0) (2026-11-05)


### Funcionalidades

* **mensajeria:** servicio de mensajería de Iris, fase 1 (B1, contrato 0.6.1 §6) ([#104](https://github.com/HCDestroyer/iris/issues/104)) ([08fb671](https://github.com/HCDestroyer/iris/commit/08fb671db924a1772d01a3e613f4df03912eb626))

## [0.12.0](https://github.com/HCDestroyer/iris/compare/v0.11.0...v0.12.0) (2026-11-05)


### Funcionalidades

* **campo, movil:** diseño «combinada» de la app del técnico (PWA y nativa) ([#100](https://github.com/HCDestroyer/iris/issues/100)) ([8b6fcef](https://github.com/HCDestroyer/iris/commit/8b6fcef7046b74d503323f0666d1b06f90b8315d))
* **panel:** nuevo diseño del panel: estructura, Inicio, tickets, agenda del mes y mapa ([#101](https://github.com/HCDestroyer/iris/issues/101)) ([ce14aac](https://github.com/HCDestroyer/iris/commit/ce14aac8ebd431606083ea8d7799896ae419dee4))

## [0.11.0](https://github.com/HCDestroyer/iris/compare/v0.10.0...v0.11.0) (2026-11-05)


### Funcionalidades

* **ui:** componentes reales de HeroUI v3 en @iris/ui y fondos sólidos en todo lo flotante ([#97](https://github.com/HCDestroyer/iris/issues/97)) ([ce4d87d](https://github.com/HCDestroyer/iris/commit/ce4d87d494fa93ff16ce67e9234566b3f15c306b))

## [0.10.0](https://github.com/HCDestroyer/iris/compare/v0.9.0...v0.10.0) (2026-11-05)


### Funcionalidades

* **campo:** escáner de serie y MAC por campo, con recuadro y elección entre varios códigos (web y app nativa) ([#94](https://github.com/HCDestroyer/iris/issues/94)) ([77ad9db](https://github.com/HCDestroyer/iris/commit/77ad9dbc2fd04ce21a825e78c6a35376f1cf1b22))

## [0.9.0](https://github.com/HCDestroyer/iris/compare/v0.8.0...v0.9.0) (2026-11-04)


### Funcionalidades

* **movil:** fase 5, parte 1 — pantallas de la fase 4 en la app nativa con la lógica separada de la vista ([#91](https://github.com/HCDestroyer/iris/issues/91)) ([ce4f731](https://github.com/HCDestroyer/iris/commit/ce4f731fdbfad805f1fb7d008947f2a63cddcc73))
* **movil:** fase 5, parte 2 — capa visual de la app nativa con HeroUI Native ([#93](https://github.com/HCDestroyer/iris/issues/93)) ([92e03b2](https://github.com/HCDestroyer/iris/commit/92e03b2b64f74f9474d67fdfacdba05dfa206845))

## [0.8.0](https://github.com/HCDestroyer/iris/compare/v0.7.0...v0.8.0) (2026-10-31)


### Funcionalidades

* **campo:** fase 4 HeroUI — pasos, firma y cierre al final, barra discreta, «Por recibir» y «Mi bodega» ([#89](https://github.com/HCDestroyer/iris/issues/89)) ([3367e74](https://github.com/HCDestroyer/iris/commit/3367e74e9f87c8fe29b4e6ea1a09b8414cafd6ce))

## [0.7.0](https://github.com/HCDestroyer/iris/compare/v0.6.0...v0.7.0) (2026-10-31)


### Funcionalidades

* **campo:** datosArgosCambiados en el detalle de la orden y aplicar/descartar datos de Argos ([#87](https://github.com/HCDestroyer/iris/issues/87)) ([b2b31c2](https://github.com/HCDestroyer/iris/commit/b2b31c292ae3ecf77acf6f93dbb3d695552aef8e))
* **panel:** fichas con pestañas, acciones en panel lateral y Argos 0.5.0 en el panel, fase 3 ([#86](https://github.com/HCDestroyer/iris/issues/86)) ([99b7aec](https://github.com/HCDestroyer/iris/commit/99b7aec0179f4c0df8cfcd9b7e71a8714fd205e4))

## [0.6.0](https://github.com/HCDestroyer/iris/compare/v0.5.0...v0.6.0) (2026-10-31)


### Funcionalidades

* **integracion:** contrato Argos 0.5.0 (versión, vínculo técnico ↔ Argos, cierre con técnico y webhooks nuevos) ([#81](https://github.com/HCDestroyer/iris/issues/81)) ([8cad8c1](https://github.com/HCDestroyer/iris/commit/8cad8c18eb153a583744bd2f9987550bbfe299b9))
* **integracion:** recepción de traslados con firma desde campo, mi bodega y teléfonos (contrato Argos 0.5.x, parte B) ([#83](https://github.com/HCDestroyer/iris/issues/83)) ([15efa32](https://github.com/HCDestroyer/iris/commit/15efa326b175b99d8a4b8269953106d9f5b808bd))
* **panel:** formularios en pantalla propia con HeroUI, fase 2 ([#84](https://github.com/HCDestroyer/iris/issues/84)) ([89fb992](https://github.com/HCDestroyer/iris/commit/89fb99227ce6d2f21e912dbb8d30de05b9516d17))

## [0.5.0](https://github.com/HCDestroyer/iris/compare/v0.4.0...v0.5.0) (2026-10-31)


### Funcionalidades

* **panel:** navegación con HeroUI, fase 1 (menú agrupado, migas, Ctrl+K, avisos y barra inferior) ([#80](https://github.com/HCDestroyer/iris/issues/80)) ([dcd3dd6](https://github.com/HCDestroyer/iris/commit/dcd3dd6a463a2c00c311b311737a313077bbcfc9))
* **ui:** HeroUI v3 con la identidad Horus, fase 0 (base) ([#77](https://github.com/HCDestroyer/iris/issues/77)) ([4526716](https://github.com/HCDestroyer/iris/commit/45267169eeacbd26bfbc76d5603befc6f7bab943))

## [0.4.0](https://github.com/HCDestroyer/iris/compare/v0.3.0...v0.4.0) (2026-10-31)


### Funcionalidades

* **panel:** crear, editar y desactivar usuarios, sus empresas y crear el usuario desde «Nuevo técnico» ([#75](https://github.com/HCDestroyer/iris/issues/75)) ([9362005](https://github.com/HCDestroyer/iris/commit/9362005dd360142e11855fbb98293608b982d087))

## [0.3.0](https://github.com/HCDestroyer/iris/compare/v0.2.0...v0.3.0) (2026-10-31)


### Funcionalidades

* **campo:** crear orden y asignar desde el ticket, igualar asignación y propuesta de resolver al cerrar ([#69](https://github.com/HCDestroyer/iris/issues/69)) ([f7a7d06](https://github.com/HCDestroyer/iris/commit/f7a7d064b3de61c353835a6cd9df73215aedaf95))
* **infra:** instalador de producción (install.sh / irisctl) y paquete en cada release ([#66](https://github.com/HCDestroyer/iris/issues/66)) ([a2b426d](https://github.com/HCDestroyer/iris/commit/a2b426d3e165ebe6e92204e4d6ad81e3462a3731))
* **integracion:** conectar con Argos con un botón (contrato 0.4.0 §1.4) y panel/API por separado ([#68](https://github.com/HCDestroyer/iris/issues/68)) ([4fe365a](https://github.com/HCDestroyer/iris/commit/4fe365a46d1f75332936864f321a4475f8e45174))
* **integracion:** contrato ArgosISP 0.3.1, servicio y router eliminados, 409 de negocio y alcance del canje ([#60](https://github.com/HCDestroyer/iris/issues/60)) ([b87dd4d](https://github.com/HCDestroyer/iris/commit/b87dd4df9ff2cb87fc6eb816cb8f20bc19031112))
* **nucleo:** historial de accesos, actividad de la app de campo y roles y permisos ([#71](https://github.com/HCDestroyer/iris/issues/71)) ([87ce483](https://github.com/HCDestroyer/iris/commit/87ce483db0bb5b65d974810451e46889bbc1ccc6))
* **panel:** agenda en calendario y pantallas de técnicos, cuadrillas y zonas ([#72](https://github.com/HCDestroyer/iris/issues/72)) ([fd22c8a](https://github.com/HCDestroyer/iris/commit/fd22c8a49037fb1e8f3dc61cbf73f63e8c4544cc))
* **web:** selector de cliente, comercial sin scrolls y patrón de modales con validación ([#73](https://github.com/HCDestroyer/iris/issues/73)) ([36b88b6](https://github.com/HCDestroyer/iris/commit/36b88b6683f0d796ff28f94ba45fbb13474a362b))


### Correcciones

* **infra:** certificados de Mailpit compatibles con OpenSSL 1.1.1 ([#65](https://github.com/HCDestroyer/iris/issues/65)) ([59e6070](https://github.com/HCDestroyer/iris/commit/59e60708132f3998de5fae133e22c4de3befff1d))
* **integracion:** datos de Argos coherentes y aislados por empresa ([#70](https://github.com/HCDestroyer/iris/issues/70)) ([57f8aa8](https://github.com/HCDestroyer/iris/commit/57f8aa83f4a7597479bc5a08b949a3de1048439d))
* **movil:** la firma del APK no falla en silencio por el resumen del certificado ([#64](https://github.com/HCDestroyer/iris/issues/64)) ([828eaa7](https://github.com/HCDestroyer/iris/commit/828eaa75dd42108a644db740750073e92ac13b3a))

## [0.2.0](https://github.com/HCDestroyer/iris/compare/v0.1.0...v0.2.0) (2026-10-30)


### Funcionalidades

* **nucleo:** autologin desde Argos («Ver en Iris») con vinculación de usuarios ([#56](https://github.com/HCDestroyer/iris/issues/56)) ([cd14a24](https://github.com/HCDestroyer/iris/commit/cd14a24fbe361aab460ceae79f0a9381d40bf085))
* **nucleo:** descartar la vinculación SSO y liberar la idempotencia ante rechazos de autorización ([#58](https://github.com/HCDestroyer/iris/issues/58)) ([fca23b9](https://github.com/HCDestroyer/iris/commit/fca23b90216f25450975d56c6f4d1bcfe8042867))
* **panel:** entrada desde Argos, re-autenticación, cuentas vinculadas y conectores ([#57](https://github.com/HCDestroyer/iris/issues/57)) ([7171be9](https://github.com/HCDestroyer/iris/commit/7171be970c3a6f0ae3709f4e66af90c66ac5f2c4))


### Correcciones

* **integracion:** conector Argos según el contrato, con canje solo a orígenes conocidos ([#50](https://github.com/HCDestroyer/iris/issues/50)) ([cd9bbe7](https://github.com/HCDestroyer/iris/commit/cd9bbe79a840168cc580a71742d87f2d65b3cc01))
* **integracion:** empresa del cliente de Argos según sus servicios ([#52](https://github.com/HCDestroyer/iris/issues/52)) ([ab21e27](https://github.com/HCDestroyer/iris/commit/ab21e27207b53a48a615325ba60d6c6c9eb92d74))
* **integracion:** lista de orígenes siempre obligatoria y reconexión sin cortar la integración ([#54](https://github.com/HCDestroyer/iris/issues/54)) ([0faf0cb](https://github.com/HCDestroyer/iris/commit/0faf0cb43230b712fbf94cb9db0c11c9cbc5dd61))

## [0.1.0](https://github.com/HCDestroyer/iris/compare/v0.1.0...v0.1.0) (2026-10-29)


### Funcionalidades

* **agenda:** agenda con citas y ventana, posiciones en vivo y pendientes de la Fase 2 (I2 · Fase 3.1) ([#20](https://github.com/HCDestroyer/iris/issues/20)) ([40f9b7d](https://github.com/HCDestroyer/iris/commit/40f9b7d23900e73c0e9b1da0383e7fdc2e29168a))
* **agenda:** ruta del día con OSRM, publicación y reasignación en caliente (I2 · Fase 3.2) ([#22](https://github.com/HCDestroyer/iris/issues/22)) ([6437a97](https://github.com/HCDestroyer/iris/commit/6437a97d3c3bf86be1160b329304b1c4858f3edb))
* **campo:** I2 · Fase 2 (punto 1): órdenes de trabajo y API de sincronización de la app de campo ([#15](https://github.com/HCDestroyer/iris/issues/15)) ([26acf9f](https://github.com/HCDestroyer/iris/commit/26acf9f59940103fd18c9f29e62115e96fefd671))
* **campo:** I4 · Fase 2 (tarea 2): app de campo /campo (PWA sin conexión) ([#17](https://github.com/HCDestroyer/iris/issues/17)) ([52cba5a](https://github.com/HCDestroyer/iris/commit/52cba5adb312cefaed30f804aa705e23c6a5ea6f))
* **campo:** plantilla común solo explícita y GET /plantillas paginado ([#35](https://github.com/HCDestroyer/iris/issues/35)) ([0dee37c](https://github.com/HCDestroyer/iris/commit/0dee37ca0bfbdbfe7be00cc1cd94dce609229711))
* **campo:** plantillas de formularios con versiones, varios formularios por orden y pausa de tareas (I2) ([#29](https://github.com/HCDestroyer/iris/issues/29)) ([d80537c](https://github.com/HCDestroyer/iris/commit/d80537cd95bb28f7b55235b598cf34cca88dcc3d))
* **campo:** ubicación en vivo del técnico y «en camino» en la app de campo (I4 · Fase 3.3) ([#23](https://github.com/HCDestroyer/iris/issues/23)) ([196583d](https://github.com/HCDestroyer/iris/commit/196583d40c9ef47f3ec0c45b11225f48064447ca))
* **campo:** ubicación según el turno de la agenda (I4) ([#26](https://github.com/HCDestroyer/iris/issues/26)) ([17fa9d1](https://github.com/HCDestroyer/iris/commit/17fa9d1899fc277e001abbf1ff3c81a54fc4283b))
* **comercial:** prospectos, factibilidad, cotización, contrato con firma y ganar (I2 · Fase 4.1) ([#28](https://github.com/HCDestroyer/iris/issues/28)) ([f393dbc](https://github.com/HCDestroyer/iris/commit/f393dbce393386837a0b2c953ff365ea81009835))
* **infra:** I5 · Fase 0: monorepo, docker-compose, CI y release ([#1](https://github.com/HCDestroyer/iris/issues/1)) ([a91edbc](https://github.com/HCDestroyer/iris/commit/a91edbc31c0ccd0b20d6e1096356e4ff24677841))
* **infra:** Playwright en CI, imágenes de producción, compose completo y respaldos cifrados (I5 · tareas 2–5) ([#18](https://github.com/HCDestroyer/iris/issues/18)) ([b1e3c6c](https://github.com/HCDestroyer/iris/commit/b1e3c6c4adc51b4e5ab19b04e3331882543bfb66))
* **infra:** pruebas de carga con k6 ([#42](https://github.com/HCDestroyer/iris/issues/42)) ([39f99f5](https://github.com/HCDestroyer/iris/commit/39f99f5bb60bccac97f1e26a2956a61e3737ad46))
* **integracion:** I1 · Fase 1 (punto 2): conector Argos de lectura y empresa activa ([#6](https://github.com/HCDestroyer/iris/issues/6)) ([e9955a5](https://github.com/HCDestroyer/iris/commit/e9955a5df8a501382c50c1594eaaf307f5fa38bc))
* **integracion:** I1 · Fase 1 (punto 4b): conector Horus, portal del cliente y roles de integración ([#9](https://github.com/HCDestroyer/iris/issues/9)) ([7219874](https://github.com/HCDestroyer/iris/commit/7219874bbf57e873bf463691bd1ad4da7c168876))
* **integracion:** respuesta guardada, cuerpos con referencias verificadas y 409 de negocio en la cola de pendientes (I1) ([#32](https://github.com/HCDestroyer/iris/issues/32)) ([d1183ac](https://github.com/HCDestroyer/iris/commit/d1183acdb860c97be3ff10a2a2f52a8ec3af70ec))
* **movil:** APK de Android compilado y firmado en GitHub Actions ([#49](https://github.com/HCDestroyer/iris/issues/49)) ([f9bcfe3](https://github.com/HCDestroyer/iris/commit/f9bcfe3dbd28b44de86a8a36402ca5d0760b7796))
* **movil:** app de campo nativa con Expo ([#39](https://github.com/HCDestroyer/iris/issues/39)) ([6317278](https://github.com/HCDestroyer/iris/commit/6317278d92f31c2e4193a697eb33626a6b1bf2e8))
* **nucleo:** contadores de reiniciar-mfa, purgas y hash_formato sin DEFAULT ([#37](https://github.com/HCDestroyer/iris/issues/37)) ([f2bb904](https://github.com/HCDestroyer/iris/commit/f2bb9047663673407676228cafb19e7aa08be238))
* **nucleo:** I1 · Fase 0 (tareas 1–3): núcleo de la API, casos de uso auditados e identidad ([#3](https://github.com/HCDestroyer/iris/issues/3)) ([e7b4ae1](https://github.com/HCDestroyer/iris/commit/e7b4ae15a6d51a03383d310257f3da5891d1bffe))
* **nucleo:** I1 · Fase 2: adjuntos con subida reanudable y cola de pendientes hacia Argos ([#14](https://github.com/HCDestroyer/iris/issues/14)) ([a3d2373](https://github.com/HCDestroyer/iris/commit/a3d2373c6437cb842bf7e97e0b8f1e3738ed8f06))
* **nucleo:** rotar la clave de cifrado, reiniciar MFA con contraseña temporal e iris salud (I1) ([#21](https://github.com/HCDestroyer/iris/issues/21)) ([a7e7c22](https://github.com/HCDestroyer/iris/commit/a7e7c2200ffc968dcc31730f5e67e249ae46af3e))
* **nucleo:** rutas con secreto enmascaradas en el log de acceso ([#43](https://github.com/HCDestroyer/iris/issues/43)) ([0c8a214](https://github.com/HCDestroyer/iris/commit/0c8a214c1799b8b05f904f22c905918140ec4877))
* **reportes:** SLA, resolución, órdenes por técnico, primera visita y reincidencias ([#38](https://github.com/HCDestroyer/iris/issues/38)) ([7a8c954](https://github.com/HCDestroyer/iris/commit/7a8c95460ae9f0721909097024d3685c171ff38f))
* **soporte:** encuesta de satisfacción y reporte de satisfacción ([#41](https://github.com/HCDestroyer/iris/issues/41)) ([e1538df](https://github.com/HCDestroyer/iris/commit/e1538df714eb10631c2e909d35257c238805ed9a))
* **soporte:** I2 · Fase 1 (punto 1): tickets y SLA ([#5](https://github.com/HCDestroyer/iris/issues/5)) ([cab7245](https://github.com/HCDestroyer/iris/commit/cab7245e7a55c0ce3f40a5b58fdafbac5f68bc61))
* **soporte:** I2 · Fase 1 (punto 4a): entrada de tickets por correo (IMAP) y respuesta por SMTP ([#8](https://github.com/HCDestroyer/iris/issues/8)) ([4701888](https://github.com/HCDestroyer/iris/commit/47018889fb3699daa684d419912096f9cd1df992))
* **soporte:** I2 · Fase 1 (punto 4c): tickets desde Horus e incidentes maestros, y acciones del cliente en el portal ([#11](https://github.com/HCDestroyer/iris/issues/11)) ([74d7ca6](https://github.com/HCDestroyer/iris/commit/74d7ca6848dee419807bab4b483222c906cfdba3))
* **sync:** I4 · Fase 2 (tarea 1): motor de sincronización sin conexión @iris/sync ([#13](https://github.com/HCDestroyer/iris/issues/13)) ([254cb0c](https://github.com/HCDestroyer/iris/commit/254cb0cc8614f9260cbb7d0164defc39420ce1c2))
* **web:** agenda y despacho con calendario, arrastrar y soltar, mapa en vivo y ruta propuesta (I3 · Fase 3.4) ([#24](https://github.com/HCDestroyer/iris/issues/24)) ([400536d](https://github.com/HCDestroyer/iris/commit/400536d78ac36be671d1674c6528ae88e69b95de))
* **web:** cambio de contraseña, MFA propio y reinicio de MFA en Usuarios (I3) ([#27](https://github.com/HCDestroyer/iris/issues/27)) ([dc2808f](https://github.com/HCDestroyer/iris/commit/dc2808f079ee5d61bd5295db360fe5c2e7020c2c))
* **web:** editor de plantillas, formularios de la orden y tareas pausadas en el panel (I3) ([#33](https://github.com/HCDestroyer/iris/issues/33)) ([2631986](https://github.com/HCDestroyer/iris/commit/26319869f75b7122439a0bda6004afb98b815997))
* **web:** encuesta pública, tarjeta en el panel, lista y reporte de satisfacción ([#46](https://github.com/HCDestroyer/iris/issues/46)) ([b6b65e2](https://github.com/HCDestroyer/iris/commit/b6b65e2dd8082555e37ae7fd1a20f18e8c895756))
* **web:** formularios y pausa en la app de campo, sin señal ([#34](https://github.com/HCDestroyer/iris/issues/34)) ([a62bb25](https://github.com/HCDestroyer/iris/commit/a62bb2546a1ede0e651c6569b43d085e2625b3cb))
* **web:** I3 · Fase 0 (tareas 1–2): panel con identidad Horus, inicio de sesión con MFA y menú por permisos ([#4](https://github.com/HCDestroyer/iris/issues/4)) ([818ff8e](https://github.com/HCDestroyer/iris/commit/818ff8ea1db4e3406a34c3e3abe3975cd0d98063))
* **web:** I3 · Fase 1 (punto 3): bandeja y detalle de tickets, alta rápida y empresa activa en el panel ([#7](https://github.com/HCDestroyer/iris/issues/7)) ([91b2841](https://github.com/HCDestroyer/iris/commit/91b28419e5d9deb20b9cfa1709e9a7282d9a66c0))
* **web:** I3 · Fase 1 (tarea 7): portal de soporte del cliente en /soporte ([#12](https://github.com/HCDestroyer/iris/issues/12)) ([1f0d6b6](https://github.com/HCDestroyer/iris/commit/1f0d6b69b3019d014f5676ae1d2b8a1c29488363))
* **web:** I3 · Fase 1: buzones de correo, «Ver en Argos/Horus» y contacto sin verificar en el panel ([#10](https://github.com/HCDestroyer/iris/issues/10)) ([bf20db3](https://github.com/HCDestroyer/iris/commit/bf20db3a462518c7362e0c78bf269d1dd9b10591))
* **web:** I3 · Fase 2 (tarea 4): tablero y detalle de órdenes con evidencias y pendientes en Argos ([#16](https://github.com/HCDestroyer/iris/issues/16)) ([dacd361](https://github.com/HCDestroyer/iris/commit/dacd361118a7a55ecd04f82337a453aa6e10a873))
* **web:** panel comercial con embudo, mapa de cobertura, cotización, contrato y ganar (I3 · Fase 4.2) ([#31](https://github.com/HCDestroyer/iris/issues/31)) ([d823bb9](https://github.com/HCDestroyer/iris/commit/d823bb94ce1e18b9ccf3f2fc4920a23ac8ecf1d4))
* **web:** pantallas de reportes en el panel ([#40](https://github.com/HCDestroyer/iris/issues/40)) ([806f41b](https://github.com/HCDestroyer/iris/commit/806f41b9a183568cb242ee99526b3dddd075647f))
* **web:** plantillas con cursor y «Cargar más» en la lista y en «Agregar formulario» ([#36](https://github.com/HCDestroyer/iris/issues/36)) ([562452c](https://github.com/HCDestroyer/iris/commit/562452c159acc4da41534ba1499ce8d5642c482e))


### Correcciones

* **nucleo:** guardar el User-Agent de login, MFA y canje del portal ([#44](https://github.com/HCDestroyer/iris/issues/44)) ([36de2ce](https://github.com/HCDestroyer/iris/commit/36de2cef63e6912d7e2529d89d1f1a07c60235a7))
* **nucleo:** idempotencia con HMAC, purga periódica y GET /usuarios/{id} (I1) ([#30](https://github.com/HCDestroyer/iris/issues/30)) ([5ce722e](https://github.com/HCDestroyer/iris/commit/5ce722e40d8897bebe1e4dd173b604b5d0c99b56))
* **nucleo:** IP real del cliente detrás del panel, confiando solo en la IP fija del panel ([#47](https://github.com/HCDestroyer/iris/issues/47)) ([efef180](https://github.com/HCDestroyer/iris/commit/efef180c4583104945718fc73fcbb77d46e00980))


### Rendimiento

* **soporte:** cron de SLA por índices y búsqueda de tickets con trigramas ([#45](https://github.com/HCDestroyer/iris/issues/45)) ([067c4cf](https://github.com/HCDestroyer/iris/commit/067c4cf850dbc82695280c2bcc7c94d5b53a2755))
