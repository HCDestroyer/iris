// Package demo es la bandera de instalación IRIS_DEMO=1 (docs/runbooks/demo.md): en una
// instalación de demostración Iris no manda nada fuera. Cada salida real (WhatsApp, correo,
// push, webhooks y escrituras en Argos u Horus, voz) pasa por Bloquear o por Transporte, que con
// la bandera la cortan antes de abrir la conexión y devuelven ErrEnvio.
package demo

import (
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"sync/atomic"
	"syscall"
)

// Variable es la variable de entorno de la bandera. Solo el valor exacto "1" la enciende.
const Variable = "IRIS_DEMO"

// ErrEnvio: en modo demo no sale nada.
var ErrEnvio = errors.New("modo demo: Iris no envía nada fuera (IRIS_DEMO=1)")

var activo atomic.Bool

func init() { activo.Store(os.Getenv(Variable) == "1") }

// Activo dice si la instalación está en modo demo.
func Activo() bool { return activo.Load() }

// Fijar cambia la bandera y devuelve cómo restaurarla. Solo para pruebas.
func Fijar(v bool) (restaurar func()) {
	antes := activo.Swap(v)
	return func() { activo.Store(antes) }
}

// Bloquear devuelve ErrEnvio (envuelto con el nombre de la salida) en modo demo y nil fuera de él.
func Bloquear(salida string) error {
	if !Activo() {
		return nil
	}
	slog.Info("modo demo: envío cortado", "salida", salida)
	return fmt.Errorf("%w: %s", ErrEnvio, salida)
}

// Regla dice qué peticiones de un cliente HTTP se cortan en modo demo.
type Regla int

const (
	// Todo: se corta toda petición (Meta, FCM, servidor de voz).
	Todo Regla = iota
	// Escrituras: solo las que cambian datos del otro sistema: las que llevan Idempotency-Key
	// (contrato con Argos §0: toda escritura la lleva) y los webhooks (X-Webhook-Id). Las
	// lecturas siguen: sin ellas no hay sincronización con Argos.
	Escrituras
)

// Corta dice si la regla corta la petición (sin mirar la bandera).
func (r Regla) Corta(req *http.Request) bool {
	if r == Todo {
		return true
	}
	return req.Header.Get("Idempotency-Key") != "" || req.Header.Get("X-Webhook-Id") != ""
}

type transporte struct {
	base   http.RoundTripper
	salida string
	regla  Regla
}

func (t transporte) RoundTrip(req *http.Request) (*http.Response, error) {
	if Activo() && t.regla.Corta(req) {
		if req.Body != nil {
			_ = req.Body.Close()
		}
		return nil, Bloquear(t.salida + " " + req.Method + " " + req.URL.Host)
	}
	return t.base.RoundTrip(req)
}

// Transporte envuelve base (nil = http.DefaultTransport) con la regla. La bandera se mira en cada
// petición, no al envolver.
func Transporte(base http.RoundTripper, salida string, regla Regla) http.RoundTripper {
	if base == nil {
		base = http.DefaultTransport
	}
	if t, ok := base.(transporte); ok && t.regla == regla {
		return t
	}
	return transporte{base: base, salida: salida, regla: regla}
}

// Cliente devuelve una copia de c (nil = uno nuevo) con su transporte envuelto por Transporte.
func Cliente(c *http.Client, salida string, regla Regla) *http.Client {
	copia := &http.Client{}
	if c != nil {
		*copia = *c
	}
	copia.Transport = Transporte(copia.Transport, salida, regla)
	return copia
}

// Anunciar escribe en el log, al arrancar un proceso, que está en modo demo.
func Anunciar(log *slog.Logger) {
	if Activo() {
		log.Warn("modo demo (IRIS_DEMO=1): no sale ningún envío (WhatsApp, correo, push, webhooks ni escrituras en Argos u Horus, voz)")
	}
}

// Control envuelve el Control de un net.Dialer (nil = ninguno): en modo demo corta la conexión
// antes de abrirla. Para los clientes que viven fuera de Iris (internal/voz no depende de Iris):
// Iris les pasa su Control envuelto.
func Control(salida string, base func(red, direccion string, c syscall.RawConn) error) func(red, direccion string, c syscall.RawConn) error {
	return func(red, direccion string, c syscall.RawConn) error {
		if err := Bloquear(salida); err != nil {
			return err
		}
		if base == nil {
			return nil
		}
		return base(red, direccion, c)
	}
}
