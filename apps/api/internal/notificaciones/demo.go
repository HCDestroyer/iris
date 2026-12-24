package notificaciones

import (
	"context"
	"time"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
)

// demoEspera: con la marca de empresa de prueba ilegible, el envío se pospone este tiempo.
const demoEspera = 30 * time.Second

// cortaDemo lee la empresa del envío (consulta con un parámetro, el id) y dice si es de prueba.
func (m *Modulo) cortaDemo(ctx context.Context, consulta string, id int64) (bool, error) {
	bd := nucleo.BDDe(ctx)
	if bd == nil {
		return false, demo.ErrMarcaIlegible
	}
	var empresa *int64
	if err := bd.QueryRow(ctx, consulta, id).Scan(&empresa); err != nil {
		return false, err
	}
	return demo.Cortar(ctx, bd, empresa)
}
