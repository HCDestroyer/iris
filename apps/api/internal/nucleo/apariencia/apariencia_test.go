package apariencia_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/adjuntos"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/apariencia"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/servidor"
)

// Apariencia de la instalación, de punta a punta por HTTP contra Postgres real
// (IRIS_DB=iris_test_apariencia) y un almacén local en un directorio temporal.

func TestMain(m *testing.M) { os.Exit(pruebas.Correr(m)) }

var (
	ident          = identidad.Nuevo(identidad.Config{})
	empresasUnaVez sync.Once
)

type entorno struct {
	m     *apariencia.Modulo
	t     *testing.T
	bd    nucleo.BD
	ctx   context.Context
	h     http.Handler
	dir   string
	reloj time.Time
}

type persona struct {
	id      int64
	cookie  string
	csrf    string
	empresa int64
}

type respuesta struct {
	status    int
	cuerpo    map[string]any
	crudo     string
	cabeceras http.Header
}

func nuevoEntorno(t *testing.T) *entorno {
	t.Helper()
	pool := pruebas.Pool(t)
	ctx := pruebas.ContextoSistema(pool)
	empresasUnaVez.Do(func() {
		if _, err := pool.Exec(ctx, `INSERT INTO nucleo.empresas (id, nombre, origen) VALUES (1, 'Empresa 1', 'argos'), (2, 'Empresa 2', 'argos') ON CONFLICT DO NOTHING`); err != nil {
			t.Fatal(err)
		}
	})
	dir := t.TempDir()
	disco, err := adjuntos.NuevoDisco(dir)
	if err != nil {
		t.Fatal(err)
	}
	e := &entorno{t: t, bd: pool, ctx: ctx, dir: dir, reloj: time.Date(2026, 12, 3, 15, 0, 0, 0, time.UTC)}
	e.m = apariencia.Nuevo(apariencia.Config{Almacen: disco, Reloj: func() time.Time { return e.reloj }})
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	e.h, _ = servidor.Nuevo(servidor.Deps{BD: pool, Log: log, Version: "prueba", Identidad: ident, Modulos: []func(huma.API){e.m.Registrar}})
	limpiar := func() {
		if _, err := pool.Exec(context.Background(), `UPDATE nucleo.apariencia SET tema = 'indigo', modo_predeterminado = 'sistema', marca = 'Iris', eslogan = '',
			logo_nombre = NULL, logo_mime = NULL, logo_tamano = NULL, logo_sha256 = NULL,
			fondo_nombre = NULL, fondo_mime = NULL, fondo_tamano = NULL, fondo_sha256 = NULL, version = 1`); err != nil {
			t.Error(err)
		}
	}
	limpiar()
	t.Cleanup(limpiar)
	return e
}

func (e *entorno) persona(empresas []int64, roles ...string) persona {
	e.t.Helper()
	correo := pruebas.Correo("apariencia")
	var rs []identidad.AsignacionRol
	for _, r := range roles {
		rs = append(rs, identidad.AsignacionRol{Rol: r})
	}
	u, err := ident.CrearUsuario.Ejecutar(e.ctx, identidad.EntradaCrearUsuario{Nombre: "Persona " + pruebas.Unico(), Correo: correo,
		Contrasena: "contrasena-larga-1", Roles: rs, Empresas: empresas})
	if err != nil {
		e.t.Fatal(err)
	}
	p := persona{id: u.ID}
	if len(empresas) > 0 {
		p.empresa = empresas[0]
	}
	s, err := ident.IniciarSesion.Ejecutar(nucleo.ConBD(context.Background(), e.bd), identidad.EntradaIniciarSesion{Correo: correo, Contrasena: "contrasena-larga-1"})
	if err != nil {
		e.t.Fatal(err)
	}
	p.cookie, p.csrf = s.Token, s.CSRFToken
	return p
}

// conPermisos: una persona con un rol propio que solo da esos permisos (más los de rolExtra).
func (e *entorno) conPermisos(empresas []int64, permisos ...string) persona {
	e.t.Helper()
	codigo := "apar_" + strings.ReplaceAll(pruebas.Unico(), "-", "_")
	var rol int64
	if err := e.bd.QueryRow(e.ctx, `INSERT INTO nucleo.roles (codigo, nombre) VALUES ($1, $1) RETURNING id`, codigo).Scan(&rol); err != nil {
		e.t.Fatal(err)
	}
	for _, permiso := range permisos {
		if _, err := e.bd.Exec(e.ctx, `INSERT INTO nucleo.roles_permisos (rol_id, permiso) VALUES ($1, $2)`, rol, permiso); err != nil {
			e.t.Fatal(err)
		}
	}
	p := e.persona(empresas)
	if _, err := e.bd.Exec(e.ctx, `INSERT INTO nucleo.usuarios_roles (usuario_id, rol_id) VALUES ($1, $2)`, p.id, rol); err != nil {
		e.t.Fatal(err)
	}
	return p
}

func (e *entorno) peticion(p persona, metodo, ruta string, cuerpo io.Reader, cabeceras map[string]string) respuesta {
	e.t.Helper()
	req := httptest.NewRequest(metodo, ruta, cuerpo)
	for k, v := range cabeceras {
		req.Header.Set(k, v)
	}
	if p.cookie != "" {
		req.AddCookie(&http.Cookie{Name: identidad.CookieSesion, Value: p.cookie})
		req.AddCookie(&http.Cookie{Name: identidad.CookieCSRF, Value: p.csrf})
		req.Header.Set(identidad.CabeceraCSRF, p.csrf)
	}
	if p.empresa != 0 {
		req.Header.Set(identidad.CabeceraEmpresa, fmt.Sprint(p.empresa))
	}
	w := httptest.NewRecorder()
	e.h.ServeHTTP(w, req)
	r := respuesta{status: w.Code, crudo: w.Body.String(), cabeceras: w.Header()}
	_ = json.Unmarshal(w.Body.Bytes(), &r.cuerpo)
	return r
}

func (e *entorno) api(p persona, metodo, ruta string, cuerpo any) respuesta {
	e.t.Helper()
	if cuerpo == nil {
		return e.peticion(p, metodo, ruta, nil, nil)
	}
	b, _ := json.Marshal(cuerpo)
	return e.peticion(p, metodo, ruta, bytes.NewReader(b), map[string]string{"Content-Type": "application/json"})
}

func (e *entorno) subir(p persona, ruta string, contenido []byte) respuesta {
	e.t.Helper()
	var b bytes.Buffer
	w := multipart.NewWriter(&b)
	parte, _ := w.CreateFormFile("archivo", "archivo.bin")
	_, _ = parte.Write(contenido)
	_ = w.Close()
	return e.peticion(p, http.MethodPost, ruta, &b, map[string]string{"Content-Type": w.FormDataContentType()})
}

func (e *entorno) esperar(r respuesta, status int) respuesta {
	e.t.Helper()
	if r.status != status {
		e.t.Fatalf("esperaba %d, llegó %d: %s", status, r.status, r.crudo)
	}
	return r
}

func (e *entorno) contar(sql string, args ...any) int {
	e.t.Helper()
	var n int
	if err := e.bd.QueryRow(e.ctx, sql, args...).Scan(&n); err != nil {
		e.t.Fatal(err)
	}
	return n
}

func (e *entorno) ultimoEvento(nombre string) map[string]any {
	e.t.Helper()
	var b []byte
	if err := e.bd.QueryRow(e.ctx, `SELECT payload FROM integracion.outbox WHERE evento = $1 ORDER BY id DESC LIMIT 1`, nombre).Scan(&b); err != nil {
		e.t.Fatalf("%s: %v", nombre, err)
	}
	var p map[string]any
	_ = json.Unmarshal(b, &p)
	return p
}

// objetos: los archivos que hay en el almacén.
func (e *entorno) objetos() []string {
	e.t.Helper()
	var nombres []string
	_ = filepath.WalkDir(e.dir, func(ruta string, d os.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			rel, _ := filepath.Rel(e.dir, ruta)
			nombres = append(nombres, filepath.ToSlash(rel))
		}
		return nil
	})
	return nombres
}

const (
	rutaPanel   = "/api/v1/apariencia"
	rutaPublica = "/api/v1/apariencia/publica"
)

func pngDe(t *testing.T, ancho, alto int) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := png.Encode(&b, image.NewRGBA(image.Rect(0, 0, ancho, alto))); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func guardar(version int, tema, modo, marca, eslogan string) map[string]any {
	return map[string]any{"version": version, "tema": tema, "modoPredeterminado": modo, "marca": marca, "eslogan": eslogan}
}

func TestAparienciaFabricaPublicaYETag(t *testing.T) {
	x := nuevoEntorno(t)
	admin := x.persona([]int64{1}, "admin")

	// Sin sesión: la paleta índigo de fábrica, sin logo ni fondo.
	r := x.esperar(x.api(persona{}, http.MethodGet, rutaPublica, nil), http.StatusOK)
	p := r.cuerpo
	paleta, _ := p["paleta"].(map[string]any)
	if paleta["color"] != "indigo" || paleta["claro"] != "#4f46e5" || paleta["oscuro"] != "#818cf8" || p["modoPredeterminado"] != "sistema" ||
		p["marca"] != "Iris" || p["eslogan"] != "" || p["logoLogin"] != nil || p["fondoLogin"] != nil {
		t.Fatalf("fábrica: %s", r.crudo)
	}
	etag := r.cabeceras.Get("ETag")
	if etag == "" || r.cabeceras.Get("Cache-Control") != apariencia.CachePublica {
		t.Fatalf("cabeceras: %v", r.cabeceras)
	}
	// Con el mismo ETag: 304 sin cuerpo.
	r = x.peticion(persona{}, http.MethodGet, rutaPublica, nil, map[string]string{"If-None-Match": etag})
	if r.status != http.StatusNotModified || r.crudo != "" {
		t.Fatalf("304: %d %q", r.status, r.crudo)
	}

	// El panel: catálogo de 7 temas y la apariencia de fábrica.
	v := x.esperar(x.api(admin, http.MethodGet, rutaPanel, nil), http.StatusOK).cuerpo
	temas, _ := v["temas"].([]any)
	if len(temas) != 7 || v["fabrica"] != true || v["version"] != float64(1) || v["tema"] != "indigo" {
		t.Fatalf("panel: %v", v)
	}

	// Un cambio cambia el ETag: el viejo ya no da 304.
	x.esperar(x.api(admin, http.MethodPut, rutaPanel, guardar(1, "esmeralda", "oscuro", "RedSur", "Internet que llega")), http.StatusOK)
	r = x.peticion(persona{}, http.MethodGet, rutaPublica, nil, map[string]string{"If-None-Match": etag})
	if r.status != http.StatusOK || r.cabeceras.Get("ETag") == etag {
		t.Fatalf("tras el cambio: %d %v", r.status, r.cabeceras)
	}
	paleta, _ = r.cuerpo["paleta"].(map[string]any)
	if paleta["color"] != "esmeralda" || paleta["claro"] != "#047a47" || r.cuerpo["modoPredeterminado"] != "oscuro" || r.cuerpo["marca"] != "RedSur" {
		t.Fatalf("pública tras el cambio: %s", r.crudo)
	}
}

func TestAparienciaGuardarVersionAuditoriaYEvento(t *testing.T) {
	x := nuevoEntorno(t)
	admin := x.persona([]int64{1}, "admin")

	v := x.esperar(x.api(admin, http.MethodPut, rutaPanel, guardar(1, "violeta", "claro", "  Redes del Sur  ", "  Conectados contigo ")), http.StatusOK).cuerpo
	if v["version"] != float64(2) || v["tema"] != "violeta" || v["marca"] != "Redes del Sur" || v["eslogan"] != "Conectados contigo" || v["fabrica"] != false {
		t.Fatalf("guardar: %v", v)
	}
	if ev := x.ultimoEvento("apariencia.cambiada"); fmt.Sprint(ev["campos"]) != "[eslogan marca modo_predeterminado tema]" {
		t.Fatalf("evento: %v", ev)
	}
	if n := x.contar(`SELECT count(*) FROM auditoria.cambios c JOIN auditoria.acciones a ON a.id = c.accion_id
		WHERE a.accion = 'apariencia.editar' AND a.actor_id = $1 AND c.entidad = 'apariencia' AND c.campo = 'tema' AND c.antes = '"indigo"' AND c.despues = '"violeta"'`, admin.id); n != 1 {
		t.Fatalf("auditoría por campo: %d", n)
	}

	// Versión vieja: 409.
	x.esperar(x.api(admin, http.MethodPut, rutaPanel, guardar(1, "azul", "claro", "X", "")), http.StatusConflict)

	// Lo mismo otra vez: ni versión ni evento nuevos.
	eventos := x.contar(`SELECT count(*) FROM integracion.outbox WHERE evento = 'apariencia.cambiada'`)
	v = x.esperar(x.api(admin, http.MethodPut, rutaPanel, guardar(2, "violeta", "claro", "Redes del Sur", "Conectados contigo")), http.StatusOK).cuerpo
	if v["version"] != float64(2) || x.contar(`SELECT count(*) FROM integracion.outbox WHERE evento = 'apariencia.cambiada'`) != eventos {
		t.Fatalf("sin cambios subió la versión o emitió: %v", v)
	}

	// Idempotency-Key: la misma clave y el mismo cuerpo devuelven la misma respuesta sin repetir.
	cuerpo, _ := json.Marshal(guardar(2, "rosa", "sistema", "Redes del Sur", ""))
	cab := map[string]string{"Content-Type": "application/json", nucleo.CabeceraIdempotencia: "clave-apariencia-1"}
	r1 := x.esperar(x.peticion(admin, http.MethodPut, rutaPanel, bytes.NewReader(cuerpo), cab), http.StatusOK)
	r2 := x.esperar(x.peticion(admin, http.MethodPut, rutaPanel, bytes.NewReader(cuerpo), cab), http.StatusOK)
	if r1.cuerpo["version"] != float64(3) || r2.cuerpo["version"] != float64(3) || r2.cabeceras.Get(nucleo.CabeceraRepetida) == "" {
		t.Fatalf("idempotencia: %s / %s %v", r1.crudo, r2.crudo, r2.cabeceras)
	}
}

func TestAparienciaValidaciones(t *testing.T) {
	x := nuevoEntorno(t)
	admin := x.persona([]int64{1}, "admin")
	casos := []struct {
		cuerpo map[string]any
		campo  string
	}{
		{guardar(1, "teal", "claro", "Iris", ""), "\"tema\""},
		{guardar(1, "indigo", "noche", "Iris", ""), "\"modoPredeterminado\""},
		{guardar(1, "indigo", "claro", "   ", ""), "marca"},
		{guardar(1, "indigo", "claro", strings.Repeat("ñ", 61), ""), "marca"},
		{guardar(1, "indigo", "claro", "Iris\nRed", ""), "marca"},
		{guardar(1, "indigo", "claro", "Iris", strings.Repeat("a", 121)), "eslogan"},
		{guardar(1, "indigo", "claro", "Iris", "hola\u202eal revés"), "eslogan"},
	}
	for _, c := range casos {
		r := x.esperar(x.api(admin, http.MethodPut, rutaPanel, c.cuerpo), http.StatusUnprocessableEntity)
		if !strings.Contains(r.crudo, c.campo) {
			t.Errorf("%v: esperaba el campo %s: %s", c.cuerpo, c.campo, r.crudo)
		}
	}
	// 60 caracteres justos (con ñ) sí.
	x.esperar(x.api(admin, http.MethodPut, rutaPanel, guardar(1, "indigo", "claro", strings.Repeat("ñ", 60), strings.Repeat("é", 120))), http.StatusOK)
}

func TestAparienciaLogoYFondo(t *testing.T) {
	x := nuevoEntorno(t)
	admin := x.persona([]int64{1}, "admin")

	// Logo PNG.
	logo := pngDe(t, 64, 64)
	v := x.esperar(x.subir(admin, "/api/v1/apariencia/logo-login", logo), http.StatusOK).cuerpo
	l, _ := v["logoLogin"].(map[string]any)
	nombreLogo, _ := l["nombre"].(string)
	if l["mime"] != "image/png" || !strings.HasPrefix(nombreLogo, "logo-login-") || !strings.HasSuffix(nombreLogo, ".png") || v["version"] != float64(2) {
		t.Fatalf("logo: %v", v)
	}
	if ev := x.ultimoEvento("apariencia.cambiada"); fmt.Sprint(ev["campos"]) != "[logo_login]" {
		t.Fatalf("evento logo: %v", ev)
	}
	// La pública lo trae y el archivo se sirve sin sesión, inmutable, con CSP y nosniff.
	p := x.esperar(x.api(persona{}, http.MethodGet, rutaPublica, nil), http.StatusOK).cuerpo
	if p["logoLogin"] != apariencia.RutaArchivos+nombreLogo {
		t.Fatalf("pública con logo: %v", p)
	}
	r := x.esperar(x.peticion(persona{}, http.MethodGet, apariencia.RutaArchivos+nombreLogo, nil, nil), http.StatusOK)
	if !bytes.Equal([]byte(r.crudo), logo) || r.cabeceras.Get("Content-Type") != "image/png" || r.cabeceras.Get("Cache-Control") != apariencia.CacheArchivo ||
		r.cabeceras.Get("X-Content-Type-Options") != "nosniff" || !strings.Contains(r.cabeceras.Get("Content-Security-Policy"), "sandbox") {
		t.Fatalf("archivo: %v", r.cabeceras)
	}
	// Un nombre que no es el vigente (o que no tiene la forma): 404.
	x.esperar(x.peticion(persona{}, http.MethodGet, apariencia.RutaArchivos+"logo-login-0000000000000000.png", nil, nil), http.StatusNotFound)
	x.esperar(x.peticion(persona{}, http.MethodGet, apariencia.RutaArchivos+"..%2F..%2Fetc%2Fpasswd", nil, nil), http.StatusNotFound)

	// El mismo archivo otra vez: nada cambia.
	v = x.esperar(x.subir(admin, "/api/v1/apariencia/logo-login", logo), http.StatusOK).cuerpo
	if v["version"] != float64(2) {
		t.Fatalf("el mismo logo subió la versión: %v", v)
	}

	// Logo SVG con un script: se sanea; el PNG anterior sale del almacén.
	sucio := `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" onload="alert(1)"><script>alert(1)</script><rect width="10" height="10" fill="#4f46e5"/></svg>`
	v = x.esperar(x.subir(admin, "/api/v1/apariencia/logo-login", []byte(sucio)), http.StatusOK).cuerpo
	l, _ = v["logoLogin"].(map[string]any)
	nombreSVG, _ := l["nombre"].(string)
	if l["mime"] != "image/svg+xml" || !strings.HasSuffix(nombreSVG, ".svg") {
		t.Fatalf("logo svg: %v", v)
	}
	r = x.esperar(x.peticion(persona{}, http.MethodGet, apariencia.RutaArchivos+nombreSVG, nil, nil), http.StatusOK)
	if strings.Contains(r.crudo, "script") || strings.Contains(r.crudo, "onload") || !strings.Contains(r.crudo, "<rect") || r.cabeceras.Get("Content-Type") != "image/svg+xml" {
		t.Fatalf("svg servido: %s", r.crudo)
	}
	x.esperar(x.peticion(persona{}, http.MethodGet, apariencia.RutaArchivos+nombreLogo, nil, nil), http.StatusNotFound)
	if obj := x.objetos(); len(obj) != 1 || !strings.Contains(obj[0], "logo-login-") {
		t.Fatalf("en el almacén debe quedar solo el SVG: %v", obj)
	}

	// Tipos: el logo no acepta JPEG; el tipo es el de la firma, no el del nombre.
	jpeg := append([]byte("\xff\xd8\xff\xe0"), make([]byte, 100)...)
	if r := x.esperar(x.subir(admin, "/api/v1/apariencia/logo-login", jpeg), http.StatusUnprocessableEntity); !strings.Contains(r.crudo, "tipo_no_permitido") {
		t.Fatalf("jpeg como logo: %s", r.crudo)
	}
	if r := x.esperar(x.subir(admin, "/api/v1/apariencia/logo-login", []byte("<html><script>alert(1)</script></html>")), http.StatusUnprocessableEntity); !strings.Contains(r.crudo, "tipo_no_permitido") {
		t.Fatalf("html como logo: %s", r.crudo)
	}
	if r := x.esperar(x.subir(admin, "/api/v1/apariencia/logo-login", []byte(`<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg>&x;</svg>`)), http.StatusUnprocessableEntity); !strings.Contains(r.crudo, "svg_invalido") {
		t.Fatalf("svg con entidad: %s", r.crudo)
	}
	// Tamaño: logo hasta 512 KB.
	grande := append([]byte("\x89PNG\r\n\x1a\n"), make([]byte, apariencia.MaxLogo)...)
	if r := x.esperar(x.subir(admin, "/api/v1/apariencia/logo-login", grande), http.StatusRequestEntityTooLarge); !strings.Contains(r.crudo, "tamano_excedido") {
		t.Fatalf("logo grande: %s", r.crudo)
	}
	// Sin multipart: 415.
	x.esperar(x.api(admin, http.MethodPost, "/api/v1/apariencia/logo-login", map[string]any{"archivo": "x"}), http.StatusUnsupportedMediaType)

	// Fondo: WebP por la firma.
	webp := append([]byte("RIFF\x00\x00\x00\x00WEBPVP8L\x00\x00\x00\x00\x2f\x3f\xc0\x0f\x00"), make([]byte, 64)...) // 64×64
	v = x.esperar(x.subir(admin, "/api/v1/apariencia/fondo-login", webp), http.StatusOK).cuerpo
	f, _ := v["fondoLogin"].(map[string]any)
	if f["mime"] != "image/webp" || !strings.HasSuffix(fmt.Sprint(f["nombre"]), ".webp") {
		t.Fatalf("fondo: %v", v)
	}
	version := int(v["version"].(float64))

	// Quitar el logo: con la versión vieja, 409; con la buena se quita y se borra del almacén.
	x.esperar(x.api(admin, http.MethodPost, "/api/v1/apariencia/logo-login/quitar", map[string]any{"version": version - 1}), http.StatusConflict)
	v = x.esperar(x.api(admin, http.MethodPost, "/api/v1/apariencia/logo-login/quitar", map[string]any{"version": version}), http.StatusOK).cuerpo
	if v["logoLogin"] != nil || v["fondoLogin"] == nil {
		t.Fatalf("quitar logo: %v", v)
	}
	if ev := x.ultimoEvento("apariencia.cambiada"); fmt.Sprint(ev["campos"]) != "[logo_login]" {
		t.Fatalf("evento quitar: %v", ev)
	}
	if obj := x.objetos(); len(obj) != 1 || !strings.Contains(obj[0], "fondo-login-") {
		t.Fatalf("tras quitar el logo: %v", obj)
	}

	// Restablecer de fábrica: todo como viene, sin archivos.
	x.esperar(x.api(admin, http.MethodPut, rutaPanel, guardar(int(v["version"].(float64)), "naranja", "oscuro", "RedSur", "Hola")), http.StatusOK)
	v = x.esperar(x.api(admin, http.MethodGet, rutaPanel, nil), http.StatusOK).cuerpo
	v = x.esperar(x.api(admin, http.MethodPost, "/api/v1/apariencia/restablecer", map[string]any{"version": v["version"]}), http.StatusOK).cuerpo
	if v["fabrica"] != true || v["tema"] != "indigo" || v["marca"] != "Iris" || v["fondoLogin"] != nil || v["modoPredeterminado"] != "sistema" {
		t.Fatalf("restablecer: %v", v)
	}
	if ev := x.ultimoEvento("apariencia.cambiada"); fmt.Sprint(ev["campos"]) != "[eslogan fondo_login marca modo_predeterminado tema]" {
		t.Fatalf("evento restablecer: %v", ev)
	}
	if obj := x.objetos(); len(obj) != 0 {
		t.Fatalf("tras restablecer quedan archivos: %v", obj)
	}
}

// Subir y quitar a la vez el mismo archivo: el borrado del almacén posterior al COMMIT de «quitar» no
// puede alcanzar al objeto que la subida dejó vigente (cada subida tiene su propia clave).
func TestAparienciaSubirYQuitarALaVez(t *testing.T) {
	x := nuevoEntorno(t)
	admin := x.persona([]int64{1}, "admin")
	logo := pngDe(t, 32, 32)
	for i := range 15 {
		v := x.esperar(x.subir(admin, "/api/v1/apariencia/logo-login", logo), http.StatusOK).cuerpo
		version := v["version"]
		var wg sync.WaitGroup
		wg.Add(2)
		go func() {
			defer wg.Done()
			r := x.peticion(admin, http.MethodPost, "/api/v1/apariencia/logo-login/quitar", strings.NewReader(fmt.Sprintf(`{"version":%v}`, version)),
				map[string]string{"Content-Type": "application/json"})
			if r.status != http.StatusOK && r.status != http.StatusConflict {
				t.Errorf("quitar: %d %s", r.status, r.crudo)
			}
		}()
		go func() {
			defer wg.Done()
			// Tras el quitar o antes: si va antes, no cambia nada y el quitar lo quita; si va después, vuelve.
			r := x.subir(admin, "/api/v1/apariencia/logo-login", logo)
			if r.status != http.StatusOK {
				t.Errorf("subir: %d %s", r.status, r.crudo)
			}
		}()
		wg.Wait()
		// Lo vigente siempre se puede servir.
		x.reloj = x.reloj.Add(apariencia.VigenciaCache + time.Second)
		p := x.esperar(x.api(persona{}, http.MethodGet, rutaPublica, nil), http.StatusOK).cuerpo
		if ruta, ok := p["logoLogin"].(string); ok {
			r := x.peticion(persona{}, http.MethodGet, ruta, nil, nil)
			if r.status != http.StatusOK || !bytes.Equal([]byte(r.crudo), logo) {
				t.Fatalf("vuelta %d: el logo vigente %s no se sirve (%d)", i, ruta, r.status)
			}
		}
		// Si hubo logo, en el almacén queda exactamente ese; si no, ninguno.
		obj := x.objetos()
		if _, hay := p["logoLogin"].(string); (hay && len(obj) != 1) || (!hay && len(obj) != 0) {
			t.Fatalf("vuelta %d: logo %v, objetos %v", i, p["logoLogin"], obj)
		}
		// Para la siguiente vuelta, sin logo.
		v = x.esperar(x.api(admin, http.MethodGet, rutaPanel, nil), http.StatusOK).cuerpo
		x.esperar(x.api(admin, http.MethodPost, "/api/v1/apariencia/logo-login/quitar", map[string]any{"version": v["version"]}), http.StatusOK)
	}
}

// Una lectura pública que empezó antes de un cambio no le pasa la fila vieja a una que empieza
// después (singleflight por generación): la segunda ve el cambio y lo deja en la caché.
func TestAparienciaLecturaEnVueloNoDejaLaFilaVieja(t *testing.T) {
	x := nuevoEntorno(t)
	admin := x.persona([]int64{1}, "admin")
	var llamadas atomic.Int32
	enVuelo, soltar := make(chan struct{}), make(chan struct{})
	disco, err := adjuntos.NuevoDisco(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	m := apariencia.Nuevo(apariencia.Config{Almacen: disco, Reloj: func() time.Time { return x.reloj }, DespuesDeLeerFila: func() {
		if llamadas.Add(1) == 1 { // la primera lectura ya leyó la fila vieja y se queda en vuelo
			close(enVuelo)
			<-soltar
		}
	}})
	h, _ := servidor.Nuevo(servidor.Deps{BD: x.bd, Log: slog.New(slog.NewTextHandler(io.Discard, nil)), Version: "prueba", Identidad: ident, Modulos: []func(huma.API){m.Registrar}})
	x.h = h
	tema := func(p map[string]any) any { pal, _ := p["paleta"].(map[string]any); return pal["color"] }

	primera := make(chan map[string]any, 1)
	go func() {
		p, _, err := m.LeerPublica(x.ctx)
		if err != nil {
			t.Error(err)
		}
		b, _ := json.Marshal(p)
		var mp map[string]any
		_ = json.Unmarshal(b, &mp)
		primera <- mp
	}()
	<-enVuelo
	// El cambio se confirma (y sube la generación) con la primera lectura todavía en vuelo.
	x.esperar(x.api(admin, http.MethodPut, rutaPanel, guardar(1, "violeta", "sistema", "Iris", "")), http.StatusOK)

	segunda := make(chan map[string]any, 1)
	go func() {
		segunda <- x.esperar(x.api(persona{}, http.MethodGet, rutaPublica, nil), http.StatusOK).cuerpo
	}()
	select {
	case p := <-segunda:
		if tema(p) != "violeta" {
			t.Fatalf("la lectura posterior al cambio trajo %v", tema(p))
		}
	case <-time.After(10 * time.Second):
		close(soltar)
		t.Fatal("la lectura posterior al cambio se unió a la que estaba en vuelo")
	}
	close(soltar)
	if p := <-primera; tema(p) != "indigo" {
		t.Fatalf("la primera leyó antes del cambio: %v", tema(p))
	}
	// La caché quedó con la fila nueva (la vieja, de otra generación, no se guarda).
	if p := x.esperar(x.api(persona{}, http.MethodGet, rutaPublica, nil), http.StatusOK).cuerpo; tema(p) != "violeta" {
		t.Fatalf("la caché quedó con %v", tema(p))
	}
}

func TestAparienciaPermisosYAlcance(t *testing.T) {
	x := nuevoEntorno(t)
	// Sin sesión: el panel no; la pública sí (la probó la otra prueba).
	x.esperar(x.api(persona{}, http.MethodGet, rutaPanel, nil), http.StatusUnauthorized)
	x.esperar(x.api(persona{}, http.MethodPut, rutaPanel, guardar(1, "azul", "claro", "X", "")), http.StatusUnauthorized)

	// Solo ver: lee, pero no guarda, ni sube, ni quita, ni restablece.
	todas := "empresas.todas"
	lector := x.conPermisos([]int64{1}, "apariencia.ver", todas)
	x.esperar(x.api(lector, http.MethodGet, rutaPanel, nil), http.StatusOK)
	x.esperar(x.api(lector, http.MethodPut, rutaPanel, guardar(1, "azul", "claro", "X", "")), http.StatusForbidden)
	x.esperar(x.subir(lector, "/api/v1/apariencia/logo-login", pngDe(t, 4, 4)), http.StatusForbidden)
	x.esperar(x.api(lector, http.MethodPost, "/api/v1/apariencia/fondo-login/quitar", map[string]any{"version": 1}), http.StatusForbidden)
	x.esperar(x.api(lector, http.MethodPost, "/api/v1/apariencia/restablecer", map[string]any{"version": 1}), http.StatusForbidden)

	// Con el permiso pero limitado a una empresa: es de la instalación, 403.
	limitado := x.conPermisos([]int64{1}, "apariencia.ver", "apariencia.editar")
	x.esperar(x.api(limitado, http.MethodGet, rutaPanel, nil), http.StatusForbidden)
	x.esperar(x.api(limitado, http.MethodPut, rutaPanel, guardar(1, "azul", "claro", "X", "")), http.StatusForbidden)

	// Editar no da subir el logo.
	editor := x.conPermisos([]int64{1}, "apariencia.editar", todas)
	x.esperar(x.api(editor, http.MethodPut, rutaPanel, guardar(1, "azul", "claro", "X", "")), http.StatusOK)
	x.esperar(x.subir(editor, "/api/v1/apariencia/logo-login", pngDe(t, 4, 4)), http.StatusForbidden)
}

func TestAparienciaCachePublica(t *testing.T) {
	x := nuevoEntorno(t)
	admin := x.persona([]int64{1}, "admin")
	antes := x.m.LecturasEnBase()
	for range 5 {
		x.esperar(x.api(persona{}, http.MethodGet, rutaPublica, nil), http.StatusOK)
	}
	if n := x.m.LecturasEnBase() - antes; n != 1 {
		t.Fatalf("5 lecturas públicas fueron %d veces a la base", n)
	}
	// Un cambio la renueva en este proceso: la siguiente lectura ya lo trae.
	x.esperar(x.api(admin, http.MethodPut, rutaPanel, guardar(1, "pizarra", "claro", "Iris", "")), http.StatusOK)
	p := x.esperar(x.api(persona{}, http.MethodGet, rutaPublica, nil), http.StatusOK).cuerpo
	if paleta, _ := p["paleta"].(map[string]any); paleta["color"] != "pizarra" {
		t.Fatalf("la caché no se renovó: %v", p)
	}
	// Y vence sola.
	x.reloj = x.reloj.Add(apariencia.VigenciaCache + time.Second)
	antes = x.m.LecturasEnBase()
	x.esperar(x.api(persona{}, http.MethodGet, rutaPublica, nil), http.StatusOK)
	if x.m.LecturasEnBase()-antes != 1 {
		t.Fatal("la caché no venció")
	}
}
