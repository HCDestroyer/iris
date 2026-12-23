package campo

import (
	"bufio"
	"context"
	"fmt"
	"log/slog"
	"math/rand/v2"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad"
)

// Mapa del despacho en vivo (migración campo_despacho_en_vivo): una posición nueva o una ruta que
// cambia hacen NOTIFY iris_despacho «<empresa>:<que>»; la API despierta los flujos SSE
// GET /campo/posiciones/eventos de esa empresa. El flujo solo dice qué cambió, nunca quién ni
// dónde: el panel vuelve a leer GET /campo/posiciones/ultimas y GET /rutas, que aplican el alcance.

// CanalDespacho de NOTIFY (disparadores de campo.posiciones_ultimas y agenda.rutas).
const CanalDespacho = "iris_despacho"

const (
	avisoPosiciones uint32 = 1 << iota
	avisoRutas
)

const (
	// flujosDespachoPorUsuario: pestañas con el mapa abierto (la siguiente, 429).
	flujosDespachoPorUsuario = 5
	// flujosDespachoMax en el proceso (más, 503 flujos_agotados: el panel sigue sondeando).
	flujosDespachoMax = 500
)

// subDespacho es un flujo abierto; pendiente junta lo que cambió desde el último aviso.
type subDespacho struct {
	usuario, empresa int64
	c                chan struct{}
	pendiente        atomic.Uint32
	// todos: lo último fue «*» (el LISTEN se reconectó); se avisa con un retraso al azar.
	todos atomic.Bool
}

type difusorDespacho struct {
	mu         sync.Mutex
	subs       map[*subDespacho]struct{}
	porUsuario map[int64]int
}

func nuevoDifusorDespacho() *difusorDespacho {
	return &difusorDespacho{subs: map[*subDespacho]struct{}{}, porUsuario: map[int64]int{}}
}

func (d *difusorDespacho) suscribir(usuario, empresa int64) (*subDespacho, func(), error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.porUsuario[usuario] >= flujosDespachoPorUsuario {
		return nil, nil, nucleo.DemasiadosIntentos("demasiados_flujos",
			fmt.Sprintf("Ya tienes %d mapas en vivo abiertos: cierra uno antes de abrir otro", flujosDespachoPorUsuario), 30*time.Second)
	}
	if len(d.subs) >= flujosDespachoMax {
		return nil, nil, nucleo.NuevoProblema(http.StatusServiceUnavailable, "flujos_agotados", "Sin lugar para más flujos",
			"La API tiene el máximo de mapas en vivo abiertos: usa GET /campo/posiciones/ultimas o vuelve a intentar").
			ConCabecera("Retry-After", "30")
	}
	s := &subDespacho{usuario: usuario, empresa: empresa, c: make(chan struct{}, 1)}
	d.subs[s] = struct{}{}
	d.porUsuario[usuario]++
	var una sync.Once
	return s, func() {
		una.Do(func() {
			d.mu.Lock()
			defer d.mu.Unlock()
			delete(d.subs, s)
			if d.porUsuario[usuario]--; d.porUsuario[usuario] <= 0 {
				delete(d.porUsuario, usuario)
			}
		})
	}, nil
}

// avisar despierta los flujos de la empresa del aviso («*» = todos, todo). Nunca bloquea.
func (d *difusorDespacho) avisar(payload string) {
	todos := payload == "*"
	var empresa int64
	que := avisoPosiciones | avisoRutas
	if !todos {
		id, tipo, ok := strings.Cut(payload, ":")
		var err error
		if empresa, err = strconv.ParseInt(id, 10, 64); err != nil || !ok {
			return
		}
		switch tipo {
		case "posiciones":
			que = avisoPosiciones
		case "rutas":
			que = avisoRutas
		default:
			return
		}
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	for s := range d.subs {
		if !todos && s.empresa != empresa {
			continue
		}
		if todos {
			s.todos.Store(true)
		}
		s.pendiente.Or(que)
		select {
		case s.c <- struct{}{}:
		default:
		}
	}
}

// EscucharDespacho (cmd/iris) hace LISTEN iris_despacho y despierta los mapas de cada empresa.
func (m *Modulo) EscucharDespacho(ctx context.Context, pool *pgxpool.Pool, log *slog.Logger) {
	if log == nil {
		log = slog.Default()
	}
	escucharCanal(ctx, pool, CanalDespacho, log, m.despacho.avisar)
}

// flujoDespacho: de quién es el flujo y su empresa (0 = sin conector).
type flujoDespacho struct {
	usuario, empresa int64
}

func (m *Modulo) nuevoAbrirDespacho() *auditoria.Caso[struct{}, flujoDespacho] {
	return auditoria.Nuevo(auditoria.Caso[struct{}, flujoDespacho]{
		Accion: "campo.eventos_posiciones", Permiso: nucleo.PermCampoVerPosiciones, AuditarExito: soloLecturas[flujoDespacho],
		Logica: func(ctx context.Context, _ *auditoria.Tx, _ struct{}) (flujoDespacho, error) {
			actor := contexto.ActorDe(ctx)
			if !actor.EsUsuario() {
				return flujoDespacho{}, nucleo.Prohibido("El mapa en vivo es de un usuario del panel")
			}
			todas, empresa := filtroEmpresa(ctx)
			if todas || (empresa != nil && *empresa == 0) {
				return flujoDespacho{}, nucleo.EmpresaRequerida()
			}
			f := flujoDespacho{usuario: actor.ID}
			if empresa != nil {
				f.empresa = *empresa
			}
			return f, nil
		},
	})
}

func (m *Modulo) abrirDespacho(ctx context.Context) (*subDespacho, func(), error) {
	f, err := m.abrirDespachoCaso.Ejecutar(ctx, struct{}{})
	if err != nil {
		return nil, nil, err
	}
	return m.despacho.suscribir(f.usuario, f.empresa)
}

// permisosDespacho relee la credencial y dice qué avisos le tocan hoy (0 = cerrar el flujo).
func (m *Modulo) permisosDespacho(ctx context.Context, bd nucleo.BD) uint32 {
	var ve uint32
	m.conLectura(ctx, func() {
		nctx, err := identidad.Revalidar(ctx, bd)
		if err != nil || !contexto.PermisosDe(nctx).Tiene(string(nucleo.PermCampoVerPosiciones)) {
			return
		}
		ve = avisoPosiciones
		if contexto.PermisosDe(nctx).Tiene(string(nucleo.PermRutasVer)) {
			ve |= avisoRutas
		}
	})
	return ve
}

// transmitirDespacho escribe el flujo: al abrir, un aviso de cada tipo (el panel se pone al día) y
// luego uno por lo que cambió, como mucho una tanda cada EntreAvisos. Mismas reglas que
// transmitirEventos: sin datos, revalida en cada latido y antes de avisar, y cierra a DuracionMax.
func (m *Modulo) transmitirDespacho(ctx context.Context, w http.ResponseWriter, sub *subDespacho, quitar func()) {
	defer quitar()
	bd := nucleo.BDDe(ctx)
	if bd == nil {
		return
	}
	cfg := m.vivo
	rc := http.NewResponseController(w)
	_ = rc.SetReadDeadline(time.Time{})
	h := w.Header()
	h.Set("Content-Type", "text/event-stream; charset=utf-8")
	h.Set("Cache-Control", "no-cache, no-store, no-transform")
	h.Set("X-Accel-Buffering", "no")
	h.Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusOK)
	bw := bufio.NewWriter(w)
	enviar := func(texto string) bool {
		_ = rc.SetWriteDeadline(time.Now().Add(max(30*time.Second, 2*cfg.Latido)))
		_, _ = bw.WriteString(texto)
		return bw.Flush() == nil && rc.Flush() == nil
	}
	n := 0
	avisar := func(que uint32) bool {
		var b strings.Builder
		for _, a := range []struct {
			bit    uint32
			nombre string
		}{{avisoPosiciones, "posiciones"}, {avisoRutas, "rutas"}} {
			if que&a.bit != 0 {
				n++
				_, _ = fmt.Fprintf(&b, "id: %d\nevent: %s\ndata: {}\n\n", n, a.nombre)
			}
		}
		return b.Len() == 0 || enviar(b.String())
	}
	ve := m.permisosDespacho(ctx, bd)
	if ve == 0 || !enviar("retry: 3000\n\n") || !avisar(ve) {
		return
	}
	latido := time.NewTicker(cfg.Latido)
	defer latido.Stop()
	fin := time.NewTimer(cfg.DuracionMax)
	defer fin.Stop()
	ultimo := time.Now()
	for {
		select {
		case <-ctx.Done():
			return
		case <-fin.C:
			return
		case <-latido.C:
			if m.permisosDespacho(ctx, bd) == 0 || !enviar(": latido\n\n") {
				return
			}
		case <-sub.c:
			espera := cfg.EntreAvisos - time.Since(ultimo)
			if sub.todos.Swap(false) {
				espera = max(espera, rand.N(cfg.RetrasoTodos)) //nolint:gosec // reparto en el tiempo, no seguridad
			}
			if espera > 0 {
				select {
				case <-ctx.Done():
					return
				case <-fin.C:
					return
				case <-time.After(espera):
				}
			}
			que := sub.pendiente.Swap(0)
			if que == 0 {
				continue
			}
			if ve = m.permisosDespacho(ctx, bd); ve == 0 {
				return
			}
			ultimo = time.Now()
			if !avisar(que & ve) {
				return
			}
		}
	}
}
