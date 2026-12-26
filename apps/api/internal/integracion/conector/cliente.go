package conector

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
)

// Cliente HTTP genérico hacia la API REST de un conector (Argos, Horus): base + /api/v1,
// timeout por llamada, reintentos con espera exponencial en las lecturas idempotentes ante
// fallas de red, 429 y 5xx, sin seguir redirecciones, y los errores problem+json del otro lado
// como *ErrorRemoto. El token nunca aparece en errores ni logs. Cada conector arma encima sus
// llamadas (argos.Cliente, horus.Cliente).

// Remoto identifica al otro sistema en los códigos y mensajes de error.
type Remoto struct {
	// Codigo es el prefijo de los códigos de problema: argos → argos_no_disponible.
	Codigo string
	// Nombre para los mensajes: «Argos», «Horus».
	Nombre string
	// VariableRedes es la variable de entorno con sus redes internas permitidas.
	VariableRedes string
	// VariableOrigenes es la variable de entorno con los orígenes de sus enlaces de conexión.
	VariableOrigenes string
}

// Cliente llama a la API de un conector.
type Cliente struct {
	remoto    Remoto
	base      string
	token     string
	http      *http.Client
	timeout   time.Duration
	intentos  int
	espera    time.Duration
	userAgent string
	// cabeceras extra de cada petición (p. ej. la empresa activa en Argos).
	cabeceras map[string]string
	// al2xx se llama una vez (avisado, compartido con las copias) con la primera respuesta 2xx:
	// confirma una reconexión pendiente (reconexion.go).
	al2xx   func(context.Context)
	avisado *atomic.Bool
}

// ConCabecera devuelve una copia del cliente que agrega esa cabecera a cada petición (el
// original no cambia).
func (c *Cliente) ConCabecera(nombre, valor string) *Cliente {
	copia := *c
	copia.cabeceras = make(map[string]string, len(c.cabeceras)+1)
	for k, v := range c.cabeceras {
		copia.cabeceras[k] = v
	}
	copia.cabeceras[nombre] = valor
	return &copia
}

// OpcionesCliente configuran el cliente.
type OpcionesCliente struct {
	HTTP      *http.Client
	Timeout   time.Duration
	Intentos  int
	Espera    time.Duration
	UserAgent string
}

// NuevoCliente: base es el origen del otro sistema (https://argos.isp.gt, sin /api/v1); token,
// su credencial (atk_…, hf_pat_…; vacío en el canje).
func NuevoCliente(r Remoto, base, token string, op OpcionesCliente) *Cliente {
	if op.HTTP == nil {
		op.HTTP = http.DefaultClient
	}
	if op.Timeout <= 0 {
		op.Timeout = 5 * time.Second
	}
	if op.Intentos <= 0 {
		op.Intentos = 3
	}
	if op.Espera <= 0 {
		op.Espera = 200 * time.Millisecond
	}
	if op.UserAgent == "" {
		op.UserAgent = "Iris"
	}
	return &Cliente{
		remoto: r, base: strings.TrimRight(base, "/"), token: token, http: op.HTTP, timeout: op.Timeout,
		intentos: op.Intentos, espera: op.Espera, userAgent: op.UserAgent,
	}
}

// ErrorRemoto es una respuesta de error del otro sistema (problem+json) o una falla de red
// (Status 0).
type ErrorRemoto struct {
	Remoto  Remoto
	Status  int
	Tipo    string
	Titulo  string
	Detalle string
	// Codigo: el `code` del problem+json o, si no vino, el último segmento de `type`
	// (urn:argosisp:problema:actor_sin_vinculo → actor_sin_vinculo). Vacío si no es un código simple.
	Codigo string
	// ProblemJSON: la respuesta vino como application/problem+json (no el HTML de un proxy).
	ProblemJSON bool
	// HTML: la respuesta vino como text/html (la página de un panel web o de un proxy, no la API).
	HTML bool
	// Ilegible: el otro sistema respondió 2xx pero Iris no pudo decodificar el cuerpo (cambió un
	// tipo o la forma). Va con Status 502, así que Caido() da verdadero; quien no deba tratarlo como
	// una caída lo distingue con EsIlegible.
	Ilegible bool
	// Campos: errors[].field (o location / campo) del problem+json, sin el prefijo body. (máx. 20).
	Campos []string
	// Reglas: errors[].rule del problem+json (futuro, fecha…), solo las que son un código simple
	// (máx. 20; no van en paralelo a Campos).
	Reglas []string
	// Extensiones: los miembros de extensión del problem+json (RFC 9457), de primer nivel o dentro
	// de `extensions`, solo los que son un número o un código simple (máx. 20). Ej.:
	// aprovisionamiento_id e iniciado_por del 409 aprovisionamiento_en_curso (0.14.3 §12.2).
	Extensiones map[string]string
	// EquipoActual: `actual { rol, serie, mac }` del 409 equipo_cliente_distinto (contrato 0.16.0
	// §14.3), de primer nivel o dentro de `extensions`. Solo identificadores (serie y MAC con letras,
	// dígitos y `:._-`, hasta 64): nunca texto libre ni la clave. nil si no vino o no se entiende.
	EquipoActual *EquipoActual
	// Servidor: `extensions.servidor { estado, motivo }` del 503 servidor_no_disponible (contrato 0.20.0
	// §16.7), solo sus dos códigos simples. nil si no vino.
	Servidor *ServidorProblema

	reintentarEn time.Duration
	causa        error
}

// NuevoErrorRemoto arma un error del otro sistema (respuestas ilegibles, listas demasiado largas).
func NuevoErrorRemoto(r Remoto, status int, titulo string, causa error) *ErrorRemoto {
	return &ErrorRemoto{Remoto: r, Status: status, Titulo: titulo, causa: causa}
}

func (e *ErrorRemoto) Error() string {
	prefijo := e.Remoto.Codigo
	if prefijo == "" {
		prefijo = "conector"
	}
	if e.Status == 0 {
		return prefijo + ": sin respuesta: " + e.causa.Error()
	}
	msg := fmt.Sprintf("%s: %d", prefijo, e.Status)
	if e.Tipo != "" {
		msg += " " + e.Tipo
	}
	if e.Detalle != "" {
		msg += ": " + e.Detalle
	}
	return msg
}

func (e *ErrorRemoto) Unwrap() error { return e.causa }

// ReintentarEn es el Retry-After (en segundos) de la respuesta; 0 si no vino.
func (e *ErrorRemoto) ReintentarEn() time.Duration { return e.reintentarEn }

// Caido indica que el otro sistema no respondió o respondió con una falla temporal.
func (e *ErrorRemoto) Caido() bool {
	if e.Bloqueado() {
		return false
	}
	return e.Status == 0 || e.Status == http.StatusTooManyRequests || e.Status >= 500
}

// Bloqueado indica que no se llegó a conectar porque el destino es una red interna (red.go).
func (e *ErrorRemoto) Bloqueado() bool {
	return e.Status == 0 && errors.Is(e.causa, ErrDestinoBloqueado)
}

// EsCaido indica si err es una falla temporal del otro sistema.
func EsCaido(err error) bool {
	var er *ErrorRemoto
	return errors.As(err, &er) && er.Caido()
}

// EsIlegible indica que el otro sistema respondió 2xx con un cuerpo que Iris no pudo decodificar:
// no es una caída del otro sistema, es un desajuste de contrato.
func EsIlegible(err error) bool {
	var er *ErrorRemoto
	return errors.As(err, &er) && er.Ilegible
}

// EsNoEncontrado indica si el otro sistema respondió 404.
func EsNoEncontrado(err error) bool {
	var er *ErrorRemoto
	return errors.As(err, &er) && er.Status == http.StatusNotFound
}

// EsNoEncontradoConfirmado: un 404 que el otro sistema firmó como «no existe»: problem+json con
// type …no_encontrado (o …not_found). Para decisiones irreversibles (una lápida): un 404 HTML de
// un proxy o una ruta inexistente no cuentan.
func EsNoEncontradoConfirmado(err error) bool {
	var er *ErrorRemoto
	if !errors.As(err, &er) || er.Status != http.StatusNotFound || !er.ProblemJSON {
		return false
	}
	t := strings.TrimSpace(er.Tipo)
	if i := strings.LastIndexAny(t, ":/"); i >= 0 {
		t = t[i+1:]
	}
	return t == "no_encontrado" || t == "not_found"
}

// EsBloqueado indica si la llamada se cortó por la protección contra SSRF.
func EsBloqueado(err error) bool {
	var er *ErrorRemoto
	return errors.As(err, &er) && er.Bloqueado()
}

// Problema traduce un error del otro sistema al problema que ve el cliente de Iris (con
// <codigo> = argos, horus):
//
//   - destino en una red interna → 422 destino_no_permitido;
//   - 404 → 404 no_encontrado;
//   - 401/403 → 502 <codigo>_sin_permiso (el token del conector es inválido o le falta un permiso);
//   - red, timeout, 429 o 5xx → 503 <codigo>_no_disponible;
//   - otro 4xx → 502 <codigo>_rechazo con un resumen (status y tipo), nunca el detail crudo: lo
//     que responda el destino no llega tal cual a quien escribió la URL (SSRF). El detail queda
//     en el log.
//
// Cualquier otro error pasa tal cual.
func Problema(err error) error {
	var er *ErrorRemoto
	if !errors.As(err, &er) {
		return err
	}
	r := er.Remoto
	switch {
	case er.Bloqueado():
		return nucleo.ReglaNegocio("destino_no_permitido",
			"La URL de "+r.Nombre+" resuelve a una red interna; si es intencional, agrégala a "+r.VariableRedes)
	case er.Status == http.StatusNotFound:
		return nucleo.NoEncontrado("No existe en " + r.Nombre)
	case er.Status == http.StatusUnauthorized || er.Status == http.StatusForbidden:
		return nucleo.NuevoProblema(http.StatusBadGateway, r.Codigo+"_sin_permiso", r.Nombre+" rechazó la credencial",
			"El token del conector no es válido o le falta un permiso en "+r.Nombre+" ("+strconv.Itoa(er.Status)+")")
	case er.Caido():
		return nucleo.NuevoProblema(http.StatusServiceUnavailable, r.Codigo+"_no_disponible", r.Nombre+" no disponible",
			r.Nombre+" no respondió; vuelve a intentar en unos minutos")
	}
	slog.Warn("conector: el otro sistema rechazó la petición", "sistema", r.Codigo, "status", er.Status, "tipo", er.Tipo, "detalle", er.Detalle)
	return Rechazo(r, r.Nombre+" respondió HTTP "+strconv.Itoa(er.Status)+tipoVisible(er.Tipo))
}

// Rechazo es el 502 <codigo>_rechazo con un detalle propio (sin texto del otro sistema).
func Rechazo(r Remoto, detalle string) *nucleo.Problema {
	return nucleo.NuevoProblema(http.StatusBadGateway, r.Codigo+"_rechazo", r.Nombre+" rechazó la petición", detalle)
}

// tipoSeguro: un type de problem+json corto y sin texto libre (urn:argos:codigo_invalido).
var tipoSeguro = regexp.MustCompile(`^[A-Za-z0-9:._/-]{1,80}$`)

func tipoVisible(tipo string) string {
	if tipoSeguro.MatchString(tipo) {
		return " (" + tipo + ")"
	}
	return ""
}

func reintentable(err error) (bool, time.Duration) {
	var er *ErrorRemoto
	if !errors.As(err, &er) {
		return false, 0
	}
	if er.Caido() {
		return true, er.reintentarEn
	}
	return false, 0
}

const maxRespuesta = 4 << 20

// Base es el origen al que llama el cliente (sin /api/v1 ni barra final). No lleva credenciales:
// sirve para explicar al administrador a qué dirección se llamó.
func (c *Cliente) Base() string { return c.base }

type claveUnIntento struct{}

// UnIntento marca un contexto para que Pedir no reintente: para lecturas en vivo que alguien espera
// con un plazo corto (si el otro sistema está degradado, no se le insiste).
func UnIntento(ctx context.Context) context.Context {
	return context.WithValue(ctx, claveUnIntento{}, true)
}

// Pedir hace la llamada a base + /api/v1 + ruta; con idempotente=true reintenta según las
// opciones. destino recibe el JSON normalizado (Decodificar); nil = se descarta el cuerpo.
func (c *Cliente) Pedir(ctx context.Context, metodo, ruta string, consulta url.Values, cuerpo any, idempotente bool, destino any) error {
	intentos := 1
	if idempotente && ctx.Value(claveUnIntento{}) == nil {
		intentos = c.intentos
	}
	espera := c.espera
	for i := 1; ; i++ {
		err := c.una(ctx, metodo, ruta, consulta, cuerpo, destino, "")
		if err == nil {
			return nil
		}
		otra, sugerida := reintentable(err)
		if !otra || i >= intentos || ctx.Err() != nil {
			return err
		}
		pausa := espera
		if sugerida > 0 {
			pausa = min(sugerida, 5*time.Second)
		}
		select {
		case <-ctx.Done():
			return err
		case <-time.After(pausa):
		}
		espera *= 2
	}
}

// Escribir hace una llamada que cambia estado en el otro sistema con `Idempotency-Key: clave`
// (contratos/argosisp.md §0) y un solo intento: los reintentos los hace la cola de pendientes
// (internal/integracion/pendientes) con la espera del contrato. destino recibe el JSON
// normalizado (nil = se descarta).
func (c *Cliente) Escribir(ctx context.Context, metodo, ruta string, cuerpo any, clave string, destino any) error {
	if clave == "" {
		return errors.New("conector: una escritura necesita Idempotency-Key")
	}
	return c.una(ctx, metodo, ruta, nil, cuerpo, destino, clave)
}

// Archivo es el archivo de una escritura multipart/form-data.
type Archivo struct {
	Campo  string
	Nombre string
	Mime   string
	Datos  []byte
}

// EscribirMultipart es Escribir con un cuerpo multipart/form-data (campos de texto y un archivo),
// p. ej. POST /comprobantes de Argos (contrato §7.2). Un solo intento, con Idempotency-Key.
func (c *Cliente) EscribirMultipart(ctx context.Context, ruta string, campos map[string]string, archivo Archivo, clave string, destino any) error {
	if clave == "" {
		return errors.New("conector: una escritura necesita Idempotency-Key")
	}
	var b bytes.Buffer
	mw := multipart.NewWriter(&b)
	nombres := make([]string, 0, len(campos))
	for k := range campos {
		nombres = append(nombres, k)
	}
	slices.Sort(nombres)
	for _, k := range nombres {
		if err := mw.WriteField(k, campos[k]); err != nil {
			return err
		}
	}
	h := textproto.MIMEHeader{}
	h.Set("Content-Disposition", fmt.Sprintf(`form-data; name=%q; filename=%q`, archivo.Campo, archivo.Nombre))
	h.Set("Content-Type", archivo.Mime)
	part, err := mw.CreatePart(h)
	if err != nil {
		return err
	}
	if _, err := part.Write(archivo.Datos); err != nil {
		return err
	}
	if err := mw.Close(); err != nil {
		return err
	}
	return c.unaCuerpo(ctx, http.MethodPost, ruta, nil, &b, mw.FormDataContentType(), destino, clave)
}

// Parte es una parte de un multipart/form-data: sin Nombre es un campo de texto; con Nombre, un
// archivo (Mime obligatorio). Una parte de texto con Mime (p. ej. application/json) lo declara.
type Parte struct {
	Campo  string
	Nombre string
	Mime   string
	Datos  []byte
}

// EscribirPartes es EscribirMultipart con varias partes en el orden dado (contrato 0.10.0 §3.4:
// A39 y A41 mandan los datos y el frente y el reverso del documento). Un solo intento, con
// Idempotency-Key; la huella de Argos son las partes en orden, sin el boundary.
func (c *Cliente) EscribirPartes(ctx context.Context, ruta string, partes []Parte, clave string, destino any) error {
	if clave == "" {
		return errors.New("conector: una escritura necesita Idempotency-Key")
	}
	var b bytes.Buffer
	mw := multipart.NewWriter(&b)
	for _, p := range partes {
		h := textproto.MIMEHeader{}
		if p.Nombre != "" {
			h.Set("Content-Disposition", fmt.Sprintf(`form-data; name=%q; filename=%q`, p.Campo, p.Nombre))
		} else {
			h.Set("Content-Disposition", fmt.Sprintf(`form-data; name=%q`, p.Campo))
		}
		if p.Mime != "" {
			h.Set("Content-Type", p.Mime)
		}
		w, err := mw.CreatePart(h)
		if err != nil {
			return err
		}
		if _, err := w.Write(p.Datos); err != nil {
			return err
		}
	}
	if err := mw.Close(); err != nil {
		return err
	}
	return c.unaCuerpo(ctx, http.MethodPost, ruta, nil, &b, mw.FormDataContentType(), destino, clave)
}

func (c *Cliente) una(ctx context.Context, metodo, ruta string, consulta url.Values, cuerpo any, destino any, clave string) error {
	var lector io.Reader
	tipo := ""
	if cuerpo != nil {
		b, err := json.Marshal(cuerpo)
		if err != nil {
			return err
		}
		lector, tipo = bytes.NewReader(b), "application/json"
	}
	return c.unaCuerpo(ctx, metodo, ruta, consulta, lector, tipo, destino, clave)
}

func (c *Cliente) unaCuerpo(ctx context.Context, metodo, ruta string, consulta url.Values, lector io.Reader, tipo string, destino any, clave string) error {
	ctx, cancelar := context.WithTimeout(ctx, c.timeout)
	defer cancelar()
	u := c.base + "/api/v1" + ruta
	if len(consulta) > 0 {
		u += "?" + consulta.Encode()
	}
	req, err := http.NewRequestWithContext(ctx, metodo, u, lector)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json, application/problem+json")
	req.Header.Set("User-Agent", c.userAgent)
	if tipo != "" {
		req.Header.Set("Content-Type", tipo)
	}
	if c.token != "" {
		req.Header.Set("Authorization", "Bearer "+c.token)
	}
	if clave != "" {
		req.Header.Set("Idempotency-Key", clave)
	}
	if id := contexto.RequestIDDe(ctx); id != "" {
		req.Header.Set("X-Request-Id", id)
	}
	for k, v := range c.cabeceras {
		req.Header.Set(k, v)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return &ErrorRemoto{Remoto: c.remoto, causa: limpiarErrorURL(err)}
	}
	defer func() { _ = resp.Body.Close() }()
	anotarTLS(ctx, req.URL.Hostname(), resp)
	crudo, err := io.ReadAll(io.LimitReader(resp.Body, maxRespuesta))
	if err != nil {
		return &ErrorRemoto{Remoto: c.remoto, causa: err}
	}
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		return c.errorDeRespuesta(resp, crudo)
	}
	if c.al2xx != nil && c.avisado.CompareAndSwap(false, true) {
		c.al2xx(context.WithoutCancel(ctx))
	}
	if c, ok := destino.(*Crudo); ok {
		// Cuerpo tal cual (sin decodificar: un 2xx con un cuerpo raro no es un error).
		*c = append((*c)[:0], crudo...)
		return nil
	}
	if destino == nil || len(bytes.TrimSpace(crudo)) == 0 {
		return nil
	}
	if err := Decodificar(crudo, destino); err != nil {
		return &ErrorRemoto{Remoto: c.remoto, Status: http.StatusBadGateway, Titulo: "Respuesta ilegible", Ilegible: true, causa: err}
	}
	return nil
}

// limpiarErrorURL quita la URL completa del error (puede llevar la consulta del usuario).
func limpiarErrorURL(err error) error {
	var ue *url.Error
	if errors.As(err, &ue) {
		return fmt.Errorf("%s: %w", ue.Op, ue.Err)
	}
	return err
}

func (c *Cliente) errorDeRespuesta(resp *http.Response, crudo []byte) *ErrorRemoto {
	e := &ErrorRemoto{Remoto: c.remoto, Status: resp.StatusCode, causa: errors.New(resp.Status)}
	var p struct {
		Type   string `json:"type"`
		Title  string `json:"title"`
		Detail string `json:"detail"`
		Code   string `json:"code"`
		Errors []struct {
			Field    string `json:"field"`
			Location string `json:"location"`
			Campo    string `json:"campo"`
			Rule     string `json:"rule"`
		} `json:"errors"`
	}
	if json.Unmarshal(crudo, &p) == nil {
		e.Tipo, e.Titulo, e.Detalle = p.Type, p.Title, p.Detail
		e.Codigo = codigoDeProblema(p.Code, p.Type)
		e.Extensiones = extensionesDe(crudo)
		e.EquipoActual = equipoActualDe(crudo)
		e.Servidor = servidorProblemaDe(crudo)
		for i, f := range p.Errors {
			if i >= 20 {
				break
			}
			campo := f.Field
			if campo == "" {
				campo = f.Location
			}
			if campo == "" {
				campo = f.Campo
			}
			if campo = strings.TrimPrefix(strings.TrimSpace(campo), "body."); campo != "" && len(campo) <= 100 {
				e.Campos = append(e.Campos, campo)
			}
			if regla := strings.TrimSpace(f.Rule); codigoSimple.MatchString(regla) {
				e.Reglas = append(e.Reglas, regla)
			}
		}
	}
	if mt, _, err := mime.ParseMediaType(resp.Header.Get("Content-Type")); err == nil && mt == "application/problem+json" {
		e.ProblemJSON = true
	} else if err == nil && (mt == "text/html" || mt == "application/xhtml+xml") {
		e.HTML = true
	}
	if len(e.Detalle) > 500 {
		e.Detalle = e.Detalle[:500]
	}
	if v := resp.Header.Get("Retry-After"); v != "" {
		if s, err := strconv.Atoi(v); err == nil && s >= 0 {
			e.reintentarEn = time.Duration(s) * time.Second
		}
	}
	return e
}

// miembrosProblema: los miembros propios de RFC 9457 y de Argos, que no son extensiones.
var miembrosProblema = map[string]bool{"type": true, "title": true, "status": true, "detail": true, "instance": true,
	"code": true, "errors": true, "extensions": true}

// extensionesDe: los miembros de extensión escalares del problem+json (número o código simple). Los
// de `extensions` mandan sobre los de primer nivel. Nada de texto libre: no pueden traer datos del
// equipo ni credenciales.
func extensionesDe(crudo []byte) map[string]string {
	var todo map[string]json.RawMessage
	if json.Unmarshal(crudo, &todo) != nil {
		return nil
	}
	out := map[string]string{}
	agregar := func(m map[string]json.RawMessage, pisar bool) {
		for k, v := range m {
			if miembrosProblema[k] || !codigoSimple.MatchString(k) || len(out) >= 20 {
				continue
			}
			if _, ya := out[k]; ya && !pisar {
				continue
			}
			var n json.Number
			var s string
			switch {
			case json.Unmarshal(v, &n) == nil:
				if _, err := strconv.ParseInt(n.String(), 10, 64); err == nil {
					out[k] = n.String()
				}
			case json.Unmarshal(v, &s) == nil && codigoSimple.MatchString(s):
				out[k] = s
			}
		}
	}
	agregar(todo, false)
	if crudoExt, ok := todo["extensions"]; ok {
		var ext map[string]json.RawMessage
		if json.Unmarshal(crudoExt, &ext) == nil {
			agregar(ext, true)
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// ServidorProblema: por qué un servidor del directorio no dejó leer (0.20.0 §16.7).
type ServidorProblema struct {
	Estado string
	Motivo string
}

// servidorProblemaDe lee `servidor` de `extensions`; un valor que no es un código simple queda vacío.
func servidorProblemaDe(crudo []byte) *ServidorProblema {
	var todo struct {
		Extensions struct {
			Servidor *struct {
				Estado *string `json:"estado"`
				Motivo *string `json:"motivo"`
			} `json:"servidor"`
		} `json:"extensions"`
	}
	if json.Unmarshal(crudo, &todo) != nil || todo.Extensions.Servidor == nil {
		return nil
	}
	codigo := func(s *string) string {
		if s == nil || !codigoSimple.MatchString(*s) {
			return ""
		}
		return *s
	}
	return &ServidorProblema{Estado: codigo(todo.Extensions.Servidor.Estado), Motivo: codigo(todo.Extensions.Servidor.Motivo)}
}

// EquipoActual es el aparato que Argos tiene hoy en un rol del servicio (0.16.0 §14.3).
type EquipoActual struct {
	Rol   string `json:"rol"`
	Serie string `json:"serie,omitempty"`
	MAC   string `json:"mac,omitempty"`
}

// identificadorEquipo: una serie o una MAC (sin espacios ni texto libre).
var identificadorEquipo = regexp.MustCompile(`^[A-Za-z0-9:._-]{1,64}$`)

// equipoActualDe lee `actual` (en `extensions` o de primer nivel). Un valor que no es un
// identificador se descarta; sin rol o sin serie ni MAC, nil.
func equipoActualDe(crudo []byte) *EquipoActual {
	var todo struct {
		Actual     json.RawMessage `json:"actual"`
		Extensions struct {
			Actual json.RawMessage `json:"actual"`
		} `json:"extensions"`
	}
	if json.Unmarshal(crudo, &todo) != nil {
		return nil
	}
	fuente := todo.Extensions.Actual
	if len(fuente) == 0 {
		fuente = todo.Actual
	}
	var a struct {
		Rol   *string `json:"rol"`
		Serie *string `json:"serie"`
		MAC   *string `json:"mac"`
	}
	if len(fuente) == 0 || json.Unmarshal(fuente, &a) != nil || a.Rol == nil || !codigoSimple.MatchString(*a.Rol) {
		return nil
	}
	out := &EquipoActual{Rol: *a.Rol}
	if a.Serie != nil && identificadorEquipo.MatchString(*a.Serie) {
		out.Serie = *a.Serie
	}
	if a.MAC != nil && identificadorEquipo.MatchString(*a.MAC) {
		out.MAC = *a.MAC
	}
	if out.Serie == "" && out.MAC == "" {
		return nil
	}
	return out
}

// codigoSimple: un código de error corto y sin texto libre (actor_sin_vinculo).
var codigoSimple = regexp.MustCompile(`^[a-z0-9_]{1,60}$`)

// codigoDeProblema: el `code` del problem+json o el último segmento de su `type`.
func codigoDeProblema(code, tipo string) string {
	if c := strings.TrimSpace(code); codigoSimple.MatchString(c) {
		return c
	}
	t := strings.TrimSpace(tipo)
	if i := strings.LastIndexAny(t, ":/#"); i >= 0 {
		t = t[i+1:]
	}
	if codigoSimple.MatchString(t) {
		return t
	}
	return ""
}

// Listas ----------------------------------------------------------------------------------

// Pagina es una página de una lista del otro sistema.
type Pagina[T any] struct {
	Data       []T
	NextCursor string
}

// ListaDe pide una página: el otro sistema puede responder un arreglo o { data, nextCursor }.
func ListaDe[T any](ctx context.Context, c *Cliente, ruta string, v url.Values) (Pagina[T], error) {
	var l lista[T]
	if err := c.Pedir(ctx, http.MethodGet, ruta, v, nil, true, &l); err != nil {
		return Pagina[T]{}, err
	}
	return Pagina[T]{Data: l.data, NextCursor: l.next}, nil
}

// maxPaginas acota las listas completas (catálogos, servicios de un cliente).
const maxPaginas = 50

// Todas pide todas las páginas (de 200) hasta 50.
func Todas[T any](ctx context.Context, c *Cliente, ruta string, v url.Values) ([]T, error) {
	if v == nil {
		v = url.Values{}
	}
	v.Set("limit", "200")
	var salida []T
	for range maxPaginas {
		p, err := ListaDe[T](ctx, c, ruta, v)
		if err != nil {
			return nil, err
		}
		salida = append(salida, p.Data...)
		if p.NextCursor == "" {
			return salida, nil
		}
		v.Set("cursor", p.NextCursor)
	}
	return nil, NuevoErrorRemoto(c.remoto, http.StatusBadGateway, "Lista demasiado larga", fmt.Errorf("%w: más de 50 páginas en %s", ErrListaDemasiadoLarga, ruta))
}

// ErrListaDemasiadoLarga: Todas no terminó en maxPaginas. Reintentar no lo arregla (errors.Is).
var ErrListaDemasiadoLarga = errors.New("lista demasiado larga")

// Decodificación tolerante ---------------------------------------------------------------

// Decodificar normaliza el JSON (claves a snake_case) y lo lee en destino: el otro sistema
// puede responder en snake_case o camelCase.
func Decodificar(crudo []byte, destino any) error {
	dec := json.NewDecoder(bytes.NewReader(crudo))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return err
	}
	b, err := json.Marshal(normalizar(v))
	if err != nil {
		return err
	}
	return json.Unmarshal(b, destino)
}

func normalizar(v any) any {
	switch x := v.(type) {
	case map[string]any:
		salida := make(map[string]any, len(x))
		for k, interno := range x {
			salida[auditoria.SnakeCase(k)] = normalizar(interno)
		}
		return salida
	case []any:
		for i := range x {
			x[i] = normalizar(x[i])
		}
		return x
	}
	return v
}

// Crudo como destino de Pedir o Escribir recibe el cuerpo del 2xx tal cual, sin decodificar
// (la cola de pendientes lo guarda; ver pendientes.limpiarRespuesta).
type Crudo []byte

// Recurso lee un recurso que puede venir solo o como { data: {...} }:
// c.Pedir(…, &conector.Recurso{Destino: &v}).
type Recurso struct {
	Destino any
}

// UnmarshalJSON implementa json.Unmarshaler.
func (e *Recurso) UnmarshalJSON(b []byte) error {
	var obj map[string]json.RawMessage
	if json.Unmarshal(b, &obj) == nil {
		if data, ok := obj["data"]; ok && len(obj) <= 3 && bytes.HasPrefix(bytes.TrimSpace(data), []byte("{")) {
			return json.Unmarshal(data, e.Destino)
		}
	}
	return json.Unmarshal(b, e.Destino)
}

// lista lee una lista: un arreglo o { data: [...], next_cursor }.
type lista[T any] struct {
	data []T
	next string
}

// UnmarshalJSON implementa json.Unmarshaler.
func (l *lista[T]) UnmarshalJSON(b []byte) error {
	b = bytes.TrimSpace(b)
	if bytes.HasPrefix(b, []byte("[")) {
		return json.Unmarshal(b, &l.data)
	}
	var obj struct {
		Data       []T     `json:"data"`
		NextCursor *string `json:"next_cursor"`
	}
	if err := json.Unmarshal(b, &obj); err != nil {
		return err
	}
	l.data = obj.Data
	if obj.NextCursor != nil {
		l.next = *obj.NextCursor
	}
	return nil
}

// Numero acepta un número JSON o un texto numérico.
type Numero struct {
	valor *float64
}

// UnmarshalJSON implementa json.Unmarshaler.
func (n *Numero) UnmarshalJSON(b []byte) error {
	s := strings.Trim(strings.TrimSpace(string(b)), `"`)
	if s == "" || s == "null" {
		n.valor = nil
		return nil
	}
	f, err := strconv.ParseFloat(s, 64)
	if err != nil {
		return err
	}
	n.valor = &f
	return nil
}

// Float devuelve el valor (nil si no vino).
func (n *Numero) Float() *float64 {
	if n == nil {
		return nil
	}
	return n.valor
}

// Entero devuelve el valor como entero (nil si no vino o no es entero).
func (n *Numero) Entero() *int64 {
	f := n.Float()
	if f == nil || *f != float64(int64(*f)) {
		return nil
	}
	v := int64(*f)
	return &v
}

// Texto acepta un texto o un número JSON y lo guarda como texto (ids que pueden venir de las
// dos formas).
type Texto string

// UnmarshalJSON implementa json.Unmarshaler.
func (t *Texto) UnmarshalJSON(b []byte) error {
	b = bytes.TrimSpace(b)
	if string(b) == "null" {
		*t = ""
		return nil
	}
	var s string
	if json.Unmarshal(b, &s) == nil {
		*t = Texto(strings.TrimSpace(s))
		return nil
	}
	var n json.Number
	d := json.NewDecoder(bytes.NewReader(b))
	d.UseNumber()
	if err := d.Decode(&n); err != nil {
		return err
	}
	*t = Texto(n.String())
	return nil
}
