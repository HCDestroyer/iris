package mensajeria

import (
	"context"
	"time"

	"github.com/google/uuid"
)

// Lo que corren los jobs de la mensajería (y una ruta), llamado en línea por un proceso que no tiene
// la cola de River de la mensajería. Uso interno: la siembra del demo (`iris demo`, internal/demo)
// escribe la historia de la bandeja por el mismo camino que la producción. Cada función es el mismo
// código del job o de la ruta, sin cambiar sus validaciones ni su comportamiento.

// ProcesarEntrante procesa un webhook de Meta ya guardado en mensajeria.entrantes por RecibirMeta
// (lo que hace el job mensajeria.procesar_entrante). Es idempotente: uno ya procesado no cambia.
func (m *Modulo) ProcesarEntrante(ctx context.Context, id int64) error {
	_, err := m.procesarMeta.Ejecutar(ctx, id)
	return err
}

// EnviarMensajeConv corre un intento del job mensajeria.enviar_mensaje para un mensaje saliente de
// una conversación, con sus cortes (una empresa de prueba no envía: queda enviado con id «demo:…»).
// Devuelve la espera si el job se pospondría.
func (m *Modulo) EnviarMensajeConv(ctx context.Context, id uuid.UUID) (time.Duration, error) {
	return m.procesarMensaje(ctx, id, false)
}

// FijarRecibirLlamadas enciende o apaga «Recibir llamadas» en un navegador: lo mismo que
// POST /llamadas/recibir/encender y …/apagar.
func (m *Modulo) FijarRecibirLlamadas(ctx context.Context, navegador string, recibe bool) (RecibirLlamadas, error) {
	return m.Voz.Recibir.Ejecutar(ctx, EntradaRecibir{Navegador: navegador, recibe: recibe})
}
