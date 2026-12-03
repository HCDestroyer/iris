package mensajeria

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"net/netip"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	mensajeriabd "github.com/HCDestroyer/iris/apps/api/internal/mensajeria/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria/relevo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
)

// El relevo de audio del teléfono de Iris configurado desde el panel (contratos/voz.md §3.12, E4c, «El
// relevo de audio»). Es de la instalación (hay un solo relevo): la IP de relevo, las URLs y el secreto
// los cambia quien opera en todas las empresas (centralita.configurar + empresas.todas); lo de cada
// empresa (la IP de audio de su Issabel, el rango y su límite) va en su centralita (telefono.go).
// El servicio `turn` (cmd/turn) recibe la configuración por un socket unix (CorrerRelevo) y la aplica
// sin reiniciar.

const (
	// Límites de asignaciones del relevo (el de cada empresa va en su centralita).
	asignacionesPorPersona = 4
	asignacionesTotales    = 200
	maxURLsRelevo          = 4
	// revisionRelevo: aunque no haya avisos, la configuración se vuelve a mandar al relevo (por si se
	// reinició y la perdió).
	revisionRelevo = 15 * time.Second
)

// DatosAsociadosRelevo son los datos asociados del secreto del relevo con esa clave (AES-GCM).
func DatosAsociadosRelevo(clave int32) []byte {
	return fmt.Appendf(nil, "mensajeria.telefono_relevo:%d:secreto", clave)
}

// relevoVigente es lo que el teléfono necesita del relevo para abrir.
type relevoVigente struct {
	URLs    []string
	RelayIP string
	Secreto []byte
	ClaveID int
}

// estadoRelevo: si el relevo está listo para el teléfono (sin descifrar nada).
func (m *Modulo) relevoListo(f mensajeriabd.MensajeriaTelefonoRelevo) bool {
	return !m.cfg.TURN.Apagado && f.RelayIp != nil && f.SecretoCifrado != nil && len(m.urlsRelevo(f)) > 0
}

func (m *Modulo) urlsRelevo(f mensajeriabd.MensajeriaTelefonoRelevo) []string {
	if len(f.Urls) > 0 {
		return f.Urls
	}
	return urlsTURNDeFabrica(m.cfg.BaseURL, m.cfg.TURN.Puerto)
}

// relevoParaAbrir descifra el secreto vigente. ok = false si el relevo no está listo.
func (m *Modulo) relevoParaAbrir(ctx context.Context, q *mensajeriabd.Queries) (relevoVigente, bool, error) {
	f, err := q.RelevoTelefono(ctx)
	if err != nil {
		return relevoVigente{}, false, err
	}
	if !m.relevoListo(f) || m.cfg.Cifrador == nil {
		return relevoVigente{}, false, nil
	}
	sec, err := m.cfg.Cifrador.Descifrar(f.SecretoCifrado, DatosAsociadosRelevo(f.ClaveID))
	if err != nil {
		return relevoVigente{}, false, nil
	}
	return relevoVigente{URLs: m.urlsRelevo(f), RelayIP: *f.RelayIp, Secreto: sec, ClaveID: int(f.ClaveID)}, true, nil
}

// API -----------------------------------------------------------------------------------------------

// RelevoTelefono es el relevo de audio de la instalación (GET /centralita/relevo). Nunca trae el secreto.
type RelevoTelefono struct {
	RelayIP           *string    `json:"relayIp" nullable:"true" doc:"La IP con que la Issabel ve a Iris (de donde sale el audio del relevo)"`
	URLs              []string   `json:"urls" doc:"Las URLs del relevo que recibe el navegador (las propias o las de fábrica)"`
	URLsPropias       bool       `json:"urlsPropias" doc:"true: las URLs se cambiaron en el panel; false: las de fábrica"`
	URLsDeFabrica     []string   `json:"urlsDeFabrica" doc:"El dominio público de Iris (IRIS_BASE_URL) y el puerto del relevo, por UDP y TCP"`
	SecretoGuardado   bool       `json:"secretoGuardado" doc:"Iris generó el secreto de las credenciales (nunca se muestra)"`
	SecretoDelEntorno bool       `json:"secretoDelEntorno" doc:"La clave vigente es la que se importó del .env (también está en ese archivo): hay que cambiarla con «Cambiar la clave» y borrarla del .env"`
	SecretoRotadoEn   *time.Time `json:"secretoRotadoEn" nullable:"true"`
	AnteriorHasta     *time.Time `json:"anteriorHasta" nullable:"true" doc:"Después de rotar, hasta cuándo vale la clave anterior"`
	Origen            string     `json:"origen" enum:"panel,entorno,sistema" doc:"entorno: se importó del .env de una instalación anterior"`
	ImportadoEn       *time.Time `json:"importadoEn" nullable:"true"`
	// ApagadoEnServidor: IRIS_TELEFONO_APAGADO=true (el interruptor de emergencia del servidor).
	ApagadoEnServidor bool           `json:"apagadoEnServidor" doc:"IRIS_TELEFONO_APAGADO=true en el servidor: el teléfono no se puede usar en ninguna empresa"`
	Listo             bool           `json:"listo" doc:"Tiene IP de relevo, secreto y URLs (encender el teléfono lo exige)"`
	PuedeEditar       bool           `json:"puedeEditar" doc:"Quien mira puede cambiarlo (centralita.configurar y empresas.todas)"`
	Puertos           PuertosRelevo  `json:"puertos"`
	Servidor          ServidorRelevo `json:"servidor"`
	Version           int32          `json:"version"`
}

// PuertosRelevo son los del .env (hay que abrirlos en el firewall del servidor).
type PuertosRelevo struct {
	Puerto    int `json:"puerto" doc:"TURN por UDP y TCP (IRIS_TURN_PUERTO)"`
	PuertoMin int `json:"puertoMin" doc:"Rango UDP de los relevos (IRIS_TURN_PUERTO_MIN)"`
	PuertoMax int `json:"puertoMax" doc:"IRIS_TURN_PUERTO_MAX"`
}

// ServidorRelevo es lo que responde el servicio turn.
type ServidorRelevo struct {
	Estado       string  `json:"estado" enum:"escuchando,sin_configurar,apagado,error,no_responde"`
	Motivo       *string `json:"motivo" nullable:"true" enum:"relay_ip_no_local,puerto_ocupado,config_invalida"`
	Asignaciones int     `json:"asignaciones" doc:"Asignaciones abiertas en toda la instalación"`
	Empresas     int     `json:"empresas" doc:"Empresas con el teléfono encendido que el relevo atiende"`
	Bloqueados   int64   `json:"bloqueados" doc:"Paquetes que el relevo no dejó pasar (otro destino u otro puerto) desde que arrancó"`
	// AudioRechazado: el relevo no aceptó la IP o el rango de audio de la empresa de quien mira (es del
	// servidor, de la red de sus contenedores…): esa empresa se queda sin relevo; las demás siguen.
	AudioRechazado bool `json:"audioRechazado" doc:"El relevo no aceptó la IP o el rango de audio de tu empresa (de este servidor o de la red de sus contenedores)"`
}

// EntradaRelevo es POST /centralita/relevo.
type EntradaRelevo struct {
	Version int32  `json:"version" minimum:"1"`
	RelayIP string `json:"relayIp" maxLength:"45" doc:"La IP con que la Issabel ve a Iris (VPN o misma red)"`
	// URLs: vacío = las de fábrica.
	URLs []string `json:"urls,omitempty" maxItems:"4" doc:"Vacío: las de fábrica. turn: o turns:, con ?transport=udp|tcp"`
}

// EntradaRotarRelevo es POST /centralita/relevo/rotar.
type EntradaRotarRelevo struct {
	Version int32 `json:"version" minimum:"1"`
}

// CasosRelevo son los casos de uso del relevo.
type CasosRelevo struct {
	Ver     *auditoria.Caso[struct{}, RelevoTelefono]
	Guardar *auditoria.Caso[EntradaRelevo, RelevoTelefono]
	Rotar   *auditoria.Caso[EntradaRotarRelevo, RelevoTelefono]
	// Preparar corre al arrancar (sistema): importa el .env de una instalación anterior y genera el
	// secreto la primera vez.
	Preparar *auditoria.Caso[struct{}, bool]
}

func (m *Modulo) aRelevo(ctx context.Context, f mensajeriabd.MensajeriaTelefonoRelevo) RelevoTelefono {
	r := RelevoTelefono{RelayIP: f.RelayIp, URLs: m.urlsRelevo(f), URLsPropias: len(f.Urls) > 0, URLsDeFabrica: urlsTURNDeFabrica(m.cfg.BaseURL, m.cfg.TURN.Puerto),
		SecretoGuardado: f.SecretoCifrado != nil, SecretoDelEntorno: f.SecretoCifrado != nil && f.SecretoImportado, SecretoRotadoEn: f.SecretoRotadoEn, AnteriorHasta: f.AnteriorHasta, Origen: f.Origen, ImportadoEn: f.ImportadoEn,
		ApagadoEnServidor: m.cfg.TURN.Apagado, Listo: m.relevoListo(f), PuedeEditar: operaTodaLaInstalacion(ctx),
		Puertos: PuertosRelevo{Puerto: m.cfg.TURN.Puerto, PuertoMin: m.cfg.TURN.PuertoMin, PuertoMax: m.cfg.TURN.PuertoMax}, Version: f.Version}
	if r.URLs == nil {
		r.URLs = []string{}
	}
	if r.URLsDeFabrica == nil {
		r.URLsDeFabrica = []string{}
	}
	r.Servidor = m.servidorRelevo(ctx)
	return r
}

func (m *Modulo) servidorRelevo(ctx context.Context) ServidorRelevo {
	ctx, cancelar := context.WithTimeout(ctx, time.Second)
	defer cancelar()
	e, err := relevo.Consultar(ctx, m.cfg.TURN.Socket)
	if err != nil {
		return ServidorRelevo{Estado: "no_responde"}
	}
	s := ServidorRelevo{Estado: e.Estado, Asignaciones: e.Asignaciones, Empresas: e.Empresas, Bloqueados: e.Bloqueados,
		AudioRechazado: slices.Contains(e.Rechazadas, empresaDeCtx(ctx))}
	if e.Motivo != "" {
		s.Motivo = &e.Motivo
	}
	return s
}

// EstadoRelevo es el estado del servicio turn para /api/v1/salud de este proceso (la salud del sistema
// de la API lo lee ahí: el socket del relevo solo lo monta la mensajería). Sin secretos ni números.
// Con poco plazo: la salud de la API espera 1 s en total.
func (m *Modulo) EstadoRelevo(ctx context.Context) string {
	if m.cfg.TURN.Apagado {
		return "apagado"
	}
	ctx, cancelar := context.WithTimeout(ctx, 400*time.Millisecond)
	defer cancelar()
	e, err := relevo.Consultar(ctx, m.cfg.TURN.Socket)
	if err != nil {
		return "no_responde"
	}
	switch e.Estado {
	case "escuchando", "sin_configurar", "apagado", "error":
		return e.Estado
	}
	return "error"
}

// operaTodaLaInstalacion: una persona con empresas.todas sin límite de alcance (como el correo global y
// el servidor de IA).
func operaTodaLaInstalacion(ctx context.Context) bool {
	actor := contexto.ActorDe(ctx)
	if actor.Tipo == contexto.ActorSistema {
		return true
	}
	return actor.Tipo == contexto.ActorUsuario && actor.ID != 0 && contexto.PermisosDe(ctx).TieneGlobal(string(nucleo.PermEmpresasTodas))
}

func relevoAuditable(f mensajeriabd.MensajeriaTelefonoRelevo) map[string]any {
	urls := any(nil)
	if len(f.Urls) > 0 {
		urls = strings.Join(f.Urls, ",")
	}
	secreto := any(nil)
	if f.SecretoCifrado != nil {
		// Nunca el valor: solo que cambió (la clave sube al rotar).
		secreto = fmt.Sprintf("*** (clave %d)", f.ClaveID)
	}
	return map[string]any{"relay_ip": f.RelayIp, "urls": urls, "secreto": secreto}
}

func guardarRelevo(ctx context.Context, q *mensajeriabd.Queries, f mensajeriabd.MensajeriaTelefonoRelevo) (mensajeriabd.MensajeriaTelefonoRelevo, error) {
	return q.GuardarRelevoTelefono(ctx, mensajeriabd.GuardarRelevoTelefonoParams{RelayIp: f.RelayIp, Urls: f.Urls, SecretoCifrado: f.SecretoCifrado, ClaveID: f.ClaveID,
		SecretoAnteriorCifrado: f.SecretoAnteriorCifrado, ClaveAnteriorID: f.ClaveAnteriorID, AnteriorHasta: f.AnteriorHasta, SecretoRotadoEn: f.SecretoRotadoEn,
		Origen: f.Origen, ImportadoEn: f.ImportadoEn, SecretoImportado: f.SecretoImportado})
}

func (m *Modulo) relevoParaCambiar(ctx context.Context, q *mensajeriabd.Queries, version int32) (mensajeriabd.MensajeriaTelefonoRelevo, error) {
	if !operaTodaLaInstalacion(ctx) {
		return mensajeriabd.MensajeriaTelefonoRelevo{}, nucleo.Prohibido("El relevo de audio es de toda la instalación: lo cambia quien opera en todas las empresas")
	}
	f, err := q.RelevoTelefonoParaActualizar(ctx)
	if err != nil {
		return f, err
	}
	if version != 0 && f.Version != version {
		return f, nucleo.ConflictoVersion("telefono_relevo", 1)
	}
	return f, nil
}

// emitirRelevo deja la auditoría por campo y el evento (nunca el secreto).
func emitirRelevo(t *auditoria.Tx, antes, despues mensajeriabd.MensajeriaTelefonoRelevo, origen string) ([]string, error) {
	t.FijarEntidad("telefono_relevo", 1)
	campos := t.RegistrarCambios("telefono_relevo", 1, relevoAuditable(antes), relevoAuditable(despues))
	if len(campos) == 0 {
		return campos, nil
	}
	return campos, t.Emitir("telefono.relevo_cambiado", map[string]any{"campos": campos, "origen": origen, "secreto_rotado": slices.Contains(campos, "secreto") &&
		antes.SecretoCifrado != nil, "relay_ip": despues.RelayIp != nil})
}

// nuevoSecretoRelevo: 32 bytes aleatorios en hexadecimal, cifrados con la clave que toca.
func (m *Modulo) nuevoSecretoRelevo(clave int32) ([]byte, error) {
	if m.cfg.Cifrador == nil {
		return nil, nucleo.ReglaNegocio("sin_clave_cifrado", "El servidor no tiene IRIS_CLAVE_CIFRADO: no se puede guardar el secreto del relevo")
	}
	crudo := make([]byte, 32)
	if _, err := rand.Read(crudo); err != nil {
		return nil, err
	}
	return m.cfg.Cifrador.Cifrar([]byte(hex.EncodeToString(crudo)), DatosAsociadosRelevo(clave))
}

func (m *Modulo) validarRelayIP(v string) (string, error) {
	ip, err := netip.ParseAddr(strings.TrimSpace(v))
	if err != nil {
		return "", campoCentralita("relayIp", "Escribe una IP (p. ej. 10.20.0.9), sin puerto")
	}
	ip = ip.Unmap()
	if !relevo.IPRelevoValida(ip) || ip.IsLinkLocalUnicast() || (ip.IsLoopback() && !m.cfg.CentralitaLoopback) {
		return "", campoCentralita("relayIp", "Tiene que ser la IP de este servidor con que la Issabel lo ve (de la VPN o de la red local)")
	}
	return ip.String(), nil
}

func nuevosCasosRelevo(m *Modulo) CasosRelevo {
	return CasosRelevo{
		Ver: auditoria.Nuevo(auditoria.Caso[struct{}, RelevoTelefono]{
			Accion: "centralita.ver_relevo", Permiso: nucleo.PermCentralitaConfigurar, AuditarExito: sinAuditar[RelevoTelefono],
			Logica: func(ctx context.Context, t *auditoria.Tx, _ struct{}) (RelevoTelefono, error) {
				f, err := mensajeriabd.New(t).RelevoTelefono(ctx)
				if err != nil {
					return RelevoTelefono{}, err
				}
				return m.aRelevo(ctx, f), nil
			},
		}),
		Guardar: auditoria.Nuevo(auditoria.Caso[EntradaRelevo, RelevoTelefono]{
			Accion: "centralita.relevo", Permiso: nucleo.PermCentralitaConfigurar,
			Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaRelevo) (RelevoTelefono, error) {
				q := mensajeriabd.New(t)
				f, err := m.relevoParaCambiar(ctx, q, in.Version)
				if err != nil {
					return RelevoTelefono{}, err
				}
				ip, err := m.validarRelayIP(in.RelayIP)
				if err != nil {
					return RelevoTelefono{}, err
				}
				var urls []string
				for _, u := range in.URLs {
					u = strings.TrimSpace(u)
					if u == "" {
						continue
					}
					if err := validarURLTURN(u); err != nil {
						return RelevoTelefono{}, campoCentralita("urls", "Cada una empieza con turn: o turns: y lleva el puerto (p. ej. turn:iris.ejemplo.com:3478?transport=udp)")
					}
					if !slices.Contains(urls, u) {
						urls = append(urls, u)
					}
				}
				if len(urls) > maxURLsRelevo {
					return RelevoTelefono{}, campoCentralita("urls", "Hasta 4 URLs")
				}
				// Las mismas que las de fábrica no se guardan: así siguen al dominio si cambia.
				if slices.Equal(urls, urlsTURNDeFabrica(m.cfg.BaseURL, m.cfg.TURN.Puerto)) {
					urls = nil
				}
				// Ninguna Issabel puede ser el propio servidor.
				choca, err := q.AudioIPEnUso(ctx, &ip)
				if err != nil {
					return RelevoTelefono{}, err
				}
				if choca > 0 {
					return RelevoTelefono{}, campoCentralita("relayIp", "Es la IP de audio de una Issabel: la de relevo es la de este servidor")
				}
				antes := f
				f.RelayIp, f.Urls, f.Origen = &ip, urls, "panel"
				if f.SecretoCifrado == nil {
					if f.SecretoCifrado, err = m.nuevoSecretoRelevo(f.ClaveID); err != nil {
						return RelevoTelefono{}, err
					}
				}
				if f, err = guardarRelevo(ctx, q, f); err != nil {
					return RelevoTelefono{}, err
				}
				if _, err := emitirRelevo(t, antes, f, "panel"); err != nil {
					return RelevoTelefono{}, err
				}
				return m.aRelevo(ctx, f), nil
			},
		}),
		Rotar: auditoria.Nuevo(auditoria.Caso[EntradaRotarRelevo, RelevoTelefono]{
			Accion: "centralita.rotar_relevo", Permiso: nucleo.PermCentralitaConfigurar,
			Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaRotarRelevo) (RelevoTelefono, error) {
				q := mensajeriabd.New(t)
				f, err := m.relevoParaCambiar(ctx, q, in.Version)
				if err != nil {
					return RelevoTelefono{}, err
				}
				antes := f
				ahora := m.ahora()
				if f.SecretoCifrado != nil {
					// La vigente pasa a anterior: vale lo que dura la credencial más larga ya entregada.
					hasta := ahora.Add(2 * m.cfg.TURN.Vida)
					clave := f.ClaveID
					f.SecretoAnteriorCifrado, f.ClaveAnteriorID, f.AnteriorHasta = f.SecretoCifrado, &clave, &hasta
				}
				f.ClaveID++
				if f.SecretoCifrado, err = m.nuevoSecretoRelevo(f.ClaveID); err != nil {
					return RelevoTelefono{}, err
				}
				// La clave importada del .env deja de ser la vigente (vale solo su gracia de 20 min).
				f.SecretoRotadoEn, f.Origen, f.SecretoImportado = &ahora, "panel", false
				if f, err = guardarRelevo(ctx, q, f); err != nil {
					return RelevoTelefono{}, err
				}
				if _, err := emitirRelevo(t, antes, f, "panel"); err != nil {
					return RelevoTelefono{}, err
				}
				return m.aRelevo(ctx, f), nil
			},
		}),
		Preparar: auditoria.Nuevo(auditoria.Caso[struct{}, bool]{
			Accion: "centralita.preparar_relevo", Permiso: nucleo.PermCentralitaConfigurar, SinEmpresa: true,
			AuditarExito: func(cambio bool) bool { return cambio },
			Logica: func(ctx context.Context, t *auditoria.Tx, _ struct{}) (bool, error) {
				return m.prepararRelevo(ctx, t)
			},
		}),
	}
}

// prepararRelevo: la primera vez, importa lo que una instalación anterior tenía en el .env (una sola
// vez: después manda el panel) y genera el secreto si no hay. Sin IRIS_CLAVE_CIFRADO no guarda nada.
func (m *Modulo) prepararRelevo(ctx context.Context, t *auditoria.Tx) (bool, error) {
	if m.cfg.Cifrador == nil {
		return false, nil
	}
	q := mensajeriabd.New(t)
	f, err := q.RelevoTelefonoParaActualizar(ctx)
	if err != nil {
		return false, err
	}
	antes := f
	env := m.cfg.TURN
	origen := "sistema"
	var importadas []int64
	if f.ImportadoEn == nil && env.importable() {
		origen = "entorno"
		ahora := m.ahora()
		f.ImportadoEn, f.Origen = &ahora, "entorno"
		if f.RelayIp == nil && env.RelayIP != "" {
			ip := env.RelayIP
			f.RelayIp = &ip
		}
		if len(f.Urls) == 0 && len(env.URLs) > 0 && !slices.Equal(env.URLs, urlsTURNDeFabrica(m.cfg.BaseURL, env.Puerto)) {
			f.Urls = env.URLs
		}
		if f.SecretoCifrado == nil && env.Secreto != "" {
			if f.SecretoCifrado, err = m.cfg.Cifrador.Cifrar([]byte(env.Secreto), DatosAsociadosRelevo(f.ClaveID)); err != nil {
				return false, err
			}
			f.SecretoImportado = true
		}
		if env.IssabelIP != "" {
			// Mismo candado que cambiar la IP de audio en el panel. Solo va a las centralitas cuyo host es esa
			// IP (su propia Issabel): nunca quedan en conflicto.
			if err := q.BloquearAudioIP(ctx); err != nil {
				return false, err
			}
			ip := env.IssabelIP
			filas, err := q.ImportarAudioIP(ctx, &ip)
			if err != nil {
				return false, err
			}
			for _, x := range filas {
				importadas = append(importadas, x.ID)
			}
		}
	}
	if f.SecretoCifrado == nil {
		if f.SecretoCifrado, err = m.nuevoSecretoRelevo(f.ClaveID); err != nil {
			return false, err
		}
		if f.ImportadoEn == nil {
			f.Origen = "sistema"
		}
	}
	cambio := f.ImportadoEn != antes.ImportadoEn || f.SecretoCifrado != nil && antes.SecretoCifrado == nil || !slices.Equal(f.Urls, antes.Urls) ||
		derefTexto(f.RelayIp) != derefTexto(antes.RelayIp)
	if !cambio {
		return false, nil
	}
	if f, err = guardarRelevo(ctx, q, f); err != nil {
		return false, err
	}
	if len(importadas) > 0 {
		t.Anotar(map[string]any{"centralitas_con_ip_de_audio": importadas})
	}
	if _, err := emitirRelevo(t, antes, f, origen); err != nil {
		return false, err
	}
	return true, nil
}

// PrepararRelevo corre Preparar como sistema (al arrancar la mensajería).
func (m *Modulo) PrepararRelevo(ctx context.Context) error {
	_, err := m.Relevo.Preparar.Ejecutar(contexto.Sistema(ctx, contexto.CanalWorker), struct{}{})
	return err
}

// ConfigRelevo arma lo que el relevo aplica (con los secretos descifrados: solo viaja por el socket).
func (m *Modulo) ConfigRelevo(ctx context.Context, q *mensajeriabd.Queries) (relevo.Config, error) {
	f, err := q.RelevoTelefono(ctx)
	if err != nil {
		return relevo.Config{}, err
	}
	c := relevo.Config{Generacion: f.Generacion, Apagado: m.cfg.TURN.Apagado, MaxPorUsuario: asignacionesPorPersona, MaxTotal: asignacionesTotales}
	if f.RelayIp != nil {
		c.RelayIP = *f.RelayIp
	}
	if m.cfg.Cifrador != nil && f.SecretoCifrado != nil {
		if v, err := m.cfg.Cifrador.Descifrar(f.SecretoCifrado, DatosAsociadosRelevo(f.ClaveID)); err == nil {
			c.Secretos = append(c.Secretos, relevo.Secreto{ID: int(f.ClaveID), Valor: string(v)})
		}
		if f.SecretoAnteriorCifrado != nil && f.ClaveAnteriorID != nil && f.AnteriorHasta != nil && f.AnteriorHasta.After(m.ahora()) {
			if v, err := m.cfg.Cifrador.Descifrar(f.SecretoAnteriorCifrado, DatosAsociadosRelevo(*f.ClaveAnteriorID)); err == nil {
				c.Secretos = append(c.Secretos, relevo.Secreto{ID: int(*f.ClaveAnteriorID), Valor: string(v), Hasta: f.AnteriorHasta})
			}
		}
	}
	filas, err := q.EmpresasDelRelevo(ctx)
	if err != nil {
		return relevo.Config{}, err
	}
	personas, err := q.PersonasDelRelevo(ctx)
	if err != nil {
		return relevo.Config{}, err
	}
	porEmpresa := map[int64][]int64{}
	for _, p := range personas {
		porEmpresa[p.EmpresaID] = append(porEmpresa[p.EmpresaID], p.UsuarioID)
	}
	for _, e := range filas {
		c.Empresas = append(c.Empresas, relevo.Empresa{ID: e.EmpresaID, Issabel: e.AudioIp, PuertoMin: int(e.AudioPuertoMin), PuertoMax: int(e.AudioPuertoMax),
			Max: int(e.RelevoMaxAsignaciones), Usuarios: porEmpresa[e.EmpresaID]})
	}
	return c, nil
}

// CorrerRelevo manda la configuración al relevo al cambiar algo (LISTEN iris_telefono_relevo) y cada
// revisionRelevo. Cada réplica la manda igual (la misma base): el relevo ignora una generación vieja.
func (m *Modulo) CorrerRelevo(ctx context.Context, pool *pgxpool.Pool, log *slog.Logger) {
	ultimo := ""
	empujar := func() {
		c, err := m.ConfigRelevo(ctx, mensajeriabd.New(pool))
		if err != nil {
			if ctx.Err() == nil {
				log.Warn("relevo: no se pudo leer la configuración", "err", err)
			}
			return
		}
		cctx, cancelar := context.WithTimeout(ctx, 5*time.Second)
		e, err := relevo.Enviar(cctx, m.cfg.TURN.Socket, c)
		cancelar()
		ahora := "ok:" + e.Estado + e.Motivo
		if err != nil {
			ahora = "sin_relevo"
		}
		// Solo los cambios de estado van al log (sin secretos: el estado no los trae).
		if ahora != ultimo {
			if err != nil {
				log.Info("relevo: el servicio turn no responde (¿está en el compose?)", "socket", m.cfg.TURN.Socket)
			} else {
				log.Info("relevo: configuración aplicada", "estado", e.Estado, "motivo", e.Motivo, "empresas", e.Empresas)
			}
			ultimo = ahora
		}
	}
	for ctx.Err() == nil {
		conn, err := pool.Acquire(ctx)
		if err != nil {
			_ = esperar(ctx, revisionRelevo)
			continue
		}
		if _, err := conn.Exec(ctx, "LISTEN iris_telefono_relevo"); err != nil {
			conn.Release()
			_ = esperar(ctx, revisionRelevo)
			continue
		}
		empujar()
		for ctx.Err() == nil {
			wctx, cancelar := context.WithTimeout(ctx, revisionRelevo)
			_, err := conn.Conn().WaitForNotification(wctx)
			cancelar()
			if err != nil && ctx.Err() == nil && !errors.Is(err, context.DeadlineExceeded) {
				break
			}
			empujar()
		}
		// La conexión con LISTEN no vuelve al pool.
		_ = conn.Conn().Close(context.Background())
		conn.Release()
	}
}
