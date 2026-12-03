# Salud del sistema

## Para qué sirve

Ver de un vistazo si Iris está funcionando bien en tu servidor: la API, la base de datos, las colas de trabajos, los procesos programados, los respaldos y el propio servidor (procesador, memoria y disco).

## Cómo se usa

1. Toca el botón **Sistema** (el ícono de actividad, arriba a la derecha). Si tiene un punto **ámbar**, algo anda mal; si es **rojo**, algo importante está caído. Sin punto, todo está bien.
2. Revisa los grupos: **Núcleo**, **Colas y eventos**, **Servicios**, **Procesos** y **Servidor**.
3. Cada fila dice qué pasa, cuánto tardó en responder y desde cuándo está así.
4. Usa **Revisar ahora** para volver a revisar. La página también se revisa sola cada minuto.

## Qué significa cada estado

- **Bien:** funciona normal.
- **Con problemas:** funciona, pero algo pasó un límite (por ejemplo, el disco pasó el 80 % o un respaldo tiene más de 26 horas).
- **Caído:** no responde o pasó el límite rojo (por ejemplo, el disco pasó el 95 % o no hay respaldos en 72 horas).
- **Sin datos:** no se pudo revisar o no está configurado. No cambia el estado general.

El estado general es **Caído** si se cae la API, la base de datos o Redis; **Con problemas** si cualquier otra parte tiene problemas.

## Preguntas frecuentes

**¿Dónde está el estado de Argos y Horus?**
En **Administración › Integraciones**, con el estado de cada conector.

**Dice que no hay respaldos.**
Pide a quien administra el servidor que corra `irisctl backup` o que programe los respaldos.

## Permisos necesarios

- Ver: `sistema.ver_salud` (**Administrador**) y operar en todas las empresas. Sin eso, el botón **Sistema** no aparece.
