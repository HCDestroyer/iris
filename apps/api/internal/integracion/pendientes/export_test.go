package pendientes

import (
	"context"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
)

// FijarLeerMarcas cambia cómo se lee la marca demo y de retiro (para simular una base que no
// responde); devuelve la función que la restaura.
func FijarLeerMarcas(f func(ctx context.Context, bd demo.Consultor, empresa int64) (bool, bool, error)) func() {
	antes := leerMarcas
	leerMarcas = f
	return func() { leerMarcas = antes }
}

// ErrReemplazo expone errReemplazo (reintentar un cambio de tipo a la vez).
var ErrReemplazo = errReemplazo
