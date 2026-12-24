package demo

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria"
)

// Llamadas entrantes de WhatsApp del demo (contratos/voz.md E1), por el número de Soporte: el
// connect y el terminate entran por el receptor real del webhook de Meta; contestar es lo que hace
// el panel (encender «Recibir llamadas», reclamar, contestar con la respuesta SDP del navegador,
// confirmar el medio y colgar) con el usuario de demo. Lo que iría a Meta lo atiende GraphSinRed. No
// hay audio, grabación ni transcripción (el motor de voz no participa) y ninguna devolución queda
// «hecha»: devolver es una saliente, y en una empresa demo las salientes responden 422 empresa_demo.

// sdpOfertaDemo: una oferta con la forma de la de Meta (ICE-lite, Opus, DTLS, una dirección pública
// de su red), la misma de las pruebas de voz. Nunca sale: Iris la borra al cerrar la llamada.
const sdpOfertaDemo = "v=0\r\no=- 7669997803033704573 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\na=group:BUNDLE audio\r\na=ice-lite\r\n" +
	"m=audio 3480 UDP/TLS/RTP/SAVPF 111 126\r\nc=IN IP4 157.240.19.130\r\na=rtcp:9 IN IP4 0.0.0.0\r\n" +
	"a=candidate:1972637320 1 udp 2113937151 157.240.19.130 3480 typ host generation 0 network-cost 50\r\n" +
	"a=ice-ufrag:b3Ey\r\na=ice-pwd:U1hHtJm3wNbTq0yQ5rLzKx2v\r\n" +
	"a=fingerprint:sha-256 3A:5C:91:0E:7B:D4:28:F6:11:9A:C3:4D:E0:57:82:6B:1F:A9:30:CE:75:08:B2:4E:D1:63:9C:F7:2A:84:0D:56\r\n" +
	"a=setup:actpass\r\na=mid:audio\r\na=sendrecv\r\na=rtcp-mux\r\na=rtpmap:111 opus/48000/2\r\n" +
	"a=fmtp:111 minptime=20;useinbandfec=1\r\na=rtpmap:126 telephone-event/8000\r\n"

// sdpRespuestaDemo: la respuesta del navegador del agente, la de las pruebas de voz (la valida
// SanearSDP como la de cualquier navegador; solo la recibe GraphSinRed).
const sdpRespuestaDemo = "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111 126\r\nc=IN IP4 0.0.0.0\r\n" +
	"a=rtpmap:111 opus/48000/2\r\na=rtpmap:126 telephone-event/8000\r\na=setup:active\r\na=fingerprint:sha-256 0F:1E:2D\r\n" +
	"a=candidate:1 1 udp 2113937151 190.56.10.7 54400 typ srflx\r\n"

var motivosDescarte = []string{"Se le atendió por WhatsApp", "El cliente volvió a llamar y se le atendió", "Ya estaba resuelto"}

var resultadosLlamada = []string{"resuelto", "resuelto", "resuelto", "devolver", "otro"}

// llamada: el cliente llama al número de Soporte. ~60 % la contesta un agente de la cola (duración de
// 1 a 12 minutos; cuelga el cliente o el agente; ~45 % con nota), el resto se pierde (deja la
// devolución pendiente y el mensaje «No pudimos contestar»). Las perdidas de más de 3 días tienen su
// devolución cerrada por un agente, que le escribe al cliente.
func (x *conversacion) llamada(ultimo bool) (bool, error) {
	s := x.s
	x.llam++
	callID := fmt.Sprintf("wacid.demo.%s.l%d", strings.TrimPrefix(x.clave, "demo:"), x.llam)
	contestada := x.r.IntN(100) < 60
	u := x.agenteDe(x.b.agSoporte)
	// Una llamada nunca queda viva: si no alcanza a terminar antes de ahora, no se contesta; si ni
	// así alcanza, no llega.
	espera := time.Duration(4+x.r.IntN(12)) * time.Second
	duracion := time.Duration(60+x.r.IntN(660)) * time.Second
	cuelga := time.Duration(15+x.r.IntN(25)) * time.Second
	if contestada && !x.t.Add(espera+duracion).Before(x.s.limite) {
		contestada = false
	}
	if !contestada && !x.t.Add(cuelga).Before(x.s.limite) {
		return false, nil
	}
	var id uuid.UUID
	ok, err := x.paso(0, func() error {
		if contestada {
			// Su panel abierto con «Recibir llamadas» encendido: le suena.
			if _, err := s.msj.FijarRecibirLlamadas(x.panel(u), navegadorDe(u), true); err != nil {
				return err
			}
		}
		if err := x.webhook(x.eventoLlamada(callID, "connect", map[string]any{"session": map[string]any{"sdp_type": "offer", "sdp": sdpOfertaDemo}})); err != nil {
			return err
		}
		if err := x.creada(); err != nil {
			return err
		}
		return s.d.Pool.QueryRow(x.ctx, `SELECT id FROM mensajeria.llamadas WHERE canal_id = $1 AND id_externo = $2`, x.it.canal.id, callID).Scan(&id)
	})
	if !ok || err != nil {
		return ok, err
	}
	s.res.Creados["llamadas"]++
	if !contestada {
		return x.perdida(id, callID, cuelga)
	}
	nav := navegadorDe(u)
	if ok, err = x.paso(espera, func() error {
		ctx := x.panel(u)
		if _, err := s.msj.Voz.Reclamar.Ejecutar(ctx, mensajeria.EntradaLlamada{ID: id, Navegador: nav}); err != nil {
			return fmt.Errorf("reclamar: %w", err)
		}
		if _, err := s.msj.Contestar(ctx, mensajeria.EntradaContestar{ID: id, Navegador: nav, SDPRespuesta: sdpRespuestaDemo}); err != nil {
			return fmt.Errorf("contestar: %w", err)
		}
		if _, err := s.msj.ConfirmarMedio(ctx, mensajeria.EntradaLlamada{ID: id, Navegador: nav}); err != nil {
			return fmt.Errorf("confirmar medio: %w", err)
		}
		return nil
	}); !ok || err != nil {
		return ok, err
	}
	if ok, err = x.paso(duracion, func() error {
		if x.r.IntN(2) == 0 {
			return x.webhook(x.eventoLlamada(callID, "terminate", map[string]any{"status": "COMPLETED", "duration": int(duracion / time.Second)}))
		}
		_, err := s.msj.Colgar(x.panel(u), mensajeria.EntradaLlamada{ID: id})
		return err
	}); !ok || err != nil {
		return ok, err
	}
	if x.r.IntN(100) < 45 {
		if ok, err = x.paso(x.minutos(1, 5), func() error {
			_, err := s.msj.Voz.Anotar.Ejecutar(x.panel(u), mensajeria.EntradaAnotarLlamada{ID: id, Nota: elegir(x.r, notasLlamada), Resultado: elegir(x.r, resultadosLlamada)})
			return err
		}); !ok || err != nil {
			return ok, err
		}
	}
	if err := x.releer(); err != nil {
		return false, err
	}
	if ultimo && s.limite.Sub(x.t) < 24*time.Hour && x.r.IntN(100) < 50 {
		return false, nil
	}
	return x.paso(x.minutos(2, 30), func() error { return x.resolver(u) })
}

// perdida: el cliente cuelga mientras suena (terminate sin duración). Más de 3 días atrás, un agente
// cierra la devolución; el cliente escribe, el agente le contesta y resuelve.
func (x *conversacion) perdida(id uuid.UUID, callID string, cuelga time.Duration) (bool, error) {
	s := x.s
	ok, err := x.paso(cuelga, func() error {
		if err := x.webhook(x.eventoLlamada(callID, "terminate", map[string]any{"status": "FAILED"})); err != nil {
			return err
		}
		return x.releer()
	})
	if !ok || err != nil {
		return ok, err
	}
	if s.limite.Sub(x.t) < 72*time.Hour {
		return true, nil // reciente: la devolución sigue pendiente
	}
	u := x.agenteDe(x.agentes())
	if ok, err = x.paso(x.minutos(20, 480), func() error {
		var dev int64
		err := s.d.Pool.QueryRow(x.ctx, `SELECT id FROM mensajeria.llamada_devoluciones WHERE llamada_id = $1 AND estado = 'pendiente'`, id).Scan(&dev)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		_, err = s.msj.Voz.Descartar.Ejecutar(x.panel(u), mensajeria.EntradaDescartarDevolucion{ID: dev, Motivo: elegir(x.r, motivosDescarte)})
		return err
	}); !ok || err != nil {
		return ok, err
	}
	// El cliente escribe después de su llamada (abre la ventana de 24 h) y el agente le contesta.
	if ok, err = x.paso(x.minutos(5, 120), func() error { return x.escribe(elegir(x.r, x.tema.cliente)) }); !ok || err != nil {
		return ok, err
	}
	if ok, err = x.paso(x.minutos(2, 30), func() error {
		if err := x.toma(u); err != nil {
			return err
		}
		return x.responde(u, elegir(x.r, x.tema.agente), true)
	}); !ok || err != nil {
		return ok, err
	}
	return x.paso(x.minutos(10, 240), func() error { return x.resolver(u) })
}

// eventoLlamada arma un elemento de calls[] del webhook de Meta (llamada del cliente al número).
func (x *conversacion) eventoLlamada(callID, evento string, extra map[string]any) []byte {
	ll := map[string]any{"id": callID, "from": strings.TrimPrefix(x.it.numero, "+"), "to": strings.TrimPrefix(x.it.canal.numero, "+"),
		"event": evento, "timestamp": strconv.FormatInt(x.t.Unix(), 10), "direction": "USER_INITIATED"}
	for k, v := range extra {
		ll[k] = v
	}
	return x.cuerpo("calls", map[string]any{"contacts": x.contacto(), "calls": []any{ll}})
}
