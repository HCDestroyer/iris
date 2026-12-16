package sippuente

import (
	"strings"
	"testing"
	"time"
)

// Una llamada puede sonar más que vidaTransaccion (64 s): un grupo de timbrado o una troncal de la
// Issabel suenan hasta 5 minutos. Antes, la limpieza borraba la transacción del INVITE a los 64 s y el
// 486/480/603 de la Issabel no llegaba al navegador (se quedaba «Sonando»), su ACK no salía, un CANCEL
// recibía 481 local y el 486 del navegador a una entrante no volvía a la Issabel.

// envejecer corre hacia atrás los relojes de las transacciones y los diálogos, y limpia.
func (b *pruebaPuente) envejecer(d time.Duration) {
	b.p.mu.Lock()
	defer b.p.mu.Unlock()
	for _, t := range b.p.txs {
		t.creada = t.creada.Add(-d)
		if t.final {
			t.finalEn = t.finalEn.Add(-d)
		}
	}
	for _, t := range b.p.invites {
		if _, en := b.p.txs[claveTx{t.ramaEnviada, t.metodo}]; !en {
			t.creada = t.creada.Add(-d)
		}
	}
	for k, c := range b.p.pendientesCen {
		c.creada = c.creada.Add(-d)
		b.p.pendientesCen[k] = c
	}
	for _, dl := range b.p.dialogos {
		dl.actividad = dl.actividad.Add(-d)
	}
	b.p.limpiar()
}

func salienteSonando(t *testing.T, b *pruebaPuente, callID, rama string) string {
	t.Helper()
	b.nav.entrada <- lineas("INVITE sip:205@pbx SIP/2.0", "Via: SIP/2.0/WSS a.invalid;branch="+rama, "Max-Forwards: 69", "From: <sip:201@pbx>;tag=navr",
		"To: <sip:205@pbx>", "Call-ID: "+callID, "CSeq: 1 INVITE", "Contact: <sip:201@a.invalid;transport=ws>", "Content-Length: 0", "", "")
	inv := b.de(b.cen)
	b.cen.entrada <- contestarA(t, inv, 180)
	if s := b.de(b.nav); primera(s) != "SIP/2.0 180 X" {
		t.Fatal(s)
	}
	return inv
}

func TestSalienteRechazadaTrasSonarMasDeUnMinuto(t *testing.T) {
	b := arrancarPrueba(t)
	inv := salienteSonando(t, b, "rz1", "z9hG4bKrz1")
	b.envejecer(2 * time.Minute)
	b.cen.entrada <- contestarA(t, inv, 486)
	if s := b.de(b.nav); primera(s) != "SIP/2.0 486 X" {
		t.Fatalf("el 486 de la Issabel no llegó al navegador:\n%s", s)
	}
	b.nav.entrada <- lineas("ACK sip:205@pbx SIP/2.0", "Via: SIP/2.0/WSS a.invalid;branch=z9hG4bKrz1", "Max-Forwards: 69", "From: <sip:201@pbx>;tag=navr",
		"To: <sip:205@pbx>;tag=x", "Call-ID: rz1", "CSeq: 1 ACK", "Content-Length: 0", "", "")
	if s := b.de(b.cen); !strings.HasPrefix(s, "ACK ") {
		t.Fatalf("el ACK del 486 no llegó a la Issabel:\n%s", s)
	}
}

func TestCancelarSalienteTrasSonarMasDeUnMinuto(t *testing.T) {
	b := arrancarPrueba(t)
	salienteSonando(t, b, "rz2", "z9hG4bKrz2")
	b.envejecer(2 * time.Minute)
	b.nav.entrada <- lineas("CANCEL sip:205@pbx SIP/2.0", "Via: SIP/2.0/WSS a.invalid;branch=z9hG4bKrz2", "Max-Forwards: 69", "From: <sip:201@pbx>;tag=navr",
		"To: <sip:205@pbx>", "Call-ID: rz2", "CSeq: 1 CANCEL", "Content-Length: 0", "", "")
	if s := b.de(b.cen); !strings.HasPrefix(s, "CANCEL ") {
		t.Fatalf("el CANCEL no llegó a la Issabel:\n%s", s)
	}
}

func TestRechazarEntranteTrasSonarMasDeUnMinuto(t *testing.T) {
	b := arrancarPrueba(t)
	b.cen.entrada <- entrante("rz3", "z9hG4bKrz3")
	b.de(b.nav)
	b.nav.entrada <- resp(180, "Ringing", "z9hG4bKrz3", "rz3", "INVITE", "navrz3")
	b.de(b.cen)
	b.envejecer(2 * time.Minute)
	b.nav.entrada <- resp(486, "Busy Here", "z9hG4bKrz3", "rz3", "INVITE", "navrz3")
	if s := b.de(b.cen); primera(s) != "SIP/2.0 486 Busy Here" {
		t.Fatalf("el 486 del navegador no llegó a la Issabel:\n%s", s)
	}
}

// Lo de antes sigue: pasados vidaInvite sin final, o vidaTransaccion después de la final, la
// transacción se borra y lo que llegue tarde no cruza el puente.
func TestInviteVencidoNoCruzaElPuente(t *testing.T) {
	b := arrancarPrueba(t)
	inv := salienteSonando(t, b, "rz4", "z9hG4bKrz4")
	b.envejecer(vidaInvite + time.Minute)
	b.cen.entrada <- contestarA(t, inv, 486)
	b.nadaDe(b.nav)

	b.cen.entrada <- entrante("rz5", "z9hG4bKrz5")
	b.de(b.nav)
	b.nav.entrada <- resp(180, "Ringing", "z9hG4bKrz5", "rz5", "INVITE", "navrz5")
	b.de(b.cen)
	b.envejecer(vidaInvite + time.Minute)
	b.nav.entrada <- resp(486, "Busy Here", "z9hG4bKrz5", "rz5", "INVITE", "navrz5")
	b.nadaDe(b.cen)
}

func TestInviteConFinalSeBorraTrasElACK(t *testing.T) {
	b := arrancarPrueba(t)
	inv := salienteSonando(t, b, "rz6", "z9hG4bKrz6")
	b.cen.entrada <- contestarA(t, inv, 486)
	b.de(b.nav)
	b.envejecer(2 * vidaTransaccion)
	b.p.mu.Lock()
	quedan := len(b.p.txs) + len(b.p.invites)
	b.p.mu.Unlock()
	if quedan != 0 {
		t.Fatalf("quedaron %d transacciones de un INVITE ya terminado", quedan)
	}
	b.nav.entrada <- lineas("ACK sip:205@pbx SIP/2.0", "Via: SIP/2.0/WSS a.invalid;branch=z9hG4bKrz6", "Max-Forwards: 69", "From: <sip:201@pbx>;tag=navr",
		"To: <sip:205@pbx>;tag=x", "Call-ID: rz6", "CSeq: 1 ACK", "Content-Length: 0", "", "")
	b.nadaDe(b.cen)
}
