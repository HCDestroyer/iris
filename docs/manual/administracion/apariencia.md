# Apariencia

## Para qué sirve

Elegir el color de Iris, el modo con que abre (claro, oscuro o el del sistema) y la marca que ve la gente al entrar: el nombre, el eslogan, el logo y el fondo del inicio de sesión. Es la misma para toda la instalación.

## Cómo se usa

1. En **Administración**, abre **Apariencia**.
2. En **Color**, elige uno de los 7 temas. Todos se leen bien en claro y en oscuro.
3. En **Modo predeterminado**, elige con qué modo abre Iris quien todavía no eligió uno.
4. Escribe el **Nombre de la marca** y, si quieres, un **Eslogan**.
5. En **Inicio de sesión**, sube el **Logo** (PNG o SVG, hasta 512 KB) y el **Fondo** (PNG, JPEG, WebP o SVG, hasta 1,5 MB).
6. Mira la **Vista previa**: así queda el inicio de sesión, en claro y en oscuro.
7. Pulsa **Guardar**. Si te arrepientes antes, **Descartar** vuelve a lo guardado.

## Qué significa cada estado

- **Sube al guardar:** elegiste un archivo, pero todavía no se guardó.
- **Sin logo: se ve el de Iris.** El inicio de sesión muestra el logo de Iris.
- **Ya está de fábrica:** índigo, modo del sistema y la marca Iris, sin logo ni fondo.

## Preguntas frecuentes

**¿Puedo poner cualquier color?**
No. Solo los 7 temas: así el texto siempre se lee bien sobre los botones.

**Elegí oscuro, pero alguien ve Iris en claro.**
El modo predeterminado es solo el inicial. Lo que cada persona elige en su cuenta o en su navegador manda.

**Subí un SVG y se ve distinto.**
Iris limpia el SVG al subirlo: quita scripts, enlaces e imágenes incrustadas. Guárdalo como SVG simple.

**¿Cómo vuelvo a como estaba?**
En **Restablecer**, pulsa **Restablecer de fábrica** y confirma.

## Permisos necesarios

- Ver: `apariencia.ver`. Cambiar el color, el modo y la marca: `apariencia.editar`.
- Logo: `apariencia.subir_logo` y `apariencia.quitar_logo`. Fondo: `apariencia.subir_fondo` y `apariencia.quitar_fondo`.
- Restablecer de fábrica: `apariencia.restablecer` (**Administrador**).
