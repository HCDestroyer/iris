// Package periodicos reúne los trabajos periódicos de River de Iris en una sola lista.
//
// River elige un líder entre TODOS los clientes que trabajan colas en el mismo schema (el worker y la
// mensajería) y solo el líder encola los periódicos, con su propia lista. Si la mensajería ganaba la
// elección sin declararlos, dejaban de encolarse el relevo periódico del outbox, el SLA, las purgas y
// los demás crons hasta que el worker volviera a ser líder. Por eso cada proceso que trabaja colas
// declara la misma lista: gane quien gane, se encolan igual (encolar no exige el worker del trabajo:
// lo inserta en su cola y lo trabaja el worker).
package periodicos

import (
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/riverqueue/river"

	"github.com/HCDestroyer/iris/apps/api/internal/agenda"
	"github.com/HCDestroyer/iris/apps/api/internal/campo"
	"github.com/HCDestroyer/iris/apps/api/internal/comercial"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/argos"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/conector"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/inventario"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/pendientes"
	"github.com/HCDestroyer/iris/apps/api/internal/notificaciones"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/adjuntos"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/sistema"
	"github.com/HCDestroyer/iris/apps/api/internal/soporte"
)

// DelWorker son los periódicos de los módulos, sin el relevo del outbox (integracion.NuevoClienteRiver
// lo agrega al cliente del worker).
func DelWorker() []*river.PeriodicJob {
	return append(argos.TrabajosPeriodicos(0), soporte.TrabajoPeriodicoSLA(time.Minute), soporte.TrabajoPeriodicoConciliar(),
		soporte.TrabajoPeriodicoBuzones(time.Minute), pendientes.TrabajoPeriodico(time.Minute), pendientes.TrabajoPurgaTransito(),
		campo.TrabajoPeriodicoActivaciones(2*time.Minute), inventario.TrabajoPeriodico(5*time.Minute),
		adjuntos.TrabajoPeriodico(time.Hour), campo.TrabajoPeriodicoPosiciones(6*time.Hour),
		agenda.TrabajoPeriodicoZonas(10*time.Minute),
		// Claves de Idempotency-Key vencidas (y las de SHA-256 plano de antes del HMAC).
		nucleo.TrabajoPeriodicoPurgaIdempotencia(time.Hour),
		// Autorizaciones de «Conectar con Argos» vencidas: sin code_verifier y, al día, borradas.
		conector.TrabajoPeriodicoPurgaAutorizaciones(10*time.Minute),
		// Intentos de login vencidos (la tabla crece con cada correo de una fuerza bruta).
		identidad.TrabajoPeriodicoPurgaIntentos(time.Hour),
		// Sesiones y tickets del portal vencidos hace más de 30 días.
		identidad.TrabajoPeriodicoPurgaPortal(time.Hour), comercial.TrabajoPeriodicoAltas(5*time.Minute),
		// Historial de accesos más viejo que IRIS_ACCESOS_RETENCION_DIAS.
		identidad.TrabajoPeriodicoPurgaAccesos(time.Hour),
		// Dispositivos de push con la sesión o el token vencidos y envíos de más de 30 días.
		notificaciones.TrabajoPeriodicoPurga(time.Hour),
		// Uso de almacenamiento: una vez al día y al arrancar.
		sistema.TrabajoPeriodicoAlmacenamiento())
}

// Todos son los del worker más el relevo del outbox: los declara cualquier otro proceso cuyo cliente
// de River trabaje colas en el mismo schema (la mensajería), porque puede quedar de líder.
func Todos(pool *pgxpool.Pool, esquema string, relayIntervalo time.Duration) []*river.PeriodicJob {
	if relayIntervalo <= 0 {
		relayIntervalo = 5 * time.Second
	}
	return append([]*river.PeriodicJob{integracion.TrabajoPeriodicoRelay(relayIntervalo, pool, esquema)}, DelWorker()...)
}
