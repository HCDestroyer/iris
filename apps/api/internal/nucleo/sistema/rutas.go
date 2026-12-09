package sistema

import (
	"context"
	"net/http"

	"github.com/danielgtaylor/huma/v2"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
)

// Rutas de la salud del sistema y el uso de almacenamiento. Handlers delgados.

const etiqueta = "sistema"

var seguridad = []map[string][]string{{"sesion": {}}, {"bearer": {}}}

type cuerpo[T any] struct {
	CacheControl string `header:"Cache-Control"`
	Body         T
}

type entradaRecalcular struct {
	nucleo.ConIdempotencia
}

// sinCache: la salud y el almacenamiento se leen siempre de nuevo.
const sinCache = "no-store"

// Registrar publica las rutas.
func (m *Modulo) Registrar(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "verSaludSistema", Method: http.MethodGet, Path: "/api/v1/sistema/salud", Summary: "Salud del sistema",
		Description: "Permiso `sistema.ver_salud` y operar en todas las empresas (`empresas.todas`, o una instalación sin empresas; si no, 403): es de toda la instalación, no depende de la empresa activa. Revisa en paralelo, cada uno con 1 s de límite y sin caché, " +
			"los componentes de Iris por grupos: núcleo (api, postgres, redis), colas y eventos (cada cola de River: esperando y fallidos de la " +
			"última hora; outbox: el pendiente más viejo), servicios (worker por su latido de River, mensajería y, con el teléfono encendido en " +
			"alguna empresa, el relevo turn), procesos (tareas programadas clave y respaldos) y servidor (cpu, memoria y disco de datos). Cada " +
			"componente: ok, degradado, caido o desconocido, con un detalle sin secretos, hosts ni rutas. Lo que no responde sale caído o " +
			"desconocido: nunca un 500 por un componente. General: caido si cae api, postgres o redis; degradado si cualquier otro está " +
			"degradado o caído. Umbrales: los de Argos (salud.md v1.1.0); disco 80 % ámbar y 95 % rojo. Las integraciones (Argos, Horus) no " +
			"van aquí: su estado está en `GET /integraciones/conectores`.",
		Tags: []string{etiqueta}, DefaultStatus: http.StatusOK, Security: seguridad,
		Errors: []int{http.StatusUnauthorized, http.StatusForbidden},
	}, func(ctx context.Context, _ *struct{}) (*cuerpo[Salud], error) {
		r, err := m.VerSalud.Ejecutar(ctx, struct{}{})
		if err != nil {
			return nil, err
		}
		return &cuerpo[Salud]{CacheControl: sinCache, Body: r}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "listarActividad", Method: http.MethodGet, Path: "/api/v1/actividad", Summary: "Actividad reciente",
		Description: "Permiso `actividad.ver` (admin y supervisor de fábrica). A diferencia de la salud, es de la empresa activa: lo que se hizo en ella, " +
			"del más reciente al más antiguo, con quién (`actorTipo`, `actorNombre`), el canal, la acción (el nombre de su permiso, p. ej. `ordenes.cerrar`), " +
			"la entidad si la hay y el resultado (`ok` o `error`). Nunca devuelve los datos de entrada ni el detalle del error. Por defecto no incluye lo que hace " +
			"el sistema solo (`conSistema=true` lo incluye); `soloErrores=true` deja las acciones fallidas. Paginada por cursor (`?cursor=&limit=`). " +
			"Las lecturas no se auditan, así que solo salen cambios y errores.",
		Tags: []string{etiqueta}, DefaultStatus: http.StatusOK, Security: seguridad,
		Errors: []int{http.StatusUnauthorized, http.StatusForbidden},
	}, func(ctx context.Context, in *EntradaActividad) (*cuerpo[nucleo.Pagina[ActividadReciente]], error) {
		r, err := m.VerActividad.Ejecutar(ctx, *in)
		if err != nil {
			return nil, err
		}
		return &cuerpo[nucleo.Pagina[ActividadReciente]]{CacheControl: sinCache, Body: r}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "verAlmacenamientoSistema", Method: http.MethodGet, Path: "/api/v1/sistema/almacenamiento", Summary: "Uso de almacenamiento",
		Description: "Permiso `sistema.ver_almacenamiento` y operar en todas las empresas (si no, 403); no depende de la empresa activa. Devuelve el último cálculo (no mide en el momento): " +
			"volúmenes con su barra (datos y, si está montada aparte, la base; 80 % ámbar y 95 % rojo), adjuntos por entidad y tipo (tamaño, " +
			"número, crecimiento de 30 días y el más grande) con lo que de verdad hay en el almacén (MinIO o carpeta local), la base (tamaño, " +
			"por schema y las 10 tablas mayores) y Redis (memoria usada y pico). `calculo` dice cuándo y si quedó parcial (`faltaron`); " +
			"`enCurso`, si hay uno corriendo; `historial`, los 10 últimos (se guardan 90; el job diario purga los más viejos). Sin cálculos: sin `calculo` ni `resultado`.",
		Tags: []string{etiqueta}, DefaultStatus: http.StatusOK, Security: seguridad,
		Errors: []int{http.StatusUnauthorized, http.StatusForbidden},
	}, func(ctx context.Context, _ *struct{}) (*cuerpo[Almacenamiento], error) {
		r, err := m.VerAlmacenamiento.Ejecutar(ctx, struct{}{})
		if err != nil {
			return nil, err
		}
		return &cuerpo[Almacenamiento]{CacheControl: sinCache, Body: r}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "recalcularAlmacenamientoSistema", Method: http.MethodPost, Path: "/api/v1/sistema/almacenamiento/recalcular",
		Summary: "Volver a medir el almacenamiento",
		Description: "Permiso `sistema.recalcular_almacenamiento` y operar en todas las empresas (si no, 403); auditado. Desde el botón, como mucho uno cada 2 min: antes, 429 `recalculo_reciente` («Espera N s», con `Retry-After`). Mide ahora con 15 s de límite (el job diario tiene 5 min): lo que no " +
			"alcanza queda `parcial` con sus partes en `faltaron`. Uno a la vez en toda la instalación: si ya hay uno (del botón o del job), " +
			"409 `calculo_en_curso`. Guarda el cálculo en el historial, emite `sistema.almacenamiento_calculado` y responde como el GET. " +
			"Nada se borra.",
		Tags: []string{etiqueta}, DefaultStatus: http.StatusOK, Security: seguridad,
		Errors: []int{http.StatusUnauthorized, http.StatusForbidden, http.StatusConflict, http.StatusTooManyRequests},
	}, func(ctx context.Context, _ *entradaRecalcular) (*cuerpo[Almacenamiento], error) {
		r, err := m.Recalcular.Ejecutar(ctx, struct{}{})
		if err != nil {
			return nil, err
		}
		return &cuerpo[Almacenamiento]{CacheControl: sinCache, Body: r}, nil
	})
}
