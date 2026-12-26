package mensajeria

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/netip"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria/ami"
	mensajeriabd "github.com/HCDestroyer/iris/apps/api/internal/mensajeria/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria/relevo"
	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria/sippuente"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
)

// El teléfono de Iris, etapa E4c (contratos/voz.md §3.12, «E4c: el teléfono dentro de Iris»): la
// administración (WSS de la Issabel, límites, grupos, credencial SIP de cada extensión y las pruebas).
// El puente está en telefono_puente.go y las llamadas en telefono_llamar.go.

// PuertoWSS es el WSS de Asterisk (http.conf). Otro solo si la instalación lo permite.
const PuertoWSS = 8089

// TelefonoCentralita es el teléfono de Iris de la empresa (dentro de Centralita). Nunca trae secretos.
type TelefonoCentralita struct {
	Activo                bool       `json:"activo"`
	WssPuerto             int32      `json:"wssPuerto"`
	WssRuta               string     `json:"wssRuta"`
	HuellaWss             *string    `json:"huellaWss" nullable:"true" doc:"SHA-256 del certificado del WSS que confirmó un administrador"`
	SipDominio            *string    `json:"sipDominio" nullable:"true" doc:"Dominio SIP de From/To (null = la dirección de la centralita)"`
	PrefijoSalida         string     `json:"prefijoSalida" doc:"Lo que se antepone a los 8 dígitos para salir por la troncal"`
	LlamadasPorUsuarioDia int32      `json:"llamadasPorUsuarioDia"`
	LlamadasSimultaneas   int32      `json:"llamadasSimultaneas"`
	ProbadoEn             *time.Time `json:"probadoEn" nullable:"true" doc:"La última prueba del WSS que pasó con los datos actuales (encender la exige)"`
	// RestriccionesConfirmadasEn: el administrador confirmó la configuración de la Issabel del runbook §9.3
	// (contexto que solo sale a Guatemala, sin transferencias por DTMF ni desvíos). Encender la exige.
	RestriccionesConfirmadasEn *time.Time `json:"restriccionesConfirmadasEn" nullable:"true" doc:"Cuándo el administrador confirmó las restricciones de la Issabel (runbook §9.3); encender la exige"`
	// Lo que el relevo de audio deja pasar para esta empresa (contratos/voz.md §3.12, «El relevo de audio»).
	AudioIP               *string `json:"audioIp" nullable:"true" doc:"La IP de audio de la Issabel: la única a la que el relevo manda audio de esta empresa (encender la exige)"`
	AudioPuertoMin        int32   `json:"audioPuertoMin" doc:"Rango de audio de la Issabel (rtp.conf), de fábrica 10000"`
	AudioPuertoMax        int32   `json:"audioPuertoMax" doc:"De fábrica 20000"`
	RelevoMaxAsignaciones int32   `json:"relevoMaxAsignaciones" doc:"Asignaciones del relevo abiertas a la vez en la empresa (de fábrica 40)"`
	// AudioMotivo: por qué no hay IP de audio (o por qué no se usa aún).
	AudioMotivo *string `json:"audioMotivo" nullable:"true" enum:"conflicto,host_cambiado,pendiente_prueba" doc:"Sin IP de audio (o sin audio en el relevo): conflicto (la IP es la Issabel de otra empresa activa que ya la usaba; en GET /centralita se calcula en vivo, también con la IP puesta), host_cambiado (cambió el host y la IP la había puesto quien opera en todas las empresas: hay que volver a fijarla) o pendiente_prueba (se copia la del host nuevo cuando pase la prueba del AMI)"`
}

func telefonoCentralitaDe(f mensajeriabd.MensajeriaCentralita) TelefonoCentralita {
	return TelefonoCentralita{Activo: f.TelefonoActivo, WssPuerto: f.WssPuerto, WssRuta: f.WssRuta, HuellaWss: f.WssHuella, SipDominio: f.SipDominio,
		PrefijoSalida: f.PrefijoSalida, LlamadasPorUsuarioDia: f.LlamadasPorUsuarioDia, LlamadasSimultaneas: f.LlamadasSimultaneas, ProbadoEn: f.TelefonoProbadoEn,
		RestriccionesConfirmadasEn: f.RestriccionesConfirmadasEn, AudioIP: f.AudioIp, AudioPuertoMin: f.AudioPuertoMin, AudioPuertoMax: f.AudioPuertoMax,
		RelevoMaxAsignaciones: f.RelevoMaxAsignaciones, AudioMotivo: audioMotivo(f)}
}

func audioMotivo(f mensajeriabd.MensajeriaCentralita) *string {
	if f.AudioSigueHost {
		m := "pendiente_prueba"
		return &m
	}
	return f.AudioMotivo
}

func telefonoAuditable(f mensajeriabd.MensajeriaCentralita) map[string]any {
	return map[string]any{"telefono_activo": f.TelefonoActivo, "wss_puerto": f.WssPuerto, "wss_ruta": f.WssRuta, "wss_huella": f.WssHuella,
		"sip_dominio": f.SipDominio, "prefijo_salida": f.PrefijoSalida, "llamadas_por_usuario_dia": f.LlamadasPorUsuarioDia,
		"llamadas_simultaneas": f.LlamadasSimultaneas, "restricciones_confirmadas": f.RestriccionesConfirmadasEn != nil, "audio_ip": f.AudioIp,
		"audio_puerto_min": f.AudioPuertoMin, "audio_puerto_max": f.AudioPuertoMax, "relevo_max_asignaciones": f.RelevoMaxAsignaciones,
		"audio_motivo": audioMotivo(f)}
}

var (
	rutaWSS       = regexp.MustCompile(`^/[A-Za-z0-9/_.-]{0,63}$`)
	prefijoSalida = regexp.MustCompile(`^[0-9]{0,6}$`)
	sipUsuario    = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,64}$`)
	// numeroInternoValido: lo que el teléfono marca o transfiere dentro de la Issabel (extensiones y
	// grupos). De 2 a 6 cifras: con 8 o más, una ruta de salida podría mandarlo a la calle.
	numeroInternoValido = regexp.MustCompile(`^[0-9]{2,6}$`)
)

func (m *Modulo) validarPuertoWSS(p int32) error {
	if p == PuertoWSS || slices.Contains(m.cfg.CentralitaPuertos, int(p)) {
		return nil
	}
	return nucleo.ReglaNegocio("puerto_no_permitido", "Solo el WSS de Asterisk en el puerto 8089")
}

// dominioSIP: el dominio de From/To (el de la centralita si no hay otro).
func dominioSIP(f mensajeriabd.MensajeriaCentralita) string {
	if f.SipDominio != nil && *f.SipDominio != "" {
		return *f.SipDominio
	}
	return f.Host
}

func (m *Modulo) opcionesWSS(host string, puerto int32, ruta, huella string) sippuente.OpcionesWSS {
	return sippuente.OpcionesWSS{Host: host, Puerto: int(puerto), Ruta: ruta, Huella: huella, Plazo: m.cfg.CentralitaPlazo, Control: m.redInstalacion(m.cfg.CentralitaLoopback).control()}
}

// Configurar --------------------------------------------------------------------------------------------

// EntradaTelefonoCentralita es POST /centralitas/{id}/telefono.
type EntradaTelefonoCentralita struct {
	ID                    int64   `json:"-"`
	Version               int32   `json:"version" minimum:"1"`
	WssPuerto             int32   `json:"wssPuerto,omitempty" minimum:"1" maximum:"65535" doc:"8089 de fábrica"`
	WssRuta               string  `json:"wssRuta,omitempty" maxLength:"64" doc:"/ws de fábrica"`
	HuellaWss             string  `json:"huellaWss" minLength:"64" maxLength:"95" doc:"La huella que mostró «Probar» y que el administrador comparó con la de Issabel"`
	SipDominio            *string `json:"sipDominio,omitempty" maxLength:"253" doc:"Vacío = la dirección de la centralita"`
	PrefijoSalida         string  `json:"prefijoSalida" maxLength:"6" pattern:"^[0-9]{0,6}$"`
	LlamadasPorUsuarioDia int32   `json:"llamadasPorUsuarioDia" minimum:"1" maximum:"300"`
	LlamadasSimultaneas   int32   `json:"llamadasSimultaneas" minimum:"1" maximum:"100"`
	// ConfirmoRestricciones: «Confirmo que la Issabel está configurada como dice la guía (§9.3)».
	// AudioIP: null = sin cambio; "" = quitarla (apaga el teléfono).
	AudioIP               *string `json:"audioIp,omitempty" maxLength:"45" doc:"La IP de audio de la Issabel (la que ve Iris por la VPN o la red local). Ausente: sin cambio; vacía: quitarla (apaga el teléfono)"`
	AudioPuertoMin        int32   `json:"audioPuertoMin,omitempty" minimum:"1024" maximum:"65535" doc:"Ausente: sin cambio (de fábrica 10000)"`
	AudioPuertoMax        int32   `json:"audioPuertoMax,omitempty" minimum:"1024" maximum:"65535" doc:"Ausente: sin cambio (de fábrica 20000)"`
	RelevoMaxAsignaciones int32   `json:"relevoMaxAsignaciones,omitempty" minimum:"1" maximum:"200" doc:"Ausente: sin cambio (de fábrica 40)"`
	ConfirmoRestricciones bool    `json:"confirmoRestricciones,omitempty" doc:"El administrador confirma la configuración de la Issabel del runbook §9.3: las extensiones del teléfono de Iris en un contexto que solo sale a Guatemala (prefijo + 8 dígitos) y a extensiones y grupos, TRANSFER_CONTEXT a ese contexto, sin las opciones T/t de Dial, desvíos ignorados y la ruta de salida sin internacionales. Sin esto no se puede encender"`
}

// EntradaCambioTelefono: activar y desactivar el teléfono.
type EntradaCambioTelefono struct {
	ID      int64 `json:"-"`
	Version int32 `json:"version" minimum:"1"`
}

// aplicarAudio: la IP de audio de la Issabel, su rango y el límite del relevo de la empresa. Sin IP de
// audio el teléfono queda apagado (el relevo no tendría a dónde mandar el audio).
func (m *Modulo) aplicarAudio(ctx context.Context, q *mensajeriabd.Queries, f *mensajeriabd.MensajeriaCentralita, in EntradaTelefonoCentralita) error {
	if in.AudioIP != nil {
		v := strings.TrimSpace(*in.AudioIP)
		if v == "" {
			f.AudioIp, f.TelefonoActivo, f.AudioSigueHost, f.AudioMotivo = nil, false, false, nil
		} else {
			ip, err := netip.ParseAddr(v)
			if err != nil {
				return campoCentralita("audioIp", "Escribe la IP de la Issabel (p. ej. 10.20.0.5), sin puerto")
			}
			ip = ip.Unmap()
			if !relevo.IPAudioValida(ip) && (!m.cfg.CentralitaLoopback || !ip.IsLoopback()) {
				return campoCentralita("audioIp", "Esa IP no se permite (loopback, link-local, multicast, de red o de difusión)")
			}
			txt := ip.String()
			// Quien solo administra su empresa solo puede poner la IP de su propia centralita (la que ya usa
			// Iris para el AMI): así no apunta el relevo a la Issabel de otra empresa ni a otro servicio de
			// la VPN. Otra IP, o una centralita con nombre (no se resuelve DNS aquí), la pone quien opera
			// en todas las empresas.
			if derefTexto(f.AudioIp) != txt && !operaTodaLaInstalacion(ctx) {
				host, err := netip.ParseAddr(strings.TrimSpace(f.Host))
				switch {
				case err != nil:
					return nucleo.Prohibido("Tu centralita usa un nombre (no una IP): la IP de audio la pone quien administra toda la instalación")
				case host.Unmap() != ip:
					return nucleo.Prohibido(fmt.Sprintf("La IP de audio tiene que ser la de tu centralita (%s); otra la pone quien administra toda la instalación", host.Unmap()))
				}
			}
			r, err := q.RelevoTelefono(ctx)
			if err != nil {
				return err
			}
			if r.RelayIp != nil && *r.RelayIp == txt {
				return campoCentralita("audioIp", "Es la IP de relevo de este servidor: escribe la de la Issabel")
			}
			if err := q.BloquearAudioIP(ctx); err != nil {
				return err
			}
			// No puede ser la Issabel de otra empresa: otra centralita activa y probada con esa IP y otro host
			// (también si es la de su propio host: la que ya estaba no pierde su audio).
			otra, err := q.AudioIPDeOtraIssabel(ctx, mensajeriabd.AudioIPDeOtraIssabelParams{Ip: &txt, ID: f.ID, Host: f.Host})
			if err != nil {
				return err
			}
			if otra > 0 {
				return nucleo.ReglaNegocio("audio_ip_en_uso", "Esa IP de audio es de la Issabel de otra empresa (otra centralita la usa con otro host)")
			}
			f.AudioIp, f.AudioSigueHost, f.AudioMotivo = &txt, false, nil
		}
	}
	if in.AudioPuertoMin != 0 {
		f.AudioPuertoMin = in.AudioPuertoMin
	}
	if in.AudioPuertoMax != 0 {
		f.AudioPuertoMax = in.AudioPuertoMax
	}
	// Desde 10000 (nunca RADIUS 1812/1813, CoA 3799 ni SIP 5060/5061) y de a lo más 20001 puertos.
	if f.AudioPuertoMin < relevo.MinPuertoAudio || f.AudioPuertoMax > 65535 || f.AudioPuertoMin > f.AudioPuertoMax ||
		f.AudioPuertoMax-f.AudioPuertoMin+1 > relevo.MaxPuertosAudio {
		return campoCentralita("audioPuertoMin", "De 10000 a 65535, el primero no mayor que el último y a lo más 20001 puertos (rtp.conf)")
	}
	if in.RelevoMaxAsignaciones != 0 {
		if in.RelevoMaxAsignaciones < 1 || in.RelevoMaxAsignaciones > 200 {
			return campoCentralita("relevoMaxAsignaciones", "De 1 a 200")
		}
		f.RelevoMaxAsignaciones = in.RelevoMaxAsignaciones
	}
	return nil
}

// audioTrasCambioDeHost: al cambiar el host, la IP de audio se quita en la misma transacción. Si era la
// del host anterior, queda pendiente de copiar la del host nuevo cuando pase la prueba del AMI
// (audioTrasProbar): un host sin probar no le quita el audio a ninguna otra empresa. Si era otra (la puso
// quien opera en todas las empresas), queda con el motivo host_cambiado y hay que volver a fijarla.
func audioTrasCambioDeHost(f *mensajeriabd.MensajeriaCentralita, antes mensajeriabd.MensajeriaCentralita, host string) bool {
	if strings.EqualFold(host, antes.Host) {
		return false
	}
	switch {
	case antes.AudioIp != nil && strings.EqualFold(*antes.AudioIp, antes.Host), antes.AudioSigueHost:
		f.AudioIp, f.AudioSigueHost, f.AudioMotivo = nil, true, nil
	case antes.AudioIp != nil:
		motivo := "host_cambiado"
		f.AudioIp, f.AudioSigueHost, f.AudioMotivo = nil, false, &motivo
	default:
		return false
	}
	f.TelefonoActivo = false
	return true
}

// audioTrasProbar: pasó la prueba del AMI con el host nuevo. Con el candado de las IP de audio, copia la
// del host (si es una IP permitida y no es la Issabel de otra empresa activa que ya la usaba); si no,
// queda sin audio con su motivo. Nunca deja fuera a la centralita que ya estaba.
func (m *Modulo) audioTrasProbar(ctx context.Context, q *mensajeriabd.Queries, f *mensajeriabd.MensajeriaCentralita) error {
	if !f.AudioSigueHost {
		return nil
	}
	if err := q.BloquearAudioIP(ctx); err != nil {
		return err
	}
	f.AudioSigueHost = false
	ip, err := netip.ParseAddr(f.Host)
	if err != nil || (!relevo.IPAudioValida(ip.Unmap()) && (!m.cfg.CentralitaLoopback || !ip.Unmap().IsLoopback())) {
		motivo := "host_cambiado"
		f.AudioIp, f.AudioMotivo = nil, &motivo
		return nil
	}
	txt := ip.Unmap().String()
	otra, err := q.AudioIPDeOtraIssabel(ctx, mensajeriabd.AudioIPDeOtraIssabelParams{Ip: &txt, ID: f.ID, Host: f.Host})
	if err != nil {
		return err
	}
	if otra > 0 {
		motivo := "conflicto"
		f.AudioIp, f.AudioMotivo = nil, &motivo
		return nil
	}
	f.AudioIp, f.AudioMotivo = &txt, nil
	return nil
}

func (m *Modulo) guardarTelefono(ctx context.Context, q *mensajeriabd.Queries, f mensajeriabd.MensajeriaCentralita) (mensajeriabd.MensajeriaCentralita, error) {
	return q.GuardarTelefonoCentralita(ctx, mensajeriabd.GuardarTelefonoCentralitaParams{ID: f.ID, TelefonoActivo: f.TelefonoActivo, WssPuerto: f.WssPuerto,
		WssRuta: f.WssRuta, WssHuella: f.WssHuella, SipDominio: f.SipDominio, PrefijoSalida: f.PrefijoSalida, LlamadasPorUsuarioDia: f.LlamadasPorUsuarioDia,
		LlamadasSimultaneas: f.LlamadasSimultaneas, TelefonoProbadoEn: f.TelefonoProbadoEn, RestriccionesConfirmadasEn: f.RestriccionesConfirmadasEn,
		AudioIp: f.AudioIp, AudioPuertoMin: f.AudioPuertoMin, AudioPuertoMax: f.AudioPuertoMax, RelevoMaxAsignaciones: f.RelevoMaxAsignaciones,
		AudioSigueHost: f.AudioSigueHost, AudioMotivo: f.AudioMotivo})
}

type casosTelefono struct {
	Configurar    *auditoria.Caso[EntradaTelefonoCentralita, Centralita]
	Activar       *auditoria.Caso[EntradaCambioTelefono, Centralita]
	Desactivar    *auditoria.Caso[EntradaCambioTelefono, Centralita]
	Probar        *ProbarTelefono
	Grupos        *auditoria.Caso[EntradaVerCentralita, ListaGrupos]
	CrearGrupo    *auditoria.Caso[EntradaCrearGrupo, GrupoCentralita]
	EditarGrupo   *auditoria.Caso[EntradaEditarGrupo, GrupoCentralita]
	Extension     *auditoria.Caso[EntradaTelefonoExtension, Extension]
	ProbarReg     *ProbarRegistro
	Mio           *auditoria.Caso[struct{}, TelefonoMio]
	Abrir         *auditoria.Caso[EntradaAbrirTelefono, SesionTelefono]
	Llamar        *auditoria.Caso[EntradaLlamarTelefono, MarcacionTelefono]
	Directa       *auditoria.Caso[EntradaLlamadaDirecta, LlamadaDirecta]
	Destinos      *auditoria.Caso[struct{}, DestinosTransferencia]
	conectar      *auditoria.Caso[entradaConectar, conexionTelefono]
	invitar       *auditoria.Caso[entradaInvitar, sippuente.Destino]
	transferir    *auditoria.Caso[entradaTransferir, string]
	hecho         *auditoria.Caso[entradaHechoPuente, bool]
	revalidar     *auditoria.Caso[entradaRevalidar, struct{}]
	cerrarConexio *auditoria.Caso[entradaCerrarConexion, struct{}]
	tomarConexion *auditoria.Caso[conexionTelefono, struct{}]
	credenciales  *auditoria.Caso[entradaCredenciales, struct{}]
	// rechazoPuente: suma el rechazo a la centralita como sistema (no depende de la sesión ni de la
	// extensión de la persona).
	rechazoPuente *auditoria.Caso[entradaRechazoPuente, struct{}]
	// Guardia: recibir llamadas en la app (telefono_guardia.go).
	Guardia casosGuardia
}

func nuevosCasosTelefono(m *Modulo) casosTelefono {
	k := casosTelefono{
		Configurar: auditoria.Nuevo(auditoria.Caso[EntradaTelefonoCentralita, Centralita]{
			Accion: "centralita.telefono", Permiso: nucleo.PermCentralitaConfigurar,
			Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaTelefonoCentralita) (Centralita, error) {
				q := mensajeriabd.New(t)
				f, err := m.centralitaParaCambiar(ctx, q, in.ID, in.Version)
				if err != nil {
					return Centralita{}, err
				}
				if in.WssPuerto == 0 {
					in.WssPuerto = PuertoWSS
				}
				if in.WssRuta == "" {
					in.WssRuta = "/ws"
				}
				if err := m.validarPuertoWSS(in.WssPuerto); err != nil {
					return Centralita{}, err
				}
				if !rutaWSS.MatchString(in.WssRuta) {
					return Centralita{}, campoCentralita("wssRuta", "Empieza con / y solo lleva letras, números, /, _, . y -")
				}
				huella := normalizarHuella(in.HuellaWss)
				if !huellaCentralita.MatchString(huella) {
					return Centralita{}, campoCentralita("huellaWss", "La huella debe ser el SHA-256 del certificado (64 caracteres hexadecimales)")
				}
				var dominio *string
				if in.SipDominio != nil && strings.TrimSpace(*in.SipDominio) != "" {
					d := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(*in.SipDominio), "."))
					if !hostCentralita.MatchString(d) || len(d) > 253 {
						return Centralita{}, campoCentralita("sipDominio", "Escribe un nombre de dominio o una IP, sin sip: ni puerto")
					}
					dominio = &d
				}
				if !prefijoSalida.MatchString(in.PrefijoSalida) {
					return Centralita{}, campoCentralita("prefijoSalida", "Hasta 6 dígitos")
				}
				if in.LlamadasPorUsuarioDia < 1 || in.LlamadasPorUsuarioDia > 300 || in.LlamadasSimultaneas < 1 || in.LlamadasSimultaneas > 100 {
					return Centralita{}, campoCentralita("llamadasPorUsuarioDia", "Fuera de rango")
				}
				antes := f
				if err := m.aplicarAudio(ctx, q, &f, in); err != nil {
					return Centralita{}, err
				}
				cambiaConexion := in.WssPuerto != f.WssPuerto || in.WssRuta != f.WssRuta || f.WssHuella == nil || *f.WssHuella != huella ||
					derefTexto(dominio) != derefTexto(f.SipDominio)
				f.WssPuerto, f.WssRuta, f.WssHuella, f.SipDominio, f.PrefijoSalida = in.WssPuerto, in.WssRuta, &huella, dominio, in.PrefijoSalida
				f.LlamadasPorUsuarioDia, f.LlamadasSimultaneas = in.LlamadasPorUsuarioDia, in.LlamadasSimultaneas
				if cambiaConexion {
					// Otros datos del WSS: hay que volver a probar y encender (las conexiones se cortan).
					f.TelefonoActivo, f.TelefonoProbadoEn = false, nil
				}
				switch {
				case !in.ConfirmoRestricciones:
					f.RestriccionesConfirmadasEn, f.TelefonoActivo = nil, false
				case f.RestriccionesConfirmadasEn == nil:
					ahora := m.ahora()
					f.RestriccionesConfirmadasEn = &ahora
				}
				if f, err = m.guardarTelefono(ctx, q, f); err != nil {
					return Centralita{}, err
				}
				t.FijarEntidad("centralita", f.ID)
				campos := t.RegistrarCambios("centralita", f.ID, telefonoAuditable(antes), telefonoAuditable(f))
				return aCentralita(f), t.Emitir("centralita.telefono_cambiado", map[string]any{"centralita_id": f.ID, "empresa_id": f.EmpresaID, "campos": campos,
					"activo": f.TelefonoActivo})
			},
		}),
		Activar:    nuevoCambioTelefono(m, "centralita.activar_telefono", true),
		Desactivar: nuevoCambioTelefono(m, "centralita.desactivar_telefono", false),
		Probar:     nuevoProbarTelefono(m),
		ProbarReg:  nuevoProbarRegistro(m),
	}
	k.Grupos, k.CrearGrupo, k.EditarGrupo = nuevosCasosGrupos(m)
	k.Extension = nuevoTelefonoExtension(m)
	m.nuevosCasosTelefonoPersona(&k)
	m.nuevosCasosPuente(&k)
	m.nuevosCasosGuardia(&k)
	return k
}

func nuevoCambioTelefono(m *Modulo, accion string, activar bool) *auditoria.Caso[EntradaCambioTelefono, Centralita] {
	return auditoria.Nuevo(auditoria.Caso[EntradaCambioTelefono, Centralita]{
		Accion: accion, Permiso: nucleo.PermCentralitaConfigurar,
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaCambioTelefono) (Centralita, error) {
			q := mensajeriabd.New(t)
			f, err := m.centralitaParaCambiar(ctx, q, in.ID, in.Version)
			if err != nil {
				return Centralita{}, err
			}
			t.FijarEntidad("centralita", f.ID)
			if f.TelefonoActivo == activar {
				return aCentralita(f), nil
			}
			if activar {
				if f.TelefonoProbadoEn == nil || f.WssHuella == nil {
					return Centralita{}, nucleo.ReglaNegocio("sin_probar", "Prueba el WSS de la centralita antes de encender el teléfono")
				}
				if f.RestriccionesConfirmadasEn == nil {
					return Centralita{}, nucleo.ReglaNegocio("restricciones_sin_confirmar",
						"Confirma que la Issabel está configurada como dice la guía (contexto que solo sale a Guatemala y sin transferencias por teclado)")
				}
				if f.AudioIp == nil {
					return Centralita{}, nucleo.ReglaNegocio("sin_ip_audio", "Escribe la IP de audio de la Issabel: el relevo solo manda audio a esa IP")
				}
				if m.cfg.TURN.Apagado {
					return Centralita{}, nucleo.ReglaNegocio("apagado_en_servidor", "Quien administra el servidor apagó el teléfono de Iris (IRIS_TELEFONO_APAGADO=true)")
				}
				r, err := q.RelevoTelefono(ctx)
				if err != nil {
					return Centralita{}, err
				}
				if !m.relevoListo(r) {
					return Centralita{}, nucleo.ReglaNegocio("turn_no_configurado", "Falta la IP de relevo de este servidor (Relevo de audio, en esta misma pantalla)")
				}
			}
			antes := f
			f.TelefonoActivo = activar
			if f, err = m.guardarTelefono(ctx, q, f); err != nil {
				return Centralita{}, err
			}
			campos := t.RegistrarCambios("centralita", f.ID, telefonoAuditable(antes), telefonoAuditable(f))
			return aCentralita(f), t.Emitir("centralita.telefono_cambiado", map[string]any{"centralita_id": f.ID, "empresa_id": f.EmpresaID, "campos": campos,
				"activo": f.TelefonoActivo})
		},
	})
}

// Probar el WSS --------------------------------------------------------------------------------------

// EntradaProbarTelefono es POST /centralitas/{id}/telefono/probar. Sin datos (o con los guardados),
// prueba los guardados (con la huella fijada) y, si pasa, deja probadoEn sin subir version; con datos
// distintos, solo informa (no guarda).
type EntradaProbarTelefono struct {
	ID        int64  `json:"-"`
	WssPuerto int32  `json:"wssPuerto,omitempty" minimum:"1" maximum:"65535"`
	WssRuta   string `json:"wssRuta,omitempty" maxLength:"64"`
}

// PruebaTelefono es el resultado: un solo «no_conecta» para todo lo que no sea huella o SIP.
type PruebaTelefono struct {
	Estado     string      `json:"estado" enum:"ok,huella_distinta,no_es_sip,no_conecta"`
	Huella     *string     `json:"huella" nullable:"true" doc:"La huella del certificado que presentó el WSS (para compararla con la de Issabel)"`
	Centralita *Centralita `json:"centralita,omitempty" doc:"Al día, si se probaron los datos guardados"`
}

// ProbarTelefono conecta fuera de la transacción y deja el resultado auditado.
type ProbarTelefono struct {
	m       *Modulo
	previo  *auditoria.Caso[EntradaProbarTelefono, destinoTelefono]
	guardar *auditoria.Caso[entradaTelefonoProbado, Centralita]
}

type destinoTelefono struct {
	opciones  sippuente.OpcionesWSS
	dominio   string
	guardados bool
	id        int64
	version   int32
}

type entradaTelefonoProbado struct {
	ID        int64  `json:"id"`
	Version   int32  `json:"version"`
	Estado    string `json:"estado"`
	Guardados bool   `json:"guardados"`
}

func nuevoProbarTelefono(m *Modulo) *ProbarTelefono {
	k := &ProbarTelefono{m: m}
	k.previo = auditoria.Nuevo(auditoria.Caso[EntradaProbarTelefono, destinoTelefono]{
		Accion: "centralita.probar_telefono", Permiso: nucleo.PermCentralitaConfigurar, AuditarExito: sinAuditar[destinoTelefono],
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaProbarTelefono) (destinoTelefono, error) {
			f, err := m.centralitaVisible(ctx, mensajeriabd.New(t), in.ID)
			if err != nil {
				return destinoTelefono{}, err
			}
			puerto, ruta := f.WssPuerto, f.WssRuta
			if in.WssPuerto != 0 {
				puerto = in.WssPuerto
			}
			if in.WssRuta != "" {
				ruta = in.WssRuta
			}
			if err := m.validarPuertoWSS(puerto); err != nil {
				return destinoTelefono{}, err
			}
			if !rutaWSS.MatchString(ruta) {
				return destinoTelefono{}, campoCentralita("wssRuta", "Empieza con / y solo lleva letras, números, /, _, . y -")
			}
			if err := m.validarHostCentralita(f.Host); err != nil {
				return destinoTelefono{}, err
			}
			guardados := puerto == f.WssPuerto && ruta == f.WssRuta && f.WssHuella != nil
			huella := ""
			if guardados {
				huella = *f.WssHuella
			}
			return destinoTelefono{opciones: m.opcionesWSS(f.Host, puerto, ruta, huella), dominio: dominioSIP(f), guardados: guardados, id: f.ID, version: f.Version}, nil
		},
	})
	k.guardar = auditoria.Nuevo(auditoria.Caso[entradaTelefonoProbado, Centralita]{
		Accion: "centralita.probar_telefono", Permiso: nucleo.PermCentralitaConfigurar,
		Logica: func(ctx context.Context, t *auditoria.Tx, in entradaTelefonoProbado) (Centralita, error) {
			q := mensajeriabd.New(t)
			f, err := m.centralitaVisible(ctx, q, in.ID)
			if err != nil {
				return Centralita{}, err
			}
			t.FijarEntidad("centralita", f.ID)
			t.Anotar(map[string]any{"estado": in.Estado})
			if in.Guardados && f.Version == in.Version {
				if f, err = m.centralitaParaCambiar(ctx, q, in.ID, in.Version); err != nil {
					return Centralita{}, err
				}
				ahora := m.ahora()
				antes := f.TelefonoProbadoEn
				if in.Estado == sippuente.PruebaOK {
					f.TelefonoProbadoEn = &ahora
				} else if !f.TelefonoActivo {
					// Apagado, encender vuelve a exigir una prueba que pase. Encendido se conserva la última
					// que pasó (telefono_activo la exige): un tropiezo de la VPN al probar no apaga el teléfono
					// de toda la empresa ni responde 422.
					f.TelefonoProbadoEn = nil
				}
				if (antes == nil) != (f.TelefonoProbadoEn == nil) || in.Estado == sippuente.PruebaOK {
					// Sin subir version: probar no es configurar (el formulario sigue pudiendo guardar).
					if f, err = q.MarcarTelefonoProbado(ctx, mensajeriabd.MarcarTelefonoProbadoParams{ID: f.ID, Version: f.Version,
						TelefonoProbadoEn: f.TelefonoProbadoEn}); err != nil {
						return Centralita{}, err
					}
				}
			}
			return aCentralita(f), t.Emitir("centralita.telefono_probado", map[string]any{"centralita_id": f.ID, "empresa_id": f.EmpresaID, "estado": in.Estado})
		},
	})
	return k
}

// Ejecutar prueba el WSS (fuera de la transacción) y deja el resultado.
func (k *ProbarTelefono) Ejecutar(ctx context.Context, in EntradaProbarTelefono) (PruebaTelefono, error) {
	d, err := k.previo.Ejecutar(ctx, in)
	if err != nil {
		return PruebaTelefono{}, err
	}
	r := sippuente.Probar(ctx, d.opciones, d.dominio)
	c, err := k.guardar.Ejecutar(ctx, entradaTelefonoProbado{ID: d.id, Version: d.version, Estado: r.Estado, Guardados: d.guardados})
	if err != nil {
		return PruebaTelefono{}, err
	}
	out := PruebaTelefono{Estado: r.Estado}
	if r.Huella != "" {
		h := r.Huella
		out.Huella = &h
	}
	if d.guardados {
		out.Centralita = &c
	}
	return out, nil
}

// Grupos -----------------------------------------------------------------------------------------------

// GrupoCentralita es un grupo de timbrado o una cola de Issabel (destino de «Transferir»).
type GrupoCentralita struct {
	ID      int64  `json:"id"`
	Nombre  string `json:"nombre"`
	Numero  string `json:"numero"`
	Activo  bool   `json:"activo"`
	Version int32  `json:"version"`
}

// ListaGrupos es GET /centralitas/{id}/grupos.
type ListaGrupos struct {
	Data []GrupoCentralita `json:"data"`
}

// EntradaCrearGrupo es POST /centralitas/{id}/grupos.
type EntradaCrearGrupo struct {
	CentralitaID int64  `json:"-"`
	Nombre       string `json:"nombre" minLength:"1" maxLength:"60"`
	Numero       string `json:"numero" pattern:"^[0-9]{2,6}$" doc:"El número del grupo o la cola en Issabel (2 a 6 dígitos)"`
}

// EntradaEditarGrupo es POST /centralitas/{id}/grupos/{grupoId}/actualizar.
type EntradaEditarGrupo struct {
	CentralitaID int64  `json:"-"`
	GrupoID      int64  `json:"-"`
	Version      int32  `json:"version" minimum:"1"`
	Nombre       string `json:"nombre" minLength:"1" maxLength:"60"`
	Numero       string `json:"numero" pattern:"^[0-9]{2,6}$"`
	Activo       bool   `json:"activo"`
}

func aGrupo(g mensajeriabd.MensajeriaCentralitaGrupo) GrupoCentralita {
	return GrupoCentralita{ID: g.ID, Nombre: g.Nombre, Numero: g.Numero, Activo: g.Activo, Version: g.Version}
}

func nuevosCasosGrupos(m *Modulo) (*auditoria.Caso[EntradaVerCentralita, ListaGrupos], *auditoria.Caso[EntradaCrearGrupo, GrupoCentralita],
	*auditoria.Caso[EntradaEditarGrupo, GrupoCentralita]) {
	listar := auditoria.Nuevo(auditoria.Caso[EntradaVerCentralita, ListaGrupos]{
		Accion: "centralita.grupos", Permiso: nucleo.PermCentralitaConfigurar, AuditarExito: sinAuditar[ListaGrupos],
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaVerCentralita) (ListaGrupos, error) {
			q := mensajeriabd.New(t)
			if _, err := m.centralitaVisible(ctx, q, in.ID); err != nil {
				return ListaGrupos{}, err
			}
			gs, err := q.GruposDeCentralita(ctx, in.ID)
			if err != nil {
				return ListaGrupos{}, err
			}
			out := ListaGrupos{Data: make([]GrupoCentralita, 0, len(gs))}
			for _, g := range gs {
				out.Data = append(out.Data, aGrupo(g))
			}
			return out, nil
		},
	})
	validar := func(nombre, numero string) (string, error) {
		n := strings.TrimSpace(nombre)
		if n == "" || len([]rune(n)) > 60 {
			return "", campoCentralita("nombre", "De 1 a 60 caracteres")
		}
		if !numeroInternoValido.MatchString(numero) {
			return "", campoCentralita("numero", "De 2 a 6 dígitos (con 8 o más saldría a la calle)")
		}
		return n, nil
	}
	crear := auditoria.Nuevo(auditoria.Caso[EntradaCrearGrupo, GrupoCentralita]{
		Accion: "centralita.crear_grupo", Permiso: nucleo.PermCentralitaConfigurar,
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaCrearGrupo) (GrupoCentralita, error) {
			nombre, err := validar(in.Nombre, in.Numero)
			if err != nil {
				return GrupoCentralita{}, err
			}
			q := mensajeriabd.New(t)
			c, err := m.centralitaVisible(ctx, q, in.CentralitaID)
			if err != nil {
				return GrupoCentralita{}, err
			}
			g, err := q.InsertarGrupoCentralita(ctx, mensajeriabd.InsertarGrupoCentralitaParams{EmpresaID: c.EmpresaID, CentralitaID: c.ID, Nombre: nombre, Numero: in.Numero})
			if esUnica(err) {
				return GrupoCentralita{}, nucleo.Conflicto("grupo_existente", "Ya hay un grupo activo con ese número")
			}
			if err != nil {
				return GrupoCentralita{}, err
			}
			t.FijarEntidad("centralita_grupo", g.ID)
			t.RegistrarCambios("centralita_grupo", g.ID, nil, map[string]any{"nombre": g.Nombre, "numero": g.Numero})
			return aGrupo(g), t.Emitir("grupo_centralita.creado", map[string]any{"grupo_id": g.ID, "centralita_id": c.ID, "empresa_id": c.EmpresaID,
				"nombre": g.Nombre, "numero": g.Numero})
		},
	})
	editar := auditoria.Nuevo(auditoria.Caso[EntradaEditarGrupo, GrupoCentralita]{
		Accion: "centralita.editar_grupo", Permiso: nucleo.PermCentralitaConfigurar,
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaEditarGrupo) (GrupoCentralita, error) {
			nombre, err := validar(in.Nombre, in.Numero)
			if err != nil {
				return GrupoCentralita{}, err
			}
			q := mensajeriabd.New(t)
			c, err := m.centralitaVisible(ctx, q, in.CentralitaID)
			if err != nil {
				return GrupoCentralita{}, err
			}
			g, err := q.GrupoCentralitaPorID(ctx, mensajeriabd.GrupoCentralitaPorIDParams{ID: in.GrupoID, CentralitaID: c.ID})
			if errors.Is(err, pgx.ErrNoRows) {
				return GrupoCentralita{}, nucleo.NoEncontrado("El grupo no existe")
			}
			if err != nil {
				return GrupoCentralita{}, err
			}
			if g.Version != in.Version {
				return GrupoCentralita{}, nucleo.ConflictoVersion("centralita_grupo", g.ID)
			}
			antes := map[string]any{"nombre": g.Nombre, "numero": g.Numero, "activo": g.Activo}
			n, err := q.GuardarGrupoCentralita(ctx, mensajeriabd.GuardarGrupoCentralitaParams{ID: g.ID, Nombre: nombre, Numero: in.Numero, Activo: in.Activo})
			if esUnica(err) {
				return GrupoCentralita{}, nucleo.Conflicto("grupo_existente", "Ya hay un grupo activo con ese número")
			}
			if err != nil {
				return GrupoCentralita{}, err
			}
			t.FijarEntidad("centralita_grupo", n.ID)
			campos := t.RegistrarCambios("centralita_grupo", n.ID, antes, map[string]any{"nombre": n.Nombre, "numero": n.Numero, "activo": n.Activo})
			return aGrupo(n), t.Emitir("grupo_centralita.actualizado", map[string]any{"grupo_id": n.ID, "centralita_id": c.ID, "empresa_id": c.EmpresaID,
				"campos": campos, "activo": n.Activo})
		},
	})
	return listar, crear, editar
}

// Credencial SIP de la extensión ----------------------------------------------------------------------

// EntradaTelefonoExtension es POST /centralitas/{id}/extensiones/{extensionId}/telefono.
type EntradaTelefonoExtension struct {
	CentralitaID int64   `json:"-"`
	ExtensionID  int64   `json:"-"`
	Tipo         string  `json:"tipo" enum:"escritorio,navegador" doc:"navegador: contesta y llama en el teléfono de Iris"`
	SipUsuario   *string `json:"sipUsuario,omitempty" maxLength:"64" doc:"El usuario SIP del endpoint en Issabel (de fábrica, la extensión)"`
	SipSecreto   *string `json:"sipSecreto,omitempty" minLength:"8" maxLength:"128" doc:"Contraseña SIP del endpoint (solo escritura: se guarda cifrada y nunca se devuelve)"`
}

// limpiarSecretoSIP quita los espacios y tabuladores del inicio y del final: al pegar la contraseña
// desde Issabel casi siempre se cuela alguno y la centralita contesta «Wrong password».
func limpiarSecretoSIP(s string) string { return strings.Trim(s, " \t") }

func validarSecretoSIP(s string) error {
	if len(s) < 8 || len(s) > 128 || !ami.ValorSeguro(s) || strings.ContainsAny(s, "\"\\") {
		return campoCentralita("sipSecreto", "La contraseña SIP debe tener entre 8 y 128 caracteres, sin saltos de línea, comillas ni \\")
	}
	return nil
}

func (m *Modulo) cifrarSIP(id int64, plano string) ([]byte, error) {
	if m.cfg.Cifrador == nil {
		return nil, nucleo.ReglaNegocio("cifrado_no_configurado", "Falta IRIS_CLAVE_CIFRADO: no se puede guardar la contraseña SIP")
	}
	return m.cfg.Cifrador.Cifrar([]byte(plano), DatosAsociadosExtensionSIP(id))
}

func (m *Modulo) descifrarSIP(id int64, cif []byte) (string, error) {
	if cif == nil || m.cfg.Cifrador == nil {
		return "", errors.New("extensión sin credencial o sin cifrador")
	}
	b, err := m.cfg.Cifrador.Descifrar(cif, DatosAsociadosExtensionSIP(id))
	return string(b), err
}

func aExtension(x mensajeriabd.MensajeriaCentralitaExtensione, nombre string) Extension {
	return Extension{ID: x.ID, Extension: x.Extension, UsuarioID: x.UsuarioID, UsuarioNombre: nombre, Tipo: x.Tipo, SipUsuario: x.SipUsuario,
		SipGuardadoEn: x.SipGuardadoEn, SipProbadoEn: x.SipProbadoEn, SipRechazadoEn: x.SipRechazadoEn}
}

const (
	// pruebasRegistroExtension y pruebasRegistroCentralita: «Probar registro» por minuto. Cada prueba
	// es un REGISTER contra la Issabel: muchas seguidas con una contraseña mala las cuenta fail2ban.
	pruebasRegistroExtension  = 3
	pruebasRegistroCentralita = 10
	// esperaRechazo: con la contraseña que la Issabel ya rechazó no se vuelve a probar hasta escribir
	// otra o hasta que pase este tiempo (fail2ban suele olvidar en 10 a 30 min).
	esperaRechazo = 30 * time.Minute
	// rechazosCentralita en ventanaRechazos: contraseñas que la Issabel rechazó en toda la centralita
	// («Probar registro» y el puente). fail2ban suele bloquear con ~5 fallos en 10 min: pasado el tope
	// no se prueba ni se abre el teléfono hasta que pase la ventana (429 `demasiados_rechazos`).
	rechazosCentralita = 3
	ventanaRechazos    = 10 * time.Minute
)

// limitarRechazos: 429 `demasiados_rechazos` si la centralita ya juntó el tope de contraseñas
// rechazadas en la ventana. Vale para «Probar registro», /telefono/abrir y el puente.
func (m *Modulo) limitarRechazos(ctx context.Context, q *mensajeriabd.Queries, centralitaID int64) error {
	r, err := q.RechazosCentralita(ctx, centralitaID)
	if err != nil {
		return err
	}
	ahora := m.ahora()
	if r.RechazosDesde == nil || r.Rechazos < rechazosCentralita || !ahora.Before(r.RechazosDesde.Add(ventanaRechazos)) {
		return nil
	}
	espera := int(math.Ceil(r.RechazosDesde.Add(ventanaRechazos).Sub(ahora).Seconds()))
	return nucleo.NuevoProblema(http.StatusTooManyRequests, "demasiados_rechazos", "La centralita rechazó varias contraseñas seguidas",
		"Para que la Issabel no bloquee a Iris, el teléfono y las pruebas de registro esperan unos minutos. Revisa las contraseñas de las extensiones en Issabel.").
		ConCabecera("Retry-After", strconv.Itoa(max(espera, 1)))
}

// turnoPruebaRegistro: cuánto dura la reserva de «Probar registro» si el proceso muere antes de
// soltarla (el REGISTER tarda a lo más 2 × 10 s).
const turnoPruebaRegistro = 30 * time.Second

// reservarPruebaRegistro: un solo REGISTER de prueba a la vez por centralita. El REGISTER corre fuera
// de la transacción, así que leer el contador de rechazos no basta: varias pruebas a la vez lo verían
// igual y pasarían todas. La reserva es un UPDATE condicional (atómico); la suelta `guardar`. Si otra
// prueba la tiene: 429 con un Retry-After corto (`demasiados_rechazos` si la centralita ya tiene
// rechazos en la ventana, `prueba_en_curso` si no).
//
// Devuelve el `hasta` de la reserva: solo con él se suelta (B7), y nunca la de otro.
func (m *Modulo) reservarPruebaRegistro(ctx context.Context, q *mensajeriabd.Queries, centralitaID int64) (time.Time, error) {
	hasta, ok, err := m.reservarTurno(ctx, q, centralitaID)
	if err != nil || ok {
		return hasta, err
	}
	con, err := m.conRechazos(ctx, q, centralitaID)
	if err != nil {
		return time.Time{}, err
	}
	if con {
		return time.Time{}, turnoOcupadoConRechazos()
	}
	return time.Time{}, nucleo.NuevoProblema(http.StatusTooManyRequests, "prueba_en_curso", "Otra prueba de registro en curso",
		"Hay otra prueba de registro en curso en esta centralita: espera unos segundos.").ConCabecera("Retry-After", "10")
}

// reservarTurno: el UPDATE condicional del turno de REGISTER de la centralita (en microsegundos, como
// lo guarda Postgres, para poder soltarlo por igualdad).
func (m *Modulo) reservarTurno(ctx context.Context, q *mensajeriabd.Queries, centralitaID int64) (time.Time, bool, error) {
	ahora := m.ahora()
	hasta := ahora.Add(turnoPruebaRegistro).Truncate(time.Microsecond)
	n, err := q.ReservarPruebaRegistro(ctx, mensajeriabd.ReservarPruebaRegistroParams{ID: centralitaID, Hasta: hasta, Ahora: ahora})
	return hasta, n == 1, err
}

// conRechazos: la centralita tiene contraseñas rechazadas en la ventana actual.
func (m *Modulo) conRechazos(ctx context.Context, q *mensajeriabd.Queries, centralitaID int64) (bool, error) {
	r, err := q.RechazosCentralita(ctx, centralitaID)
	if err != nil {
		return false, err
	}
	return r.RechazosDesde != nil && r.Rechazos > 0 && m.ahora().Before(r.RechazosDesde.Add(ventanaRechazos)), nil
}

func turnoOcupadoConRechazos() *nucleo.Problema {
	return nucleo.NuevoProblema(http.StatusTooManyRequests, "demasiados_rechazos", "La centralita rechazó contraseñas hace poco",
		"Mientras tanto, la centralita recibe un registro a la vez: espera unos segundos.").ConCabecera("Retry-After", "10")
}

// turnoTelefono (B8): con rechazos en la ventana, el teléfono también toma el turno de REGISTER de la
// centralita, como «Probar registro». `propio` es el turno que ya tiene (el del ticket, en conectar): si
// sigue siendo el vigente, no hace falta otro. Sin rechazos no reserva nada (nil).
func (m *Modulo) turnoTelefono(ctx context.Context, q *mensajeriabd.Queries, centralitaID int64, propio *time.Time) (*time.Time, error) {
	con, err := m.conRechazos(ctx, q, centralitaID)
	if err != nil || !con {
		return nil, err
	}
	if propio != nil {
		actual, err := q.TurnoRegistroCentralita(ctx, centralitaID)
		if err != nil {
			return nil, err
		}
		if actual != nil && actual.Equal(*propio) && m.ahora().Before(*actual) {
			return propio, nil
		}
	}
	hasta, ok, err := m.reservarTurno(ctx, q, centralitaID)
	if err != nil {
		return nil, err
	}
	if !ok {
		return nil, turnoOcupadoConRechazos()
	}
	return &hasta, nil
}

// anotarRechazo suma un rechazo de la Issabel a la centralita (en la misma transacción que lo marca).
func (m *Modulo) anotarRechazo(ctx context.Context, q *mensajeriabd.Queries, centralitaID int64) error {
	ahora := m.ahora()
	_, err := q.ContarRechazoCentralita(ctx, mensajeriabd.ContarRechazoCentralitaParams{ID: centralitaID, Desde: ahora.Add(-ventanaRechazos), Ahora: ahora})
	return err
}

// limitarPruebaRegistro (en la transacción, con la extensión bloqueada): 429 si la contraseña es la
// que la Issabel ya rechazó o si se pasó el tope por minuto de la extensión o de la centralita.
func (m *Modulo) limitarPruebaRegistro(ctx context.Context, q *mensajeriabd.Queries, x mensajeriabd.MensajeriaCentralitaExtensione, centralitaID int64) error {
	ahora := m.ahora()
	if r := x.SipRechazadoEn; r != nil && (x.SipGuardadoEn == nil || !x.SipGuardadoEn.After(*r)) && ahora.Sub(*r) < esperaRechazo {
		espera := int(math.Ceil((esperaRechazo - ahora.Sub(*r)).Seconds()))
		return nucleo.NuevoProblema(http.StatusTooManyRequests, "credencial_rechazada", "La centralita ya rechazó esta contraseña",
			"Escribe otra vez la contraseña de la extensión con «Cambiar»: probar la misma solo haría que la Issabel bloquee a Iris.").
			ConCabecera("Retry-After", strconv.Itoa(espera))
	}
	if err := m.limitarRechazos(ctx, q, centralitaID); err != nil {
		return err
	}
	// El tope por minuto queda solo contra ráfagas (el de rechazos es el que cuida a fail2ban).
	desde := ahora.Add(-time.Minute)
	nx, err := q.ContarPruebaRegistroExtension(ctx, mensajeriabd.ContarPruebaRegistroExtensionParams{ID: x.ID, Desde: desde, Ahora: ahora})
	if err != nil {
		return err
	}
	nc, err := q.ContarPruebaRegistroCentralita(ctx, mensajeriabd.ContarPruebaRegistroCentralitaParams{ID: centralitaID, Desde: desde, Ahora: ahora})
	if err != nil {
		return err
	}
	if nx > pruebasRegistroExtension || nc > pruebasRegistroCentralita {
		return nucleo.NuevoProblema(http.StatusTooManyRequests, "demasiados_intentos", "Demasiadas pruebas seguidas",
			"Espera un minuto antes de probar otra vez.").ConCabecera("Retry-After", "60")
	}
	return nil
}

func nuevoTelefonoExtension(m *Modulo) *auditoria.Caso[EntradaTelefonoExtension, Extension] {
	return auditoria.Nuevo(auditoria.Caso[EntradaTelefonoExtension, Extension]{
		Accion: "centralita.telefono_extension", Permiso: nucleo.PermCentralitaAsignarExtension,
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaTelefonoExtension) (Extension, error) {
			q := mensajeriabd.New(t)
			c, err := m.centralitaVisible(ctx, q, in.CentralitaID)
			if err != nil {
				return Extension{}, err
			}
			x, err := q.ExtensionPorID(ctx, mensajeriabd.ExtensionPorIDParams{ID: in.ExtensionID, CentralitaID: c.ID})
			if errors.Is(err, pgx.ErrNoRows) || (err == nil && !x.Activa) {
				return Extension{}, nucleo.NoEncontrado("La extensión no existe")
			}
			if err != nil {
				return Extension{}, err
			}
			antes := map[string]any{"tipo": x.Tipo, "sip_usuario": x.SipUsuario, "credencial_guardada": x.SipSecretoCifrado != nil}
			estadoClave := "sin_cambio"
			p := mensajeriabd.GuardarTelefonoExtensionParams{ID: x.ID, Tipo: in.Tipo}
			switch in.Tipo {
			case "escritorio":
				if x.SipSecretoCifrado != nil {
					estadoClave = "borrada"
				}
			case "navegador":
				usuario := x.Extension
				if in.SipUsuario != nil && strings.TrimSpace(*in.SipUsuario) != "" {
					usuario = strings.TrimSpace(*in.SipUsuario)
				}
				if !sipUsuario.MatchString(usuario) {
					return Extension{}, campoCentralita("sipUsuario", "Solo letras, números, punto, guion y guion bajo")
				}
				p.SipUsuario = &usuario
				// La contraseña guardada nunca se usa con otro usuario SIP.
				cambiaUsuario := x.SipUsuario == nil || *x.SipUsuario != usuario
				switch {
				case in.SipSecreto != nil:
					secreto := limpiarSecretoSIP(*in.SipSecreto)
					if err := validarSecretoSIP(secreto); err != nil {
						return Extension{}, err
					}
					cif, err := m.cifrarSIP(x.ID, secreto)
					if err != nil {
						return Extension{}, err
					}
					ahora := m.ahora()
					p.SipSecretoCifrado, p.SipGuardadoEn, estadoClave = cif, &ahora, "guardada"
				case x.SipSecretoCifrado == nil || cambiaUsuario:
					return Extension{}, nucleo.ReglaNegocio("clave_requerida", "Escribe la contraseña SIP de la extensión (se guarda cifrada y no se vuelve a mostrar)")
				default:
					p.SipSecretoCifrado, p.SipGuardadoEn, p.SipProbadoEn = x.SipSecretoCifrado, x.SipGuardadoEn, x.SipProbadoEn
				}
			default:
				return Extension{}, campoCentralita("tipo", "escritorio o navegador")
			}
			// Cualquier cambio corta la conexión de esa persona en el siguiente latido del puente (la
			// credencial o el tipo ya no son los mismos).
			n, err := q.GuardarTelefonoExtension(ctx, p)
			if err != nil {
				return Extension{}, err
			}
			t.FijarEntidad("centralita_extension", n.ID)
			t.RegistrarCambios("centralita_extension", n.ID, antes, map[string]any{"tipo": n.Tipo, "sip_usuario": n.SipUsuario,
				"credencial_guardada": n.SipSecretoCifrado != nil})
			nombre := ""
			if u, err := q.UsuarioDeEmpresaActivo(ctx, mensajeriabd.UsuarioDeEmpresaActivoParams{Usuario: n.UsuarioID, Empresa: 0}); err == nil {
				nombre = u.Nombre
			}
			return aExtension(n, nombre), t.Emitir("extension.telefono_cambiado", map[string]any{"centralita_id": c.ID, "empresa_id": c.EmpresaID,
				"extension_id": n.ID, "usuario_id": n.UsuarioID, "tipo": n.Tipo, "credencial": estadoClave})
		},
	})
}

// Probar registro -----------------------------------------------------------------------------------

// EntradaProbarRegistro es POST /centralitas/{id}/extensiones/{extensionId}/probar-registro.
type EntradaProbarRegistro struct {
	CentralitaID int64 `json:"centralita_id"`
	ExtensionID  int64 `json:"extension_id"`
}

// PruebaRegistro es el resultado de «Probar registro».
type PruebaRegistro struct {
	Estado    string     `json:"estado" enum:"ok,credenciales,huella_distinta,no_conecta,sin_credencial"`
	Extension *Extension `json:"extension,omitempty"`
}

// ProbarRegistro manda un REGISTER de consulta con la credencial guardada (fuera de la transacción).
type ProbarRegistro struct {
	m       *Modulo
	previo  *auditoria.Caso[EntradaProbarRegistro, destinoRegistro]
	cierre  *auditoria.Caso[entradaCierreRegistro, struct{}]
	guardar *auditoria.Caso[entradaRegistroProbado, Extension]
}

type destinoRegistro struct {
	opciones sippuente.OpcionesWSS
	cred     sippuente.Credencial
	sin      bool
	// guardadoEn: qué contraseña se prueba (sip_guardado_en); el resultado solo marca esa.
	guardadoEn *time.Time
	// turno: el `hasta` de la reserva de la centralita (solo esa se suelta).
	turno time.Time
}

type entradaRegistroProbado struct {
	CentralitaID int64      `json:"centralita_id"`
	ExtensionID  int64      `json:"extension_id"`
	Estado       string     `json:"estado"`
	GuardadoEn   *time.Time `json:"guardado_en"`
}

// entradaCierreRegistro: lo que «Probar registro» deja como sistema, pase lo que pase con la petición,
// la extensión o el permiso: suelta su turno y, con `credenciales`, cuenta el rechazo (fail2ban).
type entradaCierreRegistro struct {
	CentralitaID int64      `json:"centralita_id"`
	Turno        *time.Time `json:"turno"`
	Credenciales bool       `json:"credenciales"`
}

func nuevoProbarRegistro(m *Modulo) *ProbarRegistro {
	k := &ProbarRegistro{m: m}
	k.previo = auditoria.Nuevo(auditoria.Caso[EntradaProbarRegistro, destinoRegistro]{
		Accion: "centralita.probar_registro", Permiso: nucleo.PermCentralitaAsignarExtension, AuditarExito: sinAuditar[destinoRegistro],
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaProbarRegistro) (destinoRegistro, error) {
			q := mensajeriabd.New(t)
			c, err := m.centralitaVisible(ctx, q, in.CentralitaID)
			if err != nil {
				return destinoRegistro{}, err
			}
			x, err := q.ExtensionPorID(ctx, mensajeriabd.ExtensionPorIDParams{ID: in.ExtensionID, CentralitaID: c.ID})
			if errors.Is(err, pgx.ErrNoRows) || (err == nil && !x.Activa) {
				return destinoRegistro{}, nucleo.NoEncontrado("La extensión no existe")
			}
			if err != nil {
				return destinoRegistro{}, err
			}
			if x.Tipo != "navegador" || x.SipSecretoCifrado == nil || x.SipUsuario == nil || c.WssHuella == nil {
				return destinoRegistro{sin: true}, nil
			}
			if err := m.limitarPruebaRegistro(ctx, q, x, c.ID); err != nil {
				return destinoRegistro{}, err
			}
			// La contraseña solo viaja al certificado fijado del WSS.
			s, err := m.descifrarSIP(x.ID, x.SipSecretoCifrado)
			if err != nil {
				return destinoRegistro{sin: true}, nil //nolint:nilerr // sin credencial legible: «sin_credencial»
			}
			if err := m.validarHostCentralita(c.Host); err != nil {
				return destinoRegistro{}, err
			}
			// Lo último: solo se reserva si va a salir el REGISTER (la suelta `cierre`).
			turno, err := m.reservarPruebaRegistro(ctx, q, c.ID)
			if err != nil {
				return destinoRegistro{}, err
			}
			return destinoRegistro{opciones: m.opcionesWSS(c.Host, c.WssPuerto, c.WssRuta, *c.WssHuella),
				cred: sippuente.Credencial{Usuario: *x.SipUsuario, Secreto: s, Dominio: dominioSIP(c)}, guardadoEn: x.SipGuardadoEn, turno: turno}, nil
		},
	})
	k.cierre = auditoria.Nuevo(auditoria.Caso[entradaCierreRegistro, struct{}]{
		Accion: "telefono.cierre_prueba_registro", Acceso: auditoria.Autenticado, AuditarExito: sinAuditar[struct{}],
		Logica: func(ctx context.Context, t *auditoria.Tx, in entradaCierreRegistro) (struct{}, error) {
			q := mensajeriabd.New(t)
			if in.Turno != nil {
				if err := q.SoltarPruebaRegistro(ctx, mensajeriabd.SoltarPruebaRegistroParams{ID: in.CentralitaID, Hasta: *in.Turno}); err != nil {
					return struct{}{}, err
				}
			}
			// La Issabel vio el rechazo aunque la contraseña ya haya cambiado: cuenta para fail2ban.
			if in.Credenciales {
				return struct{}{}, m.anotarRechazo(ctx, q, in.CentralitaID)
			}
			return struct{}{}, nil
		},
	})
	k.guardar = auditoria.Nuevo(auditoria.Caso[entradaRegistroProbado, Extension]{
		Accion: "centralita.probar_registro", Permiso: nucleo.PermCentralitaAsignarExtension,
		Logica: func(ctx context.Context, t *auditoria.Tx, in entradaRegistroProbado) (Extension, error) {
			q := mensajeriabd.New(t)
			c, err := m.centralitaVisible(ctx, q, in.CentralitaID)
			if err != nil {
				return Extension{}, err
			}
			x, err := q.ExtensionPorID(ctx, mensajeriabd.ExtensionPorIDParams{ID: in.ExtensionID, CentralitaID: c.ID})
			if errors.Is(err, pgx.ErrNoRows) || (err == nil && !x.Activa) {
				return Extension{}, nucleo.NoEncontrado("La extensión no existe")
			}
			if err != nil {
				return Extension{}, err
			}
			t.FijarEntidad("centralita_extension", x.ID)
			// El turno y el rechazo ya los dejó `cierre` (como sistema).
			// Solo marca si la contraseña probada sigue siendo la guardada (si no, la nueva queda como estaba).
			vigente := in.GuardadoEn != nil && x.SipGuardadoEn != nil && x.SipGuardadoEn.Equal(*in.GuardadoEn)
			t.Anotar(map[string]any{"estado": in.Estado, "vigente": vigente})
			if vigente {
				ahora := m.ahora()
				var n int64
				switch in.Estado {
				case sippuente.PruebaOK:
					n, err = q.MarcarRegistroProbado(ctx, mensajeriabd.MarcarRegistroProbadoParams{ID: x.ID, SipProbadoEn: &ahora, Guardado: *in.GuardadoEn})
					x.SipProbadoEn, x.SipRechazadoEn = &ahora, nil
				case sippuente.PruebaCredenciales:
					n, err = q.MarcarRegistroRechazado(ctx, mensajeriabd.MarcarRegistroRechazadoParams{ID: x.ID, Ahora: ahora, Guardado: *in.GuardadoEn})
					x.SipProbadoEn, x.SipRechazadoEn = nil, &ahora
				default:
					n, err = q.MarcarRegistroProbado(ctx, mensajeriabd.MarcarRegistroProbadoParams{ID: x.ID, SipProbadoEn: nil, Guardado: *in.GuardadoEn})
					x.SipProbadoEn = nil
				}
				if err != nil {
					return Extension{}, err
				}
				if n != 1 {
					return Extension{}, errors.New("la extensión cambió durante la prueba")
				}
			}
			if err := t.Emitir("extension.registro_probado", map[string]any{"centralita_id": c.ID, "empresa_id": c.EmpresaID, "extension_id": x.ID,
				"usuario_id": x.UsuarioID, "estado": in.Estado}); err != nil {
				return Extension{}, err
			}
			return aExtension(x, ""), nil
		},
	})
	return k
}

// Ejecutar prueba el registro y deja el resultado.
func (k *ProbarRegistro) Ejecutar(ctx context.Context, in EntradaProbarRegistro) (PruebaRegistro, error) {
	d, err := k.previo.Ejecutar(ctx, in)
	if err != nil {
		return PruebaRegistro{}, err
	}
	estado := "sin_credencial"
	if k.m.antesDeProbarRegistro != nil {
		k.m.antesDeProbarRegistro()
	}
	if !d.sin {
		estado = sippuente.ProbarRegistro(ctx, d.opciones, d.cred).Estado
		if estado == sippuente.PruebaNoEsSIP {
			estado = sippuente.PruebaNoConecta
		}
		if k.m.trasProbarRegistro != nil {
			k.m.trasProbarRegistro(ctx)
		}
	}
	// Salió el REGISTER: lo que sigue no se cancela con la petición (M2). Primero, como sistema, el
	// turno y el rechazo: cuentan aunque el cliente corte, quiten la extensión o el permiso.
	fin := context.WithoutCancel(ctx)
	if !d.sin {
		turno := d.turno
		if _, err := k.cierre.Ejecutar(contexto.Sistema(fin, contexto.CanalWorker),
			entradaCierreRegistro{CentralitaID: in.CentralitaID, Turno: &turno, Credenciales: estado == sippuente.PruebaCredenciales}); err != nil {
			return PruebaRegistro{}, err
		}
	}
	x, err := k.guardar.Ejecutar(fin, entradaRegistroProbado{CentralitaID: in.CentralitaID, ExtensionID: in.ExtensionID, Estado: estado, GuardadoEn: d.guardadoEn})
	if err != nil {
		return PruebaRegistro{}, err
	}
	return PruebaRegistro{Estado: estado, Extension: &x}, nil
}
