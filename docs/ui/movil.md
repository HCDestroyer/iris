# Identidad de la app de Android (`apps/movil`)

La app del técnico lleva la misma identidad que el panel web rediseñado (estilo Argos): índigo
`#4F46E5` (`#818CF8` en oscuro, con texto `#0B0F1A` encima), estados con ícono + texto + color, un
solo campo destacado, la acción principal fija abajo y modo claro y oscuro. Todo sale de un solo
lugar, `apps/movil/src/tema/tokens.ts`, copia de `docs/marca/iris-tokens.css` (una prueba lo
compara: `prueba/tema.test.ts`). Las pantallas no llevan colores, radios ni duraciones sueltas.

## Auditoría (12 dic 2026)

Capturas «antes» y «después» de la salida web de Expo (react-native-web) a 390 × 844, claro y
oscuro: Hoy, la orden, el checklist, materiales, cierre, «Por enviar», «Yo», entrar, el kit de
componentes, sin señal, la hoja «Conexión y envíos» y la hoja de pausa. No son del APK: la letra y
la sombra cambian un poco en el teléfono.

| Qué se vio | Por qué estaba mal | Qué cambia |
| --- | --- | --- |
| La acción principal («Empezar trabajo», «Entrar», «Guardar») en azul marino; en oscuro, casi blanca | El panel usa índigo; el técnico veía otra marca | `tinta` es índigo sólido (`primario`), lo elegido es índigo suave (`primarioSuave` + `primarioTexto`), como `.campo-app` del panel |
| En oscuro el lienzo (`#121828`) era más claro que las tarjetas (`#0B0F1A`) | Invertido respecto del panel | Lienzo `--iris-fondo`, tarjetas `--iris-tarjeta`, relleno `--iris-relleno` |
| Avisos con el fondo al 10 % transparente: sobre un fondo claro, en oscuro, el detalle no se leía | El color dependía de lo que hubiera detrás | Fondo opaco `--iris-*-fondo`, borde del tono al 30 %, título e ícono en el tono, detalle en el color del texto; ícono por defecto si la pantalla no pasa uno |
| Insignias en oscuro con el tono 400 | El panel usa el tono 300 (`--iris-*-insignia`) | Fondo del estado + texto de insignia |
| Bordes de campo `#E6E8F0` (1,2:1) | No llega a 3:1 (WCAG 1.4.11) | `bordeCampo` (3,1:1 en claro y oscuro); al enfocar, 2 px índigo; con error, 2 px rojo y el error debajo con ícono; deshabilitado con relleno gris y texto tenue, sin opacidad |
| La etiqueta de cada punto del checklist salía dos veces | Un dato una sola vez por pantalla | `ocultarEtiqueta` en `Campo` y `Opciones` (el nombre accesible se queda) |
| Hoja «Conexión y envíos» con una tarjeta dentro de la hoja | Contenedor anidado, márgenes dobles | Secciones separadas por una línea (`Seccion`), sin caja |
| La hoja aparecía con el deslizamiento fijo del sistema y sin asa | No se podía arrastrar; no respetaba «Reducir movimiento» | Hoja propia con telón que se funde, subida suave, asa y arrastrar para cerrar |
| Radios de 6 px en botones y campos, 28 px en tarjetas | El panel usa 10 y 22 | `RADIO.control` 10, `RADIO.tarjeta` 22, avisos 14, píldora 999 |
| Rueda girando o «Cargando tus órdenes…» al bajar | No dice qué viene | Esqueletos (`EsqueletoFilas`, el `Skeleton` de HeroUI) en Hoy y en la orden |
| «Sin señal» sin nada por enviar en ámbar | Ámbar es «hay que actuar»; sin señal se sigue trabajando | Gris (sin conexión); ámbar solo con algo por enviar |
| El logo, un cuadro índigo plano | La marca lleva degradado | Degradado `#4F46E5 → #4338CA → #0E7490` con los arcos blancos |
| Paso actual y pasos listos con el mismo índigo suave | El actual no se distinguía | El paso actual en índigo sólido (lo único destacado) |

## Tokens

| Grupo | Nombres | Notas |
| --- | --- | --- |
| Color | `CLARO`, `OSCURO` (`Colores`) y `coloresCampo()` | Todos opacos; los de estado: `tono`, `fondoTono`, `bordeTono`, `insignia` |
| Mapa | `coloresMapa()` | Lo que va encima de las calles: las paradas, siempre con los tonos claros y borde blanco; el recorrido, índigo del tema |
| Espacios | `ESPACIO` xxs 2 · xs 4 · s 8 · m 12 · l 16 · xl 24 · xxl 32 | Margen lateral 16; entre bloques 16; dentro de una tarjeta 12 |
| Radios | `RADIO` control 10 · aviso 14 · tarjeta / hoja / isla 22 · píldora 999 | |
| Letra | `TIPO` título 24/700 · subtítulo 18/600 · cuerpo 15 · etiqueta 14/600 · pequeño 13 · sección 12/700 | Crece con la letra del teléfono hasta 1,6× |
| Movimiento | `MOVIMIENTO` pulsación 120 · rápido 150 · normal 200 · lento 250 ms | `useMovimiento()`: con «Reducir movimiento» no hay animación |
| Controles | `ALTO_CONTROL` 48 px | Botones, campos y opciones; zona táctil mínima 44 |

## Colores de estado

| Estado | Tono | Ícono | Uso |
| --- | --- | --- | --- |
| Éxito | `success` (verde) | `CircleCheck` | Todo enviado, paso listo, orden cerrada |
| Aviso | `warning` (ámbar) | `TriangleAlert` | Por enviar, faltan puntos, ruta cambiada, sin señal con pendientes |
| Error | `error` (rojo) | `TriangleAlert` / `CircleAlert` | No se pudo enviar, falta para cerrar, error de un campo (siempre con «Reintentar» si se puede) |
| Información | `info` (celeste, nunca el índigo) | `Info` | En sitio, avisos neutros de despacho |
| Sin conexión | `neutral` (gris) | `CloudOff` | Sin señal y nada por enviar: se sigue trabajando |
| Sincronizando | `marca` (índigo suave) | `ArrowUp` + número | La nube late suave mientras envía |

Todos pasan 4,5:1 (texto) y 3:1 (bordes) en claro y oscuro; la prueba `contraste AA` lo comprueba.

## Componentes

- **`Campo`**: etiqueta encima, 48 px, borde `bordeCampo`; foco en 2 px índigo; error debajo con
  ícono; ayuda debajo en texto tenue; deshabilitado legible. `ocultarEtiqueta` cuando la etiqueta
  ya se ve.
- **`Opciones`**: la elegida con borde índigo de 2 px, fondo índigo suave, el punto del radio y
  `selected`.
- **`Aviso`** e **`Insignia`**: ícono + texto + color, fondos opacos.
- **`Dialogo`** (hoja inferior): solo para acciones cortas (1 a 3 campos) o para mirar algo sin
  dejar la vista; nunca una encima de otra. Telón `--iris-telon` que se funde en 200 ms, hoja que sube
  en 250 ms y baja en 150 ms, asa, arrastrar hacia abajo para cerrar (96 px o soltar rápido, con
  resorte si no llega), tocar el telón cierra, «Atrás» y «X» siguen; con cambios sin guardar
  pregunta antes. Los formularios largos van en su vista (los pasos de la orden).
- **`EsqueletoFilas`** / **`Esqueleto`**: la forma de lo que viene, con un solo nombre para el lector.
- **`Seccion`**: separa con una línea dentro de una tarjeta o una hoja.
- **Aviso emergente** (`AvisoEmergente`, `Toast` de HeroUI): entra desde arriba, se desliza para
  cerrarlo; el ícono en el color del estado.

## Llamar al cliente (dic 2026)

«Llamar por la empresa» y «Llamar desde mi celular», como la app del navegador (maqueta aprobada,
pantallas 23 a 36) y con los mismos textos (`@iris/sync/campo`, `telefono.ts`):

- **Hoja «Llamar a…»** (`Dialogo`): el número elegido con `Opciones` (contacto en sitio, móvil,
  principal; con uno solo, la fila sin radios), «Llamar por la empresa» en índigo (`tinta`) con
  «El cliente ve el número de la empresa · queda en la orden» debajo y «Llamar desde mi celular» de
  contorno. Si no se ofrece por la empresa, el aviso ámbar dice por qué y el celular pasa a índigo.
- **Explicación del micrófono** (`Dialogo`) antes del permiso del sistema, con «Mejor desde mi celular».
- **La llamada a pantalla completa** (`PantallaLlamadaCompleta`, `src/componentes/llamada.tsx`):
  iniciales en un círculo índigo suave con un anillo que late mientras suena (quieto con «Reducir
  movimiento»), nombre, número, estado con ícono + texto («Llamando…», «Sonando…»), la duración en
  cifras de ancho fijo y la píldora con el número de la orden. Abajo `ControlLlamada` de 64 px
  (Silenciar, Altavoz, Teclado; el elegido en índigo suave con `selected`) y «Colgar» en rojo. El
  teclado (`TecladoTelefono`) son 12 teclas de 64 px con su nombre para el lector. El «Atrás» de
  Android no cuelga.
- **Aviso de la orden** después de intentar: ícono + texto + color, con «Reintentar» o «Llamar otra
  vez» y «Desde mi celular»; el del micrófono suma «Abrir ajustes».
- **Indicador del encabezado:** el botón del teléfono con un punto verde (se puede llamar por la
  empresa) o gris; abre la hoja «Teléfono» con la extensión y el consumo de datos.
- **Tarjeta «Llamadas»** de la orden, separadas por `Seccion`, con las directas que esperan señal.

## Recibir llamadas (17 dic 2026)

Maqueta: capturas a 390 px en claro y oscuro (pantallas 1 a 4: entrante sobre el bloqueo, aviso arriba con
el teléfono en uso, al contestar y «Yo › Llamadas»).

- **«Llamada de la empresa»** (`PantallaEntrante`, `PantallaLlamadaCompleta`): la píldora informativa
  «Llamada de la empresa», las iniciales con el anillo que late (quieto silenciado o con «Reducir
  movimiento»), el nombre o el número, el número legible (`+502 5555 1234`) y «A tu extensión N».
  Abajo «Silenciar timbre» (`ControlLlamada`, queda elegido y deshabilitado al silenciar) y la fila
  «Rechazar» (rojo, `peligro`) · «Contestar» (verde, `exito`, con el texto del primario encima). El
  «Atrás» de Android no la rechaza.
- **Al contestar:** la pantalla de la llamada de siempre con la píldora «Llamada recibida» (informativa,
  en vez del número de la orden) y «Conectando…» hasta que corre la duración.
- **La notificación del sistema** (fuera de la app): la de llamada de Android con «Rechazar», «Contestar» y
  «Silenciar»; con el teléfono bloqueado, la app a pantalla completa.
- **«Yo» › «Llamadas»:** `FilaInterruptor` «Recibir llamadas en este teléfono» («Extensión N · también con
  la app cerrada»), la insignia del estado (ícono + texto + color: verde «Disponible · suena aquí», celeste
  «Suena en el navegador», ámbar «Activa las notificaciones» o «Tu extensión no está disponible», gris
  «Conectando…» o «No recibes llamadas») con su explicación debajo y, si falta en Android 14, el aviso ámbar
  «Falta un permiso» con «Permitir».

## Animaciones

Solo donde ayudan, cortas y apagadas con «Reducir movimiento» (también las de HeroUI:
`animation: "disable-all"`):

- Entrada de cada vista: se funde en 200 ms.
- Hoja: telón y subida (arriba).
- Nube de sincronización: un pequeño salto al cambiar de estado y un latido suave mientras envía.
- Pulsación de botones y tarjetas: la de HeroUI (`PressableFeedback`).
- Avisos emergentes: los de HeroUI.

## Indicadores

- **Conexión** (nube del encabezado): en línea (check verde discreto), sin conexión (nube tachada
  gris), por enviar N (número ámbar), enviando (flecha índigo que late), error (rojo, con
  «Reintentar» / «Enviar ahora» en la hoja).
- **Pasos**: «Paso N de M» y «N de 4 pasos listos» con la barra por pasos; el paso actual en índigo
  sólido.
- **Estado de la orden**: insignia con ícono + texto + color.
- **Carga**: esqueletos en las listas y la ficha; la rueda solo para abrir la app o una acción en curso.

## Textos del técnico: sin nombres de sistemas internos

Regla del PM (dic. 2026): «el indicador de qué hace cada sistema con otros no lo debe saber el
técnico». En la app (pantallas, avisos, ayudas, errores, avisos emergentes, indicadores de envío y
notificaciones push) no aparecen Argos, Horus, SmartOLT, «conector», «aprovisionamiento» ni «Iris»
como sistema que recibe o manda. Se dice qué le pasa a su trabajo y qué hacer (se reintenta solo,
espera o avisa a tu supervisor). Los textos son los mismos que en la app del navegador; la tabla
«antes → después» y el detalle están en `docs/ui/guia.md`, «Textos del técnico». Lo vigila
`prueba/textos-tecnico.test.ts` (literales y JSX de `src/`, con su lista `EXCEPCIONES`).
