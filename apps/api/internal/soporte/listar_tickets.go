package soporte

import (
	"context"
	"strings"

	"github.com/google/uuid"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
	soportebd "github.com/HCDestroyer/iris/apps/api/internal/soporte/bd"
)

// EntradaListarTickets: bandeja con filtros, más recientes primero. El alcance del permiso
// tickets.ver (zonas, cuadrillas o lo asignado al actor) y la empresa activa filtran siempre.
//
// Filtros de cliente (contrato con Argos, pedido A7): el nombre es `clienteId` y se acepta
// `cliente_id` como alias (lo mismo `servicioId`/`servicio_id`); si llegan los dos con valores
// distintos, 422 validacion. Un token (de integración o de API) sin filtro de cliente recibe 422
// filtro_cliente_requerido, salvo que tenga tickets.listar_todos: así un filtro mal escrito no
// devuelve los tickets de todos los clientes de la empresa. Un parámetro de consulta que la ruta
// no conoce responde 422 validacion (regla `desconocido`) para cualquier actor.
type EntradaListarTickets struct {
	nucleo.ParamsPagina
	Estado      []string `query:"estado" enum:"nuevo,abierto,en_espera,resuelto,cerrado" doc:"Uno o varios estados (estado=nuevo,abierto)"`
	Prioridad   []string `query:"prioridad" enum:"baja,media,alta,critica" doc:"Una o varias prioridades"`
	CategoriaID int64    `query:"categoriaId" minimum:"0" doc:"Categoría"`
	AsignadoA   int64    `query:"asignadoA" minimum:"0" doc:"Usuario asignado"`
	SinAsignar  bool     `query:"sinAsignar" doc:"Solo tickets sin usuario asignado"`
	ClienteID   int64    `query:"clienteId" minimum:"0" doc:"Cliente de Argos (historial del cliente)"`
	ServicioID  int64    `query:"servicioId" minimum:"0" doc:"Servicio de Argos"`
	// Alias en snake_case: los que usa Argos (contrato A7). Mismo significado que clienteId y
	// servicioId; si llegan los dos con valores distintos, 422.
	ClienteIDAlias  int64  `query:"cliente_id" minimum:"0" doc:"Alias de clienteId (el nombre del contrato con Argos, A7). Si llega junto con clienteId y difieren: 422 validacion"`
	ServicioIDAlias int64  `query:"servicio_id" minimum:"0" doc:"Alias de servicioId. Si llega junto con servicioId y difieren: 422 validacion"`
	CuadrillaID     int64  `query:"cuadrillaId" minimum:"0" doc:"Cuadrilla"`
	TicketPadreID   int64  `query:"ticketPadreId" minimum:"0" doc:"Hijos de un incidente maestro"`
	Q               string `query:"q" maxLength:"120" doc:"Busca en número, asunto y nombre de contacto"`

	// Historial de un cliente de otro servidor Argos (contrato §16): siempre los tres juntos.
	ServidorUID             string `query:"servidorUid" maxLength:"36" doc:"Con clienteExternoEmpresaId y clienteExternoId: los tickets de ese cliente de otro servidor Argos. Los tres van juntos y excluyen a clienteId y servicioId"`
	ClienteExternoEmpresaID int64  `query:"clienteExternoEmpresaId" minimum:"0" doc:"Id de la empresa en ese servidor. No es una empresa de Iris"`
	ClienteExternoID        int64  `query:"clienteExternoId" minimum:"0" doc:"Id del cliente en ese servidor. No es clienteId"`

	// desconocidos: los parámetros de consulta que la ruta no declara (los llena Resolve).
	desconocidos []string
}

// filtroExterno: servidorUid, clienteExternoEmpresaId y clienteExternoId van juntos y nunca con clienteId.
func (in EntradaListarTickets) filtroExterno() (uid uuid.UUID, hay bool, err error) {
	if in.ServidorUID == "" && in.ClienteExternoID == 0 && in.ClienteExternoEmpresaID == 0 {
		return uid, false, nil
	}
	u, errUID := uuid.Parse(in.ServidorUID)
	if errUID != nil || in.ClienteExternoID <= 0 || in.ClienteExternoEmpresaID <= 0 || in.ClienteID != 0 || in.ServicioID != 0 {
		return uid, false, nucleo.Validacion(nucleo.ErrorCampo{Field: "servidorUid",
			Message: "servidorUid (UUID), clienteExternoEmpresaId y clienteExternoId van juntos, y no con clienteId ni servicioId", Rule: "cliente_externo"})
	}
	return u, true, nil
}

func filtro(v int64) *int64 {
	if v <= 0 {
		return nil
	}
	return &v
}

func noNulo[T any](v []T) []T {
	if v == nil {
		return []T{}
	}
	return v
}

func (m *Modulo) nuevoListarTickets() *auditoria.Caso[EntradaListarTickets, nucleo.Pagina[Ticket]] {
	return auditoria.Nuevo(auditoria.Caso[EntradaListarTickets, nucleo.Pagina[Ticket]]{
		Accion:       "tickets.ver",
		Permiso:      nucleo.PermTicketsVer,
		AuditarExito: soloLecturas[nucleo.Pagina[Ticket]],
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaListarTickets) (nucleo.Pagina[Ticket], error) {
			if err := nucleo.NormalizarFiltrosCliente(in.desconocidos, &in.ClienteID, in.ClienteIDAlias, &in.ServicioID, in.ServicioIDAlias); err != nil {
				return nucleo.Pagina[Ticket]{}, err
			}
			if err := nucleo.ExigirFiltroCliente(ctx, in.ClienteID, nucleo.PermTicketsListarTodos, "tickets"); err != nil {
				return nucleo.Pagina[Ticket]{}, err
			}
			uid, externo, err := in.filtroExterno()
			if err != nil {
				return nucleo.Pagina[Ticket]{}, err
			}
			var antesDe int64
			hay, err := nucleo.DecodificarCursor(in.Cursor, &antesDe)
			if err != nil {
				return nucleo.Pagina[Ticket]{}, err
			}
			global, zonas, cuadrillas := contexto.PermisosDe(ctx).Alcances(string(nucleo.PermTicketsVer))
			todas, empresa := filtroEmpresa(ctx)
			p := soportebd.ListarTicketsParams{
				TodasEmpresas: todas, EmpresaID: empresa, Estados: noNulo(in.Estado), Prioridades: noNulo(in.Prioridad),
				CategoriaID: filtro(in.CategoriaID), AsignadoA: filtro(in.AsignadoA), SinAsignar: in.SinAsignar,
				ClienteID: filtro(in.ClienteID), ServicioID: filtro(in.ServicioID), CuadrillaID: filtro(in.CuadrillaID),
				TicketPadreID: filtro(in.TicketPadreID), AlcanceGlobal: global, Zonas: noNulo(zonas), Cuadrillas: noNulo(cuadrillas),
				Limite: int32(in.Limite() + 1), //nolint:gosec // ≤ 201
			}
			if hay {
				p.AntesDe = &antesDe
			}
			if texto := strings.TrimSpace(in.Q); texto != "" {
				p.Q = &texto
			}
			q := soportebd.New(t)
			if externo {
				ids, err := q.TicketsDeFichaExterna(ctx, soportebd.TicketsDeFichaExternaParams{ServidorUid: uid,
					EmpresaRemotaID: in.ClienteExternoEmpresaID, ClienteRemotoID: in.ClienteExternoID})
				if err != nil {
					return nucleo.Pagina[Ticket]{}, err
				}
				p.Externos = noNulo(ids) // ninguno = lista vacía, nunca «sin filtro»
			}
			if actor := contexto.ActorDe(ctx); actor.EsUsuario() {
				p.ActorID = &actor.ID
			}
			filas, err := q.ListarTickets(ctx, p)
			if err != nil {
				return nucleo.Pagina[Ticket]{}, err
			}
			ahora := m.ahora()
			r := nucleo.Paginar(filas, in.Limite(),
				func(f soportebd.SoporteTicket) Ticket { return aTicket(f, ahora) },
				func(f soportebd.SoporteTicket) []any { return []any{f.ID} })
			ts := make([]*Ticket, 0, len(r.Data))
			for i := range r.Data {
				ts = append(ts, &r.Data[i])
			}
			return r, conExternos(ctx, q, ts)
		},
	})
}
