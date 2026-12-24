package notificaciones

import (
	"context"
	"time"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
)

// demoEspera: con la marca de empresa de prueba ilegible, el envío se pospone este tiempo.
const demoEspera = 30 * time.Second

// Consultas de la empresa de cada envío (un parámetro: el id del correo o del dispositivo).
const (
	consultaEmpresaCorreo      = `SELECT empresa_id FROM notificaciones.correos WHERE id = $1`
	consultaEmpresaDispositivo = `SELECT empresa_id FROM notificaciones.dispositivos WHERE id = $1`
)

// cortaDemo lee la empresa del envío (consulta con un parámetro, el id) y dice qué hace: sale, demo
// (no sale y queda como enviado) o retirada (no sale ni queda como enviado: se pospone).
func (m *Modulo) cortaDemo(ctx context.Context, consulta string, id int64) (demo.Corte, error) {
	bd := nucleo.BDDe(ctx)
	if bd == nil {
		return demo.Sale, demo.ErrMarcaIlegible
	}
	var empresa *int64
	if err := bd.QueryRow(ctx, consulta, id).Scan(&empresa); err != nil {
		return demo.Sale, err
	}
	return demo.Decidir(ctx, bd, empresa)
}
