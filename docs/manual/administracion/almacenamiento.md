# Almacenamiento

## Para qué sirve

Saber cuánto espacio ocupa Iris y cuánto crece: los discos del servidor, los adjuntos (fotos, firmas y documentos), la base de datos y Redis.

## Cómo se usa

1. En **Administración**, abre **Almacenamiento** (o toca **Almacenamiento** en la página de Salud).
2. Arriba dice cuándo se calculó. Iris lo calcula solo una vez al día.
3. Para medirlo ahora, toca **Recalcular**. Tarda hasta 15 segundos.
4. Revisa los **Discos** (la barra se pone ámbar al 80 % y roja al 95 %), los **Adjuntos** por tipo, la **Base de datos** y **Redis**.
5. Abajo está el **Historial** de cálculos.

## Qué significa cada estado

- **Completo:** se midió todo.
- **Parcial:** no alcanzó el tiempo para medir alguna parte; lo demás está bien medido.
- **Calculando…:** ya hay un cálculo en curso; espera a que termine.

## Preguntas frecuentes

**¿Recalcular borra algo?**
No. Solo mide. Iris nunca borra archivos por el espacio.

**Dice «Se acaba de calcular».**
Desde el botón se puede calcular una vez cada 2 minutos. Espera los segundos que indica.

**Dice «Ya se está calculando».**
Solo se calcula uno a la vez. Espera unos segundos y vuelve a intentar.

## Permisos necesarios

- Ver: `sistema.ver_almacenamiento`. Recalcular: `sistema.recalcular_almacenamiento` (**Administrador**). Además hay que operar en todas las empresas: es de toda la instalación.
