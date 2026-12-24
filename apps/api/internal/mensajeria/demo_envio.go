package mensajeria

import (
	"context"
	"log/slog"
	"net/http"
	"time"

	"github.com/google/uuid"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
)

// EsperaMarcaDemo: si no se pudo leer la marca de empresa de prueba, el envío se pospone (snooze,
// sin gastar intentos) y nunca se descarta.
const EsperaMarcaDemo = 30 * time.Second

// empresa del número (la dueña; con un préstamo, distinta de la del mensaje).
func (r *resuelto) empresa() *int64 {
	if r == nil || r.fila == nil {
		return nil
	}
	return r.fila.EmpresaID
}

// cortarDemo decide, antes de llamar al canal, si un envío es de una empresa de prueba
// (docs/runbooks/demo.md §1.2): entonces no sale y queda como enviado y entregado con un id
// «demo:…» (el panel lo muestra enviado). espera > 0: no sale ahora y se reintenta después, sin
// gastar intentos: la marca no se pudo leer (EsperaMarcaDemo) o la empresa está retirada
// (demo.EsperaRetirada: nunca queda entregado; sale cuando Argos la reactive, y un aviso que vence
// mientras tanto queda fallido por el vencimiento de siempre).
func cortarDemo(ctx context.Context, empresas ...*int64) (res Resultado, corta bool, espera time.Duration) {
	bd := nucleo.BDDe(ctx)
	if bd == nil {
		slog.ErrorContext(ctx, "mensajería: sin base para leer la marca de empresa de prueba; se pospone el envío")
		return Resultado{}, false, EsperaMarcaDemo
	}
	corte, err := demo.Decidir(ctx, bd, empresas...)
	if err != nil {
		slog.WarnContext(ctx, "mensajería: marca de empresa de prueba ilegible; se pospone el envío", "error", err)
		return Resultado{}, false, EsperaMarcaDemo
	}
	switch corte {
	case demo.CorteDemo:
		return Resultado{ProveedorID: "demo:" + uuid.NewString(), Entregado: true}, true, 0
	case demo.CorteRetirada:
		slog.InfoContext(ctx, "mensajería: empresa retirada; el envío se pospone hasta que se reactive", "motivo", demo.MotivoEmpresaRetirada)
		return Resultado{}, false, demo.EsperaRetirada
	}
	return Resultado{}, false, 0
}

// rechazarDemo: una acción que llamaría a una persona (voz, SIP) en una empresa de prueba responde
// 422 empresa_demo; en una empresa retirada, 422 empresa_retirada; con la marca ilegible, 503 (se
// puede reintentar).
func rechazarDemo(ctx context.Context, bd demo.Consultor, empresas ...*int64) error {
	return rechazarDemoCon(ctx, bd, "Esta es una empresa de prueba: las llamadas no salen",
		"Esta empresa ya no está activa en Argos: las llamadas no salen mientras no se reactive", empresas...)
}

// rechazarDemoMeta: «Probar» un número de una empresa de prueba no consulta a Meta (sus números son
// de ficción): 422 empresa_demo; en una empresa retirada, 422 empresa_retirada; con la marca
// ilegible, 503.
func rechazarDemoMeta(ctx context.Context, bd demo.Consultor, empresas ...*int64) error {
	return rechazarDemoCon(ctx, bd, "Esta es una empresa de prueba: Iris no consulta a WhatsApp por sus números",
		"Esta empresa ya no está activa en Argos: Iris no consulta a WhatsApp por sus números mientras no se reactive", empresas...)
}

func rechazarDemoCon(ctx context.Context, bd demo.Consultor, detalleDemo, detalleRetirada string, empresas ...*int64) error {
	if bd == nil {
		return nucleo.NuevoProblema(http.StatusServiceUnavailable, "marca_demo_ilegible", "Intenta de nuevo", "No se pudo comprobar la empresa")
	}
	corte, err := demo.Decidir(ctx, bd, empresas...)
	if err != nil {
		return nucleo.NuevoProblema(http.StatusServiceUnavailable, "marca_demo_ilegible", "Intenta de nuevo", "No se pudo comprobar la empresa")
	}
	switch corte {
	case demo.CorteDemo:
		return nucleo.ReglaNegocio("empresa_demo", detalleDemo)
	case demo.CorteRetirada:
		return nucleo.ReglaNegocio(demo.MotivoEmpresaRetirada, detalleRetirada)
	}
	return nil
}
