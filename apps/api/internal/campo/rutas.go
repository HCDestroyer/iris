package campo

import (
	"context"
	"net/http"
	"reflect"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humachi"
	"github.com/google/uuid"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
)

// Handlers delgados: leen la petición, llaman al caso de uso y arman la respuesta.

const etiqueta = "campo"

// maxBytesLote: el lote lleva firmas (SVG de hasta 200 000 caracteres): 4 MiB en vez del 1 MiB
// de huma, solo en /sync/lote.
const maxBytesLote = 4 << 20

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

// accion documenta una acción sobre una orden: 404, 409 (versión) y 422.
func accion(id, ruta, resumen, detalle string, permiso nucleo.Permiso) huma.Operation {
	op := operacion(id, http.MethodPost, "/api/v1/ordenes/{id}/"+ruta, resumen, permiso, http.StatusOK, http.StatusNotFound, http.StatusConflict)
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

// conNota: POST /ordenes/{id}/notas/{nota}/editar y /eliminar.
type conNota[T any] struct {
	nucleo.ConIdempotencia
	ID   int64  `path:"id" minimum:"1"`
	Nota string `path:"nota" format:"uuid" doc:"Nota de la orden (notas[].id)"`
	Body T
}

// conTomar: POST /ordenes/{id}/tomar no lleva cuerpo.
type conTomar struct {
	nucleo.ConIdempotencia
	ID int64 `path:"id" minimum:"1"`
}

// conFormulario: POST /ordenes/{id}/formularios/{fid}/quitar.
type conFormulario struct {
	nucleo.ConIdempotencia
	ID   int64  `path:"id" minimum:"1"`
	FID  string `path:"fid" format:"uuid" doc:"Formulario de la orden (formularios[].id)"`
	Body EntradaQuitarFormulario
}

// registrarPlantillas publica el catálogo administrable de plantillas de formulario.
func (m *Modulo) registrarPlantillas(api huma.API) {
	listar := operacion("listarPlantillas", http.MethodGet, "/api/v1/plantillas", "Plantillas de formulario (catálogo)", nucleo.PermPlantillasVer, http.StatusOK)
	listar.Description += " Las comunes y las de la empresa activa, con los ítems de su versión actual, por nombre. Cursor (`?cursor=&limit=`, 50 por defecto): `{ data, nextCursor }`."
	huma.Register(api, listar, func(ctx context.Context, in *EntradaListarPlantillas) (*cuerpo[nucleo.Pagina[PlantillaFormulario]], error) {
		return responder(m.ListarPlantillas.Ejecutar(ctx, *in))
	})
	ver := operacion("verPlantilla", http.MethodGet, "/api/v1/plantillas/{id}", "Ver una plantilla (una versión) y su historial de versiones", nucleo.PermPlantillasVer, http.StatusOK, http.StatusNotFound)
	huma.Register(api, ver, func(ctx context.Context, in *EntradaVerPlantilla) (*cuerpo[PlantillaFormularioDetalle], error) {
		return responder(m.VerPlantilla.Ejecutar(ctx, *in))
	})
	crear := operacion("crearPlantilla", http.MethodPost, "/api/v1/plantillas", "Crear una plantilla de formulario", nucleo.PermPlantillasCrear, http.StatusCreated)
	crear.Description += " Exige el permiso sin límite de zona. De la empresa activa o, con `comun`, de todas (con empresas registradas, solo con `empresas.todas`). 422 `codigo_duplicado`. Emite `plantilla.creada`."
	huma.Register(api, crear, func(ctx context.Context, in *conClave[EntradaCrearPlantilla]) (*cuerpo[PlantillaFormulario], error) {
		return responder(m.CrearPlantilla.Ejecutar(ctx, in.Body))
	})
	editar := operacion("editarPlantilla", http.MethodPost, "/api/v1/plantillas/{id}/editar", "Editar una plantilla de formulario", nucleo.PermPlantillasEditar, http.StatusOK, http.StatusNotFound, http.StatusConflict)
	editar.Description += " Reemplaza nombre, descripción, tipo, firma e ítems. Si la versión actual ya está en alguna orden, crea una versión nueva (las órdenes conservan la suya); si no, la reescribe. Las comunes, con empresas registradas, solo con `empresas.todas` (403). Emite `plantilla.actualizada`."
	huma.Register(api, editar, func(ctx context.Context, in *conID[EntradaEditarPlantilla]) (*cuerpo[PlantillaFormulario], error) {
		e := in.Body
		e.ID = in.ID
		return responder(m.EditarPlantilla.Ejecutar(ctx, e))
	})
	for _, a := range []struct {
		id, ruta, resumen string
		permiso           nucleo.Permiso
		caso              *auditoria.Caso[EntradaVersionPlantilla, PlantillaFormulario]
	}{
		{"activarPlantilla", "activar", "Activar una plantilla de formulario", nucleo.PermPlantillasActivar, m.ActivarPlantilla},
		{"desactivarPlantilla", "desactivar", "Desactivar una plantilla de formulario (no se ofrece más; los formularios ya agregados siguen)", nucleo.PermPlantillasDesactivar, m.DesactivarPlantilla},
	} {
		op := operacion(a.id, http.MethodPost, "/api/v1/plantillas/{id}/"+a.ruta, a.resumen, a.permiso, http.StatusOK, http.StatusNotFound, http.StatusConflict)
		op.Description += " 422 `sin_cambios`; desactivar la plantilla por defecto de un tipo de orden: 422 `plantilla_por_defecto`. Emite `plantilla.activada` o `plantilla.desactivada`."
		caso := a.caso
		huma.Register(api, op, func(ctx context.Context, in *conID[EntradaVersionPlantilla]) (*cuerpo[PlantillaFormulario], error) {
			e := in.Body
			e.ID = in.ID
			return responder(caso.Ejecutar(ctx, e))
		})
	}
}

// cuerpoPosiciones: el lote de posiciones no lleva Idempotency-Key (es idempotente por punto).
type cuerpoPosiciones struct {
	Body EntradaPosiciones
}

func responder[T any](v T, err error) (*cuerpo[T], error) {
	if err != nil {
		return nil, err
	}
	return &cuerpo[T]{Body: v}, nil
}

// registrarAccion publica POST /ordenes/{id}/<ruta>; fijar pone el id de la ruta en la entrada.
func registrarAccion[In any](api huma.API, op huma.Operation, ejecutar func(context.Context, In) (Orden, error), fijar func(*In, int64)) {
	huma.Register(api, op, func(ctx context.Context, in *conID[In]) (*cuerpo[Orden], error) {
		e := in.Body
		if err := sinNulos(e); err != nil {
			return nil, err // validación de entrada: Postgres no guarda NUL (ni en la auditoría)
		}
		fijar(&e, in.ID)
		return responder(ejecutar(ctx, e))
	})
}

// puedeVerTodas: con ordenes.ver se usan los casos según el alcance; si no, los de
// ordenes.ver_propias (técnico).
func puedeVerTodas(ctx context.Context) bool {
	return contexto.PermisosDe(ctx).Tiene(string(nucleo.PermOrdenesVer))
}

// Resolve (huma.Resolver) anota los parámetros de consulta que la ruta no declara: el caso de
// uso responde 422 en vez de ignorarlos (un filtro mal escrito no amplía la lista).
func (in *EntradaListarOrdenes) Resolve(ctx huma.Context) []error {
	u := ctx.URL()
	in.desconocidos = nucleo.ParametrosDesconocidos(in, u.Query())
	return nil
}

// Registrar publica las rutas de campo.
func (m *Modulo) Registrar(api huma.API) {
	tipos := operacion("listarTiposOrden", http.MethodGet, "/api/v1/tipos-orden", "Tipos de orden con sus plantillas de checklist", "", http.StatusOK)
	tipos.Description, tipos.Extensions = "Cualquier usuario autenticado (catálogo).", nil
	huma.Register(api, tipos,
		func(ctx context.Context, _ *vacio) (*cuerpo[nucleo.Pagina[TipoOrden]], error) {
			return responder(m.ListarTipos.Ejecutar(ctx, struct{}{}))
		})

	listar := operacion("listarOrdenes", http.MethodGet, "/api/v1/ordenes", "Listar órdenes de trabajo (tablero)", nucleo.PermOrdenesVer, http.StatusOK)
	listar.Description = "Permiso: `ordenes.ver` (según el alcance) u `ordenes.ver_propias` (solo las asignadas al actor)." +
		" `cliente_id` y `servicio_id` son alias de `clienteId` y `servicioId` (contrato con Argos, A7); si llegan los dos con valores distintos, 422 `validacion`." +
		" Con `ordenes.ver` y un token (de integración o de API) la lista exige `clienteId` (o `cliente_id`): sin él, 422 `filtro_cliente_requerido`, salvo que el token tenga `ordenes.listar_todos`." +
		" Un parámetro de consulta que la ruta no conoce responde 422 `validacion` (regla `desconocido`)."
	huma.Register(api, listar, func(ctx context.Context, in *EntradaListarOrdenes) (*cuerpo[nucleo.Pagina[Orden]], error) {
		if puedeVerTodas(ctx) {
			return responder(m.ListarOrdenes.Ejecutar(ctx, *in))
		}
		return responder(m.ListarMisOrdenes.Ejecutar(ctx, *in))
	})

	crear := operacion("crearOrden", http.MethodPost, "/api/v1/ordenes", "Crear una orden de trabajo", nucleo.PermOrdenesCrear, http.StatusCreated)
	crear.Description += " Con `ticketId` la orden hereda los datos del ticket y deja una nota interna en él. Emite `orden.creada`."
	huma.Register(api, crear, func(ctx context.Context, in *conClave[EntradaCrearOrden]) (*cuerpo[Orden], error) {
		e := in.Body
		if err := sinNulos(e); err != nil {
			return nil, err
		}
		e.ClaveIdempotencia = in.IdempotencyKey
		return responder(m.CrearOrden.Ejecutar(ctx, e))
	})

	ver := operacion("verOrden", http.MethodGet, "/api/v1/ordenes/{id}", "Ver una orden con su checklist, notas, materiales, equipos, firma y adjuntos", nucleo.PermOrdenesVer, http.StatusOK, http.StatusNotFound)
	ver.Description = "Permiso: `ordenes.ver` u `ordenes.ver_propias`."
	huma.Register(api, ver, func(ctx context.Context, in *EntradaVerOrden) (*cuerpo[OrdenDetalle], error) {
		if puedeVerTodas(ctx) {
			return responder(m.VerOrden.Ejecutar(ctx, *in))
		}
		return responder(m.VerOrdenPropia.Ejecutar(ctx, *in))
	})

	eventos := operacion("listarEventosOrden", http.MethodGet, "/api/v1/ordenes/{id}/eventos", "Historial de la orden (estado, asignación, programación y GPS)", nucleo.PermOrdenesVer, http.StatusOK, http.StatusNotFound)
	eventos.Description = "Permiso: `ordenes.ver` u `ordenes.ver_propias`."
	huma.Register(api, eventos, func(ctx context.Context, in *EntradaListarEventos) (*cuerpo[nucleo.Pagina[EventoOrden]], error) {
		if puedeVerTodas(ctx) {
			return responder(m.ListarEventos.Ejecutar(ctx, *in))
		}
		return responder(m.ListarEventosPropia.Ejecutar(ctx, *in))
	})

	registrarAccion(api, accion("asignarOrden", "asignar", "Asignar una orden a un técnico o cuadrilla",
		"pendiente, programada o en_camino (pausada: 422 `orden_pausada`; reprográmala). Sin técnico vuelve a pendiente (libera la cita); otro técnico en una orden programada pasa por la agenda con la misma hora (422 como programar) y en camino la deja programada. Emite `orden.asignada` (y `orden.programada` si había cita).",
		nucleo.PermOrdenesAsignar), m.AsignarOrden.Ejecutar, func(e *EntradaAsignarOrden, id int64) { e.ID = id })
	registrarAccion(api, accion("programarOrden", "programar", "Programar una orden (técnico y fecha)",
		"pendiente → programada. La agenda valida la cita (ficha del técnico, turno, ausencia, solape, capacidad y ventana: 422 `tecnico_sin_agenda`, `fuera_de_turno`, `tecnico_ausente`, `solape`, `capacidad_excedida`, `fuera_de_ventana`) y emite `orden.programada` (y campo `orden.asignada` si cambia el técnico).",
		nucleo.PermOrdenesProgramar), m.ProgramarOrden.Ejecutar, func(e *EntradaProgramarOrden, id int64) { e.ID = id })
	registrarAccion(api, accion("reprogramarOrden", "reprogramar", "Reprogramar una orden",
		"programada, en_camino, pausada (cierra la pausa) o fallida → programada, con motivo. Mismas validaciones de agenda que programar; sin ventana nueva se conserva la anterior si el nuevo inicio cae en ella. Emite `orden.programada`.",
		nucleo.PermOrdenesReprogramar), m.ReprogramarOrden.Ejecutar, func(e *EntradaProgramarOrden, id int64) { e.ID = id })
	registrarAccion(api, accion("iniciarCaminoOrden", "iniciar-camino", "Marcar la orden en camino",
		"programada → en_camino, con GPS opcional. Emite `orden.estado_cambiada`.",
		nucleo.PermOrdenesIniciarCamino), m.IniciarCamino.Ejecutar, func(e *EntradaPosicion, id int64) { e.ID, e.Sync = id, nil })
	registrarAccion(api, accion("llegarOrden", "llegar", "Marcar la llegada al sitio",
		"programada o en_camino → en_sitio, con GPS opcional. Emite `orden.estado_cambiada`.",
		nucleo.PermOrdenesLlegar), m.Llegar.Ejecutar, func(e *EntradaPosicion, id int64) { e.ID, e.Sync = id, nil })
	registrarAccion(api, accion("cerrarOrden", "cerrar", "Cerrar una orden",
		"en_sitio → cerrada (pausada: 422 `orden_pausada`). Exige los ítems obligatorios de todos los formularios (422 `cierre_incompleto` con `errors[].field = formularios.<id>.checklist.<código>`), los equipos del tipo y la firma si algún formulario la pide (`firma`) y los adjuntos subidos (422 `faltan_adjuntos`). Emite `orden.cerrada` (el núcleo hace los pendientes en Argos).",
		nucleo.PermOrdenesCerrar), m.CerrarOrden.Ejecutar, func(e *EntradaCerrarOrden, id int64) { e.ID, e.Sync = id, nil })
	registrarAccion(api, accion("fallarOrden", "fallar", "Marcar la orden como fallida",
		"programada, en_camino o en_sitio → fallida, con su motivo (pausada: 422 `orden_pausada`, hay que reanudar). Se puede reprogramar. Emite `orden.estado_cambiada`.",
		nucleo.PermOrdenesFallar), m.FallarOrden.Ejecutar, func(e *EntradaFallarOrden, id int64) { e.ID, e.Sync = id, nil })
	registrarAccion(api, accion("aplicarDatosArgosOrden", "aplicar-datos-argos", "Aplicar a la orden los datos nuevos de Argos",
		"Atiende el aviso `datosArgosCambiados`: copia de la instantánea actual de Argos la dirección, las coordenadas, la "+
			"referencia y el contacto (los `campos` pedidos; sin `campos`, todos; lo que Argos no tiene se queda) con la regla de la "+
			"creación (servicio y, si no, cliente), quita el aviso y sube la versión. Orden abierta con aviso (422 "+
			"`sin_aviso_argos`, `transicion_invalida`); 422 `sin_instantanea_argos` si Iris no tiene la instantánea; 409 por `version`. "+
			"Auditado con el diff por campo; emite `orden.datos_argos_aplicados`; el técnico la recibe actualizada.",
		nucleo.PermOrdenesAplicarDatosArgos), m.AplicarDatosArgos.Ejecutar, func(e *EntradaAplicarDatosArgos, id int64) { e.ID = id })
	registrarAccion(api, accion("descartarDatosArgosOrden", "descartar-datos-argos", "Descartar el aviso «Dato de Argos cambió»",
		"La orden se queda con sus datos: solo quita el aviso `datosArgosCambiados` y sube la versión. 422 `sin_aviso_argos` o "+
			"`transicion_invalida`; 409 por `version`. Auditado (con el `motivo`); emite `orden.datos_argos_descartados`.",
		nucleo.PermOrdenesDescartarDatosArgos), m.DescartarDatosArgos.Ejecutar, func(e *EntradaDescartarDatosArgos, id int64) { e.ID = id })
	registrarAccion(api, accion("cancelarOrden", "cancelar", "Cancelar una orden",
		"Desde cualquier estado no final (también pausada: cierra la pausa), con motivo. Emite `orden.estado_cambiada`.",
		nucleo.PermOrdenesCancelar), m.CancelarOrden.Ejecutar, func(e *EntradaMotivo, id int64) { e.ID = id })
	registrarAccion(api, accion("reabrirOrden", "reabrir", "Reabrir una orden fallida o cancelada",
		"fallida o cancelada → pendiente, con motivo (una cerrada no se reabre). Emite `orden.estado_cambiada`.",
		nucleo.PermOrdenesReabrir), m.ReabrirOrden.Ejecutar, func(e *EntradaMotivo, id int64) { e.ID = id })

	registrarAccion(api, accion("pausarOrden", "pausar", "Pausar una orden en curso",
		"en_camino o en_sitio → pausada, con motivo (`esperando_material`, `cliente_ausente`, `clima`, `acceso`, `otro` con nota). Sigue abierta: conserva su cita y su lugar en la ruta y admite evidencias; no se cierra, falla, sale ni llega sin reanudar (422 `orden_pausada`); sí se cancela o reprograma. 409 `orden_ya_pausada`. Emite `orden.estado_cambiada` y `orden.pausada`.",
		nucleo.PermOrdenesPausar), m.PausarOrden.Ejecutar, func(e *EntradaPausar, id int64) { e.ID, e.Sync = id, nil })
	registrarAccion(api, accion("reanudarOrden", "reanudar", "Reanudar una orden pausada",
		"pausada → el estado de antes de la pausa (en_camino o en_sitio). Suma la pausa a `tiempoPausadoSeg`. 409 `orden_no_pausada`. Emite `orden.estado_cambiada` y `orden.reanudada`.",
		nucleo.PermOrdenesReanudar), m.ReanudarOrden.Ejecutar, func(e *EntradaReanudar, id int64) { e.ID, e.Sync = id, nil })
	registrarAccion(api, accion("asignarFormularioOrden", "formularios", "Agregar un formulario a la orden",
		"Una plantilla activa, común o de la empresa de la orden, en su versión actual (queda fija). Orden abierta (no cerrada, fallida ni cancelada). 422 `plantilla_inactiva`, `validacion` (plantillaId); 409 `formulario_duplicado` (la plantilla ya está en la orden). Emite `orden.formulario_agregado`.",
		nucleo.PermOrdenesAsignarForm), m.AsignarFormulario.Ejecutar, func(e *EntradaAgregarFormulario, id int64) { e.ID = id })
	quitar := accion("quitarFormularioOrden", "formularios/{fid}/quitar", "Quitar un formulario de la orden",
		"Solo si no tiene respuestas (422 `formulario_con_respuestas`); 409 `formulario_ya_quitado`. Emite `orden.formulario_quitado`.",
		nucleo.PermOrdenesAsignarForm)
	huma.Register(api, quitar, func(ctx context.Context, in *conFormulario) (*cuerpo[Orden], error) {
		fid, err := uuid.Parse(in.FID)
		if err != nil {
			return nil, campoInvalido("fid", "Debe ser un uuid", "uuid")
		}
		e := in.Body
		e.ID, e.FormularioID = in.ID, fid
		return responder(m.QuitarFormulario.Ejecutar(ctx, e))
	})

	m.registrarTicketOrden(api)
	m.registrarPlantillas(api)
	m.registrarTitular(api)
	m.registrarEquipos(api)
	m.registrarCobros(api)
	m.registrarBienvenida(api)
	m.registrarClaves(api)
	m.registrarTV(api)
	m.registrarCambioTipo(api)
	// Datos de operaciones del lote que no son el cuerpo de una acción del panel: se publican
	// como componentes para que packages/sync los tome del contrato.
	for _, v := range []any{EntradaAgregarFormularioCampo{}, EntradaQuitarFormularioCampo{}, EntradaEditarNotaCampo{}, EntradaEliminarNotaCampo{},
		EntradaAnotarClaveEquipo{}, EntradaOmitirClaves{}, EntradaAnotarTV{}} {
		api.OpenAPI().Components.Schemas.Schema(reflect.TypeOf(v), true, "")
	}

	registrarAccion(api, accion("marcarChecklistOrden", "checklist", "Marcar un ítem del checklist",
		"Gana la marca más reciente (por hora del hecho); la otra queda en el historial (`aviso: checklist_no_vigente`).",
		nucleo.PermOrdenesRegistrar), m.MarcarChecklist.Ejecutar, func(e *EntradaMarcarChecklist, id int64) { e.ID, e.Sync = id, nil })
	registrarAccion(api, accion("agregarNotaOrden", "notas", "Agregar una nota a la orden",
		"En cualquier estado.", nucleo.PermOrdenesRegistrar), m.AgregarNota.Ejecutar, func(e *EntradaAgregarNota, id int64) { e.ID, e.Sync = id, nil })
	editarNota := accion("editarNotaOrden", "notas/{nota}/editar", "Editar una nota de la orden",
		"En cualquier estado. Solo su autor, o despacho y supervisión con `ordenes.asignar` que cubra la orden (403 `nota_ajena`). Con la `version` de la nota: 409 `conflicto_version` si cambió, 409 `nota_eliminada` si se eliminó; 404 `nota_no_encontrada`. El mismo texto no cambia nada.",
		nucleo.PermOrdenesRegistrar)
	huma.Register(api, editarNota, func(ctx context.Context, in *conNota[EntradaEditarNota]) (*cuerpo[Orden], error) {
		nota, err := uuid.Parse(in.Nota)
		if err != nil {
			return nil, campoInvalido("nota", "Debe ser un uuid", "uuid")
		}
		e := in.Body
		if err := sinNulos(e); err != nil {
			return nil, err
		}
		e.ID, e.NotaID, e.Sync = in.ID, nota, nil
		return responder(m.EditarNota.Ejecutar(ctx, e))
	})
	eliminarNota := accion("eliminarNotaOrden", "notas/{nota}/eliminar", "Eliminar una nota de la orden",
		"En cualquier estado. Sale de la orden y queda en su historial (auditoría). Mismas reglas que editar; eliminar una ya eliminada responde la orden sin cambios.",
		nucleo.PermOrdenesRegistrar)
	huma.Register(api, eliminarNota, func(ctx context.Context, in *conNota[EntradaEliminarNota]) (*cuerpo[Orden], error) {
		nota, err := uuid.Parse(in.Nota)
		if err != nil {
			return nil, campoInvalido("nota", "Debe ser un uuid", "uuid")
		}
		e := in.Body
		e.ID, e.NotaID, e.Sync = in.ID, nota, nil
		return responder(m.EliminarNota.Ejecutar(ctx, e))
	})
	registrarAccion(api, accion("usarMaterialOrden", "materiales", "Registrar material usado",
		"Producto de Argos desde la bodega de la orden.", nucleo.PermOrdenesRegistrar), m.UsarMaterialPanel,
		func(e *EntradaUsarMaterial, id int64) { e.ID, e.Sync = id, nil })
	registrarAccion(api, accion("instalarEquipoOrden", "equipos-instalados", "Registrar un equipo instalado (comodato)",
		"Serie o unidad de Argos; MAC normalizada. 422 `equipo_duplicado`.", nucleo.PermOrdenesRegistrar), m.InstalarEquipo.Ejecutar,
		func(e *EntradaEquipo, id int64) { e.ID, e.Sync = id, nil })
	registrarAccion(api, accion("retirarEquipoOrden", "equipos-retirados", "Registrar un equipo retirado",
		"Con su condición (buena, danada o perdido: no se recuperó).", nucleo.PermOrdenesRegistrar), m.RetirarEquipoPanel,
		func(e *EntradaEquipo, id int64) { e.ID, e.Sync = id, nil })
	registrarAccion(api, accion("cambiarEquipoOrden", "equipos-cambiados", "Registrar un cambio de equipo",
		"Contrato con Argos 0.12.0 §3.10 (B27). Solo en una orden cambio_equipo en curso: la unidad que sale (en comodato del servicio) y la que entra, motivo, destino (por defecto revision; funciona no vale con danado o garantia), foto y cobro propuesto sin monto. Al cerrar la orden, Argos lo hace en una sola operación. Las notas no van en eventos ni en la auditoría. Desde la app: operación equipo.cambiar del lote.",
		nucleo.PermOrdenesRegistrar), m.CambiarEquipoPanel,
		func(e *EntradaCambiarEquipo, id int64) { e.ID, e.Sync = id, nil })
	registrarAccion(api, accion("noRecuperadoOrden", "equipos-no-recuperados", "Registrar un equipo que no se pudo recuperar",
		"Contrato con Argos 0.12.0 §3.10 (B27). Solo en una orden retiro en sitio: motivo, foto de la orden (obligatoria si se negó o se perdió), ubicación y nota; un intento por unidad al día (429 demasiados_intentos). Declarar la pérdida o cobrarla lo decide una persona en Argos. Desde la app: operación equipo.no_recuperado del lote.",
		nucleo.PermOrdenesRegistrar), m.NoRecuperadoPanel,
		func(e *EntradaNoRecuperado, id int64) { e.ID, e.Sync = id, nil })
	registrarAccion(api, accion("capturarFirmaOrden", "firma", "Capturar la firma del cliente",
		"Reemplaza la anterior. El SVG nunca sale por la API ni en la auditoría.", nucleo.PermOrdenesRegistrar), m.CapturarFirma.Ejecutar,
		func(e *EntradaCapturarFirma, id int64) { e.ID, e.Sync = id, nil })
	registrarAccion(api, accion("registrarAdjuntoOrden", "adjuntos", "Registrar un adjunto en la orden",
		"El adjunto se crea con `POST /adjuntos`; basta con que la subida exista. En cualquier estado.", nucleo.PermOrdenesRegistrar),
		m.RegistrarAdjunto.Ejecutar, func(e *EntradaRegistrarAdjunto, id int64) { e.ID, e.Sync = id, nil })

	// App de campo (contratos/sync.md).
	paquete := operacion("paqueteCampo", http.MethodGet, "/api/v1/campo/paquete", "Paquete del día del técnico", nucleo.PermCampoSincronizar, http.StatusOK)
	paquete.Description += " Órdenes asignadas al actor con la instantánea de cliente y servicio, checklist, comodato y existencias (si hay conector con Argos), la cita de la agenda (con la ventana acordada con el cliente), ruta (aún ausente), sus tareas propias, si puede tomar órdenes libres y el cursor de cambios."
	huma.Register(api, paquete, func(ctx context.Context, in *EntradaPaquete) (*cuerpo[Paquete], error) {
		return responder(m.Paquete(contexto.ConCanal(ctx, contexto.CanalCampo), *in))
	})

	cambios := operacion("cambiosCampo", http.MethodGet, "/api/v1/campo/cambios", "Cambios en las órdenes del técnico desde el cursor", nucleo.PermCampoSincronizar, http.StatusOK)
	cambios.Description += " Órdenes nuevas, actualizadas, reprogramadas, canceladas o reasignadas (sin orden: quitarla del teléfono). El cursor es del técnico y solo trae las órdenes de la empresa activa: al cambiar de empresa (X-Iris-Empresa), vuelve a pedir el paquete y usa su cursor."
	huma.Register(api, cambios, func(ctx context.Context, in *EntradaCambios) (*cuerpo[Cambios], error) {
		return responder(m.Cambios(contexto.ConCanal(ctx, contexto.CanalCampo), *in))
	})

	vivo := operacion("eventosCampo", http.MethodGet, "/api/v1/campo/eventos", "Aviso en vivo de cambios en las órdenes del técnico (Server-Sent Events)",
		nucleo.PermCampoSincronizar, http.StatusOK, http.StatusTooManyRequests, http.StatusServiceUnavailable)
	vivo.Description += " `text/event-stream` con un solo tipo de evento, `cambios`: el `id` es un contador del flujo (1, 2, 3…) y `data` es `{}` " +
		"(nunca datos de la orden ni del cliente). Sale uno al abrir y otro cada vez que entra algo al feed (una orden nueva, reasignada, " +
		"reprogramada, cancelada, actualizada por despacho o con datos de Argos cambiados: nombre, teléfono, dirección, coordenadas, plan, " +
		"estado o titular), como mucho uno cada 2 s; al recibirlo la app pide GET /campo/cambios con su cursor (respeta la empresa activa y " +
		"el alcance). Comentario `: latido` cada 25 s; el servidor cierra a los 30 min y el cliente se reconecta. Sesión del panel (cookie) " +
		"o Bearer: en cada latido y antes de avisar se revalida (sesión cerrada, token revocado, usuario inactivo o sin campo.sincronizar: " +
		"se cierra). Hasta 3 flujos por técnico en cada proceso de la API (el cuarto, 429 `demasiados_flujos`; con varias réplicas el tope es por réplica) y un tope de flujos por proceso (503 `flujos_agotados`). " +
		"Sin flujo, el sondeo de /campo/cambios sigue valiendo."
	vivo.Responses = map[string]*huma.Response{"200": {
		Description: "Flujo de eventos",
		Content:     map[string]*huma.MediaType{"text/event-stream": {Schema: &huma.Schema{Type: huma.TypeString}}},
	}}
	huma.Register(api, vivo, func(ctx context.Context, _ *struct{}) (*huma.StreamResponse, error) {
		f, sub, quitar, err := m.abrirEventos(contexto.ConCanal(ctx, contexto.CanalCampo))
		if err != nil {
			return nil, err
		}
		return &huma.StreamResponse{Body: func(hctx huma.Context) {
			r, w := humachi.Unwrap(hctx)
			if r == nil || w == nil {
				quitar()
				return
			}
			m.transmitirEventos(r.Context(), w, f, sub, quitar)
		}}, nil
	})

	pos := operacion("registrarPosiciones", http.MethodPost, "/api/v1/campo/posiciones", "Lote de posiciones GPS del técnico (ubicación en vivo)", nucleo.PermCampoRegistrarPosiciones, http.StatusOK, http.StatusTooManyRequests)
	pos.Description += " Solo el técnico con sesión de la app de campo (`X-Iris-Canal: campo`; si no, 403 `requiere_sesion_campo`). Hasta 500 puntos; lotes por minuto limitados por técnico (429 `demasiadas_posiciones` con `Retry-After`). Puntos de más de 24 h, adelantados o más seguidos que el intervalo mínimo se descartan (se cuentan en `motivos`); un punto repetido (misma hora) no se duplica. Sin auditoría por fila."
	huma.Register(api, pos, func(ctx context.Context, in *cuerpoPosiciones) (*cuerpo[RespuestaPosiciones], error) {
		return responder(m.RegistrarPosiciones.Ejecutar(ctx, in.Body))
	})
	ultimas := operacion("ultimasPosiciones", http.MethodGet, "/api/v1/campo/posiciones/ultimas", "Última posición de cada técnico (despacho)", nucleo.PermCampoVerPosiciones, http.StatusOK)
	ultimas.Description += " De la empresa activa y según el alcance (cuadrilla del técnico o zonas que atiende su cuadrilla). Por defecto, las de las últimas 24 h."
	huma.Register(api, ultimas, func(ctx context.Context, in *EntradaUltimasPosiciones) (*cuerpo[UltimasPosiciones], error) {
		return responder(m.UltimasPosiciones.Ejecutar(ctx, *in))
	})

	mapaVivo := operacion("eventosPosiciones", http.MethodGet, "/api/v1/campo/posiciones/eventos", "Aviso en vivo para el mapa del despacho (Server-Sent Events)",
		nucleo.PermCampoVerPosiciones, http.StatusOK, http.StatusConflict, http.StatusTooManyRequests, http.StatusServiceUnavailable)
	mapaVivo.Description += " `text/event-stream` de la empresa activa con dos tipos de evento: `posiciones` (un técnico se movió: vuelve a leer" +
		" GET /campo/posiciones/ultimas) y `rutas` (una ruta se propuso, publicó o quedó desactualizada: vuelve a leer GET /rutas; solo con `rutas.ver`)." +
		" `data` es siempre `{}`: nunca dice quién ni dónde. Sale uno de cada tipo al abrir y luego como mucho una tanda cada 2 s. Comentario `: latido`" +
		" cada 25 s; el servidor cierra a los 30 min y el cliente se reconecta. Se revalida la sesión y el permiso en cada latido y antes de avisar." +
		" Hasta 5 flujos por usuario (429 `demasiados_flujos`) y un tope por proceso (503 `flujos_agotados`); sin flujo, el sondeo sigue valiendo."
	mapaVivo.Responses = map[string]*huma.Response{"200": {
		Description: "Flujo de eventos",
		Content:     map[string]*huma.MediaType{"text/event-stream": {Schema: &huma.Schema{Type: huma.TypeString}}},
	}}
	huma.Register(api, mapaVivo, func(ctx context.Context, _ *struct{}) (*huma.StreamResponse, error) {
		sub, quitar, err := m.abrirDespacho(ctx)
		if err != nil {
			return nil, err
		}
		return &huma.StreamResponse{Body: func(hctx huma.Context) {
			r, w := humachi.Unwrap(hctx)
			if r == nil || w == nil {
				quitar()
				return
			}
			m.transmitirDespacho(r.Context(), w, sub, quitar)
		}}, nil
	})

	// Órdenes libres y ajustes de la app de campo.
	libres := operacion("ordenesLibresCampo", http.MethodGet, "/api/v1/campo/ordenes-libres", "Órdenes libres que el técnico puede tomar", nucleo.PermOrdenesTomar, http.StatusOK)
	libres.Description += " Solo si la empresa lo permite (ajuste `tecnicosTomanLibres`; si no, 403 `libres_apagado`). Órdenes pendientes y sin técnico" +
		" de la empresa activa: una orden con cuadrilla solo si es la tuya; sin cuadrilla, de las zonas que atiende tu cuadrilla (tu ficha de agenda). Ordenadas por distancia en línea recta a tu" +
		" última posición conocida (las sin coordenadas al final) o, sin posición, por fecha. Cursor (`?cursor=&limit=`): `{ data, nextCursor, total }`."
	huma.Register(api, libres, func(ctx context.Context, in *EntradaOrdenesLibres) (*cuerpo[OrdenesLibres], error) {
		return responder(m.OrdenesLibres.Ejecutar(contexto.ConCanal(ctx, contexto.CanalCampo), *in))
	})
	tomar := accion("tomarOrden", "tomar", "Tomar una orden libre (el técnico)",
		"Si la empresa lo permite (403 `libres_apagado`), el técnico se asigna una orden pendiente y sin técnico con la lógica de `ordenes.asignar`."+
			" Una orden con cuadrilla solo es libre para los técnicos de ESA cuadrilla; sin cuadrilla vale la zona, y al tomarla queda con la cuadrilla del técnico."+
			" Fuera de su cuadrilla o de sus zonas, o en un estado que no sea abierto (pendiente, programada, en camino), el mismo 404 que una orden inexistente"+
			" (sin número ni nombre). Abierta y ya tomada por otro (o asignada por despacho): 409 `orden_ya_tomada` con `tomadaPor` (id y nombre). Ya tuya: 200 sin cambios. Requiere conexión (no va por el lote). Emite `orden.asignada` (origen `tomar`, motivo `tomada`).",
		nucleo.PermOrdenesTomar)
	huma.Register(api, tomar, func(ctx context.Context, in *conTomar) (*cuerpo[Orden], error) {
		return responder(m.TomarOrden.Ejecutar(ctx, EntradaTomarOrden{ID: in.ID}))
	})
	verAjustes := operacion("verAjustesCampo", http.MethodGet, "/api/v1/campo/ajustes", "Ajustes de la app de campo de la empresa", nucleo.PermCampoConfigurar, http.StatusOK)
	huma.Register(api, verAjustes, func(ctx context.Context, _ *vacio) (*cuerpo[AjustesCampo], error) {
		return responder(m.VerAjustes.Ejecutar(ctx, struct{}{}))
	})
	fijarAjustes := operacion("fijarAjustesCampo", http.MethodPost, "/api/v1/campo/ajustes", "Fijar los ajustes de la app de campo de la empresa",
		nucleo.PermCampoConfigurar, http.StatusOK, http.StatusConflict)
	fijarAjustes.Description += " Sin límite de zona. `tecnicosTomanLibres`: los técnicos pueden tomar órdenes libres (apagado por defecto). 422 `sin_cambios`. Emite `campo.ajustes_cambiados`."
	huma.Register(api, fijarAjustes, func(ctx context.Context, in *conClave[EntradaFijarAjustes]) (*cuerpo[AjustesCampo], error) {
		return responder(m.FijarAjustes.Ejecutar(ctx, in.Body))
	})

	lote := operacion("loteSync", http.MethodPost, "/api/v1/sync/lote", "Lote de operaciones de la app de campo", nucleo.PermCampoSincronizar, http.StatusOK)
	lote.Description += " Cada operación usa el permiso de su acción y es idempotente por `id`. Siempre 200 con un resultado por operación, en el mismo orden (aplicada, duplicada o rechazada con su problem+json). Cuerpo de hasta 4 MiB y 200 operaciones (una firma SVG ocupa hasta 200 000 caracteres)."
	lote.MaxBodyBytes = maxBytesLote
	huma.Register(api, lote, func(ctx context.Context, in *conClave[EntradaLote]) (*cuerpo[RespuestaLote], error) {
		return responder(m.Lote(ctx, in.Body))
	})
}

// registrarTicketOrden publica las acciones que llevan de la mano el ticket y su orden.
func (m *Modulo) registrarTicketOrden(api huma.API) {
	crear := operacion("crearOrdenDeTicket", http.MethodPost, "/api/v1/tickets/{id}/crear-orden", "Crear la orden del ticket ya asignada (y programada)",
		nucleo.PermTicketsCrearOrden, http.StatusCreated, http.StatusNotFound, http.StatusConflict)
	crear.Description += " Exige además `ordenes.crear`, `ordenes.asignar` y, con `inicio`, `ordenes.programar`. En un paso y en una transacción: crea la orden ligada al ticket " +
		"(visita por defecto; hereda cliente, servicio, zona, dirección y contacto; el ticket recibe una nota interna), la asigna al técnico y/o la cuadrilla " +
		"(al menos uno: 422 `validacion` con regla `asignacion_requerida`) y, con `inicio`, la programa (422 de agenda como programar). Ticket cerrado: 422 `ticket_cerrado`. La misma Idempotency-Key con otro ticket: 422 `idempotencia_reutilizada`. " +
		"Emite `orden.creada` (con `ticket_id`), `orden.asignada` y, con fecha, `orden.programada` y `orden.estado_cambiada`."
	huma.Register(api, crear, func(ctx context.Context, in *conID[EntradaCrearOrdenDeTicket]) (*cuerpo[Orden], error) {
		e := in.Body
		if err := sinNulos(e); err != nil {
			return nil, err
		}
		e.TicketID, e.ClaveIdempotencia = in.ID, in.IdempotencyKey
		return responder(m.CrearOrdenDeTicket.Ejecutar(ctx, e))
	})

	igualar := accion("igualarAsignacionOrden", "igualar-asignacion", "Igualar la asignación de la orden y su ticket",
		"Copia técnico y cuadrilla en el sentido pedido: `desde = ticket` (la orden toma los del ticket; exige `ordenes.asignar` y emite `orden.asignada`) o `desde = orden` "+
			"(el ticket toma los de la orden; exige `tickets.asignar` y emite `ticket.asignado`), con las validaciones de cada acción. Lleva la versión de los dos (409 si una cambió). "+
			"422 `sin_ticket`, `ticket_sin_asignar`, `orden_sin_asignar`, `sin_cambios`.",
		nucleo.PermOrdenesIgualarAsignacion)
	huma.Register(api, igualar, func(ctx context.Context, in *conID[EntradaIgualarAsignacion]) (*cuerpo[AsignacionTicketOrden], error) {
		e := in.Body
		e.ID = in.ID
		return responder(m.IgualarAsignacion.Ejecutar(ctx, e))
	})
}
