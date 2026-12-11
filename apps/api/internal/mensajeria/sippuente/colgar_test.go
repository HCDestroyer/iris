package sippuente

import (
	"strconv"
	"strings"
	"testing"
)

// El BYE es el que arma JsSIP 3.13.9 al colgar (capturado de la librería). Asterisk llama al registro: el To de su INVITE es la URI del Contact reescrito (sip:201@<IP de Iris>;ob),
// no el dominio. JsSIP cuelga con ese To como From: el BYE tiene que llegar a la Issabel (antes salía un
// 403 local y la llamada seguía hasta que colgaba el otro lado).
func entranteDeAsterisk(callID, rama string) []byte {
	return lineas("INVITE sip:201@10.0.0.7:44112;transport=ws;ob SIP/2.0", "Via: SIP/2.0/WSS 172.31.2.3:8089;rport;branch="+rama+";alias",
		"From: \"Celular\" <sip:55551234@172.31.2.3>;tag=asttag", "To: <sip:201@10.0.0.7;ob>", "Contact: <sip:asterisk@issabel.local:5060;transport=ws>",
		"Call-ID: "+callID, "CSeq: 100 INVITE", "Content-Length: 0", "", "")
}

func contestarEntrante(t *testing.T, b *pruebaPuente, callID, rama string) {
	t.Helper()
	b.nav.entrada <- lineas("SIP/2.0 200 OK", "Via: SIP/2.0/WSS 172.31.2.3:8089;rport;branch="+rama+";alias",
		"From: \"Celular\" <sip:55551234@172.31.2.3>;tag=asttag", "To: <sip:201@10.0.0.7;ob>;tag=navtag", "Call-ID: "+callID, "CSeq: 100 INVITE",
		"Contact: <sip:201@a.invalid;transport=ws>", "Content-Length: 0", "", "")
	if s := b.de(b.cen); primera(s) != "SIP/2.0 200 OK" {
		t.Fatalf("la 200 no llegó a la Issabel:\n%s", s)
	}
}

func TestColgarEntranteDesdeElNavegador(t *testing.T) {
	b := arrancarPrueba(t)
	b.cen.entrada <- entranteDeAsterisk("ent-a", "z9hG4bKenta")
	b.de(b.nav)
	contestarEntrante(t, b, "ent-a", "z9hG4bKenta")
	b.cen.entrada <- lineas("ACK sip:201@10.0.0.7:44112;transport=ws SIP/2.0", "Via: SIP/2.0/WSS 172.31.2.3:8089;rport;branch=z9hG4bKack;alias",
		"From: \"Celular\" <sip:55551234@172.31.2.3>;tag=asttag", "To: <sip:201@10.0.0.7;ob>;tag=navtag", "Call-ID: ent-a", "CSeq: 100 ACK", "Content-Length: 0", "", "")
	b.de(b.nav)
	b.nav.entrada <- lineas("BYE sip:asterisk@issabel.local:5060;transport=ws SIP/2.0", "Via: SIP/2.0/WSS a.invalid;branch=z9hG4bKbyeent", "Max-Forwards: 69",
		"To: <sip:55551234@172.31.2.3>;tag=asttag", "From: \"Ana\" <sip:201@10.0.0.7;ob>;tag=navtag", "Call-ID: ent-a", "CSeq: 4759 BYE",
		"Allow: INVITE,ACK,CANCEL,BYE,UPDATE,MESSAGE,OPTIONS,REFER,INFO,NOTIFY,SUBSCRIBE", "Supported: outbound", "User-Agent: Iris", "Content-Length: 0", "", "")
	bye := b.de(b.cen)
	if !strings.HasPrefix(bye, "BYE sip:asterisk@issabel.local:5060;transport=ws SIP/2.0") {
		t.Fatalf("el BYE no llegó a la Issabel:\n%s", bye)
	}
	b.cen.entrada <- contestarA(t, bye, 200)
	if s := b.de(b.nav); primera(s) != "SIP/2.0 200 X" {
		t.Fatalf("la 200 del BYE no volvió al navegador:\n%s", s)
	}
	b.p.mu.Lock()
	terminado := b.p.dialogos["ent-a"].terminado
	b.p.mu.Unlock()
	if !terminado {
		t.Fatal("la llamada no quedó terminada")
	}
}

// El From relajado vale solo para la URI exacta del To de la entrante y para la llamada viva.
func TestEntranteNoAceptaOtroFrom(t *testing.T) {
	b := arrancarPrueba(t)
	b.cen.entrada <- entranteDeAsterisk("ent-b", "z9hG4bKentb")
	b.de(b.nav)
	contestarEntrante(t, b, "ent-b", "z9hG4bKentb")
	casos := []struct{ from, quiere string }{
		{"From: <sip:201@203.0.113.9;ob>;tag=navtag", "SIP/2.0 403"}, // otro host
		{"From: <sip:202@10.0.0.7;ob>;tag=navtag", "SIP/2.0 403"},    // otro usuario
		{"From: <sip:201@10.0.0.7;ob>;tag=otra", "SIP/2.0 481"},      // otra etiqueta
	}
	for i, c := range casos {
		b.nav.entrada <- lineas("BYE sip:asterisk@issabel.local:5060;transport=ws SIP/2.0", "Via: SIP/2.0/WSS a.invalid;branch=z9hG4bKbyex"+string(rune('a'+i)), "Max-Forwards: 69",
			"To: \"Celular\" <sip:55551234@172.31.2.3>;tag=asttag", c.from, "Call-ID: ent-b", "CSeq: 7 BYE", "Content-Length: 0", "", "")
		if s := b.de(b.nav); !strings.HasPrefix(s, c.quiere) {
			t.Fatalf("%s: quería %s local y salió:\n%s", c.from, c.quiere, s)
		}
		b.nadaDe(b.cen)
	}
	// Una petición fuera de diálogo con ese From sigue sin valer.
	b.nav.entrada <- lineas("OPTIONS sip:pbx SIP/2.0", "Via: SIP/2.0/WSS a.invalid;branch=z9hG4bKoptx", "Max-Forwards: 69",
		"To: <sip:pbx>", "From: <sip:201@10.0.0.7;ob>;tag=navtag", "Call-ID: ent-b", "CSeq: 8 OPTIONS", "Content-Length: 0", "", "")
	if s := b.de(b.nav); !strings.HasPrefix(s, "SIP/2.0 403") {
		t.Fatalf("OPTIONS fuera de diálogo con el From de la entrante: %s", primera(s))
	}
	b.nadaDe(b.cen)
}

// Saliente: el BYE del navegador llega a la Issabel y su 200 vuelve.
func TestColgarSalienteDesdeElNavegador(t *testing.T) {
	b := arrancarPrueba(t)
	b.nav.entrada <- lineas("INVITE sip:205@pbx SIP/2.0", "Via: SIP/2.0/WSS a.invalid;branch=z9hG4bKsalc", "Max-Forwards: 69", "From: <sip:201@pbx>;tag=navs",
		"To: <sip:205@pbx>", "Call-ID: sal-c", "CSeq: 1 INVITE", "Contact: <sip:201@a.invalid;transport=ws>", "Content-Length: 0", "", "")
	inv := b.de(b.cen)
	b.cen.entrada <- contestarA(t, inv, 200, "Contact: <sip:asterisk@issabel.local:5060;transport=ws>")
	ok := b.de(b.nav)
	if primera(ok) != "SIP/2.0 200 X" {
		t.Fatal(ok)
	}
	totag, _ := peticionTo(t, ok)
	b.nav.entrada <- lineas("ACK sip:asterisk@issabel.local:5060;transport=ws SIP/2.0", "Via: SIP/2.0/WSS a.invalid;branch=z9hG4bKacks", "Max-Forwards: 69",
		"From: <sip:201@pbx>;tag=navs", "To: <sip:205@pbx>;tag="+totag, "Call-ID: sal-c", "CSeq: 1 ACK", "Content-Length: 0", "", "")
	b.de(b.cen)
	b.nav.entrada <- lineas("BYE sip:asterisk@issabel.local:5060;transport=ws SIP/2.0", "Via: SIP/2.0/WSS a.invalid;branch=z9hG4bKbyes", "Max-Forwards: 69",
		"From: <sip:201@pbx>;tag=navs", "To: <sip:205@pbx>;tag="+totag, "Call-ID: sal-c", "CSeq: 2 BYE", "Content-Length: 0", "", "")
	bye := b.de(b.cen)
	if !strings.HasPrefix(bye, "BYE ") {
		t.Fatalf("el BYE no llegó a la Issabel:\n%s", bye)
	}
	b.cen.entrada <- contestarA(t, bye, 200)
	if s := b.de(b.nav); primera(s) != "SIP/2.0 200 X" {
		t.Fatalf("la 200 del BYE no volvió:\n%s", s)
	}
}

func peticionTo(t *testing.T, s string) (string, bool) {
	t.Helper()
	for _, l := range strings.Split(s, "\r\n") {
		if strings.HasPrefix(l, "To:") {
			_, tag, ok := strings.Cut(l, ";tag=")
			return tag, ok
		}
	}
	return "", false
}

// fromEntrante: el From que JsSIP usa dentro de la entrante de entranteDeAsterisk.
const fromEntrante = "From: \"Ana\" <sip:201@10.0.0.7;ob>;tag=navtag"

func peticionNav(metodo, rama, callID, to, from string, cseq int, extra ...string) []byte {
	l := []string{metodo + " sip:asterisk@issabel.local:5060;transport=ws SIP/2.0", "Via: SIP/2.0/WSS a.invalid;branch=z9hG4bK" + rama, "Max-Forwards: 69",
		to, from, "Call-ID: " + callID, "CSeq: " + strconv.Itoa(cseq) + " " + metodo}
	l = append(l, extra...)
	return lineas(append(l, "Content-Length: 0", "", "")...)
}

// Con la llamada ya colgada, el From de la entrante deja de valer: nada sale a la Issabel.
func TestEntranteTerminadaNoAceptaElFrom(t *testing.T) {
	b := arrancarPrueba(t)
	b.cen.entrada <- entranteDeAsterisk("ent-c", "z9hG4bKentc")
	b.de(b.nav)
	contestarEntrante(t, b, "ent-c", "z9hG4bKentc")
	b.cen.entrada <- lineas("BYE sip:201@10.0.0.7:44112;transport=ws SIP/2.0", "Via: SIP/2.0/WSS 172.31.2.3:8089;rport;branch=z9hG4bKastbye;alias",
		"From: \"Celular\" <sip:55551234@172.31.2.3>;tag=asttag", "To: <sip:201@10.0.0.7;ob>;tag=navtag", "Call-ID: ent-c", "CSeq: 101 BYE", "Content-Length: 0", "", "")
	b.de(b.nav)
	b.nav.entrada <- peticionNav("BYE", "tarde", "ent-c", "To: <sip:55551234@172.31.2.3>;tag=asttag", fromEntrante, 9)
	if s := b.de(b.nav); !strings.HasPrefix(s, "SIP/2.0 403") && !strings.HasPrefix(s, "SIP/2.0 481") {
		t.Fatalf("BYE tras colgar: quería 403 o 481 local y salió:\n%s", s)
	}
	b.nadaDe(b.cen)
}

// Un INVITE nuevo (sin etiqueta en el To) con el From de la entrante: 403 y la política ni se consulta.
func TestINVITENuevoConElFromDeLaEntrante(t *testing.T) {
	b := arrancarPrueba(t)
	b.cen.entrada <- entranteDeAsterisk("ent-d", "z9hG4bKentd")
	b.de(b.nav)
	contestarEntrante(t, b, "ent-d", "z9hG4bKentd")
	b.nav.entrada <- lineas("INVITE sip:205@pbx SIP/2.0", "Via: SIP/2.0/WSS a.invalid;branch=z9hG4bKinvnuevo", "Max-Forwards: 69",
		"To: <sip:205@pbx>", fromEntrante, "Call-ID: ent-d", "CSeq: 9 INVITE", "Contact: <sip:201@a.invalid;transport=ws>", "Content-Length: 0", "", "")
	if s := b.de(b.nav); !strings.HasPrefix(s, "SIP/2.0 403") {
		t.Fatalf("INVITE sin etiqueta: quería 403 y salió:\n%s", s)
	}
	b.nadaDe(b.cen)
	b.pol.mu.Lock()
	n := b.pol.invitar
	b.pol.mu.Unlock()
	if n != 0 {
		t.Fatalf("Politica.Invitar se llamó %d veces", n)
	}
}

// REFER antes de la 200 del navegador (solo con la 180): 403 y nada a la Issabel.
func TestREFERAntesDeContestarLaEntrante(t *testing.T) {
	b := arrancarPrueba(t)
	b.cen.entrada <- entranteDeAsterisk("ent-e", "z9hG4bKente")
	b.de(b.nav)
	b.nav.entrada <- lineas("SIP/2.0 180 Ringing", "Via: SIP/2.0/WSS 172.31.2.3:8089;rport;branch=z9hG4bKente;alias",
		"From: \"Celular\" <sip:55551234@172.31.2.3>;tag=asttag", "To: <sip:201@10.0.0.7;ob>;tag=navtag", "Call-ID: ent-e", "CSeq: 100 INVITE",
		"Contact: <sip:201@a.invalid;transport=ws>", "Content-Length: 0", "", "")
	if s := b.de(b.cen); primera(s) != "SIP/2.0 180 Ringing" {
		t.Fatal(s)
	}
	b.nav.entrada <- peticionNav("REFER", "referpre", "ent-e", "To: <sip:55551234@172.31.2.3>;tag=asttag", fromEntrante, 9, "Refer-To: <sip:205@pbx>")
	if s := b.de(b.nav); !strings.HasPrefix(s, "SIP/2.0 403") {
		t.Fatalf("REFER antes de la 200: quería 403 y salió:\n%s", s)
	}
	b.nadaDe(b.cen)
}

// En una saliente, el From relajado no vale: el navegador sigue atado al dominio de la centralita.
func TestSalienteNoAceptaElFromDeEntrante(t *testing.T) {
	b := arrancarPrueba(t)
	b.nav.entrada <- lineas("INVITE sip:205@pbx SIP/2.0", "Via: SIP/2.0/WSS a.invalid;branch=z9hG4bKsald", "Max-Forwards: 69", "From: <sip:201@pbx>;tag=navtag",
		"To: <sip:205@pbx>", "Call-ID: sal-d", "CSeq: 1 INVITE", "Contact: <sip:201@a.invalid;transport=ws>", "Content-Length: 0", "", "")
	inv := b.de(b.cen)
	b.cen.entrada <- contestarA(t, inv, 200, "Contact: <sip:asterisk@issabel.local:5060;transport=ws>")
	ok := b.de(b.nav)
	totag, _ := peticionTo(t, ok)
	b.nav.entrada <- peticionNav("BYE", "salfrom", "sal-d", "To: <sip:205@pbx>;tag="+totag, "From: <sip:201@10.0.0.7;ob>;tag=navtag", 2)
	if s := b.de(b.nav); !strings.HasPrefix(s, "SIP/2.0 403") {
		t.Fatalf("saliente con el From de una entrante: quería 403 y salió:\n%s", s)
	}
	b.nadaDe(b.cen)
}
