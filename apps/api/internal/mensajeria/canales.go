package mensajeria

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	mensajeriabd "github.com/HCDestroyer/iris/apps/api/internal/mensajeria/bd"
)

// Canales (contrato 0.6.0 §6.1). Cada medio se habla con un Adaptador. Fase 1: WhatsApp Cloud API
// (Meta) y el simulado (desarrollo y CI). WhatsApp por QR y Telegram (fases siguientes) se suman
// como otro Adaptador: QR responde PermiteAvisos() = false (nunca avisos de Argos ni a contactos
// nuevos) y Telegram solo llega a quien ya inició el chat.

// Tipos de adaptador.
const (
	TipoWhatsAppCloud = "whatsapp_cloud"
	TipoSimulado      = "simulado"
	// Futuros (sin implementar): TipoWhatsAppQR = "whatsapp_qr", TipoTelegram = "telegram".
)

// Medios por los que sale un aviso.
const (
	CanalWhatsApp = "whatsapp"
	CanalTelegram = "telegram"
	CanalCorreo   = "correo"
)

// Mensaje es un aviso listo para salir por un canal.
type Mensaje struct {
	AvisoID   uuid.UUID
	Destino   string // E.164
	Plantilla Plantilla
	Variables map[string]string
	// Datos: las variables más los datos derivados y los de la instantánea de Argos (los que usa una
	// plantilla de la cuenta con su mapa de datos). nil = solo los derivados de Variables.
	Datos map[string]string
}

// Resultado de un envío aceptado por el canal.
type Resultado struct {
	// ProveedorID: id del mensaje en el canal (wamid de Meta), para casar los estados de entrega.
	ProveedorID string
	// Entregado: el canal ya confirmó la entrega (el simulado); si no, llega por su webhook.
	Entregado bool
}

// ErrorCanal es un rechazo del canal. Temporal se reintenta; si no, el aviso falla con Motivo
// (numero_invalido o rechazado_por_canal). Pausar: el número debe pausarse (límite o calidad).
type ErrorCanal struct {
	Motivo   string
	Detalle  string
	Temporal bool
	Pausar   bool
	// Status, Codigo y Subcodigo: con qué respondió el proveedor (HTTP y código numérico de su
	// error; 0 = no hubo). Solo números: nunca texto del proveedor ni nada del token.
	Status    int
	Codigo    int
	Subcodigo int
	// EstadoCanal: si no está vacío, el rechazo es del número y no del mensaje (token rechazado o sin
	// permiso): el canal queda con ese estado (los de «Probar») sin esperar a que alguien lo pruebe.
	EstadoCanal string
}

func (e *ErrorCanal) Error() string { return "canal: " + e.Motivo + ": " + e.Detalle }

// Adaptador habla con un medio.
type Adaptador interface {
	Tipo() string
	Canal() string
	// PermiteAvisos: el canal puede mandar avisos (plantillas) a quien no escribió antes.
	PermiteAvisos() bool
	// Aprobada: la plantilla está aprobada en este canal.
	Aprobada(codigo string) bool
	// EnviarPlantilla manda el aviso. Un *ErrorCanal dice si se reintenta.
	EnviarPlantilla(ctx context.Context, m Mensaje) (Resultado, error)
	// EnviarConversacion manda un mensaje de una conversación con un cliente (texto, medio o
	// plantilla; contratos/conversaciones.md §8).
	EnviarConversacion(ctx context.Context, m MensajeSaliente) (Resultado, error)
}

// MensajeSaliente es un mensaje de una conversación listo para salir.
type MensajeSaliente struct {
	ID      uuid.UUID
	Destino string // E.164
	Texto   *string
	// Plantilla (con sus variables) en lugar de texto.
	Plantilla *Plantilla
	Variables map[string]string
	Datos     map[string]string
	// Directa: una plantilla de la cuenta del número ya armada (en lugar de texto o de Plantilla).
	Directa *PlantillaDirectaSaliente
	// Medio con Texto como pie.
	Medio *MedioSaliente
	// PermisoLlamada: la solicitud de permiso de llamada (voz.md §3.7) en lugar de un texto.
	PermisoLlamada *PermisoLlamadaSaliente
}

// PermisoLlamadaSaliente: dentro de la ventana de 24 h va como mensaje interactivo; fuera, con la
// plantilla aprobada del número (Plantilla ≠ "").
type PermisoLlamadaSaliente struct {
	Plantilla string
	Idioma    string
}

// MedioSaliente es un archivo del módulo de adjuntos.
type MedioSaliente struct {
	// Tipo: imagen, documento, audio o video.
	Tipo   string
	Mime   string
	Nombre string
	Datos  []byte
}

func (simulado) EnviarConversacion(_ context.Context, m MensajeSaliente) (Resultado, error) {
	if strings.HasSuffix(m.Destino, "0000") {
		return Resultado{}, &ErrorCanal{Motivo: MotivoNumeroInvalido, Detalle: "simulado: número inválido"}
	}
	return Resultado{ProveedorID: "sim-" + m.ID.String(), Entregado: true}, nil
}

// Simulado ----------------------------------------------------------------------------------

// simulado no sale a ningún lado: acepta y confirma la entrega al instante. Un destino que termina
// en 0000 responde numero_invalido y uno en 9999 falla temporalmente (para probar los dos caminos).
type simulado struct{}

func (simulado) Tipo() string         { return TipoSimulado }
func (simulado) Canal() string        { return CanalWhatsApp }
func (simulado) PermiteAvisos() bool  { return true }
func (simulado) Aprobada(string) bool { return true }
func (simulado) EnviarPlantilla(_ context.Context, m Mensaje) (Resultado, error) {
	switch {
	case strings.HasSuffix(m.Destino, "0000"):
		return Resultado{}, &ErrorCanal{Motivo: MotivoNumeroInvalido, Detalle: "simulado: número inválido"}
	case strings.HasSuffix(m.Destino, "9999"):
		return Resultado{}, &ErrorCanal{Motivo: MotivoRechazado, Detalle: "simulado: falla temporal", Temporal: true}
	}
	return Resultado{ProveedorID: "sim-" + m.AvisoID.String(), Entregado: true}, nil
}

// Resolución ---------------------------------------------------------------------------------

// credenciales de un canal de Meta (JSON cifrado en mensajeria.canales.credenciales_cifradas).
type credenciales struct {
	Token       string `json:"token"`
	AppSecret   string `json:"app_secret"`
	VerifyToken string `json:"verify_token"`
}

// PlantillaMeta es una plantilla aprobada en Meta para un código de Iris.
type PlantillaMeta struct {
	Nombre string `json:"nombre" minLength:"1" maxLength:"512" pattern:"^[a-z0-9_]+$" doc:"Nombre de la plantilla aprobada en Meta"`
	Idioma string `json:"idioma" minLength:"2" maxLength:"10" pattern:"^[a-z]{2,3}(_[A-Z]{2})?$" doc:"Código de idioma de la plantilla en Meta (es, es_MX…)"`
	// De mensajeria.plantillas_whatsapp (no van al contrato): qué dato va en cada variable (vacío =
	// las variables del catálogo por posición, como se mandaba antes), si son con nombre, la
	// categoría y los usos que decidió la empresa.
	Parametros []ParametroPWA `json:"-"`
	Nombrados  bool           `json:"-"`
	Categoria  string         `json:"-"`
	Usos       []string       `json:"-"`
}

// DatosAsociadosCanal ata las credenciales cifradas a su fila (también lo usa la rotación de la clave).
func DatosAsociadosCanal(id int64) []byte {
	return fmt.Appendf(nil, "mensajeria.canal:%d:credenciales", id)
}

// resuelto: el canal por el que saldría un aviso de una empresa.
type resuelto struct {
	a         Adaptador
	canalID   *int64
	remitente string
	fila      *mensajeriabd.MensajeriaCanal
}

// canalParaAvisos: solo la API oficial de Meta (whatsapp_cloud, también un número conectado por QR en
// coexistencia, que sigue siendo la Cloud API) manda avisos. Cualquier otro tipo, como una sesión de
// teléfono con una librería no oficial («WhatsApp por QR» de §6.1 del contrato con Argos), nunca manda
// avisos ni se declara en capacidades. Hoy Iris no tiene ese tipo (el check de mensajeria.canales.tipo
// solo admite whatsapp_cloud); esta guarda lo deja fuera si se agrega.
func canalParaAvisos(f mensajeriabd.MensajeriaCanal) bool { return f.Tipo == TipoWhatsAppCloud }

// resolver elige el canal de la empresa para el medio: el número de avisos de la empresa (activo)
// o, sin él y con Simulado, el simulado. nil = ningún canal (canal_no_disponible).
func (m *Modulo) resolver(ctx context.Context, q *mensajeriabd.Queries, empresa int64, medio string) (*resuelto, error) {
	f, err := q.CanalAvisosDeEmpresa(ctx, mensajeriabd.CanalAvisosDeEmpresaParams{EmpresaID: empresa, Canal: medio})
	if errors.Is(err, pgx.ErrNoRows) {
		// Un número prestado que la empresa marcó como su número de avisos (§15.3).
		f, err = q.CanalAvisosPrestado(ctx, mensajeriabd.CanalAvisosPrestadoParams{EmpresaID: empresa, Canal: medio})
	}
	switch {
	case err == nil && !canalParaAvisos(f):
		return nil, nil
	case err == nil:
		return m.resueltoDe(ctx, q, f)
	case !errors.Is(err, pgx.ErrNoRows):
		return nil, err
	case m.cfg.Simulado && medio == CanalWhatsApp:
		return &resuelto{a: simulado{}, remitente: "simulado:" + strconv.FormatInt(empresa, 10)}, nil
	}
	return nil, nil
}

// resolverPorID: el canal de un aviso ya encolado (nil id = simulado). nil si ya no está activo.
func (m *Modulo) resolverPorID(ctx context.Context, q *mensajeriabd.Queries, id *int64, empresa int64) (*resuelto, error) {
	if id == nil {
		if !m.cfg.Simulado {
			return nil, nil
		}
		return &resuelto{a: simulado{}, remitente: "simulado:" + strconv.FormatInt(empresa, 10)}, nil
	}
	f, err := q.CanalPorID(ctx, *id)
	if err != nil {
		return nil, err
	}
	if !f.Activo || f.DesconectadoEn != nil || !canalParaAvisos(f) {
		return nil, nil
	}
	// Un número de otra empresa solo con su préstamo activo y el uso avisos (§15.3).
	if derefEmpresa(f.EmpresaID) != empresa {
		u, err := usoDe(ctx, q, f, empresa)
		if err != nil || !u.activo || !slices.Contains(u.usos, "avisos") {
			return nil, err
		}
	}
	return m.resueltoDe(ctx, q, f)
}

func (m *Modulo) resueltoDe(ctx context.Context, q *mensajeriabd.Queries, f mensajeriabd.MensajeriaCanal) (*resuelto, error) {
	cr, err := m.credencialesDe(f)
	if err != nil {
		return nil, err
	}
	plantillas, err := m.plantillasDeCanal(ctx, q, f, "")
	if err != nil {
		return nil, err
	}
	avisos := map[string]PlantillaMeta{}
	for codigo, p := range plantillas {
		if p.Usos == nil || slices.Contains(p.Usos, UsoPWAvisos) {
			avisos[codigo] = p
		}
	}
	id := f.ID
	a := &whatsappCloud{m: m, phoneNumberID: f.PhoneNumberID, token: cr.Token, plantillas: plantillas, avisos: avisos}
	return &resuelto{a: a, canalID: &id, remitente: "canal:" + strconv.FormatInt(f.ID, 10), fila: &f}, nil
}

// plantillasDeCanal: las plantillas aprobadas por código de Iris con que sale el número. Un número de
// la empresa dueña de su cuenta de WhatsApp (WABA) usa las de la cuenta (mensajeria.plantillas_whatsapp:
// aprobadas, sin pausa y con código); uno sin WABA, o de una cuenta que es de otra empresa (una WABA
// compartida de antes de que la cuenta tuviera dueña), su mapa propio de mensajeria.canales.plantillas,
// como antes. uso: solo las que la empresa marcó para ese uso ("" = cualquiera).
func (m *Modulo) plantillasDeCanal(ctx context.Context, q *mensajeriabd.Queries, c mensajeriabd.MensajeriaCanal, uso string) (map[string]PlantillaMeta, error) {
	return plantillasDeCanalEn(ctx, q, c, uso, m.ahora())
}

// plantillasDeCanalEn es plantillasDeCanal con el reloj explícito (también la usan las capacidades,
// que calcula la API sin el módulo de mensajería).
func plantillasDeCanalEn(ctx context.Context, q *mensajeriabd.Queries, c mensajeriabd.MensajeriaCanal, uso string, ahora time.Time) (map[string]PlantillaMeta, error) {
	p := map[string]PlantillaMeta{}
	deLaDuena, err := cuentaEsDelNumero(ctx, q, c)
	if err != nil {
		return nil, err
	}
	if !deLaDuena {
		_ = json.Unmarshal(c.Plantillas, &p)
		return p, nil
	}
	// Solo las de la empresa dueña de la cuenta (la del número; un préstamo no la cambia).
	fs, err := q.PlantillasWAUsables(ctx, mensajeriabd.PlantillasWAUsablesParams{WabaID: c.WabaID, Empresa: derefEmpresa(c.EmpresaID), Ahora: &ahora})
	if err != nil {
		return nil, err
	}
	for _, f := range fs {
		if uso != "" && !slices.Contains(f.Usos, uso) {
			continue
		}
		var params []ParametroPWA
		_ = json.Unmarshal(f.Parametros, &params)
		for _, codigo := range f.Codigos {
			if _, ya := p[codigo]; ya {
				continue // la más antigua (no debería haber dos: lo cuida tomarCodigo)
			}
			p[codigo] = PlantillaMeta{Nombre: f.Nombre, Idioma: f.Idioma, Parametros: params, Nombrados: f.Formato == "NAMED", Categoria: f.Categoria,
				Usos: lista(f.Usos)}
		}
	}
	return p, nil
}

func (m *Modulo) credencialesDe(f mensajeriabd.MensajeriaCanal) (credenciales, error) {
	if m.cfg.Cifrador == nil {
		return credenciales{}, errSinCifrado()
	}
	plano, err := m.cfg.Cifrador.Descifrar(f.CredencialesCifradas, DatosAsociadosCanal(f.ID))
	if err != nil {
		return credenciales{}, fmt.Errorf("canal %d: descifrar credenciales: %w", f.ID, err)
	}
	defer clear(plano)
	var c credenciales
	return c, json.Unmarshal(plano, &c)
}
