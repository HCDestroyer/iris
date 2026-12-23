package demo

import (
	"context"
	"fmt"
	"time"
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
		for _, col := range []string{"created_at", "updated_at"} {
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

var tablasTicket = []tablaFechas{
	{"soporte.tickets", "id"}, {"soporte.ticket_mensajes", "ticket_id"}, {"soporte.ticket_eventos", "ticket_id"},
	{"soporte.encuestas", "ticket_id"},
}
