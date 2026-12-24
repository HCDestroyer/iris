package demo

import (
	"context"

	"github.com/jackc/pgx/v5"
)

// Cliente es lo que el demo usa de la instantánea de Argos (solo lectura: Iris nunca inventa
// clientes). ServicioID es su servicio principal (null si no tiene).
type Cliente struct {
	ID             int64
	EmpresaID      int64
	Nombre         string
	Telefono       string
	Direccion      string
	Lat, Lon       *float64
	ZonaID         *int64
	ServicioID     *int64
	ServicioEstado string
}

// Pendiente dice si su servicio espera instalación (estado de Argos).
func (c Cliente) Pendiente() bool {
	return c.ServicioEstado == "pendiente" || c.ServicioEstado == "pendiente_instalacion" || c.ServicioEstado == "por_instalar"
}

// cargarClientes lee la instantánea una vez, en orden estable (lo que se sortea depende del orden).
func (s *Sembrador) cargarClientes(ctx context.Context) error {
	rows, err := s.d.Pool.Query(ctx, `SELECT c.id, c.empresa_id, c.nombre, c.telefono, c.direccion,
			coalesce(sv.lat, c.lat), coalesce(sv.lon, c.lon), coalesce(sv.zona_id, c.zona_id), sv.id, coalesce(sv.estado, '')
		FROM integracion.argos_clientes c
		LEFT JOIN LATERAL (SELECT id, lat, lon, zona_id, estado FROM integracion.argos_servicios s
			WHERE s.cliente_id = c.id ORDER BY (s.estado = 'retirado'), s.id LIMIT 1) sv ON true
		WHERE c.empresa_id = $1
		ORDER BY c.id`, s.op.Empresa)
	if err != nil {
		return err
	}
	s.clientes, err = pgx.CollectRows(rows, pgx.RowToStructByPos[Cliente])
	if err != nil {
		return err
	}
	for i := range s.clientes {
		if s.clientes[i].Pendiente() {
			s.pendientes = append(s.pendientes, i)
		}
	}
	return nil
}

// clienteAl elige un cliente de la empresa demo con el generador del elemento.
func (s *Sembrador) clienteAl(r interface{ IntN(int) int }) Cliente {
	return s.clientes[r.IntN(len(s.clientes))]
}
