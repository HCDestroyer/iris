package mensajeria

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	mrand "math/rand/v2"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	mensajeriabd "github.com/HCDestroyer/iris/apps/api/internal/mensajeria/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria/sippuente"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad"
)

// Llamadas entrantes en la app (contratos/voz.md §3.12, «E4c fase 4»). La app no tiene el WebSocket
// abierto todo el día (batería, y Android no lo deja vivo con la app cerrada): Iris tiene la extensión
// registrada por el técnico («guardia») mientras no la tiene abierta en ningún lado. Cuando entra una
// llamada, la guardia la deja sonando, Iris crea un timbre y manda un push de alta prioridad; si el
// técnico contesta, la app pide un ticket con el timbre, abre el WebSocket y hereda la conexión con la
// llamada (sippuente.Guardia.Entregar). Con el teléfono abierto en el panel o en /campo, la guardia se
// suelta y suena ahí (una sola conexión por persona, como siempre).

// Estados de una guardia.
const (
	guardiaConectando  = "conectando"
	guardiaRegistrada  = "registrada"
	guardiaEnNavegador = "en_navegador"
	guardiaSinRegistro = "sin_registro"
)

// Estados de un timbre.
const (
	timbreSonando     = "sonando"
	timbreContestando = "contestando"
	timbreContestado  = "contestado"
	timbreRechazado   = "rechazado"
)

// vivoGuardia: una conexión o una réplica sin latido en este tiempo ya no cuenta.
const vivoGuardia = 30 * time.Second

// GuardiaTelefono es la guardia de la persona (en GET /telefono y POST /telefono/guardia).
type GuardiaTelefono struct {
	Activa  bool       `json:"activa" doc:"Recibir llamadas en la app también con la app cerrada"`
	Estado  *string    `json:"estado" nullable:"true" enum:"conectando,registrada,en_navegador,sin_registro" doc:"registrada: suena en la app; en_navegador: el teléfono está abierto en el panel o en /campo y suena ahí; sin_registro: no se pudo registrar (motivo)"`
	Motivo  *string    `json:"motivo" nullable:"true" doc:"Por qué no se pudo registrar (los de GET /telefono, credenciales, demasiados_rechazos, centralita_no_responde)"`
	VenceEn *time.Time `json:"venceEn" nullable:"true" doc:"Sin renovarla (la app lo hace al abrirse), se apaga sola"`
	// cambio: la acción cambió algo (para auditar solo eso, no cada renovación).
	cambio bool
}

// EntradaGuardiaTelefono es POST /telefono/guardia.
type EntradaGuardiaTelefono struct {
	Activa bool `json:"activa" doc:"true la enciende o la renueva (24 h); false la apaga"`
}

// EntradaRechazarTimbre es POST /telefono/timbres/{id}/rechazar.
type EntradaRechazarTimbre struct {
	ID    uuid.UUID `json:"-"`
	Clave string    `json:"clave" minLength:"20" maxLength:"100" doc:"La clave del push de esa llamada"`
}

// MarshalJSON: a la auditoría nunca va la clave.
func (e EntradaRechazarTimbre) MarshalJSON() ([]byte, error) {
	return json.Marshal(map[string]any{"timbre_id": e.ID})
}

// TimbreRechazado es la respuesta de rechazar.
type TimbreRechazado struct {
	Estado string `json:"estado" enum:"rechazado"`
}

type entradaCrearTimbre struct {
	Usuario   int64      `json:"usuario_id"`
	Empresa   *int64     `json:"empresa_id"`
	Extension int64      `json:"extension_id"`
	Numero    string     `json:"-"`
	Nombre    string     `json:"-"`
	Llamada   *uuid.UUID `json:"llamada_id"`
}

type entradaTerminarTimbre struct {
	ID     uuid.UUID `json:"timbre_id"`
	Estado string    `json:"estado"`
}

type entradaQuitarGuardia struct {
	Usuario int64  `json:"usuario_id"`
	Origen  string `json:"origen"`
}

func timbreNoEncontrado() *nucleo.Problema {
	return nucleo.NuevoProblema(http.StatusNotFound, "timbre_no_encontrado", "No encontrado", "No existe esa llamada o la clave no es")
}

// Topes del rechazo sin sesión (como los enlaces de encuesta), en memoria por proceso. El rechazo se
// intenta siempre: una clave válida entra aunque el tope global esté excedido, y pasado el tope las
// inválidas responden 429 en vez de 404 (freno y alarma). El freno de quien abusa es por IP (la real,
// según IRIS_PROXIES_CONFIABLES): pasadas MaxTimbresInvalidosPorIP claves inválidas en VentanaTimbresIP,
// las inválidas de esa IP responden 429; las demás IP, no. La red del compose y los proxies no cuentan.
const (
	TopeTimbresInvalidos     = 60
	VentanaTimbresInvalido   = time.Minute
	MaxTimbresInvalidosPorIP = 10
	VentanaTimbresIP         = 10 * time.Minute
	// MaxCambiosGuardiaHora: encender y apagar la guardia, por persona y hora (cada cambio registra o
	// quita la extensión en la Issabel).
	MaxCambiosGuardiaHora = 12
	// MaxGuardiasPorCentralita: guardias que esta réplica mantiene a la vez en una centralita (cada una
	// es una conexión WSS y un registro en la Issabel).
	MaxGuardiasPorCentralita = 200
)

type topeTimbres struct {
	mu      sync.Mutex
	fin     time.Time
	cuenta  int64
	avisado bool
}

func (v *topeTimbres) fallo(ahora time.Time) (time.Time, bool) {
	v.mu.Lock()
	defer v.mu.Unlock()
	if !ahora.Before(v.fin) {
		v.fin, v.cuenta, v.avisado = ahora.Add(VentanaTimbresInvalido), 0, false
	}
	v.cuenta++
	if v.cuenta > TopeTimbresInvalidos {
		if !v.avisado {
			v.avisado = true
			slog.Warn("telefono: tope global de rechazos de timbre inválidos alcanzado", "tope", TopeTimbresInvalidos, "hasta", v.fin)
		}
		return v.fin, true
	}
	return time.Time{}, false
}

func demasiadosRechazosTimbre(hasta time.Time) *nucleo.Problema {
	return nucleo.DemasiadosIntentos("demasiados_intentos", "Demasiadas claves de llamada inválidas; vuelve a intentar en un momento", time.Until(hasta))
}

// RechazarTimbrePublico envuelve el rechazo sin sesión con el límite por IP. El caso de uso se
// ejecuta siempre: una clave válida entra aunque su IP o el tope global estén excedidos. Por IP solo
// cambia la respuesta de una clave inválida (404 → 429) para quien pasó su máximo. Una IP que no
// identifica a un cliente (la red del compose, un proxy: LimiteIP.Excluidas) no se cuenta.
func (m *Modulo) RechazarTimbrePublico(ctx context.Context, ip string, in EntradaRechazarTimbre) (TimbreRechazado, error) {
	ahora := time.Now()
	r, err := m.Centralita.Telefono.Guardia.Rechazar.Ejecutar(ctx, in)
	p, _ := nucleo.AProblema(err)
	if p == nil || (p.Codigo() != "timbre_no_encontrado" && p.Status != http.StatusTooManyRequests) {
		return r, err
	}
	hasta, excedida := m.limiteIPTimbres.Bloqueada(ip, ahora)
	m.limiteIPTimbres.Sumar(ip, ahora)
	if excedida && p.Status != http.StatusTooManyRequests {
		return TimbreRechazado{}, demasiadosRechazosTimbre(hasta)
	}
	return r, err
}

// rechazoTimbreInvalido: 404 o, pasado el tope global, 429.
func (m *Modulo) rechazoTimbreInvalido() error {
	if hasta, excedido := m.topeTimbres.fallo(time.Now()); excedido {
		return demasiadosRechazosTimbre(hasta)
	}
	return timbreNoEncontrado()
}

// auditarRechazoTimbre: los 404 y 429 de una clave inválida no se auditan (cualquiera puede provocarlos);
// se cuentan y van al log con muestreo.
func (m *Modulo) auditarRechazoTimbre(err error) bool {
	p, _ := nucleo.AProblema(err)
	if p.Codigo() != "timbre_no_encontrado" && p.Status != http.StatusTooManyRequests {
		return true
	}
	if n := m.rechazosTimbre.Add(1); n == 1 || n%100 == 0 {
		slog.Warn("telefono: rechazos de timbre inválidos sin auditar", "codigo", p.Codigo(), "total", n)
	}
	return false
}

// RechazosTimbreSinAuditar: cuántos rechazos sin sesión se descartaron sin auditar.
func (m *Modulo) RechazosTimbreSinAuditar() int64 { return m.rechazosTimbre.Load() }

func timbreTerminado() *nucleo.Problema {
	return nucleo.NuevoProblema(http.StatusGone, "timbre_terminado", "La llamada ya no está sonando",
		"Colgaron, la contestó otra persona o pasó el tiempo")
}

func guardiaDe(f *mensajeriabd.MensajeriaTelefonoGuardia) GuardiaTelefono {
	if f == nil {
		return GuardiaTelefono{}
	}
	e, v := f.Estado, f.VenceEn
	return GuardiaTelefono{Activa: true, Estado: &e, Motivo: f.Motivo, VenceEn: &v}
}

// casosGuardia: la guardia y los timbres.
type casosGuardia struct {
	Cambiar  *auditoria.Caso[EntradaGuardiaTelefono, GuardiaTelefono]
	Rechazar *auditoria.Caso[EntradaRechazarTimbre, TimbreRechazado]
	// Como sistema: los usa la guardia.
	crearTimbre    *auditoria.Caso[entradaCrearTimbre, uuid.UUID]
	terminarTimbre *auditoria.Caso[entradaTerminarTimbre, bool]
	quitar         *auditoria.Caso[entradaQuitarGuardia, bool]
	vencer         *auditoria.Caso[struct{}, int]
}

func eventoGuardia(t *auditoria.Tx, usuario int64, empresa *int64, extension int64, activa bool, origen string) error {
	return t.EmitirEnEmpresa("telefono.guardia_cambiada", empresa, map[string]any{"usuario_id": usuario, "empresa_id": empresa,
		"extension_id": extension, "activa": activa, "origen": origen})
}

func (m *Modulo) nuevosCasosGuardia(k *casosTelefono) {
	g := &k.Guardia
	g.Cambiar = auditoria.Nuevo(auditoria.Caso[EntradaGuardiaTelefono, GuardiaTelefono]{
		Accion: "telefono.guardia", Acceso: auditoria.Autenticado, AuditarExito: func(r GuardiaTelefono) bool { return r.cambio },
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaGuardiaTelefono) (GuardiaTelefono, error) {
			if err := soloSesion(ctx); err != nil {
				return GuardiaTelefono{}, err
			}
			q := mensajeriabd.New(t)
			actor := contexto.ActorDe(ctx)
			ahora := m.ahora()
			// Cada cambio registra o quita la extensión en la Issabel: como mucho MaxCambiosGuardiaHora.
			limitarCambio := func() error {
				if err := q.CandadoChat(ctx, "telefono:guardia:"+strconv.FormatInt(actor.ID, 10)); err != nil {
					return err
				}
				n, err := q.CambiosGuardiaRecientes(ctx, mensajeriabd.CambiosGuardiaRecientesParams{UsuarioID: actor.ID, Desde: ahora.Add(-time.Hour)})
				if err != nil {
					return err
				}
				if n >= MaxCambiosGuardiaHora {
					return nucleo.NuevoProblema(http.StatusTooManyRequests, "demasiados_intentos", "Demasiados intentos",
						"Encendiste y apagaste «Recibir llamadas» muchas veces seguidas: espera un rato").ConCabecera("Retry-After", "600")
				}
				return q.AnotarCambioGuardia(ctx, mensajeriabd.AnotarCambioGuardiaParams{UsuarioID: actor.ID, En: ahora})
			}
			if !in.Activa {
				if _, err := q.GuardiaDeUsuario(ctx, actor.ID); errors.Is(err, pgx.ErrNoRows) {
					return GuardiaTelefono{}, nil
				} else if err != nil {
					return GuardiaTelefono{}, err
				}
				if err := limitarCambio(); err != nil {
					return GuardiaTelefono{}, err
				}
				f, err := q.QuitarGuardia(ctx, actor.ID)
				if errors.Is(err, pgx.ErrNoRows) {
					return GuardiaTelefono{}, nil
				}
				if err != nil {
					return GuardiaTelefono{}, err
				}
				t.FijarEmpresa(derefEmpresa(f.EmpresaID))
				t.FijarEntidad("centralita_extension", f.ExtensionID)
				t.AlConfirmar(func(context.Context) { m.guardias.despertar() })
				return GuardiaTelefono{cambio: true}, eventoGuardia(t, actor.ID, f.EmpresaID, f.ExtensionID, false, "app")
			}
			x, motivo, err := m.telefonoDisponible(ctx, q)
			if err != nil {
				return GuardiaTelefono{}, err
			}
			if motivo != "" {
				return GuardiaTelefono{}, problemaTelefono(motivo)
			}
			if _, err := q.GuardiaDeUsuario(ctx, actor.ID); errors.Is(err, pgx.ErrNoRows) {
				if err := limitarCambio(); err != nil {
					return GuardiaTelefono{}, err
				}
			} else if err != nil {
				return GuardiaTelefono{}, err
			}
			f, err := q.GuardarGuardia(ctx, mensajeriabd.GuardarGuardiaParams{UsuarioID: actor.ID, EmpresaID: ptrEmpresa(empresaDeCtx(ctx)),
				ExtensionID: x.ID, SesionID: contexto.SesionDe(ctx).ID, Ahora: ahora, VenceEn: ahora.Add(m.cfg.GuardiaVida)})
			if err != nil {
				return GuardiaTelefono{}, err
			}
			fila := mensajeriabd.MensajeriaTelefonoGuardia{UsuarioID: f.UsuarioID, EmpresaID: f.EmpresaID, ExtensionID: f.ExtensionID, SesionID: f.SesionID,
				ActivadaEn: f.ActivadaEn, VenceEn: f.VenceEn, Estado: f.Estado, Motivo: f.Motivo, EstadoEn: f.EstadoEn, Replica: f.Replica, LatidoEn: f.LatidoEn}
			out := guardiaDe(&fila)
			t.AlConfirmar(func(context.Context) { m.guardias.despertar() })
			if !f.Nueva {
				return out, nil // una renovación: sin auditoría ni evento
			}
			out.cambio = true
			t.FijarEntidad("centralita_extension", x.ID)
			return out, eventoGuardia(t, actor.ID, f.EmpresaID, x.ID, true, "app")
		},
	})
	g.Rechazar = auditoria.Nuevo(auditoria.Caso[EntradaRechazarTimbre, TimbreRechazado]{
		// Sin sesión: el botón «Rechazar» de la notificación lo manda el teléfono con la clave del push. Sin
		// una clave válida siempre 404 (no dice si el timbre existe); 410 solo con la clave correcta.
		Accion: "telefono.rechazar_timbre", Acceso: auditoria.Publico, AuditarError: m.auditarRechazoTimbre,
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaRechazarTimbre) (TimbreRechazado, error) {
			q := mensajeriabd.New(t)
			f, err := q.TimbreParaCambiar(ctx, in.ID)
			if errors.Is(err, pgx.ErrNoRows) {
				return TimbreRechazado{}, m.rechazoTimbreInvalido()
			}
			if err != nil {
				return TimbreRechazado{}, err
			}
			h := sha256.Sum256([]byte(in.Clave))
			if subtle.ConstantTimeCompare(f.ClaveHash, h[:]) != 1 {
				return TimbreRechazado{}, m.rechazoTimbreInvalido()
			}
			if f.Clave == nil || (f.Estado != timbreSonando && f.Estado != timbreContestando) || !f.VenceEn.After(m.ahora()) {
				return TimbreRechazado{}, timbreTerminado()
			}
			t.FijarEmpresa(derefEmpresa(f.EmpresaID))
			t.FijarEntidad("telefono_timbre", f.ID)
			if _, err := m.cambiarTimbre(ctx, t, q, f.ID, timbreRechazado); err != nil {
				return TimbreRechazado{}, err
			}
			// La guardia lo ve en su vigía (un segundo como mucho); en este proceso, al momento.
			t.AlConfirmar(func(context.Context) { m.guardias.avisarTimbre(f.ID) })
			return TimbreRechazado{Estado: timbreRechazado}, nil
		},
	})
	g.crearTimbre = auditoria.Nuevo(auditoria.Caso[entradaCrearTimbre, uuid.UUID]{
		Accion: "telefono.timbre", Acceso: auditoria.Autenticado,
		Logica: func(ctx context.Context, t *auditoria.Tx, in entradaCrearTimbre) (uuid.UUID, error) {
			q := mensajeriabd.New(t)
			id, err := uuid.NewV7()
			if err != nil {
				return uuid.Nil, err
			}
			crudo := make([]byte, 32)
			if _, err := rand.Read(crudo); err != nil {
				return uuid.Nil, err
			}
			clave := base64.RawURLEncoding.EncodeToString(crudo)
			hash := sha256.Sum256([]byte(clave))
			ahora := m.ahora()
			var nombre *string
			if in.Nombre != "" {
				nombre = &in.Nombre
			}
			f, err := q.InsertarTimbre(ctx, mensajeriabd.InsertarTimbreParams{ID: id, UsuarioID: in.Usuario, EmpresaID: in.Empresa, ExtensionID: in.Extension,
				Numero: in.Numero, Nombre: nombre, LlamadaID: pgUUID(in.Llamada), Clave: &clave, ClaveHash: hash[:], Replica: m.idProceso, Ahora: ahora,
				VenceEn: ahora.Add(m.cfg.TimbreEspera + 20*time.Second)})
			if err != nil {
				return uuid.Nil, err
			}
			t.FijarEmpresa(derefEmpresa(in.Empresa))
			t.FijarEntidad("telefono_timbre", id)
			return id, t.Emitir("llamada.timbre_app", map[string]any{"timbre_id": id, "empresa_id": in.Empresa, "usuario_id": in.Usuario,
				"extension_id": in.Extension, "llamada_id": in.Llamada, "vence_en": f.VenceEn})
		},
	})
	g.terminarTimbre = auditoria.Nuevo(auditoria.Caso[entradaTerminarTimbre, bool]{
		Accion: "telefono.timbre_terminado", Acceso: auditoria.Autenticado, AuditarExito: func(c bool) bool { return c },
		Logica: func(ctx context.Context, t *auditoria.Tx, in entradaTerminarTimbre) (bool, error) {
			q := mensajeriabd.New(t)
			f, err := q.TimbreParaCambiar(ctx, in.ID)
			if errors.Is(err, pgx.ErrNoRows) {
				return false, nil
			}
			if err != nil {
				return false, err
			}
			t.FijarEmpresa(derefEmpresa(f.EmpresaID))
			t.FijarEntidad("telefono_timbre", f.ID)
			return m.cambiarTimbre(ctx, t, q, f.ID, in.Estado)
		},
	})
	g.quitar = auditoria.Nuevo(auditoria.Caso[entradaQuitarGuardia, bool]{
		Accion: "telefono.guardia_quitada", Acceso: auditoria.Autenticado, AuditarExito: func(c bool) bool { return c },
		Logica: func(ctx context.Context, t *auditoria.Tx, in entradaQuitarGuardia) (bool, error) {
			f, err := mensajeriabd.New(t).QuitarGuardia(ctx, in.Usuario)
			if errors.Is(err, pgx.ErrNoRows) {
				return false, nil
			}
			if err != nil {
				return false, err
			}
			t.FijarEmpresa(derefEmpresa(f.EmpresaID))
			t.FijarEntidad("centralita_extension", f.ExtensionID)
			return true, eventoGuardia(t, in.Usuario, f.EmpresaID, f.ExtensionID, false, in.Origen)
		},
	})
	g.vencer = auditoria.Nuevo(auditoria.Caso[struct{}, int]{
		Accion: "telefono.guardias_vencidas", Acceso: auditoria.Autenticado, AuditarExito: func(n int) bool { return n > 0 },
		Logica: func(ctx context.Context, t *auditoria.Tx, _ struct{}) (int, error) {
			q := mensajeriabd.New(t)
			ahora := m.ahora()
			if err := q.BorrarTimbresViejos(ctx, ahora.Add(-24*time.Hour)); err != nil {
				return 0, err
			}
			if err := q.BorrarCambiosGuardia(ctx, ahora.Add(-time.Hour)); err != nil {
				return 0, err
			}
			// Timbres vencidos que siguen sonando (la guardia o su réplica murieron): fallidos y sin clave.
			vencidos, err := q.VencerTimbres(ctx, ahora)
			if err != nil {
				return 0, err
			}
			for _, v := range vencidos {
				if err := t.EmitirEnEmpresa("llamada.timbre_terminado", v.EmpresaID, map[string]any{"timbre_id": v.ID, "empresa_id": v.EmpresaID,
					"usuario_id": v.UsuarioID, "estado": "fallido", "llamada_id": uuidDe(v.LlamadaID)}); err != nil {
					return 0, err
				}
			}
			fs, err := q.BorrarGuardiasVencidas(ctx, ahora)
			if err != nil {
				return 0, err
			}
			for _, f := range fs {
				if err := eventoGuardia(t, f.UsuarioID, f.EmpresaID, f.ExtensionID, false, "vencida"); err != nil {
					return 0, err
				}
			}
			t.Anotar(map[string]any{"guardias": len(fs), "timbres_vencidos": len(vencidos)})
			return len(fs) + len(vencidos), nil
		},
	})
}

// cambiarTimbre pasa el timbre a un estado (desde sonando o contestando) con su evento si termina.
func (m *Modulo) cambiarTimbre(ctx context.Context, t *auditoria.Tx, q *mensajeriabd.Queries, id uuid.UUID, estado string) (bool, error) {
	de := []string{timbreSonando, timbreContestando}
	if estado == timbreContestando {
		de = []string{timbreSonando}
	}
	f, err := q.CambiarTimbre(ctx, mensajeriabd.CambiarTimbreParams{ID: id, A: estado, De: de, Ahora: m.ahora()})
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if estado == timbreContestando {
		return true, nil
	}
	// El push que apaga el timbre en los teléfonos de la persona (también en el que contestó).
	return true, t.Emitir("llamada.timbre_terminado", map[string]any{"timbre_id": f.ID, "empresa_id": f.EmpresaID, "usuario_id": f.UsuarioID,
		"estado": estado, "llamada_id": uuidDe(f.LlamadaID)})
}

// El gestor de las guardias de este proceso -----------------------------------------------------------

type gestorGuardias struct {
	m         *Modulo
	mu        sync.Mutex
	vivas     map[int64]*guardiaViva
	timbres   map[uuid.UUID]*timbreVivo
	tocar     chan struct{}
	avisos    map[uuid.UUID]chan struct{}
	terminado map[string]string // Call-ID → motivo, de entrantes que terminaron antes de tener timbre
}

type guardiaViva struct {
	usuario int64
	// La extensión, la empresa y la sesión con que arrancó: si la app la renueva con otras (cambió de
	// empresa o volvió a entrar), esta se suelta y arranca otra.
	extension  int64
	empresa    int64
	sesion     int64
	centralita int64
	cancelar   context.CancelFunc
	hecho      chan struct{}
	mu         sync.Mutex
	g          *sippuente.Guardia
	soltando   bool
}

func (gv *guardiaViva) fijar(g *sippuente.Guardia) {
	gv.mu.Lock()
	gv.g = g
	gv.mu.Unlock()
}

type timbreVivo struct {
	g      *sippuente.Guardia
	callID string
}

func nuevoGestorGuardias(m *Modulo) *gestorGuardias {
	return &gestorGuardias{m: m, vivas: map[int64]*guardiaViva{}, timbres: map[uuid.UUID]*timbreVivo{}, tocar: make(chan struct{}, 1),
		avisos: map[uuid.UUID]chan struct{}{}, terminado: map[string]string{}}
}

// despertar: revisar las guardias ya (la app encendió o apagó la suya).
func (gg *gestorGuardias) despertar() {
	select {
	case gg.tocar <- struct{}{}:
	default:
	}
}

// avisarTimbre: el timbre cambió en la base (rechazado o contestando): su vigía lo mira ya.
func (gg *gestorGuardias) avisarTimbre(id uuid.UUID) {
	gg.mu.Lock()
	c := gg.avisos[id]
	gg.mu.Unlock()
	if c != nil {
		select {
		case c <- struct{}{}:
		default:
		}
	}
}

// entregar la conexión de la guardia con la entrante del timbre (la app la contesta).
func (gg *gestorGuardias) entregar(ctx context.Context, id uuid.UUID) (sippuente.Lado, error) {
	gg.mu.Lock()
	tv := gg.timbres[id]
	delete(gg.timbres, id)
	gg.mu.Unlock()
	if tv == nil {
		return nil, timbreTerminado()
	}
	lado, err := tv.g.Entregar(ctx, tv.callID)
	if err != nil {
		return nil, timbreTerminado()
	}
	sctx := contexto.Sistema(context.WithoutCancel(ctx), contexto.CanalWorker)
	if _, err := gg.m.Centralita.Telefono.Guardia.terminarTimbre.Ejecutar(sctx, entradaTerminarTimbre{ID: id, Estado: timbreContestado}); err != nil {
		slog.Default().WarnContext(ctx, "telefono: no se pudo marcar el timbre contestado", "err", err)
	}
	return lado, nil
}

// CorrerGuardias mantiene las guardias de las personas que no tienen el teléfono abierto (cmd/mensajeria).
func (m *Modulo) CorrerGuardias(ctx context.Context, pool *pgxpool.Pool, log *slog.Logger) {
	if log == nil {
		log = slog.Default()
	}
	gg := m.guardias
	t := time.NewTicker(m.cfg.GuardiaRevision)
	defer t.Stop()
	for {
		gg.revisar(ctx, pool, log)
		select {
		case <-ctx.Done():
			gg.mu.Lock()
			vivas := make([]*guardiaViva, 0, len(gg.vivas))
			for _, gv := range gg.vivas {
				vivas = append(vivas, gv)
			}
			gg.mu.Unlock()
			for _, gv := range vivas {
				gv.cancelar()
				<-gv.hecho
			}
			return
		case <-t.C:
		case <-gg.tocar:
		}
	}
}

func (gg *gestorGuardias) revisar(ctx context.Context, pool *pgxpool.Pool, log *slog.Logger) {
	m := gg.m
	sctx := nucleo.ConBD(contexto.Sistema(ctx, contexto.CanalWorker), pool)
	if _, err := m.Centralita.Telefono.Guardia.vencer.Ejecutar(sctx, struct{}{}); err != nil && ctx.Err() == nil {
		log.WarnContext(ctx, "telefono: no se pudieron vencer las guardias", "err", err)
	}
	q := mensajeriabd.New(pool)
	ahora := m.ahora()
	fs, err := q.GuardiasVigentes(ctx, mensajeriabd.GuardiasVigentesParams{VivoDesde: ahora.Add(-vivoGuardia), Ahora: ahora, Replica: m.idProceso})
	if err != nil {
		if ctx.Err() == nil {
			log.WarnContext(ctx, "telefono: leer las guardias", "err", err)
		}
		return
	}
	quiere := map[int64]mensajeriabd.GuardiasVigentesRow{}
	for _, f := range fs {
		if f.ConConexion {
			// Suena en el navegador (o la app ya contesta por su propia conexión).
			_ = q.EstadoGuardia(ctx, mensajeriabd.EstadoGuardiaParams{UsuarioID: f.UsuarioID, Estado: guardiaEnNavegador, Ahora: ahora})
			continue
		}
		quiere[f.UsuarioID] = f
	}
	gg.mu.Lock()
	defer gg.mu.Unlock()
	for u, gv := range gg.vivas {
		select {
		case <-gv.hecho:
			delete(gg.vivas, u)
			continue
		default:
		}
		f, ok := quiere[u]
		if !ok || f.ExtensionID != gv.extension || derefEmpresa(f.EmpresaID) != gv.empresa || f.SesionID != gv.sesion {
			gg.soltar(ctx, gv)
			continue
		}
		if _, err := q.TomarGuardia(ctx, mensajeriabd.TomarGuardiaParams{UsuarioID: u, Replica: m.idProceso, Ahora: ahora, VivoDesde: ahora.Add(-vivoGuardia)}); errors.Is(err, pgx.ErrNoRows) {
			gg.soltar(ctx, gv)
		}
	}
	porCentralita := map[int64]int{}
	for _, gv := range gg.vivas {
		porCentralita[gv.centralita]++
	}
	for u, f := range quiere {
		if _, ok := gg.vivas[u]; ok {
			continue
		}
		// Un tope de guardias por centralita (cada una es una conexión y un registro en la Issabel).
		if porCentralita[f.CentralitaID] >= MaxGuardiasPorCentralita {
			motivo := "tope_centralita"
			_ = q.EstadoGuardia(ctx, mensajeriabd.EstadoGuardiaParams{UsuarioID: u, Estado: guardiaSinRegistro, Motivo: &motivo, Ahora: ahora})
			continue
		}
		if _, err := q.TomarGuardia(ctx, mensajeriabd.TomarGuardiaParams{UsuarioID: u, Replica: m.idProceso, Ahora: ahora, VivoDesde: ahora.Add(-vivoGuardia)}); err != nil {
			continue // otra réplica viva la tiene, o venció
		}
		gctx, cancelar := context.WithCancel(ctx)
		gv := &guardiaViva{usuario: u, extension: f.ExtensionID, empresa: derefEmpresa(f.EmpresaID), sesion: f.SesionID, centralita: f.CentralitaID,
			cancelar: cancelar, hecho: make(chan struct{})}
		gg.vivas[u] = gv
		porCentralita[f.CentralitaID]++
		go func(f mensajeriabd.GuardiasVigentesRow) {
			defer close(gv.hecho)
			defer cancelar()
			gg.correr(gctx, pool, log.With("usuario_id", u), gv, f)
		}(f)
	}
}

// soltar una guardia que ya no va (el teléfono se abrió en otro lado, se apagó o venció). Con una
// entrante sonando espera a la siguiente revisión: la llamada termina sola.
func (gg *gestorGuardias) soltar(ctx context.Context, gv *guardiaViva) {
	gv.mu.Lock()
	if gv.soltando {
		gv.mu.Unlock()
		return
	}
	g := gv.g
	gv.soltando = true
	gv.mu.Unlock()
	if g == nil {
		gv.cancelar()
		return
	}
	for _, tv := range gg.timbres {
		if tv.g == g {
			gv.mu.Lock()
			gv.soltando = false
			gv.mu.Unlock()
			return
		}
	}
	go func() {
		if err := g.Soltar(ctx); err != nil {
			gv.cancelar()
		}
	}()
}

// correr una guardia hasta que se suelta, se entrega o el contexto termina (con reintentos).
func (gg *gestorGuardias) correr(ctx context.Context, pool *pgxpool.Pool, log *slog.Logger, gv *guardiaViva, f mensajeriabd.GuardiasVigentesRow) {
	m := gg.m
	defer func() {
		sctx, c := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		_ = mensajeriabd.New(pool).SoltarGuardia(sctx, mensajeriabd.SoltarGuardiaParams{UsuarioID: f.UsuarioID, Replica: m.idProceso})
		c()
	}()
	fallos := 0
	for ctx.Err() == nil {
		espera, registrada := gg.una(ctx, pool, log, gv, f)
		if espera < 0 {
			return
		}
		if registrada {
			fallos = 0
		} else {
			fallos++
		}
		if !esperar(ctx, esperaGuardia(espera, fallos)) {
			return
		}
	}
}

// MaxEsperaGuardia: la espera más larga entre intentos de una guardia que no logra registrarse.
const MaxEsperaGuardia = 15 * time.Minute

// esperaGuardia: espera exponencial por fallos seguidos (base, 2×, 4×…, hasta MaxEsperaGuardia) con una
// variación al azar de ±25 %, así las guardias de una centralita que se cayó no vuelven todas a la vez.
func esperaGuardia(base time.Duration, fallos int) time.Duration {
	d := base
	for i := 1; i < fallos && d < MaxEsperaGuardia; i++ {
		d *= 2
	}
	d = min(d, MaxEsperaGuardia)
	return time.Duration(float64(d) * (0.75 + mrand.Float64()*0.5)) //nolint:gosec // variación de una espera, no es seguridad
}

// ctxGuardia: el contexto de la persona con la sesión de su app (sus permisos de ahora).
func (m *Modulo) ctxGuardia(ctx context.Context, pool *pgxpool.Pool, f mensajeriabd.GuardiasVigentesRow) (context.Context, error) {
	uctx := contexto.ConActor(ctx, contexto.Actor{Tipo: contexto.ActorUsuario, ID: f.UsuarioID}, contexto.Permisos{})
	uctx = contexto.ConSesion(uctx, contexto.Sesion{ID: f.SesionID, UsuarioID: f.UsuarioID})
	uctx = contexto.ConCanal(uctx, contexto.CanalWorker)
	if contexto.RequestIDDe(uctx) == "" {
		uctx = contexto.ConRequestID(uctx, contexto.NuevoRequestID())
	}
	if f.EmpresaID != nil {
		uctx = contexto.ConEmpresas(uctx, contexto.Empresas{Estado: contexto.EmpresaActiva, Activa: *f.EmpresaID, Disponibles: []int64{*f.EmpresaID}})
	} else {
		uctx = contexto.ConEmpresas(uctx, contexto.Empresas{Estado: contexto.EmpresaSinConector, Disponibles: []int64{}})
	}
	uctx = nucleo.ConBD(uctx, pool)
	return identidad.Revalidar(uctx, pool)
}

// una vuelta: conecta, registra y atiende. Devuelve cuánto esperar antes de otra (< 0: terminar).
func (gg *gestorGuardias) una(ctx context.Context, pool *pgxpool.Pool, log *slog.Logger, gv *guardiaViva, f mensajeriabd.GuardiasVigentesRow) (time.Duration, bool) {
	m := gg.m
	q := mensajeriabd.New(pool)
	estado := func(e string, motivo *string) {
		sctx, c := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer c()
		_ = q.EstadoGuardia(sctx, mensajeriabd.EstadoGuardiaParams{UsuarioID: f.UsuarioID, Estado: e, Motivo: motivo, Ahora: m.ahora()})
	}
	sinRegistro := func(motivo string) { estado(guardiaSinRegistro, &motivo) }
	registrada := false
	uctx, err := m.ctxGuardia(ctx, pool, f)
	if err != nil {
		var p *nucleo.Problema
		if errors.As(err, &p) {
			// La sesión de la app se cerró (o ya no opera en la empresa): la guardia se apaga.
			sctx := nucleo.ConBD(contexto.Sistema(context.WithoutCancel(ctx), contexto.CanalWorker), pool)
			if _, err := m.Centralita.Telefono.Guardia.quitar.Ejecutar(sctx, entradaQuitarGuardia{Usuario: f.UsuarioID, Origen: "sesion_cerrada"}); err != nil {
				log.WarnContext(ctx, "telefono: no se pudo quitar la guardia", "err", err)
			}
			return -1, registrada
		}
		return 10 * time.Second, registrada
	}
	x, motivo, err := m.telefonoDisponible(uctx, q)
	if err != nil {
		return 10 * time.Second, registrada
	}
	if motivo != "" {
		sinRegistro(motivo)
		return m.cfg.GuardiaReintento, registrada
	}
	if err := m.limitarRechazos(uctx, q, x.CentralitaID); err != nil {
		sinRegistro("demasiados_rechazos")
		return m.cfg.GuardiaReintento, registrada
	}
	if err := m.validarHostCentralita(x.Host); err != nil {
		sinRegistro("centralita_no_responde")
		return m.cfg.GuardiaReintento, registrada
	}
	secreto, err := m.descifrarSIP(x.ID, x.SipSecretoCifrado)
	if err != nil {
		sinRegistro(motivoSinCredencial)
		return m.cfg.GuardiaReintento, registrada
	}
	estado(guardiaConectando, nil)
	c, _, err := sippuente.Conectar(ctx, m.opcionesWSS(x.Host, x.WssPuerto, x.WssRuta, *x.WssHuella))
	if err != nil {
		sinRegistro("centralita_no_responde")
		return 30 * time.Second, registrada
	}
	linea := sippuente.NuevaLinea(c)
	guardadoEn := *x.SipGuardadoEn
	var g *sippuente.Guardia
	g = sippuente.NuevaGuardia(sippuente.OpcionesGuardia{
		Credencial: sippuente.Credencial{Usuario: *x.SipUsuario, Secreto: secreto, Dominio: x.Dominio},
		Espera:     m.cfg.TimbreEspera,
		Log:        log,
		AlSonar: func(sctx context.Context, e sippuente.Entrante) error {
			return gg.sonar(sctx, pool, log, g, f, x.ID, e)
		},
		AlTerminar: func(sctx context.Context, callID, motivo string) { gg.terminar(sctx, pool, log, g, callID, motivo) },
	}, linea)
	credenciales := func() {
		hctx := context.WithoutCancel(uctx)
		if _, err := m.Centralita.Telefono.rechazoPuente.Ejecutar(contexto.Sistema(hctx, contexto.CanalWorker),
			entradaRechazoPuente{CentralitaID: x.CentralitaID}); err != nil {
			log.WarnContext(ctx, "telefono: no se pudo contar el rechazo de la centralita", "err", err)
		}
		if _, err := m.Centralita.Telefono.credenciales.Ejecutar(hctx, entradaCredenciales{ExtensionID: x.ID, GuardadoEn: guardadoEn}); err != nil {
			log.WarnContext(ctx, "telefono: no se pudo anotar la credencial rechazada", "err", err)
		}
		sinRegistro("credenciales")
	}
	if err := g.Registrar(ctx); err != nil {
		linea.Cerrar(sippuente.CierreNormal, "")
		switch {
		case errors.Is(err, sippuente.ErrCredenciales):
			credenciales()
		case errors.Is(err, sippuente.ErrDesafioNoSoportado):
			sinRegistro("desafio_no_soportado")
		default:
			sinRegistro("centralita_no_responde")
			return 30 * time.Second, registrada
		}
		return m.cfg.GuardiaReintento, registrada
	}
	estado(guardiaRegistrada, nil)
	registrada = true
	gv.fijar(g)
	lctx, cancelarLatido := context.WithCancel(ctx)
	go gg.latido(lctx, uctx, pool, g, x.ID, guardadoEn)
	err = g.Correr(ctx)
	cancelarLatido()
	gv.fijar(nil)
	if errors.Is(err, sippuente.ErrEntregada) {
		// La conexión ahora es de la app (la cierra el puente). La siguiente guardia la arranca la revisión
		// cuando la llamada termine.
		return -1, registrada
	}
	linea.Cerrar(sippuente.CierreNormal, "")
	switch {
	case err == nil, ctx.Err() != nil:
		return -1, registrada // se soltó (el teléfono se abrió en otro lado) o el proceso se apaga
	case errors.Is(err, sippuente.ErrCredenciales):
		credenciales()
		return m.cfg.GuardiaReintento, false
	}
	estado(guardiaConectando, nil)
	return 5 * time.Second, registrada // la Issabel cerró: otra vez
}

// latido: cada TelefonoLatido, la sesión de la app, los permisos y la extensión. Si algo cambió, la
// guardia para (y la siguiente vuelta decide).
func (gg *gestorGuardias) latido(ctx, uctx context.Context, pool *pgxpool.Pool, g *sippuente.Guardia, extension int64, guardadoEn time.Time) {
	t := time.NewTicker(gg.m.cfg.TelefonoLatido)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		nctx, err := identidad.Revalidar(uctx, pool)
		if err != nil {
			var p *nucleo.Problema
			if errors.As(err, &p) {
				g.Parar()
				return
			}
			continue
		}
		x, motivo, err := gg.m.telefonoDisponible(nctx, mensajeriabd.New(pool))
		if err != nil {
			continue
		}
		if motivo != "" || x.ID != extension || x.SipGuardadoEn == nil || !x.SipGuardadoEn.Equal(guardadoEn) {
			g.Parar()
			return
		}
	}
}

// sonar: entró una llamada a la guardia. El timbre (con su evento, que manda el push) y su vigía.
func (gg *gestorGuardias) sonar(ctx context.Context, pool *pgxpool.Pool, log *slog.Logger, g *sippuente.Guardia, f mensajeriabd.GuardiasVigentesRow,
	extension int64, e sippuente.Entrante) error {
	m := gg.m
	q := mensajeriabd.New(pool)
	var llamada *uuid.UUID
	if d := soloDigitos(e.Numero); len(d) >= 8 {
		if id, err := q.LlamadaEntranteDeUsuario(ctx, mensajeriabd.LlamadaEntranteDeUsuarioParams{UsuarioID: f.UsuarioID,
			Desde: m.ahora().Add(-30 * time.Second), Digitos: d}); err == nil {
			llamada = &id
		}
	}
	numero := e.Numero
	if len(numero) > 40 {
		numero = numero[:40]
	}
	sctx := nucleo.ConBD(contexto.Sistema(ctx, contexto.CanalWorker), pool)
	id, err := m.Centralita.Telefono.Guardia.crearTimbre.Ejecutar(sctx, entradaCrearTimbre{Usuario: f.UsuarioID, Empresa: f.EmpresaID, Extension: extension,
		Numero: numero, Nombre: e.Nombre, Llamada: llamada})
	if err != nil {
		return err
	}
	aviso := make(chan struct{}, 1)
	gg.mu.Lock()
	if motivo, ya := gg.terminado[e.CallID]; ya {
		// Colgaron antes de que el timbre existiera.
		delete(gg.terminado, e.CallID)
		gg.mu.Unlock()
		_, _ = m.Centralita.Telefono.Guardia.terminarTimbre.Ejecutar(sctx, entradaTerminarTimbre{ID: id, Estado: motivo})
		return nil
	}
	gg.timbres[id] = &timbreVivo{g: g, callID: e.CallID}
	gg.avisos[id] = aviso
	gg.mu.Unlock()
	go gg.vigilar(ctx, pool, log, id, aviso)
	return nil
}

// vigilar el timbre en la base mientras suena: «Rechazar» (del push, sin sesión) y «contestando».
func (gg *gestorGuardias) vigilar(ctx context.Context, pool *pgxpool.Pool, log *slog.Logger, id uuid.UUID, aviso <-chan struct{}) {
	defer func() {
		gg.mu.Lock()
		delete(gg.avisos, id)
		gg.mu.Unlock()
	}()
	q := mensajeriabd.New(pool)
	t := time.NewTicker(time.Second)
	defer t.Stop()
	extendido := false
	fin := time.After(gg.m.cfg.TimbreEspera + time.Minute)
	for {
		select {
		case <-ctx.Done():
			return
		case <-fin:
			return
		case <-t.C:
		case <-aviso:
		}
		gg.mu.Lock()
		tv := gg.timbres[id]
		gg.mu.Unlock()
		if tv == nil {
			return // terminó en la guardia o se entregó
		}
		f, err := q.TimbrePorID(ctx, id)
		if err != nil {
			continue
		}
		switch f.Estado {
		case timbreRechazado:
			gg.mu.Lock()
			delete(gg.timbres, id)
			gg.mu.Unlock()
			if err := tv.g.Rechazar(ctx, tv.callID); err != nil && !errors.Is(err, sippuente.ErrSinTimbre) {
				log.WarnContext(ctx, "telefono: no se pudo rechazar en la centralita", "err", err)
			}
			return
		case timbreContestando:
			if !extendido {
				extendido = true
				_ = tv.g.Contestando(ctx, tv.callID)
			}
		}
	}
}

// terminar: la entrante terminó en la guardia (colgaron, nadie contestó, rechazada o falló).
func (gg *gestorGuardias) terminar(ctx context.Context, pool *pgxpool.Pool, log *slog.Logger, g *sippuente.Guardia, callID, motivo string) {
	gg.mu.Lock()
	var id uuid.UUID
	for k, tv := range gg.timbres {
		if tv.g == g && tv.callID == callID {
			id = k
			delete(gg.timbres, k)
			break
		}
	}
	if id == uuid.Nil {
		if motivo != sippuente.FinRechazado {
			gg.terminado[callID] = motivo
			if len(gg.terminado) > 64 {
				for k := range gg.terminado {
					delete(gg.terminado, k)
					break
				}
			}
		}
		gg.mu.Unlock()
		return
	}
	gg.mu.Unlock()
	sctx := nucleo.ConBD(contexto.Sistema(ctx, contexto.CanalWorker), pool)
	if _, err := gg.m.Centralita.Telefono.Guardia.terminarTimbre.Ejecutar(sctx, entradaTerminarTimbre{ID: id, Estado: motivo}); err != nil {
		log.WarnContext(ctx, "telefono: no se pudo cerrar el timbre", "err", err)
	}
}
