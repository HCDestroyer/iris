package demo

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"

	"github.com/HCDestroyer/iris/apps/api/internal/integracion/conector"
	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/soporte"
)

// Mensajería de la siembra (docs/runbooks/demo.md §3): el módulo de mensajería en el mismo proceso,
// con el reloj del demo y sin red hacia Meta. Los mensajes del cliente entran por el receptor real del
// webhook de Meta (firmado con el secreto del número demo) y se procesan con la función del job; los
// del agente salen por el job de envío, que en una empresa demo nunca llama al canal (corte por
// empresa, mensajeria/demo_envio.go). Las acciones de una llamada que irían a Meta (aceptar, colgar,
// ajustes del número) las atiende GraphSinRed: el número demo no existe en WhatsApp.

// metaInvalida: la Graph API de la siembra. .invalid nunca resuelve (RFC 2606) y el transporte
// sinRed no abre conexiones: aunque algo intentara salir, no sale.
const metaInvalida = "https://graph.meta.invalid"

// errSinRed: la siembra no abre conexiones hacia Meta ni hacia Argos.
var errSinRed = errors.New("demo: la siembra no abre conexiones de red")

// sinRed es un transporte HTTP que nunca conecta.
type sinRed struct{}

func (sinRed) RoundTrip(*http.Request) (*http.Response, error) { return nil, errSinRed }

// GraphSinRed es la Graph API de llamadas de la siembra: responde sin red. El número demo tiene las
// llamadas habilitadas y cumple los requisitos; aceptar, rechazar y colgar se dan por hechos (la
// llamada solo existe en la historia). Llamar, el permiso y las plantillas no se usan: fallan.
type GraphSinRed struct{}

// Accion da por hecha la acción (pre_accept, accept, reject o terminate).
func (GraphSinRed) Accion(context.Context, mensajeria.CanalGraph, string, string, string, bool) error {
	return nil
}

// Ajustes: el número demo tiene llamadas y cumple los requisitos de Meta.
func (GraphSinRed) Ajustes(context.Context, mensajeria.CanalGraph) (mensajeria.AjustesMetaLlamadas, error) {
	return mensajeria.AjustesMetaLlamadas{Habilitadas: true, IconoVisible: true, Devolucion: true, LimiteMensajeria: 10000, LimiteLeido: true}, nil
}

// FijarAjustes da por aplicados los ajustes del número.
func (GraphSinRed) FijarAjustes(context.Context, mensajeria.CanalGraph, mensajeria.AjustesMetaLlamadas) error {
	return nil
}

// Llamar: la siembra no hace salientes (en una empresa demo responden 422 empresa_demo).
func (GraphSinRed) Llamar(context.Context, mensajeria.CanalGraph, string, string) (string, error) {
	return "", errSinRed
}

// Permiso: no se usa en la siembra.
func (GraphSinRed) Permiso(context.Context, mensajeria.CanalGraph, string) (mensajeria.PermisoMeta, error) {
	return mensajeria.PermisoMeta{}, errSinRed
}

// Plantilla: no se usa en la siembra.
func (GraphSinRed) Plantilla(context.Context, mensajeria.CanalGraph, string, string) (mensajeria.PlantillaMetaInfo, error) {
	return mensajeria.PlantillaMetaInfo{}, errSinRed
}

// ModuloMensajeria arma la mensajería de la siembra: con el reloj del demo, el soporte de la siembra
// (tickets desde una conversación), sin Argos, sin red hacia Meta y con la cola en línea del demo.
func ModuloMensajeria(cif *nucleo.Cifrador) func(reloj func() time.Time, sop *soporte.Modulo, encolar conector.Encolador) *mensajeria.Modulo {
	return func(reloj func() time.Time, sop *soporte.Modulo, encolar conector.Encolador) *mensajeria.Modulo {
		sinConexion := &http.Client{Transport: sinRed{}, Timeout: time.Second}
		return mensajeria.Nuevo(mensajeria.Config{Cifrador: cif, Ahora: reloj, Soporte: sop, Encolar: encolar,
			MetaURL: metaInvalida, HTTPMeta: sinConexion, HTTPArgos: sinConexion, Llamadas: GraphSinRed{}})
	}
}

// colaEnLinea junta los jobs que encolan los casos de uso de la mensajería y la siembra los corre
// al terminar cada uno (ya confirmado): procesar un webhook de Meta guardado y enviar un mensaje. Los
// demás (descargar medios, asistente, despacho de webhooks) no aplican a la historia.
type colaEnLinea struct {
	pendientes []river.JobArgs
}

func (c *colaEnLinea) encolar(_ context.Context, _ pgx.Tx, args river.JobArgs) error {
	c.pendientes = append(c.pendientes, args)
	return nil
}

// drenar corre lo encolado. Si el caso de uso falló, su transacción no se confirmó: se descarta.
func (s *Sembrador) drenar(ctx context.Context, errCaso error) error {
	pend := s.cola.pendientes
	s.cola.pendientes = nil
	if errCaso != nil {
		return errCaso
	}
	for len(pend) > 0 {
		args := pend[0]
		pend = pend[1:]
		var err error
		switch a := args.(type) {
		case mensajeria.ArgsProcesarEntrante:
			err = s.msj.ProcesarEntrante(ctx, a.EntranteID)
		case mensajeria.ArgsEnviarMensaje:
			var espera time.Duration
			espera, err = s.msj.EnviarMensajeConv(ctx, a.MensajeID)
			if err == nil && espera > 0 {
				err = errors.New("demo: el envío de un mensaje se pospuso (¿marca de empresa demo ilegible?)")
			}
		}
		if err != nil {
			s.cola.pendientes = nil
			return err
		}
		// Lo que encolaron estos jobs (un mensaje automático tras procesar un webhook) va después.
		pend = append(pend, s.cola.pendientes...)
		s.cola.pendientes = nil
	}
	return nil
}
