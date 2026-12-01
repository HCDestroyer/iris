package mensajeria_test

import (
	"context"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/pion/turn/v4"

	mensajeriabd "github.com/HCDestroyer/iris/apps/api/internal/mensajeria/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria/relevo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// El relevo de audio configurado desde el panel (contratos/voz.md §3.12, E4c, «El relevo de audio»),
// contra Postgres real: lo que se importa del .env de una instalación anterior, quién lo cambia, la
// rotación del secreto (que nunca sale), el interruptor del servidor y, de punta a punta, el relevo de
// verdad (pion) que recibe la configuración por su socket y solo deja pasar audio a la Issabel.

// reiniciarRelevo deja el relevo como en una instalación recién actualizada y lo prepara (importa el
// .env de prueba: secretoTURN y relayPrueba).
func reiniciarRelevo(b *bandeja) {
	b.t.Helper()
	if _, err := b.bd.Exec(b.ctx, `UPDATE mensajeria.telefono_relevo SET relay_ip = NULL, urls = NULL, secreto_cifrado = NULL, clave_id = 0,
		secreto_anterior_cifrado = NULL, clave_anterior_id = NULL, anterior_hasta = NULL, secreto_rotado_en = NULL, origen = 'sistema', importado_en = NULL`); err != nil {
		b.t.Fatal(err)
	}
	if err := b.m.PrepararRelevo(b.ctx); err != nil {
		b.t.Fatal(err)
	}
}

func (b *bancoTelefono) relevo(p persona) map[string]any {
	b.t.Helper()
	r := b.api(p, http.MethodGet, "/centralita/relevo", nil)
	b.exigir(r, http.StatusOK)
	return r.cuerpo
}

// sinSecretos: ni el secreto del relevo ni la contraseña SIP en la auditoría ni en el outbox.
func (b *bancoTelefono) sinSecretos(secretos ...string) {
	b.t.Helper()
	for _, s := range secretos {
		for _, q := range []string{`SELECT count(*) FROM auditoria.acciones WHERE entrada::text LIKE '%' || $1 || '%' OR resultado::text LIKE '%' || $1 || '%'`,
			`SELECT count(*) FROM auditoria.cambios WHERE antes::text LIKE '%' || $1 || '%' OR despues::text LIKE '%' || $1 || '%'`,
			`SELECT count(*) FROM integracion.outbox WHERE payload::text LIKE '%' || $1 || '%'`} {
			if n := b.contar(q, s); n != 0 {
				b.t.Fatalf("un secreto apareció (%d) en %s", n, q)
			}
		}
	}
}

func TestRelevoImportadoDelEntornoYSinSecretos(t *testing.T) {
	b := nuevoBancoTelefono(t)
	r := b.relevo(b.admin)
	// La clave vino del .env: el panel pide cambiarla (también está en ese archivo).
	if r["secretoDelEntorno"] != true {
		t.Fatalf("secretoDelEntorno: %v", r)
	}
	if r["relayIp"] != relayPrueba || r["origen"] != "entorno" || r["importadoEn"] == nil || r["secretoGuardado"] != true || r["urlsPropias"] != true ||
		r["listo"] != true || r["apagadoEnServidor"] != false || r["puedeEditar"] != true {
		t.Fatalf("relevo importado: %v", r)
	}
	if fmt.Sprint(r["urls"]) != "[turn:iris.prueba:3478?transport=udp turns:iris.prueba:5349?transport=tcp]" ||
		fmt.Sprint(r["urlsDeFabrica"]) != "[turn:iris.prueba:3478?transport=udp turn:iris.prueba:3478?transport=tcp]" {
		t.Fatalf("urls: %v", r)
	}
	// Sin el servicio turn (no hay socket), el panel lo dice.
	if s := r["servidor"].(map[string]any); s["estado"] != "no_responde" {
		t.Fatalf("servidor: %v", s)
	}
	puertos := r["puertos"].(map[string]any)
	if puertos["puerto"] != float64(3478) || puertos["puertoMin"] != float64(49160) || puertos["puertoMax"] != float64(49660) {
		t.Fatalf("puertos: %v", puertos)
	}
	// El secreto: cifrado en la base, nunca en la respuesta, la auditoría ni el outbox.
	var cif []byte
	if err := b.bd.QueryRow(b.ctx, `SELECT secreto_cifrado FROM mensajeria.telefono_relevo`).Scan(&cif); err != nil || strings.Contains(string(cif), secretoTURN) {
		t.Fatal("el secreto no está cifrado")
	}
	if strings.Contains(fmt.Sprint(r), secretoTURN) {
		t.Fatal("la respuesta trae el secreto")
	}
	if n := b.contar(`SELECT count(*) FROM integracion.outbox WHERE evento = 'telefono.relevo_cambiado' AND payload->>'origen' = 'entorno'`); n == 0 {
		t.Fatal("sin el evento de la importación")
	}
	b.sinSecretos(secretoTURN, secretoSIP)
	// Importar es una sola vez: otro arranque no pisa lo del panel.
	if err := b.m.PrepararRelevo(b.ctx); err != nil {
		t.Fatal(err)
	}
	if n := b.contar(`SELECT count(*) FROM integracion.outbox WHERE evento = 'telefono.relevo_cambiado' AND payload->>'origen' = 'entorno'`); n != 1 {
		t.Fatalf("importó %d veces", n)
	}
}

func TestRelevoSoloLoCambiaQuienOperaTodaLaInstalacion(t *testing.T) {
	b := nuevoBancoTelefono(t)
	r := b.relevo(b.admin)
	version := r["version"]
	// Un rol propio con centralita.configurar pero sin empresas.todas: lo ve, no lo cambia.
	rol := "centralita_empresa_" + pruebas.Unico()
	var rolID int64
	if err := b.bd.QueryRow(b.ctx, `INSERT INTO nucleo.roles (codigo, nombre) VALUES ($1, 'Centralita') RETURNING id`, rol).Scan(&rolID); err != nil {
		t.Fatal(err)
	}
	b.sql(`INSERT INTO nucleo.roles_permisos (rol_id, permiso) VALUES ($1, 'centralita.configurar')`, rolID)
	local := b.persona([]int64{1}, identidad.AsignacionRol{Rol: rol})
	local.empresa = 1
	if v := b.relevo(local); v["puedeEditar"] != false {
		t.Fatalf("puedeEditar: %v", v)
	}
	b.exigir(b.api(local, http.MethodPost, "/centralita/relevo", map[string]any{"version": version, "relayIp": "10.20.0.10"}), http.StatusForbidden)
	b.exigir(b.api(local, http.MethodPost, "/centralita/relevo/rotar", map[string]any{"version": version}), http.StatusForbidden)
	// Sin centralita.configurar ni lo ve.
	b.exigir(b.api(b.agente, http.MethodGet, "/centralita/relevo", nil), http.StatusForbidden)

	// Validaciones de la IP de relevo y de las URLs.
	for _, malo := range []map[string]any{
		{"relayIp": "no-es-ip"}, {"relayIp": "0.0.0.0"}, {"relayIp": "224.0.0.1"}, {"relayIp": "169.254.1.1"},
		{"relayIp": "10.20.0.9", "urls": []string{"http://iris.prueba"}},
		{"relayIp": issabelAudio}, // es la IP de audio de una Issabel
	} {
		malo["version"] = version
		r := b.api(b.admin, http.MethodPost, "/centralita/relevo", malo)
		if r.status != http.StatusUnprocessableEntity {
			t.Fatalf("%v: %d %v", malo, r.status, r.cuerpo)
		}
	}
	// URLs vacías: las de fábrica. Versión vieja: 409.
	g := b.api(b.admin, http.MethodPost, "/centralita/relevo", map[string]any{"version": version, "relayIp": "10.20.0.10", "urls": []string{}})
	b.exigir(g, http.StatusOK)
	if g.cuerpo["relayIp"] != "10.20.0.10" || g.cuerpo["urlsPropias"] != false || g.cuerpo["origen"] != "panel" ||
		fmt.Sprint(g.cuerpo["urls"]) != "[turn:iris.prueba:3478?transport=udp turn:iris.prueba:3478?transport=tcp]" {
		t.Fatalf("guardar: %v", g.cuerpo)
	}
	b.exigir(b.api(b.admin, http.MethodPost, "/centralita/relevo", map[string]any{"version": version, "relayIp": "10.20.0.11"}), http.StatusConflict)
	if n := b.contar(`SELECT count(*) FROM auditoria.cambios WHERE entidad = 'telefono_relevo' AND campo = 'relay_ip'`); n == 0 {
		t.Fatal("el cambio de la IP de relevo no quedó en auditoria.cambios")
	}
}

func TestRelevoRotarSecreto(t *testing.T) {
	b := nuevoBancoTelefono(t)
	r := b.relevo(b.admin)
	abrir := func() map[string]any {
		r := b.api(b.agente, http.MethodPost, "/telefono/abrir", map[string]any{"dispositivo": "panel"})
		b.exigir(r, http.StatusCreated)
		return r.cuerpo["ice"].([]any)[0].(map[string]any)
	}
	antes := abrir()
	r2 := b.api(b.admin, http.MethodPost, "/centralita/relevo/rotar", map[string]any{"version": r["version"]})
	b.exigir(r2, http.StatusOK)
	if r2.cuerpo["secretoRotadoEn"] == nil || r2.cuerpo["anteriorHasta"] == nil || r2.cuerpo["secretoDelEntorno"] != false ||
		strings.Contains(fmt.Sprint(r2.cuerpo), secretoTURN) {
		t.Fatalf("rotar: %v", r2.cuerpo)
	}
	despues := abrir()
	if !strings.HasSuffix(antes["username"].(string), "-k0") || !strings.HasSuffix(despues["username"].(string), "-k1") ||
		antes["credential"] == despues["credential"] {
		t.Fatalf("credenciales: %v → %v", antes, despues)
	}
	// El relevo recibe las dos claves: la nueva y la anterior con su fecha.
	c, err := b.m.ConfigRelevo(b.ctx, mensajeriaQ(b))
	if err != nil || len(c.Secretos) != 2 || c.Secretos[0].ID != 1 || c.Secretos[0].Hasta != nil || c.Secretos[1].ID != 0 || c.Secretos[1].Valor != secretoTURN ||
		c.Secretos[1].Hasta == nil {
		t.Fatalf("secretos del relevo: %d %v", len(c.Secretos), err)
	}
	if c.RelayIP != relayPrueba || len(c.Empresas) != 1 || c.Empresas[0].ID != 1 || c.Empresas[0].Issabel != issabelAudio ||
		fmt.Sprint(c.Empresas[0].Usuarios) != fmt.Sprint([]int64{b.agente.id}) {
		t.Fatalf("config: %+v", c.Empresas)
	}
	// Pasada la gracia, la anterior ya no viaja al relevo.
	b.avanzarReloj(21 * time.Minute)
	if c, _ := b.m.ConfigRelevo(b.ctx, mensajeriaQ(b)); len(c.Secretos) != 1 {
		t.Fatalf("la clave anterior sigue después de su gracia: %d", len(c.Secretos))
	}
	if n := b.contar(`SELECT count(*) FROM integracion.outbox WHERE evento = 'telefono.relevo_cambiado' AND (payload->>'secreto_rotado')::boolean`); n != 1 {
		t.Fatalf("evento de la rotación: %d", n)
	}
	b.sinSecretos(secretoTURN)
}

func TestTelefonoIPDeAudioYApagadoEnServidor(t *testing.T) {
	b := nuevoBancoTelefono(t)
	cuerpo := func(extra map[string]any) map[string]any {
		c := map[string]any{"version": b.version, "wssPuerto": b.sip.Puerto(), "wssRuta": "/ws", "huellaWss": b.sip.Huella(), "sipDominio": dominioSIP,
			"prefijoSalida": "9", "llamadasPorUsuarioDia": 60, "llamadasSimultaneas": 10, "confirmoRestricciones": true}
		for k, v := range extra {
			c[k] = v
		}
		return c
	}
	for _, malo := range []map[string]any{
		{"audioIp": "169.254.169.254"}, {"audioIp": "224.0.0.1"}, {"audioIp": "0.0.0.0"}, {"audioIp": relayPrueba},
		{"audioIp": "nada"}, {"audioPuertoMin": 30000, "audioPuertoMax": 20000},
		// Ni RADIUS (1812/1813), CoA (3799) ni SIP (5060/5061); ni rangos enormes; ni difusión dirigida.
		{"audioPuertoMin": 1812, "audioPuertoMax": 5061}, {"audioPuertoMin": 10000, "audioPuertoMax": 40000}, {"audioIp": "10.20.0.255"},
	} {
		r := b.api(b.admin, http.MethodPost, b.ruta("/telefono"), cuerpo(malo))
		if r.status != http.StatusUnprocessableEntity {
			t.Fatalf("%v: %d %v", malo, r.status, r.cuerpo)
		}
	}
	r := b.api(b.admin, http.MethodPost, b.ruta("/telefono"), cuerpo(map[string]any{"audioPuertoMin": 12000, "audioPuertoMax": 13000, "relevoMaxAsignaciones": 8}))
	b.exigir(r, http.StatusOK)
	tel := r.cuerpo["telefono"].(map[string]any)
	if tel["audioIp"] != issabelAudio || tel["audioPuertoMin"] != float64(12000) || tel["audioPuertoMax"] != float64(13000) ||
		tel["relevoMaxAsignaciones"] != float64(8) || tel["activo"] != true {
		t.Fatalf("audio: %v", tel)
	}
	b.version = r.cuerpo["version"].(float64)
	// Quitar la IP de audio apaga el teléfono; encender sin ella: 422.
	r = b.api(b.admin, http.MethodPost, b.ruta("/telefono"), cuerpo(map[string]any{"audioIp": ""}))
	b.exigir(r, http.StatusOK)
	if tel := r.cuerpo["telefono"].(map[string]any); tel["activo"] != false || tel["audioIp"] != nil {
		t.Fatalf("sin IP de audio: %v", tel)
	}
	b.version = r.cuerpo["version"].(float64)
	b.exigirProblema(b.api(b.admin, http.MethodPost, b.ruta("/telefono/activar"), map[string]any{"version": b.version}), http.StatusUnprocessableEntity, "sin_ip_audio")
	r = b.api(b.admin, http.MethodPost, b.ruta("/telefono"), cuerpo(map[string]any{"audioIp": issabelAudio}))
	b.exigir(r, http.StatusOK)
	b.version = r.cuerpo["version"].(float64)

	// El interruptor del servidor (IRIS_TELEFONO_APAGADO=true): no se enciende y nadie abre el teléfono.
	b.m.FijarTelefonoApagado(true)
	defer b.m.FijarTelefonoApagado(false)
	b.exigirProblema(b.api(b.admin, http.MethodPost, b.ruta("/telefono/activar"), map[string]any{"version": b.version}), http.StatusUnprocessableEntity,
		"apagado_en_servidor")
	if v := b.relevo(b.admin); v["apagadoEnServidor"] != true || v["listo"] != false {
		t.Fatalf("apagado: %v", v)
	}
	c, err := b.m.ConfigRelevo(b.ctx, mensajeriaQ(b))
	if err != nil || !c.Apagado {
		t.Fatalf("config apagada: %+v %v", c.Apagado, err)
	}
}

// TestRelevoDePuntaAPunta: el relevo de verdad (pion) recibe la configuración del panel por su socket,
// la persona abre el teléfono y su credencial abre una asignación que solo llega a la Issabel (127.0.0.2)
// y a su rango de audio; otro destino de la red (127.0.0.3) o el SIP de la Issabel quedan rechazados.
// Apagar el teléfono en el panel deja al relevo sin escuchar, sin reiniciar nada.
func TestRelevoDePuntaAPunta(t *testing.T) {
	b := nuevoBancoTelefono(t)
	socket := b.m.SocketRelevo()
	srv := relevo.Nuevo(relevo.Opciones{Escucha: "127.0.0.1", Puerto: 0, PuertoMin: 42000, PuertoMax: 42200, Realm: "iris", PermitirLoopback: true,
		Log: slog.New(slog.DiscardHandler), Ahora: b.ahoraPrueba, EsLocal: func(ip netip.Addr) bool { return ip.String() == "127.0.0.1" }})
	ctx, cancelar := context.WithCancel(context.Background())
	defer cancelar()
	defer srv.Cerrar()
	go func() { _ = srv.Escuchar(ctx, socket) }()
	go b.m.CorrerRelevo(ctx, pruebas.Pool(t), slog.New(slog.DiscardHandler))

	// La IP de relevo de esta prueba y la Issabel en 127.0.0.2 (rango 43000–43100).
	rel := b.relevo(b.admin)
	b.exigir(b.api(b.admin, http.MethodPost, "/centralita/relevo", map[string]any{"version": rel["version"], "relayIp": "127.0.0.1"}), http.StatusOK)
	r := b.api(b.admin, http.MethodPost, b.ruta("/telefono"), map[string]any{"version": b.version, "wssPuerto": b.sip.Puerto(), "wssRuta": "/ws",
		"huellaWss": b.sip.Huella(), "sipDominio": dominioSIP, "prefijoSalida": "9", "llamadasPorUsuarioDia": 60, "llamadasSimultaneas": 10,
		"confirmoRestricciones": true, "audioIp": "127.0.0.2", "audioPuertoMin": 43000, "audioPuertoMax": 43100})
	b.exigir(r, http.StatusOK)
	b.version = r.cuerpo["version"].(float64)
	e := esperarRelevo(t, srv, func(e relevo.Estado) bool { return e.Estado == relevo.EstadoEscuchando && e.Empresas == 1 })
	if v := b.relevo(b.admin); v["servidor"].(map[string]any)["estado"] != "escuchando" {
		t.Fatalf("el panel no ve el relevo escuchando: %v", v["servidor"])
	}

	ab := b.api(b.agente, http.MethodPost, "/telefono/abrir", map[string]any{"dispositivo": "panel"})
	b.exigir(ab, http.StatusCreated)
	ice := ab.cuerpo["ice"].([]any)[0].(map[string]any)
	conn, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close() }()
	dir := net.JoinHostPort("127.0.0.1", strconv.Itoa(e.Puerto))
	cli, err := turn.NewClient(&turn.ClientConfig{STUNServerAddr: dir, TURNServerAddr: dir, Conn: conn, Username: ice["username"].(string),
		Password: ice["credential"].(string), Realm: "iris", RTO: 200 * time.Millisecond})
	if err != nil {
		t.Fatal(err)
	}
	defer cli.Close()
	if err := cli.Listen(); err != nil {
		t.Fatal(err)
	}
	relay, err := cli.Allocate()
	if err != nil {
		t.Fatalf("la credencial de /telefono/abrir no abrió una asignación: %v", err)
	}
	defer func() { _ = relay.Close() }()

	llega := func(ip string, puerto int, texto string) bool {
		dst, err := net.ListenPacket("udp4", net.JoinHostPort(ip, strconv.Itoa(puerto)))
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = dst.Close() }()
		_, _ = relay.WriteTo([]byte(texto), &net.UDPAddr{IP: net.ParseIP(ip), Port: puerto})
		_ = dst.SetReadDeadline(time.Now().Add(700 * time.Millisecond))
		buf := make([]byte, 100)
		n, _, err := dst.ReadFrom(buf)
		return err == nil && string(buf[:n]) == texto
	}
	if !llega("127.0.0.2", 43050, "audio") {
		t.Fatal("el audio no llegó a la Issabel")
	}
	if llega("127.0.0.3", 43050, "red-interna") {
		t.Fatal("el relevo dejó pasar audio a una IP que no es la Issabel")
	}
	if llega("127.0.0.2", 43101, "sip") {
		t.Fatal("el relevo dejó pasar audio fuera del rango de la Issabel")
	}

	// Apagar en el panel: el relevo deja de escuchar en el momento (sin reiniciar).
	r = b.api(b.admin, http.MethodPost, b.ruta("/telefono/desactivar"), map[string]any{"version": b.version})
	b.exigir(r, http.StatusOK)
	esperarRelevo(t, srv, func(e relevo.Estado) bool { return e.Estado == relevo.EstadoSinConfigurar })
}

func mensajeriaQ(b *bancoTelefono) *mensajeriabd.Queries { return mensajeriabd.New(b.bd) }

// ahoraPrueba: el reloj fijo del módulo (el relevo valida el vencimiento de la credencial con él).
func (b *bancoTelefono) ahoraPrueba() time.Time {
	b.relojMu.Lock()
	defer b.relojMu.Unlock()
	return *b.reloj
}

func esperarRelevo(t *testing.T, s *relevo.Servidor, cumple func(relevo.Estado) bool) relevo.Estado {
	t.Helper()
	var e relevo.Estado
	for i := 0; i < 100; i++ {
		if e = s.Estado(); cumple(e) {
			return e
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatalf("el relevo no llegó al estado esperado: %+v", e)
	return e
}

// La IP de audio: quien solo administra su empresa solo pone la de su propia centralita; otra IP (o una
// centralita con nombre) la pone quien opera en todas las empresas; y es única entre empresas.
func TestAudioIPSoloLaDeSuCentralita(t *testing.T) {
	b := nuevoBancoTelefono(t)
	rol := "centralita_local_" + pruebas.Unico()
	var rolID int64
	if err := b.bd.QueryRow(b.ctx, `INSERT INTO nucleo.roles (codigo, nombre) VALUES ($1, 'Centralita local') RETURNING id`, rol).Scan(&rolID); err != nil {
		t.Fatal(err)
	}
	b.sql(`INSERT INTO nucleo.roles_permisos (rol_id, permiso) VALUES ($1, 'centralita.configurar')`, rolID)
	local := b.persona([]int64{1}, identidad.AsignacionRol{Rol: rol})
	local.empresa = 1
	cuerpo := func(extra map[string]any) map[string]any {
		c := map[string]any{"version": b.version, "wssPuerto": b.sip.Puerto(), "wssRuta": "/ws", "huellaWss": b.sip.Huella(), "sipDominio": dominioSIP,
			"prefijoSalida": "9", "llamadasPorUsuarioDia": 60, "llamadasSimultaneas": 10, "confirmoRestricciones": true}
		for k, v := range extra {
			c[k] = v
		}
		return c
	}
	// Otra IP (p. ej. RADIUS de la VPN o la Issabel de otra empresa): 403.
	b.exigir(b.api(local, http.MethodPost, b.ruta("/telefono"), cuerpo(map[string]any{"audioIp": "10.20.0.7"})), http.StatusForbidden)
	// Dejarla como está sí (no cambia la IP).
	r := b.api(local, http.MethodPost, b.ruta("/telefono"), cuerpo(map[string]any{"audioIp": issabelAudio, "relevoMaxAsignaciones": 9}))
	b.exigir(r, http.StatusOK)
	b.version = r.cuerpo["version"].(float64)
	// La de su propia centralita (la del AMI, 127.0.0.1 en la prueba): sí.
	r = b.api(local, http.MethodPost, b.ruta("/telefono"), cuerpo(map[string]any{"audioIp": "127.0.0.1"}))
	b.exigir(r, http.StatusOK)
	b.version = r.cuerpo["version"].(float64)
	// Con la centralita por nombre no se resuelve DNS: la pone quien opera en todas las empresas.
	b.sql(`UPDATE mensajeria.centralitas SET host = 'pbx.oficina' WHERE id = $1`, b.id)
	b.exigir(b.api(local, http.MethodPost, b.ruta("/telefono"), cuerpo(map[string]any{"audioIp": "10.20.0.7"})), http.StatusForbidden)
	r = b.api(b.admin, http.MethodPost, b.ruta("/telefono"), cuerpo(map[string]any{"audioIp": "10.20.0.7"}))
	b.exigir(r, http.StatusOK)
	b.version = r.cuerpo["version"].(float64)
	// La Issabel de otra empresa (otra centralita usa esa IP con otro host): 422.
	b.sql(`INSERT INTO mensajeria.centralitas (empresa_id, nombre, host, usuario, audio_ip) VALUES (2, 'Otra', '10.30.0.5', 'iris_lectura', '10.30.0.5')`)
	b.exigirProblema(b.api(b.admin, http.MethodPost, b.ruta("/telefono"), cuerpo(map[string]any{"audioIp": "10.30.0.5"})), http.StatusUnprocessableEntity,
		"audio_ip_en_uso")
	// Dos empresas con la misma Issabel (el mismo host): las dos con audio.
	b.sql(`UPDATE mensajeria.centralitas SET host = '10.30.0.5' WHERE id = $1`, b.id)
	r = b.api(b.admin, http.MethodPost, b.ruta("/telefono"), cuerpo(map[string]any{"audioIp": "10.30.0.5"}))
	b.exigir(r, http.StatusOK)
	b.version = r.cuerpo["version"].(float64)
	if n := b.contar(`SELECT count(*) FROM mensajeria.centralitas WHERE audio_ip = '10.30.0.5'`); n != 2 {
		t.Fatalf("la Issabel compartida: %d centralitas", n)
	}
	// Si la centralita cambia de host y su IP de audio queda siendo la Issabel de otra empresa, el
	// teléfono no entrega credenciales del relevo y lo dice.
	b.sql(`UPDATE mensajeria.centralitas SET host = '10.40.0.5' WHERE id = $1`, b.id)
	b.exigirProblema(b.api(b.agente, http.MethodPost, "/telefono/abrir", map[string]any{"dispositivo": "panel"}), http.StatusUnprocessableEntity,
		"audio_no_configurado")
	mio := b.api(b.agente, http.MethodGet, "/telefono", nil)
	b.exigir(mio, http.StatusOK)
	if mio.cuerpo["motivo"] != "audio_no_configurado" || mio.cuerpo["disponible"] != false {
		t.Fatalf("mi teléfono: %v", mio.cuerpo)
	}
}

// A y B comparten la Issabel H. B (aquí, la centralita de la prueba) se muda a otro host: su IP de audio
// la sigue (o queda vacía si el host nuevo es un nombre) y A sigue con teléfono.
func TestCambiarHostNoDejaSinTelefonoALaOtra(t *testing.T) {
	b := nuevoBancoTelefono(t)
	h := "127.0.0.1" // el host de la centralita de la prueba (el AMI falso)
	b.sql(`UPDATE mensajeria.centralitas SET audio_ip = $2 WHERE id = $1`, b.id, h)
	var otra int64
	if err := b.bd.QueryRow(b.ctx, `INSERT INTO mensajeria.centralitas (empresa_id, nombre, host, usuario, audio_ip, activa, telefono_activo, wss_huella,
		telefono_probado_en, restricciones_confirmadas_en, secreto_cifrado, huella_tls) VALUES (2, 'A', $1, 'iris_lectura', $1, true, true, $2, now(), now(), '\x00', $2)
		RETURNING id`, h, b.sip.Huella()).Scan(&otra); err != nil {
		t.Fatal(err)
	}
	empresas := func() map[int64]string {
		c, err := b.m.ConfigRelevo(b.ctx, mensajeriaQ(b))
		if err != nil {
			t.Fatal(err)
		}
		out := map[int64]string{}
		for _, e := range c.Empresas {
			out[e.ID] = e.Issabel
		}
		return out
	}
	if e := empresas(); e[1] != h || e[2] != h {
		t.Fatalf("antes: %v", e)
	}
	version := func() float64 {
		var v int32
		if err := b.bd.QueryRow(b.ctx, `SELECT version FROM mensajeria.centralitas WHERE id = $1`, b.id).Scan(&v); err != nil {
			t.Fatal(err)
		}
		return float64(v)
	}
	mudar := func(host string) {
		b.t.Helper()
		r := b.api(b.admin, http.MethodPost, b.ruta("/actualizar"), map[string]any{"version": version(), "nombre": "Oficina central", "host": host,
			"puerto": b.ami.Puerto(), "usuario": "iris_lectura", "secreto": secretoAMI, "huellaTls": b.ami.Huella()})
		b.exigir(r, http.StatusOK)
	}
	audio := func() *string {
		var a *string
		if err := b.bd.QueryRow(b.ctx, `SELECT audio_ip FROM mensajeria.centralitas WHERE id = $1`, b.id).Scan(&a); err != nil {
			t.Fatal(err)
		}
		return a
	}
	// B se muda a H2 (una IP): su audio pasa a H2 y A sigue con teléfono.
	mudar("10.60.0.5")
	if a := audio(); a == nil || *a != "10.60.0.5" {
		t.Fatalf("audio de B tras mudarse: %v", a)
	}
	if e := empresas(); e[2] != h {
		t.Fatalf("A se quedó sin relevo: %v", e)
	}
	if n := b.contar(`SELECT count(*) FROM auditoria.cambios WHERE entidad = 'centralita' AND campo = 'audio_ip'`); n == 0 {
		t.Fatal("el cambio de la IP de audio no quedó auditado")
	}
	// Y a un nombre: queda vacía.
	mudar("pbx.otra")
	if a := audio(); a != nil {
		t.Fatalf("con un host por nombre, la IP de audio debe quedar vacía: %v", *a)
	}
	// Una IP de audio puesta a mano (otra que su host) se borra al mudarse.
	b.sql(`UPDATE mensajeria.centralitas SET audio_ip = '10.70.0.5' WHERE id = $1`, b.id)
	mudar("10.80.0.5")
	if a := audio(); a != nil {
		t.Fatalf("una IP de audio puesta a mano debe borrarse al cambiar de host: %v", *a)
	}
	// Una centralita con la IP de audio de otra Issabel (otro host) no entra en el relevo; la dueña sí.
	b.sql(`UPDATE mensajeria.centralitas SET audio_ip = $2, telefono_activo = true, activa = true, wss_huella = $3, telefono_probado_en = now(),
		restricciones_confirmadas_en = now() WHERE id = $1`, b.id, h, b.sip.Huella())
	if e := empresas(); e[2] != h || e[1] != "" {
		t.Fatalf("en conflicto: %v", e)
	}
}
