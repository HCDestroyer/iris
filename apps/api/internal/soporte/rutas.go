package soporte

import (
	"context"
	"net/http"

	"github.com/danielgtaylor/huma/v2"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
)

// Handlers delgados: leen la petición, llaman al caso de uso y arman la respuesta.

const etiqueta = "soporte"

var seguridad = []map[string][]string{{"sesion": {}}, {"bearer": {}}}

func operacion(id, metodo, ruta, resumen string, permiso nucleo.Permiso, status int, errores ...int) huma.Operation {
	return huma.Operation{
		OperationID:   id,
		Method:        metodo,
		Path:          ruta,
		Summary:       resumen,
		Description:   "Permiso: `" + string(permiso) + "`.",
		Tags:          []string{etiqueta},
		DefaultStatus: status,
		Errors:        append([]int{http.StatusUnauthorized, http.StatusForbidden, http.StatusUnprocessableEntity}, errores...),
		Security:      seguridad,
		Extensions:    map[string]any{"x-permiso": string(permiso)},
	}
}

// accion documenta una acción de estado: 404, 409 (versión) y 422 (transicion_invalida).
func accion(id, ruta, resumen, detalle string, permiso nucleo.Permiso) huma.Operation {
	op := operacion(id, http.MethodPost, "/api/v1/tickets/{id}/"+ruta, resumen, permiso, http.StatusOK, http.StatusNotFound, http.StatusConflict)
	op.Description += " " + detalle
	return op
}

type cuerpo[T any] struct {
	Body T
}

type conClave[T any] struct {
	nucleo.ConIdempotencia
	Body T
}

type conID[T any] struct {
	nucleo.ConIdempotencia
	ID   int64 `path:"id" minimum:"1"`
	Body T
}

type vacio struct{}

func responder[T any](v T, err error) (*cuerpo[T], error) {
	if err != nil {
		return nil, err
	}
	return &cuerpo[T]{Body: v}, nil
}

// registrarAccion publica POST /tickets/{id}/<ruta> para un caso cuya entrada lleva el id (y,
// si la usa, la Idempotency-Key).
func registrarAccion[In, Out any](api huma.API, op huma.Operation, ejecutar func(context.Context, In) (Out, error), conIDFn func(*In, *conID[In])) {
	huma.Register(api, op, func(ctx context.Context, in *conID[In]) (*cuerpo[Out], error) {
		e := in.Body
		conIDFn(&e, in)
		v, err := ejecutar(ctx, e)
		if err == nil {
			guardarSinPersonales(ctx, v)
		}
		return responder(v, err)
	})
}

// Resolve (huma.Resolver) anota los parámetros de consulta que la ruta no declara: el caso de
// uso responde 422 en vez de ignorarlos (un filtro mal escrito no amplía la lista).
func (in *EntradaListarTickets) Resolve(ctx huma.Context) []error {
	u := ctx.URL()
	in.desconocidos = nucleo.ParametrosDesconocidos(in, u.Query())
	return nil
}

// Registrar publica las rutas de soporte.
func (m *Modulo) Registrar(api huma.API) {
	listar := operacion("listarTickets", http.MethodGet, "/api/v1/tickets", "Listar tickets (bandeja)", nucleo.PermTicketsVer, http.StatusOK)
	listar.Description += " `cliente_id` y `servicio_id` son alias de `clienteId` y `servicioId` (contrato con Argos, A7); si llegan los dos con valores distintos, 422 `validacion`." +
		" Con un token (de integración o de API) la lista exige `clienteId` (o `cliente_id`): sin él, 422 `filtro_cliente_requerido`, salvo que el token tenga `tickets.listar_todos`." +
		" Un parámetro de consulta que la ruta no conoce responde 422 `validacion` (regla `desconocido`)."
	huma.Register(api, listar,
		func(ctx context.Context, in *EntradaListarTickets) (*cuerpo[nucleo.Pagina[Ticket]], error) {
			return responder(m.ListarTickets.Ejecutar(ctx, *in))
		})

	m.registrarAjustesRed(api)
	huma.Register(api, operacion("resumirTickets", http.MethodGet, "/api/v1/tickets/resumen", "Resumen de la bandeja: contadores, tickets urgentes y los últimos 7 días", nucleo.PermTicketsVer, http.StatusOK),
		func(ctx context.Context, _ *struct{}) (*cuerpo[ResumenTickets], error) {
			return responder(m.ResumirTickets.Ejecutar(ctx, EntradaResumirTickets{}))
		})

	crear := operacion("crearTicket", http.MethodPost, "/api/v1/tickets", "Crear un ticket", nucleo.PermTicketsCrear, http.StatusCreated,
		http.StatusNotFound, http.StatusConflict, http.StatusTooManyRequests, http.StatusBadGateway, http.StatusServiceUnavailable)
	crear.Description += " Calcula el SLA (categoría → SLA, o el por defecto; objetivos de la prioridad) y emite `ticket.creado`. Con `clienteExterno` (un cliente de otro servidor Argos) lee antes su ficha: los mismos errores que `POST /directorio/clientes/leer`."
	huma.Register(api, crear, func(ctx context.Context, in *conClave[EntradaCrearTicket]) (*cuerpo[Ticket], error) {
		e := in.Body
		e.ClaveIdempotencia = in.IdempotencyKey
		tk, err := m.CrearTicket.Ejecutar(ctx, e)
		if err == nil {
			guardarSinPersonales(ctx, tk)
		}
		return responder(tk, err)
	})

	huma.Register(api, operacion("verTicket", http.MethodGet, "/api/v1/tickets/{id}", "Ver un ticket", nucleo.PermTicketsVer, http.StatusOK, http.StatusNotFound),
		func(ctx context.Context, in *EntradaVerTicket) (*cuerpo[Ticket], error) {
			return responder(m.VerTicket.Ejecutar(ctx, *in))
		})

	huma.Register(api, operacion("listarMensajesTicket", http.MethodGet, "/api/v1/tickets/{id}/mensajes", "Conversación del ticket (mensajes y, con tickets.ver_notas, notas internas)", nucleo.PermTicketsVer, http.StatusOK, http.StatusNotFound),
		func(ctx context.Context, in *EntradaListarMensajes) (*cuerpo[nucleo.Pagina[Mensaje]], error) {
			return responder(m.ListarMensajes.Ejecutar(ctx, *in))
		})

	huma.Register(api, operacion("listarEventosTicket", http.MethodGet, "/api/v1/tickets/{id}/eventos", "Historial del ticket (estado, asignación, escalamiento y SLA)", nucleo.PermTicketsVer, http.StatusOK, http.StatusNotFound),
		func(ctx context.Context, in *EntradaListarEventos) (*cuerpo[nucleo.Pagina[EventoTicket]], error) {
			return responder(m.ListarEventos.Ejecutar(ctx, *in))
		})

	registrarAccion(api, accion("asignarTicket", "asignar", "Asignar un ticket",
		"A un usuario y/o una cuadrilla (sin ambos, queda sin asignar). Un ticket nuevo pasa a abierto. Emite `ticket.asignado`.",
		nucleo.PermTicketsAsignar), m.AsignarTicket.Ejecutar, func(e *EntradaAsignarTicket, in *conID[EntradaAsignarTicket]) { e.ID = in.ID })

	registrarAccion(api, accion("responderTicket", "responder", "Responder al cliente (mensaje público)",
		"Cuenta como primera respuesta del SLA; un ticket nuevo pasa a abierto. No se permite en cerrado. Emite `ticket.respondido`.",
		nucleo.PermTicketsResponder), m.ResponderTicket.Ejecutar, func(e *EntradaResponderTicket, in *conID[EntradaResponderTicket]) {
		e.ID, e.ClaveIdempotencia = in.ID, in.IdempotencyKey
	})

	registrarAccion(api, accion("agregarNotaInterna", "nota-interna", "Agregar una nota interna",
		"El cliente no la ve; no cambia el estado ni el SLA. Se permite en cualquier estado.",
		nucleo.PermTicketsNotaInterna), m.AgregarNotaInterna.Ejecutar, func(e *EntradaNotaInterna, in *conID[EntradaNotaInterna]) {
		e.ID, e.ClaveIdempotencia = in.ID, in.IdempotencyKey
	})

	registrarAccion(api, accion("escalarTicket", "escalar", "Escalar un ticket",
		"Sube el nivel y, si viene, la prioridad (mayor que la actual; 422 `prioridad_no_mayor`); recalcula el SLA de los relojes que no se cumplieron. Emite `ticket.escalado`.",
		nucleo.PermTicketsEscalar), m.EscalarTicket.Ejecutar, func(e *EntradaEscalarTicket, in *conID[EntradaEscalarTicket]) { e.ID = in.ID })

	registrarAccion(api, accion("ponerTicketEnEspera", "poner-en-espera", "Poner un ticket en espera",
		"abierto → en_espera. Pausa el reloj de resolución. Emite `ticket.estado_cambiado`.",
		nucleo.PermTicketsPonerEnEspera), m.PonerTicketEnEspera.Ejecutar, func(e *EntradaPonerEnEspera, in *conID[EntradaPonerEnEspera]) { e.ID = in.ID })

	registrarAccion(api, accion("reanudarTicket", "reanudar", "Reanudar un ticket en espera",
		"en_espera → abierto. El tiempo laboral en espera corre el vencimiento de resolución. Emite `ticket.estado_cambiado`.",
		nucleo.PermTicketsReanudar), m.ReanudarTicket.Ejecutar, func(e *EntradaReanudarTicket, in *conID[EntradaReanudarTicket]) { e.ID = in.ID })

	registrarAccion(api, accion("resolverTicket", "resolver", "Resolver un ticket",
		"nuevo, abierto o en_espera → resuelto, con la solución como mensaje público. Emite `ticket.estado_cambiado`.",
		nucleo.PermTicketsResolver), m.ResolverTicket.Ejecutar, func(e *EntradaResolverTicket, in *conID[EntradaResolverTicket]) { e.ID = in.ID })

	registrarAccion(api, accion("reabrirTicket", "reabrir", "Reabrir un ticket resuelto",
		"resuelto → abierto. El tiempo en resuelto no cuenta para el SLA de resolución. Emite `ticket.estado_cambiado`.",
		nucleo.PermTicketsReabrir), m.ReabrirTicket.Ejecutar, func(e *EntradaReabrirTicket, in *conID[EntradaReabrirTicket]) { e.ID = in.ID })

	registrarAccion(api, accion("cerrarTicket", "cerrar", "Cerrar un ticket",
		"Desde resuelto, o desde nuevo, abierto o en_espera con motivo. Cerrado es final. Emite `ticket.estado_cambiado`.",
		nucleo.PermTicketsCerrar), m.CerrarTicket.Ejecutar, func(e *EntradaCerrarTicket, in *conID[EntradaCerrarTicket]) { e.ID = in.ID })

	registrarAccion(api, accion("fusionarTickets", "fusionar", "Fusionar un ticket duplicado en otro",
		"El ticket {id} se cierra fusionado en `destinoId` (no cerrado, misma empresa; si no, 422 `fusion_invalida`). Emite `ticket.estado_cambiado` y `ticket.fusionado`.",
		nucleo.PermTicketsFusionar), m.FusionarTickets.Ejecutar, func(e *EntradaFusionarTickets, in *conID[EntradaFusionarTickets]) { e.ID = in.ID })

	refrescar := operacion("refrescarClienteExterno", http.MethodPost, "/api/v1/tickets/{id}/refrescar-cliente-externo",
		"Refrescar los datos del cliente de otro servidor Argos", nucleo.PermTicketsVer, http.StatusOK, http.StatusNotFound)
	refrescar.Description += " Lo llama el panel al abrir el ticket. Relee la ficha en su servidor solo si la copia tiene más de 15 minutos y quien mira tiene `clientes.directorio`; si no, responde 200 con la copia y el `resultado`. Si su servidor confirma que ya no existe, Iris borra sus datos del ticket. Si existe pero ya no está en esa empresa (`fuera_de_empresa`), o con cualquier otro error (`no_disponible`), conserva la copia. 422 `ticket_sin_cliente_externo`. La dirección no se guarda: se pide con `POST /directorio/clientes/leer`. Emite `ticket.cliente_externo_cambiado` si algo cambió."
	huma.Register(api, refrescar, func(ctx context.Context, in *EntradaRefrescarExterno) (*cuerpo[RefrescoClienteExterno], error) {
		r, err := m.RefrescarClienteExterno.Ejecutar(ctx, *in)
		if err == nil {
			guardarSinPersonales(ctx, r)
		}
		return responder(r, err)
	})

	huma.Register(api, operacion("listarCategoriasTicket", http.MethodGet, "/api/v1/categorias", "Categorías de ticket", nucleo.PermTicketsVer, http.StatusOK),
		func(ctx context.Context, in *EntradaListarCategorias) (*cuerpo[nucleo.Pagina[Categoria]], error) {
			return responder(m.ListarCategorias.Ejecutar(ctx, *in))
		})

	huma.Register(api, operacion("listarSLAs", http.MethodGet, "/api/v1/slas", "SLA con sus objetivos por prioridad", nucleo.PermTicketsVer, http.StatusOK),
		func(ctx context.Context, _ *vacio) (*cuerpo[nucleo.Pagina[SLA]], error) {
			return responder(m.ListarSLAs.Ejecutar(ctx, struct{}{}))
		})

	m.registrarBuzones(api)
	m.registrarPortal(api)
	m.registrarPortalArgos(api)
	m.registrarEncuestas(api)
}
