# @iris/ui

Componentes compartidos de Iris sobre **HeroUI v3** (React Aria + Tailwind 4) con la identidad
Horus «vidrio y luz». Fuente TS sin build: la app lo transpila (`transpilePackages: ["@iris/ui"]`).
Las pantallas importan de aquí, nunca de `@heroui/react`. Decisiones, mapa de componentes y plan
por fases: [`docs/ui/guia.md`](../../docs/ui/guia.md).

## Estilos y tema

```css
@import "tailwindcss";
@import "@iris/ui/estilos.css";
@source "../../../packages/ui/src";   /* ruta relativa al CSS de la app */
```

`estilos.css` importa, en este orden:

1. `@heroui/styles`, con los componentes y su tema por defecto;
2. `horus-tokens.css`, copia exacta de `docs/marca/horus-tokens.css` (una prueba lo verifica; si
   cambia la marca, copia también `src/marca/logo-mark.svg`);
3. `tema-heroui.css`, que apunta cada variable de HeroUI a un token `--hx-*`, sin colores nuevos:
    - `accent` y `focus` → teal;
    - `success`, `warning` y `danger` → los de Horus;
    - `surface` → tarjeta casi sólida;
    - `overlay` → capa flotante **sólida** (modales, hojas, popovers, menús, globos y avisos
      emergentes): `--hx-card` en claro y `--hx-bg-elevated` en oscuro, con borde y sombra, sin
      desenfoque; `backdrop` → telón oscurecido de toda capa modal;
    - radios: 6 px en controles y 14 px en tarjetas y capas.

Utilidades:

- de HeroUI: `bg-background`, `text-foreground`, `text-muted` (texto atenuado), `bg-default`,
  `bg-surface`, `bg-background-secondary` (el fondo tenue; antes `bg-muted`), `success`, `warning`,
  `danger`, `border-border`;
- de Iris: `text-muted-foreground`, `text-dimmed`, `bg-elevated`, `bg-card`,
  `bg-primary`/`text-primary-foreground`, `info`, `error`, `rounded-card`, `shadow-glow`.

Materiales: `glass-material` (solo la barra lateral y la superior), `surface-card` (contenido) y
`app-aura` (fondo).

El tema oscuro va por la clase `.dark` en `<html>` (next-themes) o por `[data-theme="dark"]`, con la
variante `dark:`. La variante de Iris reemplaza la de HeroUI, que también seguía
`prefers-color-scheme`.

## Componentes

Mismos nombres y props de siempre; por dentro, los componentes de HeroUI v3 (el mapa completo y
lo que no se usa, con su motivo, está en [`docs/ui/guia.md`](../../docs/ui/guia.md#mapa-de-componentes)):

- `Boton`: `Button` de HeroUI: primario con halo, secundario, contorno, fantasma, peligro y enlace;
  `title`, `role`, `aria-invalid`, `aria-keyshortcuts` y el arrastre nativo pasan directo al
  `<button>` (`render`); `asChild` con `Ranura`. Como todo `Button` de React Aria, el clic no
  sigue subiendo a los padres. `esBotonAria(elemento)` dice si un hijo se conecta solo a un
  disparador (menú, popover, globo).
- `HojaFija`: hoja inferior fija y no modal sobre un mapa en el teléfono (asa para ampliarla); desde 1024 px, la
  columna de al lado.
- `Entrada`, `Campo`: HeroUI `Input`.
- `AreaTexto`, `CampoArea`: `TextArea`.
- `Etiqueta`: `Label`.
- `Selector`, `CampoSelector`: `Select` de HeroUI (botón + lista en un popover). Se escriben con
  `<option>` como un `<select>` y sirven con `register` o con `value` + `onChange(e)`: el `ref` va a
  un input oculto con el `name` (`control-nativo.tsx`), así `reset` y `setValue` mueven la opción.
  El botón lleva `data-valor` con el valor elegido. Una `Etiqueta htmlFor` de afuera también lo
  nombra.
- `Dialogo*`: `Modal` (`Modal.Backdrop`, `Modal.Container`, `Modal.Dialog`), panel sólido sobre
  telón oscurecido; en el teléfono sube desde abajo. `DialogoConfirmar`: `AlertDialog`.
  `DialogoContenido cerrable={false}` no se cierra con Escape ni tocando fuera, y no tiene «X»
  (`DialogoPie`).
- `Hoja*`: `Drawer`, siempre con telón (`fondo="transparente"` ya no lo quita).
- `MenuDesplegable*`: `Dropdown` (`Dropdown.Popover`, `Dropdown.Menu`, `Dropdown.Item`,
  `Separator`); `MenuEnLinea`: `Menu`.
- `PanelEmergente`: `Popover`. `Globo`: `Tooltip`.
- `Tarjeta*`: `Card` y sus partes (`TarjetaTitulo` es un `<h2>`).
- `Aviso`: `Alert`, con tono + icono + título + acción (p. ej. «Reintentar») y fondo tintado opaco.
- `InsigniaEstado`: `Chip` suave, con icono + texto + color.
- `Tabla*`: `Table` + `Table.ScrollContainer` con una `<table>` semántica.
- `EstadoVacio`: `EmptyState`. `Esqueleto`: `Skeleton`. `Cargando`: `Spinner`.
- `GrupoSegmentado`: `ToggleButtonGroup` (radiogroup). `GrupoOpciones`: `RadioGroup`.
- `Casilla`: `Checkbox`, que sirve con `register` (el `ref` va al `<input>` real y la marca sigue a
  `:checked`).
- `PaletaBusqueda`: `Modal` + `Kbd`.

Siguen como estaban: `LogoIris`, `MarcaIris` y `cn`.

Nuevos (fases 1 a 3). Ya en el panel (fase 1): `Migas`, `ProveedorRutas`, avisos emergentes,
`Globo`, `PaletaBusqueda` y `MenuEnLinea`; los demás llegan con las fases 2 y 3:

- `Pestanas`: HeroUI `Tabs`. Las pestañas pueden tener `href`, para fichas con URL; controladas
  con `seleccionada`/`alCambiar` (la pestaña en `?pestana=`). Si la elegida no está, abre la primera.
- `PanelProtegido`: acción en un panel lateral a la derecha (una `Hoja`, sobre telón oscurecido),
  con la misma protección de cambios que `DialogoProtegido`; por dentro, `DialogoPie` y
  `DialogoCerrar`. `HojaContenido` acepta `descripcion` (y `fondo`, que ya no cambia nada).
- `ProveedorAvisosEmergentes` + `avisar` / `useAvisoEmergente` / `cerrarAviso`: HeroUI `Toast`, en una
  cola fuera de React. Duran 5 s, u 8 s si llevan «Deshacer». `className` permite moverlos (el
  panel los pone arriba en el teléfono). **Nunca tapan las acciones de la página:** las piezas con
  `data-avisos-evitar` (`AccionFija`, `PanelBarraAccion`, `BarraNavegacion`, la cápsula de
  `IslaDinamica`, `BarraGuardar`, `TarjetaPie` y `FranjaFicha`) se miden mientras hay avisos y la
  región se corre lo justo (`avisos-sin-tapar.ts`; un pie propio lleva el mismo atributo). HeroUI anuncia cada aviso como `alertdialog` no modal: en
  las pruebas, las confirmaciones se buscan sin contarlos (`confirmacion(page)` en
  `apps/web/e2e/ayudas.ts`).
- `Migas`: `Breadcrumbs` dentro de `<nav aria-label="Ruta de navegación">`. La última miga es la
  pantalla actual. En el teléfono solo queda el enlace a la anterior («‹ Órdenes»), y la actual
  sigue para lectores de pantalla.
- `ProveedorRutas`: el `RouterProvider` de React Aria. Va en el layout con `navegar={router.push}`.
- `SelectorFecha`, `SelectorRangoFechas`: `DatePicker` / `DateRangePicker`. Valores `AAAA-MM-DD`,
  formato `es-GT`, y `hoyEnGuatemala()` para «hoy».
- `CampoFecha`, `CampoHora`: `DatePicker` y `TimeField` (24 h) con la forma de un input
  (`{...register()}` o `value` + `onChange(e)`). Valores `AAAA-MM-DD` y `HH:MM`, hora local de
  Guatemala; la pantalla los pasa a UTC al enviar.
- `Autocompletar`: `ComboBox`. Filtra en el navegador, o busca en el servidor con `alBuscar`
  (texto controlado, `cargando`, `sinResultados`, `cabeceraLista` y opciones con `contenido`
  propio; salir del campo no borra lo escrito).
- `ListaOpciones`: `ListBox` para elegir una tarjeta entre pocas (el servicio de un cliente).
- `Interruptor`: `Switch` (encendido/apagado), con `register` como `Casilla`.
- `CampoNumero`: `NumberField` para cantidades y montos; el valor del formulario es el texto del
  número.
- `CampoBusqueda`: `SearchField` con la lupa y la «X» de Lucide.
- `AvatarUsuario`, `inicialesDe`: `Avatar` con las iniciales.
- `Globo`: `Tooltip`. Usa al hijo como disparador (`Focusable`).
- `PanelEmergente`: `Popover`, un diálogo no modal junto a su disparador.
- `PaletaBusqueda`: el buscador global (Ctrl/⌘ + K), con el `Autocomplete` de React Aria. El foco
  queda en el campo y las flechas recorren los resultados por secciones (foco virtual); Enter elige.
  Debajo muestra el estado («Buscando…», errores con «Reintentar»). Quien lo usa decide qué buscar.
- `MenuEnLinea`: las mismas opciones de `MenuDesplegable`, siempre a la vista (p. ej. la cuenta en
  «Más» del teléfono), con `role="menu"`.
- `BarraGuardar`: pie fijo con «Cancelar» y «Guardar», con el área segura del teléfono.
- `FormularioPagina` + `SeccionFormulario`: formulario en pantalla propia, con título (que nombra
  al `<form>`), secciones, barra y migas propias opcionales (en el panel las pone el layout). Al
  salir con cambios sin guardar (enlaces, «Cancelar», «Atrás» o recargar) pregunta antes, con
  `useProteccionSalida`; la protección sigue mientras se envía, por si el envío falla.

App de campo: `Camara` (botón que abre la cámara del teléfono con `<input type="file"
capture>`, oculto pero enfocable), `LienzoFirma` (firma con el dedo por pointer events, tinta del
tema en pantalla) con `trazosASvg` (≤ 200 000 caracteres, el tope de la API) y `trazosAPng`
(negro sobre transparente), y `VisorEscaner` (cámara trasera a pantalla completa, oscurecida
salvo un recuadro con esquinas teal; encabezado «Escaneando: …» con su ayuda, «Detectados: N»,
linterna si la pista la admite (`torch`), «Escribir a mano» y «Cerrar»). El visor entrega cada
cuadro con todos sus códigos y su geometría (`BarcodeDetector` nativo con `boundingBox`; si no
existe, ZXing cargado bajo demanda, sin posición) y no decide nada: qué cuenta, la ventana y la
lista de candidatos son de `@iris/sync/campo` (`SesionEscaneo`). Sin cámara o sin permiso explica
y deja escribir a mano. No tienen equivalente en HeroUI: siguen igual, con los tokens del tema. Tonos: `neutral | info |
success | warning | error` (nunca `primary` como estado). Íconos solo de Lucide.

## Formularios en modales (`formulario-modal.tsx`)

Solo para acciones cortas (1 a 3 campos); los formularios largos van en `FormularioPagina`.

Patrón obligatorio para todo formulario en un diálogo del panel (pedido del PM: «los modales
deben alertar si no hay selección o impedir guardar»). No depende de react-hook-form: la app le
pasa `isDirty`, lo que falta y `setError`.

- **`DialogoProtegido`**: reemplaza a `Dialogo` (controlado: `open` + `onOpenChange`). Si hay
  cambios sin guardar, Escape, tocar fuera, la X o un «Cancelar» envuelto en `DialogoCerrar`
  piden «¿Descartar los cambios?» antes de cerrar. Cerrar por código (tras guardar) no pregunta.
  Los cambios llegan por `sucio` (cuando el formulario vive en el mismo componente que el
  diálogo) o con **`useCambiosSinGuardar(form.formState.isDirty)`** desde un formulario hijo.
  `ocupado` (o el segundo argumento del hook, `isSubmitting`) impide cerrar o descartar mientras
  se envía.
- **`BotonEnviar`**: `type="submit"`, deshabilitado mientras `enviando` o mientras `faltan` tenga
  selecciones obligatorias (`["el técnico"]` → «Falta elegir el técnico para guardar.», o
  `motivo` propio), con el mensaje visible junto al botón y enlazado por `aria-describedby`. El
  campo lleva además su `ayuda`/`error` («Elige el formulario que llenará el técnico»).
- **`DialogoConfirmar`** (`AlertDialog` de HeroUI / React Aria): confirmación de acciones destructivas (`peligro`:
  desactivar, quitar, descartar). Foco inicial en «Cancelar»; no se cierra tocando fuera; con
  `alConfirmar` asíncrono deshabilita los botones mientras corre.
- **`asignarErrores(errors, campos, setError)`**: pone cada `errors[]` del `problem+json` en su
  campo (`body.lineas[0].precio` → `lineas.0.precio`, `campoDelFormulario`) y devuelve los que no
  tienen campo; **`ErrorFormulario`** los muestra en el modal (`role="alert"`) con título y detalle.
- Botón `variante="peligro"` para la acción destructiva.

```tsx
<DialogoProtegido open={abierto} onOpenChange={setAbierto} sucio={form.formState.isDirty} ocupado={form.formState.isSubmitting}>
    <DialogoContenido titulo="Asignar técnico">
        <form noValidate onSubmit={form.handleSubmit(guardar)} className="grid gap-4">
            <CampoSelector etiqueta="Técnico" ayuda={sinTecnico ? "Elige quién hará la visita." : undefined} {...form.register("tecnicoId")}>…</CampoSelector>
            {error ? <ErrorFormulario titulo="No se pudo asignar" detalle={detalle} errores={restantes} /> : null}
            <DialogoPie>
                <DialogoCerrar asChild><Boton variante="contorno">Cancelar</Boton></DialogoCerrar>
                <BotonEnviar faltan={sinTecnico ? ["el técnico"] : []} enviando={form.formState.isSubmitting} textoEnviando="Asignando…">Asignar</BotonEnviar>
            </DialogoPie>
        </form>
    </DialogoContenido>
</DialogoProtegido>
```

En el panel, `erroresACampos` (`apps/web/lib/formularios.ts`) usa `asignarErrores` y
`mensajeDeError` agrega al detalle los `errors[]` que no quedaron en un campo.

No emite ni consume eventos.

## Dependencias (motivo)

- `@heroui/react` + `@heroui/styles` (3.2.6, fijas): librería de componentes aprobada por el PM.
  Da los estilos y el tema por variables, y los componentes que faltaban: pestañas, avisos
  emergentes, fechas, autocompletar, migas, tooltip y popover. 3.2.6 es la estable más nueva con al
  menos dos semanas de publicada (3.2.7 salió el 28 oct 2026).
- `react-aria-components`, `react-aria`, `@react-aria/ssr`, `@react-aria/utils` e
  `@internationalized/date`: dependencias *peer* de HeroUI, en las versiones con que se probó
  3.2.6. Además, los diálogos, menús, tooltip y popover las usan directamente para conservar el
  comportamiento de antes. `@internationalized/date` maneja las fechas de calendario de los
  selectores.
- Se quitaron `radix-ui` y `class-variance-authority`: ya no hacen falta.
- `pnpm-workspace.yaml` corta `@react-types/color` → `@react-spectrum/color` / `@react-spectrum/provider`
  (solo tipos; traían React Spectrum entero y una segunda copia de React Aria) y fija
  `react-stately` 3.50.0: queda una sola versión de `react-aria`, `react-aria-components` y
  `react-stately`.

- `@zxing/browser` + `@zxing/library`: respaldo del escáner de serie/MAC donde no hay
  `BarcodeDetector` (Safari en iPhone, Firefox). Import dinámico: solo se descarga al escanear.
