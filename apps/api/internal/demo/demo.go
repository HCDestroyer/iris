// Package demo es la siembra del demo de Argos + Iris (`iris demo --empresa N`,
// docs/runbooks/demo.md): sobre los clientes que trajo la sincronización con Argos, llena una
// empresa de prueba (nucleo.empresas.demo) con actividad creíble. Nunca toca otra empresa.
// Es determinista por semilla e idempotente: cada cosa generada queda en demo.registro con una
// clave estable y, al volver a correr, se completa lo que falte sin duplicar.
package demo

import (
	"context"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/HCDestroyer/iris/apps/api/internal/agenda"
	"github.com/HCDestroyer/iris/apps/api/internal/campo"
	"github.com/HCDestroyer/iris/apps/api/internal/comercial"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/conector"
	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad"
	"github.com/HCDestroyer/iris/apps/api/internal/soporte"
)

// TopesPortal son los topes anti spam del portal para la siembra: el demo escribe en segundos la
// historia de meses de muchos clientes, y los topes cuentan por la hora real de escritura.
var TopesPortal = soporte.LimitesPortal{TicketsAbiertos: 1 << 20, TicketsPorHora: 1 << 20, MensajesPorMinuto: 1 << 20}

// MinimoClientes es el piso de clientes sincronizados por defecto (el demo es «más de 1000»).
const MinimoClientes = 1000

var (
	// ErrNoEsDemo: la empresa no está marcada como empresa de prueba.
	ErrNoEsDemo = errors.New("la empresa no está marcada como empresa de prueba (iris empresa demo, o es_demo desde Argos)")
	// ErrActividadAjena: la base tiene actividad que no generó el demo.
	ErrActividadAjena = errors.New("la base tiene actividad que no es del demo; iris demo solo corre en una instalación dedicada")
	// ErrEmpresaInactiva: la empresa está retirada (Argos la desactivó o la sacó del alcance): sus
	// datos son solo de lectura y no se siembra nada en ella.
	ErrEmpresaInactiva = errors.New("la empresa está retirada (inactiva en Argos o fuera del alcance): no se siembra en ella")
)

// Opciones de una corrida.
type Opciones struct {
	// Empresa de prueba (id de Argos). El demo nunca toca otra.
	Empresa int64
	// Semilla (≥ 0): misma semilla y misma fecha, mismo demo.
	Semilla int64
	// Hoy es la fecha de referencia (en America/Guatemala); cero = hoy.
	Hoy time.Time
	// Minimo de clientes sincronizados de Argos; 0 = MinimoClientes.
	Minimo int
	// Escala multiplica las cantidades (1 = las del runbook; las pruebas usan menos).
	Escala float64
	// Salida recibe el resumen y, una sola vez, las contraseñas de los usuarios nuevos.
	Salida io.Writer
}

// Dependencias: la base y los módulos cuyos casos de uso escribe el demo. Cada módulo se arma
// con el reloj de la siembra (cmd/iris los arma como el servidor, sin conectores que salgan).
type Dependencias struct {
	Pool      *pgxpool.Pool
	Identidad *identidad.Modulo
	Soporte   func(reloj func() time.Time) *soporte.Modulo
	// Campo arma agenda y campo con el reloj de la siembra (campo con la agenda).
	Campo func(reloj func() time.Time) (*agenda.Modulo, *campo.Modulo)
	// Comercial arma comercial con el reloj y el campo de la siembra (lector de planes:
	// PlanesInstantanea; sin Documentos, los PDF se generan al pedirlos).
	Comercial func(reloj func() time.Time, cmp *campo.Modulo) *comercial.Modulo
	// Mensajeria arma la mensajería con el reloj, el soporte y la cola en línea de la siembra, sin red
	// hacia Meta (ModuloMensajeria).
	Mensajeria func(reloj func() time.Time, sop *soporte.Modulo, encolar conector.Encolador) *mensajeria.Modulo
}

// Resumen de la corrida: por área, cuántos se crearon y cuántos ya estaban.
type Resumen struct {
	Corrida  int64          `json:"corrida"`
	Clientes int            `json:"clientes"`
	Empresa  int64          `json:"empresa"`
	Creados  map[string]int `json:"creados"`
	Previos  map[string]int `json:"previos"`
	Duracion string         `json:"duracion"`
}

// Sembrador lleva el estado de una corrida.
type Sembrador struct {
	d       Dependencias
	op      Opciones
	rng     *rand.Rand
	ctx     context.Context // actor sistema, canal consola, con la base
	corrida int64
	res     Resumen

	zona       *time.Location
	limite     time.Time // nada de la historia pasa de aquí (ahora, o el fin de --hoy)
	reloj      *Reloj
	permisos   contexto.Permisos
	clientes   []Cliente
	pendientes []int // índices en clientes con el servicio pendiente de instalación
	sop        *soporte.Modulo
	ag         *agenda.Modulo
	cmp        *campo.Modulo
	com        *comercial.Modulo
	msj        *mensajeria.Modulo
	cola       *colaEnLinea
	columnas   map[string][]string // columnas de fecha por tabla (fechas.go)
}

// escala aplica Opciones.Escala a una cantidad (al menos 1).
func (s *Sembrador) escala(n int) int {
	return max(1, int(float64(n)*s.op.Escala))
}

// Correr siembra (o completa) el demo.
func Correr(ctx context.Context, d Dependencias, op Opciones) (Resumen, error) {
	if op.Empresa <= 0 {
		return Resumen{}, errors.New("falta --empresa (el id de Argos de la empresa de prueba)")
	}
	if op.Semilla < 0 {
		return Resumen{}, errors.New("la semilla debe ser 0 o mayor")
	}
	if op.Minimo <= 0 {
		op.Minimo = MinimoClientes
	}
	if op.Escala <= 0 {
		op.Escala = 1
	}
	if op.Salida == nil {
		op.Salida = io.Discard
	}
	zona := zonaGuatemala()
	if op.Hoy.IsZero() {
		op.Hoy = time.Now().In(zona)
	}
	op.Hoy = time.Date(op.Hoy.Year(), op.Hoy.Month(), op.Hoy.Day(), 0, 0, 0, 0, zona)
	s := &Sembrador{
		d: d, op: op,
		// La semilla decide todo lo generado salvo las contraseñas (crypto/rand, nunca derivables).
		// Pseudoaleatorio a propósito: lo generado debe repetirse con la misma semilla.
		rng: rand.New(rand.NewPCG(uint64(op.Semilla), 0x1e15de30)), //nolint:gosec // G404 y G115: determinista a propósito; semilla ≥ 0 comprobada arriba

		ctx:      historia(nucleo.ConBD(contexto.Sistema(ctx, contexto.CanalConsola), d.Pool)),
		res:      Resumen{Creados: map[string]int{}, Previos: map[string]int{}},
		zona:     zona,
		reloj:    &Reloj{},
		permisos: todosLosPermisos(),
	}
	// La historia llega hasta ahora (o hasta las 18:00 de --hoy, si es otro día).
	s.limite = time.Now()
	if fin := op.Hoy.Add(18 * time.Hour); fin.Before(s.limite) {
		s.limite = fin
	}
	s.reloj.fijar(s.limite)
	if d.Soporte != nil {
		s.sop = d.Soporte(s.reloj.Ahora)
	}
	if d.Campo != nil {
		s.ag, s.cmp = d.Campo(s.reloj.Ahora)
	}
	if d.Comercial != nil {
		s.com = d.Comercial(s.reloj.Ahora, s.cmp)
	}
	s.cola = &colaEnLinea{}
	if d.Mensajeria != nil {
		s.msj = d.Mensajeria(s.reloj.Ahora, s.sop, s.cola.encolar)
	}
	if err := s.comprobar(ctx); err != nil {
		return s.res, err
	}
	if err := s.abrirCorrida(ctx); err != nil {
		return s.res, err
	}
	if err := s.cargarClientes(ctx); err != nil {
		return s.res, err
	}
	inicio := time.Now()
	pasos := []struct {
		nombre string
		f      func(context.Context) error
	}{
		{"usuarios", s.usuarios},
		{"tickets", s.tickets},
		{"campo", s.campoYAgenda},
		{"ventas", s.ventas},
		{"bandeja", s.bandeja},
	}
	for _, p := range pasos {
		if err := p.f(ctx); err != nil {
			s.cerrarCorrida(ctx, "fallida")
			return s.res, fmt.Errorf("%s: %w", p.nombre, err)
		}
	}
	s.res.Duracion = time.Since(inicio).Round(time.Second).String()
	s.cerrarCorrida(ctx, "completa")
	s.imprimirResumen()
	return s.res, nil
}

func zonaGuatemala() *time.Location {
	z, err := time.LoadLocation("America/Guatemala")
	if err != nil {
		return time.FixedZone("America/Guatemala", -6*3600)
	}
	return z
}

// comprobar: la empresa existe y está marcada demo, la última sincronización con Argos terminó
// completa, tiene suficientes clientes y no tiene actividad ajena al demo. Nunca mira otra empresa.
func (s *Sembrador) comprobar(ctx context.Context) error {
	db := s.d.Pool
	e := s.op.Empresa
	s.res.Empresa = e
	var demo, activa bool
	err := db.QueryRow(ctx, `SELECT demo, activa FROM nucleo.empresas WHERE id = $1`, e).Scan(&demo, &activa)
	if errors.Is(err, pgx.ErrNoRows) {
		return fmt.Errorf("la empresa %d no existe en Iris: sincroniza primero la empresa demo de Argos", e)
	}
	if err != nil {
		return err
	}
	if !demo {
		return fmt.Errorf("%w: empresa %d", ErrNoEsDemo, e)
	}
	if !activa {
		return fmt.Errorf("%w: empresa %d", ErrEmpresaInactiva, e)
	}
	var estado string
	err = db.QueryRow(ctx, `SELECT s.estado FROM integracion.argos_sincronizaciones s
		JOIN integracion.conectores c ON c.id = s.conector_id AND c.sistema = 'argosisp' AND c.estado = 'activo'
		ORDER BY s.iniciada_en DESC, s.id DESC LIMIT 1`).Scan(&estado)
	if errors.Is(err, pgx.ErrNoRows) {
		return errors.New("la sincronización con Argos no ha empezado (conector activo)")
	}
	if err != nil {
		return err
	}
	if estado != "completa" {
		return fmt.Errorf("la última sincronización con Argos está %q; espera a que termine completa", estado)
	}
	if err := db.QueryRow(ctx, `SELECT count(*) FROM integracion.argos_clientes WHERE empresa_id = $1`, e).Scan(&s.res.Clientes); err != nil {
		return err
	}
	if s.res.Clientes < s.op.Minimo {
		return fmt.Errorf("la empresa %d tiene %d clientes sincronizados de Argos y el demo pide al menos %d (--minimo)", e, s.res.Clientes, s.op.Minimo)
	}
	var ajenos int64
	err = db.QueryRow(ctx, `SELECT
		  (SELECT count(*) FROM soporte.tickets x WHERE x.empresa_id = $1 AND NOT EXISTS (SELECT 1 FROM demo.registro r WHERE r.entidad = 'ticket' AND r.entidad_id = x.id))
		+ (SELECT count(*) FROM campo.ordenes x WHERE x.empresa_id = $1 AND NOT EXISTS (SELECT 1 FROM demo.registro r WHERE r.entidad = 'orden' AND r.entidad_id = x.id))
		+ (SELECT count(*) FROM mensajeria.conversaciones x WHERE x.empresa_id = $1 AND NOT EXISTS (SELECT 1 FROM demo.registro r WHERE r.entidad = 'conversacion' AND r.entidad_id = x.id))
		+ (SELECT count(*) FROM comercial.prospectos x WHERE x.empresa_id = $1 AND NOT EXISTS (SELECT 1 FROM demo.registro r WHERE r.entidad = 'prospecto' AND r.entidad_id = x.id))`, e).Scan(&ajenos)
	if err != nil {
		return err
	}
	if ajenos > 0 {
		return fmt.Errorf("%w (%d tickets, órdenes, conversaciones o prospectos de la empresa %d)", ErrActividadAjena, ajenos, e)
	}
	return nil
}

// abrirCorrida registra la corrida. Otra semilla sobre un demo ya sembrado se rechaza.
func (s *Sembrador) abrirCorrida(ctx context.Context) error {
	var semilla int64
	err := s.d.Pool.QueryRow(ctx, `SELECT semilla FROM demo.corridas c WHERE c.empresa_id = $1
		AND EXISTS (SELECT 1 FROM demo.registro r WHERE r.corrida_id = c.id AND r.entidad <> 'usuario')
		ORDER BY id DESC LIMIT 1`, s.op.Empresa).Scan(&semilla)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
	case err != nil:
		return err
	case semilla != s.op.Semilla:
		return fmt.Errorf("el demo ya está sembrado con la semilla %d; para usar otra, primero --reiniciar", semilla)
	}
	return s.d.Pool.QueryRow(ctx, `INSERT INTO demo.corridas (empresa_id, semilla, hoy) VALUES ($1, $2, $3) RETURNING id`,
		s.op.Empresa, s.op.Semilla, s.op.Hoy.Format(time.DateOnly)).Scan(&s.corrida)
}

func (s *Sembrador) cerrarCorrida(ctx context.Context, estado string) {
	s.res.Corrida = s.corrida
	_, _ = s.d.Pool.Exec(context.WithoutCancel(ctx), `UPDATE demo.corridas SET estado = $2, resumen = $3,
		terminada_en = now(), updated_at = now() WHERE id = $1`, s.corrida, estado, s.res)
}

// registrado devuelve el id de la clave, si ya existe.
func (s *Sembrador) registrado(ctx context.Context, clave string) (int64, bool, error) {
	var id int64
	err := s.d.Pool.QueryRow(ctx, `SELECT entidad_id FROM demo.registro WHERE clave = $1`, clave).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, false, nil
	}
	return id, err == nil, err
}

func (s *Sembrador) registrar(ctx context.Context, clave, entidad string, id int64) error {
	_, err := s.d.Pool.Exec(ctx, `INSERT INTO demo.registro (clave, empresa_id, entidad, entidad_id, corrida_id) VALUES ($1, $2, $3, $4, $5)
		ON CONFLICT (clave) DO NOTHING`, clave, s.op.Empresa, entidad, id, s.corrida)
	return err
}

func (s *Sembrador) imprimirResumen() {
	w := s.op.Salida
	_, _ = fmt.Fprintf(w, "Demo sembrado en la empresa %d (corrida %d, semilla %d, hoy %s): %d clientes de Argos.\n",
		s.op.Empresa, s.res.Corrida, s.op.Semilla, s.op.Hoy.Format(time.DateOnly), s.res.Clientes)
	for _, area := range []string{"usuarios", "tickets", "tickets_escalados", "tickets_fusionados", "encuestas", "ordenes", "prospectos",
		"conversaciones", "tickets_conversacion", "llamadas"} {
		_, _ = fmt.Fprintf(w, "  %-20s %d nuevos, %d ya estaban\n", area, s.res.Creados[area], s.res.Previos[area])
	}
	_, _ = fmt.Fprintf(w, "Duración: %s\n", s.res.Duracion)
}
