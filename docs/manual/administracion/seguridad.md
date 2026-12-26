# Seguridad

## Para qué sirve

Decidir si quienes administran Iris deben entrar con la verificación en dos pasos: además de la contraseña, un código de 6 dígitos de una app de autenticación del teléfono. Vale para toda la instalación (todas las empresas) y muestra cuántos administradores todavía no la tienen.

## Cómo se usa

1. Activa primero tu propia verificación en dos pasos: menú de tu cuenta › **Verificación en dos pasos**.
2. En **Ajustes**, grupo **Equipo y accesos**, abre **Seguridad**.
3. Enciende **Exigir la verificación en dos pasos a los administradores**.
4. Pulsa **Guardar**. Un aviso confirma lo que quedó.

Desde ese momento, un administrador sin la verificación que entra con su contraseña ve la pantalla **Activa la verificación en dos pasos** y no puede hacer otra cosa hasta activarla (o cerrar sesión). Si ya tenía una sesión abierta, la próxima pantalla que abra lo lleva ahí.

## Qué significa cada estado

- **Todos los administradores tienen la verificación en dos pasos:** nadie queda detenido al encenderlo.
- **N administradores todavía no tienen la verificación en dos pasos:** con el ajuste encendido, se les pedirá activarla la próxima vez que entren con su contraseña.
- **La verificación en dos pasos no está disponible en este servidor:** falta la clave de cifrado del servidor. Nadie puede activarla y no se exige aunque el ajuste esté encendido.

## Preguntas frecuentes

**¿Quién cuenta como administrador?**
Quien tiene algún permiso de administración (usuarios, roles, tokens, integraciones, buzones, apariencia…) o trabaja en todas las empresas. A los demás usuarios no les cambia nada.

**¿Afecta a los tokens de API o a Argos?**
No. Los tokens no entran con contraseña. Desde Argos («Ver en Iris») ya se pedía la verificación en dos pasos a los administradores.

**Me sale «Primero activa tu verificación en dos pasos».**
Si la exigieras sin tenerla, tu propia sesión quedaría limitada a activarla. Actívala en tu cuenta y vuelve a intentarlo.

**¿Por qué viene encendido en una instalación nueva y apagado en la mía?**
Las instalaciones nuevas lo traen encendido desde el primer inicio de sesión. En las que ya existían quedó apagado para no detener a nadie en medio de su trabajo: enciéndelo cuando tus administradores la tengan.

**Un administrador perdió su teléfono.**
Otro administrador puede reiniciar su verificación desde **Usuarios** (ficha del usuario › **Reiniciar MFA**). Al volver a entrar tendrá que activarla de nuevo.

**Alguien quedó bloqueado por códigos incorrectos.**
Después de 10 códigos incorrectos en 24 horas, Iris bloquea la verificación de esa cuenta un rato (15 minutos la primera vez, cada vez más, hasta 24 horas). Si fue la persona y no un intento de robo, **Reiniciar MFA** desde **Usuarios** libera el bloqueo: entra con la contraseña temporal y activa la verificación otra vez. Si no fue ella, cambia también su contraseña.

**Muchos no pueden entrar y la salud del sistema dice «IP de los clientes».**
Iris ve a todos con la misma IP (la del proxy del servidor) y no puede frenar los intentos por persona. Pide a quien administra el servidor que configure la IP real (guía de instalación, «Real client IP»).

## Permisos necesarios

- Ver: `seguridad.ver`. Cambiar: `seguridad.configurar` (**Administrador**). En los dos casos, trabajando en todas las empresas.
