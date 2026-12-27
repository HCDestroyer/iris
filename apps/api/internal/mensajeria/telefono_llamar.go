package mensajeria

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/netip"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/campo"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/argos/formato"
	mensajeriabd "github.com/HCDestroyer/iris/apps/api/internal/mensajeria/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria/relevo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
	"github.com/HCDestroyer/iris/apps/api/internal/soporte"
)

// Mi teléfono, abrirlo, llamar y la llamada directa (contratos/voz.md §3.12, E4c).

const (
	// vidaTicketTelefono: el ticket para abrir el WebSocket.
	vidaTicketTelefono = 30 * time.Second
	// vidaMarcacion: cuánto espera un destino de llamar su INVITE.
	vidaMarcacion = 60 * time.Second
	// RutaTelefonoSIP es el WebSocket del teléfono (subprotocolo sip).
	RutaTelefonoSIP = "/api/v1/mensajeria/telefono/sip"
	// maxAbrirPorMinuto: tickets por persona y minuto.
	maxAbrirPorMinuto = 6
	// maxAbrirPorMinutoEmpresa: tickets por empresa y minuto (cada uno da una credencial TURN).
	maxAbrirPorMinutoEmpresa = 120
	// ProtocoloTicket: el ticket viaja como un subprotocolo más del WebSocket (no queda en la URL ni
	// en los logs de los proxies): "iris-ticket.<ticket>".
	ProtocoloTicket = "iris-ticket."
)

// Motivos por los que el teléfono no está disponible.
const (
	motivoSinCentralita       = "sin_centralita"
	motivoSinExtension        = "sin_extension"
	motivoExtensionEscritorio = "extension_escritorio"
	motivoSinCredencial       = "sin_credencial" //nolint:gosec // un código de motivo, no una credencial
	motivoTelefonoApagado     = "telefono_apagado"
	motivoTURN                = "turn_no_configurado"
	motivoRegistroSinProbar   = "registro_sin_probar"
	// motivoAudio: el relevo rechazaría el audio de esta centralita (sin IP de audio válida, su rango, o
	// la IP es de la Issabel de otra empresa): no se entregan credenciales del relevo.
	motivoAudio = "audio_no_configurado"
)

var detallesTelefono = map[string]string{ //nolint:gosec // textos de error para la persona, no credenciales
	motivoSinCentralita:       "Tu empresa no tiene una centralita conectada",
	motivoSinExtension:        "No tienes una extensión: pide que te asignen una en Administración",
	motivoExtensionEscritorio: "Tu extensión es de un teléfono de escritorio, no del teléfono de Iris",
	motivoSinCredencial:       "Tu extensión no tiene la contraseña SIP guardada",
	motivoTelefonoApagado:     "El teléfono de Iris está apagado en tu empresa",
	motivoTURN:                "La instalación no tiene el relevo de audio (TURN)",
	motivoRegistroSinProbar:   "Tu extensión no pasó «Probar registro»: pide que la prueben en Administración",
	motivoAudio:               "El audio del teléfono no está configurado para esta centralita",
}

func problemaTelefono(motivo string) *nucleo.Problema {
	if motivo == motivoTURN {
		return nucleo.NuevoProblema(http.StatusServiceUnavailable, motivo, "Teléfono no disponible", detallesTelefono[motivo])
	}
	return nucleo.ReglaNegocio(motivo, detallesTelefono[motivo])
}

// telefonoDisponible: la extensión del usuario y, si no se puede usar el teléfono, por qué.
func (m *Modulo) telefonoDisponible(ctx context.Context, q *mensajeriabd.Queries) (mensajeriabd.TelefonoDeUsuarioRow, string, error) {
	empresa := empresaDeCtx(ctx)
	x, err := q.TelefonoDeUsuario(ctx, mensajeriabd.TelefonoDeUsuarioParams{Usuario: contexto.ActorDe(ctx).ID, Empresa: empresa})
	if errors.Is(err, pgx.ErrNoRows) {
		if _, err := q.CentralitaDeEmpresa(ctx, empresa); errors.Is(err, pgx.ErrNoRows) {
			return x, motivoSinCentralita, nil
		} else if err != nil {
			return x, "", err
		}
		return x, motivoSinExtension, nil
	}
	if err != nil {
		return x, "", err
	}
	switch {
	case x.Tipo != "navegador":
		return x, motivoExtensionEscritorio, nil
	case x.SipSecretoCifrado == nil || x.SipUsuario == nil:
		return x, motivoSinCredencial, nil
	case x.SipProbadoEn == nil:
		// Sin una prueba que pasó (o después de un rechazo de la Issabel) no se abre: así nadie reintenta
		// con una contraseña mala hasta que fail2ban bloquee la IP de Iris.
		return x, motivoRegistroSinProbar, nil
	case !x.TelefonoActivo || x.WssHuella == nil:
		return x, motivoTelefonoApagado, nil
	case m.cfg.TURN.Apagado:
		return x, motivoTelefonoApagado, nil
	}
	r, err := q.RelevoTelefono(ctx)
	if err != nil {
		return x, "", err
	}
	if !m.relevoListo(r) {
		return x, motivoTURN, nil
	}
	if ok, err := m.audioAceptado(ctx, q, x, r); err != nil || !ok {
		return x, motivoAudio, err
	}
	return x, "", nil
}

// audioAceptado: el relevo aceptaría el audio de esta centralita (las mismas reglas que aplica el
// relevo, más que su IP no sea la de la Issabel de otra empresa). Si no, no se entregan credenciales.
func (m *Modulo) audioAceptado(ctx context.Context, q *mensajeriabd.Queries, x mensajeriabd.TelefonoDeUsuarioRow, r mensajeriabd.MensajeriaTelefonoRelevo) (bool, error) {
	if x.AudioIp == nil {
		return false, nil
	}
	ip, err := netip.ParseAddr(*x.AudioIp)
	if err != nil {
		return false, nil
	}
	ip = ip.Unmap()
	if (!relevo.IPAudioValida(ip) && (!m.cfg.CentralitaLoopback || !ip.IsLoopback())) || (r.RelayIp != nil && *r.RelayIp == ip.String()) ||
		x.AudioPuertoMin < relevo.MinPuertoAudio || x.AudioPuertoMax > 65535 || x.AudioPuertoMin > x.AudioPuertoMax ||
		x.AudioPuertoMax-x.AudioPuertoMin+1 > relevo.MaxPuertosAudio {
		return false, nil
	}
	conflicto, err := q.AudioEnConflicto(ctx, x.CentralitaID)
	if err != nil {
		return false, err
	}
	return !conflicto, nil
}

// soloSesion: una persona con su sesión (cookie del panel o de la app); un token de API o una
// integración reciben 404.
func soloSesion(ctx context.Context) error {
	if err := soloPersonas(ctx); err != nil || contexto.SesionDe(ctx).ID == 0 {
		return nucleo.NoEncontrado("El teléfono no existe")
	}
	return nil
}

// Mi teléfono -------------------------------------------------------------------------------------------

// PuedeTelefono: lo que la persona puede hacer con su teléfono.
type PuedeTelefono struct {
	Llamar     bool `json:"llamar"`
	Transferir bool `json:"transferir"`
	Recibir    bool `json:"recibir"`
}

// LimiteTelefono: salientes externas de hoy (hora de Guatemala).
type LimiteTelefono struct {
	PorDia    int32 `json:"porDia"`
	UsadasHoy int32 `json:"usadasHoy"`
}

// TelefonoMio es GET /telefono.
type TelefonoMio struct {
	Disponible   bool            `json:"disponible"`
	Motivo       *string         `json:"motivo" nullable:"true" enum:"sin_centralita,sin_extension,extension_escritorio,sin_credencial,registro_sin_probar,telefono_apagado,turn_no_configurado,audio_no_configurado"`
	Extension    *string         `json:"extension" nullable:"true"`
	Dispositivos []string        `json:"dispositivos" doc:"Dónde se puede usar: panel y app (los dos llaman y reciben; la app recibe por su guardia)"`
	Puede        PuedeTelefono   `json:"puede"`
	Limite       LimiteTelefono  `json:"limite"`
	Guardia      GuardiaTelefono `json:"guardia" doc:"Recibir llamadas en la app (también cerrada): si está encendida y qué hace ahora"`
}

// EntradaAbrirTelefono es POST /telefono/abrir.
type EntradaAbrirTelefono struct {
	Dispositivo string `json:"dispositivo" enum:"panel,app" doc:"panel llama y recibe (se registra); app llama y contesta los timbres de su guardia (no se registra)"`
	// TimbreID: la app va a contestar esa entrante (el ticket hereda la conexión de su guardia).
	TimbreID *uuid.UUID `json:"timbreId,omitempty" doc:"Solo con dispositivo app: la llamada que suena en la app y se va a contestar. 410 timbre_terminado si ya no suena"`
}

// SIPTelefono: la identidad SIP de la extensión (sin contraseña).
type SIPTelefono struct {
	URI     string `json:"uri"`
	Usuario string `json:"usuario"`
	Dominio string `json:"dominio"`
	Nombre  string `json:"nombre"`
}

// SesionTelefono es la respuesta de abrir: con qué conectarse. Nunca trae la contraseña SIP.
type SesionTelefono struct {
	WS          string        `json:"ws" doc:"Ruta del WebSocket"`
	Ticket      string        `json:"ticket" doc:"Ticket de un solo uso (30 s)"`
	Protocolos  []string      `json:"protocolos" doc:"Los subprotocolos con que se abre el WebSocket: sip y iris-ticket.<ticket> (el ticket no va en la URL)"`
	TicketVence time.Time     `json:"ticketVence"`
	SIP         SIPTelefono   `json:"sip"`
	ICE         []ServidorICE `json:"ice" doc:"Servidores TURN con credencial efímera"`
	PoliticaIce string        `json:"politicaIce" enum:"relay" doc:"El audio siempre va por el relevo de Iris"`
	IceVence    time.Time     `json:"iceVence"`
}

// Llamar ------------------------------------------------------------------------------------------------

// EntradaLlamarTelefono es POST /telefono/llamar: uno de clienteId, ticketId, ordenId, usuarioId o numero.
type EntradaLlamarTelefono struct {
	ClienteID *int64  `json:"clienteId,omitempty" minimum:"1"`
	TicketID  *int64  `json:"ticketId,omitempty" minimum:"1"`
	OrdenID   *int64  `json:"ordenId,omitempty" minimum:"1"`
	UsuarioID *int64  `json:"usuarioId,omitempty" minimum:"1" doc:"Un compañero: su extensión"`
	Numero    *string `json:"numero,omitempty" maxLength:"20" doc:"Teclado: un número de Guatemala o una extensión o grupo del equipo"`
	Telefono  *string `json:"telefono,omitempty" enum:"principal,movil,contacto" doc:"Con clienteId, ticketId u ordenId: cuál de sus teléfonos"`
}

// MarshalJSON: a la auditoría nunca va el número del teclado.
func (e EntradaLlamarTelefono) MarshalJSON() ([]byte, error) {
	return json.Marshal(map[string]any{"cliente_id": e.ClienteID, "ticket_id": e.TicketID, "orden_id": e.OrdenID, "usuario_id": e.UsuarioID,
		"teclado": e.Numero != nil, "telefono": e.Telefono})
}

// MarcacionTelefono es la respuesta de llamar.
type MarcacionTelefono struct {
	Destino string    `json:"destino" doc:"La URI SIP que el teléfono marca (el puente solo deja pasar esta)"`
	Llamada *Llamada  `json:"llamada,omitempty" doc:"La llamada en marcando (ausente en una interna)"`
	Vence   time.Time `json:"vence" doc:"Hasta cuándo vale el destino"`
}

// EntradaLlamadaDirecta es POST /telefono/llamada-directa.
type EntradaLlamadaDirecta struct {
	OrdenID int64 `json:"ordenId" minimum:"1"`
}

// LlamadaDirecta: la llamada anotada y el número para abrir tel:.
type LlamadaDirecta struct {
	Llamada  Llamada `json:"llamada"`
	Telefono string  `json:"telefono" doc:"E.164 para abrir tel: en el celular"`
}

// PersonaDestino y DestinosTransferencia son GET /telefono/transferir/destinos.
type PersonaDestino struct {
	UsuarioID int64  `json:"usuarioId"`
	Nombre    string `json:"nombre"`
	Extension string `json:"extension"`
}

// DestinosTransferencia: personas y grupos de la empresa.
type DestinosTransferencia struct {
	Personas []PersonaDestino `json:"personas"`
	Grupos   []GrupoDestino   `json:"grupos"`
}

// GrupoDestino es un grupo activo.
type GrupoDestino struct {
	ID     int64  `json:"id"`
	Nombre string `json:"nombre"`
	Numero string `json:"numero"`
}

// nacionalGT: los 8 dígitos de un número de Guatemala (fijo o móvil: empieza por 2 a 7), o "".
func nacionalGT(crudo string) string {
	s := strings.TrimSpace(crudo)
	for _, c := range s {
		if (c < '0' || c > '9') && !strings.ContainsRune("+ -()", c) {
			return ""
		}
	}
	d := soloDigitos(s)
	if strings.HasPrefix(s, "+") && !strings.HasPrefix(d, "502") {
		return ""
	}
	if len(d) == 11 && strings.HasPrefix(d, "502") {
		d = d[3:]
	}
	if len(d) != 8 || d[0] < '2' || d[0] > '7' {
		return ""
	}
	return d
}

func (k *casosTelefono) destinoNoPermitido() *nucleo.Problema {
	return nucleo.ReglaNegocio("destino_no_permitido", "Solo números de Guatemala (8 dígitos) o extensiones y grupos de tu empresa")
}

type numeroResuelto struct {
	nacional   string
	clienteID  *int64
	servicioID *int64
	ticketID   *int64
	ordenID    *int64
	// externo: desde el ticket de un cliente de otro servidor Argos.
	externo bool
}

// elegirTelefono: el teléfono pedido (o el primero que exista en el orden de fábrica).
func elegirTelefono(pedido *string, orden []string, tels map[string]string) (string, error) {
	if pedido != nil {
		orden = []string{*pedido}
	}
	for _, t := range orden {
		if v := strings.TrimSpace(tels[t]); v != "" {
			return v, nil
		}
	}
	return "", nucleo.ReglaNegocio("sin_contacto", "No tiene un teléfono de ese tipo")
}

func (m *Modulo) telefonosCliente(ctx context.Context, q *mensajeriabd.Queries, cliente int64, servicio *int64) (map[string]string, error) {
	return telefonosDeCliente(ctx, q, empresaDeCtx(ctx), cliente, servicio)
}

// telefonosDeCliente: principal y móvil del cliente y el contacto en sitio del servicio (o del
// primero que lo tenga), de la instantánea de Argos en la empresa.
func telefonosDeCliente(ctx context.Context, q *mensajeriabd.Queries, empresa, cliente int64, servicio *int64) (map[string]string, error) {
	c, err := q.ClienteInstantaneaEnEmpresa(ctx, mensajeriabd.ClienteInstantaneaEnEmpresaParams{ID: cliente, Empresa: empresa})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nucleo.NoEncontrado("El cliente no existe")
	}
	if err != nil {
		return nil, err
	}
	tels := map[string]string{"principal": c.Telefono, "movil": c.Movil}
	ss, err := q.ServiciosInstantanea(ctx, cliente)
	if err != nil {
		return nil, err
	}
	for _, s := range ss {
		if (servicio == nil || s.ID == *servicio) && strings.TrimSpace(s.ContactoTelefono) != "" {
			tels["contacto"] = s.ContactoTelefono
			break
		}
	}
	return tels, nil
}

// telefonosExternos: los de un ticket de un cliente de otro servidor Argos. La copia guarda uno solo (el
// móvil o, si no tiene, el fijo): vale como principal y como móvil. Un campo puede traer varios números:
// el primero, que es el que muestra la ficha.
func telefonosExternos(tk soporte.Ticket) map[string]string {
	primero := func(campo *string) string {
		if campo == nil {
			return ""
		}
		ts := formato.Telefonos("telefono", *campo)
		if len(ts) == 0 {
			return ""
		}
		if ts[0].E164 != nil {
			return *ts[0].E164
		}
		return ts[0].Original
	}
	tels := map[string]string{"contacto": primero(tk.Contacto.Telefono)}
	if tk.ClienteExterno != nil {
		tels["principal"] = primero(tk.ClienteExterno.Telefono)
		tels["movil"] = tels["principal"]
	}
	return tels
}

// verOrden: la orden si quien pide la ve (ordenes.ver, o ordenes.ver_propias si es suya); si no, 404.
func (m *Modulo) verOrden(ctx context.Context, id int64) (campo.OrdenDetalle, error) {
	if m.cfg.Campo == nil {
		return campo.OrdenDetalle{}, noDisponible("Las órdenes")
	}
	if contexto.PermisosDe(ctx).Tiene(string(nucleo.PermOrdenesVer)) {
		return m.cfg.Campo.VerOrden.Ejecutar(ctx, campo.EntradaVerOrden{ID: id})
	}
	if contexto.PermisosDe(ctx).Tiene(string(nucleo.PermOrdenesVerPropias)) {
		return m.cfg.Campo.VerOrdenPropia.Ejecutar(ctx, campo.EntradaVerOrden{ID: id})
	}
	return campo.OrdenDetalle{}, nucleo.NoEncontrado("La orden no existe")
}

// numeroDeOrden: contacto en sitio de la orden, móvil o principal del cliente (o el pedido).
func (m *Modulo) numeroDeOrden(ctx context.Context, q *mensajeriabd.Queries, id int64, pedido *string) (campo.OrdenDetalle, string, error) {
	o, err := m.verOrden(ctx, id)
	if err != nil {
		return o, "", err
	}
	tels := map[string]string{}
	if o.ClienteID != nil {
		if tels, err = m.telefonosCliente(ctx, q, *o.ClienteID, o.ServicioID); err != nil {
			var p *nucleo.Problema
			if !errors.As(err, &p) {
				return o, "", err
			}
			tels = map[string]string{}
		}
	}
	if o.Contacto.Telefono != nil && strings.TrimSpace(*o.Contacto.Telefono) != "" {
		tels["contacto"] = *o.Contacto.Telefono
	}
	n, err := elegirTelefono(pedido, []string{"contacto", "movil", "principal"}, tels)
	return o, n, err
}

func (m *Modulo) nuevosCasosTelefonoPersona(k *casosTelefono) {
	k.Mio = auditoria.Nuevo(auditoria.Caso[struct{}, TelefonoMio]{
		Accion: "telefono.ver", Acceso: auditoria.Autenticado, AuditarExito: sinAuditar[TelefonoMio],
		Logica: func(ctx context.Context, t *auditoria.Tx, _ struct{}) (TelefonoMio, error) {
			if err := soloSesion(ctx); err != nil {
				return TelefonoMio{}, err
			}
			q := mensajeriabd.New(t)
			x, motivo, err := m.telefonoDisponible(ctx, q)
			if err != nil {
				return TelefonoMio{}, err
			}
			p := contexto.PermisosDe(ctx)
			out := TelefonoMio{Disponible: motivo == "", Dispositivos: []string{}, Puede: PuedeTelefono{Llamar: p.Tiene(string(nucleo.PermCentralitaLlamar)),
				Transferir: p.Tiene(string(nucleo.PermCentralitaTransferir))}}
			if motivo != "" {
				out.Motivo = &motivo
			} else {
				out.Dispositivos = []string{"panel", "app"}
				out.Puede.Recibir = true
			}
			if motivo != motivoSinCentralita && motivo != motivoSinExtension {
				e := x.Extension
				out.Extension = &e
				out.Limite.PorDia = x.LlamadasPorUsuarioDia
				n, err := q.ContarLlamadasPuenteDia(ctx, mensajeriabd.ContarLlamadasPuenteDiaParams{UsuarioID: contexto.ActorDe(ctx).ID, Desde: inicioDia(m.ahora())})
				if err != nil {
					return TelefonoMio{}, err
				}
				out.Limite.UsadasHoy = n
			}
			if !out.Disponible {
				out.Puede = PuedeTelefono{}
			}
			if g, err := q.GuardiaDeUsuario(ctx, contexto.ActorDe(ctx).ID); err == nil {
				out.Guardia = guardiaDe(&g)
			} else if !errors.Is(err, pgx.ErrNoRows) {
				return TelefonoMio{}, err
			}
			return out, nil
		},
	})
	k.Abrir = auditoria.Nuevo(auditoria.Caso[EntradaAbrirTelefono, SesionTelefono]{
		Accion: "telefono.abrir", Acceso: auditoria.Autenticado,
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaAbrirTelefono) (SesionTelefono, error) {
			if err := soloSesion(ctx); err != nil {
				return SesionTelefono{}, err
			}
			if in.Dispositivo != "panel" && in.Dispositivo != "app" {
				return SesionTelefono{}, campoCentralita("dispositivo", "panel o app")
			}
			if in.TimbreID != nil && in.Dispositivo != "app" {
				return SesionTelefono{}, campoCentralita("timbreId", "solo con dispositivo app")
			}
			q := mensajeriabd.New(t)
			if in.TimbreID != nil {
				// Contestar una entrante de la guardia: el timbre es de esta persona, en esta empresa (si no, 404,
				// antes que cualquier otra regla) y sigue sonando. Uno solo lo contesta: «contestando» ya no.
				tb, err := q.TimbreParaCambiar(ctx, *in.TimbreID)
				if errors.Is(err, pgx.ErrNoRows) || (err == nil && (tb.UsuarioID != contexto.ActorDe(ctx).ID || derefEmpresa(tb.EmpresaID) != empresaDeCtx(ctx))) {
					return SesionTelefono{}, nucleo.NoEncontrado("timbre")
				}
				if err != nil {
					return SesionTelefono{}, err
				}
				if tb.Estado != timbreSonando || !tb.VenceEn.After(m.ahora()) {
					return SesionTelefono{}, timbreTerminado()
				}
			}
			x, motivo, err := m.telefonoDisponible(ctx, q)
			if err != nil {
				return SesionTelefono{}, err
			}
			if motivo != "" {
				return SesionTelefono{}, problemaTelefono(motivo)
			}
			// Con varias contraseñas rechazadas seguidas no se abre (fail2ban bloquearía a Iris); con alguna,
			// el teléfono toma el turno de REGISTER de la centralita y el ticket lo lleva (B8).
			if err := m.limitarRechazos(ctx, q, x.CentralitaID); err != nil {
				return SesionTelefono{}, err
			}
			turno, err := m.turnoTelefono(ctx, q, x.CentralitaID, nil)
			if err != nil {
				return SesionTelefono{}, err
			}
			ahora := m.ahora()
			if err := q.BorrarTicketsTelefono(ctx, ahora.Add(-time.Hour)); err != nil {
				return SesionTelefono{}, err
			}
			// Como mucho 6 por minuto y persona, y 120 por empresa (cada uno reemplaza la conexión anterior y
			// da otra credencial TURN). Con candado: dos pedidos a la vez no cuentan lo mismo.
			empresa := empresaDeCtx(ctx)
			if err := q.CandadoChat(ctx, "telefono:abrir:"+strconv.FormatInt(contexto.ActorDe(ctx).ID, 10)); err != nil {
				return SesionTelefono{}, err
			}
			if err := q.CandadoChat(ctx, "telefono:abrir:e"+strconv.FormatInt(empresa, 10)); err != nil {
				return SesionTelefono{}, err
			}
			desde := ahora.Add(vidaTicketTelefono - time.Minute)
			n, err := q.TicketsTelefonoRecientes(ctx, mensajeriabd.TicketsTelefonoRecientesParams{UsuarioID: contexto.ActorDe(ctx).ID, Desde: desde})
			if err != nil {
				return SesionTelefono{}, err
			}
			ne, err := q.TicketsTelefonoRecientesEmpresa(ctx, mensajeriabd.TicketsTelefonoRecientesEmpresaParams{Empresa: empresa, Desde: desde})
			if err != nil {
				return SesionTelefono{}, err
			}
			if n >= maxAbrirPorMinuto || ne >= maxAbrirPorMinutoEmpresa {
				return SesionTelefono{}, nucleo.NuevoProblema(http.StatusTooManyRequests, "demasiados_intentos", "Demasiados intentos",
					"Se abrió el teléfono muchas veces seguidas: espera un minuto").ConCabecera("Retry-After", "60")
			}
			crudo := make([]byte, 32)
			if _, err := rand.Read(crudo); err != nil {
				return SesionTelefono{}, err
			}
			ticket := base64.RawURLEncoding.EncodeToString(crudo)
			h := sha256.Sum256([]byte(ticket))
			actor := contexto.ActorDe(ctx)
			vence := ahora.Add(vidaTicketTelefono)
			if in.TimbreID != nil {
				// Ya validado arriba (con la fila bloqueada): pasa a «contestando», que no se contesta dos veces.
				if ok, err := m.cambiarTimbre(ctx, t, q, *in.TimbreID, timbreContestando); err != nil {
					return SesionTelefono{}, err
				} else if !ok {
					return SesionTelefono{}, timbreTerminado()
				}
				t.Anotar(map[string]any{"timbre_id": *in.TimbreID})
				id := *in.TimbreID
				t.AlConfirmar(func(context.Context) { m.guardias.avisarTimbre(id) })
			}
			if err := q.InsertarTicketTelefono(ctx, mensajeriabd.InsertarTicketTelefonoParams{Hash: h[:], UsuarioID: actor.ID, EmpresaID: ptrEmpresa(empresaDeCtx(ctx)),
				ExtensionID: x.ID, Dispositivo: in.Dispositivo, SesionID: contexto.SesionDe(ctx).ID, ExpiraEn: vence, TurnoHasta: turno, TimbreID: pgUUID(in.TimbreID)}); err != nil {
				return SesionTelefono{}, err
			}
			t.FijarEntidad("centralita_extension", x.ID)
			nombre := ""
			if u, err := q.UsuarioDeEmpresaActivo(ctx, mensajeriabd.UsuarioDeEmpresaActivoParams{Usuario: actor.ID, Empresa: 0}); err == nil {
				nombre = u.Nombre
			}
			rv, listo, err := m.relevoParaAbrir(ctx, q)
			if err != nil {
				return SesionTelefono{}, err
			}
			if !listo {
				return SesionTelefono{}, problemaTelefono(motivoTURN)
			}
			ice, iceVence := credencialTURN(rv, m.cfg.TURN.Vida, actor.ID, empresaDeCtx(ctx), ahora)
			return SesionTelefono{WS: RutaTelefonoSIP, Ticket: ticket, Protocolos: []string{"sip", ProtocoloTicket + ticket}, TicketVence: vence,
				SIP: SIPTelefono{URI: "sip:" + *x.SipUsuario + "@" + x.Dominio, Usuario: *x.SipUsuario, Dominio: x.Dominio, Nombre: nombre},
				ICE: []ServidorICE{ice}, PoliticaIce: "relay", IceVence: iceVence}, nil
		},
	})
	k.Llamar = auditoria.Nuevo(auditoria.Caso[EntradaLlamarTelefono, MarcacionTelefono]{
		Accion: "telefono.llamar", Permiso: nucleo.PermCentralitaLlamar,
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaLlamarTelefono) (MarcacionTelefono, error) {
			if err := soloSesion(ctx); err != nil {
				return MarcacionTelefono{}, err
			}
			n := 0
			for _, v := range []bool{in.ClienteID != nil, in.TicketID != nil, in.OrdenID != nil, in.UsuarioID != nil, in.Numero != nil} {
				if v {
					n++
				}
			}
			if n != 1 {
				return MarcacionTelefono{}, campoCentralita("clienteId", "Indica uno: clienteId, ticketId, ordenId, usuarioId o numero")
			}
			q := mensajeriabd.New(t)
			x, motivo, err := m.telefonoDisponible(ctx, q)
			if err != nil {
				return MarcacionTelefono{}, err
			}
			if motivo != "" {
				return MarcacionTelefono{}, problemaTelefono(motivo)
			}
			ahora := m.ahora()
			if in.TicketID != nil {
				// El ticket no cambia hasta el COMMIT: si se anonimiza a la vez, o ve esta llamada y borra su número,
				// o ya no hay número que marcar. Antes que las llamadas, en el mismo orden que la anonimización.
				if _, err := t.Exec(ctx, "SELECT 1 FROM soporte.tickets WHERE id = $1 FOR SHARE", *in.TicketID); err != nil {
					return MarcacionTelefono{}, err
				}
			}
			if err := m.cerrarMarcacionesVencidas(ctx, t, q, ahora); err != nil {
				return MarcacionTelefono{}, err
			}
			usuario := contexto.ActorDe(ctx).ID
			interna := func(numero string) (MarcacionTelefono, error) {
				if numero == x.Extension {
					return MarcacionTelefono{}, k.destinoNoPermitido()
				}
				t.FijarEntidad("centralita_extension", x.ID)
				t.Anotar(map[string]any{"interna": true, "extension": x.Extension})
				return MarcacionTelefono{Destino: "sip:" + numero + "@" + x.Dominio, Vence: ahora.Add(vidaMarcacion)}, nil
			}
			var r numeroResuelto
			switch {
			case in.UsuarioID != nil:
				e, err := q.ExtensionActivaDeUsuario(ctx, mensajeriabd.ExtensionActivaDeUsuarioParams{CentralitaID: x.CentralitaID, UsuarioID: *in.UsuarioID})
				if errors.Is(err, pgx.ErrNoRows) {
					return MarcacionTelefono{}, nucleo.ReglaNegocio("sin_extension", "Esa persona no tiene una extensión")
				}
				if err != nil {
					return MarcacionTelefono{}, err
				}
				return interna(e.Extension)
			case in.Numero != nil:
				d := soloDigitos(*in.Numero)
				if numeroInternoValido.MatchString(d) && d == strings.TrimSpace(*in.Numero) {
					if _, err := q.ExtensionActivaPorNumero(ctx, mensajeriabd.ExtensionActivaPorNumeroParams{CentralitaID: x.CentralitaID, Extension: d}); err == nil {
						return interna(d)
					} else if !errors.Is(err, pgx.ErrNoRows) {
						return MarcacionTelefono{}, err
					}
					if _, err := q.GrupoActivoPorNumero(ctx, mensajeriabd.GrupoActivoPorNumeroParams{CentralitaID: x.CentralitaID, Numero: d}); err == nil {
						return interna(d)
					} else if !errors.Is(err, pgx.ErrNoRows) {
						return MarcacionTelefono{}, err
					}
				}
				if r.nacional = nacionalGT(*in.Numero); r.nacional == "" {
					return MarcacionTelefono{}, k.destinoNoPermitido()
				}
				// La regla de una sola coincidencia (§3.4 del chat) para el cliente del teclado.
				cs, err := q.ClientesPorTelefonoInstantanea(ctx, mensajeriabd.ClientesPorTelefonoInstantaneaParams{Digitos: "502" + r.nacional, Empresa: empresaDeCtx(ctx)})
				if err != nil {
					return MarcacionTelefono{}, err
				}
				if len(cs) == 1 {
					r.clienteID = &cs[0].ID
				}
			case in.ClienteID != nil:
				if !contexto.PermisosDe(ctx).Tiene(string(nucleo.PermClientesVer)) {
					return MarcacionTelefono{}, nucleo.NoEncontrado("El cliente no existe")
				}
				tels, err := m.telefonosCliente(ctx, q, *in.ClienteID, nil)
				if err != nil {
					return MarcacionTelefono{}, err
				}
				num, err := elegirTelefono(in.Telefono, []string{"movil", "principal", "contacto"}, tels)
				if err != nil {
					return MarcacionTelefono{}, err
				}
				r.nacional, r.clienteID = nacionalGT(num), in.ClienteID
			case in.TicketID != nil:
				if m.cfg.Soporte == nil {
					return MarcacionTelefono{}, noDisponible("Los tickets")
				}
				tk, err := m.cfg.Soporte.VerTicket.Ejecutar(ctx, soporte.EntradaVerTicket{ID: *in.TicketID})
				if err != nil {
					return MarcacionTelefono{}, err
				}
				if tk.SoloAtencion {
					// De un cliente de otro servidor Argos: el número de la copia (o el contacto del ticket). La
					// llamada queda en el ticket y sin cliente: el suyo no es de este Argos, ni se busca por número.
					num, err := elegirTelefono(in.Telefono, []string{"movil", "principal", "contacto"}, telefonosExternos(tk))
					if err != nil {
						return MarcacionTelefono{}, err
					}
					r.nacional, r.ticketID, r.externo = nacionalGT(num), &tk.ID, true
					break
				}
				if tk.ClienteID == nil {
					return MarcacionTelefono{}, nucleo.ReglaNegocio("sin_contacto", "El ticket no tiene cliente")
				}
				tels, err := m.telefonosCliente(ctx, q, *tk.ClienteID, tk.ServicioID)
				if err != nil {
					return MarcacionTelefono{}, err
				}
				num, err := elegirTelefono(in.Telefono, []string{"movil", "principal", "contacto"}, tels)
				if err != nil {
					return MarcacionTelefono{}, err
				}
				r.nacional, r.clienteID, r.servicioID, r.ticketID = nacionalGT(num), tk.ClienteID, tk.ServicioID, &tk.ID
			case in.OrdenID != nil:
				o, num, err := m.numeroDeOrden(ctx, q, *in.OrdenID, in.Telefono)
				if err != nil {
					return MarcacionTelefono{}, err
				}
				r.nacional, r.clienteID, r.servicioID, r.ordenID = nacionalGT(num), o.ClienteID, o.ServicioID, &o.ID
			}
			if r.nacional == "" {
				return MarcacionTelefono{}, k.destinoNoPermitido()
			}
			// Límites: por persona y día, y simultáneas de la empresa. El candado va antes de contar: dos
			// llamar a la vez no pasan los dos.
			if err := q.CandadoChat(ctx, "telefono:simultaneas:"+strconv.FormatInt(empresaDeCtx(ctx), 10)); err != nil {
				return MarcacionTelefono{}, err
			}
			hoy, err := q.ContarLlamadasPuenteDia(ctx, mensajeriabd.ContarLlamadasPuenteDiaParams{UsuarioID: usuario, Desde: inicioDia(ahora)})
			if err != nil {
				return MarcacionTelefono{}, err
			}
			if hoy >= x.LlamadasPorUsuarioDia {
				return MarcacionTelefono{}, nucleo.ReglaNegocio("limite_llamadas", "Llegaste al límite de llamadas de hoy")
			}
			vivas, err := q.ContarLlamadasPuenteVivas(ctx, mensajeriabd.ContarLlamadasPuenteVivasParams{Empresa: empresaDeCtx(ctx), HaceMinuto: ahora.Add(-vidaMarcacion)})
			if err != nil {
				return MarcacionTelefono{}, err
			}
			if vivas >= x.LlamadasSimultaneas {
				return MarcacionTelefono{}, nucleo.Conflicto("llamadas_simultaneas", "Tu empresa tiene todas sus líneas ocupadas: intenta en un momento")
			}
			// Empresa de prueba: ninguna llamada sale por la centralita (docs/runbooks/demo.md §1.2).
			if err := rechazarDemo(ctx, t, ptrEmpresa(empresaDeCtx(ctx))); err != nil {
				return MarcacionTelefono{}, err
			}
			id, err := uuid.NewV7()
			if err != nil {
				return MarcacionTelefono{}, err
			}
			p := mensajeriabd.InsertarLlamadaPuenteParams{ID: id, IDExterno: "iris:" + id.String(), EmpresaID: ptrEmpresa(empresaDeCtx(ctx)), CentralitaID: x.CentralitaID,
				Numero: "+502" + r.nacional, ClienteID: r.clienteID, ServicioID: r.servicioID, UsuarioID: usuario, Extension: x.Extension, SonoEn: ahora,
				SuenaHasta: ahora.Add(CentralitaSonandoMax), TicketID: r.ticketID, OrdenID: r.ordenID, DeTicketExterno: r.externo}
			if r.clienteID != nil {
				p.Asociacion, p.Coincidencias = texto("manual"), 1
				if in.Numero != nil {
					p.Asociacion = texto("automatica")
				}
			}
			l, err := q.InsertarLlamadaPuente(ctx, p)
			if err != nil {
				return MarcacionTelefono{}, err
			}
			t.FijarEntidad("centralita_llamada", l.ID)
			t.Anotar(map[string]any{"extension": x.Extension, "cliente_id": r.clienteID, "ticket_id": r.ticketID, "orden_id": r.ordenID})
			if err := t.Emitir("llamada.saliente_iniciada", map[string]any{"llamada_id": l.ID, "conversacion_id": nil, "empresa_id": l.EmpresaID, "canal_id": nil,
				"centralita_id": x.CentralitaID, "usuario_id": usuario, "devolucion_id": nil, "origen": "centralita", "puente": true, "orden_id": r.ordenID,
				"ticket_id": r.ticketID}); err != nil {
				return MarcacionTelefono{}, err
			}
			v, err := m.unaLlamada(ctx, q, l, false)
			if err != nil {
				return MarcacionTelefono{}, err
			}
			return MarcacionTelefono{Destino: "sip:iris-" + l.ID.String() + "@" + x.Dominio, Llamada: &v, Vence: ahora.Add(vidaMarcacion)}, nil
		},
	})
	k.Directa = auditoria.Nuevo(auditoria.Caso[EntradaLlamadaDirecta, LlamadaDirecta]{
		Accion: "telefono.llamada_directa", Permiso: nucleo.PermCentralitaLlamar,
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaLlamadaDirecta) (LlamadaDirecta, error) {
			if err := soloSesion(ctx); err != nil {
				return LlamadaDirecta{}, err
			}
			q := mensajeriabd.New(t)
			o, num, err := m.numeroDeOrden(ctx, q, in.OrdenID, nil)
			if err != nil {
				return LlamadaDirecta{}, err
			}
			id, err := uuid.NewV7()
			if err != nil {
				return LlamadaDirecta{}, err
			}
			l, e164, err := anotarDirecta(ctx, t, q, directa{id: id, empresa: o.EmpresaID, orden: o.ID, cliente: o.ClienteID, servicio: o.ServicioID,
				numero: num, usuario: contexto.ActorDe(ctx).ID, en: m.ahora()})
			if err != nil {
				return LlamadaDirecta{}, err
			}
			t.FijarEntidad("centralita_llamada", l.ID)
			v, err := m.unaLlamada(ctx, q, l, false)
			if err != nil {
				return LlamadaDirecta{}, err
			}
			return LlamadaDirecta{Llamada: v, Telefono: e164}, nil
		},
	})
	k.Destinos = auditoria.Nuevo(auditoria.Caso[struct{}, DestinosTransferencia]{
		Accion: "telefono.destinos", Permiso: nucleo.PermCentralitaTransferir, AuditarExito: sinAuditar[DestinosTransferencia],
		Logica: func(ctx context.Context, t *auditoria.Tx, _ struct{}) (DestinosTransferencia, error) {
			if err := soloSesion(ctx); err != nil {
				return DestinosTransferencia{}, err
			}
			q := mensajeriabd.New(t)
			out := DestinosTransferencia{Personas: []PersonaDestino{}, Grupos: []GrupoDestino{}}
			c, err := q.CentralitaDeEmpresa(ctx, empresaDeCtx(ctx))
			if errors.Is(err, pgx.ErrNoRows) {
				return out, nil
			}
			if err != nil {
				return out, err
			}
			xs, err := q.ExtensionesDeCentralita(ctx, c.ID)
			if err != nil {
				return out, err
			}
			yo := contexto.ActorDe(ctx).ID
			for _, x := range xs {
				if x.UsuarioID != yo {
					out.Personas = append(out.Personas, PersonaDestino{UsuarioID: x.UsuarioID, Nombre: x.UsuarioNombre, Extension: x.Extension})
				}
			}
			gs, err := q.GruposDeCentralita(ctx, c.ID)
			if err != nil {
				return out, err
			}
			for _, g := range gs {
				if g.Activo {
					out.Grupos = append(out.Grupos, GrupoDestino{ID: g.ID, Nombre: g.Nombre, Numero: g.Numero})
				}
			}
			return out, nil
		},
	})
}

// cerrarMarcacionesVencidas: las marcaciones de la persona que nunca mandaron su INVITE quedan
// fallidas (y cuentan para el límite del día).
func (m *Modulo) cerrarMarcacionesVencidas(ctx context.Context, t *auditoria.Tx, q *mensajeriabd.Queries, ahora time.Time) error {
	ls, err := q.MarcacionesVencidas(ctx, mensajeriabd.MarcacionesVencidasParams{UsuarioID: contexto.ActorDe(ctx).ID, Antes: ahora.Add(-vidaMarcacion)})
	if err != nil {
		return err
	}
	for _, l := range ls {
		l.Estado, l.MotivoFin, l.TerminadaEn = LlamadaFallida, texto("error_medio"), &ahora
		if _, err := guardarLlamadaCentralita(ctx, q, l); err != nil {
			return err
		}
		if err := t.Emitir("llamada.fallida", map[string]any{"llamada_id": l.ID, "conversacion_id": nil, "empresa_id": l.EmpresaID, "origen": "centralita",
			"motivo": "error_medio", "etapa": "marcacion"}); err != nil {
			return err
		}
	}
	return nil
}
