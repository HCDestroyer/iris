// Package demo: empresas de prueba (docs/runbooks/demo.md). El demo vive en la instalación real
// como una empresa marcada `demo` (nucleo.empresas.demo). Cada salida real (WhatsApp, correo,
// push, voz, escrituras de Argos que llegan a equipos) pregunta Cortar o Decidir con la empresa del
// envío: en una empresa demo no sale. Tampoco en una empresa retirada (Argos la desactivó o salió de
// su alcance: contrato 0.18.0 §2.5), pero lo de una retirada se pospone y nunca se da por enviado.
// Además, los destinos ficticios se rechazan siempre (ficticio.go).
// No hay apagado global de la instalación.
package demo

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
)

var (
	// ErrEmpresaDemo: el envío es de una empresa de prueba; no sale.
	ErrEmpresaDemo = errors.New("empresa de prueba: no sale ningún envío")
	// ErrMarcaIlegible: no se pudo leer si la empresa es demo. El envío se REINTENTA después; nunca
	// se descarta (una falla de base no puede perder el mensaje de un cliente real).
	ErrMarcaIlegible = errors.New("no se pudo leer la marca de empresa de prueba; se reintenta")
)

// Consultor es lo que el demo necesita de la base (pool o transacción).
type Consultor interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}

// Vigencia del caché de empresas demo en cada proceso.
const Vigencia = 15 * time.Second

var cache struct {
	sync.Mutex
	vence     time.Time
	demo      map[int64]bool
	retiradas map[int64]bool
}

// Invalidar olvida el caché (al marcar o desmarcar una empresa, o al retirarla o reactivarla, en
// este proceso; los demás lo renuevan a los 15 s).
func Invalidar() {
	cache.Lock()
	cache.vence = time.Time{}
	cache.Unlock()
}

// EsDemo dice si la empresa está marcada como demo.
func EsDemo(ctx context.Context, bd Consultor, empresa int64) (bool, error) {
	es, _, err := marcas(ctx, bd, empresa)
	return es, err
}

// EsRetirada dice si la empresa está retirada (contrato con Argos 0.18.0 §2.5).
func EsRetirada(ctx context.Context, bd Consultor, empresa int64) (bool, error) {
	_, retirada, err := marcas(ctx, bd, empresa)
	return retirada, err
}

// Marcas dice, de una lectura del caché, si la empresa es demo y si está retirada. Con la marca
// ilegible devuelve ErrMarcaIlegible (el que llama pospone, nunca descarta).
func Marcas(ctx context.Context, bd Consultor, empresa int64) (esDemo, retirada bool, err error) {
	esDemo, retirada, err = marcas(ctx, bd, empresa)
	if err != nil {
		return false, false, fmt.Errorf("%w: %w", ErrMarcaIlegible, err)
	}
	return esDemo, retirada, nil
}

// marcas lee del caché si la empresa es demo y si está retirada.
func marcas(ctx context.Context, bd Consultor, empresa int64) (esDemo, retirada bool, err error) {
	cache.Lock()
	defer cache.Unlock()
	if time.Now().After(cache.vence) {
		rows, err := bd.Query(ctx, `SELECT id, demo, NOT activa FROM nucleo.empresas WHERE demo OR NOT activa`)
		if err != nil {
			return false, false, err
		}
		type fila struct {
			ID       int64
			Demo     bool
			Retirada bool
		}
		filas, err := pgx.CollectRows(rows, pgx.RowToStructByPos[fila])
		if err != nil {
			return false, false, err
		}
		cache.demo = make(map[int64]bool, len(filas))
		cache.retiradas = make(map[int64]bool, len(filas))
		for _, f := range filas {
			cache.demo[f.ID] = f.Demo
			cache.retiradas[f.ID] = f.Retirada
		}
		cache.vence = time.Now().Add(Vigencia)
	}
	return cache.demo[empresa], cache.retiradas[empresa], nil
}

// Cortar dice si un envío de alguna de las empresas dadas (las nil se ignoran) no debe salir: es
// demo o está retirada. Con la marca ilegible devuelve ErrMarcaIlegible: el que llama reintenta
// después. No separa demo de retirada: lo que hace algo real (envíos, acciones que se rechazan, la
// Graph API de llamadas) usa Decidir, porque a una retirada nunca se le da nada por hecho ni se le
// responde «empresa de prueba».
func Cortar(ctx context.Context, bd Consultor, empresas ...*int64) (bool, error) {
	c, err := Decidir(ctx, bd, empresas...)
	return c != Sale, err
}

// Corte es lo que hace un envío en cola según sus empresas.
type Corte int

const (
	// Sale: ninguna empresa es demo ni está retirada; el envío sale normal.
	Sale Corte = iota
	// CorteDemo: alguna empresa es de prueba; no sale y queda como enviado («demo:…»).
	CorteDemo
	// CorteRetirada: alguna empresa está retirada (y ninguna es demo). No sale y NUNCA queda como
	// enviado o entregado: se pospone (EsperaRetirada) hasta que la empresa se reactive.
	CorteRetirada
)

// EsperaRetirada: un envío en cola de una empresa retirada se pospone este tiempo (sin gastar
// intentos) y vuelve a mirar; al reactivarse la empresa sale en el siguiente intento.
const EsperaRetirada = 5 * time.Minute

// MotivoEmpresaRetirada: el motivo con que se pospone (o se descarta) lo de una empresa retirada.
const MotivoEmpresaRetirada = "empresa_retirada"

// Decidir dice qué hace un envío en cola de alguna de las empresas dadas (las nil se ignoran): demo
// gana sobre retirada (lo de prueba nunca es real). Con la marca ilegible devuelve ErrMarcaIlegible:
// el que llama reintenta después.
func Decidir(ctx context.Context, bd Consultor, empresas ...*int64) (Corte, error) {
	corte := Sale
	for _, e := range empresas {
		if e == nil {
			continue
		}
		es, retirada, err := marcas(ctx, bd, *e)
		if err != nil {
			return Sale, fmt.Errorf("%w: %w", ErrMarcaIlegible, err)
		}
		if es {
			return CorteDemo, nil
		}
		if retirada {
			corte = CorteRetirada
		}
	}
	return corte, nil
}

// Historia de la siembra ------------------------------------------------------------------------

type claveHistoria struct{}

// ConHistoria marca el contexto como parte de la historia que genera `iris demo`. Solo lo pone el
// comando (la clave no es exportable): ninguna petición HTTP puede traerla. Los eventos emitidos con
// ella quedan marcados en el outbox y no salen como webhooks a Argos si su empresa es demo.
func ConHistoria(ctx context.Context) context.Context {
	return context.WithValue(ctx, claveHistoria{}, true)
}

// EsHistoria dice si el contexto es de la siembra del demo.
func EsHistoria(ctx context.Context) bool { v, _ := ctx.Value(claveHistoria{}).(bool); return v }

// PrefijoHistoria del RequestID de la siembra (solo para leer la auditoría; el filtro no depende de
// él). La cabecera X-Request-ID nunca puede traerlo.
const PrefijoHistoria = "demo-historia:"

// Marca desde Argos -------------------------------------------------------------------------------

// AplicarMarcaArgos: Argos trajo la empresa con es_demo (canje, enlace o relectura de empresas,
// contrato §15 y §2.5). true la marca con origen argos; false no la desmarca nunca (la marca no
// cambia desde Argos). Si un administrador del servidor la quitó a la fuerza (iris empresa demo
// --quitar --forzar: demo_quitada_en), es_demo ya no la vuelve a encender. Devuelve si cambió.
func AplicarMarcaArgos(ctx context.Context, tx pgx.Tx, empresa int64, esDemo bool) (bool, error) {
	if !esDemo {
		return false, nil
	}
	tag, err := tx.Exec(ctx, `UPDATE nucleo.empresas SET demo = true, demo_origen = 'argos', demo_marcada_en = now(),
		demo_marcada_por = NULL, version = version + 1, updated_at = now()
		WHERE id = $1 AND (NOT demo OR demo_origen <> 'argos') AND demo_quitada_en IS NULL`, empresa)
	if err != nil {
		return false, err
	}
	if tag.RowsAffected() > 0 {
		Invalidar()
	}
	return tag.RowsAffected() > 0, nil
}
