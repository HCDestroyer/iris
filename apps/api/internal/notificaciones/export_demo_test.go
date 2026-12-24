package notificaciones

import (
	"context"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
)

// CortaDemo expone cortaDemo a las pruebas: true si el envío no sale (demo o retirada).
func (m *Modulo) CortaDemo(ctx context.Context, consulta string, id int64) (bool, error) {
	c, err := m.cortaDemo(ctx, consulta, id)
	return c != demo.Sale, err
}

// DecidirDemo expone cortaDemo con el corte completo (sale, demo o retirada).
func (m *Modulo) DecidirDemo(ctx context.Context, consulta string, id int64) (demo.Corte, error) {
	return m.cortaDemo(ctx, consulta, id)
}

// Consultas reales de la empresa del correo y del dispositivo.
const (
	ConsultaEmpresaCorreo      = consultaEmpresaCorreo
	ConsultaEmpresaDispositivo = consultaEmpresaDispositivo
)
