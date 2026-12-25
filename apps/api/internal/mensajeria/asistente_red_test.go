package mensajeria_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria"
)

// B1: la URL del proveedor del asistente la escribe alguien de una empresa. Las IP privadas siguen
// permitidas (el servidor de IA del ISP), pero solo dentro de IRIS_ASISTENTE_REDES_PERMITIDAS cuando
// la hay, y nunca en la subred de los servicios de la instalación (IRIS_RED_COMPOSE).

func prefijos(v ...string) []netip.Prefix {
	out := make([]netip.Prefix, 0, len(v))
	for _, p := range v {
		out = append(out, netip.MustParsePrefix(p))
	}
	return out
}

func TestAsistenteRedPermitidasEInternas(t *testing.T) {
	compose := prefijos("172.28.10.0/24")
	// Sin IRIS_ASISTENTE_REDES_PERMITIDAS: cualquier privada, como antes, salvo la red del compose.
	sinLista := mensajeria.RedIA{Internas: compose}
	for ip, ok := range map[string]bool{"192.168.1.20": true, "10.0.0.5": true, "100.64.3.4": true, "8.8.8.8": true,
		"172.28.10.11": false, "172.28.10.200": false, "127.0.0.1": false, "169.254.169.254": false, "fe80::1": false} {
		if sinLista.Permite(netip.MustParseAddr(ip)) != ok {
			t.Errorf("sin lista, Permite(%s) debía ser %v", ip, ok)
		}
	}
	// Con la lista: una IP no pública solo dentro de ella; las públicas siguen; la red del compose
	// nunca, aunque la lista la incluya.
	conLista := mensajeria.RedIA{Permitidas: prefijos("10.20.0.0/16", "172.28.0.0/16", "fd12:3456::/32"), Internas: compose}
	for ip, ok := range map[string]bool{"10.20.1.5": true, "fd12:3456::9": true, "172.28.11.1": true, "8.8.8.8": true, "2800:3f0::1": true,
		"10.30.0.1": false, "192.168.1.20": false, "100.64.3.4": false, "fd99::1": false, "172.28.10.11": false, "::ffff:172.28.10.11": false,
		"127.0.0.1": false, "169.254.169.254": false, "100.100.100.200": false} {
		if conLista.Permite(netip.MustParseAddr(ip)) != ok {
			t.Errorf("con lista, Permite(%s) debía ser %v", ip, ok)
		}
	}
	// Loopback solo con IRIS_ASISTENTE_PERMITIR_LOOPBACK, aunque haya lista; la metadata nunca.
	lb := mensajeria.RedIA{Loopback: true, Permitidas: prefijos("10.20.0.0/16"), Internas: compose}
	if !lb.Permite(netip.MustParseAddr("127.0.0.1")) || lb.Permite(netip.MustParseAddr("169.254.169.254")) {
		t.Error("loopback permitido o metadata")
	}
	// Al guardar, una IP literal fuera de la regla es 422.
	for u, ok := range map[string]bool{"http://10.20.0.7:11434": true, "https://api.openai.com": true, "http://ia.lan:11434": true,
		"http://10.30.0.7:11434": false, "http://172.28.10.11:8080": false, "http://192.168.0.9": false} {
		if (mensajeria.ValidarURLRed(conLista, u, false) == nil) != ok {
			t.Errorf("ValidarURLRed(%s) debía ser %v", u, ok)
		}
	}
}

// La IP se revisa al conectar, ya resuelta: un nombre que apunta a la red interna (o que cambia de IP
// después de validarlo: DNS rebinding) no pasa.
func TestAsistenteRedSeRevisaAlConectar(t *testing.T) {
	var golpes int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { golpes++ }))
	defer srv.Close()
	u, _ := url.Parse(srv.URL)
	// «localhost» pasa la validación de la URL con loopback permitido, pero su IP (127.0.0.1) cae en
	// una red interna: el Dialer corta antes de conectar.
	porNombre := "http://localhost:" + u.Port() + "/v1/models"
	interna := mensajeria.RedIA{Loopback: true, Internas: prefijos("127.0.0.0/8", "::1/128")}
	if err := mensajeria.ValidarURLRed(interna, "http://localhost:"+u.Port(), false); err != nil {
		t.Fatalf("el nombre debía pasar la validación (se revisa al conectar): %v", err)
	}
	ctx, cancelar := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancelar()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, porNombre, nil)
	res, err := mensajeria.NuevoHTTPIA(5*time.Second, interna).Do(req)
	if err == nil {
		_ = res.Body.Close()
	}
	if err == nil || !strings.Contains(err.Error(), "destino no permitido") {
		t.Fatalf("la red interna no se cortó al conectar: %v", err)
	}
	if golpes != 0 {
		t.Fatalf("el destino recibió %d peticiones", golpes)
	}
	// Con la misma URL y sin la red interna, conecta.
	req, _ = http.NewRequestWithContext(ctx, http.MethodGet, porNombre, nil)
	res, err = mensajeria.NuevoHTTPIA(5*time.Second, mensajeria.RedIA{Loopback: true}).Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = res.Body.Close()
	if golpes != 1 {
		t.Fatalf("golpes: %d", golpes)
	}
}

// Al guardar los ajustes, la URL en la red de la instalación o fuera de la lista es 422
// url_no_permitida; dentro de la lista, se guarda.
func TestAsistenteAjustesRespetaLasRedes(t *testing.T) {
	x := nuevaBandejaIACon(t, func(c *mensajeria.Config) {
		c.RedesPermitidasIA = prefijos("10.20.0.0/16")
		c.RedesInternasIA = prefijos("10.20.9.0/24")
	})
	x.exigir(x.ajustes(map[string]any{"proveedor": "ollama", "url": "http://10.20.9.11:8080", "modelo": "llama3"}), http.StatusUnprocessableEntity,
		"type", "urn:iris:problema:url_no_permitida")
	x.exigir(x.ajustes(map[string]any{"proveedor": "ollama", "url": "http://192.168.0.50:11434", "modelo": "llama3"}), http.StatusUnprocessableEntity,
		"type", "urn:iris:problema:url_no_permitida")
	x.exigir(x.ajustes(map[string]any{"proveedor": "ollama", "url": "http://10.20.1.50:11434", "modelo": "llama3"}), http.StatusOK)
}

// La red del compose se bloquea también en los demás destinos que se configuran desde el panel: el
// AMI y el WSS de la centralita y el Servidor de IA (enlace y canal), al validar y al conectar.
func TestRedComposeBloqueadaEnTodosLosDestinos(t *testing.T) {
	m := mensajeria.Nuevo(mensajeria.Config{RedesInternasIA: prefijos("172.28.10.0/24")})
	for nombre, control := range map[string]func(string, string, syscall.RawConn) error{
		"ami": m.ControlAMI(), "wss": m.ControlWSS(), "servidor_ia": m.ControlServidorIA(),
	} {
		if err := control("tcp4", "172.28.10.11:8080", nil); err == nil {
			t.Errorf("%s: conectó a la red del compose", nombre)
		}
		if err := control("tcp4", "10.0.0.5:5038", nil); err != nil {
			t.Errorf("%s: rechazó una IP de la LAN: %v", nombre, err)
		}
		if err := control("tcp6", "[2002:ac1c:a0b::1]:443", nil); err == nil {
			t.Errorf("%s: pasó la red del compose disfrazada de 6to4", nombre)
		}
	}
	if err := m.ValidarHostCentralita("172.28.10.5"); err == nil {
		t.Error("centralita en la red del compose")
	}
	if err := m.ValidarHostCentralita("10.0.0.5"); err != nil {
		t.Errorf("centralita en la LAN: %v", err)
	}
	if _, err := m.ValidarURLMotor("https://172.28.10.20:8443"); err == nil {
		t.Error("Servidor de IA en la red del compose")
	}
	if _, err := m.ValidarURLMotor("https://10.0.0.20:8443"); err != nil {
		t.Errorf("Servidor de IA en la LAN: %v", err)
	}
}

// 6to4: la regla se aplica a la IPv4 embebida (interna o fuera de la lista no pasa).
func TestAsistenteRed6to4(t *testing.T) {
	r := mensajeria.RedIA{Permitidas: prefijos("10.20.0.0/16"), Internas: prefijos("172.28.10.0/24")}
	for ip, ok := range map[string]bool{"2002:ac1c:a0b::1": false, "2002:a14:105::1": true, "2002:c0a8:101::1": false, "2002:808:808::1": true} {
		if r.Permite(netip.MustParseAddr(ip)) != ok {
			t.Errorf("Permite(%s) debía ser %v", ip, ok)
		}
	}
}

// Una falla de «Probar» responde al cabo del retardo fijo, también con el puerto cerrado (sin oráculo
// de tiempo).
func TestAsistenteProbarFallaConRetardoFijo(t *testing.T) {
	x := nuevaBandejaIACon(t, func(c *mensajeria.Config) { c.RetardoFallaPruebaIA = 400 * time.Millisecond })
	cerrado := httptest.NewServer(http.NotFoundHandler())
	url := cerrado.URL
	cerrado.Close()
	inicio := time.Now()
	r := x.api(x.admin, http.MethodPost, "/asistente/probar", map[string]any{"proveedor": "openai_compatible", "url": url, "modelo": "m"})
	x.exigir(r, http.StatusOK, "estado", "error", "detalle", mensajeria.DetalleFallaIA)
	if d := time.Since(inicio); d < 400*time.Millisecond {
		t.Fatalf("la falla respondió en %v, antes del retardo fijo", d)
	}
}
