package mensajeria_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/emiago/sipgo/sip"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria"
)

// Llamadas entrantes en la app (contratos/voz.md §3.12, E4c fase 4): la guardia registra la extensión
// del técnico, el timbre avisa al teléfono, la app contesta heredando la conexión, o rechaza con la clave
// del push, o cuelgan antes. Contra Postgres real y el Asterisk falso.

func nuevoBancoGuardia(t *testing.T) *bancoTelefono {
	t.Helper()
	b := nuevoBancoTelefono(t, func(c *mensajeria.Config) {
		c.GuardiaRevision = 100 * time.Millisecond
		c.GuardiaReintento = 300 * time.Millisecond
		c.TimbreEspera = 4 * time.Second
	})
	ctx, cancelar := context.WithCancel(context.Background())
	hecho := make(chan struct{})
	go func() {
		defer close(hecho)
		b.m.CorrerGuardias(ctx, b.bd.(*pgxpool.Pool), nil)
	}()
	t.Cleanup(func() {
		cancelar()
		<-hecho
	})
	return b
}

func (b *bancoTelefono) guardiaMia(p persona) map[string]any {
	b.t.Helper()
	r := b.api(p, http.MethodGet, "/telefono", nil)
	b.exigir(r, http.StatusOK)
	g, _ := r.cuerpo["guardia"].(map[string]any)
	return g
}

func (b *bancoTelefono) timbreDe(usuario int64) (id, estado, clave string) {
	b.t.Helper()
	var c *string
	err := b.bd.QueryRow(b.ctx, `SELECT id::text, estado, clave FROM mensajeria.telefono_timbres WHERE usuario_id = $1 ORDER BY creado_en DESC, id DESC LIMIT 1`,
		usuario).Scan(&id, &estado, &c)
	if err != nil {
		return "", "", ""
	}
	if c != nil {
		clave = *c
	}
	return id, estado, clave
}

func (b *bancoTelefono) eventos(evento, campo, valor string) []map[string]any {
	b.t.Helper()
	filas, err := b.bd.Query(b.ctx, `SELECT payload FROM integracion.outbox WHERE evento = $1 AND payload->>$2 = $3 ORDER BY id`, evento, campo, valor)
	if err != nil {
		b.t.Fatal(err)
	}
	defer filas.Close()
	var out []map[string]any
	for filas.Next() {
		var p map[string]any
		if err := filas.Scan(&p); err != nil {
			b.t.Fatal(err)
		}
		out = append(out, p)
	}
	return out
}

func (b *bancoTelefono) encenderGuardia() {
	b.t.Helper()
	r := b.api(b.agente, http.MethodPost, "/telefono/guardia", map[string]any{"activa": true})
	b.exigir(r, http.StatusOK)
	if r.cuerpo["activa"] != true || r.cuerpo["venceEn"] == nil {
		b.t.Fatalf("guardia: %v", r.cuerpo)
	}
	b.hasta(func() bool { return b.sip.Registrados() == 1 }, "la guardia no registró la extensión")
	b.hasta(func() bool { return b.guardiaMia(b.agente)["estado"] == "registrada" }, "la guardia no quedó registrada")
}

// anonima: un POST sin sesión ni token (el botón de la notificación).
func (b *bancoTelefono) anonima(ruta string, cuerpo any) respuesta {
	b.t.Helper()
	return b.anonimaDesde("", ruta, cuerpo)
}

// anonimaDesde: como anonima, desde la IP dada (vacía: la de httptest).
func (b *bancoTelefono) anonimaDesde(ip, ruta string, cuerpo any) respuesta {
	b.t.Helper()
	crudo, _ := json.Marshal(cuerpo)
	req := httptest.NewRequest(http.MethodPost, rutaMsj+ruta, bytes.NewReader(crudo))
	req.Header.Set("Content-Type", "application/json")
	if ip != "" {
		req.RemoteAddr = ip + ":40000"
	}
	w := httptest.NewRecorder()
	b.h.ServeHTTP(w, req)
	r := respuesta{status: w.Code, h: w.Header()}
	_ = json.Unmarshal(w.Body.Bytes(), &r.cuerpo)
	return r
}

// leerSIP lee el siguiente mensaje SIP del WebSocket de la app.
func (w *telefonoWS) leerSIP() sip.Message {
	w.t.Helper()
	ctx, cancelar := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancelar()
	_, b, err := w.c.Read(ctx)
	if err != nil {
		w.t.Fatalf("leer: %v", err)
	}
	m, err := sip.ParseMessage(b)
	if err != nil {
		w.t.Fatal(err)
	}
	return m
}

func TestTelefonoGuardiaContestarDesdeLaApp(t *testing.T) {
	b := nuevoBancoGuardia(t)
	if g := b.guardiaMia(b.agente); g["activa"] != false {
		t.Fatalf("sin encender: %v", g)
	}
	b.encenderGuardia()
	if ev := b.eventos("telefono.guardia_cambiada", "usuario_id", fmt.Sprint(b.agente.id)); len(ev) != 1 || ev[0]["activa"] != true || ev[0]["origen"] != "app" {
		t.Fatalf("telefono.guardia_cambiada: %v", ev)
	}
	// Renovar (la app al abrirse) no audita ni emite otra vez.
	b.exigir(b.api(b.agente, http.MethodPost, "/telefono/guardia", map[string]any{"activa": true}), http.StatusOK)
	if ev := b.eventos("telefono.guardia_cambiada", "usuario_id", fmt.Sprint(b.agente.id)); len(ev) != 1 {
		t.Fatalf("una renovación no emite: %v", ev)
	}
	// Entra una llamada a la extensión: suena en la Issabel (180) y se crea el timbre con su evento.
	callID := b.sip.LlamarRegistrado("55551234", dominioSIP)
	if callID == "" {
		t.Fatal("la extensión no estaba registrada")
	}
	var timbre, clave string
	b.hasta(func() bool {
		var estado string
		timbre, estado, clave = b.timbreDe(b.agente.id)
		return timbre != "" && estado == "sonando"
	}, "no se creó el timbre")
	if _, ok := b.sip.Esperar(2*time.Second, func(m string) bool { return strings.HasPrefix(m, "SIP/2.0 180") && strings.Contains(m, callID) }); !ok {
		t.Fatal("la Issabel no recibió el 180")
	}
	ev := b.eventos("llamada.timbre_app", "timbre_id", timbre)
	if len(ev) != 1 || ev[0]["usuario_id"] != float64(b.agente.id) || ev[0]["vence_en"] == nil || strings.Contains(fmt.Sprint(ev[0]), "5555") {
		t.Fatalf("llamada.timbre_app (nunca el número): %v", ev)
	}
	if strings.Contains(fmt.Sprint(ev[0]), clave) {
		t.Fatal("la clave del timbre no va en el evento")
	}
	// Otra persona no puede contestar este timbre: 404 (antes que cualquier otra regla).
	b.exigir(b.api(b.agente2, http.MethodPost, "/telefono/abrir", map[string]any{"dispositivo": "app", "timbreId": timbre}), http.StatusNotFound)
	// El panel no contesta timbres.
	b.exigir(b.api(b.agente, http.MethodPost, "/telefono/abrir", map[string]any{"dispositivo": "panel", "timbreId": timbre}), http.StatusUnprocessableEntity)
	// La app contesta: ticket con el timbre, WebSocket y le llega el INVITE de la guardia.
	r := b.api(b.agente, http.MethodPost, "/telefono/abrir", map[string]any{"dispositivo": "app", "timbreId": timbre})
	b.exigir(r, http.StatusCreated)
	if _, e, _ := b.timbreDe(b.agente.id); e != "contestando" {
		t.Fatalf("timbre al abrir: %s", e)
	}
	// Ya «contestando»: otro teléfono de la misma persona no lo vuelve a contestar.
	b.exigirProblema(b.api(b.agente, http.MethodPost, "/telefono/abrir", map[string]any{"dispositivo": "app", "timbreId": timbre}), http.StatusGone, "timbre_terminado")
	w, _, err := b.dial(b.agente, r.cuerpo["ticket"].(string), "")
	if err != nil {
		t.Fatal(err)
	}
	inv, ok := w.leerSIP().(*sip.Request)
	if !ok || !inv.IsInvite() || string(*inv.CallID()) != callID {
		t.Fatalf("esperaba el INVITE heredado: %v", inv)
	}
	res := sip.NewResponseFromRequest(inv, 200, "OK", nil)
	res.To().Params.Add("tag", "app-1")
	res.AppendHeader(sip.NewHeader("Contact", "<sip:201@abc.invalid;transport=ws>"))
	// mandar() pasa LF a CRLF: la respuesta de sipgo ya va con CRLF.
	w.mandar(strings.ReplaceAll(res.String(), "\r\n", "\n"))
	if _, ok := b.sip.Esperar(3*time.Second, func(m string) bool { return strings.HasPrefix(m, "SIP/2.0 200") && strings.Contains(m, callID) }); !ok {
		t.Fatalf("la 2xx de la app no llegó a la Issabel: %v", b.sip.Recibidos())
	}
	b.hasta(func() bool { _, e, _ := b.timbreDe(b.agente.id); return e == "contestado" }, "el timbre no quedó contestado")
	if _, _, c := b.timbreDe(b.agente.id); c != "" {
		t.Fatal("la clave se borra al terminar el timbre")
	}
	if ev := b.eventos("llamada.timbre_terminado", "timbre_id", timbre); len(ev) != 1 || ev[0]["estado"] != "contestado" {
		t.Fatalf("llamada.timbre_terminado: %v", ev)
	}
	// Mientras la app habla, la guardia no se vuelve a registrar (la conexión es la de la app).
	b.hasta(func() bool { return b.guardiaMia(b.agente)["estado"] == "en_navegador" }, "con la conexión de la app la guardia queda en espera")
	// Al colgar la app, la guardia vuelve a registrarse sola.
	_ = w.c.Close(websocket.StatusNormalClosure, "")
	b.hasta(func() bool { return b.guardiaMia(b.agente)["estado"] == "registrada" && b.sip.Registrados() >= 1 }, "la guardia no volvió")
	// El mismo timbre ya no se puede volver a contestar.
	b.exigirProblema(b.api(b.agente, http.MethodPost, "/telefono/abrir", map[string]any{"dispositivo": "app", "timbreId": timbre}), http.StatusGone, "timbre_terminado")
}

func TestTelefonoGuardiaRechazarCancelarYSinRespuesta(t *testing.T) {
	b := nuevoBancoGuardia(t)
	b.encenderGuardia()
	// Rechazar desde la notificación: sin sesión, con la clave del push.
	callID := b.sip.LlamarRegistrado("55551234", dominioSIP)
	var timbre, clave string
	b.hasta(func() bool { timbre, _, clave = b.timbreDe(b.agente.id); return timbre != "" && clave != "" }, "no se creó el timbre")
	b.exigirProblema(b.anonima("/telefono/timbres/"+timbre+"/rechazar", map[string]any{"clave": strings.Repeat("x", 43)}), http.StatusNotFound, "timbre_no_encontrado")
	r := b.anonima("/telefono/timbres/"+timbre+"/rechazar", map[string]any{"clave": clave})
	b.exigir(r, http.StatusOK)
	if _, ok := b.sip.Esperar(3*time.Second, func(m string) bool { return strings.HasPrefix(m, "SIP/2.0 486") && strings.Contains(m, callID) }); !ok {
		t.Fatal("el rechazo no llegó a la Issabel como 486")
	}
	if ev := b.eventos("llamada.timbre_terminado", "timbre_id", timbre); len(ev) != 1 || ev[0]["estado"] != "rechazado" {
		t.Fatalf("rechazado: %v", ev)
	}
	b.exigirProblema(b.anonima("/telefono/timbres/"+timbre+"/rechazar", map[string]any{"clave": clave}), http.StatusGone, "timbre_terminado")
	// Terminado, con otra clave: 404 (sin la clave correcta nunca se sabe si existe).
	b.exigirProblema(b.anonima("/telefono/timbres/"+timbre+"/rechazar", map[string]any{"clave": strings.Repeat("y", 43)}), http.StatusNotFound, "timbre_no_encontrado")
	// La auditoría nunca guarda la clave.
	var n int
	if err := b.bd.QueryRow(b.ctx, `SELECT count(*) FROM auditoria.acciones WHERE entrada::text LIKE '%' || $1 || '%'`, clave).Scan(&n); err != nil || n != 0 {
		t.Fatalf("la clave quedó en la auditoría: %d %v", n, err)
	}

	// Colgaron antes de contestar: 487 y el timbre «cancelado» (el push apaga el timbre del teléfono).
	callID = b.sip.LlamarRegistrado("55559999", dominioSIP)
	b.hasta(func() bool { id, e, _ := b.timbreDe(b.agente.id); return id != timbre && e == "sonando" }, "no se creó el segundo timbre")
	timbre2, _, _ := b.timbreDe(b.agente.id)
	b.sip.Cancelar(callID)
	b.hasta(func() bool { _, e, _ := b.timbreDe(b.agente.id); return e == "cancelado" }, "el timbre no quedó cancelado")
	if ev := b.eventos("llamada.timbre_terminado", "timbre_id", timbre2); len(ev) != 1 || ev[0]["estado"] != "cancelado" {
		t.Fatalf("cancelado: %v", ev)
	}

	// Nadie contesta: 480 al vencer (la Issabel pasa al buzón o al siguiente).
	callID = b.sip.LlamarRegistrado("55550000", dominioSIP)
	if _, ok := b.sip.Esperar(8*time.Second, func(m string) bool { return strings.HasPrefix(m, "SIP/2.0 480") && strings.Contains(m, callID) }); !ok {
		t.Fatal("sin 480 al vencer")
	}
	b.hasta(func() bool { _, e, _ := b.timbreDe(b.agente.id); return e == "sin_respuesta" }, "el timbre no quedó sin respuesta")
}

// Con el teléfono abierto en el panel suena ahí: la guardia se suelta y vuelve al cerrarlo. Apagar la
// guardia la quita de la Issabel.
func TestTelefonoGuardiaConElPanelAbiertoYApagar(t *testing.T) {
	b := nuevoBancoGuardia(t)
	b.encenderGuardia()
	w, _, err := b.dial(b.agente, b.abrir(b.agente, "panel"), baseIris)
	if err != nil {
		t.Fatal(err)
	}
	b.hasta(func() bool { return b.guardiaMia(b.agente)["estado"] == "en_navegador" }, "la guardia no cedió al panel")
	b.hasta(func() bool { return b.sip.Registrados() == 0 }, "la guardia no quitó su registro")
	_ = w.c.Close(websocket.StatusNormalClosure, "")
	b.hasta(func() bool { return b.guardiaMia(b.agente)["estado"] == "registrada" && b.sip.Registrados() == 1 }, "la guardia no volvió")
	r := b.api(b.agente, http.MethodPost, "/telefono/guardia", map[string]any{"activa": false})
	b.exigir(r, http.StatusOK)
	b.hasta(func() bool { return b.sip.Registrados() == 0 }, "apagar no quitó el registro")
	if g := b.guardiaMia(b.agente); g["activa"] != false {
		t.Fatalf("apagada: %v", g)
	}
	ev := b.eventos("telefono.guardia_cambiada", "usuario_id", fmt.Sprint(b.agente.id))
	if len(ev) != 2 || ev[1]["activa"] != false || ev[1]["origen"] != "app" {
		t.Fatalf("eventos: %v", ev)
	}
}

// Cerrar la sesión de la app apaga la guardia (y su registro).
func TestTelefonoGuardiaSeApagaConLaSesion(t *testing.T) {
	b := nuevoBancoGuardia(t)
	b.encenderGuardia()
	b.sql(`UPDATE nucleo.sesiones SET revocada_en = now() WHERE usuario_id = $1`, b.agente.id)
	b.hasta(func() bool {
		var n int
		_ = b.bd.QueryRow(b.ctx, `SELECT count(*) FROM mensajeria.telefono_guardias WHERE usuario_id = $1`, b.agente.id).Scan(&n)
		return n == 0
	}, "la guardia no se apagó con la sesión")
	ev := b.eventos("telefono.guardia_cambiada", "usuario_id", fmt.Sprint(b.agente.id))
	if len(ev) != 2 || ev[1]["origen"] != "sesion_cerrada" {
		t.Fatalf("eventos: %v", ev)
	}
}

// insertarTimbre deja un timbre a mano (de otra empresa, vencido…) y devuelve su id.
func (b *bancoTelefono) insertarTimbre(usuario int64, empresa int64, clave string, vence time.Time) string {
	b.t.Helper()
	var id string
	h := sha256.Sum256([]byte(clave))
	if err := b.bd.QueryRow(b.ctx, `INSERT INTO mensajeria.telefono_timbres (id, usuario_id, empresa_id, extension_id, numero, clave, clave_hash, estado, replica,
		creado_en, vence_en) VALUES (gen_random_uuid(), $1, $2, 1, '55551234', $3, $4, 'sonando', 'otra', now(), $5) RETURNING id::text`,
		usuario, empresa, clave, h[:], vence).Scan(&id); err != nil {
		b.t.Fatal(err)
	}
	return id
}

// Contestar el timbre de otra persona o de otra empresa: 404.
func TestTelefonoGuardiaAbrirTimbreAjeno(t *testing.T) {
	b := nuevoBancoTelefono(t)
	b.sql(`INSERT INTO nucleo.empresas (id, nombre, origen) VALUES (9202, 'Otra empresa', 'argos') ON CONFLICT DO NOTHING`)
	ajeno := b.insertarTimbre(b.agente2.id, 1, "clave-ajena-0123456789abcdefghijklmnop", b.ahoraPrueba().Add(time.Hour))
	b.exigir(b.api(b.agente, http.MethodPost, "/telefono/abrir", map[string]any{"dispositivo": "app", "timbreId": ajeno}), http.StatusNotFound)
	otraEmpresa := b.insertarTimbre(b.agente.id, 9202, "clave-otra-empresa-0123456789abcdefghij", b.ahoraPrueba().Add(time.Hour))
	b.exigir(b.api(b.agente, http.MethodPost, "/telefono/abrir", map[string]any{"dispositivo": "app", "timbreId": otraEmpresa}), http.StatusNotFound)
	b.exigir(b.api(b.agente, http.MethodPost, "/telefono/abrir", map[string]any{"dispositivo": "app", "timbreId": "0193aaaa-0000-7000-8000-000000000099"}), http.StatusNotFound)
}

// El rechazo sin sesión: los inválidos no se auditan y, pasado el tope global, 429 con Retry-After; una
// clave válida entra igual (M1). Un timbre vencido con la clave correcta: 410; la revisión de las guardias
// lo pasa a «fallido» sin clave.
func TestTelefonoGuardiaRechazoPublicoTopesYVencidos(t *testing.T) {
	b := nuevoBancoGuardia(t)
	clave := "clave-vencida-0123456789abcdefghijklmnop"
	vencido := b.insertarTimbre(b.agente.id, 1, clave, b.ahoraPrueba().Add(-time.Minute))
	b.exigirProblema(b.anonima("/telefono/timbres/"+vencido+"/rechazar", map[string]any{"clave": clave}), http.StatusGone, "timbre_terminado")
	b.hasta(func() bool {
		var estado string
		var c *string
		_ = b.bd.QueryRow(b.ctx, `SELECT estado, clave FROM mensajeria.telefono_timbres WHERE id = $1`, vencido).Scan(&estado, &c)
		return estado == "fallido" && c == nil
	}, "el timbre vencido no quedó fallido sin clave")
	if ev := b.eventos("llamada.timbre_terminado", "timbre_id", vencido); len(ev) != 1 || ev[0]["estado"] != "fallido" {
		t.Fatalf("fin del vencido: %v", ev)
	}
	antes := b.contar(`SELECT count(*) FROM auditoria.acciones WHERE accion = 'telefono.rechazar_timbre'`)
	var ultimo respuesta
	// Desde muchas IPs (ninguna llega a su máximo por IP), hasta pasar el tope global.
	for i := 0; i <= mensajeria.TopeTimbresInvalidos; i++ {
		ip := fmt.Sprintf("198.51.100.%d", i+1)
		ultimo = b.anonimaDesde(ip, "/telefono/timbres/"+vencido+"/rechazar", map[string]any{"clave": strings.Repeat("z", 43)})
	}
	b.exigirProblema(ultimo, http.StatusTooManyRequests, "demasiados_intentos")
	if ultimo.h.Get("Retry-After") == "" {
		t.Fatal("sin Retry-After")
	}
	if n := b.contar(`SELECT count(*) FROM auditoria.acciones WHERE accion = 'telefono.rechazar_timbre'`); n != antes {
		t.Fatalf("los rechazos inválidos se auditaron: %d", n-antes)
	}
	if b.m.RechazosTimbreSinAuditar() < int64(mensajeria.TopeTimbresInvalidos) {
		t.Fatalf("sin contar: %d", b.m.RechazosTimbreSinAuditar())
	}
	// Con el tope global excedido, una clave válida entra igual: el timbre que suena se rechaza (200) y el
	// vencido con su clave da 410, no 429.
	claveViva := "clave-viva-0123456789abcdefghijklmnopqr"
	vivo := b.insertarTimbre(b.agente.id, 1, claveViva, b.ahoraPrueba().Add(time.Hour))
	r := b.anonimaDesde("203.0.113.9", "/telefono/timbres/"+vivo+"/rechazar", map[string]any{"clave": claveViva})
	b.exigir(r, http.StatusOK)
	if r.cuerpo["estado"] != "rechazado" {
		t.Fatalf("rechazo con el tope excedido: %v", r.cuerpo)
	}
	b.exigirProblema(b.anonimaDesde("203.0.113.9", "/telefono/timbres/"+vencido+"/rechazar", map[string]any{"clave": clave}),
		http.StatusGone, "timbre_terminado")
}

// M1: el freno de las claves inválidas es por IP y solo cambia su respuesta: la IP que abusa recibe 429
// por sus claves inválidas, pero su clave válida rechaza igual; otra IP no lo paga. La red del compose
// (el gateway, con el proxy del host fuera de IRIS_PROXIES_CONFIABLES) no se cuenta.
func TestTelefonoGuardiaRechazoPublicoLimitePorIP(t *testing.T) {
	b := nuevoBancoTelefono(t, func(c *mensajeria.Config) { c.IPsSinLimite = prefijos("172.28.10.0/24") })
	clave := "clave-por-ip-0123456789abcdefghijklmnop"
	timbre := b.insertarTimbre(b.agente.id, 1, clave, b.ahoraPrueba().Add(time.Hour))
	invalida := map[string]any{"clave": strings.Repeat("q", 43)}
	ruta := "/telefono/timbres/" + timbre + "/rechazar"
	const abusa, otra, gateway = "203.0.113.66", "198.51.100.66", "172.28.10.1"
	for range mensajeria.MaxTimbresInvalidosPorIP {
		b.exigirProblema(b.anonimaDesde(abusa, ruta, invalida), http.StatusNotFound, "timbre_no_encontrado")
	}
	r := b.anonimaDesde(abusa, ruta, invalida)
	b.exigirProblema(r, http.StatusTooManyRequests, "demasiados_intentos")
	if r.h.Get("Retry-After") == "" {
		t.Fatal("429 por IP sin Retry-After")
	}
	// Otra IP no paga lo de la primera.
	b.exigirProblema(b.anonimaDesde(otra, ruta, invalida), http.StatusNotFound, "timbre_no_encontrado")
	// El gateway del compose: por muchas que mande, sus inválidas siguen en 404.
	for range mensajeria.MaxTimbresInvalidosPorIP + 2 {
		b.exigirProblema(b.anonimaDesde(gateway, ruta, invalida), http.StatusNotFound, "timbre_no_encontrado")
	}
	// Con la IP excedida, la clave válida rechaza (200).
	r = b.anonimaDesde(abusa, ruta, map[string]any{"clave": clave})
	b.exigir(r, http.StatusOK)
	if r.cuerpo["estado"] != "rechazado" {
		t.Fatalf("rechazo con la IP excedida: %v", r.cuerpo)
	}
}

// Encender y apagar la guardia tiene un tope por hora; renovar no cuenta.
func TestTelefonoGuardiaTopeDeCambios(t *testing.T) {
	b := nuevoBancoTelefono(t)
	for i := 0; i < mensajeria.MaxCambiosGuardiaHora; i++ {
		b.exigir(b.api(b.agente, http.MethodPost, "/telefono/guardia", map[string]any{"activa": i%2 == 0}), http.StatusOK)
		// Renovar (encendida) o apagar de nuevo (apagada) no es un cambio.
		b.exigir(b.api(b.agente, http.MethodPost, "/telefono/guardia", map[string]any{"activa": i%2 == 0}), http.StatusOK)
	}
	b.exigirProblema(b.api(b.agente, http.MethodPost, "/telefono/guardia", map[string]any{"activa": true}), http.StatusTooManyRequests, "demasiados_intentos")
}

func TestTelefonoGuardiaEsperaExponencialConVariacion(t *testing.T) {
	distintas := map[time.Duration]bool{}
	for i := 0; i < 20; i++ {
		d := mensajeria.EsperaGuardia(time.Minute, 1)
		if d < 45*time.Second || d > 75*time.Second {
			t.Fatalf("primer fallo: %v", d)
		}
		distintas[d] = true
	}
	if len(distintas) < 2 {
		t.Fatal("sin variación al azar")
	}
	if d := mensajeria.EsperaGuardia(time.Minute, 3); d < 3*time.Minute || d > 5*time.Minute {
		t.Fatalf("tercer fallo (4×): %v", d)
	}
	if d := mensajeria.EsperaGuardia(time.Minute, 50); d > mensajeria.MaxEsperaGuardia*5/4 || d < mensajeria.MaxEsperaGuardia*3/4 {
		t.Fatalf("tope: %v", d)
	}
}
