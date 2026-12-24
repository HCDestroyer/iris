package conector

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	conectorbd "github.com/HCDestroyer/iris/apps/api/internal/integracion/conector/bd"
)

// Tipos que expone la API de Iris (camelCase). El OpenAPI se genera de aquí.

// Conector con Argos u Horus. Nunca lleva el token ni el secreto del webhook.
type Conector struct {
	ID              int64      `json:"id"`
	Sistema         string     `json:"sistema" enum:"argosisp,horus"`
	BaseURL         string     `json:"baseUrl" doc:"Origen de la API del otro sistema (igual a apiUrl; se mantiene por compatibilidad)"`
	APIURL          string     `json:"apiUrl" doc:"Origen de la API del otro sistema, a la que Iris llama: el api de la vuelta (§1.4) o el origen del enlace (§1.3)"`
	PanelURL        *string    `json:"panelUrl" nullable:"true" doc:"Origen del panel del otro sistema que informó el canje (panel_url, Argos 0.4.0); null si no lo informó"`
	URLPublica      string     `json:"urlPublica" doc:"Origen del panel para los enlaces «Ver en Argos/Horus»: la configurada a mano, si no panelUrl y, si tampoco, la API (Argos anterior a 0.4.0)"`
	Origen          string     `json:"origen" enum:"enlace_remoto,enlace_local,autorizacion" doc:"enlace_remoto: el enlace lo generó el otro sistema y lo canjeó Iris; enlace_local: lo generó Iris y lo canjeó el otro; autorizacion: «Conectar con un botón» (Argos 0.4.0 §1.4)"`
	Estado          string     `json:"estado" enum:"apagado,activo"`
	RemotoID        *string    `json:"remotoId" nullable:"true" doc:"Id de la conexión en el otro sistema, si lo informó"`
	Empresas        []int64    `json:"empresas" doc:"Empresas de Argos que cubre el token (vacío si el otro sistema no lo informó)"`
	AlcanceGlobal   *bool      `json:"alcanceGlobal,omitempty" doc:"Lo que informó el canje de Argos (0.3.1): true = Iris ve también las empresas que se creen después en Argos; false = solo las de empresas (vacía = ninguna). Ausente si no lo informó (Argos anterior a 0.3.1, Horus o un enlace generado en Iris)"`
	WebhookURL      string     `json:"webhookUrl" doc:"URL a la que el otro sistema envía los webhooks"`
	ActivadoEn      *time.Time `json:"activadoEn" nullable:"true"`
	UltimoWebhookEn *time.Time `json:"ultimoWebhookEn" nullable:"true"`
	// Versión del otro sistema (Argos 0.5.0: version_argos y contrato del canje y de GET
	// /integraciones/iris/estado).
	VersionRemota       *string    `json:"versionRemota" nullable:"true" required:"false" doc:"Versión que informó el otro sistema (version_argos de Argos ≥ 1.6.0: \"1.6.0\"); null = no la informó (Argos anterior a 1.6.0) o aún no se consultó"`
	ContratoRemoto      *string    `json:"contratoRemoto" nullable:"true" required:"false" doc:"Contrato que el otro sistema dice tener registrado para Iris (\"0.5.0\"); null = no lo informó"`
	ContratoInformado   *string    `json:"contratoInformado" nullable:"true" required:"false" doc:"Contrato que Iris le informó y aceptó (en el canje o con PUT /integraciones/iris/contrato); null = todavía no (el worker lo reintenta)"`
	VersionConsultadaEn *time.Time `json:"versionConsultadaEn" nullable:"true" required:"false" doc:"Cuándo se intentó leer la versión por última vez (con éxito o no: ver versionEstado)"`
	VersionEstado       *string    `json:"versionEstado" nullable:"true" required:"false" enum:"ok,ruta_no_existe,sin_permiso,no_responde,error" doc:"Resultado de la última lectura de la versión (PUT …/contrato y GET …/estado). ok: Argos respondió; ruta_no_existe: la dirección no responde como la API de Argos (p. ej. es la del panel) o Argos es anterior a 1.6.0; sin_permiso: Argos rechazó el token (401/403); no_responde: sin respuesta, 429 o 5xx; error: otra respuesta. null = nunca se consultó"`
	VersionDetalle      *string    `json:"versionDetalle" nullable:"true" required:"false" doc:"Explicación en español del último resultado, con la URL base usada y el status HTTP (sin secretos). null = nunca se consultó"`
	Capacidades         []string   `json:"capacidades" required:"false" doc:"Lo que el otro sistema permite según su versión. inventario_por_tecnico: Argos ≥ 1.6.0 (contrato 0.5.0 §3.3: tecnico en consumos y comodatos, mi-bodega, traslados). Sin ella, el panel muestra «Argos < 1.6.0: inventario por técnico no disponible» y Iris sigue con bodega_id. aprobar_comprobantes: Argos informa contrato ≥ 0.7.0 (§7.7: una persona aprueba o rechaza boletas desde la conversación, y «Vincular mi usuario de Argos»). Sin ella, esas acciones responden 422 argos_sin_aprobacion"`
	Version             int32      `json:"version"`
	CreadoEn            time.Time  `json:"creadoEn"`
	ActualizadoEn       time.Time  `json:"actualizadoEn"`
	Eliminable          bool       `json:"eliminable" doc:"Solo en la lista: apagado y sin un activo que lo reemplace con la reconexión sin confirmar (POST …/eliminar respondería 200)"`
	EliminadoEn         *time.Time `json:"eliminadoEn,omitempty" required:"false" doc:"Cuándo se eliminó (borrado lógico); solo en la respuesta de eliminar: la lista nunca trae eliminados"`
}

// AConector arma el tipo de la API desde la fila.
func (n *Nucleo) AConector(f conectorbd.IntegracionConectore) Conector {
	empresas := f.Empresas
	if empresas == nil {
		empresas = []int64{}
	}
	return Conector{
		ID: f.ID, Sistema: f.Sistema, BaseURL: f.BaseUrl, APIURL: f.BaseUrl, PanelURL: f.PanelUrl, URLPublica: urlPublica(f), Origen: f.Origen, Estado: f.Estado,
		RemotoID: f.RemotoID, Empresas: empresas, AlcanceGlobal: f.AlcanceGlobal, WebhookURL: n.URLWebhook(f.Sistema, f.ID), ActivadoEn: f.ActivadoEn,
		UltimoWebhookEn: f.UltimoWebhookEn, Version: f.Version, CreadoEn: f.CreatedAt, ActualizadoEn: f.UpdatedAt,
		VersionRemota: f.VersionRemota, ContratoRemoto: f.ContratoRemoto, ContratoInformado: f.ContratoInformado,
		VersionConsultadaEn: f.VersionConsultadaEn, VersionEstado: f.VersionEstado, VersionDetalle: f.VersionDetalle, Capacidades: n.capacidadesDe(f), EliminadoEn: f.EliminadoEn,
	}
}

// capacidadesDe: las del sistema según la versión guardada (vacía si el sistema no las define).
func (n *Nucleo) capacidadesDe(f conectorbd.IntegracionConectore) []string {
	if c := n.sistema(f.Sistema); c != nil && c.s.Capacidades != nil {
		if caps := c.s.Capacidades(f.VersionRemota, ContratoAcordado(f.ContratoRemoto, f.ContratoInformado)); caps != nil {
			return caps
		}
	}
	return []string{}
}

// urlPublica es el origen del panel del otro sistema para «Ver en …»: la configurada a mano, la
// que informó el canje (panel_url, 0.4.0) o, para conectores anteriores, la de la API.
func urlPublica(f conectorbd.IntegracionConectore) string { return URLPublicaDe(f) }

// URLPublicaDe es el origen del panel del otro sistema (lo que entrega GET /integraciones/enlaces):
// la configurada a mano, la del canje (panel_url) o la de la API.
func URLPublicaDe(f conectorbd.IntegracionConectore) string {
	if f.UrlPublica != nil && *f.UrlPublica != "" {
		return *f.UrlPublica
	}
	if f.PanelUrl != nil && *f.PanelUrl != "" {
		return *f.PanelUrl
	}
	return f.BaseUrl
}

// URLWebhook es la URL a la que el sistema envía sus webhooks.
func (n *Nucleo) URLWebhook(sistema string, id int64) string {
	return fmt.Sprintf("%s/api/v1/integraciones/%s/webhook/%d", n.cfg.BaseURL, sistema, id)
}

// EntradaConectar es la entrada de integraciones.conectar (enlace del otro sistema).
type EntradaConectar struct {
	Enlace string `json:"enlace" minLength:"10" maxLength:"2000" auditoria:"sensible" doc:"Enlace de conexión generado en el otro sistema: https://<sistema>/conectar#<código> (15 min, un solo uso)"`
}

// EnlaceGenerado es el enlace que se pega en el otro sistema.
type EnlaceGenerado struct {
	Enlace   string    `json:"enlace" doc:"https://<iris>/conectar#<código>; se muestra una sola vez"`
	ExpiraEn time.Time `json:"expiraEn"`
}

// EntradaCanjear es lo que el otro sistema envía al canjear un enlace generado en Iris.
type EntradaCanjear struct {
	Codigo     string  `json:"codigo" minLength:"16" maxLength:"200" auditoria:"sensible" doc:"Código del enlace (lo que sigue a #)"`
	Sistema    string  `json:"sistema" enum:"argosisp,horus" doc:"Sistema que canjea; debe ser el de la ruta"`
	URL        string  `json:"url" minLength:"8" maxLength:"500" doc:"Origen del otro sistema (https://…), sin /api/v1"`
	Token      string  `json:"token" minLength:"12" maxLength:"500" doc:"Token del otro sistema para Iris: atk_… del usuario técnico «Iris» en Argos, hf_pat_… en Horus"`
	ConexionID string  `json:"conexionId,omitempty" maxLength:"100" doc:"Id de la conexión en el otro sistema"`
	Empresas   []int64 `json:"empresas,omitempty" maxItems:"1000" doc:"Empresas de Argos que cubre el token (solo Argos)"`
}

// ConexionCanjeada es la respuesta del canje: el otro sistema guarda la URL y el secreto del
// webhook.
type ConexionCanjeada struct {
	ConectorID     int64  `json:"conectorId"`
	Sistema        string `json:"sistema" enum:"iris"`
	WebhookURL     string `json:"webhookUrl" doc:"URL a la que el otro sistema envía los webhooks firmados"`
	WebhookSecreto string `json:"webhookSecreto" doc:"Secreto para HMAC-SHA256 de X-Webhook-Signature; solo se entrega aquí"`
	Estado         string `json:"estado" enum:"apagado" doc:"El conector queda apagado hasta que un administrador de Iris lo active"`
}

// EntradaCambioConector es la entrada de integraciones.activar / integraciones.desactivar.
type EntradaCambioConector struct {
	ID      int64  `json:"-"`
	Version int32  `json:"version" minimum:"1" doc:"Versión que leíste (409 si cambió)"`
	Motivo  string `json:"motivo,omitempty" maxLength:"500"`
}

// EntradaActivarConector es la entrada de integraciones.activar.
type EntradaActivarConector struct {
	ID      int64  `json:"-"`
	Version int32  `json:"version" minimum:"1" doc:"Versión que leíste (409 si cambió)"`
	Motivo  string `json:"motivo,omitempty" maxLength:"500"`
	// RevocarAnterior: al reemplazar el conector activo, su token entregado se revoca en el acto, sin
	// esperar la confirmación del otro sistema (contrato Iris ↔ ArgosISP 0.6.3; ante una filtración).
	RevocarAnterior bool `json:"revocarAnterior,omitempty" doc:"Al reemplazar el conector activo, revoca ya el token que Iris le entregó (si crees que se filtró). Por defecto false: con Argos, ese token sigue valiendo hasta que Argos use el token nuevo, o 24 h, para no cortar la integración"`
}

// EntradaURLPublica es la entrada de integraciones.configurar_url.
type EntradaURLPublica struct {
	ID         int64   `json:"-"`
	Version    int32   `json:"version" minimum:"1" doc:"Versión que leíste (409 si cambió)"`
	URLPublica *string `json:"urlPublica" nullable:"true" maxLength:"500" doc:"Origen de la interfaz del otro sistema (https://…); null = la URL base del conector"`
}

// EnlaceExterno es el origen de la interfaz de un sistema con conector activo.
type EnlaceExterno struct {
	ConectorID int64  `json:"conectorId"`
	URLPublica string `json:"urlPublica" doc:"Origen de la interfaz del sistema (https://…), sin barra final"`
}

// EnlacesExternos son los orígenes para los enlaces «Ver en Argos» / «Ver en Horus» del panel.
// Un sistema sin conector activo no aparece (no se muestra el enlace).
type EnlacesExternos struct {
	Argos *EnlaceExterno `json:"argosisp,omitempty" doc:"ArgosISP; ausente sin conector activo"`
	Horus *EnlaceExterno `json:"horus,omitempty" doc:"Horus Flow; ausente sin conector activo"`
}

// PeticionCanje es el cuerpo del canje en el otro sistema (contrato Argos ↔ Horus §1.4, al que
// remite §1.3 de los contratos de Iris): el origen de la API de Iris, el token iris_pat_ que Iris
// emite ahora para que el otro sistema la lea (§1.2) y el receptor de webhooks de Iris con el
// secreto que Iris generó.
type PeticionCanje struct {
	Codigo  string       `json:"codigo"`
	Sistema string       `json:"sistema"`
	BaseURL string       `json:"base_url"`
	Token   string       `json:"token"`
	Webhook WebhookCanje `json:"webhook"`
	// CodeVerifier: solo en el canje de un código nacido en «Conectar con un botón» (§1.4).
	CodeVerifier string `json:"code_verifier,omitempty"`
	// Contrato: la versión del contrato que habla Iris (Argos 0.5.0 §3.3); vacío = no se manda.
	Contrato string `json:"contrato,omitempty"`
	// ReceptorArgos (contrato Iris ↔ ArgosISP 0.6.2): esta versión de Iris guarda el receptor que
	// devuelve el canje (y rechaza uno sin él), así que va siempre true; nil = no se manda (Horus).
	ReceptorArgos *bool `json:"receptor_argos,omitempty"`
	// TokenPortal (contrato Iris ↔ ArgosISP 0.9.0 §1.2): el token del portal del cliente de Argos; vacío
	// = no se manda (Iris < 0.9.0 u Horus).
	TokenPortal string `json:"token_portal,omitempty"`
}

// WebhookCanje es un receptor de webhooks y su secreto HMAC, en el canje.
type WebhookCanje struct {
	URL     string `json:"url"`
	Secreto string `json:"secreto"`
}

// RespuestaCanje es lo que devuelve el otro sistema al canjear (§1.4): su token para Iris, su
// receptor de webhooks (se guarda para §6.6; con Argos es obligatorio desde 0.6.2) y el id del conector allá.
// conexion_id y empresas son opcionales (versiones anteriores del supuesto). Argos 0.3.1 agrega
// alcance_global y empresas[] como { id, nombre, nit } (§1.3).
type RespuestaCanje struct {
	Token         string            `json:"token"`
	Webhook       *WebhookCanje     `json:"webhook"`
	ConectorID    json.RawMessage   `json:"conector_id"`
	ConexionID    json.RawMessage   `json:"conexion_id"`
	Empresas      []json.RawMessage `json:"empresas"`
	AlcanceGlobal *bool             `json:"alcance_global"`
	// PanelURL: PANEL_URL_PUBLICA de Argos (0.4.0, §1.4 paso 6); vacío en versiones anteriores.
	PanelURL string `json:"panel_url"`
	// VersionArgos y Contrato (0.5.0, §3.3): versión de Argos («1.6.0») y contrato que registró para
	// este conector; vacíos en versiones anteriores.
	VersionArgos string `json:"version_argos"`
	Contrato     string `json:"contrato"`
}

// EmpresaCanje es una empresa del alcance que informa el canje: nombre comercial y NIT sin
// guiones (vacíos si no vinieron).
type EmpresaCanje struct {
	ID     int64  `json:"id"`
	Nombre string `json:"nombre,omitempty"`
	NIT    string `json:"nit,omitempty"`
	// EsDemo: empresa de prueba de Argos (contrato §15 y §1.3, solo lectura). true enciende la marca
	// demo de Iris, que nunca se apaga desde Argos. nil: el canje no lo trajo (campo ausente o la
	// forma antigua [1, 2]); no es false ni un dato definitivo: la relectura de empresas
	// (GET /integraciones/iris/empresas), que corre al activar el conector, lo fija.
	EsDemo *bool `json:"es_demo,omitempty"`
}

// SinEsDemo: el canje no trajo es_demo para esta empresa (ausente, no false).
func (e EmpresaCanje) SinEsDemo() bool { return e.EsDemo == nil }

var (
	idRemotoTexto  = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
	idRemotoNumero = regexp.MustCompile(`^[1-9][0-9]{0,18}$`)
)

// ConectorIDValido devuelve el id del conector en el otro sistema (conector_id o, en versiones
// anteriores, conexion_id) como texto: un entero positivo o un texto de hasta 64 caracteres de
// [A-Za-z0-9_-]. nil si no vino. Cualquier otra cosa es un error (el canje falla y el token
// entregado se revoca).
func (r RespuestaCanje) ConectorIDValido() (*string, error) {
	crudo := bytes.TrimSpace(r.ConectorID)
	if len(crudo) == 0 || string(crudo) == "null" {
		crudo = bytes.TrimSpace(r.ConexionID)
	}
	if len(crudo) == 0 || string(crudo) == "null" {
		return nil, nil
	}
	var texto string
	if crudo[0] == '"' {
		if err := json.Unmarshal(crudo, &texto); err != nil || !idRemotoTexto.MatchString(texto) {
			return nil, errors.New("conector_id inválido")
		}
		return &texto, nil
	}
	texto = string(crudo)
	if !idRemotoNumero.MatchString(texto) {
		return nil, errors.New("conector_id inválido")
	}
	return &texto, nil
}

// EmpresasCanje acepta [1, 2] o [{ id: 1, nombre, nit, es_demo }, …] (Argos 0.3.1; nit puede ser
// null; es_demo, contrato §15 y §1.3: un tipo que no es boolean descarta la empresa como cualquier
// dato ilegible; ausente o null queda nil, distinto de false).
// Ids no positivos se descartan; nombre y nit se recortan (200 y 30 caracteres, como
// nucleo.empresas).
func (r RespuestaCanje) EmpresasCanje() []EmpresaCanje {
	salida := []EmpresaCanje{}
	for _, c := range r.Empresas {
		var n int64
		if json.Unmarshal(c, &n) == nil {
			if n > 0 {
				salida = append(salida, EmpresaCanje{ID: n})
			}
			continue
		}
		var ref struct {
			ID     *int64  `json:"id"`
			Nombre *string `json:"nombre"`
			NIT    *string `json:"nit"`
			EsDemo *bool   `json:"es_demo"`
		}
		if json.Unmarshal(c, &ref) != nil || ref.ID == nil || *ref.ID <= 0 {
			continue
		}
		e := EmpresaCanje{ID: *ref.ID, EsDemo: ref.EsDemo}
		if ref.Nombre != nil {
			e.Nombre = recortar(strings.TrimSpace(*ref.Nombre), 200)
		}
		if ref.NIT != nil {
			e.NIT = recortar(strings.TrimSpace(*ref.NIT), 30)
		}
		salida = append(salida, e)
	}
	return salida
}

// IDsEmpresas son los ids de EmpresasCanje.
func (r RespuestaCanje) IDsEmpresas() []int64 {
	salida := []int64{}
	for _, e := range r.EmpresasCanje() {
		salida = append(salida, e.ID)
	}
	return salida
}

func recortar(s string, n int) string {
	r := []rune(s)
	if len(r) > n {
		return string(r[:n])
	}
	return s
}

var versionValida = regexp.MustCompile(`^[0-9A-Za-z.+_-]+$`)

// textoVersion: una versión o contrato informado por el otro sistema, recortado; nil si viene vacío
// o con caracteres raros (no se guarda texto arbitrario del otro lado).
func textoVersion(s string, maximo int) *string {
	s = strings.TrimSpace(s)
	if s == "" || len(s) > maximo || !versionValida.MatchString(s) {
		return nil
	}
	return &s
}

// TextoVersion es textoVersion para los sistemas (lo que lean de GET …/estado).
func TextoVersion(s string, maximo int) *string { return textoVersion(s, maximo) }

// VersionAlMenos compara versiones semver «x.y.z» (ignora un sufijo -pre o +build). false si v es
// nil o no es una versión.
func VersionAlMenos(v *string, minima string) bool {
	if v == nil {
		return false
	}
	a, ok := partesVersion(*v)
	b, ok2 := partesVersion(minima)
	if !ok || !ok2 {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return a[i] > b[i]
		}
	}
	return true
}

// VersionMenor devuelve la menor de dos versiones semver. Si una no es una versión, devuelve la otra
// (y a si ninguna lo es).
func VersionMenor(a, b string) string {
	pa, okA := partesVersion(a)
	pb, okB := partesVersion(b)
	switch {
	case !okA && okB:
		return b
	case !okB:
		return a
	}
	for i := range pa {
		if pa[i] != pb[i] {
			if pa[i] < pb[i] {
				return a
			}
			return b
		}
	}
	return a
}

// ContratoAcordado es la versión del contrato que vale entre Iris y el otro sistema: la menor entre la
// que el otro dice hablar (remoto) y la que Iris le informó y aceptó (informado). Cada lado usa una
// función solo si el otro informó un contrato que la incluye (contrato con Argos §4.3–§4.6), así que
// una función de Iris hacia el otro sistema se enciende solo si las dos versiones la alcanzan. remoto
// nil: nil (falla cerrado). informado nil (conector sin informe guardado): vale remoto.
func ContratoAcordado(remoto, informado *string) *string {
	if remoto == nil || informado == nil {
		return remoto
	}
	if _, ok := partesVersion(*remoto); !ok {
		return remoto
	}
	if _, ok := partesVersion(*informado); !ok {
		return remoto
	}
	v := VersionMenor(*remoto, *informado)
	return &v
}

// EspaciosVersion: lo que se recorta a los lados de una versión. Es el mismo conjunto que
// integracion.partes_version en SQL (una prueba compara las dos reglas). Después del recorte se
// quita una sola «v» inicial y nada más (ni una «v» final ni repetida).
const EspaciosVersion = " \t\n\r\v\f"

// DigitosParteVersion: cada parte de una versión tiene de 1 a 9 dígitos (cabe en int32 aquí y en
// SQL); una más larga no es una versión (falla cerrado en los dos lados).
const DigitosParteVersion = 9

func partesVersion(v string) ([3]int, bool) {
	var p [3]int
	v = strings.TrimPrefix(strings.Trim(v, EspaciosVersion), "v")
	if i := strings.IndexAny(v, "-+"); i >= 0 {
		v = v[:i]
	}
	trozos := strings.Split(v, ".")
	if len(trozos) == 0 || len(trozos) > 3 {
		return p, false
	}
	for i, t := range trozos {
		if len(t) == 0 || len(t) > DigitosParteVersion || strings.Trim(t, "0123456789") != "" {
			return p, false
		}
		n, err := strconv.Atoi(t)
		if err != nil {
			return p, false
		}
		p[i] = n
	}
	return p, true
}
