package servidor_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/pquerna/otp/totp"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/servidor"
)

// Auditoría de seguridad de identidad: A1 (MFA por fuerza bruta), M1 (bloqueo de cuentas
// ajenas), B3 (Content-Type malformado) y B4 (MFA obligatorio y cambio de contraseña).

// activarMFA activa el TOTP del usuario (conMFA) y devuelve su secreto.
func activarMFA(t *testing.T, e *entorno, correo string) string {
	t.Helper()
	_, secreto, _ := conMFA(t, e, correo)
	return secreto
}

// codigoMalo es un código de 6 dígitos que no vale en este momento (ni el paso actual ni sus vecinos).
func codigoMalo(secreto string) string {
	validos := map[string]bool{}
	for _, d := range []time.Duration{-30 * time.Second, 0, 30 * time.Second, 60 * time.Second} {
		c, _ := totp.GenerateCode(secreto, time.Now().Add(d))
		validos[c] = true
	}
	for i := 0; ; i++ {
		c := fmt.Sprintf("%06d", i)
		if !validos[c] {
			return c
		}
	}
}

// pendiente inicia sesión con contraseña y devuelve el cliente con la sesión pendiente de MFA.
func pendiente(t *testing.T, e *entorno, correo string) *cliente {
	t.Helper()
	p := e.cliente()
	if r := p.entrar(correo); r.status != 200 || r.cuerpo["mfaRequerido"] != true {
		t.Fatalf("login con MFA: %d %s", r.status, r.crudo)
	}
	p.csrf = p.cookie(identidad.CookieCSRF).Value
	return p
}

func intentosMFA(t *testing.T, usuarioID int64) (fallos, bloqueos int32, bloqueado bool) {
	t.Helper()
	err := pruebas.Pool(t).QueryRow(context.Background(), `SELECT fallos, bloqueos, coalesce(bloqueado_hasta > now(), false)
		FROM nucleo.intentos_login WHERE correo = $1`, fmt.Sprintf("mfa:%d", usuarioID)).Scan(&fallos, &bloqueos, &bloqueado)
	if err != nil {
		t.Fatalf("intentos MFA de %d: %v", usuarioID, err)
	}
	return fallos, bloqueos, bloqueado
}

// A1: 60 códigos en paralelo sobre una sesión pendiente: no se evalúan más de 5 (el intento se
// suma antes de validar, con la fila tomada). Los demás responden mfa_bloqueado sin evaluarse.
func TestMFAEnParaleloNoEvaluaMasDeCinco(t *testing.T) {
	e := nuevoEntorno(t)
	id, correo := e.usuario("lectura")
	secreto := activarMFA(t, e, correo)
	p := pendiente(t, e, correo)
	malo := codigoMalo(secreto)

	cuerpo, _ := json.Marshal(map[string]any{"codigo": malo})
	var (
		mu       sync.Mutex
		codigos  = map[string]int{}
		inicio   = make(chan struct{})
		espera   sync.WaitGroup
		errores  []error
		cantidad = 60
	)
	for range cantidad {
		espera.Add(1)
		go func() {
			defer espera.Done()
			<-inicio
			req, _ := http.NewRequest(http.MethodPost, p.base+"/api/v1/sesion/mfa", bytes.NewReader(cuerpo))
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set(identidad.CabeceraCSRF, p.csrf)
			res, err := p.http.Do(req)
			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				errores = append(errores, err)
				return
			}
			defer func() { _ = res.Body.Close() }()
			crudo, _ := io.ReadAll(res.Body)
			var prob map[string]any
			_ = json.Unmarshal(crudo, &prob)
			tipo, _ := prob["type"].(string)
			codigos[fmt.Sprintf("%d %s", res.StatusCode, strings.TrimPrefix(tipo, "urn:iris:problema:"))]++
		}()
	}
	close(inicio)
	espera.Wait()
	if len(errores) > 0 {
		t.Fatal(errores[0])
	}
	// 4 inválidos evaluados, 1 inválido evaluado que cierra la sesión y 55 sin evaluar: mfa_bloqueado
	// (esperaban la fila tomada) o no_autenticado (llegaron con la sesión ya revocada).
	if codigos["401 codigo_invalido"] != 4 || codigos["401 mfa_bloqueado"] < 1 ||
		codigos["401 mfa_bloqueado"]+codigos["401 no_autenticado"] != cantidad-4 {
		t.Fatalf("respuestas: %v", codigos)
	}
	// Los evaluados son los que sumaron al contador del usuario (se suma antes de validar).
	if fallos, _, bloqueado := intentosMFA(t, id); fallos != 5 || bloqueado {
		t.Fatalf("se evaluaron %d códigos (bloqueado %v); esperaba 5", fallos, bloqueado)
	}
	var fallosSesion int
	if err := pruebas.Pool(t).QueryRow(context.Background(), `SELECT mfa_fallos FROM nucleo.sesiones
		WHERE usuario_id = $1 AND mfa_pendiente ORDER BY id DESC LIMIT 1`, id).Scan(&fallosSesion); err != nil || fallosSesion != 5 {
		t.Fatalf("intentos de la sesión: %d %v", fallosSesion, err)
	}
	// Un código válido ya no revive la sesión.
	bueno, _ := totp.GenerateCode(secreto, time.Now())
	p.pedir(http.MethodPost, "/api/v1/sesion/mfa", map[string]any{"codigo": bueno}).problema(t, 401, "no_autenticado")
}

// A1: los códigos inválidos se cuentan por usuario, de todas sus sesiones, y un login correcto no
// los borra. Al 10.º el usuario queda bloqueado (también para el login), con auditoría y
// usuario.mfa_bloqueado; el bloqueo siguiente dura el doble. Un código correcto limpia la cuenta.
func TestMFABloqueaAlUsuarioEntreSesiones(t *testing.T) {
	e := nuevoEntorno(t)
	id, correo := e.usuario("lectura")
	secreto := activarMFA(t, e, correo)
	malo := codigoMalo(secreto)
	pool := pruebas.Pool(t)
	ctx := context.Background()

	episodio := func(n int) time.Duration {
		t.Helper()
		// Dos sesiones de 5: el login correcto entre una y otra no reinicia la cuenta.
		p := pendiente(t, e, correo)
		for range 4 {
			p.pedir(http.MethodPost, "/api/v1/sesion/mfa", map[string]any{"codigo": malo}).problema(t, 401, "codigo_invalido")
		}
		p.pedir(http.MethodPost, "/api/v1/sesion/mfa", map[string]any{"codigo": malo}).problema(t, 401, "mfa_bloqueado")
		p = pendiente(t, e, correo)
		for range 4 {
			p.pedir(http.MethodPost, "/api/v1/sesion/mfa", map[string]any{"codigo": malo}).problema(t, 401, "codigo_invalido")
		}
		r := p.pedir(http.MethodPost, "/api/v1/sesion/mfa", map[string]any{"codigo": malo})
		r.problema(t, 429, "demasiados_intentos")
		if r.h.Get("Retry-After") == "" {
			t.Fatal("falta Retry-After")
		}
		// Ni la contraseña correcta abre otra sesión pendiente mientras dure.
		e.cliente().entrar(correo).problema(t, 429, "demasiados_intentos")
		_, bloqueos, bloqueado := intentosMFA(t, id)
		if !bloqueado || bloqueos != int32(n) {
			t.Fatalf("episodio %d: bloqueado %v, bloqueos %d", n, bloqueado, bloqueos)
		}
		var resta float64
		if err := pool.QueryRow(ctx, `SELECT extract(epoch FROM bloqueado_hasta - now()) FROM nucleo.intentos_login WHERE correo = $1`,
			fmt.Sprintf("mfa:%d", id)).Scan(&resta); err != nil {
			t.Fatal(err)
		}
		// Vence el bloqueo (sin tocar la cuenta de episodios).
		if _, err := pool.Exec(ctx, `UPDATE nucleo.intentos_login SET bloqueado_hasta = now() - interval '1 second' WHERE correo = $1`,
			fmt.Sprintf("mfa:%d", id)); err != nil {
			t.Fatal(err)
		}
		return time.Duration(resta) * time.Second
	}
	primero := episodio(1)
	if primero < 14*time.Minute || primero > 15*time.Minute {
		t.Fatalf("el primer bloqueo debía durar 15 min: %v", primero)
	}
	segundo := episodio(2)
	if segundo < 29*time.Minute || segundo > 30*time.Minute {
		t.Fatalf("el segundo bloqueo debía durar 30 min: %v", segundo)
	}
	var eventos, auditados int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM integracion.outbox WHERE evento = 'usuario.mfa_bloqueado'
		AND (payload->>'usuario_id')::bigint = $1 AND payload->>'origen' = 'password'`, id).Scan(&eventos); err != nil || eventos != 2 {
		t.Fatalf("eventos usuario.mfa_bloqueado: %d %v", eventos, err)
	}
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM auditoria.acciones WHERE accion = 'sesion.verificar_mfa' AND entidad_id = $1
		AND resultado = 'error' AND entrada->'auditoria' ? 'mfa_bloqueado_hasta'`, fmt.Sprint(id)).Scan(&auditados); err != nil || auditados != 2 {
		t.Fatalf("auditoría del bloqueo: %d %v", auditados, err)
	}

	// Pasado el bloqueo, un código correcto entra y limpia la cuenta del usuario.
	p := pendiente(t, e, correo)
	p.pedir(http.MethodPost, "/api/v1/sesion/mfa", map[string]any{"codigo": malo}).problema(t, 401, "codigo_invalido")
	bueno, _ := totp.GenerateCode(secreto, time.Now().Add(30*time.Second)) // el actual ya se usó al activar
	if r := p.pedir(http.MethodPost, "/api/v1/sesion/mfa", map[string]any{"codigo": bueno}); r.status != 200 {
		t.Fatalf("MFA correcto: %d %s", r.status, r.crudo)
	}
	var filas int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM nucleo.intentos_login WHERE correo = $1`, fmt.Sprintf("mfa:%d", id)).Scan(&filas); err != nil || filas != 0 {
		t.Fatalf("un código correcto debía limpiar la cuenta: %d %v", filas, err)
	}
}

// Revisión de la #451 (MEDIA): el contador de MFA por usuario dura 24 h; espaciar los códigos más de
// 15 min no lo reinicia.
func TestMFAContadorDelUsuarioNoSeReiniciaAlEspaciar(t *testing.T) {
	e := nuevoEntorno(t)
	id, correo := e.usuario("lectura")
	secreto := activarMFA(t, e, correo)
	malo := codigoMalo(secreto)
	pool := pruebas.Pool(t)
	ctx := context.Background()
	clave := fmt.Sprintf("mfa:%d", id)
	atrasar := func(intervalo string) {
		t.Helper()
		if _, err := pool.Exec(ctx, `UPDATE nucleo.intentos_login SET updated_at = now() - $2::interval WHERE correo = $1`, clave, intervalo); err != nil {
			t.Fatal(err)
		}
	}
	// 9 códigos, uno cada 16 min (cada uno en su propia sesión pendiente).
	for i := range 9 {
		p := pendiente(t, e, correo)
		p.pedir(http.MethodPost, "/api/v1/sesion/mfa", map[string]any{"codigo": malo}).problema(t, 401, "codigo_invalido")
		if fallos, _, _ := intentosMFA(t, id); fallos != int32(i+1) {
			t.Fatalf("código %d: el contador va en %d", i+1, fallos)
		}
		atrasar("16 minutes")
	}
	p := pendiente(t, e, correo)
	p.pedir(http.MethodPost, "/api/v1/sesion/mfa", map[string]any{"codigo": malo}).problema(t, 429, "demasiados_intentos")
	if _, bloqueos, bloqueado := intentosMFA(t, id); !bloqueado || bloqueos != 1 {
		t.Fatalf("el 10.º código espaciado debía bloquear: %v %d", bloqueado, bloqueos)
	}
	// Pasadas 24 h sin fallos, el contador vuelve a empezar.
	if _, err := pool.Exec(ctx, `UPDATE nucleo.intentos_login SET bloqueado_hasta = NULL WHERE correo = $1`, clave); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE nucleo.intentos_login SET fallos = 3 WHERE correo = $1`, clave); err != nil {
		t.Fatal(err)
	}
	atrasar("25 hours")
	p = pendiente(t, e, correo)
	p.pedir(http.MethodPost, "/api/v1/sesion/mfa", map[string]any{"codigo": malo}).problema(t, 401, "codigo_invalido")
	if fallos, _, _ := intentosMFA(t, id); fallos != 1 {
		t.Fatalf("pasadas 24 h debía empezar de 1: %d", fallos)
	}

	// «Reiniciar MFA» (un administrador) libera el bloqueo y la cuenta de episodios.
	if _, err := pool.Exec(ctx, `UPDATE nucleo.intentos_login SET bloqueado_hasta = now() + interval '1 hour', bloqueos = 2 WHERE correo = $1`, clave); err != nil {
		t.Fatal(err)
	}
	sistema := pruebas.ContextoSistema(pool)
	u, err := e.mod.VerUsuario.Ejecutar(sistema, identidad.EntradaVerUsuario{ID: id})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.mod.ReiniciarMFA.Ejecutar(sistema, identidad.EntradaReiniciarMFA{ID: id, Version: u.Version, Motivo: "bloqueado", ContrasenaTemporal: "temporal-larga-2026"}); err != nil {
		t.Fatal(err)
	}
	var filas int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM nucleo.intentos_login WHERE correo = $1`, clave).Scan(&filas); err != nil || filas != 0 {
		t.Fatalf("reiniciar el MFA debía liberar el bloqueo: %d %v", filas, err)
	}
}

// entornoConIP: el servidor cree el X-Forwarded-For de 127.0.0.1 (IRIS_PROXIES_CONFIABLES), así
// cada cliente elige su IP.
func entornoConIP(t *testing.T, cfg identidad.Config) *entorno {
	t.Helper()
	return nuevoEntornoCon(t, cfg, servidor.Deps{ProxiesConfiables: []netip.Prefix{netip.MustParsePrefix("127.0.0.1/32")}})
}

func entrarDesde(c *cliente, ip, correo, clave string) respuesta {
	c.t.Helper()
	r := c.pedir(http.MethodPost, "/api/v1/sesion", map[string]any{"correo": correo, "contrasena": clave}, "X-Forwarded-For", ip)
	if r.status == http.StatusOK {
		c.csrf, _ = r.cuerpo["csrfToken"].(string)
	}
	return r
}

// M1: los fallos desde otra IP no dejan fuera al dueño de la cuenta, que entra desde la suya con
// la contraseña correcta; la pareja (correo, IP) del atacante sí queda bloqueada.
func TestLoginBloqueaLaParejaNoLaCuenta(t *testing.T) {
	e := entornoConIP(t, identidad.Config{LoginMaxFallosIP: 1 << 30})
	_, correo := e.usuario("admin")
	atacante := e.cliente()
	for i := range 10 {
		if r := entrarDesde(atacante, "203.0.113.5", correo, "mala-contrasena-123"); r.status != 401 {
			t.Fatalf("fallo %d: %d %s", i+1, r.status, r.crudo)
		}
	}
	entrarDesde(atacante, "203.0.113.5", correo, contrasena).problema(t, 429, "demasiados_intentos")
	// La víctima, desde su IP y con su contraseña, entra.
	if r := entrarDesde(e.cliente(), "198.51.100.7", correo, contrasena); r.status != 200 {
		t.Fatalf("la víctima debía entrar desde su IP: %d %s", r.status, r.crudo)
	}
	// IPv6: la pareja es por /64 (otra dirección del mismo /64 sigue bloqueada; otro /64, no).
	_, correo6 := e.usuario("lectura")
	for range 10 {
		entrarDesde(atacante, "2001:db8:1:2::10", correo6, "mala-contrasena-123").problema(t, 401, "credenciales_invalidas")
	}
	entrarDesde(atacante, "2001:db8:1:2::99", correo6, contrasena).problema(t, 429, "demasiados_intentos")
	if r := entrarDesde(e.cliente(), "2001:db8:1:3::10", correo6, contrasena); r.status != 200 {
		t.Fatalf("otro /64 debía entrar: %d %s", r.status, r.crudo)
	}
}

// M1: sin proxies confiables, un X-Forwarded-For inventado no cambia la IP: no sirve para saltarse
// el bloqueo de la pareja.
func TestLoginXFFSinProxyConfiableNoEscapa(t *testing.T) {
	e := nuevoEntorno(t)
	_, correo := e.usuario("lectura")
	c := e.cliente()
	for i := range 10 {
		entrarDesde(c, fmt.Sprintf("192.0.2.%d", i+1), correo, "mala-contrasena-123").problema(t, 401, "credenciales_invalidas")
	}
	entrarDesde(c, "192.0.2.200", correo, contrasena).problema(t, 429, "demasiados_intentos")
}

// M1: tope por IP contra el rociado de contraseñas: con cualquier correo, la IP se bloquea (aun con
// una contraseña correcta); otra IP sigue entrando y un login correcto no reinicia el contador.
// Quien ya entró bien desde esa IP (técnicos detrás del CGNAT de un operador móvil) sigue entrando.
func TestLoginTopePorIP(t *testing.T) {
	e := entornoConIP(t, identidad.Config{LoginMaxFallosIP: 6})
	_, correo := e.usuario("lectura")
	_, nuevo := e.usuario("lectura")
	c := e.cliente()
	for i := range 5 {
		entrarDesde(c, "203.0.113.77", pruebas.Correo(fmt.Sprintf("rociado%d", i)), "Primavera2026!").problema(t, 401, "credenciales_invalidas")
	}
	// Entrar bien desde esa IP no borra lo que lleva.
	if r := entrarDesde(e.cliente(), "203.0.113.77", correo, contrasena); r.status != 200 {
		t.Fatalf("todavía debía entrar: %d %s", r.status, r.crudo)
	}
	entrarDesde(c, "203.0.113.77", pruebas.Correo("rociado6"), "Primavera2026!").problema(t, 401, "credenciales_invalidas")
	// Bloqueada: quien nunca entró desde ahí queda fuera; quien entró bien hace poco, no.
	r := entrarDesde(e.cliente(), "203.0.113.77", nuevo, contrasena)
	r.problema(t, 429, "demasiados_intentos")
	if res := entrarDesde(e.cliente(), "203.0.113.77", correo, contrasena); res.status != 200 {
		t.Fatalf("quien ya entró desde la IP debía pasar el bloqueo: %d %s", res.status, res.crudo)
	}
	// Con la IP bloqueada, el correo conocido pasa solo con la contraseña correcta: una incorrecta
	// responde el mismo 429 de la IP (no revela qué correos entraron desde ella). Y la pareja sigue
	// contando: tras 10 fallos, ni la contraseña correcta entra.
	for i := range 10 {
		r := entrarDesde(c, "203.0.113.77", correo, "mala-contrasena-123")
		r.problema(t, 429, "demasiados_intentos")
		if !strings.Contains(fmt.Sprint(r.cuerpo["detail"]), "red") {
			t.Fatalf("fallo %d: debía ser el 429 de la IP: %s", i+1, r.crudo)
		}
	}
	bloqueada := entrarDesde(e.cliente(), "203.0.113.77", correo, contrasena)
	bloqueada.problema(t, 429, "demasiados_intentos")
	if !strings.Contains(fmt.Sprint(bloqueada.cuerpo["detail"]), "correo") {
		t.Fatalf("tras 10 fallos la pareja debía bloquear: %s", bloqueada.crudo)
	}
	if !strings.Contains(fmt.Sprint(r.cuerpo["detail"]), "red") {
		t.Fatalf("el detalle debía hablar de la red: %s", r.crudo)
	}
	if r := entrarDesde(e.cliente(), "203.0.113.78", nuevo, contrasena); r.status != 200 {
		t.Fatalf("otra IP debía entrar: %d %s", r.status, r.crudo)
	}
	var tipo string
	if err := pruebas.Pool(t).QueryRow(context.Background(), `SELECT entrada->'auditoria'->>'bloqueo' FROM auditoria.acciones
		WHERE accion = 'sesion.iniciar' AND entrada->'auditoria'->>'bloqueo' = 'ip' ORDER BY id DESC LIMIT 1`).Scan(&tipo); err != nil {
		t.Fatalf("el bloqueo por IP debía quedar auditado: %v", err)
	}
}

// Revisión de la #451 (ALTA): con el proxy del host fuera de IRIS_PROXIES_CONFIABLES, todos llegan
// con la IP del gateway (172.28.10.1). Esa IP no identifica a nadie: no se cuenta ni se revisa el
// límite por IP (nadie deja sin login a todos) y la pareja, que ahí es el correo, corta a los 50,
// no a los 10. La salud del sistema se entera.
func TestLoginDesdeElGatewayNoBloqueaATodos(t *testing.T) {
	e := entornoConIP(t, identidad.Config{LoginMaxFallosIP: 5, IPsSinLimite: []netip.Prefix{netip.MustParsePrefix("172.28.10.0/24")}})
	const gateway = "172.28.10.1"
	_, victima := e.usuario("admin")
	c := e.cliente()
	for i := range 60 {
		entrarDesde(c, gateway, pruebas.Correo(fmt.Sprintf("rocio%d", i)), "Primavera2026!").problema(t, 401, "credenciales_invalidas")
	}
	for range 15 {
		entrarDesde(c, gateway, victima, "mala-contrasena-123").problema(t, 401, "credenciales_invalidas")
	}
	if r := entrarDesde(e.cliente(), gateway, victima, contrasena); r.status != 200 {
		t.Fatalf("la víctima debía entrar desde el gateway: %d %s", r.status, r.crudo)
	}
	// Un login suelto desde la red del compose no basta para el aviso de la salud: hacen falta
	// varios usuarios distintos.
	if _, noAtribuible := e.mod.IPsDeInicioDeSesion(); !noAtribuible.IsZero() {
		t.Fatal("un solo usuario desde el gateway no debía disparar el aviso")
	}
	for range 2 {
		_, otro := e.usuario("lectura")
		if r := entrarDesde(e.cliente(), gateway, otro, contrasena); r.status != 200 {
			t.Fatalf("otro usuario desde el gateway: %d %s", r.status, r.crudo)
		}
	}
	var filas int
	if err := pruebas.Pool(t).QueryRow(context.Background(), `SELECT count(*) FROM nucleo.intentos_login WHERE correo = $1`, "ip:"+gateway).Scan(&filas); err != nil || filas != 0 {
		t.Fatalf("la IP del gateway no debía contarse: %d %v", filas, err)
	}
	if _, noAtribuible := e.mod.IPsDeInicioDeSesion(); noAtribuible.IsZero() {
		t.Fatal("la salud debía enterarse de la IP del gateway")
	}
	// La pareja (en la práctica, el correo) corta a los 50.
	for i := range 50 {
		if r := entrarDesde(c, gateway, victima, "mala-contrasena-123"); r.status != 401 {
			t.Fatalf("fallo %d: %d %s", i+1, r.status, r.crudo)
		}
	}
	entrarDesde(e.cliente(), gateway, victima, contrasena).problema(t, 429, "demasiados_intentos")
}

// M1: con muchos fallos en toda la instalación (tope global), el límite por pareja baja a la mitad.
func TestLoginTopeGlobalSuave(t *testing.T) {
	e := entornoConIP(t, identidad.Config{LoginMaxFallosIP: 1 << 30, LoginMaxFallosGlobal: 1})
	_, correo := e.usuario("lectura")
	c := e.cliente()
	for range 5 {
		entrarDesde(c, "203.0.113.90", correo, "mala-contrasena-123").problema(t, 401, "credenciales_invalidas")
	}
	entrarDesde(c, "203.0.113.90", correo, contrasena).problema(t, 429, "demasiados_intentos")
	// No bloquea a nadie por sí solo: desde otra IP se entra.
	if r := entrarDesde(e.cliente(), "203.0.113.91", correo, contrasena); r.status != 200 {
		t.Fatalf("otra IP debía entrar: %d %s", r.status, r.crudo)
	}
}

// B3: un Content-Type malformado responde 415 problem+json (sin pánico); uno válido con «+» en los
// parámetros llega bien a huma.
func TestContentTypeMalformado(t *testing.T) {
	e := nuevoEntorno(t)
	pedir := func(tipo, cuerpo string) respuesta {
		t.Helper()
		req, _ := http.NewRequest(http.MethodPost, e.srv.URL+"/api/v1/sesion", strings.NewReader(cuerpo))
		req.Header.Set("Content-Type", tipo)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = res.Body.Close() }()
		crudo, _ := io.ReadAll(res.Body)
		r := respuesta{status: res.StatusCode, crudo: crudo, h: res.Header}
		_ = json.Unmarshal(crudo, &r.cuerpo)
		return r
	}
	cuerpo := `{"correo":"nadie@prueba.iris.gt","contrasena":"x"}`
	for _, tipo := range []string{"a;b+c", "sin-barra", "multipart/form-data; boundary=a+b"} {
		pedir(tipo, cuerpo).problema(t, 415, "tipo_no_soportado")
	}
	pedir("application/json; charset=utf+8", cuerpo).problema(t, 401, "credenciales_invalidas")
	pedir("application/json", cuerpo).problema(t, 401, "credenciales_invalidas")
}

// B4: con «exigir MFA a los administradores», un admin sin MFA solo puede configurarlo; un usuario
// sin permisos de administración no cambia. Encenderlo sin MFA propio, 422.
func TestMFAObligatorioParaAdministradores(t *testing.T) {
	e := nuevoEntorno(t)
	pool := pruebas.Pool(t)
	ctx := context.Background()
	_, correoAdmin := e.usuario("admin")
	_, correoLectura := e.usuario("lectura")
	admin := e.cliente()
	admin.entrar(correoAdmin)

	r := admin.pedir(http.MethodGet, "/api/v1/seguridad/ajustes", nil)
	if r.status != 200 || r.cuerpo["mfaObligatorioAdmins"] != false || r.cuerpo["mfaDisponible"] != true {
		t.Fatalf("ver ajustes: %d %s", r.status, r.crudo)
	}
	version := r.cuerpo["version"]
	if n, _ := r.cuerpo["adminsSinMfa"].(float64); n < 1 {
		t.Fatalf("debía contar al menos un admin sin MFA: %s", r.crudo)
	}
	admin.pedir(http.MethodPost, "/api/v1/seguridad/ajustes/editar", map[string]any{"version": version, "mfaObligatorioAdmins": true}).
		problema(t, 422, "mfa_propio_requerido")
	// Lectura no administra la seguridad.
	lectura := e.cliente()
	lectura.entrar(correoLectura)
	lectura.pedir(http.MethodGet, "/api/v1/seguridad/ajustes", nil).problema(t, 403, "prohibido")

	// Un admin con MFA lo enciende.
	_, correoJefa := e.usuario("admin")
	secreto := activarMFA(t, e, correoJefa)
	jefa := pendiente(t, e, correoJefa)
	bueno, _ := totp.GenerateCode(secreto, time.Now().Add(30*time.Second))
	if r := jefa.pedir(http.MethodPost, "/api/v1/sesion/mfa", map[string]any{"codigo": bueno}); r.status != 200 {
		t.Fatalf("MFA de la jefa: %d %s", r.status, r.crudo)
	} else {
		jefa.csrf, _ = r.cuerpo["csrfToken"].(string)
	}
	if r := jefa.pedir(http.MethodPost, "/api/v1/seguridad/ajustes/editar", map[string]any{"version": version, "mfaObligatorioAdmins": true}); r.status != 200 || r.cuerpo["mfaObligatorioAdmins"] != true {
		t.Fatalf("encender: %d %s", r.status, r.crudo)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `UPDATE nucleo.ajustes_seguridad SET mfa_obligatorio_admins = false`)
	})
	var eventos int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM integracion.outbox WHERE evento = 'seguridad.ajustes_cambiados'
		AND payload->>'mfa_obligatorio_admins' = 'true'`).Scan(&eventos); err != nil || eventos < 1 {
		t.Fatalf("evento seguridad.ajustes_cambiados: %d %v", eventos, err)
	}

	// La sesión del admin sin MFA queda limitada (también la que ya tenía abierta).
	admin.pedir(http.MethodGet, "/api/v1/usuarios", nil).problema(t, 403, "mfa_requerido")
	nuevo := e.cliente()
	if r := nuevo.entrar(correoAdmin); r.status != 200 || r.cuerpo["mfaRequerido"] != false {
		t.Fatalf("login del admin sin MFA: %d %s", r.status, r.crudo)
	}
	nuevo.pedir(http.MethodGet, "/api/v1/usuarios", nil).problema(t, 403, "mfa_requerido")
	if r := nuevo.pedir(http.MethodGet, "/api/v1/yo", nil); r.status != 200 || r.cuerpo["mfaPorConfigurar"] != true {
		t.Fatalf("/yo debía decir mfaPorConfigurar: %d %s", r.status, r.crudo)
	}
	// Lectura (sin permisos de administración) sigue igual.
	if r := lectura.pedir(http.MethodGet, "/api/v1/yo", nil); r.status != 200 || r.cuerpo["mfaPorConfigurar"] != false {
		t.Fatalf("lectura: %d %s", r.status, r.crudo)
	}
	// Configurar el MFA sí puede; al activarlo, la sesión vuelve a todo.
	secretoAdmin, _ := nuevo.pedir(http.MethodPost, "/api/v1/yo/mfa", nil).cuerpo["secreto"].(string)
	if secretoAdmin == "" {
		t.Fatal("configurar MFA debía estar permitido")
	}
	codigo, _ := totp.GenerateCode(secretoAdmin, time.Now())
	if r := nuevo.pedir(http.MethodPost, "/api/v1/yo/mfa/activar", map[string]any{"codigo": codigo}); r.status != 200 {
		t.Fatalf("activar: %d %s", r.status, r.crudo)
	}
	if r := nuevo.pedir(http.MethodGet, "/api/v1/usuarios", nil); r.status != 200 {
		t.Fatalf("con MFA activo debía volver a todo: %d %s", r.status, r.crudo)
	}

	// Sin IRIS_CLAVE_CIFRADO (SinMFA) no se exige: nadie podría configurarlo.
	sin := nuevoEntornoCon(t, identidad.Config{LoginMaxFallosIP: 1 << 30}, servidor.Deps{SinMFA: true})
	_, correoOtro := sin.usuario("admin")
	otro := sin.cliente()
	otro.entrar(correoOtro)
	if r := otro.pedir(http.MethodGet, "/api/v1/usuarios", nil); r.status != 200 {
		t.Fatalf("sin MFA disponible no debía exigirse: %d %s", r.status, r.crudo)
	}
}

// B4: cambiar la contraseña propia cierra las demás sesiones, revoca los tokens personales y borra
// los vínculos de autologin, con usuario.contrasena_cambiada.
func TestCambiarContrasenaCortaTokensYVinculos(t *testing.T) {
	e := nuevoEntorno(t)
	pool := pruebas.Pool(t)
	ctx := context.Background()
	id, correo := e.usuario("admin")
	c := e.cliente()
	c.entrar(correo)
	otra := e.cliente()
	otra.entrar(correo)
	r := c.pedir(http.MethodPost, "/api/v1/tokens", map[string]any{"nombre": "personal-" + pruebas.Unico()})
	if r.status != 201 {
		t.Fatalf("crear token: %d %s", r.status, r.crudo)
	}
	tok := e.cliente()
	tok.bearer, _ = r.cuerpo["valor"].(string)
	if r := tok.pedir(http.MethodGet, "/api/v1/yo", nil); r.status != 200 {
		t.Fatalf("token: %d %s", r.status, r.crudo)
	}
	var conector int64
	if err := pool.QueryRow(ctx, `INSERT INTO integracion.conectores (sistema, base_url, origen, token_cifrado, secreto_webhook_cifrado, estado)
		VALUES ('argosisp', 'https://argos.prueba', 'enlace_remoto', '\x00', '\x00', 'apagado') RETURNING id`).Scan(&conector); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO nucleo.sso_vinculos (conector_id, usuario_externo, usuario_id) VALUES ($1, $2, $3)`,
		conector, "u-"+pruebas.Unico(), id); err != nil {
		t.Fatal(err)
	}

	r = c.pedir(http.MethodPost, identidad.RutaCambiarContrasena, map[string]any{"actual": contrasena, "nueva": "otra-contrasena-larga-456"})
	if r.status != 200 || r.cuerpo["sesionesCerradas"] != float64(1) || r.cuerpo["tokensRevocados"] != float64(1) ||
		r.cuerpo["vinculosSsoBorrados"] != float64(1) || r.cuerpo["correo"] != correo {
		t.Fatalf("cambiar contraseña: %d %s", r.status, r.crudo)
	}
	otra.pedir(http.MethodGet, "/api/v1/yo", nil).problema(t, 401, "no_autenticado")
	tok.pedir(http.MethodGet, "/api/v1/yo", nil).problema(t, 401, "no_autenticado")
	if r := c.pedir(http.MethodGet, "/api/v1/yo", nil); r.status != 200 {
		t.Fatalf("la sesión actual sigue: %d %s", r.status, r.crudo)
	}
	var vinculos, eventos int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM nucleo.sso_vinculos WHERE usuario_id = $1`, id).Scan(&vinculos); err != nil || vinculos != 0 {
		t.Fatalf("vínculos: %d %v", vinculos, err)
	}
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM integracion.outbox WHERE evento = 'usuario.contrasena_cambiada'
		AND (payload->>'usuario_id')::bigint = $1 AND (payload->>'tokens_revocados')::int = 1 AND (payload->>'sesiones_cerradas')::int = 1
		AND (payload->>'vinculos_sso_borrados')::int = 1 AND NOT payload ? 'nueva'`, id).Scan(&eventos); err != nil || eventos != 1 {
		t.Fatalf("evento usuario.contrasena_cambiada: %d %v", eventos, err)
	}
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM integracion.outbox WHERE evento = 'usuario.sso_desvinculado'
		AND (payload->>'usuario_id')::bigint = $1 AND payload->>'motivo' = 'contrasena_cambiada'`, id).Scan(&eventos); err != nil || eventos != 1 {
		t.Fatalf("evento usuario.sso_desvinculado: %d %v", eventos, err)
	}
}
