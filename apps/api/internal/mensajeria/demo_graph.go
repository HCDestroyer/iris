package mensajeria

import (
	"context"
	"log/slog"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
)

// Corte de la Graph API de llamadas en una empresa demo o retirada (docs/runbooks/demo.md §1.2). Los
// números de una empresa de prueba son de ficción: aceptar, rechazar o colgar una llamada entrante,
// comprobar los ajustes de llamadas del número o escribirlos no llaman a Meta. El flujo de llamadas
// sigue con una respuesta simulada (la acción se da por hecha; el número cumple los requisitos y sus
// ajustes quedan aplicados), como GraphSinRed en la siembra. Llamar, el permiso y las plantillas
// (salientes) ya responden 422 empresa_demo antes de llegar aquí; si algo llegara, falla sin salir.
// Con la marca ilegible nada sale: Meta «no respondió» y el que llama reintenta.

// cortarGraph decide el corte para alguna de las empresas (las nil se ignoran) y lo anota en el canal.
func cortarGraph(ctx context.Context, bd demo.Consultor, cg *CanalGraph, empresas ...*int64) {
	corta, err := demo.Cortar(ctx, bd, empresas...)
	if err != nil {
		slog.WarnContext(ctx, "voz: marca de empresa de prueba ilegible; no se llama a Meta", "error", err)
		cg.ilegible = true
		return
	}
	cg.corta = cg.corta || corta
}

// graphCortado envuelve la Graph API de llamadas con el corte por empresa.
type graphCortado struct{ GraphLlamadas }

// sinMeta: no se llama a Meta (corte o marca ilegible).
func sinMeta(canal CanalGraph) bool { return canal.corta || canal.ilegible }

// errIlegible: con la marca ilegible, como si Meta no respondiera (la acción se reintenta).
func errIlegible() error { return &ErrMetaLlamada{SinRespuesta: true} }

// Accion: en una empresa demo se da por hecha.
func (g graphCortado) Accion(ctx context.Context, canal CanalGraph, callID, accion, sdp string, grabar bool) error {
	if canal.ilegible {
		return errIlegible()
	}
	if canal.corta {
		return nil
	}
	return g.GraphLlamadas.Accion(ctx, canal, callID, accion, sdp, grabar)
}

// AjustesDemo: lo que «responde» un número de ficción al comprobarlo (cumple los requisitos).
var AjustesDemo = AjustesMetaLlamadas{Habilitadas: true, IconoVisible: true, Devolucion: true, LimiteMensajeria: 10000, LimiteLeido: true}

// Ajustes: en una empresa demo, AjustesDemo.
func (g graphCortado) Ajustes(ctx context.Context, canal CanalGraph) (AjustesMetaLlamadas, error) {
	if canal.ilegible {
		return AjustesMetaLlamadas{}, errIlegible()
	}
	if canal.corta {
		return AjustesDemo, nil
	}
	return g.GraphLlamadas.Ajustes(ctx, canal)
}

// FijarAjustes: en una empresa demo se dan por aplicados.
func (g graphCortado) FijarAjustes(ctx context.Context, canal CanalGraph, a AjustesMetaLlamadas) error {
	if canal.ilegible {
		return errIlegible()
	}
	if canal.corta {
		return nil
	}
	return g.GraphLlamadas.FijarAjustes(ctx, canal, a)
}

// Llamar: nunca sale en una empresa demo.
func (g graphCortado) Llamar(ctx context.Context, canal CanalGraph, numero, sdpOferta string) (string, error) {
	if sinMeta(canal) {
		return "", demo.ErrEmpresaDemo
	}
	return g.GraphLlamadas.Llamar(ctx, canal, numero, sdpOferta)
}

// Permiso: nunca sale en una empresa demo.
func (g graphCortado) Permiso(ctx context.Context, canal CanalGraph, numero string) (PermisoMeta, error) {
	if sinMeta(canal) {
		return PermisoMeta{}, demo.ErrEmpresaDemo
	}
	return g.GraphLlamadas.Permiso(ctx, canal, numero)
}

// Plantilla: nunca sale en una empresa demo.
func (g graphCortado) Plantilla(ctx context.Context, canal CanalGraph, nombre, idioma string) (PlantillaMetaInfo, error) {
	if sinMeta(canal) {
		return PlantillaMetaInfo{}, demo.ErrEmpresaDemo
	}
	return g.GraphLlamadas.Plantilla(ctx, canal, nombre, idioma)
}
