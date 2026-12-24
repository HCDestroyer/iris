package demo

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// Fechas de la historia. Los casos de uso toman su hora del reloj del módulo (SLA, vencimientos,
// resuelto_en…), pero created_at y updated_at los pone Postgres con now(). Para que el panel
// muestre la historia con sus fechas (un ticket de hace 4 meses no puede decir «creado hoy»), el
// demo anota la ventana real de cada paso y, al terminar el elemento, lleva esas dos columnas a la
// hora de la historia en las filas del elemento escritas en esa ventana. Es la única escritura
// directa de la siembra (justificada en docs/runbooks/demo.md §3); nunca toca auditoria.* ni el
// outbox, que conservan la hora real.
type fechas struct {
	ini, fin, falso []time.Time
}

// paso corre f con el reloj de la siembra en falso y anota su ventana real.
func (f *fechas) paso(r *Reloj, falso time.Time, fn func() error) error {
	r.fijar(falso)
	ini := time.Now().Add(-time.Millisecond)
	err := fn()
	f.ini, f.fin, f.falso = append(f.ini, ini), append(f.fin, time.Now().Add(time.Millisecond)), append(f.falso, falso.UTC())
	return err
}

// tablaFechas: tabla y columna por la que se filtran las filas del elemento.
type tablaFechas struct{ tabla, columna string }

// corregir aplica las ventanas a las filas de ids en cada tabla.
func (s *Sembrador) corregirFechas(ctx context.Context, f *fechas, tablas []tablaFechas, ids []int64) error {
	if len(f.falso) == 0 || len(ids) == 0 {
		return nil
	}
	for _, t := range tablas {
		cols, err := s.columnasFecha(ctx, t.tabla)
		if err != nil {
			return err
		}
		for _, col := range cols {
			sql := fmt.Sprintf(`UPDATE %s x SET %s = v.falso
				FROM unnest($2::timestamptz[], $3::timestamptz[], $4::timestamptz[]) v(ini, fin, falso)
				WHERE x.%s = ANY($1) AND x.%s BETWEEN v.ini AND v.fin`, t.tabla, col, t.columna, col)
			if _, err := s.d.Pool.Exec(ctx, sql, ids, f.ini, f.fin, f.falso); err != nil {
				return fmt.Errorf("fechas de %s: %w", t.tabla, err)
			}
		}
	}
	return nil
}

// columnasFecha: cuáles de created_at y updated_at tiene la tabla (una vez por corrida).
func (s *Sembrador) columnasFecha(ctx context.Context, tabla string) ([]string, error) {
	if cols, ok := s.columnas[tabla]; ok {
		return cols, nil
	}
	esquema, nombre, _ := strings.Cut(tabla, ".")
	rows, err := s.d.Pool.Query(ctx, `SELECT column_name::text FROM information_schema.columns
		WHERE table_schema = $1 AND table_name = $2 AND column_name IN ('created_at', 'updated_at') ORDER BY 1`, esquema, nombre)
	if err != nil {
		return nil, err
	}
	cols, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return nil, err
	}
	if s.columnas == nil {
		s.columnas = map[string][]string{}
	}
	s.columnas[tabla] = cols
	return cols, nil
}

var tablasTicket = []tablaFechas{
	{"soporte.tickets", "id"}, {"soporte.ticket_mensajes", "ticket_id"}, {"soporte.ticket_eventos", "ticket_id"},
	{"soporte.encuestas", "ticket_id"},
}
