package notificaciones

import "context"

// CortaDemo expone cortaDemo a las pruebas.
func (m *Modulo) CortaDemo(ctx context.Context, consulta string, id int64) (bool, error) {
	return m.cortaDemo(ctx, consulta, id)
}

// Consultas reales de la empresa del correo y del dispositivo.
const (
	ConsultaEmpresaCorreo      = consultaEmpresaCorreo
	ConsultaEmpresaDispositivo = consultaEmpresaDispositivo
)
