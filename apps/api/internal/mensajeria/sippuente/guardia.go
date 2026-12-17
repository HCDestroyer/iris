package sippuente

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/coder/websocket"
	"github.com/emiago/sipgo/sip"
)

// La guardia (contratos/voz.md §3.12, «Llamadas entrantes en la app»): mientras el técnico no tiene el
// teléfono abierto en ningún lado, Iris tiene su extensión registrada en la Issabel por él. Cuando entra
// una llamada, la guardia la deja sonando (100 y 180), avisa (el servidor manda un push al teléfono) y
// espera: si la app contesta, le entrega la conexión con el INVITE (Entregar) y el puente sigue con la
// llamada como con cualquier entrante del panel; si no, la termina (486 rechazada, 480 sin respuesta). Un
// CANCEL de la Issabel la termina como «cancelado». La guardia no tiene audio ni diálogos: nunca contesta.

// Linea es la conexión de Iris al WSS de la Issabel con su propio lector: la guardia y después el puente
// leen del mismo flujo sin cerrar el WebSocket (en coder/websocket, cancelar el contexto de Read lo
// cierra).
type Linea struct {
	lado   *LadoWS
	msgs   chan []byte
	fin    chan struct{}
	unaVez sync.Once
}

// NuevaLinea envuelve la conexión y empieza a leer.
func NuevaLinea(c *websocket.Conn) *Linea {
	l := &Linea{lado: NuevoLadoWS(c, MaxCentralita), msgs: make(chan []byte, 64), fin: make(chan struct{})}
	go l.leer()
	return l
}

func (l *Linea) leer() {
	defer l.unaVez.Do(func() { close(l.fin) })
	for {
		b, err := l.lado.Leer(context.Background())
		if err != nil {
			return
		}
		select {
		case l.msgs <- b:
		case <-l.fin:
			return
		}
	}
}

// Leer el siguiente mensaje (los que ya llegaron salen aunque la conexión se haya cerrado).
func (l *Linea) Leer(ctx context.Context) ([]byte, error) {
	select {
	case b := <-l.msgs:
		return b, nil
	default:
	}
	select {
	case b := <-l.msgs:
		return b, nil
	case <-l.fin:
		select {
		case b := <-l.msgs:
			return b, nil
		default:
			return nil, errCentralita
		}
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// Escribir un mensaje.
func (l *Linea) Escribir(ctx context.Context, b []byte) error { return l.lado.Escribir(ctx, b) }

// Cerrar la conexión.
func (l *Linea) Cerrar(codigo int, motivo string) {
	l.lado.Cerrar(codigo, motivo)
	l.unaVez.Do(func() { close(l.fin) })
}

// Errores de la guardia.
var (
	// ErrCredenciales: la Issabel rechazó la contraseña guardada (403, o el desafío contestado volvió a fallar).
	ErrCredenciales = errors.New("sippuente: la centralita rechazó la contraseña")
	// ErrDesafioNoSoportado: ningún desafío que Iris sepa contestar (SHA-512, auth-int…).
	ErrDesafioNoSoportado = errors.New("sippuente: desafío no soportado")
	// ErrRegistro: la Issabel no aceptó el registro por otra causa (o no respondió).
	ErrRegistro = errors.New("sippuente: registro no aceptado")
	// ErrEntregada: la guardia entregó su conexión a la app (Correr termina sin cerrarla).
	ErrEntregada = errors.New("sippuente: conexión entregada")
	// ErrSinTimbre: no hay una entrante sonando con ese Call-ID.
	ErrSinTimbre = errors.New("sippuente: no hay una llamada sonando")
)

// Motivos con que termina una entrante en la guardia.
const (
	FinCancelado    = "cancelado"     // la Issabel la canceló (colgaron, o la tomó otro del grupo)
	FinSinRespuesta = "sin_respuesta" // el teléfono no contestó a tiempo (480)
	FinRechazado    = "rechazado"     // el técnico la rechazó (486)
	FinFallido      = "fallido"       // Iris no pudo avisar al teléfono (480)
)

// Entrante es la llamada que suena en la guardia.
type Entrante struct {
	CallID string
	// Numero: el usuario del From (como lo pone la Issabel).
	Numero string
	// Nombre: el nombre visible del From, limpio (o vacío).
	Nombre string
}

// OpcionesGuardia de una guardia.
type OpcionesGuardia struct {
	Credencial Credencial
	// Azar: la parte azarosa del host del Contact (`sip:<usuario>@<azar>.invalid;transport=ws`).
	Azar string
	// Expira: segundos del registro (300; se renueva al 80 %).
	Expira int
	// Espera: cuánto suena una entrante esperando al teléfono antes del 480 (30 s).
	Espera time.Duration
	// EsperaContestando: lo que se suma una vez cuando el teléfono avisa que va a contestar (20 s).
	EsperaContestando time.Duration
	// AlSonar: entró una llamada (fuera del bucle). Un error la termina como fallida (480).
	AlSonar func(context.Context, Entrante) error
	// AlTerminar: la entrante terminó sin entregarse (fuera del bucle).
	AlTerminar func(context.Context, string, string)
	Log        *slog.Logger
}

type comando struct {
	tipo   string // rechazar, contestando, entregar, fallar
	callID string
	resp   chan resultadoComando
}

type resultadoComando struct {
	lado Lado
	err  error
}

type sonando struct {
	entrante  Entrante
	req       *sip.Request
	crudo     []byte
	tag       string
	vence     time.Time
	extendida bool
}

// Guardia tiene la extensión registrada por el técnico mientras no la tiene abierta en ningún lado.
type Guardia struct {
	o      OpcionesGuardia
	linea  *Linea
	callID string
	tag    string
	seq    uint32
	cmds   chan comando
	actual *sonando
	fin    chan struct{}
	finUna sync.Once
}

// NuevaGuardia sobre una línea ya conectada.
func NuevaGuardia(o OpcionesGuardia, linea *Linea) *Guardia {
	if o.Expira <= 0 {
		o.Expira = 300
	}
	if o.Espera <= 0 {
		o.Espera = 30 * time.Second
	}
	if o.EsperaContestando <= 0 {
		o.EsperaContestando = 20 * time.Second
	}
	if o.Log == nil {
		o.Log = slog.Default()
	}
	if o.Azar == "" {
		o.Azar = strings.ToLower(sip.GenerateTagN(10))
	}
	return &Guardia{o: o, linea: linea, callID: sip.GenerateTagN(24), tag: sip.GenerateTagN(10), cmds: make(chan comando, 8), fin: make(chan struct{})}
}

// Contacto de la guardia (lo que la Issabel tiene registrado).
func (g *Guardia) Contacto() string {
	return "sip:" + g.o.Credencial.Usuario + "@" + g.o.Azar + ".invalid;transport=ws"
}

// Registrar manda el REGISTER (y contesta su desafío). Las peticiones que lleguen mientras tanto se
// atienden.
func (g *Guardia) Registrar(ctx context.Context) error { return g.registrar(ctx, g.o.Expira) }

// Soltar termina Correr quitando el registro (Expires: 0; si la Issabel no responde en 3 s, el registro
// vence solo). Una entrante que suena recibe 480. Es para cuando el teléfono se abre en otro lado.
func (g *Guardia) Soltar(ctx context.Context) error {
	return g.enviar(ctx, comando{tipo: "soltar"}).err
}

func (g *Guardia) register(rama string, expira int, autorizacion string) string {
	g.seq++
	c := g.o.Credencial
	var b strings.Builder
	fmt.Fprintf(&b, "REGISTER sip:%s SIP/2.0\r\nVia: SIP/2.0/WSS %s.invalid;branch=%s\r\nMax-Forwards: 70\r\n", c.Dominio, g.o.Azar, rama)
	fmt.Fprintf(&b, "From: <sip:%s@%s>;tag=%s\r\nTo: <sip:%s@%s>\r\nCall-ID: %s\r\nCSeq: %d REGISTER\r\n", c.Usuario, c.Dominio, g.tag, c.Usuario, c.Dominio, g.callID, g.seq)
	fmt.Fprintf(&b, "Contact: <%s>;expires=%d\r\nExpires: %d\r\nAllow: INVITE,ACK,CANCEL,BYE,OPTIONS,INFO,NOTIFY\r\nUser-Agent: Iris\r\n", g.Contacto(), expira, expira)
	if autorizacion != "" {
		b.WriteString(autorizacion + "\r\n")
	}
	b.WriteString("Content-Length: 0\r\n\r\n")
	return b.String()
}

func (g *Guardia) registrar(ctx context.Context, expira int) error {
	rama := sip.GenerateBranch()
	if err := g.linea.Escribir(ctx, []byte(g.register(rama, expira, ""))); err != nil {
		return err
	}
	pctx, cancelar := context.WithTimeout(ctx, 10*time.Second)
	defer cancelar()
	intentos, stale := 0, false
	for {
		b, err := g.linea.Leer(pctx)
		if err != nil {
			if errors.Is(err, context.DeadlineExceeded) {
				return ErrRegistro
			}
			return err
		}
		m, err := sip.ParseMessage(b)
		if err != nil {
			continue
		}
		if req, ok := m.(*sip.Request); ok {
			if err := g.peticion(ctx, req, b); err != nil {
				return err
			}
			continue
		}
		res, ok := m.(*sip.Response)
		if !ok || res.Via() == nil || res.Via().Params.GetOr("branch", "") != rama || res.CSeq() == nil || res.CSeq().MethodName != sip.REGISTER {
			continue
		}
		switch {
		case res.StatusCode < 200:
			continue
		case res.IsSuccess():
			return nil
		case res.StatusCode == sip.StatusUnauthorized || res.StatusCode == sip.StatusProxyAuthRequired:
			dz, hay := elegirDesafio(res)
			if !hay {
				return ErrDesafioNoSoportado
			}
			if intentos > 0 && !(dz.Stale && !stale) {
				return ErrCredenciales
			}
			stale = stale || (intentos > 0 && dz.Stale)
			intentos++
			nombre := "Authorization"
			if res.StatusCode == sip.StatusProxyAuthRequired {
				nombre = "Proxy-Authorization"
			}
			v, err := Responder(dz, g.o.Credencial.Usuario, g.o.Credencial.Secreto, "REGISTER", "sip:"+g.o.Credencial.Dominio, 1)
			if err != nil {
				return err
			}
			rama = sip.GenerateBranch()
			if err := g.linea.Escribir(ctx, []byte(g.register(rama, expira, nombre+": "+v))); err != nil {
				return err
			}
		case res.StatusCode == sip.StatusForbidden:
			return ErrCredenciales
		default:
			return ErrRegistro
		}
	}
}

// Correr atiende la línea hasta que se cierra, el contexto termina, Parar o Entregar. Renueva el
// registro al 80 % de su vida.
func (g *Guardia) Correr(ctx context.Context) error {
	renovar := time.NewTimer(time.Duration(g.o.Expira) * time.Second * 4 / 5)
	defer renovar.Stop()
	reloj := time.NewTicker(500 * time.Millisecond)
	defer reloj.Stop()
	for {
		select {
		case <-ctx.Done():
			g.terminarActual(ctx, sip.StatusTemporarilyUnavailable, "Temporarily Unavailable", FinFallido)
			return ctx.Err()
		case <-g.fin:
			g.terminarActual(ctx, sip.StatusTemporarilyUnavailable, "Temporarily Unavailable", FinFallido)
			return nil
		case <-g.linea.fin:
			if b, err := g.linea.Leer(ctx); err == nil {
				if err := g.mensaje(ctx, b); err != nil {
					return err
				}
				continue
			}
			g.terminarActual(context.WithoutCancel(ctx), 0, "", FinFallido)
			return errCentralita
		case b := <-g.linea.msgs:
			if err := g.mensaje(ctx, b); err != nil {
				return err
			}
		case c := <-g.cmds:
			if c.tipo == "soltar" {
				g.terminarActual(ctx, sip.StatusTemporarilyUnavailable, "Temporarily Unavailable", FinFallido)
				dctx, cancelar := context.WithTimeout(ctx, 3*time.Second)
				_ = g.registrar(dctx, 0)
				cancelar()
				c.resp <- resultadoComando{}
				return nil
			}
			if c.tipo == "entregar" {
				lado, err := g.entregar(c.callID)
				c.resp <- resultadoComando{lado: lado, err: err}
				if err == nil {
					return ErrEntregada
				}
				continue
			}
			c.resp <- resultadoComando{err: g.comando(ctx, c)}
		case <-renovar.C:
			if g.actual == nil {
				if err := g.Registrar(ctx); err != nil {
					return err
				}
			}
			// Con una llamada sonando se renueva en el siguiente medio segundo libre.
			if g.actual == nil {
				renovar.Reset(time.Duration(g.o.Expira) * time.Second * 4 / 5)
			} else {
				renovar.Reset(2 * time.Second)
			}
		case <-reloj.C:
			if g.actual != nil && time.Now().After(g.actual.vence) {
				g.terminarActual(ctx, sip.StatusTemporarilyUnavailable, "Temporarily Unavailable", FinSinRespuesta)
			}
		}
	}
}

// Parar termina Correr (una entrante que suena recibe 480).
func (g *Guardia) Parar() { g.finUna.Do(func() { close(g.fin) }) }

// Sonando: hay una entrante esperando al teléfono.
func (g *Guardia) enviar(ctx context.Context, c comando) resultadoComando {
	c.resp = make(chan resultadoComando, 1)
	select {
	case g.cmds <- c:
	case <-ctx.Done():
		return resultadoComando{err: ctx.Err()}
	case <-g.fin:
		return resultadoComando{err: ErrSinTimbre}
	}
	select {
	case r := <-c.resp:
		return r
	case <-ctx.Done():
		return resultadoComando{err: ctx.Err()}
	case <-time.After(5 * time.Second):
		return resultadoComando{err: ErrSinTimbre}
	}
}

// Rechazar la entrante (486, como «Rechazar» del panel).
func (g *Guardia) Rechazar(ctx context.Context, callID string) error {
	return g.enviar(ctx, comando{tipo: "rechazar", callID: callID}).err
}

// Fallar termina la entrante con 480 (no se pudo avisar al teléfono).
func (g *Guardia) Fallar(ctx context.Context, callID string) error {
	return g.enviar(ctx, comando{tipo: "fallar", callID: callID}).err
}

// Contestando: el teléfono va a contestar (se le da un poco más de tiempo, una vez).
func (g *Guardia) Contestando(ctx context.Context, callID string) error {
	return g.enviar(ctx, comando{tipo: "contestando", callID: callID}).err
}

// Entregar la conexión con la entrante: el primer mensaje del Lado es su INVITE. Correr termina con
// ErrEntregada y la conexión queda abierta para el puente.
func (g *Guardia) Entregar(ctx context.Context, callID string) (Lado, error) {
	r := g.enviar(ctx, comando{tipo: "entregar", callID: callID})
	return r.lado, r.err
}

func (g *Guardia) comando(ctx context.Context, c comando) error {
	if g.actual == nil || g.actual.entrante.CallID != c.callID {
		return ErrSinTimbre
	}
	switch c.tipo {
	case "rechazar":
		g.terminarActual(ctx, sip.StatusBusyHere, "Busy Here", FinRechazado)
	case "fallar":
		g.terminarActual(ctx, sip.StatusTemporarilyUnavailable, "Temporarily Unavailable", FinFallido)
	case "contestando":
		if !g.actual.extendida {
			g.actual.extendida = true
			g.actual.vence = time.Now().Add(g.o.EsperaContestando)
		}
	}
	return nil
}

func (g *Guardia) entregar(callID string) (Lado, error) {
	if g.actual == nil || g.actual.entrante.CallID != callID {
		return nil, ErrSinTimbre
	}
	crudo := g.actual.crudo
	g.actual = nil
	return &ladoHeredado{linea: g.linea, primero: crudo}, nil
}

// terminarActual: la final a la Issabel (codigo 0: ninguna, la conexión ya no está) y el aviso.
func (g *Guardia) terminarActual(ctx context.Context, codigo int, razon, motivo string) {
	a := g.actual
	if a == nil {
		return
	}
	g.actual = nil
	if codigo != 0 {
		_ = g.responder(ctx, a.req, codigo, razon, a.tag)
	}
	if g.o.AlTerminar != nil {
		go g.o.AlTerminar(context.WithoutCancel(ctx), a.entrante.CallID, motivo)
	}
}

func (g *Guardia) responder(ctx context.Context, req *sip.Request, codigo int, razon, tag string) error {
	res := sip.NewResponseFromRequest(req, codigo, razon, nil)
	if tag != "" && res.To() != nil {
		if _, ya := res.To().Params.Get("tag"); !ya {
			res.To().Params.Add("tag", tag)
		}
	}
	return g.linea.Escribir(ctx, []byte(res.String()))
}

func (g *Guardia) mensaje(ctx context.Context, b []byte) error {
	m, err := sip.ParseMessage(b)
	if err != nil {
		return nil
	}
	if req, ok := m.(*sip.Request); ok {
		return g.peticion(ctx, req, b)
	}
	return nil // respuestas sueltas (un REGISTER ya resuelto)
}

// peticion de la Issabel a la guardia.
func (g *Guardia) peticion(ctx context.Context, req *sip.Request, crudo []byte) error {
	if req.Via() == nil || req.CallID() == nil || req.CSeq() == nil || req.From() == nil || req.To() == nil {
		return nil
	}
	callID := string(*req.CallID())
	switch req.Method {
	case sip.OPTIONS, sip.NOTIFY:
		// El «qualify» de la Issabel y los avisos del buzón: la guardia está viva.
		return g.responder(ctx, req, sip.StatusOK, "OK", "")
	case sip.ACK:
		return nil // el de una final de la guardia
	case sip.CANCEL:
		if g.actual == nil || g.actual.entrante.CallID != callID {
			return g.responder(ctx, req, sip.StatusCallTransactionDoesNotExists, "Call/Transaction Does Not Exist", "")
		}
		if err := g.responder(ctx, req, sip.StatusOK, "OK", ""); err != nil {
			return err
		}
		g.terminarActual(ctx, sip.StatusRequestTerminated, "Request Terminated", FinCancelado)
		return nil
	case sip.INVITE:
		if t, _ := req.To().Params.Get("tag"); t != "" {
			return g.responder(ctx, req, sip.StatusCallTransactionDoesNotExists, "Call/Transaction Does Not Exist", "")
		}
		if req.Recipient.User != g.o.Credencial.Usuario {
			return g.responder(ctx, req, sip.StatusNotFound, "Not Found", "")
		}
		if g.actual != nil {
			if g.actual.entrante.CallID == callID {
				return nil // repetido
			}
			return g.responder(ctx, req, sip.StatusBusyHere, "Busy Here", "")
		}
		if err := g.responder(ctx, req, 100, "Trying", ""); err != nil {
			return err
		}
		e := Entrante{CallID: callID, Numero: req.From().Address.User, Nombre: nombreVisible(req.From().DisplayName)}
		a := &sonando{entrante: e, req: req, crudo: append([]byte(nil), crudo...), tag: sip.GenerateTagN(10), vence: time.Now().Add(g.o.Espera)}
		if err := g.responder(ctx, req, sip.StatusRinging, "Ringing", a.tag); err != nil {
			return err
		}
		g.actual = a
		if g.o.AlSonar != nil {
			go func() {
				defer func() {
					if r := recover(); r != nil {
						g.o.Log.Error("telefono: pánico al avisar una entrante", "panico", r)
					}
				}()
				if err := g.o.AlSonar(context.WithoutCancel(ctx), e); err != nil {
					g.o.Log.WarnContext(ctx, "telefono: no se pudo avisar la entrante al teléfono", "err", err)
					_ = g.Fallar(context.WithoutCancel(ctx), e.CallID)
				}
			}()
		}
		return nil
	case sip.BYE, sip.INFO, sip.UPDATE, sip.PRACK, sip.REFER:
		return g.responder(ctx, req, sip.StatusCallTransactionDoesNotExists, "Call/Transaction Does Not Exist", "")
	default:
		return g.responder(ctx, req, sip.StatusMethodNotAllowed, "Method Not Allowed", "")
	}
}

// nombreVisible: el nombre del From sin comillas ni controles, de hasta 60 caracteres.
func nombreVisible(s string) string {
	s = strings.Trim(strings.TrimSpace(s), "\"")
	var b strings.Builder
	n := 0
	for _, r := range s {
		if n >= 60 {
			break
		}
		if unicode.IsControl(r) || r == '"' || r == '\\' || r == '<' || r == '>' {
			continue
		}
		b.WriteRune(r)
		n++
	}
	return strings.TrimSpace(b.String())
}

// ladoHeredado es la conexión de una guardia entregada al puente: primero el INVITE que sonaba, después
// lo que siga llegando por la misma línea.
type ladoHeredado struct {
	linea   *Linea
	mu      sync.Mutex
	primero []byte
}

func (l *ladoHeredado) Leer(ctx context.Context) ([]byte, error) {
	l.mu.Lock()
	b := l.primero
	l.primero = nil
	l.mu.Unlock()
	if b != nil {
		return b, nil
	}
	return l.linea.Leer(ctx)
}

func (l *ladoHeredado) Escribir(ctx context.Context, b []byte) error { return l.linea.Escribir(ctx, b) }

func (l *ladoHeredado) Cerrar(codigo int, motivo string) { l.linea.Cerrar(codigo, motivo) }
