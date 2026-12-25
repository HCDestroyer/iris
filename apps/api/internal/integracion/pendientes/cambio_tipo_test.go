package pendientes_test

import (
	"errors"
	"net/http"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/integracion/pendientes"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
)

// Reintentar un cambiar_tipo que otra persona ya reemplazó o resolvió a la vez (el UPDATE no encuentra
// el pendiente en fallido_negocio): 409 conflicto_version, nunca un 500. El caso completo, con dos
// reintentos simultáneos, está en campo (TestCambioTipoReintentarALaVez).
func TestReemplazoDeCambioTipoConcurrente(t *testing.T) {
	var p *nucleo.Problema
	if err := pendientes.ErrReemplazo(pgx.ErrNoRows, 41); !errors.As(err, &p) || p.Status != http.StatusConflict || p.Codigo() != "conflicto_version" {
		t.Fatalf("sin filas: %v", err)
	}
	otro := errors.New("la base no responde")
	if err := pendientes.ErrReemplazo(otro, 41); !errors.Is(err, otro) {
		t.Fatalf("otro error: %v", err)
	}
}
