package mensajeria

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	mensajeriabd "github.com/HCDestroyer/iris/apps/api/internal/mensajeria/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
)

// WhatsApp Cloud API (Meta). Envío de plantillas con POST /{phone_number_id}/messages y token del
// sistema de la empresa (Bearer); estados de entrega (sent, delivered, read, failed) y mensajes del
// cliente por el webhook de la app, firmado con su app secret (X-Hub-Signature-256). El token y el
// app secret nunca salen en errores ni logs.

type whatsappCloud struct {
	m             *Modulo
	phoneNumberID string
	token         string
	plantillas    map[string]PlantillaMeta
	// avisos: las que la empresa marcó para avisos (Aprobada); plantillas: todas las aprobadas.
	avisos map[string]PlantillaMeta
}

func (w *whatsappCloud) Tipo() string        { return TipoWhatsAppCloud }
func (w *whatsappCloud) Canal() string       { return CanalWhatsApp }
func (w *whatsappCloud) PermiteAvisos() bool { return true }
func (w *whatsappCloud) Aprobada(codigo string) bool {
	_, ok := w.avisos[codigo]
	return ok
}

type metaParametro struct {
	Type string `json:"type"`
	Text string `json:"text"`
}

type metaComponente struct {
	Type       string          `json:"type"`
	Parameters []metaParametro `json:"parameters"`
}

type metaPlantilla struct {
	Name     string `json:"name"`
	Language struct {
		Code string `json:"code"`
	} `json:"language"`
	Components []metaComponente `json:"components,omitempty"`
}

type metaEnvio struct {
	MessagingProduct string        `json:"messaging_product"`
	RecipientType    string        `json:"recipient_type"`
	To               string        `json:"to"`
	Type             string        `json:"type"`
	Template         metaPlantilla `json:"template"`
}

type metaRespuesta struct {
	Messages []struct {
		ID string `json:"id"`
	} `json:"messages"`
	Error *metaError `json:"error"`
}

type metaError struct {
	Code    int    `json:"code"`
	Subcode int    `json:"error_subcode"`
	Type    string `json:"type"`
	Title   string `json:"error_user_title"`
	Message string `json:"message"`
}

func (w *whatsappCloud) EnviarPlantilla(ctx context.Context, msg Mensaje) (Resultado, error) {
	// Nunca a un número ficticio (bloques de Ofcom para ficción), en ninguna empresa: número inválido,
	// falla de una vez (reintentar no lo arregla).
	if err := rechazarFicticioWhatsApp(msg.Destino); err != nil {
		return Resultado{}, err
	}
	pm, ok := w.plantillas[msg.Plantilla.Codigo]
	if !ok {
		return Resultado{}, &ErrorCanal{Motivo: MotivoRechazado, Detalle: "plantilla no aprobada en el canal"}
	}
	var crudo []byte
	var err error
	if len(pm.Parametros) > 0 {
		// Plantilla de la cuenta con su mapa de datos (contratos/plantillas-whatsapp.md §6).
		datos := msg.Datos
		if datos == nil {
			datos = datosDerivados(msg.Plantilla, msg.Variables)
		}
		comps, faltante := componentesEnvio(pm, datos)
		if faltante != "" {
			return Resultado{}, &ErrorCanal{Motivo: MotivoRechazado, Detalle: "falta el dato " + faltante + " para la plantilla " + pm.Nombre}
		}
		t := map[string]any{"name": pm.Nombre, "language": map[string]any{"code": pm.Idioma}}
		if len(comps) > 0 {
			t["components"] = comps
		}
		crudo, err = json.Marshal(map[string]any{"messaging_product": "whatsapp", "recipient_type": "individual",
			"to": strings.TrimPrefix(msg.Destino, "+"), "type": "template", "template": t})
	} else {
		cuerpo := metaEnvio{MessagingProduct: "whatsapp", RecipientType: "individual", To: strings.TrimPrefix(msg.Destino, "+"), Type: "template"}
		cuerpo.Template.Name, cuerpo.Template.Language.Code = pm.Nombre, pm.Idioma
		if params := msg.Plantilla.Parametros(msg.Variables); len(params) > 0 {
			c := metaComponente{Type: "body"}
			for _, p := range params {
				c.Parameters = append(c.Parameters, metaParametro{Type: "text", Text: p})
			}
			cuerpo.Template.Components = []metaComponente{c}
		}
		crudo, err = json.Marshal(cuerpo)
	}
	if err != nil {
		return Resultado{}, err
	}
	ctx, cancelar := context.WithTimeout(ctx, 15*time.Second)
	defer cancelar()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, w.m.cfg.MetaURL+"/"+w.phoneNumberID+"/messages", bytes.NewReader(crudo))
	if err != nil {
		return Resultado{}, err
	}
	req.Header.Set("Authorization", "Bearer "+w.token)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "Iris/"+w.m.cfg.Version)
	resp, err := w.m.cfg.HTTPMeta.Do(req)
	if err != nil {
		// Sin el texto del error (podría llevar la URL); se reintenta.
		return Resultado{}, &ErrorCanal{Motivo: MotivoRechazado, Detalle: "meta: sin respuesta", Temporal: true}
	}
	defer func() { _ = resp.Body.Close() }()
	leido, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	var r metaRespuesta
	_ = json.Unmarshal(leido, &r)
	if resp.StatusCode/100 == 2 && len(r.Messages) > 0 && r.Messages[0].ID != "" {
		return Resultado{ProveedorID: r.Messages[0].ID}, nil
	}
	return Resultado{}, clasificarErrorMeta(resp.StatusCode, r.Error)
}

// EnviarConversacion manda texto (dentro de la ventana de 24 h), un medio (lo sube primero a
// /{phone_number_id}/media) o una plantilla.
func (w *whatsappCloud) EnviarConversacion(ctx context.Context, msg MensajeSaliente) (Resultado, error) {
	if err := rechazarFicticioWhatsApp(msg.Destino); err != nil {
		return Resultado{}, err
	}
	if msg.Plantilla != nil {
		return w.EnviarPlantilla(ctx, Mensaje{AvisoID: msg.ID, Destino: msg.Destino, Plantilla: *msg.Plantilla, Variables: msg.Variables, Datos: msg.Datos})
	}
	cuerpo := map[string]any{"messaging_product": "whatsapp", "recipient_type": "individual", "to": strings.TrimPrefix(msg.Destino, "+")}
	switch {
	case msg.Directa != nil:
		t := map[string]any{"name": msg.Directa.Nombre, "language": map[string]any{"code": msg.Directa.Idioma}}
		if len(msg.Directa.Componentes) > 0 {
			t["components"] = msg.Directa.Componentes
		}
		cuerpo["type"], cuerpo["template"] = "template", t
	case msg.PermisoLlamada != nil && msg.PermisoLlamada.Plantilla != "":
		// Fuera de la ventana de 24 h: la plantilla call_permission_request aprobada del número.
		cuerpo["type"] = "template"
		cuerpo["template"] = map[string]any{"name": msg.PermisoLlamada.Plantilla, "language": map[string]any{"code": msg.PermisoLlamada.Idioma}}
	case msg.PermisoLlamada != nil:
		texto := ""
		if msg.Texto != nil {
			texto = *msg.Texto
		}
		cuerpo["type"] = "interactive"
		cuerpo["interactive"] = map[string]any{"type": "call_permission_request", "action": map[string]any{"name": "call_permission_request"},
			"body": map[string]any{"text": texto}}
	case msg.Medio != nil:
		id, err := w.subirMedio(ctx, *msg.Medio)
		if err != nil {
			return Resultado{}, err
		}
		tipo := map[string]string{"imagen": "image", "audio": "audio", "video": "video"}[msg.Medio.Tipo]
		if tipo == "" {
			tipo = "document"
		}
		medio := map[string]any{"id": id}
		if msg.Texto != nil && tipo != "audio" {
			medio["caption"] = *msg.Texto
		}
		if tipo == "document" {
			medio["filename"] = msg.Medio.Nombre
		}
		cuerpo["type"], cuerpo[tipo] = tipo, medio
	case msg.Texto != nil:
		cuerpo["type"] = "text"
		cuerpo["text"] = map[string]any{"body": *msg.Texto, "preview_url": false}
	default:
		return Resultado{}, &ErrorCanal{Motivo: MotivoRechazado, Detalle: "mensaje vacío"}
	}
	crudo, err := json.Marshal(cuerpo)
	if err != nil {
		return Resultado{}, err
	}
	status, leido, err := w.postMeta(ctx, "/messages", "application/json", bytes.NewReader(crudo))
	if err != nil {
		return Resultado{}, err
	}
	var r metaRespuesta
	_ = json.Unmarshal(leido, &r)
	if status/100 == 2 && len(r.Messages) > 0 && r.Messages[0].ID != "" {
		return Resultado{ProveedorID: r.Messages[0].ID}, nil
	}
	return Resultado{}, clasificarErrorMeta(status, r.Error)
}

// subirMedio sube el archivo a Meta y devuelve su id de medio.
func (w *whatsappCloud) subirMedio(ctx context.Context, md MedioSaliente) (string, error) {
	var b bytes.Buffer
	mw := multipart.NewWriter(&b)
	_ = mw.WriteField("messaging_product", "whatsapp")
	_ = mw.WriteField("type", md.Mime)
	h := textproto.MIMEHeader{}
	h.Set("Content-Disposition", fmt.Sprintf(`form-data; name="file"; filename=%q`, md.Nombre))
	h.Set("Content-Type", md.Mime)
	part, err := mw.CreatePart(h)
	if err != nil {
		return "", err
	}
	if _, err := part.Write(md.Datos); err != nil {
		return "", err
	}
	if err := mw.Close(); err != nil {
		return "", err
	}
	status, leido, err := w.postMeta(ctx, "/media", mw.FormDataContentType(), &b)
	if err != nil {
		return "", err
	}
	var r struct {
		ID    string     `json:"id"`
		Error *metaError `json:"error"`
	}
	_ = json.Unmarshal(leido, &r)
	if status/100 == 2 && r.ID != "" {
		return r.ID, nil
	}
	return "", clasificarErrorMeta(status, r.Error)
}

// postMeta hace un POST a /{phone_number_id}<ruta> con el token del canal.
func (w *whatsappCloud) postMeta(ctx context.Context, ruta, tipo string, cuerpo io.Reader) (int, []byte, error) {
	ctx, cancelar := context.WithTimeout(ctx, 30*time.Second)
	defer cancelar()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, w.m.cfg.MetaURL+"/"+w.phoneNumberID+ruta, cuerpo)
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Authorization", "Bearer "+w.token)
	req.Header.Set("Content-Type", tipo)
	req.Header.Set("User-Agent", "Iris/"+w.m.cfg.Version)
	resp, err := w.m.cfg.HTTPMeta.Do(req)
	if err != nil {
		return 0, nil, &ErrorCanal{Motivo: MotivoRechazado, Detalle: "meta: sin respuesta", Temporal: true}
	}
	defer func() { _ = resp.Body.Close() }()
	leido, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	return resp.StatusCode, leido, nil
}

// clasificarErrorMeta traduce un error de la Cloud API
// (https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes).
func clasificarErrorMeta(status int, e *metaError) *ErrorCanal {
	codigo, sub := 0, 0
	titulo := ""
	if e != nil {
		codigo, sub, titulo = e.Code, e.Subcode, e.Title
		if titulo == "" {
			titulo = e.Type
		}
	}
	out := &ErrorCanal{Motivo: MotivoRechazado, Detalle: recortar(fmt.Sprintf("meta %d: %d %s", status, codigo, titulo), 200),
		Status: status, Codigo: codigo, Subcodigo: sub}
	switch {
	case codigo == 131048 || codigo == 131056 || codigo == 368:
		// Límite de spam, demasiados mensajes al mismo número o restricción de la cuenta: se pausa.
		out.Temporal, out.Pausar = true, true
	case status == http.StatusTooManyRequests || codigo == 4 || codigo == 80007 || codigo == 130429 || codigo == 131016 || status >= 500 || status == 0:
		out.Temporal = true
	case status == http.StatusUnauthorized || codigo == 190:
		// El token del número: vencido, revocado o mal copiado (190, con cualquier subcódigo). No es
		// del mensaje: reintentar no sirve y el canal queda marcado. Misma regla que «Probar».
		out.Motivo, out.EstadoCanal = MotivoTokenInvalido, PruebaTokenInvalido
	case codigo == 10 || (codigo >= 200 && codigo <= 299):
		// El token no tiene permiso sobre el número o su cuenta de WhatsApp Business. Solo por el
		// código: un 403 con otro código (130497 país restringido, 131031 cuenta bloqueada…) depende
		// del destinatario o de la cuenta, no del token, y no marca el número.
		out.Motivo, out.EstadoCanal = MotivoSinPermisoMeta, PruebaSinPermiso
	case codigo == 131047:
		// Más de 24 h desde el último mensaje del cliente: solo plantillas.
		out.Motivo = MotivoFueraDeVentana
	case codigo == 131026 || codigo == 131030 || codigo == 131021 || codigo == 133010:
		out.Motivo = MotivoNumeroInvalido
	}
	return out
}

// detalleCanalRechazado: el texto del estado del canal cuando Meta rechaza un envío por el número.
// Como el de «Probar»: solo números, nunca texto de Meta ni nada del token.
func detalleCanalRechazado(e *ErrorCanal) string {
	if e.EstadoCanal == PruebaTokenInvalido {
		return fmt.Sprintf("Meta rechazó el token al enviar un mensaje: vencido, revocado o mal copiado (HTTP %d, código %d)", e.Status, e.Codigo)
	}
	return fmt.Sprintf("Meta rechazó un envío: el token no tiene permiso sobre este número o su cuenta de WhatsApp Business (HTTP %d, código %d)", e.Status, e.Codigo)
}

// marcarCanalRechazado deja el canal como «token rechazado» o «sin permiso» cuando Meta rechaza un
// envío por eso, y lo avisa con el mismo evento que «Probar». Una sola vez por cambio de estado: mil
// mensajes rechazados no son mil eventos.
func (m *Modulo) marcarCanalRechazado(ctx context.Context, t *auditoria.Tx, canalID int64, e *ErrorCanal) (bool, error) {
	if e == nil || e.EstadoCanal == "" || canalID == 0 {
		return false, nil
	}
	q := mensajeriabd.New(t)
	f, err := q.CanalPorIDParaActualizar(ctx, canalID)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	igual := f.UltimoEstado != nil && *f.UltimoEstado == e.EstadoCanal
	if igual && f.RechazadoPorEnvio {
		return false, nil
	}
	ahora, detalle := m.ahora(), detalleCanalRechazado(e)
	if err := q.MarcarCanalRechazadoPorEnvio(ctx, mensajeriabd.MarcarCanalRechazadoPorEnvioParams{ID: canalID, Ahora: &ahora, Estado: &e.EstadoCanal, Detalle: &detalle}); err != nil {
		return false, err
	}
	if igual {
		// «Probar» ya lo había dicho: no es un cambio de estado, no hay evento.
		return false, nil
	}
	t.Anotar(map[string]any{"canal_id": canalID, "canal_estado": e.EstadoCanal, "status": e.Status, "codigo": e.Codigo})
	return true, t.Emitir("canal_mensajeria.probado", map[string]any{"canal_id": canalID, "empresa_id": f.EmpresaID, "estado": e.EstadoCanal, "origen": "envio"})
}

// limpiarRechazoCanal: Meta aceptó un envío. Si el número estaba marcado por un envío rechazado,
// vuelve a conectado y se avisa una vez (los siguientes envíos ya no encuentran nada que limpiar).
func (m *Modulo) limpiarRechazoCanal(ctx context.Context, t *auditoria.Tx, canalID int64) (bool, error) {
	if canalID == 0 {
		return false, nil
	}
	ahora := m.ahora()
	empresa, err := mensajeriabd.New(t).LimpiarRechazoPorEnvio(ctx, mensajeriabd.LimpiarRechazoPorEnvioParams{ID: canalID, Ahora: &ahora})
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	t.Anotar(map[string]any{"canal_id": canalID, "canal_estado": PruebaConectado})
	return true, t.Emitir("canal_mensajeria.probado", map[string]any{"canal_id": canalID, "empresa_id": empresa, "estado": PruebaConectado, "origen": "envio"})
}

// FirmaMetaValida compara X-Hub-Signature-256 (sha256=<hex(HMAC-SHA256(app_secret, cuerpo))>) en
// tiempo constante.
func FirmaMetaValida(appSecret, cabecera string, cuerpo []byte) bool {
	valor, ok := strings.CutPrefix(strings.TrimSpace(cabecera), "sha256=")
	if !ok || appSecret == "" {
		return false
	}
	recibida, err := hex.DecodeString(valor)
	if err != nil {
		return false
	}
	h := hmac.New(sha256.New, []byte(appSecret))
	h.Write(cuerpo)
	return hmac.Equal(recibida, h.Sum(nil))
}

// FirmarMeta calcula X-Hub-Signature-256 (pruebas y documentación del formato).
func FirmarMeta(appSecret string, cuerpo []byte) string {
	h := hmac.New(sha256.New, []byte(appSecret))
	h.Write(cuerpo)
	return "sha256=" + hex.EncodeToString(h.Sum(nil))
}

// Webhook de Meta --------------------------------------------------------------------------------

type metaWebhook struct {
	Object string `json:"object"`
	Entry  []struct {
		// ID de la WABA (account_update de un socio puede traer otro; ver waba_info).
		ID      string `json:"id"`
		Changes []struct {
			Field string `json:"field"`
			Value struct {
				Metadata struct {
					PhoneNumberID string `json:"phone_number_id"`
				} `json:"metadata"`
				Statuses []metaEstado   `json:"statuses"`
				Messages []metaMensaje  `json:"messages"`
				Contacts []metaContacto `json:"contacts"`
				// Campo calls: llamadas de WhatsApp (contratos/voz.md §3.3).
				Calls []metaLlamada `json:"calls"`
				// phone_number_quality_update y account_update.
				Event string `json:"event"`
				// Coexistencia (contratos/conversaciones.md §15.2): lo que se manda desde el teléfono,
				// el historial y los contactos de la app WhatsApp Business.
				MessageEchoes []metaMensaje       `json:"message_echoes"`
				History       []metaHistorial     `json:"history"`
				StateSync     []metaEstadoContact `json:"state_sync"`
				// account_update.
				WabaInfo *struct {
					WabaID string `json:"waba_id"`
				} `json:"waba_info"`
				DisconnectionInfo *struct {
					Reason      string `json:"reason"`
					InitiatedBy string `json:"initiated_by"`
				} `json:"disconnection_info"`
			} `json:"value"`
		} `json:"changes"`
	} `json:"entry"`
}

// metaHistorial es un lote del historial (webhook history).
type metaHistorial struct {
	Metadata struct {
		Phase      int `json:"phase"`
		ChunkOrder int `json:"chunk_order"`
		Progress   int `json:"progress"`
	} `json:"metadata"`
	Threads []struct {
		ID      string `json:"id"`
		Context struct {
			WaID     string `json:"wa_id"`
			Username string `json:"username"`
		} `json:"context"`
		Messages []metaMensaje `json:"messages"`
	} `json:"threads"`
	Errors []struct {
		Code int `json:"code"`
	} `json:"errors"`
}

// metaEstadoContact es un contacto de la app del teléfono (webhook smb_app_state_sync).
type metaEstadoContact struct {
	Type    string `json:"type"`
	Action  string `json:"action"`
	Contact struct {
		FullName    string `json:"full_name"`
		FirstName   string `json:"first_name"`
		PhoneNumber string `json:"phone_number"`
	} `json:"contact"`
}

type metaEstado struct {
	ID        string `json:"id"`
	Status    string `json:"status"`
	Timestamp string `json:"timestamp"`
	// RecipientID: el número del cliente (en los estados de una llamada saliente).
	RecipientID string `json:"recipient_id"`
	Errors      []struct {
		Code  int    `json:"code"`
		Title string `json:"title"`
	} `json:"errors"`
}

type metaMensaje struct {
	From string `json:"from"`
	// To: el cliente en los ecos (smb_message_echoes) y en el historial mandado desde el número.
	To        string `json:"to"`
	ID        string `json:"id"`
	Timestamp string `json:"timestamp"`
	Type      string `json:"type"`
	Text      struct {
		Body string `json:"body"`
	} `json:"text"`
	// Mensaje al que responde (p. ej. un aviso).
	Context *struct {
		ID string `json:"id"`
	} `json:"context"`
	Image    *metaMedio `json:"image"`
	Document *metaMedio `json:"document"`
	Audio    *metaMedio `json:"audio"`
	Video    *metaMedio `json:"video"`
	Sticker  *metaMedio `json:"sticker"`
	Location *struct {
		Latitude  float64 `json:"latitude"`
		Longitude float64 `json:"longitude"`
		Name      string  `json:"name"`
		Address   string  `json:"address"`
	} `json:"location"`
	Button *struct {
		Text string `json:"text"`
	} `json:"button"`
	Interactive *struct {
		ButtonReply *struct {
			Title string `json:"title"`
		} `json:"button_reply"`
		ListReply *struct {
			Title string `json:"title"`
		} `json:"list_reply"`
		// La respuesta del cliente a la solicitud de permiso de llamada (voz.md §3.7).
		CallPermissionReply *struct {
			Response            string      `json:"response"`
			IsPermanent         bool        `json:"is_permanent"`
			ExpirationTimestamp json.Number `json:"expiration_timestamp"`
		} `json:"call_permission_reply"`
	} `json:"interactive"`
	Contacts []struct {
		Name struct {
			FormattedName string `json:"formatted_name"`
		} `json:"name"`
	} `json:"contacts"`
}

// metaMedio es un archivo que mandó el cliente (se descarga con su id).
type metaMedio struct {
	ID       string `json:"id"`
	MimeType string `json:"mime_type"`
	Caption  string `json:"caption"`
	Filename string `json:"filename"`
}

// metaContacto es el perfil de quien escribe.
type metaContacto struct {
	WaID    string `json:"wa_id"`
	Profile struct {
		Name string `json:"name"`
	} `json:"profile"`
}

// instanteMeta: segundos Unix como texto; el reloj del servidor si no se entiende.
func instanteMeta(s string, por time.Time) time.Time {
	n, err := strconv.ParseInt(strings.TrimSpace(s), 10, 64)
	if err != nil || n <= 0 {
		return por
	}
	return time.Unix(n, 0).UTC()
}

// motivoFallaMeta: el motivo del contrato para un estado failed.
func motivoFallaMeta(e metaEstado) (motivo, detalle string) {
	if len(e.Errors) == 0 {
		return MotivoRechazado, "meta: failed"
	}
	err := e.Errors[0]
	c := clasificarErrorMeta(http.StatusBadRequest, &metaError{Code: err.Code, Title: err.Title})
	if c.Motivo == MotivoNumeroInvalido || c.Motivo == MotivoTokenInvalido || c.Motivo == MotivoSinPermisoMeta {
		return c.Motivo, c.Detalle
	}
	return MotivoRechazado, recortar(fmt.Sprintf("meta: %d %s", err.Code, err.Title), 200)
}

func recortar(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n])
}

// rechazarFicticioWhatsApp: un destino ficticio (docs/runbooks/demo.md) es un número inválido para el
// canal: ErrorCanal no temporal, sin reintentos.
func rechazarFicticioWhatsApp(destino string) error {
	if err := demo.RechazarFicticio("whatsapp", destino); err != nil {
		return &ErrorCanal{Motivo: MotivoNumeroInvalido, Detalle: "destino ficticio: no sale"}
	}
	return nil
}
