// Package demo es la siembra del demo de Argos + Iris (`iris demo`, docs/runbooks/demo.md): sobre
// los clientes que trajo la primera sincronización con Argos, llena Iris con actividad creíble.
// Solo corre en una instalación con IRIS_DEMO=1 (nucleo/demo), que además corta todo envío real.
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

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
	modo "github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad"
	"github.com/HCDestroyer/iris/apps/api/internal/soporte"
)

// TopesPortal son los topes anti spam del portal para la siembra: el demo escribe en segundos la
// historia de meses de muchos clientes, y los topes cuentan por la hora real de escritura.
var TopesPortal = soporte.LimitesPortal{TicketsAbiertos: 1 << 20, TicketsPorHora: 1 << 20, MensajesPorMinuto: 1 << 20}

// MinimoClientes es el piso de clientes sincronizados por defecto (el demo es «más de 1000»).
const MinimoClientes = 1000

var (
	// ErrSinBandera: la instalación no tiene IRIS_DEMO=1.
	ErrSinBandera = errors.New("iris demo solo corre en una instalación de demostración (IRIS_DEMO=1 en el entorno de api, worker y mensajeria)")
	// ErrActividadAjena: la base tiene actividad que no generó el demo.
	ErrActividadAjena = errors.New("la base tiene actividad que no es del demo; iris demo solo corre en una instalación dedicada")
)

// Opciones de una corrida.
type Opciones struct {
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
}

// Resumen de la corrida: por área, cuántos se crearon y cuántos ya estaban.
type Resumen struct {
	Corrida  int64          `json:"corrida"`
	Clientes int            `json:"clientes"`
	Empresas []int64        `json:"empresas"`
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
}

// escala aplica Opciones.Escala a una cantidad (al menos 1).
func (s *Sembrador) escala(n int) int {
	return max(1, int(float64(n)*s.op.Escala))
}

// Correr siembra (o completa) el demo.
func Correr(ctx context.Context, d Dependencias, op Opciones) (Resumen, error) {
	if !modo.Activo() {
		return Resumen{}, ErrSinBandera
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

		ctx:      nucleo.ConBD(contexto.Sistema(ctx, contexto.CanalConsola), d.Pool),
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

// comprobar: conector de Argos activo, primera sincronización completa, suficientes clientes y
// ninguna actividad ajena al demo.
func (s *Sembrador) comprobar(ctx context.Context) error {
	db := s.d.Pool
	var conector int64
	err := db.QueryRow(ctx, `SELECT id FROM integracion.conectores WHERE sistema = 'argosisp' AND estado = 'activo'`).Scan(&conector)
	if errors.Is(err, pgx.ErrNoRows) {
		return errors.New("no hay conector de Argos activo: crea el conector con el token del demo de Argos y espera la primera sincronización (docs/runbooks/demo.md §2)")
	}
	if err != nil {
		return err
	}
	var estado string
	err = db.QueryRow(ctx, `SELECT estado FROM integracion.argos_sincronizaciones WHERE conector_id = $1
		ORDER BY iniciada_en DESC, id DESC LIMIT 1`, conector).Scan(&estado)
	if errors.Is(err, pgx.ErrNoRows) {
		return errors.New("la primera sincronización con Argos no ha empezado")
	}
	if err != nil {
		return err
	}
	if estado != "completa" {
		return fmt.Errorf("la última sincronización con Argos está %q; espera a que termine completa", estado)
	}
	if err := db.QueryRow(ctx, `SELECT count(*) FROM integracion.argos_clientes`).Scan(&s.res.Clientes); err != nil {
		return err
	}
	if s.res.Clientes < s.op.Minimo {
		return fmt.Errorf("hay %d clientes sincronizados de Argos y el demo pide al menos %d (--minimo)", s.res.Clientes, s.op.Minimo)
	}
	rows, err := db.Query(ctx, `SELECT id FROM nucleo.empresas ORDER BY id`)
	if err != nil {
		return err
	}
	s.res.Empresas, err = pgx.CollectRows(rows, pgx.RowTo[int64])
	if err != nil {
		return err
	}
	var ajenos int64
	err = db.QueryRow(ctx, `SELECT
		  (SELECT count(*) FROM soporte.tickets x WHERE NOT EXISTS (SELECT 1 FROM demo.registro r WHERE r.entidad = 'ticket' AND r.entidad_id = x.id))
		+ (SELECT count(*) FROM campo.ordenes x WHERE NOT EXISTS (SELECT 1 FROM demo.registro r WHERE r.entidad = 'orden' AND r.entidad_id = x.id))
		+ (SELECT count(*) FROM mensajeria.conversaciones x WHERE NOT EXISTS (SELECT 1 FROM demo.registro r WHERE r.entidad = 'conversacion' AND r.entidad_id = x.id))
		+ (SELECT count(*) FROM comercial.prospectos x WHERE NOT EXISTS (SELECT 1 FROM demo.registro r WHERE r.entidad = 'prospecto' AND r.entidad_id = x.id))`).Scan(&ajenos)
	if err != nil {
		return err
	}
	if ajenos > 0 {
		return fmt.Errorf("%w (%d tickets, órdenes, conversaciones o prospectos)", ErrActividadAjena, ajenos)
	}
	return nil
}

// abrirCorrida registra la corrida. Otra semilla sobre un demo ya sembrado se rechaza.
func (s *Sembrador) abrirCorrida(ctx context.Context) error {
	var semilla int64
	err := s.d.Pool.QueryRow(ctx, `SELECT semilla FROM demo.corridas c
		WHERE EXISTS (SELECT 1 FROM demo.registro r WHERE r.corrida_id = c.id AND r.entidad <> 'usuario')
		ORDER BY id DESC LIMIT 1`).Scan(&semilla)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
	case err != nil:
		return err
	case semilla != s.op.Semilla:
		return fmt.Errorf("el demo ya está sembrado con la semilla %d; para usar otra, primero --reiniciar", semilla)
	}
	return s.d.Pool.QueryRow(ctx, `INSERT INTO demo.corridas (semilla, hoy) VALUES ($1, $2) RETURNING id`,
		s.op.Semilla, s.op.Hoy.Format(time.DateOnly)).Scan(&s.corrida)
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
	_, err := s.d.Pool.Exec(ctx, `INSERT INTO demo.registro (clave, entidad, entidad_id, corrida_id) VALUES ($1, $2, $3, $4)
		ON CONFLICT (clave) DO NOTHING`, clave, entidad, id, s.corrida)
	return err
}

func (s *Sembrador) imprimirResumen() {
	w := s.op.Salida
	_, _ = fmt.Fprintf(w, "Demo sembrado (corrida %d, semilla %d, hoy %s): %d clientes de Argos en %d empresas.\n",
		s.res.Corrida, s.op.Semilla, s.op.Hoy.Format(time.DateOnly), s.res.Clientes, len(s.res.Empresas))
	for _, area := range []string{"usuarios", "tickets", "tickets_escalados", "tickets_fusionados", "encuestas"} {
		_, _ = fmt.Fprintf(w, "  %-20s %d nuevos, %d ya estaban\n", area, s.res.Creados[area], s.res.Previos[area])
	}
	_, _ = fmt.Fprintf(w, "Duración: %s\n", s.res.Duracion)
}
