package mensajeria

import (
	"context"
	"log/slog"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
)

// Corte de la Graph API de llamadas en una empresa demo o retirada (docs/runbooks/demo.md §1.2).
//
// Demo: los números de una empresa de prueba son de ficción: aceptar, rechazar o colgar una llamada
// entrante, comprobar los ajustes de llamadas del número o escribirlos no llaman a Meta. El flujo de
// llamadas sigue con una respuesta simulada (la acción se da por hecha; el número cumple los requisitos
// y sus ajustes quedan aplicados), como GraphSinRed en la siembra. Llamar, el permiso y las plantillas
// (salientes) ya responden 422 empresa_demo antes de llegar aquí; si algo llegara, falla sin salir.
//
// Retirada (contrato con Argos 0.18.0 §2.5): el número es real, así que nada se da por hecho en Meta.
// Tampoco se llama: cada acción responde como si Meta no respondiera (errRetirada) y el que llama
// reintenta (la acción pendiente, los ajustes del número, la llamada huérfana); al reactivarse la
// empresa sale normal. Demo gana sobre retirada (lo de prueba nunca es real).
//
// Con la marca ilegible nada sale: Meta «no respondió» y el que llama reintenta.

// cortarGraph decide el corte para alguna de las empresas (las nil se ignoran) y lo anota en el canal.
func cortarGraph(ctx context.Context, bd demo.Consultor, cg *CanalGraph, empresas ...*int64) {
	corte, err := demo.Decidir(ctx, bd, empresas...)
	if err != nil {
		slog.WarnContext(ctx, "voz: marca de empresa de prueba ilegible; no se llama a Meta", "error", err)
		cg.ilegible = true
		return
	}
	cg.corta = cg.corta || corte == demo.CorteDemo
	cg.retirada = cg.retirada || corte == demo.CorteRetirada
}

// graphCortado envuelve la Graph API de llamadas con el corte por empresa.
type graphCortado struct{ GraphLlamadas }

// sinMeta: no se llama a Meta (corte, empresa retirada o marca ilegible).
func sinMeta(canal CanalGraph) bool { return canal.corta || canal.retirada || canal.ilegible }

// errIlegible: con la marca ilegible, como si Meta no respondiera (la acción se reintenta).
func errIlegible() error { return &ErrMetaLlamada{SinRespuesta: true} }

// errRetirada: en una empresa retirada (y ninguna demo), como si Meta no respondiera: nada se da por
// hecho y la acción se reintenta (sale al reactivarse la empresa).
func errRetirada() error { return &ErrMetaLlamada{SinRespuesta: true} }

// pospuesta: el error que responde la Graph cortada sin simular (marca ilegible o empresa retirada
// que no es demo); nil si toca simular (demo) o llamar a Meta.
func pospuesta(canal CanalGraph) error {
	switch {
	case canal.ilegible:
		return errIlegible()
	case canal.corta:
		return nil
	case canal.retirada:
		return errRetirada()
	}
	return nil
}

// Accion: en una empresa demo se da por hecha; en una retirada, error temporal.
func (g graphCortado) Accion(ctx context.Context, canal CanalGraph, callID, accion, sdp string, grabar bool) error {
	if err := pospuesta(canal); err != nil {
		return err
	}
	if canal.corta {
		return nil
	}
	return g.GraphLlamadas.Accion(ctx, canal, callID, accion, sdp, grabar)
}

// AjustesDemo: lo que «responde» un número de ficción al comprobarlo (cumple los requisitos).
var AjustesDemo = AjustesMetaLlamadas{Habilitadas: true, IconoVisible: true, Devolucion: true, LimiteMensajeria: 10000, LimiteLeido: true}

// Ajustes: en una empresa demo, AjustesDemo; en una retirada, error temporal.
func (g graphCortado) Ajustes(ctx context.Context, canal CanalGraph) (AjustesMetaLlamadas, error) {
	if err := pospuesta(canal); err != nil {
		return AjustesMetaLlamadas{}, err
	}
	if canal.corta {
		return AjustesDemo, nil
	}
	return g.GraphLlamadas.Ajustes(ctx, canal)
}

// FijarAjustes: en una empresa demo se dan por aplicados; en una retirada, error temporal (nunca
// quedan aplicados sin escribirlos en Meta).
func (g graphCortado) FijarAjustes(ctx context.Context, canal CanalGraph, a AjustesMetaLlamadas) error {
	if err := pospuesta(canal); err != nil {
		return err
	}
	if canal.corta {
		return nil
	}
	return g.GraphLlamadas.FijarAjustes(ctx, canal, a)
}

// Llamar: nunca sale en una empresa demo ni retirada.
func (g graphCortado) Llamar(ctx context.Context, canal CanalGraph, numero, sdpOferta string) (string, error) {
	if err := pospuesta(canal); err != nil {
		return "", err
	}
	if sinMeta(canal) {
		return "", demo.ErrEmpresaDemo
	}
	return g.GraphLlamadas.Llamar(ctx, canal, numero, sdpOferta)
}

// Permiso: nunca sale en una empresa demo ni retirada.
func (g graphCortado) Permiso(ctx context.Context, canal CanalGraph, numero string) (PermisoMeta, error) {
	if err := pospuesta(canal); err != nil {
		return PermisoMeta{}, err
	}
	if sinMeta(canal) {
		return PermisoMeta{}, demo.ErrEmpresaDemo
	}
	return g.GraphLlamadas.Permiso(ctx, canal, numero)
}

// Plantilla: nunca sale en una empresa demo ni retirada.
func (g graphCortado) Plantilla(ctx context.Context, canal CanalGraph, nombre, idioma string) (PlantillaMetaInfo, error) {
	if err := pospuesta(canal); err != nil {
		return PlantillaMetaInfo{}, err
	}
	if sinMeta(canal) {
		return PlantillaMetaInfo{}, demo.ErrEmpresaDemo
	}
	return g.GraphLlamadas.Plantilla(ctx, canal, nombre, idioma)
}
