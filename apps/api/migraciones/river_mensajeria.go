package migraciones

import (
	"context"
	"fmt"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// ColgadoMensajeria: un trabajo de la cola mensajeria que lleva más que esto en running en el schema
// river quedó colgado (su proceso murió). Ningún trabajo de la mensajería dura tanto: el más largo es
// el turno del asistente, (MaxPasosTurno+2)×PlazoIA + 2 min ≈ 14 min, y River lo corta en su Timeout.
// Es menor que la hora del rescatador de River (RescueStuckJobsAfter), para moverlo antes de que el
// líder de river, que no conoce estos tipos, lo descarte.
const ColgadoMensajeria = 30 * time.Minute

// loteMover: filas por sentencia (una transacción corta por lote).
const loteMover = 500

// MoverColaMensajeria mueve a river_mensajeria los trabajos de la cola mensajeria que quedaron en el
// schema river: los de antes de separar los schemas y los que un proceso de la versión anterior siga
// insertando durante la actualización. Devuelve cuántos insertó en river_mensajeria (los duplicados
// por clave única se borran de river y no cuentan).
//
//   - Se mueven los que aún no terminaron: available, scheduled, retryable y pending, con su estado, sus
//     intentos, su fecha y su clave única. Un running colgado (más de ColgadoMensajeria) pasa como
//     retryable para ya, con el error anotado, igual que lo haría el rescatador de River; si ya no le
//     quedan intentos se queda en river y su rescatador lo descarta, como siempre.
//   - Un running reciente no se toca: lo está trabajando un proceso de la versión anterior, que lo
//     termina en su schema.
//   - Los terminados (completed, cancelled, discarded) quedan en river: River los purga solo.
//   - Si en river_mensajeria ya hay un trabajo con la misma clave única vigente, el de river es su
//     duplicado y solo se borra (ON CONFLICT DO NOTHING).
//
// Es idempotente: cada lote borra de river y escribe en river_mensajeria en la misma transacción
// (FOR UPDATE SKIP LOCKED: no espera ni choca con un proceso que esté tomando el mismo trabajo).
// Corre en `iris migrar` y, para lo que llegue después, cada minuto en cmd/mensajeria.
func MoverColaMensajeria(ctx context.Context, pool *pgxpool.Pool, log *slog.Logger) (int64, error) {
	if log == nil {
		log = slog.Default()
	}
	origen := pgx.Identifier{EsquemaRiver, "river_job"}.Sanitize()
	destino := pgx.Identifier{EsquemaRiverMensajeria, "river_job"}.Sanitize()
	estado := pgx.Identifier{EsquemaRiverMensajeria, "river_job_state"}.Sanitize()
	sql := `WITH movidos AS (
		DELETE FROM ` + origen + ` WHERE id IN (
			SELECT id FROM ` + origen + `
			WHERE queue = $1 AND (state IN ('available', 'scheduled', 'retryable', 'pending')
				OR (state = 'running' AND attempted_at < now() - make_interval(secs => $2) AND attempt < max_attempts))
			ORDER BY id LIMIT $3 FOR UPDATE SKIP LOCKED)
		RETURNING *),
	insertados AS (
		INSERT INTO ` + destino + ` (args, attempt, attempted_at, attempted_by, created_at, errors, finalized_at, kind,
			max_attempts, metadata, priority, queue, state, scheduled_at, tags, unique_key, unique_states)
		SELECT args, attempt, attempted_at, attempted_by, created_at,
			CASE WHEN state = 'running' THEN coalesce(errors, '{}') || jsonb_build_object('at', now(), 'attempt', attempt,
				'error', 'Trabajo colgado movido de river a river_mensajeria', 'trace', '') ELSE errors END,
			finalized_at, kind, max_attempts, metadata, priority, queue,
			(CASE WHEN state = 'running' THEN 'retryable' ELSE state::text END)::` + estado + `,
			CASE WHEN state = 'running' THEN now() ELSE scheduled_at END,
			tags, unique_key, unique_states
		FROM movidos ORDER BY id
		ON CONFLICT DO NOTHING
		RETURNING 1)
	SELECT (SELECT count(*) FROM movidos), (SELECT count(*) FROM insertados)`
	var total int64
	for {
		// sacados: borrados de river; insertados: escritos en river_mensajeria. La diferencia son los
		// duplicados por clave única, que solo se borran.
		var sacados, insertados int64
		if err := pool.QueryRow(ctx, sql, ColaMensajeria, ColgadoMensajeria.Seconds(), loteMover).Scan(&sacados, &insertados); err != nil {
			return total, err
		}
		total += insertados
		if sacados > 0 {
			log.InfoContext(ctx, "river: trabajos de la cola mensajeria movidos a su schema", "insertados", insertados,
				"duplicados_borrados", sacados-insertados, "sacados", sacados, "de", EsquemaRiver, "a", EsquemaRiverMensajeria)
		}
		if sacados < loteMover {
			return total, nil
		}
		if err := ctx.Err(); err != nil {
			return total, err
		}
	}
}

// RevisarColaMensajeria es el chequeo para el arranque: el nombre de la cola que usa la mensajería
// tiene que ser ColaMensajeria, o MoverColaMensajeria no movería nada.
func RevisarColaMensajeria(cola string) error {
	if cola != ColaMensajeria {
		return fmt.Errorf("river: la cola de la mensajería es %q y migraciones.ColaMensajeria es %q", cola, ColaMensajeria)
	}
	return nil
}
